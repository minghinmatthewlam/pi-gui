import { useTranslation } from "../../i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import type { RuntimeSnapshot } from "@pi-gui/session-driver/runtime-types";
import {
  buildModelOptions,
  MODEL_OPTIONS_EMPTY_TITLE,
  thinkingOptionsFor,
  type ComposerModelOption,
  type ComposerSlashOption,
} from "./composer-commands";

interface ModelSelectorProps {
  readonly runtime: RuntimeSnapshot | undefined;
  readonly provider: string | undefined;
  readonly modelId: string | undefined;
  readonly thinkingLevel: string | undefined;
  readonly disabled?: boolean;
  readonly dropdownPlacement?: "above" | "below";
  readonly showEmptyModelControl?: boolean;
  /** Render one model+effort control that opens the effort panel, as in Codex. */
  readonly combineModelAndEffort?: boolean;
  readonly unselectedModelLabel?: string;
  readonly emptyModelLabel?: string;
  readonly emptyModelTitle?: string;
  readonly onSetModel: (provider: string, modelId: string) => void;
  readonly onSetThinking: (level: string) => void;
}

type OpenDropdown = "none" | "model" | "thinking";

const EFFORT_LABEL_KEYS = {
  off: "settings.thinking.off",
  minimal: "settings.thinking.minimal",
  low: "settings.thinking.low",
  medium: "settings.thinking.medium",
  high: "settings.thinking.high",
  xhigh: "settings.thinking.xhigh",
  max: "settings.thinking.max",
} as const;

function effortLabelKey(value: string | undefined) {
  return value ? EFFORT_LABEL_KEYS[value as keyof typeof EFFORT_LABEL_KEYS] : undefined;
}

