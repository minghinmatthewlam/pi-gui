import { useEffect, useMemo, useState } from "react";
import { CheckIcon, CopyIcon } from "../../ui/icons";
import { useCopyFeedback } from "../../ui/use-copy-feedback";
import {
  chartSpecFromTable,
  parseChartSpec,
  type ChartSeries,
  type ChartSpec,
} from "./markdown-chart-parse";
import { parseWorkspacePath } from "./workspace-file-line";
import { parseWorkspaceTable } from "./workspace-table";

const SERIES_COLORS = ["#4c8dff", "#22c55e", "#f59e0b", "#a78bfa", "#f472b6", "#14b8a6"];
const LEGEND_COLUMNS = 4;
const LEGEND_ROW_HEIGHT = 14;

function formatNumber(value: number, unit?: string): string {
  const compact =
    Math.abs(value) >= 1000
      ? value.toLocaleString(undefined, { maximumFractionDigits: 1 })
      : String(Math.round(value * 100) / 100);
  return unit ? `${compact}${unit}` : compact;
}

export function ChartSvg({ spec }: { readonly spec: ChartSpec }) {
  const width = 560;
  const height = 260;
  const margin = { top: spec.title ? 38 : 22, right: 18, bottom: 46, left: 52 };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  const allValues = spec.series.flatMap((series) => series.values);
  const rawMin = Math.min(0, ...allValues);
  const rawMax = Math.max(0, ...allValues);
  const span = rawMax - rawMin || 1;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => rawMin + span * ratio);
  const xCenter = (index: number) =>
    margin.left +
    (spec.labels.length === 1 ? plotWidth / 2 : (plotWidth / spec.labels.length) * (index + 0.5));
  const yAt = (value: number) => margin.top + plotHeight - ((value - rawMin) / span) * plotHeight;
  const labelStep = Math.max(1, Math.ceil(spec.labels.length / 9));
  const groupWidth = plotWidth / Math.max(1, spec.labels.length);
  const barWidth = Math.max(2, (groupWidth * 0.72) / spec.series.length);
  const legend = spec.series.length > 1;
  const legendColumns = Math.min(spec.series.length, LEGEND_COLUMNS);
  const legendRows = legend ? Math.ceil(spec.series.length / LEGEND_COLUMNS) : 0;
  const canvasHeight = height + Math.max(0, legendRows - 1) * LEGEND_ROW_HEIGHT;
  return (
    <svg
      aria-label={spec.title || "Chart"}
      className="message-chart__svg"
      data-testid="markdown-chart-svg"
      role="img"
      viewBox={`0 0 ${width} ${canvasHeight}`}
    >
      {spec.title ? (
        <text className="message-chart__title" x={width / 2} y={22} textAnchor="middle">
          {spec.title}
        </text>
      ) : null}
      {ticks.map((tick) => {
        const y = yAt(tick);
        return (
          <g key={tick}>
            <line
              className="message-chart__grid"
              x1={margin.left}
              x2={width - margin.right}
              y1={y}
              y2={y}
            />
            <text className="message-chart__tick" x={margin.left - 8} y={y + 4} textAnchor="end">
              {formatNumber(tick, spec.unit)}
            </text>
          </g>
        );
      })}
      {spec.labels.map((label, index) =>
        index % labelStep === 0 ? (
          <text
            key={`${label}:${index}`}
            className="message-chart__tick"
            x={xCenter(index)}
            y={margin.top + plotHeight + 18}
            textAnchor="middle"
          >
            {label.length > 12 ? `${label.slice(0, 11)}…` : label}
          </text>
        ) : null,
      )}
      {spec.type === "bar"
        ? spec.series.map((series: ChartSeries, seriesIndex) =>
            series.values.map((value, index) => {
              const zeroY = yAt(0);
              const valueY = yAt(value);
              const y = Math.min(zeroY, valueY);
              const heightValue = Math.max(1, Math.abs(zeroY - valueY));
              const x =
                margin.left + groupWidth * index + groupWidth * 0.14 + barWidth * seriesIndex;
              return (
                <rect
                  key={`${series.name}:${seriesIndex}:${index}`}
                  className="message-chart__bar"
                  fill={series.color || SERIES_COLORS[seriesIndex % SERIES_COLORS.length]}
                  height={heightValue}
                  width={barWidth}
                  x={x}
                  y={y}
                >
                  <title>{`${spec.labels[index] ?? index} · ${series.name}: ${formatNumber(value, spec.unit)}`}</title>
                </rect>
              );
            }),
          )
        : spec.series.map((series, seriesIndex) => {
            const points = series.values
              .map((value, index) => `${xCenter(index)},${yAt(value)}`)
              .join(" ");
            const color = series.color || SERIES_COLORS[seriesIndex % SERIES_COLORS.length];
            return (
              <g key={`${series.name}:${seriesIndex}`}>
                {series.values.length > 1 ? (
                  <polyline
                    className="message-chart__line"
                    points={points}
                    style={{ stroke: color }}
                  />
                ) : null}
                {series.values.map((value, index) => (
                  <circle
                    className="message-chart__point"
                    cx={xCenter(index)}
                    cy={yAt(value)}
                    key={`${series.name}:${seriesIndex}:${index}`}
                    r={3.5}
                    style={{ fill: color }}
                  >
                    <title>{`${spec.labels[index] ?? index} · ${series.name}: ${formatNumber(value, spec.unit)}`}</title>
                  </circle>
                ))}
              </g>
            );
          })}
      {legend ? (
        <g>
          {spec.series.map((series, index) => {
            const column = index % LEGEND_COLUMNS;
            const row = Math.floor(index / LEGEND_COLUMNS);
            const x = margin.left + column * (plotWidth / legendColumns);
            const y = height - 10 + row * LEGEND_ROW_HEIGHT;
            return (
              <g key={`${series.name}:${index}`} transform={`translate(${x}, ${y})`}>
                <rect
                  fill={series.color || SERIES_COLORS[index % SERIES_COLORS.length]}
                  height={8}
                  rx={2}
                  width={8}
                  y={-8}
                />
                <text className="message-chart__legend" x={12} y={0}>
                  {series.name.length > 13 ? `${series.name.slice(0, 12)}…` : series.name}
                </text>
              </g>
            );
          })}
        </g>
      ) : null}
    </svg>
  );
}

