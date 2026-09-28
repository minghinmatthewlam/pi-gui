/**
 * Background-image appearance settings.
 *
 * Shared by the renderer (Appearance settings + the shell layer) and the main
 * process (persistence + the copied local file), and exercised directly by the
 * unit lane, so this module stays pure data + validation: no Node builtins, no
 * React, and no Electron imports.
 */

export const backgroundImageSourceKinds = ["none", "url", "file"] as const;
export type BackgroundImageSourceKind = (typeof backgroundImageSourceKinds)[number];

export const backgroundImagePositions = [
  "center",
  "top",
  "bottom",
  "left",
  "right",
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
  "custom",
] as const;
export type BackgroundImagePosition = (typeof backgroundImagePositions)[number];

export const backgroundImageSizeModes = ["cover", "contain", "auto", "custom"] as const;
export type BackgroundImageSizeMode = (typeof backgroundImageSizeModes)[number];

export const backgroundImageRepeats = ["no-repeat", "repeat", "repeat-x", "repeat-y"] as const;
export type BackgroundImageRepeat = (typeof backgroundImageRepeats)[number];

/**
 * CSS `mix-blend-mode` values for the layer. Chromium supports every keyword
 * here except `plus-darker`, which is why that one is left out.
 */
export const backgroundImageBlendModes = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
  "plus-lighter",
] as const;
export type BackgroundImageBlendMode = (typeof backgroundImageBlendModes)[number];

export const BACKGROUND_IMAGE_SIZE_PERCENT_MIN = 5;
export const BACKGROUND_IMAGE_SIZE_PERCENT_MAX = 400;
export const MAX_BACKGROUND_IMAGE_BYTES = 10 * 1024 * 1024;
/** Upper bound for a remote background: only plain web links are accepted. */
export const MAX_BACKGROUND_IMAGE_URL_LENGTH = 2_048;

export const backgroundImageMimeTypes = [
  { extension: "png", mimeType: "image/png" },
  { extension: "jpg", mimeType: "image/jpeg" },
  { extension: "jpeg", mimeType: "image/jpeg" },
  { extension: "webp", mimeType: "image/webp" },
  { extension: "gif", mimeType: "image/gif" },
] as const;

export type BackgroundImageMimeType = (typeof backgroundImageMimeTypes)[number]["mimeType"];

const MIME_TYPE_BY_EXTENSION = new Map<string, string>(
  backgroundImageMimeTypes.map((type) => [type.extension, type.mimeType] as const),
);
const EXTENSION_BY_MIME_TYPE = new Map<string, string>(
  backgroundImageMimeTypes.map((type) => [type.mimeType, type.extension] as const),
);
const SUPPORTED_MIME_TYPES = new Set<string>(backgroundImageMimeTypes.map((type) => type.mimeType));

/** Extension to store a copy under, so the file on disk matches its content. */
export function backgroundImageExtensionForMimeType(mimeType: string): string | undefined {
  return EXTENSION_BY_MIME_TYPE.get(mimeType);
}

export const BACKGROUND_IMAGE_EXTENSIONS: readonly string[] = backgroundImageMimeTypes.map(
  (type) => type.extension,
);

