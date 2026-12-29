import { useTranslation, type MessageKey, type Translate } from "../../i18n";
import { useCallback, useEffect, useState } from "react";
import type {
  McpServerExposure,
  McpServerRecord,
  McpServerScope,
  McpServersSnapshot,
  NewMcpServerInput,
} from "../../../contracts/ipc";
import { MCP_EXPOSURE_OPTIONS, mcpServerPromptCost, type McpPromptCost } from "./mcp-exposure";
import { SettingsSegmented, SettingsSelect, SettingsSwitch } from "./settings-controls";
import { SettingsGroup, SettingsRow } from "./settings-utils";

/** Each returns the error to show, or undefined when the change was saved. */
export interface McpSettingsActions {
  readonly onAddServer: (server: NewMcpServerInput) => Promise<string | undefined>;
  readonly onRemoveServer: (name: string) => Promise<string | undefined>;
  readonly onSetServerEnabled: (
    scope: McpServerScope,
    name: string,
    enabled: boolean,
  ) => Promise<string | undefined>;
  readonly onSetServerExposure: (
    scope: McpServerScope,
    name: string,
    exposure: McpServerExposure,
  ) => Promise<string | undefined>;
  readonly onSetToolExposure: (
    scope: McpServerScope,
    name: string,
    tool: string,
    exposure: McpServerExposure | null,
  ) => Promise<string | undefined>;
  readonly onSetCodemodeAlwaysOn: (alwaysOn: boolean) => Promise<string | undefined>;
}

interface SettingsMcpSectionProps {
  readonly workspaceId: string;
  readonly actions: McpSettingsActions;
}

