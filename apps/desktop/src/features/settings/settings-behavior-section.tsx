import { useEffect, useState } from "react";
import { useTranslation } from "../../i18n";
import { SettingsGroup, SettingsRow } from "./settings-utils";

interface SettingsBehaviorSectionProps {
  readonly modelBehaviorInstructions: string;
  readonly onSetModelBehaviorInstructions: (instructions: string) => void;
}

/**
 * User-written instructions appended to every model's system prompt in every session. The
 * text is kept in a local draft and committed on blur, like the terminal shell field, so
 * typing does not rewrite persisted state on every keystroke.
 */
export function SettingsBehaviorSection({
  modelBehaviorInstructions,
  onSetModelBehaviorInstructions,
}: SettingsBehaviorSectionProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(modelBehaviorInstructions);

  useEffect(() => {
    setDraft(modelBehaviorInstructions);
  }, [modelBehaviorInstructions]);

  const commit = () => {
    if (draft !== modelBehaviorInstructions) {
      onSetModelBehaviorInstructions(draft);
    }
  };

  return (
    <SettingsGroup title={t("settings.behavior.groupInstructions")} icon="comment">
      <SettingsRow
        title={t("settings.behavior.instructions.title")}
        description={t("settings.behavior.instructions.description")}
      >
        <textarea
          aria-label={t("settings.behavior.instructions.label")}
          className="settings-textarea"
          placeholder={t("settings.behavior.instructions.placeholder")}
          spellCheck={false}
          rows={8}
          value={draft}
          onBlur={commit}
          onChange={(event) => setDraft(event.target.value)}
        />
      </SettingsRow>
    </SettingsGroup>
  );
}
