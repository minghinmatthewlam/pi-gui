import { expect, test } from "@playwright/test";
import {
  applyBackgroundImageSettingsPatch,
  BACKGROUND_IMAGE_FRONT_LAYER_CLASS,
  backgroundImageLayerClassName,
  backgroundImagePositionCss,
  backgroundImageSettingsEqual,
  backgroundImageSizeCss,
  backgroundImageSourceUrl,
  backgroundImageStyle,
  defaultBackgroundImageSettings,
  normalizeBackgroundImageSettings,
  normalizeBackgroundImageUrl,
  resolveBackgroundImageSourceState,
  withoutBackgroundImageFile,
  type BackgroundImageSettings,
} from "../../contracts/background-image";

const FILE_REF = {
  name: "wallpaper.png",
  storedName: "6f1d4c8e-1f5a-4f4b-9df0-3f2f5f7c9a10.png",
  mimeType: "image/png",
  sizeBytes: 1_024,
};

const IMAGE_URL = "https://example.com/wallpaper.png";

function settingsWithFile(): BackgroundImageSettings {
  return applyBackgroundImageSettingsPatch(defaultBackgroundImageSettings, {
    enabled: true,
    sourceKind: "file",
    file: FILE_REF,
  });
}

function patch(
  current: BackgroundImageSettings,
  next: Partial<BackgroundImageSettings>,
): BackgroundImageSettings {
  return applyBackgroundImageSettingsPatch(current, next);
}

test("normalizes persisted settings and drops unknown values", () => {
  expect(normalizeBackgroundImageSettings(undefined)).toEqual(defaultBackgroundImageSettings);
  const persisted = normalizeBackgroundImageSettings({
    enabled: true,
    sourceKind: "url",
    url: IMAGE_URL,
    position: "diagonal",
    sizeMode: "cover",
    opacity: 4,
    repeat: "repeat-xy",
  });
  expect(persisted).toEqual({
    ...defaultBackgroundImageSettings,
    enabled: true,
    sourceKind: "url",
    url: IMAGE_URL,
    opacity: 1,
  });
  const unusableFile = { name: "", storedName: "", mimeType: "image/png" };
  const unusable = { enabled: "yes", sourceKind: "file", file: unusableFile };
  expect(normalizeBackgroundImageSettings(unusable)).toEqual(defaultBackgroundImageSettings);
});

test("clamps patched values", () => {
  const clamped = patch(defaultBackgroundImageSettings, {
    enabled: true,
    sourceKind: "file",
    file: FILE_REF,
    position: "custom",
    positionX: 140,
    positionY: -20,
    sizeMode: "custom",
    sizePercent: 900,
    opacity: -1,
  });
  expect(clamped.sourceKind).toBe("file");
  expect(clamped.positionX).toBe(100);
  expect(clamped.positionY).toBe(0);
  expect(clamped.sizePercent).toBe(400);
  expect(clamped.opacity).toBe(0);
});

test("keeps the layer behind the shell unless the front layer is switched on", () => {
  const base = settingsWithFile();
  // Persisted states written before the switch existed stay behind the shell.
  expect(normalizeBackgroundImageSettings({ enabled: true }).frontLayer).toBe(false);
  expect(normalizeBackgroundImageSettings({ enabled: true, frontLayer: "yes" }).frontLayer).toBe(
    false,
  );
  expect(patch(base, { frontLayer: true }).frontLayer).toBe(true);
  // The switch round-trips through a persisted write and read.
  expect(normalizeBackgroundImageSettings(patch(base, { frontLayer: true })).frontLayer).toBe(true);
  expect(backgroundImageLayerClassName(base)).toBe("background-image-layer");
  expect(backgroundImageLayerClassName({ ...base, frontLayer: true })).toBe(
    `background-image-layer ${BACKGROUND_IMAGE_FRONT_LAYER_CLASS}`,
  );
  // The painted style itself never changes with the stacking switch.
  expect(backgroundImageStyle({ ...base, frontLayer: true }, IMAGE_URL)).toEqual(
    backgroundImageStyle(base, IMAGE_URL),
  );
});

