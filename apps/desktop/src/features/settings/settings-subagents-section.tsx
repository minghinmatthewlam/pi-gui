import { useEffect, useRef, useState } from "react";
import type { RuntimeSnapshot } from "@pi-gui/session-driver/runtime-types";
import {
  SUBAGENT_EFFORT_VALUES,
  SUBAGENT_MAX_PARALLEL_MAX,
  SUBAGENT_MAX_PARALLEL_MIN,
  type SubagentEffort,
  type SubagentModelMode,
  type SubagentSettings,
} from "@pi-gui/session-driver";
import { useTranslation, type Translate } from "../../i18n";
import { SettingsSelect } from "./settings-controls";
import { labelForThinking, SettingsGroup, SettingsRow } from "./settings-utils";

interface SettingsSubagentsSectionProps {
  readonly runtime?: RuntimeSnapshot;
  readonly settings: SubagentSettings;
  readonly onChange: (settings: SubagentSettings) => void;
}

const MODEL_PREFIX = "model:";

function modelValue(providerId: string, modelId: string): string {
  return `${MODEL_PREFIX}${providerId}:${modelId}`;
}

function parseModelValue(value: string): { provider: string; modelId: string } | undefined {
  if (!value.startsWith(MODEL_PREFIX)) return undefined;
  const rest = value.slice(MODEL_PREFIX.length);
  const separator = rest.indexOf(":");
  if (separator <= 0 || separator === rest.length - 1) return undefined;
  return { provider: rest.slice(0, separator), modelId: rest.slice(separator + 1) };
}

function sameSubagentSettings(left: SubagentSettings, right: SubagentSettings): boolean {
  return (
    left.modelMode === right.modelMode &&
    left.provider === right.provider &&
    left.modelId === right.modelId &&
    left.effort === right.effort &&
    left.maxParallel === right.maxParallel
  );
}

function effortOptions(
  t: Translate,
  runtime: RuntimeSnapshot | undefined,
  settings: SubagentSettings,
) {
  const selected = runtime?.models.find(
    (model) =>
      model.providerId === settings.provider &&
      model.modelId === settings.modelId &&
      model.available &&
      model.scope !== "off",
  );
  const levels =
    settings.modelMode === "model" && selected?.thinkingLevels.length
      ? selected.thinkingLevels
      : SUBAGENT_EFFORT_VALUES.filter((value) => value !== "inherit" && value !== "default");
  const options = [
    { value: "inherit", label: t("settings.subagents.effort.inherit") },
    { value: "default", label: t("settings.subagents.effort.default") },
    ...levels
      .filter((level) => level !== "inherit" && level !== "default")
      .map((level) => ({
        value: level,
        label: labelForThinking(level as Parameters<typeof labelForThinking>[0], t),
      })),
  ];
  return options.filter(
    (option, index) => options.findIndex((entry) => entry.value === option.value) === index,
  );
}

/** Subagents page: model, reasoning effort and parallel limit for agent-spawned subagents. */
export function SettingsSubagentsSection({
  runtime,
  settings,
  onChange,
}: SettingsSubagentsSectionProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(settings);
  const latestRef = useRef(settings);
  const lastSentRef = useRef<SubagentSettings | undefined>(undefined);
  useEffect(() => {
    if (lastSentRef.current) {
      if (!sameSubagentSettings(lastSentRef.current, settings)) return;
      lastSentRef.current = undefined;
    }
    latestRef.current = settings;
    setDraft(settings);
  }, [settings]);
  const applySettings = (update: (current: SubagentSettings) => SubagentSettings) => {
    const next = update(latestRef.current);
    latestRef.current = next;
    lastSentRef.current = next;
    setDraft(next);
    onChange(next);
  };
  const models = (runtime?.models ?? []).filter(
    (model) => model.available && model.scope !== "off",
  );
  const selectedValue =
    draft.modelMode === "model" && draft.provider && draft.modelId
      ? modelValue(draft.provider, draft.modelId)
      : draft.modelMode;
  const selectedConfiguredModel =
    draft.modelMode === "model" && draft.provider && draft.modelId
      ? runtime?.models.find(
          (model) => model.providerId === draft.provider && model.modelId === draft.modelId,
        )
      : undefined;
  const selectedModelUnavailable =
    draft.modelMode === "model" &&
    Boolean(draft.provider && draft.modelId) &&
    !models.some((model) => model.providerId === draft.provider && model.modelId === draft.modelId);
  const modelOptions = [
    { value: "inherit", label: t("settings.subagents.model.inherit") },
    { value: "default", label: t("settings.subagents.model.default") },
    ...models.map((model) => ({
      value: modelValue(model.providerId, model.modelId),
      label: `${model.providerName} · ${model.label}${model.local ? " (local)" : ""}`,
    })),
    ...(selectedConfiguredModel &&
    !models.some(
      (model) =>
        model.providerId === selectedConfiguredModel.providerId &&
        model.modelId === selectedConfiguredModel.modelId,
    )
      ? [
          {
            value: modelValue(selectedConfiguredModel.providerId, selectedConfiguredModel.modelId),
            label: `${selectedConfiguredModel.providerName} · ${selectedConfiguredModel.label}`,
          },
        ]
      : []),
  ];
  const parallelOptions = Array.from(
    { length: SUBAGENT_MAX_PARALLEL_MAX - SUBAGENT_MAX_PARALLEL_MIN + 1 },
    (_, index) => {
      const value = String(SUBAGENT_MAX_PARALLEL_MIN + index);
      return { value, label: value };
    },
  );

  return (
    <>
      <SettingsGroup
        description={t("settings.subagents.note")}
        icon="gear"
        title={t("settings.subagents.group")}
      >
        <SettingsRow
          description={t("settings.subagents.model.description")}
          title={t("settings.subagents.model.title")}
        >
          <SettingsSelect
            label={t("settings.subagents.model.label")}
            options={modelOptions}
            value={selectedValue}
            onChange={(value) => {
              if (value === "inherit" || value === "default") {
                applySettings((current) => ({
                  modelMode: value as SubagentModelMode,
                  effort: current.effort,
                  maxParallel: current.maxParallel,
                }));
                return;
              }
              const selected = parseModelValue(value);
              if (!selected) return;
              applySettings((current) => ({
                ...current,
                modelMode: "model",
                provider: selected.provider,
                modelId: selected.modelId,
              }));
            }}
          />
        </SettingsRow>
        {selectedModelUnavailable && draft.provider && draft.modelId ? (
          <div className="settings-row">
            <span className="settings-warning" role="status">
              {t("settings.subagents.model.unavailable", {
                provider: draft.provider,
                modelId: draft.modelId,
              })}
            </span>
          </div>
        ) : null}
        <SettingsRow
          description={t("settings.subagents.effort.description")}
          title={t("settings.subagents.effort.title")}
        >
          <SettingsSelect
            label={t("settings.subagents.effort.label")}
            options={effortOptions(t, runtime, draft)}
            value={draft.effort}
            onChange={(effort) =>
              applySettings((current) => ({ ...current, effort: effort as SubagentEffort }))
            }
          />
        </SettingsRow>
        <SettingsRow
          description={t("settings.subagents.parallel.description")}
          title={t("settings.subagents.parallel.title")}
        >
          <SettingsSelect
            label={t("settings.subagents.parallel.label")}
            options={parallelOptions}
            value={String(draft.maxParallel)}
            onChange={(value) =>
              applySettings((current) => ({ ...current, maxParallel: Number(value) }))
            }
          />
        </SettingsRow>
      </SettingsGroup>
    </>
  );
}