export function ModelSelector({
  runtime,
  provider,
  modelId,
  thinkingLevel,
  disabled,
  dropdownPlacement = "above",
  showEmptyModelControl = false,
  combineModelAndEffort = false,
  unselectedModelLabel = "Choose model",
  emptyModelLabel = "Choose model",
  emptyModelTitle = MODEL_OPTIONS_EMPTY_TITLE,
  onSetModel,
  onSetThinking,
}: ModelSelectorProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<OpenDropdown>("none");
  const [modelFilter, setModelFilter] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);

  const modelOptions = useMemo(() => buildModelOptions(runtime), [runtime]);
  // Only the levels the selected model can actually use; hidden when there is nothing to choose.
  const thinkingOptions = useMemo(
    () => thinkingOptionsFor(runtime, provider, modelId),
    [runtime, provider, modelId],
  );
  const filteredModels = useMemo(() => {
    if (!modelFilter) return modelOptions;
    const q = modelFilter.toLowerCase();
    return modelOptions.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        opt.description.toLowerCase().includes(q) ||
        opt.providerId.toLowerCase().includes(q),
    );
  }, [modelOptions, modelFilter]);

  const groupedModels = useMemo(() => groupByProvider(filteredModels), [filteredModels]);
  const hasAvailableModelOptions = modelOptions.length > 0;
  // Readiness of the *selected* model comes from the snapshot pi already built
  // (design.md #6): no extra polling, no model calls.
  const selectedReadiness = useMemo(() => {
    if (!provider || !modelId) return undefined;
    const providerKnown = runtime?.providers?.some((entry) => entry.id === provider) ?? false;
    const record = runtime?.models?.find(
      (entry) => entry.providerId === provider && entry.modelId === modelId,
    );
    if (record) return record.available ? "ready" : "not-loaded";
    return providerKnown ? "listed" : "provider-unknown";
  }, [runtime, provider, modelId]);
  const readinessTitle =
    selectedReadiness === "ready"
      ? "Selected model is loaded and ready."
      : selectedReadiness === "not-loaded"
        ? "Selected model is known but not loaded on the server — load it to send."
        : selectedReadiness === "provider-unknown"
          ? "Selected provider is not in the runtime list — check the server."
          : undefined;
  const hasModelControl = Boolean(provider && modelId) || hasAvailableModelOptions;
  const shouldRenderModelControl = hasModelControl || showEmptyModelControl;
  // Short label in the badge (design.md #13); the full id stays in the tooltip.
  const modelBadgeLabel =
    provider && modelId
      ? modelId
      : hasAvailableModelOptions
        ? unselectedModelLabel
        : emptyModelLabel;
  const noMatchingModels =
    hasAvailableModelOptions && modelFilter.trim().length > 0 && groupedModels.length === 0;
  const selectedModelName =
    runtime?.models?.find((entry) => entry.providerId === provider && entry.modelId === modelId)
      ?.label ?? modelBadgeLabel;
  const activeThinking =
    thinkingOptions.find((option) => option.value === thinkingLevel) ?? thinkingOptions[0];
  const activeEffortLabelKey = effortLabelKey(activeThinking?.value);
  const activeEffortLabel = activeThinking
    ? activeEffortLabelKey
      ? t(activeEffortLabelKey)
      : activeThinking.label
    : (thinkingLevel ?? "default");
  const combined = combineModelAndEffort && shouldRenderModelControl && thinkingOptions.length > 0;

  useEffect(() => {
    if (open === "none") {
      setModelFilter("");
      return undefined;
    }

    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen("none");
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen("none");
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [open]);

  if (!shouldRenderModelControl && thinkingOptions.length === 0) {
    return null;
  }

  const modelDropdown =
    open === "model" ? (
      <div
        className={`model-selector__dropdown ${dropdownPlacement === "below" ? "model-selector__dropdown--below" : ""}${combined ? " model-selector__dropdown--align-right" : ""}`}
        onWheel={(event) => event.stopPropagation()}
      >
        <div className="model-selector__filter">
          <input
            className="model-selector__filter-input"
            placeholder={t("shell.filter.models")}
            value={modelFilter}
            onChange={(e) => setModelFilter(e.target.value)}
            autoFocus
          />
        </div>
        {groupedModels.map((group) => (
          <div key={group.provider}>
            <div className="model-selector__group-title">{group.provider}</div>
            {group.items.map((option) => {
              const isActive = option.providerId === provider && option.modelId === modelId;
              return (
                <button
                  className={`model-selector__item${isActive ? " model-selector__item--active" : ""}`}
                  key={`${option.providerId}:${option.modelId}`}
                  type="button"
                  onClick={() => {
                    if (!isActive) {
                      onSetModel(option.providerId, option.modelId);
                    }
                    setOpen("none");
                  }}
                >
                  <span className="model-selector__item-label">{option.label}</span>
                  {isActive ? (
                    <span className="model-selector__item-meta">{t("shell.active")}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ))}
        {groupedModels.length === 0 ? (
          <>
            <div className="model-selector__group-title">
              {noMatchingModels ? "No matching models" : emptyModelTitle}
            </div>
            {noMatchingModels ? (
              <div className="model-selector__empty">{t("shell.try.a.different.filter")}</div>
            ) : null}
          </>
        ) : null}
      </div>
    ) : null;

  const effortDropdown =
    open === "thinking" ? (
      <div
        className={`model-selector__dropdown effort-panel ${dropdownPlacement === "below" ? "model-selector__dropdown--below" : ""}`}
        data-testid="effort-menu"
        aria-label={t("shell.reasoning.effort")}
        onWheel={(event) => event.stopPropagation()}
      >
        <EffortPanel
          options={thinkingOptions}
          value={thinkingLevel}
          modelName={selectedModelName}
          onChooseModel={() => setOpen("model")}
          onSelect={(level) => {
            if (level !== thinkingLevel) {
              onSetThinking(level);
            }
          }}
        />
      </div>
    ) : null;

  if (combined) {
    return (
      <span className="model-selector model-selector--combined" ref={containerRef}>
        <span className="model-selector__anchor">
          <button
            className={`model-selector__badge model-selector__badge--combined${selectedReadiness && selectedReadiness !== "ready" ? " model-selector__badge--unready" : ""}`}
            type="button"
            data-testid="model-effort-selector"
            disabled={disabled}
            aria-expanded={open === "thinking"}
            aria-haspopup="menu"
            title={readinessTitle ?? `${modelBadgeLabel} · ${activeEffortLabel}`}
            onClick={() => setOpen(open === "thinking" ? "none" : "thinking")}
          >
            <span className="model-selector__badge-label">{modelBadgeLabel}</span>
            <span className="model-selector__combined-effort" data-testid="effort-badge">
              {activeEffortLabel}
            </span>
          </button>
          {modelDropdown}
          {effortDropdown}
        </span>
      </span>
    );
  }

  return (
    <span className="model-selector" ref={containerRef}>
      {shouldRenderModelControl ? (
        <span className="model-selector__anchor">
          <button
            className={`model-selector__badge${selectedReadiness && selectedReadiness !== "ready" ? " model-selector__badge--unready" : ""}`}
            type="button"
            disabled={disabled}
            aria-expanded={open === "model"}
            aria-haspopup="menu"
            title={readinessTitle ?? modelBadgeLabel}
            onClick={() => setOpen(open === "model" ? "none" : "model")}
          >
            <span className="model-selector__badge-label">{modelBadgeLabel}</span>
          </button>
          {modelDropdown}
        </span>
      ) : null}
      {thinkingOptions.length > 0 ? (
        <span className="model-selector__anchor">
          <button
            className="model-selector__badge"
            type="button"
            data-testid="effort-badge"
            disabled={disabled}
            aria-haspopup="menu"
            aria-expanded={open === "thinking"}
            onClick={() => setOpen(open === "thinking" ? "none" : "thinking")}
          >
            {activeEffortLabel}
          </button>
          {effortDropdown}
        </span>
      ) : null}
    </span>
  );
}

function EffortPanel({
  options,
  value,
  modelName,
  onChooseModel,
  onSelect,
}: {
  readonly options: readonly ComposerSlashOption[];
  readonly value: string | undefined;
  readonly modelName: string;
  readonly onChooseModel: () => void;
  readonly onSelect: (level: string) => void;
}) {
  const { t } = useTranslation();
  const railRef = useRef<HTMLDivElement | null>(null);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const dragPointerId = useRef<number | null>(null);
  const activeIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const active = options[activeIndex];
  const lastIndex = Math.max(1, options.length - 1);
  const ratio = activeIndex / lastIndex;
  const activeLabelKey = effortLabelKey(active?.value);
  const title = active ? (activeLabelKey ? t(activeLabelKey) : active.label) : (value ?? "default");
  const displayedRatio = dragRatio ?? ratio;
  const ratioAt = (clientX: number) => {
    const rect = railRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return ratio;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };
  const choose = (nextRatio: number) => {
    const option = options[Math.round(nextRatio * lastIndex)];
    if (option) onSelect(option.value);
  };
  return (
    <>
      <div className="effort-panel__title">{title}</div>
      <button
        className="effort-panel__model"
        data-testid="effort-panel-model"
        type="button"
        title={modelName}
        onClick={onChooseModel}
      >
        <span className="effort-panel__model-name">{modelName}</span>
        <span className="effort-panel__chevron" aria-hidden="true">
          ›
        </span>
      </button>
      <div
        className={`effort-panel__rail${dragRatio !== null ? " effort-panel__rail--dragging" : ""}`}
        ref={railRef}
        onPointerDown={(event) => {
          if (event.button !== 0 && event.pointerType === "mouse") return;
          event.preventDefault();
          dragPointerId.current = event.pointerId;
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragRatio(ratioAt(event.clientX));
        }}
        onPointerMove={(event) => {
          if (dragPointerId.current !== event.pointerId) return;
          setDragRatio(ratioAt(event.clientX));
        }}
        onPointerUp={(event) => {
          if (dragPointerId.current !== event.pointerId) return;
          const finalRatio = ratioAt(event.clientX);
          dragPointerId.current = null;
          setDragRatio(null);
          choose(finalRatio);
        }}
        onPointerCancel={(event) => {
          if (dragPointerId.current !== event.pointerId) return;
          dragPointerId.current = null;
          setDragRatio(null);
        }}
      >
        <div className="effort-panel__track" aria-hidden="true">
          <span className="effort-panel__fill" style={{ width: `${displayedRatio * 100}%` }} />
        </div>
        {options.map((option, index) => {
          const isActive = option.value === value;
          const position = index / lastIndex;
          const passed = displayedRatio > 0 && position <= displayedRatio + 0.001;
          return (
            <button
              className={`effort-panel__stop${isActive ? " effort-panel__stop--active" : ""}`}
              key={option.value}
              style={{ left: `${position * 100}%` }}
              type="button"
              aria-label={option.label}
              aria-pressed={isActive}
              title={option.description}
              onClick={(event) => {
                // Pointer selection is committed on the rail's pointerup after a drag;
                // keyboard-activated clicks have detail 0.
                if (event.detail === 0) onSelect(option.value);
              }}
            >
              <span
                className={`effort-panel__dot${passed ? " effort-panel__dot--passed" : ""}`}
                aria-hidden="true"
              />
              <span className="model-selector__item-label sr-only">{option.label}</span>
            </button>
          );
        })}
        <span
          className="effort-panel__thumb"
          style={{ left: `${displayedRatio * 100}%` }}
          aria-hidden="true"
        />
      </div>
    </>
  );
}

interface ModelGroup {
  readonly provider: string;
  readonly items: readonly ComposerModelOption[];
}

function groupByProvider(options: readonly ComposerModelOption[]): readonly ModelGroup[] {
  const groups = new Map<string, ComposerModelOption[]>();
  for (const option of options) {
    const existing = groups.get(option.providerId);
    if (existing) {
      existing.push(option);
    } else {
      groups.set(option.providerId, [option]);
    }
  }
  return Array.from(groups.entries()).map(([provider, items]) => ({ provider, items }));
}