export interface BackgroundImageFileRef {
  /** Original file name, for display only. */
  readonly name: string;
  /** Unique copy inside the app data directory; doubles as the cache key. */
  readonly storedName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

export interface BackgroundImageSettings {
  readonly enabled: boolean;
  readonly sourceKind: BackgroundImageSourceKind;
  /** Remote image URL; only meaningful when `sourceKind` is "url". */
  readonly url: string;
  /** Copied local image; only meaningful when `sourceKind` is "file". */
  readonly file?: BackgroundImageFileRef;
  readonly position: BackgroundImagePosition;
  /** Horizontal offset in percent, used when `position` is "custom". */
  readonly positionX: number;
  /** Vertical offset in percent, used when `position` is "custom". */
  readonly positionY: number;
  readonly sizeMode: BackgroundImageSizeMode;
  /** Rendered width in percent of the window, used when `sizeMode` is "custom". */
  readonly sizePercent: number;
  readonly repeat: BackgroundImageRepeat;
  /** CSS blend mode used when the layer composites over what is below it. */
  readonly blendMode: BackgroundImageBlendMode;
  /** Layer opacity, 0–1. */
  readonly opacity: number;
  /**
   * Paint the layer above every other surface (menus, tooltips, dialogs)
   * instead of behind the shell. The layer keeps `pointer-events: none`, so the
   * UI underneath stays fully usable; only its opacity decides how much of the
   * image covers it.
   */
  readonly frontLayer: boolean;
}

/**
 * A background image read out of the profile copy for the sandboxed renderer.
 * The renderer cannot touch `file://`, so the bytes cross IPC as base64.
 */
export interface BackgroundImageSourcePayload {
  readonly mimeType: string;
  readonly data: string;
}

/** Last local copy the renderer managed to read, tagged with its stored name. */
export interface CachedBackgroundImageSource {
  readonly storedName: string;
  readonly payload: BackgroundImageSourcePayload | null;
}

export type BackgroundImageSourceState =
  | { readonly status: "empty" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly url: string }
  | { readonly status: "missing" };

export type BackgroundImageSourceStatus = BackgroundImageSourceState["status"];

export const emptyBackgroundImageSourceState: BackgroundImageSourceState = { status: "empty" };

/**
 * Whether the current settings can actually paint something, and why not when
 * they cannot. `enabled` is deliberately ignored: the settings UI shows the
 * source status even while the layer is switched off.
 */
export function resolveBackgroundImageSourceState(
  settings: BackgroundImageSettings,
  cached: CachedBackgroundImageSource | undefined,
): BackgroundImageSourceState {
  const storedName = settings.sourceKind === "file" ? settings.file?.storedName : undefined;
  const localImage = storedName && cached?.storedName === storedName ? cached.payload : undefined;
  const url = backgroundImageSourceUrl(settings, localImage ?? undefined);
  if (url) {
    return { status: "ready", url };
  }
  if (settings.sourceKind === "file" && storedName) {
    return cached?.storedName === storedName ? { status: "missing" } : { status: "loading" };
  }
  return emptyBackgroundImageSourceState;
}

export const defaultBackgroundImageSettings: BackgroundImageSettings = {
  enabled: false,
  sourceKind: "none",
  url: "",
  position: "center",
  positionX: 50,
  positionY: 50,
  sizeMode: "cover",
  sizePercent: 100,
  repeat: "no-repeat",
  blendMode: "normal",
  opacity: 0.5,
  frontLayer: false,
};

export interface BackgroundImageLayerStyle {
  readonly backgroundImage: string;
  readonly backgroundPosition: string;
  readonly backgroundSize: string;
  readonly backgroundRepeat: string;
  readonly mixBlendMode: BackgroundImageBlendMode;
  readonly opacity: number;
}

/**
 * Accept only plain `http(s)` links. Anything else (including `javascript:`,
 * `data:` and `file:`) resolves to `undefined` so a crafted value can never
 * reach the CSS layer. An empty string is a valid "no URL" value.
 */
export function normalizeBackgroundImageUrl(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }
  if (trimmed.length > MAX_BACKGROUND_IMAGE_URL_LENGTH) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return undefined;
  }
  if (!parsed.hostname) {
    return undefined;
  }
  const serialized = parsed.toString();
  return serialized.length > MAX_BACKGROUND_IMAGE_URL_LENGTH ? undefined : serialized;
}

export function backgroundImageMimeTypeForName(name: string): string | undefined {
  const extension = name.split(".").pop()?.trim().toLowerCase();
  return extension ? MIME_TYPE_BY_EXTENSION.get(extension) : undefined;
}

function isSupportedMimeType(value: unknown): value is BackgroundImageMimeType {
  return typeof value === "string" && SUPPORTED_MIME_TYPES.has(value);
}

function includes<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

function toBackgroundImageFileRef(value: unknown): BackgroundImageFileRef | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const storedName = typeof record.storedName === "string" ? record.storedName.trim() : "";
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (!storedName || !name || !isSupportedMimeType(record.mimeType)) {
    return undefined;
  }
  const sizeBytes = typeof record.sizeBytes === "number" ? record.sizeBytes : 0;
  return {
    name,
    storedName,
    mimeType: record.mimeType,
    sizeBytes: Number.isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes : 0,
  };
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, value));
}

/**
 * `Partial<BackgroundImageSettings>` keeps the `readonly` modifiers, so it cannot
 * be built field by field. This writable view is local to the narrowing below.
 */
