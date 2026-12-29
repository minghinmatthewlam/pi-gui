import { useCallback, useEffect, useState } from "react";
import type { AdaptationNote, AdaptationSnapshot } from "../../../contracts/adaptation";
import { useTranslation } from "../../i18n";
import { CheckIcon, InfoIcon, SparkIcon } from "../../ui/icons";
import { LoadingSkeleton } from "../../ui/loading-skeleton";
import { SettingsSwitch } from "./settings-controls";
import { SettingsGroup, SettingsRow } from "./settings-utils";

/**
 * Settings → Adaptation. The agent saves deterministic lessons ("this command failed, that
 * variant worked") and recipes ("these checks closed this kind of request") into this project's
 * notes; this page lists both with usage counters, and lets the user forget one or stop learning.
 */
export function SettingsAdaptationSection({ workspaceId }: { readonly workspaceId: string }) {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<AdaptationSnapshot>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    const api = window.piApp;
    if (!api?.readAdaptation) return;
    setFailed(false);
    api.readAdaptation(workspaceId).then(setSnapshot, () => setFailed(true));
  }, [workspaceId]);

  useEffect(load, [load]);

  const apply = (next: Promise<AdaptationSnapshot>) => {
    setBusy(true);
    setFailed(false);
    next.then(
      (value) => {
        setSnapshot(value);
        setBusy(false);
      },
      () => {
        setFailed(true);
        setBusy(false);
      },
    );
  };

  const renderNoteList = (
    kind: AdaptationNote["kind"],
    testId: string,
    emptyKey: "settings.adaptation.emptyLessons" | "settings.adaptation.emptyRecipes",
  ) => {
    if (!snapshot) {
      return (
        <LoadingSkeleton
          className="adaptation-loading"
          label={t("settings.adaptation.loading")}
          lines={2}
        />
      );
    }
    const notes = snapshot.notes.filter((note) => note.kind === kind);
    if (notes.length === 0) {
      const EmptyIcon = kind === "lesson" ? SparkIcon : CheckIcon;
      return (
        <div className="adaptation-empty">
          <span aria-hidden="true" className="adaptation-empty__icon">
            <EmptyIcon />
          </span>
          <p>{t(emptyKey)}</p>
        </div>
      );
    }
    return (
      <ul className="adaptation-notes" data-testid={testId}>
        {notes.map((note) => (
          <li className="adaptation-note" key={note.id} data-note-id={note.id}>
            <p className="adaptation-note__text">{note.text}</p>
            <div className="adaptation-note__meta">
              <div className="adaptation-note__meta-main">
                {note.usage ? (
                  <span className="adaptation-note__usage">
                    {t("settings.adaptation.note.usage", {
                      applied: note.usage.applied,
                      helped: note.usage.helped,
                    })}
                  </span>
                ) : null}
                <span className="adaptation-note__source">
                  {t("settings.adaptation.note.meta", {
                    tool: note.toolName ?? "tool",
                    date: note.checkedAt.slice(0, 10),
                  })}
                </span>
              </div>
              <button
                className="button button--ghost adaptation-note__forget"
                disabled={busy}
                type="button"
                onClick={() => apply(window.piApp!.forgetAdaptationNote(workspaceId, note.id))}
              >
                {t("settings.adaptation.forget")}
              </button>
            </div>
          </li>
        ))}
      </ul>
    );
  };

  const stats = (kind: AdaptationNote["kind"]) => {
    const entry = kind === "recipe" ? snapshot?.stats.recipes : snapshot?.stats.lessons;
    if (!entry) return null;
    return (
      <p
        className="adaptation-stats"
        data-testid={kind === "recipe" ? "adaptation-recipes-stats" : "adaptation-lessons-stats"}
      >
        {t(
          kind === "recipe"
            ? "settings.adaptation.recipes.stats"
            : "settings.adaptation.lessons.stats",
          {
            count: entry.count,
            applied: entry.applied,
            helped: entry.helped,
          },
        )}
      </p>
    );
  };

  return (
    <>
      <SettingsGroup>
        <SettingsRow
          title={t("settings.adaptation.enabled.title")}
          description={t("settings.adaptation.enabled.description")}
        >
          <SettingsSwitch
            label={t("settings.adaptation.enabled.title")}
            checked={snapshot?.enabled ?? true}
            disabled={busy || !snapshot}
            onChange={(enabled) => apply(window.piApp!.setAdaptationEnabled(enabled))}
          />
        </SettingsRow>

        <SettingsRow
          title={t("settings.adaptation.noEgress.title")}
          description={t("settings.adaptation.noEgress.description")}
        >
          <SettingsSwitch
            label={t("settings.adaptation.noEgress.title")}
            checked={snapshot?.noEgress ?? false}
            disabled={busy || !snapshot}
            onChange={(enabled) => apply(window.piApp!.setNoEgressEnabled(enabled))}
          />
        </SettingsRow>
      </SettingsGroup>

      {failed ? (
        <div className="adaptation-alert" role="alert">
          <InfoIcon />
          <span>{t("settings.adaptation.failed")}</span>
        </div>
      ) : null}

      {!failed || snapshot ? (
        <>
          <SettingsGroup
            title={t("settings.adaptation.lessons.title")}
            description={t("settings.adaptation.lessons.description")}
            icon="sparkle"
          >
            <div className="adaptation-panel">
              {stats("lesson")}
              {renderNoteList("lesson", "adaptation-notes", "settings.adaptation.emptyLessons")}
            </div>
          </SettingsGroup>

          <SettingsGroup
            title={t("settings.adaptation.recipes.title")}
            description={t("settings.adaptation.recipes.description")}
            icon="star-full"
          >
            <div className="adaptation-panel">
              {stats("recipe")}
              {renderNoteList("recipe", "adaptation-recipes", "settings.adaptation.emptyRecipes")}
            </div>
          </SettingsGroup>
        </>
      ) : null}

      <div className="adaptation-policy" role="note">
        <span aria-hidden="true" className="adaptation-policy__icon">
          <InfoIcon />
        </span>
        <p>{t("settings.adaptation.policy")}</p>
      </div>
    </>
  );
}
