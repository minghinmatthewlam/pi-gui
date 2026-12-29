import { useEffect, useState } from "react";
import type { McpServersSnapshot } from "../../../contracts/ipc";
import { useTranslation } from "../../i18n";
import { PlugIcon } from "../../ui/icons";

/**
 * MCP inventory pill for the primary sidebar footer. Configuration comes from
 * the existing safe bridge; the snapshot carries no live connection state, so
 * rows only reflect enabled/disabled configuration — never infer a live
 * connection from it.
 */
export function McpStatus({
  workspaceId,
  onOpenSettings,
}: {
  readonly workspaceId?: string;
  readonly onOpenSettings?: (workspaceId?: string, section?: "mcp") => void;
}) {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState<{ workspaceId: string; snapshot: McpServersSnapshot }>();
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => window.piApp?.onWindowFocused(() => setRevision((value) => value + 1)), []);
  useEffect(() => {
    setFailed(false);
    const api = window.piApp;
    if (!api || !workspaceId) return;
    let active = true;
    api.listMcpServers(workspaceId).then(
      (snapshot) => {
        if (active) setLoaded({ workspaceId, snapshot });
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [workspaceId, revision]);
  const snapshot = loaded && loaded.workspaceId === workspaceId ? loaded.snapshot : undefined;
  const localOnly = window.piApp?.localOnly === true;
  const servers = snapshot?.servers ?? [];
  const enabled = localOnly ? 0 : servers.filter((server) => server.enabled).length;
  return (
    <details
      className="mcp-status"
      data-testid="mcp-status"
      onToggle={(event) => {
        if (event.currentTarget.open) setRevision((value) => value + 1);
      }}
    >
      <summary
        className="mcp-status__pill"
        aria-label={t("mcp.sidebar.summary", { enabled, total: servers.length })}
      >
        <PlugIcon />
        <span className="mcp-status__label">MCP</span>
        <span className="mcp-status__count">
          · {enabled}/{servers.length}
        </span>
      </summary>
      <div className="mcp-status__panel">
        <div className="mcp-status__panel-head">
          <strong>
            {t("mcp.status.connectedTitle")} ({enabled}/{servers.length})
          </strong>
          {enabled > 0 && !localOnly ? (
            <span className="mcp-status__active">
              {t("mcp.status.activeCount", { count: enabled })}
            </span>
          ) : null}
        </div>
        {failed ? (
          <p role="alert">{t("mcp.status.failed")}</p>
        ) : !snapshot ? (
          <p>{t("mcp.status.loading")}</p>
        ) : (
          <>
            {servers.length === 0 ? (
              <p>{t("mcp.status.empty")}</p>
            ) : (
              <ul>
                {servers.map((server) => (
                  <li key={`${server.scope}:${server.name}`}>
                    <span
                      className={`mcp-status__dot${server.enabled && !localOnly ? " mcp-status__dot--enabled" : ""}`}
                      aria-hidden="true"
                    />
                    <span className="mcp-status__name">{server.name}</span>
                    <span className="mcp-status__transport">{server.transport}</span>
                    <span className="mcp-status__state">
                      {t(
                        server.enabled
                          ? localOnly
                            ? "mcp.status.notLoaded"
                            : "mcp.status.enabled"
                          : "mcp.status.disabled",
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p>{t(localOnly ? "mcp.status.localOnly" : "mcp.status.hint")}</p>
            {snapshot.errors.length > 0 && <p role="alert">{t("mcp.status.configError")}</p>}
            {workspaceId && onOpenSettings ? (
              <button
                type="button"
                className="mcp-status__open-settings"
                onClick={() => onOpenSettings(workspaceId, "mcp")}
              >
                {t("mcp.status.openSettings")}
              </button>
            ) : null}
          </>
        )}
      </div>
    </details>
  );
}
