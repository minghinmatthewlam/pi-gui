import type { ReactNode } from "react";
import type {
  RuntimeSettingsSnapshot,
  RuntimeSnapshot,
} from "@pi-gui/session-driver/runtime-types";
import type { SubagentSettings } from "@pi-gui/session-driver";
import type {
  ModelSettingsScopeMode,
  NotificationPreferences,
  ThemeMode,
  ThemePresetId,
  WorkspaceRecord,
} from "../../../contracts/desktop-state";
import type { CustomProviderConfig } from "../../../contracts/ipc";
import { useTranslation } from "../../i18n";
import { SettingsAboutSection } from "./settings-about-section";
import { SettingsAppearanceSection } from "./settings-appearance-section";
import { SettingsAdaptationSection } from "./settings-adaptation-section";
import { SettingsBehaviorSection } from "./settings-behavior-section";
import { SettingsDiagnosticsSection } from "./settings-diagnostics-section";
import { SettingsGeneralSection } from "./settings-general-section";
import { type McpSettingsActions, SettingsMcpSection } from "./settings-mcp-section";
import { SettingsModelsSection } from "./settings-models-section";
import { SettingsNotificationsSection } from "./settings-notifications-section";
import { SettingsProvidersSection } from "./settings-providers-section";
import { type SettingsSection, settingsSectionDefinition } from "./settings-sections";
import { SettingsShortcutsSection } from "./settings-shortcuts-section";
import { SettingsSubagentsSection } from "./settings-subagents-section";
import { UsageStatsView } from "../usage-stats/usage-stats-view";

export type { SettingsSection } from "./settings-sections";

interface SettingsViewProps {
  readonly workspace?: WorkspaceRecord;
  readonly runtime?: RuntimeSnapshot;
  readonly section: SettingsSection;
  readonly platform: NodeJS.Platform;
  /** Shown beside the page title, such as the workspace a page edits. */
  readonly headerAccessory?: ReactNode;
  readonly onSelectSection: (section: SettingsSection) => void;
  readonly onSelectSession: (target: { workspaceId: string; sessionId: string }) => void;
  readonly notificationPreferences: NotificationPreferences;
  readonly modelSettingsScopeMode: ModelSettingsScopeMode;
  readonly subagentSettings: SubagentSettings;
  readonly onSetSubagentSettings: (settings: SubagentSettings) => void;
  readonly integratedTerminalShell: string;
  readonly onSetModelSettingsScopeMode: (mode: ModelSettingsScopeMode) => void;
  readonly onRefreshModels: () => Promise<void>;
  readonly onSetDefaultModel: (provider: string, modelId: string) => void;
  readonly onSetThinkingLevel: (
    thinkingLevel: RuntimeSettingsSnapshot["defaultThinkingLevel"],
  ) => void;
  readonly onToggleSkillCommands: (enabled: boolean) => void;
  readonly composerSuggestionsEnabled: boolean;
  readonly onToggleComposerSuggestions: (enabled: boolean) => void;
  readonly onSetScopedModelPatterns: (patterns: readonly string[]) => void;
  readonly onLoginProvider: (providerId: string) => void;
  readonly onLogoutProvider: (providerId: string) => void;
  readonly providerAction?: {
    readonly providerId: string;
    readonly phase: "busy" | "error";
    readonly message?: string;
  };
  readonly onSetProviderApiKey: (providerId: string, apiKey: string) => Promise<string | undefined>;
  readonly onRemoveProviderApiKey: (providerId: string) => Promise<string | undefined>;
  readonly onSaveCustomProvider: (config: CustomProviderConfig) => Promise<string | undefined>;
  readonly onDeleteCustomProvider: (providerId: string) => Promise<string | undefined>;
  readonly onSetNotificationPreferences: (preferences: Partial<NotificationPreferences>) => void;
  readonly onSetIntegratedTerminalShell: (shellPath: string) => void;
  readonly modelBehaviorInstructions: string;
  readonly onSetModelBehaviorInstructions: (instructions: string) => void;
  readonly uiScalePercent: number;
  readonly onSetUiScalePercent: (percent: number) => void;
  /** Global auto-compaction threshold (% of the context window); undefined follows pi's settings. */
  readonly autoCompactThresholdPercent: number | undefined;
  readonly onSetAutoCompactThresholdPercent: (percent: number | null) => void;
  readonly themeMode: ThemeMode;
  readonly themePresetId: ThemePresetId;
  readonly textColor: string | undefined;
  readonly onSetThemeMode: (mode: ThemeMode) => void;
  readonly onSetThemePresetId: (presetId: ThemePresetId) => void;
  readonly onSetTextColor: (color: string | null) => void;
  readonly mcpActions: McpSettingsActions;
}