export function SettingsMcpSection({ workspaceId, actions }: SettingsMcpSectionProps) {
  const { t } = useTranslation();

  // Tagged with its workspace: after a switch, the old list (whose buttons would act on the new
  // workspace) is gone at once, until the new one loads.
  const [loaded, setLoaded] = useState<
    { readonly workspaceId: string; readonly snapshot: McpServersSnapshot } | undefined
  >();
  const snapshot = loaded?.workspaceId === workspaceId ? loaded.snapshot : undefined;
  const [error, setError] = useState<string | undefined>();
  const [pending, setPending] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => setError(undefined), [workspaceId]);

  // pi in the terminal may have edited mcp.json while the app was in the background.
  useEffect(() => window.piApp?.onWindowFocused(() => setReloadKey((key) => key + 1)), []);

  useEffect(() => {
    const api = window.piApp;
    if (!api) return;
    let cancelled = false;
    api
      .listMcpServers(workspaceId)
      .then((next) => {
        if (!cancelled) setLoaded({ workspaceId, snapshot: next });
      })
      .catch((loadError: unknown) => {
        if (!cancelled) setError(errorText(loadError));
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, reloadKey]);

  /** Runs one change, shows its error, and re-reads the files either way. */
  const apply = useCallback(async (change: () => Promise<string | undefined>) => {
    setPending(true);
    try {
      const failure = await change();
      setError(failure);
      return failure;
    } catch (changeError) {
      const failure = errorText(changeError);
      setError(failure);
      return failure;
    } finally {
      setPending(false);
      setReloadKey((key) => key + 1);
    }
  }, []);

  const run = useCallback(
    (change: () => Promise<string | undefined>) => {
      apply(change).catch((changeError: unknown) => setError(errorText(changeError)));
    },
    [apply],
  );

  const servers = snapshot?.servers ?? [];
  const problems = [...(error ? [error] : []), ...(snapshot?.errors ?? [])];
  const globalConfigPath = snapshot?.globalConfigPath ?? t("mcp.globalConfig");

  return (
    <>
      <SettingsGroup
        title={t("ui.servers")}
        description={t("ui.sharedWithPiInTheTerminalValuePlusThisProjectSPi", {
          globalConfigPath: globalConfigPath,
        })}
        icon="server"
      >
        {problems.map((problem) => (
          <div className="settings-row" key={problem}>
            <span className="settings-row__description settings-warning">{problem}</span>
          </div>
        ))}
        {snapshot && servers.length === 0 ? (
          <div className="settings-row" data-testid="mcp-servers-empty">
            <span className="settings-row__description">
              {t("ui.noMCPServersYetServersComeFromValueWhichPiInThe", {
                globalConfigPath: globalConfigPath,
              })}
            </span>
          </div>
        ) : null}
        {servers.map((server) => (
          <McpServerRow
            disabled={pending}
            key={`${server.scope}:${server.name}`}
            server={server}
            onRemove={() => {
              if (window.confirm(removeServerQuestion(server, t))) {
                run(() => actions.onRemoveServer(server.name));
              }
            }}
            onToggle={(enabled) =>
              run(() => actions.onSetServerEnabled(server.scope, server.name, enabled))
            }
            onSetExposure={(exposure) =>
              run(() => actions.onSetServerExposure(server.scope, server.name, exposure))
            }
            onSetToolExposure={(tool, exposure) =>
              apply(() => actions.onSetToolExposure(server.scope, server.name, tool, exposure))
            }
          />
        ))}
      </SettingsGroup>

      <AddMcpServerForm
        configPath={globalConfigPath}
        disabled={pending}
        onAdd={(server) => apply(() => actions.onAddServer(server))}
      />

      <SettingsGroup title={t("ui.codeMode")} icon="code">
        <SettingsRow
          title={t("ui.alwaysOn")}
          description={t("ui.letsTheModelRunScriptsThatCallToolsTurningItOnAlso")}
        >
          <SettingsSwitch
            checked={snapshot?.codemodeAlwaysOn ?? false}
            disabled={pending || !snapshot}
            label={t("ui.codeModeAlwaysOn")}
            onChange={(alwaysOn) => run(() => actions.onSetCodemodeAlwaysOn(alwaysOn))}
          />
        </SettingsRow>
      </SettingsGroup>
    </>
  );
}

function exposureOptions(t: Translate) {
  return MCP_EXPOSURE_OPTIONS.map((value) => ({
    value,
    label: t(`mcp.exposure.${value}` as MessageKey),
  }));
}

function exposureDescriptionKey(exposure: McpServerExposure): MessageKey {
  switch (exposure) {
    case "codemode":
      return "mcp.exposure.codemode.description";
    case "deferred":
      return "mcp.exposure.deferred.description";
    case "direct":
      return "mcp.exposure.direct.description";
    case "hidden":
      return "mcp.exposure.hidden.description";
  }
}

function promptCostText(t: Translate, cost: McpPromptCost): string {
  if (cost.directTools && cost.indirect) {
    return t("mcp.promptCostDirectCatalog", { tokens: cost.catalogTokens });
  }
  if (cost.directTools) return t("mcp.promptCostDirect");
  if (cost.indirect) return t("mcp.promptCostIndirect", { tokens: cost.catalogTokens });
  return t("mcp.promptCostOff");
}

function McpServerRow({
  server,
  disabled,
  onToggle,
  onSetExposure,
  onSetToolExposure,
  onRemove,
}: {
  readonly server: McpServerRecord;
  readonly disabled: boolean;
  readonly onToggle: (enabled: boolean) => void;
  readonly onSetExposure: (exposure: McpServerExposure) => void;
  readonly onSetToolExposure: (
    tool: string,
    exposure: McpServerExposure | null,
  ) => Promise<string | undefined>;
  readonly onRemove: () => void;
}) {
  const { t } = useTranslation();
  const [draftTool, setDraftTool] = useState("");
  const [draftExposure, setDraftExposure] = useState<McpServerExposure>("deferred");

  const target =
    server.transport === "http"
      ? (server.url ?? "")
      : [server.command ?? "", ...(server.args ?? []).map(quoteArgument)].join(" ");
  const exposure = server.exposure ?? "codemode";
  const cost = mcpServerPromptCost(server);
  const overrides = Object.entries(server.toolExposure ?? {});
  const options = exposureOptions(t);
  const addOverride = () => {
    const tool = draftTool.trim();
    if (!tool) return;
    void onSetToolExposure(tool, draftExposure)
      .then((failure) => {
        if (!failure) setDraftTool("");
      })
      .catch(() => undefined);
  };
  return (
    <div className="settings-row" data-testid="mcp-server-row" data-server-name={server.name}>
      <div className="settings-row__label">
        <div className="settings-row__title">{server.name}</div>
        {server.description ? (
          <div className="settings-row__description">{server.description}</div>
        ) : null}
        <div className="settings-row__description">
          {server.scope === "project" ? t("ui.thisProjectValue", { target: target }) : target}
        </div>
        <div className="settings-row__description">
          {t("mcp.exposure")}:{" "}
          <SettingsSelect<McpServerExposure>
            disabled={disabled}
            label={t("mcp.exposureFor", { name: server.name })}
            options={options}
            value={exposure}
            onChange={onSetExposure}
          />
        </div>
        <div className="settings-row__description" data-testid="mcp-exposure-description">
          {t(exposureDescriptionKey(exposure))}
        </div>
        <div className="settings-row__description" data-testid="mcp-server-cost">
          {t("mcp.promptCost")}: {promptCostText(t, cost)}
        </div>
        <div className="mcp-tool-overrides" data-testid="mcp-tool-overrides">
          <div className="settings-row__description">
            {t("mcp.toolOverrides")} — {t("mcp.toolOverridesHint")}
          </div>
          {overrides.map(([tool, override]) => (
            <div
              className="mcp-tool-override"
              data-testid="mcp-tool-override"
              data-tool-name={tool}
              key={tool}
            >
              <code className="mcp-tool-override__name">{tool}</code>
              <SettingsSelect<McpServerExposure>
                disabled={disabled}
                label={t("mcp.toolOverrideFor", { server: server.name, tool })}
                options={options}
                value={override}
                onChange={(next) => {
                  void onSetToolExposure(tool, next).catch(() => undefined);
                }}
              />
              <button
                aria-label={t("mcp.removeToolOverride", { tool })}
                className="button button--secondary"
                disabled={disabled}
                type="button"
                onClick={() => {
                  void onSetToolExposure(tool, null).catch(() => undefined);
                }}
              >
                {t("mcp.toolOverrideRemove")}
              </button>
            </div>
          ))}
          <div className="mcp-tool-override mcp-tool-override--add">
            <input
              aria-label={t("mcp.toolOverrideName")}
              className="settings-text-input"
              disabled={disabled}
              placeholder={t("mcp.toolOverridePlaceholder")}
              value={draftTool}
              onChange={(event) => setDraftTool(event.currentTarget.value)}
            />
            <SettingsSelect<McpServerExposure>
              disabled={disabled}
              label={t("mcp.toolOverrideNewExposure", { server: server.name })}
              options={options}
              value={draftExposure}
              onChange={setDraftExposure}
            />
            <button
              className="button button--secondary"
              disabled={disabled || draftTool.trim() === ""}
              type="button"
              onClick={addOverride}
            >
              {t("mcp.toolOverrideAdd")}
            </button>
          </div>
        </div>
      </div>
      <div className="settings-row__actions">
        {server.scope === "global" ? (
          <button
            className="button button--secondary"
            disabled={disabled}
            type="button"
            onClick={onRemove}
          >
            {t("settings.common.remove")}
          </button>
        ) : null}
        <SettingsSwitch
          checked={server.enabled}
          disabled={disabled}
          label={t("ui.enableValue4", { name: server.name })}
          onChange={onToggle}
        />
      </div>
    </div>
  );
}

/** Removing deletes the whole entry, including the settings the list never shows. */
export function removeServerQuestion(server: McpServerRecord, t: Translate): string {
  const question = t("mcp.remove", { name: server.name });
  return server.hasHiddenSettings ? t("mcp.removeHidden", { question: question }) : question;
}

type ServerKind = "command" | "url";

function AddMcpServerForm({
  configPath,
  disabled,
  onAdd,
}: {
  readonly configPath: string;
  readonly disabled: boolean;
  readonly onAdd: (server: NewMcpServerInput) => Promise<string | undefined>;
}) {
  const { t } = useTranslation();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [kind, setKind] = useState<ServerKind>("command");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [url, setUrl] = useState("");

  const ready = name.trim() !== "" && (kind === "command" ? command.trim() : url.trim()) !== "";

  const submit = async () => {
    const named = description.trim()
      ? { name: name.trim(), description: description.trim() }
      : { name: name.trim() };
    const server: NewMcpServerInput =
      kind === "command"
        ? { ...named, command: command.trim(), args: splitArguments(args) }
        : { ...named, url: url.trim() };
    if (!(await onAdd(server))) {
      setName("");
      setDescription("");
      setCommand("");
      setArgs("");
      setUrl("");
    }
  };

  return (
    <SettingsGroup
      title={t("ui.addServer")}
      description={t("ui.savedToValue", { configPath: configPath })}
      icon="plus"
    >
      <SettingsRow title={t("ui.name")}>
        <input
          aria-label={t("ui.serverName")}
          className="settings-text-input"
          disabled={disabled}
          placeholder="docs"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </SettingsRow>
      <SettingsRow
        title={t("ui.whatItDoes")}
        description={t("ui.optionalPiTellsTheModelAboutTheServerWithIt")}
      >
        <input
          aria-label={t("ui.serverDescription")}
          className="settings-text-input"
          disabled={disabled}
          placeholder={t("ui.searchesTheTeamSDocs")}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
      </SettingsRow>
      <SettingsRow title={t("ui.type")}>
        <SettingsSegmented<ServerKind>
          label={t("ui.serverType")}
          options={[
            { value: "command", label: t("ui.command") },
            { value: "url", label: "URL" },
          ]}
          value={kind}
          onChange={setKind}
        />
      </SettingsRow>
      {kind === "command" ? (
        <>
          <SettingsRow
            title={t("ui.command")}
            description={t("ui.startedOnThisMachineForEachThread")}
          >
            <input
              aria-label={t("ui.serverCommand")}
              className="settings-text-input"
              disabled={disabled}
              placeholder="npx"
              value={command}
              onChange={(event) => setCommand(event.target.value)}
            />
          </SettingsRow>
          <SettingsRow
            title={t("ui.arguments")}
            description={t("ui.separatedBySpacesQuoteAnArgumentThatContainsSpaces")}
          >
            <input
              aria-label={t("ui.serverArguments")}
              className="settings-text-input"
              disabled={disabled}
              placeholder="-y @modelcontextprotocol/server-filesystem ."
              value={args}
              onChange={(event) => setArgs(event.target.value)}
            />
          </SettingsRow>
        </>
      ) : (
        <SettingsRow title="URL" description={t("ui.aStreamableHTTPServerIfItNeedsASignInTypeMcp")}>
          <input
            aria-label={t("ui.serverURL")}
            className="settings-text-input"
            disabled={disabled}
            placeholder="https://example.com/mcp"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
        </SettingsRow>
      )}
      <div className="settings-row">
        <span className="settings-row__description">
          {t("ui.openThreadsReloadToStartItAddEnvOrHeadersInThe")}
        </span>
        <div className="settings-row__control">
          <button
            className="button"
            disabled={disabled || !ready}
            type="button"
            onClick={() => {
              submit().catch(() => undefined);
            }}
          >
            {t("ui.addServer")}
          </button>
        </div>
      </div>
    </SettingsGroup>
  );
}

/** Splits on spaces, keeping quoted parts ("a b" or 'a b') together. */
export function splitArguments(text: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: string | undefined;
  let started = false;
  for (const char of text) {
    if (quote) {
      if (char === quote) quote = undefined;
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) args.push(current);
      current = "";
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (started) args.push(current);
  return args;
}

function quoteArgument(arg: string): string {
  return arg === "" || /\s/.test(arg) ? JSON.stringify(arg) : arg;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
