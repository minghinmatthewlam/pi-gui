import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { RuntimeSnapshot } from "@pi-gui/session-driver/runtime-types";
import type { AppView, DesktopAppState, WorkspaceRecord } from "../desktop-state";
import { updateSnapshot } from "./desktop-app-state";
import { getEffectiveModelRuntime } from "../model-settings";
import {
  type CustomProviderConfig,
  type DesktopNotificationPermissionStatus,
  type OversizedBackgroundImage,
} from "../ipc";
import { SkillsView } from "../skills-view";
import { ExtensionsView } from "../extensions-view";
import { SettingsView, type SettingsSection } from "../settings-view";
import { SecondarySurface } from "../secondary-surface";
import type { BackgroundImageSettings, BackgroundImageSourceStatus } from "../background-image";
import {
  base64ToBlob,
  blobToBase64,
  compressBackgroundImage,
  currentScreenSize,
} from "../background-image-compression";
import { BackgroundImageCompressionDialog } from "../background-image-compression-dialog";
import { useTranslation } from "../i18n";

const settingsNavIds = ["appearance", "general", "providers", "models", "notifications"] as const;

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
  readonly backgroundImageSourceStatus: BackgroundImageSourceStatus;
  readonly onBack: () => void;
  readonly onTrySkill: (command: string) => void;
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
  backgroundImageSourceStatus,
  onBack,
  onTrySkill,
}: SecondarySurfacesProps) {
  const [notificationPermissionStatus, setNotificationPermissionStatus] =
    useState<DesktopNotificationPermissionStatus>("unknown");
  const [notificationPermissionPending, setNotificationPermissionPending] = useState(false);
  const { t } = useTranslation();
  // Labels are rebuilt on every render so they follow a language change without
  // a remount; the ids stay stable for `onSelectNav`.`
  const settingsNav = settingsNavIds.map((id) => ({ id, label: t(`settings.nav.${id}`) }));
  const [backgroundImageError, setBackgroundImageError] = useState<string>();
  // Set when the picked file is too large to copy as-is; the dialog below asks
  // whether to cache a compressed copy instead.
  const [oversizedBackgroundImage, setOversizedBackgroundImage] =
    useState<OversizedBackgroundImage>();
  const [compressingBackgroundImage, setCompressingBackgroundImage] = useState(false);
  const [compressionError, setCompressionError] = useState<string>();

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

  useEffect(() => {
    const piApi = window.piApp;
    if (!piApi?.onNotificationPermissionStatusChanged) {
      return;
    }
    return piApi.onNotificationPermissionStatusChanged((status) => {
      setNotificationPermissionStatus(status);
    });
  }, []);

  const refreshNotificationPermissionStatus = useCallback(() => {
    if (!api.getNotificationPermissionStatus) {
      return Promise.resolve("unknown" as DesktopNotificationPermissionStatus);
    }
    return api.getNotificationPermissionStatus().then((status) => {
      setNotificationPermissionStatus(status);
      return status;
    });
  }, [api]);

  useEffect(() => {
    if (activeView !== "settings" || settingsSection !== "notifications") {
      return;
    }
    void refreshNotificationPermissionStatus().catch((error: unknown) => {
      console.error("[renderer] refreshNotificationPermissionStatus failed", error);
    });
  }, [activeView, refreshNotificationPermissionStatus, settingsSection]);

  const handleSetDefaultModel = (provider: string, modelId: string) => {
    if (!settingsWorkspace) {
      return;
    }
    void updateSnapshot(setSnapshot, () =>
      api.setDefaultModel(settingsWorkspace.id, provider, modelId),
    ).catch((error: unknown) => {
      console.error("[renderer] setDefaultModel failed", error);
    });
  };

  const handleSetThinkingLevel = (
    thinkingLevel: RuntimeSnapshot["settings"]["defaultThinkingLevel"],
  ) => {
    if (!settingsWorkspace) {
      return;
    }
    void updateSnapshot(setSnapshot, () =>
      api.setDefaultThinkingLevel(settingsWorkspace.id, thinkingLevel),
    ).catch((error: unknown) => {
      console.error("[renderer] setDefaultThinkingLevel failed", error);
    });
  };

  const handleToggleSkillCommands = (enabled: boolean) => {
    if (!settingsWorkspace) {
      return;
    }
    void updateSnapshot(setSnapshot, () =>
      api.setEnableSkillCommands(settingsWorkspace.id, enabled),
    ).catch((error: unknown) => {
      console.error("[renderer] setEnableSkillCommands failed", error);
    });
  };

  const handleSetScopedModelPatterns = (patterns: readonly string[]) => {
    if (!settingsWorkspace) {
      return;
    }
    void updateSnapshot(setSnapshot, () =>
      api.setScopedModelPatterns(settingsWorkspace.id, patterns),
    ).catch((error: unknown) => {
      console.error("[renderer] setScopedModelPatterns failed", error);
    });
  };

  const handleSetModelSettingsScopeMode = (mode: "app-global" | "per-repo") => {
    void updateSnapshot(setSnapshot, () => api.setModelSettingsScopeMode(mode)).catch(
      (error: unknown) => {
        console.error("[renderer] setModelSettingsScopeMode failed", error);
      },
    );
  };

  const handleLoginProvider = (providerId: string) => {
    if (!settingsWorkspace) {
      return;
    }
    void updateSnapshot(setSnapshot, () =>
      api.loginProvider(settingsWorkspace.id, providerId),
    ).catch((error: unknown) => {
      console.error("[renderer] loginProvider failed", error);
    });
  };

  const handleLogoutProvider = (providerId: string) => {
    if (!settingsWorkspace) {
      return;
    }
    void updateSnapshot(setSnapshot, () =>
      api.logoutProvider(settingsWorkspace.id, providerId),
    ).catch((error: unknown) => {
      console.error("[renderer] logoutProvider failed", error);
    });
  };

  const handleSetProviderApiKey = async (
    providerId: string,
    apiKey: string,
  ): Promise<string | undefined> => {
    if (!settingsWorkspace) {
      return "Select a workspace first.";
    }
    const state = await updateSnapshot(setSnapshot, () =>
      api.setProviderApiKey(settingsWorkspace.id, providerId, apiKey),
    );
    return state.lastError;
  };

  const handleRemoveProviderApiKey = async (providerId: string): Promise<string | undefined> => {
    if (!settingsWorkspace) {
      return "Select a workspace first.";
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
      return "Select a workspace first.";
    }
    const state = await updateSnapshot(setSnapshot, () =>
      api.setCustomProvider(settingsWorkspace.id, config),
    );
    return state.lastError;
  };

  const handleDeleteCustomProvider = async (providerId: string): Promise<string | undefined> => {
    if (!settingsWorkspace) {
      return "Select a workspace first.";
    }
    const state = await updateSnapshot(setSnapshot, () =>
      api.deleteCustomProvider(settingsWorkspace.id, providerId),
    );
    return state.lastError;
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

  const handleToggleExtension = (filePath: string, enabled: boolean) => {
    if (!extensionsWorkspace) {
      return;
    }
    void updateSnapshot(setSnapshot, () =>
      api.setExtensionEnabled(extensionsWorkspace.id, filePath, enabled),
    ).catch((error: unknown) => {
      console.error("[renderer] setExtensionEnabled failed", error);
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

  const handleSetThemeMode = (mode: "system" | "light" | "dark") => {
    void updateSnapshot(setSnapshot, () => api.setThemeMode(mode)).catch((error: unknown) => {
      console.error("[renderer] setThemeMode failed", error);
    });
  };

  const handleSetThemePresetId = (presetId: DesktopAppState["themePresetId"]) => {
    void updateSnapshot(setSnapshot, () => api.setThemePresetId(presetId)).catch(
      (error: unknown) => {
        console.error("[renderer] setThemePresetId failed", error);
      },
    );
  };

  const handleSetNotificationPreferences = (
    preferences: Partial<DesktopAppState["notificationPreferences"]>,
  ) => {
    void updateSnapshot(setSnapshot, () => api.setNotificationPreferences(preferences)).catch(
      (error: unknown) => {
        console.error("[renderer] setNotificationPreferences failed", error);
      },
    );
  };

  const handleSetIntegratedTerminalShell = (shellPath: string) => {
    void updateSnapshot(setSnapshot, () => api.setIntegratedTerminalShell(shellPath)).catch(
      (error: unknown) => {
        console.error("[renderer] setIntegratedTerminalShell failed", error);
      },
    );
  };

  const handleSetBackgroundImage = (patch: Partial<BackgroundImageSettings>) => {
    void updateSnapshot(setSnapshot, () => api.setBackgroundImageSettings(patch)).catch(
      (error: unknown) => {
        console.error("[renderer] setBackgroundImageSettings failed", error);
      },
    );
  };

  const handlePickBackgroundImageFile = () => {
    setBackgroundImageError(undefined);
    void updateSnapshot(setSnapshot, async () => {
      const result = await api.pickBackgroundImageFile();
      if (result.oversized) {
        setCompressionError(undefined);
        setOversizedBackgroundImage(result.oversized);
      }
      return result.state;
    }).catch((error: unknown) => {
      console.error("[renderer] pickBackgroundImageFile failed", error);
      setBackgroundImageError(backgroundImageErrorMessage(error));
    });
  };

  const handleCancelBackgroundImageCompression = () => {
    setOversizedBackgroundImage(undefined);
    setCompressionError(undefined);
  };

  const handleConfirmBackgroundImageCompression = () => {
    const pending = oversizedBackgroundImage;
    if (!pending || compressingBackgroundImage) {
      return;
    }
    setCompressingBackgroundImage(true);
    setCompressionError(undefined);
    void (async () => {
      const source = await api.readPickedBackgroundImage(pending.token);
      if (!source) {
        throw new Error(t("appearance.compressStale"));
      }
      const outcome = await compressBackgroundImage(
        base64ToBlob(source.data, source.mimeType),
        currentScreenSize(),
        pending.limitBytes,
      );
      const data = await blobToBase64(outcome.blob);
      await updateSnapshot(setSnapshot, () =>
        api.saveCompressedBackgroundImage(pending.token, data),
      );
      setOversizedBackgroundImage(undefined);
    })()
      .catch((error: unknown) => {
        console.error("[renderer] background image compression failed", error);
        setCompressionError(
          backgroundImageErrorMessage(error) || t("appearance.compressFailed"),
        );
      })
      .finally(() => {
        setCompressingBackgroundImage(false);
      });
  };

  const handleClearBackgroundImageFile = () => {
    setBackgroundImageError(undefined);
    void updateSnapshot(setSnapshot, () => api.clearBackgroundImageFile()).catch(
      (error: unknown) => {
        console.error("[renderer] clearBackgroundImageFile failed", error);
      },
    );
  };

  const handleRequestNotificationPermission = () => {
    if (!api.requestNotificationPermission) {
      return;
    }
    setNotificationPermissionPending(true);
    void api
      .requestNotificationPermission()
      .then((status) => {
        setNotificationPermissionStatus(status);
      })
      .finally(() => {
        setNotificationPermissionPending(false);
      })
      .catch((error: unknown) => {
        console.error("[renderer] api failed", error);
      });
  };

  const handleOpenSystemNotificationSettings = () => {
    if (!api.openSystemNotificationSettings) {
      return;
    }
    setNotificationPermissionPending(true);
    void api
      .openSystemNotificationSettings()
      .finally(() => {
        setNotificationPermissionPending(false);
      })
      .catch((error: unknown) => {
        console.error("[renderer] openSystemNotificationSettings failed", error);
      });
  };

  if (activeView === "skills") {
    return (
      <SecondarySurface onBack={onBack} testId="skills-surface" title={t("surface.skills")}>
        <div className="surface-toolbar">
          <label className="surface-toolbar__field">
            <span>{t("surface.workspace")}</span>
            <select
              value={skillsWorkspace?.id ?? ""}
              onChange={(event) => onSelectSkillsWorkspace(event.target.value)}
            >
              {rootWorkspaceOptions.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <SkillsView
          workspace={skillsWorkspace}
          runtime={skillsRuntime}
          onOpenSkillFolder={handleOpenSkillFolder}
          onRefresh={() => {
            if (!skillsWorkspace) {
              return;
            }
            void updateSnapshot(setSnapshot, () => api.refreshRuntime(skillsWorkspace.id)).catch(
              (error: unknown) => {
                console.error("[renderer] refreshRuntime failed", error);
              },
            );
          }}
          onToggleSkill={handleToggleSkill}
          onTrySkill={(skill) =>
            onTrySkill(
              skill.filePath
                ? `${skill.slashCommand} `
                : t("surface.createSkillPrompt"),
            )
          }
        />
      </SecondarySurface>
    );
  }

  if (activeView === "extensions") {
    return (
      <SecondarySurface
        onBack={onBack}
        testId="extensions-surface"
        title={t("surface.extensions")}
      >
        <div className="surface-toolbar">
          <label className="surface-toolbar__field">
            <span>{t("surface.workspace")}</span>
            <select
              value={extensionsWorkspace?.id ?? ""}
              onChange={(event) => onSelectExtensionsWorkspace(event.target.value)}
            >
              {rootWorkspaceOptions.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <ExtensionsView
          workspace={extensionsWorkspace}
          runtime={extensionsRuntime}
          commandCompatibility={extensionsCommandCompatibility}
          onOpenExtensionFolder={handleOpenExtensionFolder}
          onRefresh={() => {
            if (!extensionsWorkspace) {
              return;
            }
            void updateSnapshot(setSnapshot, () =>
              api.refreshRuntime(extensionsWorkspace.id),
            ).catch((error: unknown) => {
              console.error("[renderer] refreshRuntime failed", error);
            });
          }}
          onToggleExtension={handleToggleExtension}
        />
      </SecondarySurface>
    );
  }

  return (
    <SecondarySurface
      activeNavId={settingsSection}
      navItems={settingsNav}
      onBack={onBack}
      onSelectNav={(section) => onSelectSettingsSection(section as SettingsSection)}
      testId="settings-surface"
      title={t("settings.surface.title")}
    >
      {settingsSection === "providers" ||
      (settingsSection === "models" && snapshot.modelSettingsScopeMode === "per-repo") ? (
        <div className="surface-toolbar">
          <label className="surface-toolbar__field">
            <span>{t("surface.workspace")}</span>
            <select
              value={settingsWorkspace?.id ?? ""}
              onChange={(event) => onSelectSettingsWorkspace(event.target.value)}
            >
              {rootWorkspaceOptions.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}
      <SettingsView
        workspace={settingsWorkspace}
        runtime={settingsSection === "models" ? settingsModelRuntime : settingsRuntime}
        section={settingsSection}
        notificationPreferences={snapshot.notificationPreferences}
        notificationPermissionStatus={notificationPermissionStatus}
        notificationPermissionPending={notificationPermissionPending}
        modelSettingsScopeMode={snapshot.modelSettingsScopeMode}
        integratedTerminalShell={snapshot.integratedTerminalShell}
        themeMode={snapshot.themeMode}
        themePresetId={snapshot.themePresetId}
        localePreference={snapshot.localePreference}
        enableTransparency={snapshot.enableTransparency}
        backgroundImage={snapshot.backgroundImage}
        backgroundImageSourceStatus={backgroundImageSourceStatus}
        backgroundImageError={backgroundImageError}
        onSetBackgroundImage={handleSetBackgroundImage}
        onPickBackgroundImageFile={handlePickBackgroundImageFile}
        onClearBackgroundImageFile={handleClearBackgroundImageFile}
        onLoginProvider={handleLoginProvider}
        onLogoutProvider={handleLogoutProvider}
        onSetProviderApiKey={handleSetProviderApiKey}
        onRemoveProviderApiKey={handleRemoveProviderApiKey}
        onSaveCustomProvider={handleSaveCustomProvider}
        onDeleteCustomProvider={handleDeleteCustomProvider}
        onSetModelSettingsScopeMode={handleSetModelSettingsScopeMode}
        onSetDefaultModel={handleSetDefaultModel}
        onSetNotificationPreferences={handleSetNotificationPreferences}
        onSetIntegratedTerminalShell={handleSetIntegratedTerminalShell}
        onRequestNotificationPermission={handleRequestNotificationPermission}
        onOpenSystemNotificationSettings={handleOpenSystemNotificationSettings}
        onSetScopedModelPatterns={handleSetScopedModelPatterns}
        onSetThemeMode={handleSetThemeMode}
        onSetThemePresetId={handleSetThemePresetId}
        onSetLocalePreference={(preference) => {
          void updateSnapshot(setSnapshot, () => api.setLocalePreference(preference)).catch(
            (error: unknown) => {
              console.error("[renderer] setLocalePreference failed", error);
            },
          );
        }}
        onSetThinkingLevel={handleSetThinkingLevel}
        onToggleSkillCommands={handleToggleSkillCommands}
        onSetEnableTransparency={(enabled) => {
          void updateSnapshot(setSnapshot, () => api.setEnableTransparency(enabled)).catch(
            (error: unknown) => {
              console.error("[renderer] setEnableTransparency failed", error);
            },
          );
        }}
      />
      {oversizedBackgroundImage ? (
        <BackgroundImageCompressionDialog
          busy={compressingBackgroundImage}
          error={compressionError}
          image={oversizedBackgroundImage}
          onCancel={handleCancelBackgroundImageCompression}
          onConfirm={handleConfirmBackgroundImageCompression}
        />
      ) : null}
    </SecondarySurface>
  );
}

/**
 * A rejected IPC handler arrives wrapped as
 * "Error invoking remote method '…': Error: <message>"; only the message itself
 * is useful next to the picker button.
 */
function backgroundImageErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const marker = raw.lastIndexOf("Error: ");
  return marker >= 0 ? raw.slice(marker + "Error: ".length) : raw;
}