export function SettingsView({
  workspace,
  runtime,
  section,
  platform,
  headerAccessory,
  onSelectSection,
  onSelectSession,
  notificationPreferences,
  modelSettingsScopeMode,
  subagentSettings,
  onSetSubagentSettings,
  integratedTerminalShell,
  onSetModelSettingsScopeMode,
  onSetDefaultModel,
  onRefreshModels,
  onSetThinkingLevel,
  onToggleSkillCommands,
  composerSuggestionsEnabled,
  onToggleComposerSuggestions,
  onSetScopedModelPatterns,
  onLoginProvider,
  providerAction,
  onLogoutProvider,
  onSetProviderApiKey,
  onRemoveProviderApiKey,
  onSaveCustomProvider,
  onDeleteCustomProvider,
  onSetNotificationPreferences,
  onSetIntegratedTerminalShell,
  modelBehaviorInstructions,
  onSetModelBehaviorInstructions,
  uiScalePercent,
  onSetUiScalePercent,
  autoCompactThresholdPercent,
  onSetAutoCompactThresholdPercent,
  themeMode,
  themePresetId,
  textColor,
  onSetThemeMode,
  onSetThemePresetId,
  onSetTextColor,
  mcpActions,
}: SettingsViewProps) {
  const { t } = useTranslation();
  const definition = settingsSectionDefinition(section);
  const header = (
    <header className="view-header">
      <div>
        <h1 className="view-header__title">{t(definition.titleKey)}</h1>
        <p className="view-header__body">
          {t(definition.descriptionKey, {
            workspace: workspace?.name ?? t("settings.thisWorkspace"),
          })}
        </p>
      </div>
      {headerAccessory ? <div className="view-header__actions">{headerAccessory}</div> : null}
    </header>
  );

  if (!workspace && definition.needsWorkspace) {
    return (
      <section className="canvas">
        <div className="conversation settings-view">
          {header}
          <div className="settings-group">
            <div className="settings-row">
              <div className="settings-row__label">
                <div className="settings-row__title">{t("settings.selectWorkspace.title")}</div>
                <div className="settings-row__description">
                  {t("settings.selectWorkspace.body")}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="canvas">
      <div className="conversation settings-view">
        {header}

        <div className="settings-grid">
          {section === "general" ? (
            <SettingsGeneralSection
              runtime={runtime}
              modelSettingsScopeMode={modelSettingsScopeMode}
              integratedTerminalShell={integratedTerminalShell}
              onSetModelSettingsScopeMode={onSetModelSettingsScopeMode}
              onSetIntegratedTerminalShell={onSetIntegratedTerminalShell}
              onToggleSkillCommands={onToggleSkillCommands}
              composerSuggestionsEnabled={composerSuggestionsEnabled}
              onToggleComposerSuggestions={onToggleComposerSuggestions}
              autoCompactThresholdPercent={autoCompactThresholdPercent}
              onSetAutoCompactThresholdPercent={onSetAutoCompactThresholdPercent}
            />
          ) : null}

          {section === "appearance" ? (
            <SettingsAppearanceSection
              uiScalePercent={uiScalePercent}
              onSetUiScalePercent={onSetUiScalePercent}
              themeMode={themeMode}
              themePresetId={themePresetId}
              textColor={textColor}
              onSetThemeMode={onSetThemeMode}
              onSetThemePresetId={onSetThemePresetId}
              onSetTextColor={onSetTextColor}
            />
          ) : null}

          {section === "shortcuts" ? <SettingsShortcutsSection platform={platform} /> : null}

          {section === "usage" ? <UsageStatsView /> : null}

          {section === "about" ? <SettingsAboutSection /> : null}

          {section === "providers" ? (
            <SettingsProvidersSection
              runtime={runtime}
              onLoginProvider={onLoginProvider}
              onLogoutProvider={onLogoutProvider}
              providerAction={providerAction}
              onSetProviderApiKey={onSetProviderApiKey}
              onRemoveProviderApiKey={onRemoveProviderApiKey}
              onSaveCustomProvider={onSaveCustomProvider}
              onDeleteCustomProvider={onDeleteCustomProvider}
            />
          ) : null}

          {section === "models" ? (
            <SettingsModelsSection
              runtime={runtime}
              onOpenProviders={() => onSelectSection("providers")}
              onSetDefaultModel={onSetDefaultModel}
              onRefreshModels={onRefreshModels}
              onSetScopedModelPatterns={onSetScopedModelPatterns}
              onSetThinkingLevel={onSetThinkingLevel}
            />
          ) : null}

          {section === "subagents" ? (
            <SettingsSubagentsSection
              onChange={onSetSubagentSettings}
              runtime={runtime}
              settings={subagentSettings}
            />
          ) : null}

          {section === "behavior" ? (
            <SettingsBehaviorSection
              modelBehaviorInstructions={modelBehaviorInstructions}
              onSetModelBehaviorInstructions={onSetModelBehaviorInstructions}
            />
          ) : null}

          {section === "mcp" && workspace ? (
            <SettingsMcpSection actions={mcpActions} workspaceId={workspace.id} />
          ) : null}

          {section === "adaptation" && workspace ? (
            <SettingsAdaptationSection workspaceId={workspace.id} />
          ) : null}

          {section === "diagnostics" ? <SettingsDiagnosticsSection /> : null}

          {section === "notifications" ? (
            <SettingsNotificationsSection
              onSelectSession={onSelectSession}
              notificationPreferences={notificationPreferences}
              onSetNotificationPreferences={onSetNotificationPreferences}
            />
          ) : null}
        </div>
      </div>
    </section>
  );
}
