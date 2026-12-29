import { useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { RuntimeSkillExposure, RuntimeSnapshot } from "@pi-gui/session-driver/runtime-types";
import type { SubagentSettings } from "@pi-gui/session-driver";
import type {
  AppView,
  DesktopAppState,
  ThemeMode,
  ThemePresetId,
  WorkspaceRecord,
} from "../../contracts/desktop-state";
import { updateSnapshot } from "./desktop-app-state";
import { getEffectiveModelRuntime } from "../features/settings/model-settings";
import type { CustomProviderConfig } from "../../contracts/ipc";
import { CustomizePage } from "../features/extensions/customize-page";
import { SettingsView, type SettingsSection } from "../features/settings/settings-view";
import {
  AGENT_TEST_SECTION_ID,
  CUSTOMIZE_SECTION_ID,
  SETTINGS_SECTIONS,
  settingsNavItems,
} from "../features/settings/settings-sections";
import { SettingsSelect } from "../features/settings/settings-controls";
import type { McpSettingsActions } from "../features/settings/settings-mcp-section";
import { useTranslation } from "../i18n";
import { SecondarySurface } from "./secondary-surface";
import { showActionFeedback } from "../ui/action-feedback";

interface SecondarySurfacesProps {
  readonly api: NonNullable<typeof window.piApp>;
  readonly snapshot: DesktopAppState;
  readonly setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>;
  readonly activeView: Extract<AppView, "settings" | "skills" | "extensions">;
  readonly rootWorkspaceOptions: readonly WorkspaceRecord[];
  readonly settingsSection: SettingsSection;
  readonly onSelectSettingsSection: (section: SettingsSection) => void;
  readonly settingsWorkspaceId: string;
  readonly onSelectSettingsWorkspace: (workspaceId: string) => void;
  readonly skillsWorkspaceId: string;
  readonly onSelectSkillsWorkspace: (workspaceId: string) => void;
  readonly extensionsWorkspaceId: string;
  readonly onSelectExtensionsWorkspace: (workspaceId: string) => void;
  readonly onBack: () => void;
  /** Settings and the Skills and extensions page are separate app views. */
  readonly onSelectView: (view: Extract<AppView, "settings" | "skills" | "extensions">) => void;
  readonly onTrySkill: (command: string) => void;
  /** Agent Test is a separate app view opened from the settings nav. */
  readonly onOpenAgentTest: () => void;
}

export function SecondarySurfaces({
  api,
  snapshot,
  setSnapshot,
  activeView,
  rootWorkspaceOptions,
  settingsSection,
  onSelectSettingsSection,
  settingsWorkspaceId,
  onSelectSettingsWorkspace,
  skillsWorkspaceId,
  onSelectSkillsWorkspace,
  extensionsWorkspaceId,
  onSelectExtensionsWorkspace,
  onBack,
  onSelectView,
  onTrySkill,
  onOpenAgentTest,
}: SecondarySurfacesProps) {
  const { t } = useTranslation();
  // Rebuilt only when the locale changes, so the nav list keeps a stable identity.
  const navItems = useMemo(() => settingsNavItems(t), [t]);

  const settingsWorkspace = settingsWorkspaceId
    ? rootWorkspaceOptions.find((workspace) => workspace.id === settingsWorkspaceId)
    : undefined;
  const skillsWorkspace = skillsWorkspaceId
    ? rootWorkspaceOptions.find((workspace) => workspace.id === skillsWorkspaceId)
    : undefined;
  const extensionsWorkspace = extensionsWorkspaceId
    ? rootWorkspaceOptions.find((workspace) => workspace.id === extensionsWorkspaceId)
    : undefined;
  const settingsRuntime = settingsWorkspace
    ? snapshot.runtimeByWorkspace[settingsWorkspace.id]
    : undefined;
  const settingsModelRuntime = getEffectiveModelRuntime(snapshot, settingsWorkspace);
  const skillsRuntime = skillsWorkspace
    ? snapshot.runtimeByWorkspace[skillsWorkspace.id]
    : undefined;
  const extensionsRuntime = extensionsWorkspace
    ? snapshot.runtimeByWorkspace[extensionsWorkspace.id]
    : undefined;
  const extensionsCommandCompatibility = extensionsWorkspace
    ? (snapshot.extensionCommandCompatibilityByWorkspace[extensionsWorkspace.id] ?? [])
    : [];

  const saveSetting = (action: () => Promise<DesktopAppState>) =>
    updateSnapshot(setSnapshot, action).then(
      (state) => {
        showActionFeedback(
          state.lastError ? "Could not save changes. Try again." : "Changes saved",
          state.lastError ? "error" : "success",
        );
        return state;
      },
      (error: unknown) => {
        showActionFeedback("Could not save changes. Try again.", "error");
        throw error;
      },
    );

  const handleSetDefaultModel = (provider: string, modelId: string) => {
    if (!settingsWorkspace) {
      return;
    }
    void saveSetting(() => api.setDefaultModel(settingsWorkspace.id, provider, modelId)).catch(
      (error: unknown) => {
        console.error("[renderer] setDefaultModel failed", error);
      },
    );
  };

  const handleSetThinkingLevel = (
    thinkingLevel: RuntimeSnapshot["settings"]["defaultThinkingLevel"],
  ) => {
    if (!settingsWorkspace) {
      return;
    }
    void saveSetting(() => api.setDefaultThinkingLevel(settingsWorkspace.id, thinkingLevel)).catch(
      (error: unknown) => {
        console.error("[renderer] setDefaultThinkingLevel failed", error);
      },
    );
  };

  const handleToggleComposerSuggestions = (enabled: boolean) => {
    void saveSetting(() => api.setComposerSuggestionsEnabled(enabled)).catch((error: unknown) => {
      console.error("[renderer] setComposerSuggestionsEnabled failed", error);
    });
  };

  const handleToggleSkillCommands = (enabled: boolean) => {
    if (!settingsWorkspace) {
      return;
    }
    void saveSetting(() => api.setEnableSkillCommands(settingsWorkspace.id, enabled)).catch(
      (error: unknown) => {
        console.error("[renderer] setEnableSkillCommands failed", error);
      },
    );
  };

  const handleSetScopedModelPatterns = (patterns: readonly string[]) => {
    if (!settingsWorkspace) {
      return;
    }
    void saveSetting(() => api.setScopedModelPatterns(settingsWorkspace.id, patterns)).catch(
      (error: unknown) => {
        console.error("[renderer] setScopedModelPatterns failed", error);
      },
    );
  };

  const handleSetModelSettingsScopeMode = (mode: "app-global" | "per-repo") => {
    void saveSetting(() => api.setModelSettingsScopeMode(mode)).catch((error: unknown) => {
      console.error("[renderer] setModelSettingsScopeMode failed", error);
    });
  };

  const subagentSaveQueue = useRef(Promise.resolve());
  const handleSetSubagentSettings = (settings: SubagentSettings) => {
    subagentSaveQueue.current = subagentSaveQueue.current
      .catch(() => undefined)
      .then(async () => {
        try {
          await saveSetting(() => api.setSubagentSettings(settings));
        } catch (error) {
          console.error("[renderer] setSubagentSettings failed", error);
        }
      });
  };

  // Login/logout progress or failure stays inside the provider card (design.md matrix).
  const [providerAction, setProviderAction] = useState<{
    providerId: string;
    phase: "busy" | "error";
    message?: string;
  } | null>(null);
  const handleLoginProvider = (providerId: string) => {
    if (!settingsWorkspace) {
      return;
    }
    setProviderAction({ providerId, phase: "busy", message: "Connecting…" });
    void updateSnapshot(setSnapshot, () => api.loginProvider(settingsWorkspace.id, providerId))
      .then(() => setProviderAction(null))
      .catch((error: unknown) => {
        console.error("[renderer] loginProvider failed", error);
        setProviderAction({
          providerId,
          phase: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      });
  };

  const handleLogoutProvider = (providerId: string) => {
    if (!settingsWorkspace) {
      return;
    }
    setProviderAction({ providerId, phase: "busy", message: "Signing out…" });
    void updateSnapshot(setSnapshot, () => api.logoutProvider(settingsWorkspace.id, providerId))
      .then(() => setProviderAction(null))
      .catch((error: unknown) => {
        console.error("[renderer] logoutProvider failed", error);
        setProviderAction({
          providerId,
          phase: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      });
  };

  const handleSetProviderApiKey = async (
    providerId: string,
    apiKey: string,
  ): Promise<string | undefined> => {
    if (!settingsWorkspace) {
      return t("settings.selectWorkspaceFirst");
    }
    const state = await updateSnapshot(setSnapshot, () =>
      api.setProviderApiKey(settingsWorkspace.id, providerId, apiKey),
    );
    return state.lastError;
  };

  const handleRemoveProviderApiKey = async (providerId: string): Promise<string | undefined> => {
    if (!settingsWorkspace) {
      return t("settings.selectWorkspaceFirst");
    }
    const state = await updateSnapshot(setSnapshot, () =>
      api.logoutProvider(settingsWorkspace.id, providerId),
    );
    return state.lastError;
  };

  const handleSaveCustomProvider = async (
    config: CustomProviderConfig,
  ): Promise<string | undefined> => {
    if (!settingsWorkspace) {
      return t("settings.selectWorkspaceFirst");
    }
    const state = await updateSnapshot(setSnapshot, () =>
      api.setCustomProvider(settingsWorkspace.id, config),
    );
    return state.lastError;
  };

  const handleDeleteCustomProvider = async (providerId: string): Promise<string | undefined> => {
    if (!settingsWorkspace) {
      return t("settings.selectWorkspaceFirst");
    }
    const state = await updateSnapshot(setSnapshot, () =>
      api.deleteCustomProvider(settingsWorkspace.id, providerId),
    );
    return state.lastError;
  };

  const updateSettingsWorkspace = async (
    update: (workspaceId: string) => Promise<DesktopAppState>,
  ): Promise<string | undefined> => {
    if (!settingsWorkspace) {
      return t("settings.selectWorkspaceFirst");
    }
    const state = await updateSnapshot(setSnapshot, () => update(settingsWorkspace.id));
    return state.lastError;
  };

  const mcpActions: McpSettingsActions = {
    onAddServer: (server) =>
      updateSettingsWorkspace((workspaceId) => api.addMcpServer(workspaceId, server)),
    onRemoveServer: (name) =>
      updateSettingsWorkspace((workspaceId) => api.removeMcpServer(workspaceId, name)),
    onSetServerEnabled: (scope, name, enabled) =>
      updateSettingsWorkspace((workspaceId) =>
        api.setMcpServerEnabled(workspaceId, scope, name, enabled),
      ),
    onSetServerExposure: (scope, name, exposure) =>
      updateSettingsWorkspace((workspaceId) =>
        api.setMcpServerExposure(workspaceId, scope, name, exposure),
      ),
    onSetToolExposure: (scope, name, tool, exposure) =>
      updateSettingsWorkspace((workspaceId) =>
        api.setMcpToolExposure(workspaceId, scope, name, tool, exposure),
      ),
    onSetCodemodeAlwaysOn: (alwaysOn) =>
      updateSettingsWorkspace((workspaceId) => api.setCodemodeAlwaysOn(workspaceId, alwaysOn)),
  };

  const handleToggleSkill = (filePath: string, enabled: boolean) => {
    if (!skillsWorkspace) {
      return;
    }
    void updateSnapshot(setSnapshot, () =>
      api.setSkillEnabled(skillsWorkspace.id, filePath, enabled),
    ).catch((error: unknown) => {
      console.error("[renderer] setSkillEnabled failed", error);
    });
  };

  const handleOpenSkillFolder = (filePath: string) => {
    if (!skillsWorkspace) {
      return;
    }
    void api.openSkillInFinder(skillsWorkspace.id, filePath).catch((error: unknown) => {
      console.error("[renderer] openSkillInFinder failed", error);
    });
  };

  const withSkillsWorkspace = (action: (workspaceId: string) => Promise<DesktopAppState>) => {
    if (!skillsWorkspace) return;
    void updateSnapshot(setSnapshot, () => action(skillsWorkspace.id))
      .then(() => undefined)
      .catch((error: unknown) => {
        console.error("[renderer] skill customization action failed", error);
      });
  };

  const handleSetSkillExposure = (filePath: string, exposure: RuntimeSkillExposure | null) => {
    withSkillsWorkspace((workspaceId) => api.setSkillExposure(workspaceId, filePath, exposure));
  };

  const handleSetSkillSetMembership = (filePath: string, setId: string) => {
    withSkillsWorkspace((workspaceId) => api.setSkillSetMembership(workspaceId, filePath, setId));
  };

  const handleCreateSkillSet = (name: string, mode: RuntimeSkillExposure) => {
    withSkillsWorkspace((workspaceId) => api.createSkillSet(workspaceId, name, mode));
  };

  const handleUpdateSkillSet = (
    setId: string,
    patch: { readonly name?: string; readonly mode?: RuntimeSkillExposure },
  ) => {
    withSkillsWorkspace((workspaceId) => api.updateSkillSet(workspaceId, setId, patch));
  };

  const handleDeleteSkillSet = (setId: string) => {
    withSkillsWorkspace((workspaceId) => api.deleteSkillSet(workspaceId, setId));
  };

  // Toggle failures stay next to the switch (design.md matrix).
  const [extensionToggleError, setExtensionToggleError] = useState<{
    filePath: string;
    message: string;
  } | null>(null);
  const handleToggleExtension = (filePath: string, enabled: boolean) => {
    if (!extensionsWorkspace) {
      return;
    }
    setExtensionToggleError(null);
    void updateSnapshot(setSnapshot, () =>
      api.setExtensionEnabled(extensionsWorkspace.id, filePath, enabled),
    )
      .then(() => setExtensionToggleError(null))
      .catch((error: unknown) => {
        console.error("[renderer] setExtensionEnabled failed", error);
        setExtensionToggleError({
          filePath,
          message: error instanceof Error ? error.message : String(error),
        });
      });
  };

  const handleOpenExtensionFolder = (filePath: string) => {
    if (!extensionsWorkspace) {
      return;
    }
    void api.openExtensionInFinder(extensionsWorkspace.id, filePath).catch((error: unknown) => {
      console.error("[renderer] openExtensionInFinder failed", error);
    });
  };

  const handleSetNotificationPreferences = (
    preferences: Partial<DesktopAppState["notificationPreferences"]>,
  ) => {
    void saveSetting(() => api.setNotificationPreferences(preferences)).catch((error: unknown) => {
      console.error("[renderer] setNotificationPreferences failed", error);
    });
  };

  const handleSetIntegratedTerminalShell = (shellPath: string) => {
    void saveSetting(() => api.setIntegratedTerminalShell(shellPath)).catch((error: unknown) => {
      console.error("[renderer] setIntegratedTerminalShell failed", error);
    });
  };

  const handleSetModelBehaviorInstructions = (instructions: string) => {
    void saveSetting(() => api.setModelBehaviorInstructions(instructions)).catch(
      (error: unknown) => {
        console.error("[renderer] setModelBehaviorInstructions failed", error);
      },
    );
  };

  const handleSetUiScalePercent = (percent: number) => {
    void saveSetting(() => api.setUiScalePercent(percent)).catch((error: unknown) => {
      console.error("[renderer] setUiScalePercent failed", error);
    });
  };

  const handleSetThemeMode = (mode: ThemeMode) => {
    void saveSetting(() => api.setThemeMode(mode)).catch((error: unknown) => {
      console.error("[renderer] setThemeMode failed", error);
    });
  };

  const handleSetThemePresetId = (presetId: ThemePresetId) => {
    void saveSetting(() => api.setThemePresetId(presetId)).catch((error: unknown) => {
      console.error("[renderer] setThemePresetId failed", error);
    });
  };

  const handleSetTextColor = (color: string | null) => {
    void saveSetting(() => api.setTextColor(color)).catch((error: unknown) => {
      console.error("[renderer] setTextColor failed", error);
    });
  };

  const handleSetAutoCompactThresholdPercent = (percent: number | null) => {
    void saveSetting(() => api.setAutoCompactThresholdPercent(percent)).catch((error: unknown) => {
      console.error("[renderer] setAutoCompactThresholdPercent failed", error);
    });
  };

  const customizeTab = activeView === "settings" ? undefined : activeView;
  const customizeWorkspace = customizeTab === "extensions" ? extensionsWorkspace : skillsWorkspace;
  const workspacePicker = (
    value: WorkspaceRecord | undefined,
    onChange: (workspaceId: string) => void,
  ) =>
    rootWorkspaceOptions.length > 0 ? (
      <SettingsSelect
        label={t("settings.workspace.label")}
        options={rootWorkspaceOptions.map((workspace) => ({
          value: workspace.id,
          label: workspace.name,
        }))}
        value={value?.id}
        onChange={onChange}
      />
    ) : null;

  return (
    <SecondarySurface
      activeNavId={customizeTab ? CUSTOMIZE_SECTION_ID : settingsSection}
      navItems={navItems}
      onBack={onBack}
      onSelectNav={(id) => {
        if (id === AGENT_TEST_SECTION_ID) {
          onOpenAgentTest();
          return;
        }
        if (id === CUSTOMIZE_SECTION_ID) {
          if (!customizeTab) onSelectView("skills");
          return;
        }
        const section = SETTINGS_SECTIONS.find((definition) => definition.id === id);
        if (!section) return;
        onSelectSettingsSection(section.id);
        if (customizeTab) onSelectView("settings");
      }}
      testId={customizeTab ? `${customizeTab}-surface` : "settings-surface"}
      title={t("settings.title")}
    >
      {customizeTab ? (
        <CustomizePage
          commandCompatibility={extensionsCommandCompatibility}
          extensionsRuntime={extensionsRuntime}
          skillsRuntime={skillsRuntime}
          tab={customizeTab}
          workspace={customizeWorkspace}
          workspacePicker={
            customizeTab === "extensions"
              ? workspacePicker(extensionsWorkspace, onSelectExtensionsWorkspace)
              : workspacePicker(skillsWorkspace, onSelectSkillsWorkspace)
          }
          onOpenExtensionFolder={handleOpenExtensionFolder}
          onOpenSkillFolder={handleOpenSkillFolder}
          localOnly={api.localOnly}
          onCreateSkillSet={handleCreateSkillSet}
          onDeleteSkillSet={handleDeleteSkillSet}
          onSetSkillExposure={handleSetSkillExposure}
          onSetSkillSetMembership={handleSetSkillSetMembership}
          onUpdateSkillSet={handleUpdateSkillSet}
          onRefresh={() => {
            if (!customizeWorkspace) return;
            void updateSnapshot(setSnapshot, () => api.refreshRuntime(customizeWorkspace.id)).catch(
              (error: unknown) => {
                console.error("[renderer] refreshRuntime failed", error);
              },
            );
          }}
          onSelectTab={onSelectView}
          onToggleExtension={handleToggleExtension}
          toggleError={extensionToggleError}
          onToggleSkill={handleToggleSkill}
          onTryCommand={onTrySkill}
        />
      ) : (
        <SettingsView
          onSelectSession={(target) => {
            void updateSnapshot(setSnapshot, () => api.selectSession(target))
              .then(onBack)
              .catch((error: unknown) => {
                showActionFeedback(error instanceof Error ? error.message : String(error), "error");
              });
          }}
          workspace={settingsWorkspace}
          runtime={
            // Providers reads the default model to flag its provider, so it needs the same
            // effective model settings as the Models page.
            settingsSection === "models" ||
            settingsSection === "providers" ||
            settingsSection === "subagents"
              ? settingsModelRuntime
              : settingsRuntime
          }
          platform={api.platform}
          headerAccessory={
            settingsSection === "providers" ||
            settingsSection === "mcp" ||
            settingsSection === "subagents" ||
            (settingsSection === "models" && snapshot.modelSettingsScopeMode === "per-repo")
              ? workspacePicker(settingsWorkspace, onSelectSettingsWorkspace)
              : undefined
          }
          section={settingsSection}
          notificationPreferences={snapshot.notificationPreferences}
          modelSettingsScopeMode={snapshot.modelSettingsScopeMode}
          subagentSettings={snapshot.subagentSettings}
          onSetSubagentSettings={handleSetSubagentSettings}
          integratedTerminalShell={snapshot.integratedTerminalShell}
          onLoginProvider={handleLoginProvider}
          providerAction={providerAction ?? undefined}
          onSelectSection={onSelectSettingsSection}
          onLogoutProvider={handleLogoutProvider}
          onSetProviderApiKey={handleSetProviderApiKey}
          onRemoveProviderApiKey={handleRemoveProviderApiKey}
          onSaveCustomProvider={handleSaveCustomProvider}
          onDeleteCustomProvider={handleDeleteCustomProvider}
          onSetModelSettingsScopeMode={handleSetModelSettingsScopeMode}
          onSetDefaultModel={handleSetDefaultModel}
          onRefreshModels={async () => {
            const state = await updateSnapshot(setSnapshot, () =>
              api.refreshRuntime(settingsWorkspace?.id, true),
            );
            if (state.lastError) throw new Error(state.lastError);
          }}
          onSetNotificationPreferences={handleSetNotificationPreferences}
          onSetIntegratedTerminalShell={handleSetIntegratedTerminalShell}
          modelBehaviorInstructions={snapshot.modelBehaviorInstructions}
          onSetModelBehaviorInstructions={handleSetModelBehaviorInstructions}
          uiScalePercent={snapshot.uiScalePercent}
          onSetUiScalePercent={handleSetUiScalePercent}
          autoCompactThresholdPercent={snapshot.autoCompactThresholdPercent}
          onSetAutoCompactThresholdPercent={handleSetAutoCompactThresholdPercent}
          themeMode={snapshot.themeMode}
          themePresetId={snapshot.themePresetId}
          textColor={snapshot.textColor}
          onSetThemeMode={handleSetThemeMode}
          onSetThemePresetId={handleSetThemePresetId}
          onSetTextColor={handleSetTextColor}
          onSetScopedModelPatterns={handleSetScopedModelPatterns}
          onSetThinkingLevel={handleSetThinkingLevel}
          onToggleSkillCommands={handleToggleSkillCommands}
          composerSuggestionsEnabled={snapshot.composerSuggestionsEnabled}
          onToggleComposerSuggestions={handleToggleComposerSuggestions}
          mcpActions={mcpActions}
        />
      )}
    </SecondarySurface>
  );
}
