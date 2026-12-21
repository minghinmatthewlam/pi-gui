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
} from "../../../contracts/background-image";
import { useTranslation, type MessageKey } from "../../i18n";
import { SettingsGroup, SettingsRow } from "./settings-utils";
import { SettingsSegmented, SettingsSelect, SettingsSwitch } from "./settings-controls";

interface BackgroundImageSectionProps {
  readonly backgroundImage: BackgroundImageSettings;
  readonly backgroundImageSourceStatus: BackgroundImageSourceStatus;
  /** Last failure from the native picker, e.g. an unsupported or oversized file. */
  readonly backgroundImageError?: string;
  readonly onSetBackgroundImage: (patch: Partial<BackgroundImageSettings>) => void;
  readonly onPickBackgroundImageFile: () => void;
  readonly onClearBackgroundImageFile: () => void;
}

const SOURCE_OPTIONS: {
  kind: BackgroundImageSettings["sourceKind"];
  labelKey: MessageKey;
}[] = [
  {
    kind: "none",
    labelKey: "appearance.sourceNone",
  },
  {
    kind: "url",
    labelKey: "appearance.sourceUrl",
  },
  {
    kind: "file",
    labelKey: "appearance.sourceFile",
  },
];

// `Record<…, string>` over the real unions, so a new position/size/repeat mode
// cannot be added without a label key.
const POSITION_LABEL_KEYS: Readonly<Record<BackgroundImagePosition, MessageKey>> = {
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

const SIZE_LABEL_KEYS: Readonly<Record<BackgroundImageSizeMode, MessageKey>> = {
  cover: "appearance.sizeCover",
  contain: "appearance.sizeContain",
  auto: "appearance.sizeAuto",
  custom: "appearance.sizeCustom",
};

const REPEAT_LABEL_KEYS: Readonly<Record<BackgroundImageRepeat, MessageKey>> = {
  "no-repeat": "appearance.repeatNoRepeat",
  repeat: "appearance.repeatBoth",
  "repeat-x": "appearance.repeatX",
  "repeat-y": "appearance.repeatY",
};

// `mix-blend-mode` keywords; the order here is the order in the dropdown.
const BLEND_MODE_LABEL_KEYS: Readonly<Record<BackgroundImageBlendMode, MessageKey>> = {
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

export function BackgroundImageSection({
  backgroundImage,
  backgroundImageSourceStatus,
  backgroundImageError,
  onSetBackgroundImage,
  onPickBackgroundImageFile,
  onClearBackgroundImageFile,
}: BackgroundImageSectionProps) {
  const { t } = useTranslation();
  const hasFile = Boolean(backgroundImage.file);
  const localImageName = backgroundImage.file?.name;
  const handleSourceKindChange = (kind: BackgroundImageSettings["sourceKind"]) => {
    // Choosing "file" while nothing is stored yet is a request to pick one.
    if (kind === "file" && !hasFile) {
      onPickBackgroundImageFile();
      return;
    }
    onSetBackgroundImage({ sourceKind: kind });
  };

  const showPlacement =
    backgroundImage.sourceKind === "url"
      ? Boolean(normalizeBackgroundImageUrl(backgroundImage.url))
      : backgroundImage.sourceKind === "file" && hasFile;

  return (
    <>
      <SettingsGroup
        title={t("appearance.backgroundImage")}
        description={t("appearance.backgroundImageDescription")}
      >
        <SettingsRow
          title={t("appearance.enableBackground")}
          description={t("appearance.enableBackgroundDescription")}
        >
          <SettingsSwitch
            checked={backgroundImage.enabled}
            label={t("appearance.enableBackground")}
            onChange={(enabled) => onSetBackgroundImage({ enabled })}
          />
        </SettingsRow>

        <SettingsRow
          title={t("appearance.imageSource")}
          description={t("appearance.imageSourceDescription")}
        >
          <SettingsSegmented
            label={t("appearance.imageSource")}
            options={SOURCE_OPTIONS.map((option) => ({
              value: option.kind,
              label: t(option.labelKey),
            }))}
            value={backgroundImage.sourceKind}
            onChange={handleSourceKindChange}
          />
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
                  {t("appearance.removeImage")}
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
                <SettingsSelect
                  label={t("appearance.positionLabel")}
                  options={POSITION_KEYS.map((value) => ({
                    value,
                    label: t(POSITION_LABEL_KEYS[value]),
                  }))}
                  value={backgroundImage.position}
                  onChange={(position) => onSetBackgroundImage({ position })}
                />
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
                <SettingsSelect
                  label={t("appearance.imageSizeLabel")}
                  options={SIZE_KEYS.map((value) => ({
                    value,
                    label: t(SIZE_LABEL_KEYS[value]),
                  }))}
                  value={backgroundImage.sizeMode}
                  onChange={(sizeMode) => onSetBackgroundImage({ sizeMode })}
                />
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

            <SettingsRow title={t("appearance.fill")} description={t("appearance.fillDescription")}>
              <SettingsSelect
                label={t("appearance.fillLabel")}
                options={REPEAT_KEYS.map((value) => ({
                  value,
                  label: t(REPEAT_LABEL_KEYS[value]),
                }))}
                value={backgroundImage.repeat}
                onChange={(repeat) => onSetBackgroundImage({ repeat })}
              />
            </SettingsRow>

            <SettingsRow
              title={t("appearance.blendMode")}
              description={t("appearance.blendModeDescription")}
            >
              <SettingsSelect
                label={t("appearance.blendModeLabel")}
                options={BLEND_MODE_KEYS.map((value) => ({
                  value,
                  label: t(BLEND_MODE_LABEL_KEYS[value]),
                }))}
                value={backgroundImage.blendMode}
                onChange={(blendMode) => onSetBackgroundImage({ blendMode })}
              />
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
              <SettingsSwitch
                checked={backgroundImage.frontLayer}
                label={t("appearance.frontLayer")}
                onChange={(frontLayer) => onSetBackgroundImage({ frontLayer })}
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
          {t("appearance.webLinkInvalid")}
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
