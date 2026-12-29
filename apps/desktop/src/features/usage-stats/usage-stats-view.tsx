import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as Tooltip from "@radix-ui/react-tooltip";
import { useTranslation } from "../../i18n";
import type { UsageDayEntry, UsageStatsSnapshot } from "../../../contracts/usage-stats";
import {
  aggregateByModelForPeriod,
  dateLabel,
  formatDayStreak,
  formatDuration,
  formatTokens,
  modelColor,
  peakDayDateLabel,
} from "./usage-stats-data";

type HeatmapMode = "days" | "weeks" | "cumulative";
type Period = 7 | 30;

const HEATMAP_WEEKS = 26;

interface TooltipState {
  readonly x: number;
  readonly y: number;
  readonly below: boolean;
  readonly title: string;
  readonly lines: readonly string[];
}

function tooltipFromRect(
  rect: { left: number; top: number; bottom: number; width: number },
  title: string,
  lines: readonly string[],
): TooltipState {
  const below = rect.top < 170 && rect.bottom < window.innerHeight - 160;
  const x = Math.min(Math.max(rect.left + rect.width / 2, 150), window.innerWidth - 150);
  const y = below ? rect.bottom + 10 : rect.top - 10;
  return { x, y, below, title, lines };
}

function localDateKey(ts: number): string {
  const d = new Date(ts);
  const m = `${d.getMonth() + 1}`.padStart(2, "0");
  const day = `${d.getDate()}`.padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function localDateParts(dateKey: string): number {
  const parts = dateKey.split("-").map(Number);
  return new Date(parts[0] ?? 0, (parts[1] ?? 1) - 1, parts[2] ?? 1).getTime();
}

function weekKey(dateKey: string): string {
  const d = new Date(localDateParts(dateKey));
  const dow = (d.getDay() + 6) % 7;
  const monday = new Date(d);
  monday.setDate(monday.getDate() - dow);
  return localDateKey(monday.getTime());
}

function buildHeatmapCells(days: readonly UsageDayEntry[], maxTokens: number) {
  const byDate = new Map(days.map((d) => [d.date, d.tokens]));
  const today = localDateKey(Date.now());
  const end = new Date(localDateParts(today));
  const endDow = (end.getDay() + 6) % 7;
  const start = new Date(end);
  start.setDate(start.getDate() - (endDow + HEATMAP_WEEKS * 7 - 1));
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const cells: { date: string; tokens: number; intensity: number }[] = [];
  const cursor = new Date(start);
  while (cursor <= end) {
    const date = localDateKey(cursor.getTime());
    const tokens = byDate.get(date) ?? 0;
    cells.push({ date, tokens, intensity: tokens / maxTokens });
    cursor.setDate(cursor.getDate() + 1);
  }
  const weeks: { label: string; firstIndex: number }[] = [];
  for (let i = 0; i < cells.length; i += 7) {
    const first = cells[i];
    if (!first) continue;
    const label = new Date(localDateParts(first.date)).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
    weeks.push({ label, firstIndex: i });
  }
  return { cells, weeks };
}

function buildWeeks(days: readonly UsageDayEntry[]) {
  const buckets = new Map<string, number>();
  for (const d of days) {
    const w = weekKey(d.date);
    buckets.set(w, (buckets.get(w) ?? 0) + d.tokens);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .slice(-HEATMAP_WEEKS)
    .map(([week, tokens]) => ({ label: `Week of ${dateLabel(week)}`, tokens }));
}

function cumulativeValues(days: readonly UsageDayEntry[]): number[] {
  let running = 0;
  return days.map((d) => {
    running += d.tokens;
    return running;
  });
}

function smoothPath(points: { x: number; y: number }[]): string {
  if (points.length === 0) return "";
  const first = points[0];
  if (!first) return "";
  if (points.length === 1) return `M${first.x} ${first.y}`;
  let d = `M${first.x} ${first.y}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p1 = points[i];
    if (!p1) continue;
    const p0 = points[i - 1] ?? p1;
    const p2 = points[i + 1];
    if (!p2) continue;
    const p3 = points[i + 2] ?? p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += `C${c1x} ${c1y} ${c2x} ${c2y} ${p2.x} ${p2.y}`;
  }
  return d;
}

function useCountUp(target: number, duration = 900): number {
  const [value, setValue] = useState(0);
  const fromRef = useRef(0);
  useEffect(() => {
    const from = fromRef.current;
    fromRef.current = target;
    if (from === target) {
      setValue(target);
      return;
    }
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setValue(Math.round(from + (target - from) * eased));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, duration]);
  return value;
}

export function UsageStatsView() {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<UsageStatsSnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [tooltip, setTooltip] = useState<TooltipState | undefined>(undefined);
  const [mode, setMode] = useState<HeatmapMode>("days");
  const [period, setPeriod] = useState<Period>(7);
  const [chartReady, setChartReady] = useState(false);

  const refresh = useCallback(() => {
    const pi = window.piApp;
    if (!pi) return;
    pi.readUsageStats()
      .then(setSnapshot)
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 15_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    setChartReady(false);
    const frame = window.setTimeout(() => setChartReady(true), 60);
    return () => window.clearTimeout(frame);
  }, [period, snapshot]);

  const days = snapshot?.days ?? [];
  const maxTokens = Math.max(1, ...days.map((d) => d.tokens));
  const { cells } = buildHeatmapCells(days, maxTokens);
  const weekBuckets = buildWeeks(days);
  const cumulative = cumulativeValues(days);
  const cumulativeMax = Math.max(1, cumulative[cumulative.length - 1] ?? 0);
  const totalTokens = snapshot?.totalTokens ?? 0;
  const totalWeightedTokens = snapshot?.totalWeightedTokens ?? 0;
  const cacheReadTokens = snapshot?.cacheReadTokens ?? 0;
  const cacheBreakdownAvailable = snapshot?.cacheBreakdownAvailable ?? false;
  const cacheSharePercent = totalTokens > 0 ? Math.round((cacheReadTokens / totalTokens) * 100) : 0;
  const peakDaily = snapshot?.peakDailyTokens ?? 0;
  const longestMs = snapshot?.longestSessionMs ?? 0;
  const currentStreak = snapshot?.currentStreakDays ?? 0;
  const bestStreak = snapshot?.bestStreakDays ?? 0;
  const sessionCount = snapshot?.sessionCount ?? 0;

  const modelTotals = snapshot?.modelTotals ?? {};
  const modelNames = Object.entries(modelTotals)
    .sort((a, b) => b[1] - a[1])
    .map(([model]) => model)
    .slice(0, 6);

  const heatmapCells = useMemo(() => {
    if (mode === "cumulative") {
      const byDate = new Map(days.map((d) => [d.date, d.tokens]));
      const idx = new Map(days.map((d, i) => [d.date, i]));
      return cells.map((c) => {
        const i = idx.get(c.date);
        const cum = i !== undefined ? (cumulative[i] ?? 0) : 0;
        return { ...c, intensity: cum / cumulativeMax, tokens: c.tokens };
      });
    }
    return cells;
  }, [mode, cells, days, cumulative, cumulativeMax]);

  const periodData = aggregateByModelForPeriod(days, period);
  const chartPoints = periodData.series;
  const chartModels = periodData.models.length > 0 ? periodData.models : modelNames;
  const chartModelTotals = new Map<string, number>();
  for (const p of chartPoints) {
    for (const m of p.byModel) {
      chartModelTotals.set(m.model, (chartModelTotals.get(m.model) ?? 0) + m.tokens);
    }
  }
  const orderedModels = [...chartModelTotals.entries()].sort((a, b) => b[1] - a[1]).map(([m]) => m);

  const valueTotal = useCountUp(totalTokens);
  const valueWeighted = useCountUp(totalWeightedTokens);
  const valuePeak = useCountUp(peakDaily);
  const valueLongest = useCountUp(longestMs);
  const valueCurrent = useCountUp(currentStreak);
  const valueBest = useCountUp(bestStreak);

  const width = 640;
  const height = 210;
  const padLeft = 8;
  const padRight = 8;
  const padTop = 16;
  const padBottom = 30;
  const innerWidth = width - padLeft - padRight;
  const innerHeight = height - padTop - padBottom;

  const series = orderedModels.map((model) => ({
    model,
    values: chartPoints.map((p) => p.byModel.find((x) => x.model === model)?.tokens ?? 0),
  }));

  const maxSeries = Math.max(1, ...series.flatMap((s) => s.values));

  return (
    <Tooltip.Provider delayDuration={200}>
      <div className="usage-stats" onMouseLeave={() => setTooltip(undefined)}>
        <div className="usage-stats__tabs" role="tablist" aria-label={t("usage.title")}>
          <button
            className="usage-stats__tab usage-stats__tab--active"
            role="tab"
            aria-selected="true"
          >
            {t("usage.tab.app")}
          </button>
          <button
            className="usage-stats__tab usage-stats__tab--disabled"
            role="tab"
            aria-disabled="true"
            title={t("usage.tab.tariffHint")}
          >
            {t("usage.tab.tariff")}
          </button>
        </div>

        <section className="usage-stats__cards" aria-label={t("usage.title")}>
          <StatCard
            icon="graph"
            value={formatTokens(valueTotal)}
            label={t("usage.card.total")}
            hint={t("usage.tooltip.tokens")}
            tooltip={{
              title: formatTokens(totalTokens),
              lines: [t("usage.card.total"), `${sessionCount} ${t("usage.tooltip.sessionsSub")}`],
            }}
          />
          <StatCard
            icon="dashboard"
            value={formatTokens(valueWeighted)}
            label={t("usage.card.weighted")}
            hint={t("usage.weighted.hint")}
            tooltip={{
              title: formatTokens(totalWeightedTokens),
              lines: [
                t("usage.weighted.formula"),
                ...(cacheBreakdownAvailable && totalTokens > 0
                  ? [t("usage.weighted.cacheShare", { percent: cacheSharePercent })]
                  : []),
              ],
            }}
          />
          <StatCard
            icon="flame"
            value={formatTokens(valuePeak)}
            label={t("usage.card.peak")}
            hint={t("usage.tooltip.peak")}
            tooltip={{
              title: formatTokens(peakDaily),
              lines: [
                snapshot ? (peakDayDateLabel(snapshot) ?? t("usage.noData")) : t("usage.noData"),
              ],
            }}
          />
          <StatCard
            icon="clock"
            value={formatDuration(valueLongest)}
            label={t("usage.card.longest")}
            hint={t("usage.tooltip.sessions")}
            tooltip={{
              title: formatDuration(longestMs),
              lines: [t("usage.tooltip.sessionsSub")],
            }}
          />
          <StatCard
            icon="sparkle"
            value={formatDayStreak(valueCurrent)}
            label={t("usage.card.currentStreak")}
            hint={t("usage.tooltip.streak")}
            tooltip={{ title: formatDayStreak(currentStreak), lines: [t("usage.tooltip.streak")] }}
          />
          <StatCard
            icon="star-full"
            value={formatDayStreak(valueBest)}
            label={t("usage.card.bestStreak")}
            hint={t("usage.tooltip.streak")}
            tooltip={{ title: formatDayStreak(bestStreak), lines: [t("usage.tooltip.streak")] }}
          />
        </section>

        <section className="usage-stats__section" aria-label={t("usage.activity")}>
          <div className="usage-stats__section-head">
            <span className="usage-stats__section-title">
              <span
                aria-hidden="true"
                className="codicon codicon-graph-line usage-stats__section-icon"
              />
              <h3>{t("usage.activity")}</h3>
            </span>
            <div className="usage-stats__seg" role="tablist" aria-label={t("usage.activity")}>
              {(["days", "weeks", "cumulative"] as const).map((m) => (
                <button
                  key={m}
                  role="tab"
                  aria-selected={mode === m}
                  className={`usage-stats__seg-btn ${mode === m ? "usage-stats__seg-btn--active" : ""}`}
                  onClick={() => setMode(m)}
                >
                  {t(
                    m === "days"
                      ? "usage.tab.days"
                      : m === "weeks"
                        ? "usage.tab.weeks"
                        : "usage.tab.cumulative",
                  )}
                </button>
              ))}
            </div>
          </div>

          {cells.every((c) => c.tokens === 0) ? (
            <p className="usage-stats__empty">{t("usage.empty")}</p>
          ) : (
            <div className="usage-stats__heatmap">
              <div className="usage-stats__heatmap-grid">
                {heatmapCells.map((cell, i) => (
                  <Tooltip.Root key={cell.date}>
                    <Tooltip.Trigger asChild>
                      <button
                        className="usage-stats__cell"
                        style={{
                          gridColumn: Math.floor(i / 7) + 1,
                          gridRow: (i % 7) + 1,
                          background:
                            cell.tokens === 0
                              ? "var(--usage-cell-empty, #2b2b2e)"
                              : `color-mix(in srgb, var(--usage-cell) ${Math.max(14, Math.round(cell.intensity * 100))}%, var(--surface))`,
                          boxShadow:
                            cell.tokens > 0 ? "inset 0 0 0 1px rgba(255,255,255,0.06)" : undefined,
                        }}
                        aria-label={`${cell.date}: ${formatTokens(cell.tokens)}`}
                      />
                    </Tooltip.Trigger>
                    <Tooltip.Portal>
                      <Tooltip.Content className="usage-stats__radix-tooltip" sideOffset={8}>
                        <p className="usage-stats__radix-tooltip-title">{dateLabel(cell.date)}</p>
                        <p className="usage-stats__radix-tooltip-line">
                          {`${formatTokens(cell.tokens)} ${t("usage.tooltip.tokens").toLowerCase()}`}
                        </p>
                      </Tooltip.Content>
                    </Tooltip.Portal>
                  </Tooltip.Root>
                ))}
              </div>
              <div className="usage-stats__heatmap-axis">
                {buildWeeks(days)
                  .slice(0, 22)
                  .map((w) => (
                    <span key={w.label} className="usage-stats__heatmap-label">
                      {w.label}
                    </span>
                  ))}
              </div>
            </div>
          )}
        </section>

        <section className="usage-stats__section" aria-label={t("usage.period")}>
          <div className="usage-stats__section-head">
            <span className="usage-stats__section-title">
              <span
                aria-hidden="true"
                className="codicon codicon-history usage-stats__section-icon"
              />
              <h3>{t("usage.period")}</h3>
            </span>
            <div className="usage-stats__seg" role="tablist" aria-label={t("usage.period")}>
              {([7, 30] as const).map((p) => (
                <button
                  key={p}
                  role="tab"
                  aria-selected={period === p}
                  className={`usage-stats__seg-btn ${period === p ? "usage-stats__seg-btn--active" : ""}`}
                  onClick={() => setPeriod(p)}
                >
                  {t(p === 7 ? "usage.period.7" : "usage.period.30")}
                </button>
              ))}
            </div>
          </div>

          <h3 className="usage-stats__chart-title">{t("usage.chartTitle")}</h3>

          <div
            className="usage-stats__chart"
            role="img"
            aria-label={`${t("usage.chartTitle")}, ${t("usage.period")}`}
          >
            {chartPoints.length === 0 ? (
              <p className="usage-stats__empty">{t("usage.noData")}</p>
            ) : (
              <>
                <div className="usage-stats__legend">
                  {orderedModels.map((model) => (
                    <span key={model} className="usage-stats__legend-item">
                      <span
                        className="usage-stats__legend-dot"
                        style={{ background: modelColor(model) }}
                      />
                      {model}
                    </span>
                  ))}
                </div>
                <svg
                  viewBox={`0 0 ${width} ${height}`}
                  className="usage-stats__chart-svg"
                  role="presentation"
                >
                  <defs>
                    {orderedModels.map((model, i) => (
                      <linearGradient key={model} id={`u-area-${i}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={modelColor(model)} stopOpacity="0.38" />
                        <stop offset="100%" stopColor={modelColor(model)} stopOpacity="0" />
                      </linearGradient>
                    ))}
                  </defs>
                  {[0.25, 0.5, 0.75].map((frac) => (
                    <line
                      key={frac}
                      x1={padLeft}
                      x2={width - padRight}
                      y1={padTop + innerHeight * (1 - frac)}
                      y2={padTop + innerHeight * (1 - frac)}
                      stroke="var(--line)"
                      strokeDasharray="2 4"
                      opacity="0.6"
                    />
                  ))}
                  {chartPoints.map((p, i) => {
                    const x =
                      chartPoints.length === 1
                        ? padLeft + innerWidth / 2
                        : padLeft + (i / (chartPoints.length - 1)) * innerWidth;
                    return (
                      <text
                        key={p.date}
                        x={x}
                        y={height - 6}
                        textAnchor="middle"
                        className="usage-stats__tick"
                      >
                        {dateLabel(p.date)}
                      </text>
                    );
                  })}
                  {series.map((s, i) => {
                    const points = s.values.map((v, j) => {
                      const x =
                        chartPoints.length === 1
                          ? padLeft + innerWidth / 2
                          : padLeft + (j / (chartPoints.length - 1)) * innerWidth;
                      const y = padTop + innerHeight - (v / maxSeries) * innerHeight;
                      return { x, y };
                    });
                    const path = smoothPath(points);
                    const last = points[points.length - 1];
                    const first = points[0];
                    const areaPath = `${path} L${last?.x ?? padLeft} ${padTop + innerHeight} L${first?.x ?? padLeft} ${padTop + innerHeight} Z`;
                    return (
                      <g
                        key={s.model}
                        style={{ opacity: chartReady ? 1 : 0, transition: "opacity 450ms ease" }}
                      >
                        <path d={areaPath} fill={`url(#u-area-${i})`} />
                        <path
                          d={path}
                          fill="none"
                          stroke={modelColor(s.model)}
                          strokeWidth="2.4"
                          strokeLinecap="round"
                          style={{ filter: `drop-shadow(0 0 6px ${modelColor(s.model)})` }}
                        />
                        {points.map((p, j) => (
                          <circle
                            key={j}
                            cx={p?.x ?? 0}
                            cy={p?.y ?? 0}
                            r={(s.values[j] ?? 0) > 0 ? 3.2 : 0}
                            fill={modelColor(s.model)}
                            stroke="var(--main, #111)"
                            strokeWidth="1.4"
                            style={{ cursor: "pointer" }}
                            aria-label={`${s.model}: ${formatTokens(s.values[j] ?? 0)}`}
                            onMouseEnter={(e) => {
                              const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
                              const p2 = chartPoints[j];
                              if (!p2) return;
                              setTooltip(
                                tooltipFromRect(
                                  rect,
                                  dateLabel(p2.date),
                                  p2.byModel.map((m) => `${m.model}: ${formatTokens(m.tokens)}`),
                                ),
                              );
                            }}
                            onMouseLeave={() => setTooltip(undefined)}
                          />
                        ))}
                      </g>
                    );
                  })}
                </svg>
              </>
            )}
          </div>

          {!snapshot && failed ? <p className="usage-stats__empty">{t("usage.noData")}</p> : null}
        </section>

        <div className="usage-stats__footer">
          <span className="usage-stats__footer-dot" aria-hidden="true" />
          <span>
            {snapshot
              ? `${t("usage.updated")}: ${new Date(snapshot.generatedAt).toLocaleTimeString()}`
              : t("usage.noData")}
          </span>
          <span className="usage-stats__footer-sep" aria-hidden="true" />
          <span>{t("usage.scopeHint")}</span>
        </div>

        {tooltip
          ? createPortal(
              <div
                className="usage-stats__popover"
                style={{
                  position: "fixed",
                  left: tooltip.x,
                  top: tooltip.y,
                  transform: tooltip.below ? "translate(-50%, 0)" : "translate(-50%, -100%)",
                }}
                role="tooltip"
              >
                <p className="usage-stats__popover-title">{tooltip.title}</p>
                {tooltip.lines.map((l, i) => (
                  <p key={i} className="usage-stats__popover-line">
                    {l}
                  </p>
                ))}
              </div>,
              document.body,
            )
          : null}
      </div>
    </Tooltip.Provider>
  );
}

function StatCard({
  value,
  label,
  hint,
  icon,
  tooltip,
}: {
  value: string;
  label: string;
  hint: string;
  icon: string;
  tooltip: { title: string; lines: readonly string[] };
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <div className="usage-stats__card" role="group" aria-label={`${label}: ${value}`}>
          <span aria-hidden="true" className={`codicon usage-stats__card-icon codicon-${icon}`} />
          <span className="usage-stats__card-value">{value}</span>
          <span className="usage-stats__card-label">{label}</span>
          <span className="usage-stats__card-hint">{hint}</span>
        </div>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="usage-stats__radix-tooltip" sideOffset={8}>
          <p className="usage-stats__radix-tooltip-title">{tooltip.title}</p>
          {tooltip.lines.map((l, i) => (
            <p key={i} className="usage-stats__radix-tooltip-line">
              {l}
            </p>
          ))}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
