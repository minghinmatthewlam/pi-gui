import { useMemo, useState } from "react";
import type { PiDesktopApi } from "../../../contracts/ipc";
import type { TranscriptMessage } from "../../../contracts/timeline-types";
import {
  buildDiagnosticReport,
  summarizeTaskDiagnostics,
} from "../../../contracts/task-diagnostics";

type Severity = "" | "warn" | "danger";

/**
 * Compact diagnostics strip above the composer: one chip per headline metric,
 * color-coded by severity (errors red, repeats amber). Expanding reveals a
 * tile grid plus quality / performance / work sections.
 */
export function TaskDiagnostics({
  transcript,
  api,
  sessionId,
  title,
  usage,
}: {
  transcript: readonly TranscriptMessage[];
  api: PiDesktopApi;
  sessionId: string;
  title: string;
  usage?: unknown;
}) {
  const stats = useMemo(() => summarizeTaskDiagnostics(transcript), [transcript]);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  // Controlled open state: re-renders must not collapse an expanded panel.
  const [panelOpen, setPanelOpen] = useState(false);
  async function save() {
    setSaving(true);
    setNotice("");
    try {
      const memory = await api.readMemoryUsage().catch(() => undefined);
      const report = buildDiagnosticReport(transcript, { sessionId, title }, { memory, usage });
      const saved = await api.saveDiagnosticReport(JSON.stringify(report, null, 2));
      setNotice(saved ? "Report saved." : "Save cancelled.");
    } catch (error) {
      setNotice(
        `Report could not be saved: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setSaving(false);
    }
  }
  if (!stats.calls) return null;

  const repeats = stats.repeatedReads + stats.repeatedCommands;
  const repeatsSeverity: Severity = repeats === 0 ? "" : repeats >= 5 ? "danger" : "warn";
  const toolTime = stats.measuredToolMs / 1000;
  const toolCoverage = `${stats.measuredCalls}/${stats.calls}`;

  return (
    <details
      className="task-diagnostics"
      data-testid="task-diagnostics"
      open={panelOpen}
      onToggle={(event) => setPanelOpen((event.target as HTMLDetailsElement).open)}
    >
      <summary className="task-diagnostics__badge">
        <span className="task-diagnostics__chip" title="Tool calls in the loaded chat">
          {stats.calls} calls
        </span>
        {stats.errors > 0 ? (
          <span
            className="task-diagnostics__chip task-diagnostics__chip--danger"
            title="Failed tool calls"
          >
            {stats.errors} errors
          </span>
        ) : null}
        {repeats > 0 ? (
          <span
            className={`task-diagnostics__chip task-diagnostics__chip--${repeatsSeverity}`}
            title="Repeated reads and commands"
          >
            {repeats} repeats
          </span>
        ) : null}
        {stats.changedFiles.length > 0 ? (
          <span className="task-diagnostics__chip" title="Files changed with edit/write">
            {stats.changedFiles.length} files
          </span>
        ) : null}
        {stats.measuredCalls > 0 ? (
          <span className="task-diagnostics__chip" title="Measured tool execution time">
            {toolTime.toFixed(1)}s tools
          </span>
        ) : null}
        <span className="task-diagnostics__hint">Diagnostics</span>
      </summary>
      <div className="task-diagnostics__body">
        <div className="task-diagnostics__tiles">
          <Tile value={String(stats.calls)} label="calls" />
          <Tile
            value={String(stats.errors)}
            label="errors"
            severity={stats.errors > 0 ? "danger" : ""}
          />
          <Tile value={String(repeats)} label="repeats" severity={repeatsSeverity} />
          <Tile
            value={String(stats.argumentErrors)}
            label="argument errors"
            severity={stats.argumentErrors > 0 ? "warn" : ""}
          />
          {stats.measuredCalls > 0 ? (
            <Tile value={`${toolTime.toFixed(1)}s`} label={`tools (${toolCoverage})`} />
          ) : null}
          <Tile value={String(stats.clippedResults)} label="clipped results" />
          {stats.omittedBytes > 0 ? (
            <Tile value={stats.omittedBytes.toLocaleString()} label="bytes omitted" />
          ) : null}
          {stats.changedFiles.length > 0 ? (
            <Tile value={String(stats.changedFiles.length)} label="files changed" />
          ) : null}
          {stats.compactions > 0 ? (
            <Tile value={String(stats.compactions)} label="compactions" />
          ) : null}
        </div>
        <div className="task-diagnostics__sections">
          <section className="task-diagnostics__section">
            <h4 className="task-diagnostics__section-title">Quality signals</h4>
            <p className="task-diagnostics__section-line">
              {`⚠ ${stats.errors} errors · ${repeats} repeats (${stats.repeatedReads} repeated reads, ${stats.repeatedCommands} repeated commands) · ${stats.argumentErrors} argument errors`}
            </p>
          </section>
          <section className="task-diagnostics__section">
            <h4 className="task-diagnostics__section-title">Performance</h4>
            <p className="task-diagnostics__section-line">
              {`⏱ ${toolTime.toFixed(1)}s tool time (${stats.measuredCalls}/${stats.calls} measured) · ${stats.clippedResults} clipped results · ${stats.omittedBytes.toLocaleString()} bytes omitted by tools`}
            </p>
          </section>
          <section className="task-diagnostics__section">
            <h4 className="task-diagnostics__section-title">Work</h4>
            <p className="task-diagnostics__section-line">
              {`📝 ${stats.changedFiles.length} files changed with edit/write · ${stats.compactions} compactions`}
            </p>
          </section>
        </div>
        <small>
          Loaded chat only. Repeats may be intentional. Report includes prompts, paths and output
          excerpts; inspect before sharing.
        </small>
        <button
          type="button"
          className="button button--secondary task-diagnostics__export"
          disabled={saving}
          onClick={() => {
            save().catch(console.error);
          }}
        >
          {saving ? "Saving…" : "Export diagnostic report…"}
        </button>
        {notice ? <span role="status">{notice}</span> : null}
      </div>
    </details>
  );
}

function Tile({
  value,
  label,
  severity = "",
}: {
  readonly value: string;
  readonly label: string;
  readonly severity?: Severity;
}) {
  return (
    <div
      className={`task-diagnostics__tile${severity ? ` task-diagnostics__tile--${severity}` : ""}`}
    >
      <span className="task-diagnostics__tile-value">{value}</span>
      <span className="task-diagnostics__tile-label">{label}</span>
    </div>
  );
}
