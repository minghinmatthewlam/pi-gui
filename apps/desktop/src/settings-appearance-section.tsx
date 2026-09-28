import { useEffect, useState } from "react";
import {
  BACKGROUND_IMAGE_SIZE_PERCENT_MAX,
  BACKGROUND_IMAGE_SIZE_PERCENT_MIN,
  normalizeBackgroundImageUrl,
  type BackgroundImageBlendMode,
  type BackgroundImagePosition,
  type BackgroundImageRepeat,
  type BackgroundImageSettings,
  type BackgroundImageSizeMode,
  type BackgroundImageSourceStatus,
} from "./background-image";
import type { ThemeMode, ThemePresetId } from "./desktop-state";
import { SettingsGroup, SettingsRow, settingsPill } from "./settings-utils";
import { useTranslation } from "./i18n";
import { themePresets } from "./theme-presets";

interface SettingsAppearanceSectionProps {
  readonly themeMode: ThemeMode;
  readonly themePresetId: ThemePresetId;
  readonly onSetThemeMode: (mode: ThemeMode) => void;
  readonly onSetThemePresetId: (presetId: ThemePresetId) => void;
  readonly enableTransparency: boolean;
  readonly onSetEnableTransparency: (enabled: boolean) => void;
  readonly backgroundImage: BackgroundImageSettings;
  readonly backgroundImageSourceStatus: BackgroundImageSourceStatus;
  /** Last failure from the native picker, e.g. an unsupported or oversized file. */
  readonly backgroundImageError?: string;
  readonly onSetBackgroundImage: (patch: Partial<BackgroundImageSettings>) => void;
  readonly onPickBackgroundImageFile: () => void;
  readonly onClearBackgroundImageFile: () => void;
}

const THEME_OPTIONS: { mode: ThemeMode; labelKey: string; descriptionKey: string }[] = [
  {
    mode: "system",
    labelKey: "appearance.themeSystem",
    descriptionKey: "appearance.themeSystemDescription",
  },
  {
    mode: "light",
    labelKey: "appearance.themeLight",
    descriptionKey: "appearance.themeLightDescription",
  },
  {
    mode: "dark",
    labelKey: "appearance.themeDark",
    descriptionKey: "appearance.themeDarkDescription",
  },
];

const SOURCE_OPTIONS: {
  kind: BackgroundImageSettings["sourceKind"];
  labelKey: string;
  descriptionKey: string;
}[] = [
  { kind: "none", labelKey: "appearance.sourceNone", descriptionKey: "appearance.sourceNoneDescription" },
  { kind: "url", labelKey: "appearance.sourceUrl", descriptionKey: "appearance.sourceUrlDescription" },
  {
    kind: "file",
    labelKey: "appearance.sourceFile",
    descriptionKey: "appearance.sourceFileDescription",
  },
];

// `Record<…, string>` over the real unions, so a new position/size/repeat mode
// cannot be added without a label key.
const POSITION_LABEL_KEYS: Readonly<Record<BackgroundImagePosition, string>> = {
  center: "appearance.posCenter",
  top: "appearance.posTop",
  bottom: "appearance.posBottom",
  left: "appearance.posLeft",
  right: "appearance.posRight",
  "top-left": "appearance.posTopLeft",
  "top-right": "appearance.posTopRight",
  "bottom-left": "appearance.posBottomLeft",
  "bottom-right": "appearance.posBottomRight",
  custom: "appearance.posCustom",
};

const SIZE_LABEL_KEYS: Readonly<Record<BackgroundImageSizeMode, string>> = {
  cover: "appearance.sizeCover",
  contain: "appearance.sizeContain",
  auto: "appearance.sizeAuto",
  custom: "appearance.sizeCustom",
};

const REPEAT_LABEL_KEYS: Readonly<Record<BackgroundImageRepeat, string>> = {
  "no-repeat": "appearance.repeatNoRepeat",
  repeat: "appearance.repeatBoth",
  "repeat-x": "appearance.repeatX",
  "repeat-y": "appearance.repeatY",
};

// `mix-blend-mode` keywords; the order here is the order in the dropdown.
const BLEND_MODE_LABEL_KEYS: Readonly<Record<BackgroundImageBlendMode, string>> = {
  normal: "appearance.blendNormal",
  multiply: "appearance.blendMultiply",
  screen: "appearance.blendScreen",
  overlay: "appearance.blendOverlay",
  darken: "appearance.blendDarken",
  lighten: "appearance.blendLighten",
  "color-dodge": "appearance.blendColorDodge",
  "color-burn": "appearance.blendColorBurn",
  "hard-light": "appearance.blendHardLight",
  "soft-light": "appearance.blendSoftLight",
  difference: "appearance.blendDifference",
  exclusion: "appearance.blendExclusion",
  hue: "appearance.blendHue",
  saturation: "appearance.blendSaturation",
  color: "appearance.blendColor",
  luminosity: "appearance.blendLuminosity",
  "plus-lighter": "appearance.blendPlusLighter",
};

