import type { DesktopNotificationPermissionStatus } from "./ipc";
import type { NotificationPreferences } from "./desktop-state";
import { SettingsGroup, SettingsRow } from "./settings-utils";
import type { TFunction } from "i18next";
import { useTranslation } from "./i18n";

interface SettingsNotificationsSectionProps {
  readonly notificationPreferences: NotificationPreferences;
  readonly notificationPermissionStatus: DesktopNotificationPermissionStatus;
  readonly notificationPermissionPending: boolean;
  readonly onSetNotificationPreferences: (preferences: Partial<NotificationPreferences>) => void;
  readonly onRequestNotificationPermission: () => void;
  readonly onOpenSystemNotificationSettings: () => void;
}

export function SettingsNotificationsSection({
  notificationPreferences,
  notificationPermissionStatus,
  notificationPermissionPending,
  onSetNotificationPreferences,
  onRequestNotificationPermission,
  onOpenSystemNotificationSettings,
}: SettingsNotificationsSectionProps) {
  const { t } = useTranslation();
  const statusLabel = labelForPermissionStatus(notificationPermissionStatus, t);
  const statusDescription = descriptionForPermissionStatus(notificationPermissionStatus, t);
  const showAskMacOs = notificationPermissionStatus === "default";
  const showOpenSystemSettings = notificationPermissionStatus === "denied";
  const showRecoveryActions = showAskMacOs || showOpenSystemSettings;

  return (
    <>
      <SettingsGroup
        title={t("notifications.systemGroup")}
        description={t("notifications.systemGroupDescription")}
      >
        <SettingsRow title={t("notifications.accessTitle")} description={statusDescription}>
          <span className="settings-row__value">{statusLabel}</span>
        </SettingsRow>
        {showRecoveryActions ? (
          <SettingsRow
            title={t("notifications.turnOnTitle")}
            description={
              showAskMacOs
                ? t("notifications.askHint")
                : t("notifications.deniedHint")
            }
          >
            <div className="settings-row__actions">
              {showAskMacOs ? (
                <button
                  className="button button--secondary"
                  disabled={notificationPermissionPending}
                  type="button"
                  onClick={onRequestNotificationPermission}
                >
                  {t("notifications.askMacOs")}
                </button>
              ) : null}
              {showOpenSystemSettings ? (
                <button
                  className="button button--secondary"
                  disabled={notificationPermissionPending}
                  type="button"
                  onClick={onOpenSystemNotificationSettings}
                >
                  {t("notifications.openSystemSettings")}
                </button>
              ) : null}
            </div>
          </SettingsRow>
        ) : null}
      </SettingsGroup>

      <SettingsGroup
        title={t("notifications.inAppGroup")}
        description={t("notifications.inAppGroupDescription")}
      >
        <SettingsRow
          title={t("notifications.backgroundCompletion")}
          description={t("notifications.backgroundCompletionDescription")}
        >
          <input
            aria-label={t("notifications.backgroundCompletion")}
            checked={notificationPreferences.backgroundCompletion}
            type="checkbox"
            onChange={(event) =>
              onSetNotificationPreferences({ backgroundCompletion: event.target.checked })
            }
          />
        </SettingsRow>
        <SettingsRow
          title={t("notifications.backgroundFailure")}
          description={t("notifications.backgroundFailureDescription")}
        >
          <input
            aria-label={t("notifications.backgroundFailure")}
            checked={notificationPreferences.backgroundFailure}
            type="checkbox"
            onChange={(event) =>
              onSetNotificationPreferences({ backgroundFailure: event.target.checked })
            }
          />
        </SettingsRow>
        <SettingsRow
          title={t("notifications.needsInput")}
          description={t("notifications.needsInputDescription")}
        >
          <input
            aria-label={t("notifications.needsInput")}
            checked={notificationPreferences.attentionNeeded}
            type="checkbox"
            onChange={(event) =>
              onSetNotificationPreferences({ attentionNeeded: event.target.checked })
            }
          />
        </SettingsRow>
      </SettingsGroup>
    </>
  );
}

function labelForPermissionStatus(
  status: DesktopNotificationPermissionStatus,
  t: TFunction,
): string {
  switch (status) {
    case "granted":
      return t("notifications.statusGranted");
    case "denied":
      return t("notifications.statusDenied");
    case "default":
      return t("notifications.statusDefault");
    case "unsupported":
      return t("notifications.statusUnsupported");
    default:
      return t("notifications.statusChecking");
  }
}

function descriptionForPermissionStatus(
  status: DesktopNotificationPermissionStatus,
  t: TFunction,
): string {
  switch (status) {
    case "granted":
      return t("notifications.descGranted");
    case "denied":
      return t("notifications.descDenied");
    case "default":
      return t("notifications.descDefault");
    case "unsupported":
      return t("notifications.descUnsupported");
    default:
      return t("notifications.descChecking");
  }
}
