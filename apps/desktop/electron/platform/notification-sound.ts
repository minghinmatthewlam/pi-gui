import { dialog, type BrowserWindow } from "electron";
import { readFile, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { writeJsonFileAtomic } from "@pi-gui/catalogs/node/atomic-write";
import { desktopIpc, type NotificationSoundClip } from "../../contracts/ipc";

const MAX_BYTES = 10 * 1024 ** 2;

export function defaultNotificationSound(): NotificationSoundClip {
  const rate = 22050;
  const samples = Math.floor(rate * 0.28);
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const t = i / rate;
    const envelope = Math.min(1, t / 0.015) * Math.exp(-t * 15);
    const tone = Math.sin(2 * Math.PI * 660 * t) + 0.4 * Math.sin(2 * Math.PI * 990 * t);
    wav.writeInt16LE(Math.round(tone * envelope * 11000), 44 + i * 2);
  }
  return { dataUrl: `data:audio/wav;base64,${wav.toString("base64")}` };
}

export function notificationSoundFromFile(name: string, bytes: Buffer): NotificationSoundClip {
  if (bytes.length > MAX_BYTES) throw new Error("Choose an audio file smaller than 10 MiB.");
  const extension = extname(name).toLowerCase();
  const signature = bytes.subarray(0, 4).toString("ascii");
  const formats: Record<string, { mime: string; valid: boolean }> = {
    ".wav": {
      mime: "audio/wav",
      valid: signature === "RIFF" && bytes.subarray(8, 12).toString() === "WAVE",
    },
    ".mp3": {
      mime: "audio/mpeg",
      valid:
        bytes.subarray(0, 3).toString() === "ID3" ||
        (bytes[0] === 255 && ((bytes[1] ?? 0) & 224) === 224),
    },
    ".ogg": { mime: "audio/ogg", valid: signature === "OggS" },
    ".flac": { mime: "audio/flac", valid: signature === "fLaC" },
  };
  const format = formats[extension];
  if (bytes.length < 12 || !format?.valid)
    throw new Error("Choose a valid WAV, MP3, OGG or FLAC audio file.");
  return {
    name: basename(name),
    dataUrl: `data:${format.mime};base64,${bytes.toString("base64")}`,
  };
}

export class NotificationSoundService {
  private clip: Promise<NotificationSoundClip> | undefined;
  private writes = Promise.resolve();
  private readonly path: string;

  constructor(directory: string) {
    this.path = join(directory, "notification-sound.json");
  }

  current(): Promise<NotificationSoundClip> {
    return (this.clip ??= this.load());
  }

  private async load(): Promise<NotificationSoundClip> {
    try {
      if ((await stat(this.path)).size > MAX_BYTES * 1.4)
        throw new Error("Saved notification sound is too large.");
      const value: unknown = JSON.parse(await readFile(this.path, "utf8"));
      if (value === null) return defaultNotificationSound();
      if (
        !value ||
        typeof value !== "object" ||
        !("name" in value) ||
        !("dataUrl" in value) ||
        typeof value.name !== "string" ||
        typeof value.dataUrl !== "string" ||
        !/^data:audio\/[a-z]+;base64,/.test(value.dataUrl)
      )
        throw new Error("Invalid saved notification sound.");
      return notificationSoundFromFile(
        value.name,
        Buffer.from(value.dataUrl.split(",")[1]!, "base64"),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        console.warn("[notification-sound]", error);
      return defaultNotificationSound();
    }
  }

  async choose(window: BrowserWindow): Promise<NotificationSoundClip | undefined> {
    const selected = await dialog.showOpenDialog(window, {
      title: "Choose notification sound",
      properties: ["openFile"],
      filters: [{ name: "Audio", extensions: ["wav", "mp3", "ogg", "flac"] }],
    });
    const path = selected.filePaths[0];
    if (selected.canceled || !path) return undefined;
    if ((await stat(path)).size > MAX_BYTES)
      throw new Error("Choose an audio file smaller than 10 MiB.");
    const clip = notificationSoundFromFile(path, await readFile(path));
    await this.save(clip);
    return clip;
  }

  async reset(): Promise<NotificationSoundClip> {
    await this.save(null);
    return this.current();
  }

  private save(clip: NotificationSoundClip | null): Promise<void> {
    const write = this.writes.then(async () => {
      await writeJsonFileAtomic(this.path, clip);
      this.clip = Promise.resolve(clip ?? defaultNotificationSound());
    });
    this.writes = write.catch(() => undefined);
    return write;
  }

  async play(window: BrowserWindow | null, volume: number): Promise<void> {
    if (!window || window.isDestroyed() || volume <= 0) return;
    const clip = await this.current();
    if (!window.isDestroyed())
      window.webContents.send(desktopIpc.notificationSound, { ...clip, volume });
  }
}