const POSITION_KEYS = Object.keys(POSITION_LABEL_KEYS) as BackgroundImagePosition[];
const SIZE_KEYS = Object.keys(SIZE_LABEL_KEYS) as BackgroundImageSizeMode[];
const REPEAT_KEYS = Object.keys(REPEAT_LABEL_KEYS) as BackgroundImageRepeat[];
const BLEND_MODE_KEYS = Object.keys(BLEND_MODE_LABEL_KEYS) as BackgroundImageBlendMode[];

export function SettingsAppearanceSection({
  themeMode,
  themePresetId,
  onSetThemeMode,
  onSetThemePresetId,
  enableTransparency,
  onSetEnableTransparency,
  backgroundImage,
  backgroundImageSourceStatus,
  backgroundImageError,
  onSetBackgroundImage,
  onPickBackgroundImageFile,
  onClearBackgroundImageFile,
}: SettingsAppearanceSectionProps) {
  const { t } = useTranslation();
  const hasFile = Boolean(backgroundImage.file);
  const localImageName = backgroundImage.file?.name;
  const showPlacement =
    backgroundImage.sourceKind === "url"
      ? Boolean(normalizeBackgroundImageUrl(backgroundImage.url))
      : backgroundImage.sourceKind === "file" && hasFile;

  return (
    <>
      <SettingsGroup title={t("appearance.themePresetGroup")}>
        <div className="theme-preset-grid">
          {themePresets.map((preset) => (
            <label
              className={`theme-preset-card${themePresetId === preset.id ? " theme-preset-card--active" : ""}`}
              key={preset.id}
            >
              <input
                checked={themePresetId === preset.id}
                name="theme-preset"
                type="radio"
                onChange={() => onSetThemePresetId(preset.id)}
              />
              <span className="theme-preset-card__preview" aria-hidden="true">
                {preset.swatches.map((swatch) => (
                  <span
                    className="theme-preset-card__swatch"
                    key={swatch}
                    style={{ background: swatch }}
                  />
                ))}
              </span>
              <span className="theme-preset-card__body">
                <span className="theme-preset-card__title">
                  {t(`appearance.preset.${preset.id}.name`, { defaultValue: preset.name })}
                </span>
                <span className="theme-preset-card__description">
                  {t(`appearance.preset.${preset.id}.description`, {
                    defaultValue: preset.description,
                  })}
                </span>
              </span>
            </label>
          ))}
        </div>
      </SettingsGroup>

      <SettingsGroup title={t("appearance.themeGroup")}>
        {THEME_OPTIONS.map((option) => (
          <SettingsRow
            key={option.mode}
            title={t(option.labelKey)}
            description={t(option.descriptionKey)}
          >
            <input
              checked={themeMode === option.mode}
              name="theme"
              type="radio"
              onChange={() => onSetThemeMode(option.mode)}
            />
          </SettingsRow>
        ))}
      </SettingsGroup>

      <SettingsGroup title={t("appearance.visualsGroup")}>
        <SettingsRow
          title={t("appearance.transparency")}
          description={t("appearance.transparencyDescription")}
        >
          <input
            aria-label={t("appearance.transparency")}
            type="checkbox"
            checked={enableTransparency}
            onChange={(event) => onSetEnableTransparency(event.currentTarget.checked)}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup
        title={t("appearance.backgroundImage")}
        description={t("appearance.backgroundImageDescription")}
      >
        <SettingsRow
          title={t("appearance.enableBackground")}
          description={t("appearance.enableBackgroundDescription")}
        >
          <input
            aria-label={t("appearance.enableBackground")}
            type="checkbox"
            checked={backgroundImage.enabled}
            onChange={(event) => onSetBackgroundImage({ enabled: event.currentTarget.checked })}
          />
        </SettingsRow>

        <SettingsRow
          title={t("appearance.imageSource")}
          description={t("appearance.imageSourceDescription")}
        >
          <div className="settings-pill-row">
            {SOURCE_OPTIONS.map((option) => (
              <button
                aria-pressed={backgroundImage.sourceKind === option.kind}
                className={settingsPill(backgroundImage.sourceKind === option.kind)}
                key={option.kind}
                type="button"
                onClick={() => {
                  if (option.kind === "file" && !hasFile) {
                    onPickBackgroundImageFile();
                    return;
                  }
                  onSetBackgroundImage({ sourceKind: option.kind });
                }}
              >
                {t(option.labelKey)}
              </button>
            ))}
          </div>
        </SettingsRow>

        {backgroundImage.sourceKind === "url" ? (
          <SettingsRow
            title={t("appearance.webLink")}
            description={t("appearance.webLinkDescription")}
          >
            <BackgroundImageUrlField
              value={backgroundImage.url}
              onCommit={(url) => onSetBackgroundImage({ url })}
            />
          </SettingsRow>
        ) : null}

        {backgroundImage.sourceKind === "file" ? (
          <SettingsRow
            title={t("appearance.localImage")}
            description={
              backgroundImageSourceStatus === "missing"
                ? t("appearance.localImageMissing")
                : localImageName || t("appearance.localImageNone")
            }
          >
            <div className="settings-row__actions">
              <button
                className="button button--secondary"
                type="button"
                onClick={onPickBackgroundImageFile}
              >
                {hasFile ? t("appearance.replaceImage") : t("appearance.chooseImage")}
              </button>
              {hasFile ? (
                <button
                  className="button button--secondary"
                  type="button"
                  onClick={onClearBackgroundImageFile}
                >
                  Remove
                </button>
              ) : null}
            </div>
          </SettingsRow>
        ) : null}

        {backgroundImageError ? (
          <div className="settings-row">
            <span className="settings-warning" role="status">
              {backgroundImageError}
            </span>
          </div>
        ) : null}

        {showPlacement ? (
          <>
            <SettingsRow
              title={t("appearance.position")}
              description={t("appearance.positionDescription")}
            >
              <div className="settings-field">
                <select
                  aria-label={t("appearance.positionLabel")}
                  className="settings-select"
                  value={backgroundImage.position}
                  onChange={(event) =>
                    onSetBackgroundImage({
                      position: event.currentTarget.value as BackgroundImagePosition,
                    })
                  }
                >
                  {POSITION_KEYS.map((value) => (
                    <option key={value} value={value}>
                      {t(POSITION_LABEL_KEYS[value])}
                    </option>
                  ))}
                </select>
                {backgroundImage.position === "custom" ? (
                  <div className="settings-number-row">
                    <BackgroundImageNumberField
                      label={t("appearance.offsetX")}
                      max={100}
                      min={0}
                      suffix="% X"
                      value={backgroundImage.positionX}
                      onCommit={(positionX) => onSetBackgroundImage({ positionX })}
                    />
                    <BackgroundImageNumberField
                      label={t("appearance.offsetY")}
                      max={100}
                      min={0}
                      suffix="% Y"
                      value={backgroundImage.positionY}
                      onCommit={(positionY) => onSetBackgroundImage({ positionY })}
                    />
                  </div>
                ) : null}
              </div>
            </SettingsRow>

            <SettingsRow
              title={t("appearance.imageSize")}
              description={t("appearance.imageSizeDescription")}
            >
              <div className="settings-field">
                <select
                  aria-label={t("appearance.imageSizeLabel")}
                  className="settings-select"
                  value={backgroundImage.sizeMode}
                  onChange={(event) =>
                    onSetBackgroundImage({
                      sizeMode: event.currentTarget.value as BackgroundImageSizeMode,
                    })
                  }
                >
                  {SIZE_KEYS.map((value) => (
                    <option key={value} value={value}>
                      {t(SIZE_LABEL_KEYS[value])}
                    </option>
                  ))}
                </select>
                {backgroundImage.sizeMode === "custom" ? (
                  <BackgroundImageNumberField
                    label={t("appearance.customWidth")}
                    max={BACKGROUND_IMAGE_SIZE_PERCENT_MAX}
                    min={BACKGROUND_IMAGE_SIZE_PERCENT_MIN}
                    step={5}
                    suffix="% wide"
                    value={backgroundImage.sizePercent}
                    onCommit={(sizePercent) => onSetBackgroundImage({ sizePercent })}
                  />
                ) : null}
              </div>
            </SettingsRow>

            <SettingsRow
              title={t("appearance.fill")}
              description={t("appearance.fillDescription")}
            >
              <select
                aria-label={t("appearance.fillLabel")}
                className="settings-select"
                value={backgroundImage.repeat}
                onChange={(event) =>
                  onSetBackgroundImage({
                    repeat: event.currentTarget.value as BackgroundImageRepeat,
                  })
                }
              >
                {REPEAT_KEYS.map((value) => (
                  <option key={value} value={value}>
                    {t(REPEAT_LABEL_KEYS[value])}
                  </option>
                ))}
              </select>
            </SettingsRow>

            <SettingsRow
              title={t("appearance.blendMode")}
              description={t("appearance.blendModeDescription")}
            >
              <select
                aria-label={t("appearance.blendModeLabel")}
                className="settings-select"
                value={backgroundImage.blendMode}
                onChange={(event) =>
                  onSetBackgroundImage({
                    blendMode: event.currentTarget.value as BackgroundImageBlendMode,
                  })
                }
              >
                {BLEND_MODE_KEYS.map((value) => (
                  <option key={value} value={value}>
                    {t(BLEND_MODE_LABEL_KEYS[value])}
                  </option>
                ))}
              </select>
            </SettingsRow>

            <SettingsRow
              title={t("appearance.opacity")}
              description={t("appearance.opacityDescription")}
            >
              <BackgroundImageOpacityField
                value={backgroundImage.opacity}
                onCommit={(opacity) => onSetBackgroundImage({ opacity })}
              />
            </SettingsRow>

            <SettingsRow
              title={t("appearance.frontLayer")}
              description={t("appearance.frontLayerDescription")}
            >
              <input
                aria-label={t("appearance.frontLayer")}
                type="checkbox"
                checked={backgroundImage.frontLayer}
                onChange={(event) =>
                  onSetBackgroundImage({ frontLayer: event.currentTarget.checked })
                }
              />
            </SettingsRow>
          </>
        ) : null}
      </SettingsGroup>
    </>
  );
}

