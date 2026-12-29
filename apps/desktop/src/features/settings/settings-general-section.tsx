import { useEffect, useState } from "react";
import type { RuntimeSnapshot } from "@pi-gui/session-driver/runtime-types";
import type { ModelSettingsScopeMode } from "../../../contracts/desktop-state";
import {
  AUTO_COMPACT_MAX_PERCENT,
  AUTO_COMPACT_MIN_PERCENT,
} from "../../../contracts/desktop-state";
import { LOCALES, useI18n } from "../../i18n";
import { SettingsSegmented, SettingsSwitch, SettingsSelect } from "./settings-controls";
import { SettingsGroup, SettingsRow } from "./settings-utils";

interface SettingsGeneralSectionProps {
  readonly runtime?: RuntimeSnapshot;
  readonly modelSettingsScopeMode: ModelSettingsScopeMode;
  readonly integratedTerminalShell: string;
  readonly onSetModelSettingsScopeMode: (mode: ModelSettingsScopeMode) => void;
  readonly onSetIntegratedTerminalShell: (shellPath: string) => void;
  readonly onToggleSkillCommands: (enabled: boolean) => void;
  readonly composerSuggestionsEnabled: boolean;
  readonly onToggleComposerSuggestions: (enabled: boolean) => void;
  readonly autoCompactThresholdPercent: number | undefined;
  readonly onSetAutoCompactThresholdPercent: (percent: number | null) => void;
}

export function SettingsGeneralSection({
  runtime,
  modelSettingsScopeMode,
  integratedTerminalShell,
  onSetModelSettingsScopeMode,
  onSetIntegratedTerminalShell,
  onToggleSkillCommands,
  composerSuggestionsEnabled,
  onToggleComposerSuggestions,
  autoCompactThresholdPercent,
  onSetAutoCompactThresholdPercent,
}: SettingsGeneralSectionProps) {
  const { t, preference, setPreference } = useI18n();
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
      <SettingsGroup title={t("settings.general.groupLanguage")} icon="globe">
        <SettingsRow
          title={t("settings.appearance.language.title")}
          description={t("settings.appearance.language.description")}
        >
          <SettingsSelect
            label={t("settings.appearance.language.label")}
            value={preference}
            onChange={setPreference}
            options={[
              { value: "system", label: t("settings.appearance.language.system") },
              ...LOCALES.map((locale) => ({ value: locale.id, label: locale.label })),
            ]}
          />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title={t("settings.general.groupAgent")} icon="gear">
        <SettingsRow
          title={t("settings.general.modelScope.title")}
          description={t("settings.general.modelScope.description")}
        >
          <SettingsSegmented
            label={t("settings.general.modelScope.label")}
            options={[
              { value: "app-global", label: t("settings.general.modelScope.appGlobal") },
              { value: "per-repo", label: t("settings.general.modelScope.perRepo") },
            ]}
            value={modelSettingsScopeMode}
            onChange={onSetModelSettingsScopeMode}
          />
        </SettingsRow>
        <SettingsRow
          title={t("settings.general.skillCommands.title")}
          description={t("settings.general.skillCommands.description")}
        >
          <SettingsSwitch
            checked={runtime?.settings.enableSkillCommands ?? true}
            label={t("settings.general.skillCommands.label")}
            onChange={onToggleSkillCommands}
          />
        </SettingsRow>
        <SettingsRow
          title={t("settings.general.composerSuggestions.title")}
          description={t("settings.general.composerSuggestions.description")}
        >
          <SettingsSwitch
            checked={composerSuggestionsEnabled}
            label={t("settings.general.composerSuggestions.label")}
            onChange={onToggleComposerSuggestions}
          />
        </SettingsRow>
        <SettingsRow
          title={t("settings.general.autoCompact.title")}
          description={t("settings.general.autoCompact.description")}
        >
          <div className="settings-scale-control">
            <input
              aria-label={t("settings.general.autoCompact.label")}
              className="settings-scale-slider"
              data-testid="settings-auto-compact-slider"
              max={AUTO_COMPACT_MAX_PERCENT}
              min={AUTO_COMPACT_MIN_PERCENT}
              step={1}
              type="range"
              value={autoCompactThresholdPercent ?? 90}
              onChange={(event) => onSetAutoCompactThresholdPercent(Number(event.target.value))}
            />
            <span className="settings-scale-value" data-testid="settings-auto-compact-value">
              {autoCompactThresholdPercent === undefined
                ? t("settings.general.autoCompact.default")
                : `${autoCompactThresholdPercent}%`}
            </span>
            <button
              className="button button--secondary"
              data-testid="settings-auto-compact-reset"
              disabled={autoCompactThresholdPercent === undefined}
              type="button"
              onClick={() => onSetAutoCompactThresholdPercent(null)}
            >
              {t("settings.general.autoCompact.reset")}
            </button>
          </div>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={t("settings.general.groupTerminal")} icon="terminal">
        <SettingsRow
          title={t("settings.general.shell.title")}
          description={t("settings.general.shell.description")}
        >
          <input
            aria-label={t("settings.general.shell.label")}
            className="settings-text-input"
            placeholder="/bin/zsh"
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
    </>
  );
}