test("only accepts known blend modes and maps them onto the style", () => {
  const base = settingsWithFile();
  // Persisted states from before the option existed, and junk values, stay normal.
  expect(normalizeBackgroundImageSettings({ enabled: true }).blendMode).toBe("normal");
  expect(normalizeBackgroundImageSettings({ blendMode: "glow" }).blendMode).toBe("normal");
  expect(normalizeBackgroundImageSettings({ blendMode: "multiply" }).blendMode).toBe("multiply");
  const multiplied = patch(base, { blendMode: "multiply" });
  expect(multiplied.blendMode).toBe("multiply");
  expect(normalizeBackgroundImageSettings(multiplied).blendMode).toBe("multiply");
  expect(backgroundImageStyle(base, IMAGE_URL)?.mixBlendMode).toBe("normal");
  expect(backgroundImageStyle(multiplied, IMAGE_URL)?.mixBlendMode).toBe("multiply");
  // The option takes part in the change comparison, so a blend-only edit persists.
  expect(backgroundImageSettingsEqual(base, multiplied)).toBe(false);
  expect(backgroundImageSettingsEqual(multiplied, { ...multiplied })).toBe(true);
});

test("keeps the source kind reachable", () => {
  const file = settingsWithFile();
  // A file source with no copied file falls back to the remembered link.
  const linked = patch(defaultBackgroundImageSettings, { file: FILE_REF });
  expect(linked.sourceKind).toBe("none");
  expect(patch(file, { sourceKind: "url", url: "" }).sourceKind).toBe("file");
  expect(withoutBackgroundImageFile(file).sourceKind).toBe("none");
  expect(withoutBackgroundImageFile(patch(file, { url: IMAGE_URL })).sourceKind).toBe("url");
});

test("only accepts plain http and https image links", () => {
  expect(normalizeBackgroundImageUrl("")).toBe("");
  expect(normalizeBackgroundImageUrl(IMAGE_URL)).toBe(IMAGE_URL);
  expect(normalizeBackgroundImageUrl("https://example.com")).toBe("https://example.com/");
  for (const rejected of [
    "java\nscript:alert(1)",
    "data:image/svg+xml,<svg></svg>",
    "file:///etc/passwd",
    "example.com/wallpaper.png",
  ]) {
    expect(normalizeBackgroundImageUrl(rejected)).toBeUndefined();
  }
});

test("maps position, size, repeat and opacity onto layer css", () => {
  const base = settingsWithFile();
  const custom: BackgroundImageSettings = { ...base, position: "custom", positionX: 30 };
  expect(backgroundImagePositionCss({ ...base, position: "bottom-right" })).toBe("100% 100%");
  expect(backgroundImagePositionCss(custom)).toBe("30% 50%");
  expect(backgroundImageSizeCss({ ...base, sizeMode: "contain" })).toBe("contain");
  expect(backgroundImageSizeCss({ ...base, sizeMode: "custom", sizePercent: 40 })).toBe("40% auto");
  expect(backgroundImageStyle({ ...base, enabled: false }, IMAGE_URL)).toBeNull();
  expect(backgroundImageStyle(base, undefined)).toBeNull();
  const style = backgroundImageStyle({ ...base, repeat: "repeat", opacity: 0.25 }, IMAGE_URL);
  expect(style).toEqual({
    backgroundImage: `url(${JSON.stringify(IMAGE_URL)})`,
    backgroundPosition: "50% 50%",
    backgroundSize: "cover",
    backgroundRepeat: "repeat",
    mixBlendMode: "normal",
    opacity: 0.25,
  });
  // A source can never break out of the url() string.
  const quoted = backgroundImageStyle(base, 'https://e.com/a"b');
  expect(quoted?.backgroundImage).toBe('url("https://e.com/a\\"b")');
});

test("resolves the painted source for links, local copies and missing files", () => {
  const base = settingsWithFile();
  const payload = { mimeType: "image/png", data: "AAA" };
  const cached = { storedName: FILE_REF.storedName, payload };
  expect(backgroundImageSourceUrl(base, payload)).toBe("data:image/png;base64,AAA");
  expect(resolveBackgroundImageSourceState(base, undefined).status).toBe("loading");
  expect(resolveBackgroundImageSourceState(base, cached)).toEqual({
    status: "ready",
    url: "data:image/png;base64,AAA",
  });
  expect(resolveBackgroundImageSourceState(base, { ...cached, payload: null })).toEqual({
    status: "missing",
  });
  expect(resolveBackgroundImageSourceState(base, { storedName: "other.png", payload })).toEqual({
    status: "loading",
  });
  const linked = patch(base, { sourceKind: "url", url: IMAGE_URL });
  expect(resolveBackgroundImageSourceState(linked, undefined)).toEqual({
    status: "ready",
    url: IMAGE_URL,
  });
  expect(resolveBackgroundImageSourceState(withoutBackgroundImageFile(base), undefined)).toEqual({
    status: "empty",
  });
});