/**
 * URL edits stay local until blur/Enter: every commit is a full state write, so
 * committing per keystroke would rewrite the profile store on each character.
 */
function BackgroundImageUrlField({
  value,
  onCommit,
}: {
  readonly value: string;
  readonly onCommit: (url: string) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(value);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    setDraft(value);
    setInvalid(false);
  }, [value]);

  const commit = () => {
    const normalized = normalizeBackgroundImageUrl(draft);
    if (normalized === undefined) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setDraft(normalized);
    if (normalized !== value) {
      onCommit(normalized);
    }
  };

  return (
    <div className="settings-field">
      <input
        aria-label={t("appearance.webLinkLabel")}
        className="settings-text-input"
        placeholder="https://example.com/wallpaper.jpg"
        spellCheck={false}
        type="text"
        value={draft}
        onBlur={commit}
        onChange={(event) => {
          setDraft(event.currentTarget.value);
          setInvalid(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.currentTarget.blur();
          }
        }}
      />
      {invalid ? (
        <span className="settings-warning" role="status">
          Enter a full http:// or https:// link.
        </span>
      ) : null}
    </div>
  );
}

function BackgroundImageNumberField({
  label,
  value,
  min,
  max,
  step = 1,
  suffix,
  onCommit,
}: {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly suffix: string;
  readonly onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = () => {
    const parsed = Number(draft);
    if (!Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    const clamped = Math.min(max, Math.max(min, parsed));
    setDraft(String(clamped));
    if (clamped !== value) {
      onCommit(clamped);
    }
  };

  return (
    <label className="settings-number-field">
      <input
        aria-label={label}
        className="settings-text-input settings-number-input"
        max={max}
        min={min}
        step={step}
        type="number"
        value={draft}
        onBlur={commit}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.currentTarget.blur();
          }
        }}
      />
      <span className="settings-number-field__suffix">{suffix}</span>
    </label>
  );
}

/** Drag updates the label only; the committed value lands on release. */
function BackgroundImageOpacityField({
  value,
  onCommit,
}: {
  readonly value: number;
  readonly onCommit: (opacity: number) => void;
}) {
  const { t } = useTranslation();
  const percent = Math.round(value * 100);
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? percent;

  useEffect(() => {
    setDraft(null);
  }, [percent]);

  const commit = () => {
    if (draft === null) {
      return;
    }
    const next = draft;
    setDraft(null);
    if (next !== percent) {
      onCommit(next / 100);
    }
  };

  return (
    <div className="settings-range-field">
      <input
        aria-label={t("appearance.opacityLabel")}
        className="settings-range"
        max={100}
        min={0}
        step={5}
        type="range"
        value={shown}
        onChange={(event) => setDraft(Number(event.currentTarget.value))}
        onKeyUp={commit}
        onPointerUp={commit}
        onBlur={commit}
      />
      <span className="settings-range-field__value">{shown}%</span>
    </div>
  );
}
