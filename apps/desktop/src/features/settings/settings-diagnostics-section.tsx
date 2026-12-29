import { useCallback, useEffect, useState } from "react";
import type { AgentDiagnostics } from "../../../contracts/agent-diagnostics";
import { useI18n } from "../../i18n";
import { SettingsGroup, SettingsRow } from "./settings-utils";

/** Deterministic byte size for the diagnostics summary; counts, never payloads. */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.trunc(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Read-only health view: counts from the local lifecycle audit plus the folder that holds the
 * audit and crash logs. It reads once on mount; opening the folder is the only action.
 */
export function SettingsDiagnosticsSection() {
  const { t } = useI18n();
  const [diagnostics, setDiagnostics] = useState<AgentDiagnostics | undefined>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    const api = window.piApp;
    if (!api) {
      setFailed(true);
      return;
    }
    void api
      .getAgentDiagnostics()
      .then((value) => {
        if (active) setDiagnostics(value);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const openFolder = useCallback(() => {
    const api = window.piApp;
    if (api) void api.openAgentDiagnosticsFolder().catch(() => setFailed(true));
  }, []);

  const summary = diagnostics?.summary;
  return (
    <SettingsGroup
      title={t("settings.diagnostics.title")}
      description={t("settings.diagnostics.description")}
      icon="pulse"
    >
      <SettingsRow
        title={t("settings.diagnostics.summary.title")}
        description={
          summary
            ? t("settings.diagnostics.summary.value", {
                approvals: summary.approvals,
                denials: summary.denials,
                compactions: summary.compactions,
                overflows: summary.contextOverflows,
                saved: formatBytes(summary.contextSavedBytes),
              })
            : failed
              ? t("settings.diagnostics.unavailable")
              : t("settings.diagnostics.loading")
        }
      >
        <div className="settings-row__actions">
          <button
            type="button"
            className="button button--secondary"
            data-testid="open-diagnostics-folder"
            disabled={!diagnostics}
            onClick={openFolder}
          >
            {t("settings.diagnostics.openFolder")}
          </button>
        </div>
      </SettingsRow>
      {diagnostics && (
        <SettingsRow
          title={t("settings.diagnostics.path.title")}
          description={diagnostics.auditPath}
        />
      )}
    </SettingsGroup>
  );
}
