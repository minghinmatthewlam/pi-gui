import { useEffect } from "react";
import type { PiDesktopApi } from "../../contracts/ipc";

let playing: HTMLAudioElement | undefined;

export async function playNotificationAudio(dataUrl: string, volume: number): Promise<void> {
  playing?.pause();
  if (volume <= 0) return;
  const audio = new Audio(dataUrl);
  audio.volume = Math.max(0, Math.min(1, volume));
  playing = audio;
  await audio.play();
}

export function useNotificationAudio(api: PiDesktopApi | undefined): void {
  useEffect(
    () =>
      api?.onNotificationSound(({ dataUrl, volume }) => {
        void playNotificationAudio(dataUrl, volume).catch((error: unknown) => {
          console.warn("[notification-sound] Playback failed", error);
        });
      }),
    [api],
  );
}
