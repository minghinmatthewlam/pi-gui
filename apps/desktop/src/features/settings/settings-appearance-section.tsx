import { type ThemeMode, type ThemePresetId } from "../../../contracts/desktop-state";
import { themePresets, themeSwatches, textColorPalette } from "../../../contracts/theme";
import { useTranslation, type MessageKey } from "../../i18n";
import { useActiveTheme } from "../../ui/active-theme";
import { SettingsSegmented, SettingsSelect } from "./settings-controls";
import { SettingsGroup, SettingsRow } from "./settings-utils";

/** Discrete interface size choices; the slider was replaced by a dropdown. */
const UI_SCALE_OPTIONS = [75, 90, 100, 110, 125, 150] as const;

const PRESET_DESCRIPTION_KEY: Record<ThemePresetId, MessageKey> = {
  default: "settings.appearance.preset.default",
  catppuccin: "settings.appearance.preset.catppuccin",
  "tokyo-night": "settings.appearance.preset.tokyo-night",
  nord: "settings.appearance.preset.nord",
  dracula: "settings.appearance.preset.dracula",
  gruvbox: "settings.appearance.preset.gruvbox",
  github: "settings.appearance.preset.github",
  vscode: "settings.appearance.preset.vscode",
};

interface SettingsAppearanceSectionProps {
  readonly uiScalePercent: number;
  readonly onSetUiScalePercent: (percent: number) => void;
  readonly themeMode: ThemeMode;
  readonly themePresetId: ThemePresetId;
  readonly textColor: string | undefined;
  readonly onSetThemeMode: (mode: ThemeMode) => void;
  readonly onSetThemePresetId: (presetId: ThemePresetId) => void;
  readonly onSetTextColor: (color: string | null) => void;
}

/**
 * Theme and interface size apply immediately: the main process re-points the
 * theme manager and zooms every window through Electron's zoom factor, so
 * none of these controls needs a save or a restart.
 */
export function SettingsAppearanceSection({
  uiScalePercent,
  onSetUiScalePercent,
  themeMode,
  themePresetId,
  textColor,
  onSetThemeMode,
  onSetThemePresetId,
  onSetTextColor,
}: SettingsAppearanceSectionProps) {
  const { t } = useTranslation();
  const { variant } = useActiveTheme();
  // Interface size used to be a continuous slider (80–150%); keep a saved value
  // that is not one of the discrete choices visible instead of dropping it.
  const scaleChoices: number[] = UI_SCALE_OPTIONS.some((percent) => percent === uiScalePercent)
    ? [...UI_SCALE_OPTIONS]
    : [...UI_SCALE_OPTIONS, uiScalePercent].sort((a, b) => a - b);
  return (
    <>
      <SettingsGroup title={t("settings.appearance.groupTheme")} icon="color-mode">
        <SettingsRow
          title={t("settings.appearance.themeLabel")}
          description={t("settings.appearance.themeMode.description")}
        >
          <SettingsSegmented<ThemeMode>
            label={t("settings.appearance.themeLabel")}
            options={[
              { value: "system", label: t("settings.appearance.mode.system") },
              { value: "light", label: t("settings.appearance.mode.light") },
              { value: "dark", label: t("settings.appearance.mode.dark") },
            ]}
            value={themeMode}
            onChange={onSetThemeMode}
          />
        </SettingsRow>
        <SettingsRow
          title={t("settings.appearance.colorPreset.title")}
          description={t("settings.appearance.colorPreset.description")}
        >
          <div
            aria-label={t("settings.appearance.colorPreset.label")}
            className="settings-theme-presets"
            role="group"
          >
            {themePresets.map((preset) => {
              const selected = preset.id === themePresetId;
              return (
                <button
                  aria-pressed={selected}
                  className={
                    selected
                      ? "settings-theme-preset settings-theme-preset--selected"
                      : "settings-theme-preset"
                  }
                  data-testid={`settings-theme-preset-${preset.id}`}
                  key={preset.id}
                  title={t(PRESET_DESCRIPTION_KEY[preset.id])}
                  type="button"
                  onClick={() => onSetThemePresetId(preset.id)}
                >
                  <span aria-hidden className="settings-theme-preset__swatches">
                    {themeSwatches(preset.id, variant).map((color) => (
                      <span
                        className="settings-theme-preset__swatch"
                        key={color}
                        style={{ background: color }}
                      />
                    ))}
                  </span>
                  <span className="settings-theme-preset__name">{preset.name}</span>
                </button>
              );
            })}
          </div>
        </SettingsRow>
        <SettingsRow
          title={t("settings.appearance.textColor.title")}
          description={t("settings.appearance.textColor.description")}
        >
          <div
            aria-label={t("settings.appearance.textColor.title")}
            className="settings-text-colors"
            role="group"
          >
            {textColorPalette.map((color, index) => (
              <button
                aria-pressed={textColor === color}
                className="settings-text-color-swatch"
                data-testid={`settings-text-color-${index}`}
                key={color}
                style={{ background: color }}
                title={color}
                type="button"
                onClick={() => onSetTextColor(color)}
              />
            ))}
            <button
              aria-pressed={textColor === undefined}
              className="settings-text-color-default"
              data-testid="settings-text-color-default"
              type="button"
              onClick={() => onSetTextColor(null)}
            >
              {t("settings.appearance.textColor.default")}
            </button>
          </div>
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title={t("settings.appearance.groupInterface")} icon="zoom-in">
        <SettingsRow
          title={t("settings.appearance.scale.title")}
          description={t("settings.appearance.scale.description")}
        >
          <div className="settings-scale-control">
            <SettingsSelect<string>
              label={t("settings.appearance.scale.label")}
              options={scaleChoices.map((percent) => ({
                value: String(percent),
                label: `${percent}%`,
              }))}
              value={String(uiScalePercent)}
              onChange={(value) => onSetUiScalePercent(Number(value))}
            />
            <button
              className="button button--secondary"
              data-testid="settings-scale-reset"
              disabled={uiScalePercent === 100}
              type="button"
              onClick={() => onSetUiScalePercent(100)}
            >
              {t("settings.appearance.scale.reset")}
            </button>
          </div>
        </SettingsRow>
      </SettingsGroup>
    </>
  );
}
