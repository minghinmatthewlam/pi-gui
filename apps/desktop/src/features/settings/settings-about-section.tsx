import { useEffect, useState } from "react";
import { useTranslation } from "../../i18n";
import { SettingsGroup, SettingsRow } from "./settings-utils";

const REPOSITORY_URL = "https://github.com/DredusCLWN/pi-gui";

const ABOUT_LINKS = [
  { id: "github", labelKey: "settings.about.links.github", url: REPOSITORY_URL },
  { id: "releases", labelKey: "settings.about.links.releases", url: `${REPOSITORY_URL}/releases` },
  { id: "issues", labelKey: "settings.about.links.issues", url: `${REPOSITORY_URL}/issues` },
] as const;

export function SettingsAboutSection() {
  const { t } = useTranslation();
  const [version, setVersion] = useState<string | null>(null);
  const [versionState, setVersionState] = useState<"loading" | "ready" | "unavailable">("loading");

  useEffect(() => {
    let cancelled = false;
    const api = window.piApp;
    if (!api || typeof api.getAppVersion !== "function") {
      setVersionState("unavailable");
      return;
    }
    void api.getAppVersion().then(
      (value) => {
        if (cancelled) return;
        setVersion(value);
        setVersionState("ready");
      },
      (error: unknown) => {
        if (cancelled) return;
        setVersionState("unavailable");
        console.error("[renderer] getAppVersion failed", error);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const versionDescription =
    versionState === "ready" && version
      ? version
      : t(
          versionState === "unavailable"
            ? "settings.about.version.unavailable"
            : "settings.about.version.loading",
        );

  const openLink = (url: string) => {
    const api = window.piApp;
    if (!api) return;
    void api.openExternal(url).catch((error: unknown) => {
      console.error("[renderer] openExternal failed", error);
    });
  };

  return (
    <>
      <SettingsGroup
        title={t("settings.about.title")}
        description={t("settings.about.description")}
        icon="info"
      >
        <SettingsRow title={t("settings.about.version.title")} description={versionDescription} />
      </SettingsGroup>

      <SettingsGroup title={t("settings.about.links.title")} icon="link-external">
        {ABOUT_LINKS.map((link) => (
          <SettingsRow key={link.id} title={t(link.labelKey)} description={link.url}>
            <button
              aria-label={`${t("settings.about.open")}: ${t(link.labelKey)}`}
              className="button button--secondary"
              data-testid={`about-link-${link.id}`}
              type="button"
              onClick={() => openLink(link.url)}
            >
              {t("settings.about.open")}
            </button>
          </SettingsRow>
        ))}
      </SettingsGroup>

      <SettingsGroup title={t("settings.about.license.title")} icon="law">
        <SettingsRow
          title={t("settings.about.license.value")}
          description={t("settings.about.license.description")}
        />
      </SettingsGroup>

      <SettingsGroup title={t("settings.about.credits.title")} icon="heart">
        <SettingsRow
          title={t("settings.about.credits.name")}
          description={t("settings.about.credits.description")}
        />
      </SettingsGroup>
    </>
  );
}
