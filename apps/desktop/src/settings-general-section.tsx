import { useEffect, useState } from "react";
import type { RuntimeSnapshot } from "@pi-gui/session-driver/runtime-types";
import type { LocalePreference, ModelSettingsScopeMode } from "./desktop-state";
import { availableLocales, localeLabelKeys, useTranslation } from "./i18n";
import { SettingsSelect, type SettingsSelectOption } from "./settings-select";
import { SettingsGroup, SettingsInfoRow, SettingsRow, settingsPill } from "./settings-utils";

interface SettingsGeneralSectionProps {
  readonly runtime?: RuntimeSnapshot;
  readonly modelSettingsScopeMode: ModelSettingsScopeMode;
  readonly integratedTerminalShell: string;
  readonly localePreference: LocalePreference;
  readonly onSetModelSettingsScopeMode: (mode: ModelSettingsScopeMode) => void;
  readonly onSetIntegratedTerminalShell: (shellPath: string) => void;
  readonly onSetLocalePreference: (preference: LocalePreference) => void;
  readonly onToggleSkillCommands: (enabled: boolean) => void;
}

/**
 * The language picker renders each label in that language's own words (via
 * `localeLabelKeys`) and derives its options from the shipped i18n resources,
 * so adding a translation is what makes a language selectable.
 */
export function SettingsGeneralSection({
  runtime,
  modelSettingsScopeMode,
  integratedTerminalShell,
  localePreference,
  onSetModelSettingsScopeMode,
  onSetIntegratedTerminalShell,
  onSetLocalePreference,
  onToggleSkillCommands,
}: SettingsGeneralSectionProps) {
  const { t } = useTranslation();
  const connectedCount = runtime?.providers.filter((p) => p.hasAuth).length ?? 0;
  // "System" is the only preference; the rest of the list is whatever the
  // shipped i18n resources can actually render, each labelled in its own words.
  const languageOptions: readonly SettingsSelectOption<LocalePreference>[] = [
    {
      value: "system",
      label: t("locale.system"),
      description: t("locale.systemDescription"),
    },
    ...availableLocales.map((locale) => ({
      value: locale,
      label: t(localeLabelKeys[locale]),
    })),
  ];
  const [terminalShellDraft, setTerminalShellDraft] = useState(integratedTerminalShell);

  useEffect(() => {
    setTerminalShellDraft(integratedTerminalShell);
  }, [integratedTerminalShell]);

  const commitTerminalShellDraft = () => {
    if (terminalShellDraft !== integratedTerminalShell) {
      onSetIntegratedTerminalShell(terminalShellDraft);
    }
  };

  return (
    <>
      <SettingsGroup title={t("settings.general.group")}>
        <SettingsInfoRow
          label={t("settings.general.connectedProviders")}
          value={connectedCount > 0 ? String(connectedCount) : t("common.none")}
        />
        <SettingsInfoRow
          label={t("settings.general.discoveredSkills")}
          value={String(runtime?.skills.length ?? 0)}
        />
        <SettingsRow
          title={t("settings.language.title")}
          description={t("settings.language.description")}
        >
          <SettingsSelect
            ariaLabel={t("settings.language.title")}
            options={languageOptions}
            testId="settings-language"
            value={localePreference}
            onChange={onSetLocalePreference}
          />
        </SettingsRow>
        <SettingsRow
          title={t("settings.general.modelScopeTitle")}
          description={t("settings.general.modelScopeDescription")}
        >
          <div className="settings-pill-row">
            <button
              className={settingsPill(modelSettingsScopeMode === "app-global")}
              type="button"
              aria-pressed={modelSettingsScopeMode === "app-global"}
              onClick={() => onSetModelSettingsScopeMode("app-global")}
            >
              {t("settings.general.modelScopeAppGlobal")}
            </button>
            <button
              className={settingsPill(modelSettingsScopeMode === "per-repo")}
              type="button"
              aria-pressed={modelSettingsScopeMode === "per-repo"}
              onClick={() => onSetModelSettingsScopeMode("per-repo")}
            >
              {t("settings.general.modelScopePerRepo")}
            </button>
          </div>
        </SettingsRow>
        <SettingsRow
          title={t("settings.general.skillCommandsTitle")}
          description={t("settings.general.skillCommandsDescription")}
        >
          <input
            aria-label={t("settings.general.skillCommandsTitle")}
            checked={runtime?.settings.enableSkillCommands ?? true}
            type="checkbox"
            onChange={(event) => onToggleSkillCommands(event.target.checked)}
          />
        </SettingsRow>
        <SettingsRow
          title={t("settings.general.terminalShellTitle")}
          description={t("settings.general.terminalShellDescription")}
        >
          <input
            aria-label={t("settings.general.terminalShellTitle")}
            className="settings-text-input"
            placeholder={t("settings.general.terminalShellPlaceholder")}
            spellCheck={false}
            type="text"
            value={terminalShellDraft}
            onBlur={commitTerminalShellDraft}
            onChange={(event) => setTerminalShellDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              }
            }}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={t("settings.general.shortcutsGroup")}>
        <SettingsInfoRow label={t("settings.general.shortcutNewThread")} value="Cmd+Shift+O" />
        <SettingsInfoRow label={t("settings.general.shortcutOpenSettings")} value="Cmd+," />
        <SettingsInfoRow label={t("settings.general.shortcutToggleTerminal")} value="Cmd+J" />
        <SettingsInfoRow label={t("settings.general.shortcutNewTerminalTab")} value="Cmd+T" />
        <SettingsInfoRow label={t("settings.general.shortcutSendMessage")} value="Enter" />
        <SettingsInfoRow label={t("settings.general.shortcutNewLine")} value="Shift+Enter" />
      </SettingsGroup>
    </>
  );
}
