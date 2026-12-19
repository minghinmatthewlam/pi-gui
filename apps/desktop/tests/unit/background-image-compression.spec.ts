import { expect, test } from "@playwright/test";
import {
  BACKGROUND_IMAGE_DIMENSION_STEP,
  BACKGROUND_IMAGE_MAX_ATTEMPTS,
  BACKGROUND_IMAGE_MIN_LONG_EDGE,
  BACKGROUND_IMAGE_QUALITY_FLOOR,
  BACKGROUND_IMAGE_QUALITY_START,
  backgroundImageTargetBox,
  backgroundImageTargetSize,
  firstCompressionAttempt,
  formatByteSize,
  nextCompressionAttempt,
  type CompressionAttempt,
  type ImageSize,
} from "../../src/features/settings/background-image-compression";

const SCREEN: ImageSize = { width: 1920, height: 1080 };

/** Walks the ladder the way the encoder does, stopping at the same conditions. */
function walkLadder(image: ImageSize, screen: ImageSize = SCREEN): CompressionAttempt[] {
  const attempts: CompressionAttempt[] = [];
  let attempt = firstCompressionAttempt(image, screen);
  for (let index = 0; index < BACKGROUND_IMAGE_MAX_ATTEMPTS; index += 1) {
    attempts.push(attempt);
    const next = nextCompressionAttempt(attempt, index);
    if (!next) {
      break;
    }
    attempt = next;
  }
  return attempts;
}

test("targets 1.5× the screen and never upscales the source", () => {
  expect(backgroundImageTargetBox(SCREEN)).toEqual({ width: 2880, height: 1620 });

  // Smaller than the budget: left alone.
  expect(backgroundImageTargetSize({ width: 1200, height: 800 }, SCREEN)).toEqual({
    width: 1200,
    height: 800,
  });

  // Wide and short: the width is the binding constraint.
  expect(backgroundImageTargetSize({ width: 5760, height: 2160 }, SCREEN)).toEqual({
    width: 2880,
    height: 1080,
  });

  // Tall and narrow: the height is, and the aspect ratio survives.
  expect(backgroundImageTargetSize({ width: 2000, height: 4000 }, SCREEN)).toEqual({
    width: 810,
    height: 1620,
  });
});

test("starts at high quality and shrinks the image only after the quality floor", () => {
  const attempts = walkLadder({ width: 4000, height: 3000 });

  // 4000×3000 does not fit 2880×1620, so the height binds: 0.54 → 2160×1620.
  expect(attempts[0]).toEqual({
    width: 2160,
    height: 1620,
    quality: BACKGROUND_IMAGE_QUALITY_START,
  });

  const qualities = attempts.map((attempt) => attempt.quality);
  expect(qualities.slice(0, 4)).toEqual([90, 85, 80, BACKGROUND_IMAGE_QUALITY_FLOOR]);
  expect(qualities.slice(4).every((quality) => quality === BACKGROUND_IMAGE_QUALITY_FLOOR)).toBe(
    true,
  );

  // Quality is spent first: the first four attempts share one size.
  const firstSizes = new Set(
    attempts.slice(0, 4).map((attempt) => `${attempt.width}x${attempt.height}`),
  );
  expect(firstSizes.size).toBe(1);

  // Then the dimensions step down by the fixed factor, keeping the aspect ratio.
  // The four quality rungs above all sit at the entry size, so shrinking starts
  // on the fifth attempt.
  const firstShrink = attempts[4];
  const secondShrink = attempts[5];
  expect(firstShrink?.width).toBe(Math.round(2160 * BACKGROUND_IMAGE_DIMENSION_STEP));
  expect(secondShrink?.width).toBe(
    Math.round((firstShrink?.width ?? 0) * BACKGROUND_IMAGE_DIMENSION_STEP),
  );
  for (const attempt of attempts.slice(4)) {
    expect(Math.abs(attempt.width / attempt.height - 2160 / 1620)).toBeLessThan(0.01);
  }
});

test("stops once the long edge would fall under the floor", () => {
  const attempts = walkLadder({ width: 4000, height: 3000 });
  const last = attempts[attempts.length - 1];
  expect(last).toBeDefined();
  expect(Math.max(last!.width, last!.height)).toBeGreaterThanOrEqual(
    BACKGROUND_IMAGE_MIN_LONG_EDGE,
  );

  const shrunk = Math.round(Math.max(last!.width, last!.height) * BACKGROUND_IMAGE_DIMENSION_STEP);
  expect(shrunk).toBeLessThan(BACKGROUND_IMAGE_MIN_LONG_EDGE);
  expect(nextCompressionAttempt(last!, attempts.length - 1)).toBeNull();
});

test("never runs more attempts than the cap allows", () => {
  const attempts = walkLadder({ width: 20_000, height: 12_000 });
  expect(attempts.length).toBeLessThanOrEqual(BACKGROUND_IMAGE_MAX_ATTEMPTS);
  expect(
    nextCompressionAttempt(attempts[attempts.length - 1]!, BACKGROUND_IMAGE_MAX_ATTEMPTS),
  ).toBeNull();
});

test("formats byte sizes for the dialog copy", () => {
  expect(formatByteSize(10 * 1024 * 1024)).toBe("10.0 MB");
  expect(formatByteSize(18 * 1024 * 1024 + 512 * 1024)).toBe("18.5 MB");
  expect(formatByteSize(512 * 1024)).toBe("512 KB");
  // A sub-KB size still reads as a whole KB: "0 KB" would describe a valid image
  // as empty.
  expect(formatByteSize(0)).toBe("1 KB");
});
