import { useEffect, useState } from "react";
import type { NotificationSoundClip } from "../../../contracts/ipc";
import type { NotificationPreferences } from "../../../contracts/desktop-state";
import { useTranslation } from "../../i18n";
import { SettingsSwitch } from "./settings-controls";
import { SettingsGroup, SettingsRow } from "./settings-utils";
import { playNotificationAudio } from "../../ui/notification-audio";
import { ActivityHistoryDialog } from "../threads/activity-history-dialog";

interface SettingsNotificationsSectionProps {
  readonly notificationPreferences: NotificationPreferences;
  readonly onSetNotificationPreferences: (preferences: Partial<NotificationPreferences>) => void;
  readonly onSelectSession: (target: { workspaceId: string; sessionId: string }) => void;
}

export function SettingsNotificationsSection({
  notificationPreferences,
  onSetNotificationPreferences,
  onSelectSession,
}: SettingsNotificationsSectionProps) {
  const { t } = useTranslation();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [sound, setSound] = useState<NotificationSoundClip>();
  const [volume, setVolume] = useState(notificationPreferences.soundVolume ?? 1);
  const [soundBusy, setSoundBusy] = useState(true);
  const [soundError, setSoundError] = useState("");
  useEffect(() => {
    setVolume(notificationPreferences.soundVolume ?? 1);
  }, [notificationPreferences.soundVolume]);
  useEffect(() => {
    let mounted = true;
    const api = window.piApp;
    if (!api) return;
    void api.getNotificationSound().then(
      (clip) => {
        if (mounted) {
          setSound(clip);
          setSoundBusy(false);
        }
      },
      (error: unknown) => {
        if (mounted) {
          setSoundError(error instanceof Error ? error.message : String(error));
          setSoundBusy(false);
        }
      },
    );
    return () => {
      mounted = false;
    };
  }, []);
  const changeSound = (action: () => Promise<NotificationSoundClip | undefined>) => {
    setSoundBusy(true);
    setSoundError("");
    void action().then(
      (clip) => {
        if (clip) setSound(clip);
        setSoundBusy(false);
      },
      (error: unknown) => {
        setSoundError(error instanceof Error ? error.message : String(error));
        setSoundBusy(false);
      },
    );
  };
  const saveVolume = () => {
    if (volume !== (notificationPreferences.soundVolume ?? 1))
      onSetNotificationPreferences({ soundVolume: volume });
  };

  return (
    <>
      <SettingsGroup
        title={t("settings.notifications.sound.title")}
        description={t("settings.notifications.sound.description")}
        icon="bell"
      >
        <SettingsRow
          title={t("settings.notifications.sound.file")}
          description={sound?.name ?? t("settings.notifications.sound.default")}
        >
          <div className="settings-row__actions">
            <button
              type="button"
              className="button button--secondary"
              disabled={soundBusy}
              onClick={() => {
                const api = window.piApp;
                if (api) changeSound(() => api.chooseNotificationSound());
              }}
            >
              {t("settings.notifications.sound.choose")}
            </button>
            {sound?.name && (
              <button
                type="button"
                className="button button--secondary"
                disabled={soundBusy}
                onClick={() => {
                  const api = window.piApp;
                  if (api) changeSound(() => api.resetNotificationSound());
                }}
              >
                {t("settings.notifications.sound.reset")}
              </button>
            )}
            <button
              type="button"
              className="button button--secondary"
              disabled={!sound || soundBusy || volume === 0}
              onClick={() => {
                setSoundError("");
                if (sound)
                  void playNotificationAudio(sound.dataUrl, volume).catch((error: unknown) =>
                    setSoundError(error instanceof Error ? error.message : String(error)),
                  );
              }}
            >
              {t("settings.notifications.sound.preview")}
            </button>
          </div>
        </SettingsRow>
        <SettingsRow
          title={t("settings.notifications.sound.volume")}
          description={t("settings.notifications.sound.volume.description")}
        >
          <label className="notification-volume">
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={Math.round(volume * 100)}
              aria-label={t("settings.notifications.sound.volume")}
              onChange={(event) => setVolume(Number(event.currentTarget.value) / 100)}
              onPointerUp={saveVolume}
              onKeyUp={saveVolume}
              onBlur={saveVolume}
            />
            <output>{Math.round(volume * 100)}%</output>
          </label>
        </SettingsRow>
        {soundError && (
          <p className="notification-sound-error" role="alert">
            {soundError}
          </p>
        )}
      </SettingsGroup>
      <SettingsGroup
        title={t("settings.notifications.groupInApp")}
        description={t("settings.notifications.groupInApp.description")}
        icon="info"
      >
        <SettingsRow
          title={t("settings.notifications.completion.title")}
          description={t("settings.notifications.completion.description")}
        >
          <SettingsSwitch
            checked={notificationPreferences.backgroundCompletion}
            label={t("settings.notifications.completion.title")}
            onChange={(checked) => onSetNotificationPreferences({ backgroundCompletion: checked })}
          />
        </SettingsRow>
        <SettingsRow
          title={t("settings.notifications.failures.title")}
          description={t("settings.notifications.failures.description")}
        >
          <SettingsSwitch
            checked={notificationPreferences.backgroundFailure}
            label={t("settings.notifications.failures.title")}
            onChange={(checked) => onSetNotificationPreferences({ backgroundFailure: checked })}
          />
        </SettingsRow>
        <SettingsRow
          title={t("settings.notifications.attention.title")}
          description={t("settings.notifications.attention.description")}
        >
          <SettingsSwitch
            checked={notificationPreferences.attentionNeeded}
            label={t("settings.notifications.attention.title")}
            onChange={(checked) => onSetNotificationPreferences({ attentionNeeded: checked })}
          />
        </SettingsRow>
        <SettingsRow
          title={t("shell.activity.history")}
          description={t("shell.record.finished.runs.on.this.computer")}
        >
          <button
            type="button"
            className="button button--secondary"
            data-testid="activity-history-open"
            onClick={() => setHistoryOpen(true)}
          >
            {t("shell.history")}
          </button>
        </SettingsRow>
      </SettingsGroup>
      {historyOpen && window.piApp ? (
        <ActivityHistoryDialog
          api={window.piApp}
          onClose={() => setHistoryOpen(false)}
          onSelectSession={onSelectSession}
        />
      ) : null}
    </>
  );
}
