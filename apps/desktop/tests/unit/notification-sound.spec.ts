import { expect, test } from "@playwright/test";
import { expectNotificationPreferences } from "../../electron/ipc/request-validation";
import {
  defaultNotificationSound,
  notificationSoundFromFile,
} from "../../electron/platform/notification-sound";

test("volume accepts silence and rejects invalid values", () => {
  expect(expectNotificationPreferences({ soundVolume: 0 })).toEqual({ soundVolume: 0 });
  expect(expectNotificationPreferences({ soundVolume: 0.35 })).toEqual({ soundVolume: 0.35 });
  for (const soundVolume of [-1, 2, NaN, "loud"]) {
    expect(() => expectNotificationPreferences({ soundVolume })).toThrow();
  }
});

test("default audio is a valid WAV and custom files are size and format checked", () => {
  const sound = defaultNotificationSound();
  const bytes = Buffer.from(sound.dataUrl.split(",")[1]!, "base64");
  expect(bytes.subarray(0, 4).toString()).toBe("RIFF");
  expect(bytes.subarray(8, 12).toString()).toBe("WAVE");
  expect(notificationSoundFromFile("bell.wav", bytes).name).toBe("bell.wav");
  expect(() => notificationSoundFromFile("bell.wav", Buffer.from("not audio"))).toThrow();
  expect(() => notificationSoundFromFile("bell.exe", bytes)).toThrow();
  expect(() => notificationSoundFromFile("bell.wav", Buffer.alloc(10 * 1024 ** 2 + 1))).toThrow();
});