type ChartState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly spec: ChartSpec }
  | { readonly status: "error"; readonly message: string };

/**
 * Fenced chart block: inline JSON spec or a referenced CSV/TSV/JSON workspace file.
 * Rendering is a small native SVG chart, with no external chart library or network access.
 */
export function MarkdownChart({
  code,
  workspaceId,
  workspacePath,
}: {
  readonly code: string;
  readonly workspaceId?: string;
  readonly workspacePath?: string;
}) {
  const [showSource, setShowSource] = useState(false);
  const [state, setState] = useState<ChartState>({ status: "loading" });
  const copy = useCopyFeedback();
  const trimmed = code.trim();
  const inline = trimmed.startsWith("{") ? trimmed : null;
  const filePath = useMemo(() => {
    if (inline !== null || !workspacePath) return null;
    return parseWorkspaceTablePath(trimmed, workspacePath);
  }, [inline, trimmed, workspacePath]);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    if (inline !== null) {
      try {
        const spec = parseChartSpec(inline);
        setState({ status: "ready", spec });
      } catch (error) {
        setState({
          status: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      }
      return undefined;
    }
    if (!filePath || !workspaceId || !window.piApp?.readWorkspaceFile) {
      setState({
        status: "error",
        message: "Chart needs inline JSON or a workspace CSV/JSON path.",
      });
      return undefined;
    }
    void window.piApp.readWorkspaceFile(workspaceId, filePath).then(
      (preview) => {
        if (cancelled) return;
        try {
          const spec = chartSpecFromTable(
            parseWorkspaceTable(preview.content, filePath),
            filePath.split("/").at(-1),
          );
          setState({ status: "ready", spec });
        } catch (error) {
          setState({
            status: "error",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      },
      (error: unknown) => {
        if (!cancelled) {
          setState({
            status: "error",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [filePath, inline, workspaceId]);

  return (
    <div className="message-preview message-chart" data-testid="markdown-chart">
      <div className="message-preview__toolbar">
        <span className="message-preview__label">Chart</span>
        <span className="message-preview__actions">
          <button
            aria-pressed={showSource}
            className="message-preview__toggle"
            data-testid="markdown-chart-toggle"
            type="button"
            onClick={() => setShowSource((current) => !current)}
          >
            {showSource ? "Chart" : "Source"}
          </button>
          <button
            aria-label="Copy chart source"
            className="icon-button"
            data-copy-state={copy.state}
            title={copy.notice || "Copy source"}
            type="button"
            onClick={() => {
              void copy.copy(code);
            }}
          >
            {copy.state === "copied" ? <CheckIcon /> : <CopyIcon />}
          </button>
        </span>
      </div>
      {showSource ? (
        <pre className="message-preview__source" data-testid="markdown-chart-source">
          <code>{code}</code>
        </pre>
      ) : state.status === "loading" ? (
        <div className="message-chart__status" role="status">
          Loading chart…
        </div>
      ) : state.status === "error" ? (
        <div className="message-chart__error" data-testid="markdown-chart-error" role="alert">
          <p>Chart could not be rendered.</p>
          <p className="message-chart__error-detail">{state.message}</p>
        </div>
      ) : (
        <div className="message-chart__body">
          <ChartSvg spec={state.spec} />
        </div>
      )}
    </div>
  );
}

function parseWorkspaceTablePath(raw: string, workspacePath: string): string | null {
  const line = raw.split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (!line) return null;
  const target = parseWorkspacePath(line.replace(/^<|>$/g, ""), workspacePath, "explicit");
  if (!target || target.line !== undefined || !/\.(?:csv|tsv|json)$/i.test(target.path)) {
    return null;
  }
  return target.path;
}