type BackgroundImageSettingsPatch = {
  -readonly [K in keyof BackgroundImageSettings]?: BackgroundImageSettings[K];
};

/**
 * Narrow an untrusted payload (persisted JSON or an IPC patch) to the fields
 * this setting owns, so partial or stale writers can never inject unknown keys
 * or invalid values into the state.
 */
export function toBackgroundImageSettingsPatch(value: unknown): Partial<BackgroundImageSettings> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const record = value as Record<string, unknown>;
  const patch: BackgroundImageSettingsPatch = {};

  if (typeof record.enabled === "boolean") {
    patch.enabled = record.enabled;
  }
  if (includes(backgroundImageSourceKinds, record.sourceKind)) {
    patch.sourceKind = record.sourceKind;
  }
  if (typeof record.url === "string") {
    patch.url = record.url;
  }
  const file = toBackgroundImageFileRef(record.file);
  if (file) {
    patch.file = file;
  }
  if (includes(backgroundImagePositions, record.position)) {
    patch.position = record.position;
  }
  if (typeof record.positionX === "number") {
    patch.positionX = record.positionX;
  }
  if (typeof record.positionY === "number") {
    patch.positionY = record.positionY;
  }
  if (includes(backgroundImageSizeModes, record.sizeMode)) {
    patch.sizeMode = record.sizeMode;
  }
  if (typeof record.sizePercent === "number") {
    patch.sizePercent = record.sizePercent;
  }
  if (includes(backgroundImageRepeats, record.repeat)) {
    patch.repeat = record.repeat;
  }
  if (includes(backgroundImageBlendModes, record.blendMode)) {
    patch.blendMode = record.blendMode;
  }
  if (typeof record.opacity === "number") {
    patch.opacity = record.opacity;
  }
  if (typeof record.frontLayer === "boolean") {
    patch.frontLayer = record.frontLayer;
  }

  return patch;
}

/**
 * Apply a validated patch on top of the current settings. Invalid fields fall
 * back to the current value, and `sourceKind` is always reconciled with the
 * sources that actually exist, so the layer can never point at nothing.
 */
export function applyBackgroundImageSettingsPatch(
  current: BackgroundImageSettings,
  patch: Partial<BackgroundImageSettings>,
): BackgroundImageSettings {
  const url = typeof patch.url === "string" ? normalizeBackgroundImageUrl(patch.url) : undefined;
  const nextUrl = url ?? current.url;
  const nextFile = patch.file ?? current.file;

  let sourceKind = patch.sourceKind ?? current.sourceKind;
  if (sourceKind === "url" && !nextUrl) {
    sourceKind = nextFile ? "file" : "none";
  } else if (sourceKind === "file" && !nextFile) {
    sourceKind = nextUrl ? "url" : "none";
  }

  return {
    enabled: patch.enabled ?? current.enabled,
    sourceKind,
    url: nextUrl,
    ...(nextFile ? { file: nextFile } : {}),
    position: patch.position ?? current.position,
    positionX: clampNumber(patch.positionX, 0, 100, current.positionX),
    positionY: clampNumber(patch.positionY, 0, 100, current.positionY),
    sizeMode: patch.sizeMode ?? current.sizeMode,
    sizePercent: Math.round(
      clampNumber(
        patch.sizePercent,
        BACKGROUND_IMAGE_SIZE_PERCENT_MIN,
        BACKGROUND_IMAGE_SIZE_PERCENT_MAX,
        current.sizePercent,
      ),
    ),
    repeat: patch.repeat ?? current.repeat,
    blendMode: patch.blendMode ?? current.blendMode,
    opacity: clampNumber(patch.opacity, 0, 1, current.opacity),
    frontLayer: patch.frontLayer ?? current.frontLayer,
  };
}

/** Drop the copied local image and fall back to the remembered web link. */
export function withoutBackgroundImageFile(
  current: BackgroundImageSettings,
): BackgroundImageSettings {
  const { file: _removed, ...rest } = current;
  return {
    ...rest,
    sourceKind: current.url ? "url" : "none",
  };
}

export function normalizeBackgroundImageSettings(value: unknown): BackgroundImageSettings {
  return applyBackgroundImageSettingsPatch(
    defaultBackgroundImageSettings,
    toBackgroundImageSettingsPatch(value),
  );
}

export function backgroundImageSettingsEqual(
  a: BackgroundImageSettings,
  b: BackgroundImageSettings,
): boolean {
  return (
    a.enabled === b.enabled &&
    a.sourceKind === b.sourceKind &&
    a.url === b.url &&
    a.position === b.position &&
    a.positionX === b.positionX &&
    a.positionY === b.positionY &&
    a.sizeMode === b.sizeMode &&
    a.sizePercent === b.sizePercent &&
    a.repeat === b.repeat &&
    a.blendMode === b.blendMode &&
    a.opacity === b.opacity &&
    a.frontLayer === b.frontLayer &&
    (a.file?.storedName ?? "") === (b.file?.storedName ?? "") &&
    (a.file?.name ?? "") === (b.file?.name ?? "") &&
    (a.file?.mimeType ?? "") === (b.file?.mimeType ?? "") &&
    (a.file?.sizeBytes ?? 0) === (b.file?.sizeBytes ?? 0)
  );
}

const POSITION_CSS: Record<Exclude<BackgroundImagePosition, "custom">, string> = {
  center: "50% 50%",
  top: "50% 0%",
  bottom: "50% 100%",
  left: "0% 50%",
  right: "100% 50%",
  "top-left": "0% 0%",
  "top-right": "100% 0%",
  "bottom-left": "0% 100%",
  "bottom-right": "100% 100%",
};

export function backgroundImagePositionCss(settings: BackgroundImageSettings): string {
  if (settings.position === "custom") {
    return `${settings.positionX}% ${settings.positionY}%`;
  }
  return POSITION_CSS[settings.position];
}

export function backgroundImageSizeCss(settings: BackgroundImageSettings): string {
  switch (settings.sizeMode) {
    case "cover":
      return "cover";
    case "contain":
      return "contain";
    case "custom":
      return `${settings.sizePercent}% auto`;
    default:
      return "auto";
  }
}

/**
 * The value for a `data:`/remote source, or undefined when nothing should be
 * painted. A local image is delivered as base64 because the renderer runs
 * sandboxed and cannot read the copied file itself.
 */
export function backgroundImageSourceUrl(
  settings: BackgroundImageSettings,
  localImage: { readonly mimeType: string; readonly data: string } | undefined,
): string | undefined {
  if (settings.sourceKind === "url") {
    return normalizeBackgroundImageUrl(settings.url) || undefined;
  }
  if (settings.sourceKind === "file" && localImage) {
    return `data:${localImage.mimeType};base64,${localImage.data}`;
  }
  return undefined;
}

/**
 * Style for the fixed shell layer. `JSON.stringify` gives a CSS-safe quoted
 * string (escaped quotes/backslashes), so a URL can never break out of `url()`.
 */
export function backgroundImageStyle(
  settings: BackgroundImageSettings,
  source: string | undefined,
): BackgroundImageLayerStyle | null {
  if (!settings.enabled || !source) {
    return null;
  }
  return {
    backgroundImage: `url(${JSON.stringify(source)})`,
    backgroundPosition: backgroundImagePositionCss(settings),
    backgroundSize: backgroundImageSizeCss(settings),
    backgroundRepeat: settings.repeat,
    mixBlendMode: settings.blendMode,
    opacity: settings.opacity,
  };
}

export const BACKGROUND_IMAGE_LAYER_CLASS = "background-image-layer";
/** Modifier that lifts the layer above every other surface. */
export const BACKGROUND_IMAGE_FRONT_LAYER_CLASS = "background-image-layer--front";

/**
 * Class list for the fixed shell layer: the base class always, plus the front
 * modifier when the image has to be painted over the whole UI. Kept here, next
 * to the rest of the CSS mapping, so the unit lane can pin it.
 */
export function backgroundImageLayerClassName(settings: BackgroundImageSettings): string {
  return settings.frontLayer
    ? `${BACKGROUND_IMAGE_LAYER_CLASS} ${BACKGROUND_IMAGE_FRONT_LAYER_CLASS}`
    : BACKGROUND_IMAGE_LAYER_CLASS;
}

export function backgroundImageSourceLabel(settings: BackgroundImageSettings): string {
  switch (settings.sourceKind) {
    case "url":
      return normalizeBackgroundImageUrl(settings.url) || "No web link";
    case "file":
      return settings.file?.name ?? "No local image";
    default:
      return "No image selected";
  }
}
