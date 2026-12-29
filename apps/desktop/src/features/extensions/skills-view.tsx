import { useState, type DragEvent } from "react";
import type {
  RuntimeSkillExposure,
  RuntimeSkillRecord,
  RuntimeSkillSetRecord,
} from "@pi-gui/session-driver/runtime-types";
import type { WorkspaceRecord } from "../../../contracts/desktop-state";
import { titleCase } from "../../lib/string-utils";
import { SkillIcon } from "../../ui/icons";
import {
  SettingsSegmented,
  SettingsSelect,
  SettingsSwitch,
  type SettingsSegmentedOption,
} from "../settings/settings-controls";
import { SettingsGroup, SettingsRow } from "../settings/settings-utils";
import { sourceScopeGroupLabel } from "./extension-display";
import { displayPath, ResourceDetail } from "./resource-detail";
import { ResourceEmptyState } from "./resource-list";

const GROUP_ORDER = ["Workspace", "User", "This session"];
const GENERAL_SET_ID = "general";
const SKILL_DRAG_MIME = "application/x-pi-skill-path";

const MODE_OPTIONS: readonly SettingsSegmentedOption<RuntimeSkillExposure>[] = [
  { value: "catalog", label: "Catalog" },
  { value: "deferred", label: "Tool search" },
  { value: "off", label: "Manual only" },
];

const ACCESS_OPTIONS: readonly SettingsSegmentedOption<"inherit" | RuntimeSkillExposure>[] = [
  { value: "inherit", label: "Set default" },
  { value: "catalog", label: "Catalog" },
  { value: "deferred", label: "Tool search" },
  { value: "off", label: "Manual only" },
];

interface SkillsTabProps {
  readonly workspace: WorkspaceRecord;
  readonly skills: readonly RuntimeSkillRecord[];
  readonly skillSets: readonly RuntimeSkillSetRecord[];
  readonly searching: boolean;
  readonly localOnly?: boolean;
  /** The skill whose detail page is open, looked up in the unfiltered list. */
  readonly selected?: RuntimeSkillRecord;
  readonly onSelect: (filePath: string | undefined) => void;
  readonly onToggleSkill: (filePath: string, enabled: boolean) => void;
  readonly onSetSkillExposure: (filePath: string, exposure: RuntimeSkillExposure | null) => void;
  readonly onSetSkillSetMembership: (filePath: string, setId: string) => void;
  readonly onCreateSkillSet: (name: string, mode: RuntimeSkillExposure) => void;
  readonly onUpdateSkillSet: (
    setId: string,
    patch: { readonly name?: string; readonly mode?: RuntimeSkillExposure },
  ) => void;
  readonly onDeleteSkillSet: (setId: string) => void;
  readonly onOpenSkillFolder: (filePath: string) => void;
  readonly onTrySkill: (skill: RuntimeSkillRecord) => void;
}

export function SkillsTab({
  workspace,
  skills,
  skillSets,
  searching,
  localOnly,
  selected,
  onSelect,
  onToggleSkill,
  onSetSkillExposure,
  onSetSkillSetMembership,
  onCreateSkillSet,
  onUpdateSkillSet,
  onDeleteSkillSet,
  onOpenSkillFolder,
  onTrySkill,
}: SkillsTabProps) {
  const [groupBy, setGroupBy] = useState<"sets" | "source">("sets");
  const [collapsedSets, setCollapsedSets] = useState<ReadonlySet<string>>(new Set());
  const [creatingSet, setCreatingSet] = useState(false);
  const [newSetName, setNewSetName] = useState("");
  const [newSetMode, setNewSetMode] = useState<RuntimeSkillExposure>("deferred");
  const [setError, setSetError] = useState("");
  const [editingSetId, setEditingSetId] = useState<string | undefined>();
  const [editSetName, setEditSetName] = useState("");
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | undefined>();
  const [dragOverSetId, setDragOverSetId] = useState<string | undefined>();

  const sets = normalizeSets(skillSets);
  const setById = new Map(sets.map((set) => [set.id, set]));
  const setLabel = (set: RuntimeSkillSetRecord) =>
    set.id === GENERAL_SET_ID ? "General" : set.name;

  const catalogSkills = skills.filter((skill) => skill.enabled && skill.exposure === "catalog");
  const catalogTokens = catalogSkills.reduce((sum, skill) => sum + skill.catalogTokenEstimate, 0);
  const deferredCount = skills.filter(
    (skill) => skill.enabled && skill.exposure === "deferred",
  ).length;
  const manualCount = skills.filter((skill) => skill.enabled && skill.exposure === "off").length;

  const startCreateSet = () => {
    setCreatingSet(true);
    setNewSetName("");
    setNewSetMode("deferred");
    setSetError("");
  };

  const submitCreateSet = () => {
    const name = newSetName.trim();
    if (!name) {
      setSetError("Set name is required.");
      return;
    }
    if (
      sets.some(
        (set) =>
          setLabel(set).toLowerCase() === name.toLowerCase() ||
          set.name.toLowerCase() === name.toLowerCase(),
      )
    ) {
      setSetError(`A set named "${name}" already exists.`);
      return;
    }
    onCreateSkillSet(name, newSetMode);
    setCreatingSet(false);
    setNewSetName("");
    setSetError("");
  };

  const startRename = (set: RuntimeSkillSetRecord) => {
    setEditingSetId(set.id);
    setEditSetName(setLabel(set));
    setDeleteConfirmId(undefined);
    setSetError("");
  };

  const submitRename = (set: RuntimeSkillSetRecord) => {
    const name = editSetName.trim();
    if (!name) {
      setSetError("Set name is required.");
      return;
    }
    if (
      sets.some(
        (candidate) =>
          candidate.id !== set.id &&
          (candidate.name.toLowerCase() === name.toLowerCase() ||
            setLabel(candidate).toLowerCase() === name.toLowerCase()),
      )
    ) {
      setSetError(`A set named "${name}" already exists.`);
      return;
    }
    onUpdateSkillSet(set.id, { name });
    setEditingSetId(undefined);
    setSetError("");
  };

  const handleDrop = (event: DragEvent<HTMLElement>, setId: string) => {
    event.preventDefault();
    const filePath =
      event.dataTransfer.getData(SKILL_DRAG_MIME) || event.dataTransfer.getData("text/plain");
    setDragOverSetId(undefined);
    if (filePath) onSetSkillSetMembership(filePath, setId);
  };

  const renderSkillRow = (skill: RuntimeSkillRecord) => (
    <SkillRow
      key={skill.filePath}
      sets={sets}
      setLabel={setLabel}
      skill={skill}
      onOpen={() => onSelect(skill.filePath)}
      onSetExposure={onSetSkillExposure}
      onSetMembership={onSetSkillSetMembership}
      onToggle={(enabled) => onToggleSkill(skill.filePath, enabled)}
    />
  );

  const list =
    skills.length === 0 ? (
      <ResourceEmptyState
        title={searching ? "No skills match" : "No skills yet"}
        body={
          searching
            ? "Try another name, description, set or slash command."
            : "Skills are discovered in this workspace and your user skill folders. Create one, or refresh after adding one."
        }
      />
    ) : (
      <div className="resource-list" data-testid="skills-list">
        <div className="skills-summary" data-testid="skills-token-summary">
          <div className="skills-summary__stats">
            <span>
              In catalog: {catalogSkills.length} ≈ {catalogTokens} tokens/request
            </span>
            <span>Tool search: {deferredCount}</span>
            <span>Manual only: {manualCount}</span>
          </div>
          <div className="skills-summary__actions">
            <SettingsSegmented
              label="Group skills by"
              options={[
                { value: "sets", label: "Sets" },
                { value: "source", label: "Source" },
              ]}
              value={groupBy}
              onChange={setGroupBy}
            />
            <button className="button button--secondary" type="button" onClick={startCreateSet}>
              New set
            </button>
          </div>
        </div>
        {localOnly ? (
          <p className="skills-summary__notice">
            Local-only mode keeps skills manual-only; tool search is not used for skills.
          </p>
        ) : null}
        {creatingSet ? (
          <form
            className="skill-set-form"
            onSubmit={(event) => {
              event.preventDefault();
              submitCreateSet();
            }}
          >
            <input
              aria-label="New set name"
              autoFocus
              className="skill-set-form__input"
              placeholder="Set name"
              spellCheck={false}
              value={newSetName}
              onChange={(event) => {
                setNewSetName(event.currentTarget.value);
                setSetError("");
              }}
            />
            <SettingsSelect
              label="New set exposure"
              options={MODE_OPTIONS}
              value={newSetMode}
              onChange={setNewSetMode}
            />
            <button className="button button--primary" type="submit">
              Create set
            </button>
            <button
              className="button button--secondary"
              type="button"
              onClick={() => {
                setCreatingSet(false);
                setSetError("");
              }}
            >
              Cancel
            </button>
          </form>
        ) : null}
        {setError ? (
          <p className="skill-set-form__error" role="alert">
            {setError}
          </p>
        ) : null}
        {groupBy === "sets"
          ? sets.map((set) => {
              const items = skills.filter((skill) => skill.setId === set.id);
              if (searching && items.length === 0) return null;
              const collapsed = collapsedSets.has(set.id);
              const setTokens = items
                .filter((skill) => skill.enabled && skill.exposure === "catalog")
                .reduce((sum, skill) => sum + skill.catalogTokenEstimate, 0);
              const editing = editingSetId === set.id;
              const confirmingDelete = deleteConfirmId === set.id;
              const label = setLabel(set);
              return (
                <section
                  className={`skill-set${dragOverSetId === set.id ? " skill-set--drop-target" : ""}`}
                  data-testid={`skill-set-${set.id}`}
                  data-skill-set-id={set.id}
                  key={set.id}
                  onDragOver={(event) => {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    if (dragOverSetId !== set.id) setDragOverSetId(set.id);
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                      setDragOverSetId((current) => (current === set.id ? undefined : current));
                    }
                  }}
                  onDrop={(event) => handleDrop(event, set.id)}
                >
                  <div className="skill-set__header">
                    <button
                      aria-expanded={!collapsed}
                      aria-label={`${collapsed ? "Expand" : "Collapse"} set ${label}`}
                      className="skill-set__collapse"
                      type="button"
                      onClick={() =>
                        setCollapsedSets((current) => {
                          const next = new Set(current);
                          if (next.has(set.id)) next.delete(set.id);
                          else next.add(set.id);
                          return next;
                        })
                      }
                    >
                      {collapsed ? "▸" : "▾"}
                    </button>
                    <h3 className="settings-section__title skill-set__title">
                      {label} <span className="resource-list__count">{items.length}</span>
                    </h3>
                    <span className="skill-set__tokens" data-testid={`skill-set-tokens-${set.id}`}>
                      {set.mode === "deferred" && setTokens === 0
                        ? "On demand"
                        : `≈ ${setTokens} tokens/request`}
                    </span>
                    <div className="skill-set__actions">
                      <SettingsSelect
                        label={`Exposure for set ${label}`}
                        options={MODE_OPTIONS}
                        value={set.mode}
                        onChange={(mode) => onUpdateSkillSet(set.id, { mode })}
                      />
                      {!set.builtin ? (
                        <>
                          <button
                            aria-label={`Rename set ${label}`}
                            className="skill-set__action"
                            type="button"
                            onClick={() => startRename(set)}
                          >
                            Rename
                          </button>
                          <button
                            aria-label={`Delete set ${label}`}
                            className="skill-set__action"
                            type="button"
                            onClick={() => {
                              setDeleteConfirmId(set.id);
                              setEditingSetId(undefined);
                            }}
                          >
                            Delete
                          </button>
                        </>
                      ) : null}
                    </div>
                  </div>
                  {editing ? (
                    <form
                      className="skill-set-form skill-set-form--inline"
                      onSubmit={(event) => {
                        event.preventDefault();
                        submitRename(set);
                      }}
                    >
                      <input
                        aria-label={`Set name for ${label}`}
                        autoFocus
                        className="skill-set-form__input"
                        spellCheck={false}
                        value={editSetName}
                        onChange={(event) => {
                          setEditSetName(event.currentTarget.value);
                          setSetError("");
                        }}
                      />
                      <button className="button button--primary" type="submit">
                        Save set name
                      </button>
                      <button
                        className="button button--secondary"
                        type="button"
                        onClick={() => setEditingSetId(undefined)}
                      >
                        Cancel rename
                      </button>
                    </form>
                  ) : null}
                  {confirmingDelete ? (
                    <div className="skill-set-form skill-set-form--inline">
                      <span className="skill-set-form__warning">
                        Delete "{label}"? Its skills move to General.
                      </span>
                      <button
                        aria-label={`Confirm delete set ${label}`}
                        className="button button--danger"
                        type="button"
                        onClick={() => {
                          onDeleteSkillSet(set.id);
                          setDeleteConfirmId(undefined);
                        }}
                      >
                        Confirm delete
                      </button>
                      <button
                        aria-label={`Cancel delete set ${label}`}
                        className="button button--secondary"
                        type="button"
                        onClick={() => setDeleteConfirmId(undefined)}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : null}
                  {!collapsed ? (
                    items.length > 0 ? (
                      <div className="settings-group">{items.map(renderSkillRow)}</div>
                    ) : (
                      <div className="skill-set__empty">
                        Drop skills here, or choose this set from a skill's set menu.
                      </div>
                    )
                  ) : null}
                </section>
              );
            })
          : GROUP_ORDER.map((label) => {
              const items = skills.filter((skill) => sourceScopeGroupLabel(skill.scope) === label);
              if (items.length === 0) return null;
              return (
                <section className="skill-set" key={label}>
                  <div className="skill-set__header">
                    <h3 className="settings-section__title skill-set__title">
                      {label} <span className="resource-list__count">{items.length}</span>
                    </h3>
                  </div>
                  <div className="settings-group">{items.map(renderSkillRow)}</div>
                </section>
              );
            })}
      </div>
    );

  const selectedSet = selected ? (setById.get(selected.setId) ?? sets[0]!) : undefined;

  return (
    <>
      {selected && selectedSet ? (
        <ResourceDetail
          actions={
            <>
              <button
                className="button button--secondary"
                type="button"
                onClick={() => onOpenSkillFolder(selected.filePath)}
              >
                Open folder
              </button>
              <button
                className="button button--primary"
                type="button"
                onClick={() => onTrySkill(selected)}
              >
                Try
              </button>
            </>
          }
          backLabel="All skills"
          enabled={selected.enabled}
          icon={<SkillIcon />}
          subtitle={selected.slashCommand}
          title={titleCase(selected.name)}
          onBack={() => onSelect(undefined)}
          onToggle={(enabled) => onToggleSkill(selected.filePath, enabled)}
        >
          <p className="resource-detail__description">{selected.description}</p>
          <SettingsGroup>
            <SettingsRow
              title="Set"
              description="A skill uses its set's default exposure unless it has its own override."
            >
              <SettingsSelect
                label="Skill set"
                options={sets.map((set) => ({ value: set.id, label: setLabel(set) }))}
                value={selected.setId}
                onChange={(setId) => onSetSkillSetMembership(selected.filePath, setId)}
              />
            </SettingsRow>
            <SettingsRow
              title="Model access"
              description={`Effective: ${exposureDescription(selected.exposure)}. Set "${setLabel(selectedSet)}" default: ${exposureDescription(selectedSet.mode)}.`}
            >
              <div className="skill-detail__access">
                <SettingsSegmented
                  label="Model access"
                  options={ACCESS_OPTIONS}
                  value={selected.exposureOverride ?? "inherit"}
                  onChange={(value) =>
                    onSetSkillExposure(selected.filePath, value === "inherit" ? null : value)
                  }
                />
                {selected.exposureOverride ? (
                  <button
                    className="button button--secondary"
                    type="button"
                    onClick={() => onSetSkillExposure(selected.filePath, null)}
                  >
                    Follow set default
                  </button>
                ) : null}
              </div>
            </SettingsRow>
            <SettingsRow
              title="Prompt cost"
              description={exposureCostDescription(selected, setLabel(selectedSet))}
            >
              <span className="settings-row__value" data-testid="skill-prompt-cost">
                {selected.enabled
                  ? selected.exposure === "catalog"
                    ? `≈ ${selected.catalogTokenEstimate} tokens/request`
                    : selected.exposure === "deferred"
                      ? "0 tokens in prompt"
                      : "0 tokens in prompt"
                  : "Skill disabled"}
              </span>
            </SettingsRow>
            <SettingsRow
              title="Slash command"
              description="Type it in the composer to run the skill."
            >
              <code className="resource-detail__code">{selected.slashCommand}</code>
            </SettingsRow>
            {selected.toolName ? (
              <SettingsRow
                title="Tool search name"
                description="Load it with tool_search, then call this tool."
              >
                <code className="resource-detail__code">{selected.toolName}</code>
              </SettingsRow>
            ) : null}
            <SettingsRow title="Location" description={sourceScopeGroupLabel(selected.scope)}>
              <code className="resource-detail__code" title={selected.filePath}>
                {displayPath(selected.filePath, workspace.path)}
              </code>
            </SettingsRow>
          </SettingsGroup>
        </ResourceDetail>
      ) : null}
      <div hidden={Boolean(selected)}>{list}</div>
    </>
  );
}

function SkillRow({
  skill,
  sets,
  setLabel,
  onOpen,
  onToggle,
  onSetMembership,
  onSetExposure,
}: {
  readonly skill: RuntimeSkillRecord;
  readonly sets: readonly RuntimeSkillSetRecord[];
  readonly setLabel: (set: RuntimeSkillSetRecord) => string;
  readonly onOpen: () => void;
  readonly onToggle: (enabled: boolean) => void;
  readonly onSetMembership: (filePath: string, setId: string) => void;
  readonly onSetExposure: (filePath: string, exposure: RuntimeSkillExposure | null) => void;
}) {
  const title = titleCase(skill.name);
  return (
    <div
      className={`resource-row skill-row${skill.exposure === "off" ? " skill-row--manual" : ""}`}
      data-skill-name={skill.name}
      data-exposure={skill.exposure}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(SKILL_DRAG_MIME, skill.filePath);
        event.dataTransfer.setData("text/plain", skill.filePath);
      }}
    >
      <button
        className="resource-row__main"
        data-resource-id={skill.filePath}
        type="button"
        onClick={onOpen}
      >
        <span className="resource-row__icon" aria-hidden="true">
          <SkillIcon />
        </span>
        <span className="resource-row__text">
          <span className="resource-row__title">
            {title}
            <span className="resource-row__source">{sourceScopeGroupLabel(skill.scope)}</span>
          </span>
          <span className="resource-row__description">{skill.description}</span>
        </span>
      </button>
      <div className="resource-row__controls">
        <SettingsSelect
          label={`Set for ${title}`}
          options={sets.map((set) => ({ value: set.id, label: setLabel(set) }))}
          value={skill.setId}
          onChange={(setId) => onSetMembership(skill.filePath, setId)}
        />
        <button
          aria-label={`Model access for ${title}: ${exposureLabel(skill.exposure)}`}
          className={`skill-exposure-badge skill-exposure-badge--${skill.exposure}`}
          data-testid={`skill-exposure-${skill.name}`}
          title={skill.exposureOverride ? "Per-skill override" : "Follows the set default"}
          type="button"
          onClick={() =>
            onSetExposure(
              skill.filePath,
              skill.exposure === "catalog"
                ? "deferred"
                : skill.exposure === "deferred"
                  ? "off"
                  : "catalog",
            )
          }
        >
          {exposureLabel(skill.exposure)}
          {skill.exposureOverride ? " *" : ""}
        </button>
        <SettingsSwitch checked={skill.enabled} label={`Enable ${title}`} onChange={onToggle} />
      </div>
    </div>
  );
}

function normalizeSets(sets: readonly RuntimeSkillSetRecord[]): readonly RuntimeSkillSetRecord[] {
  if (sets.some((set) => set.id === GENERAL_SET_ID)) return sets;
  return [{ id: GENERAL_SET_ID, name: "General", mode: "catalog", builtin: true }, ...sets];
}

function exposureLabel(exposure: RuntimeSkillExposure): string {
  return exposure === "catalog"
    ? "Catalog"
    : exposure === "deferred"
      ? "Tool search"
      : "Manual only";
}

function exposureDescription(exposure: RuntimeSkillExposure): string {
  return exposure === "catalog"
    ? "visible in every prompt as a skill catalog entry"
    : exposure === "deferred"
      ? "found and loaded through tool_search on demand"
      : "no automatic model access; run it with its slash command";
}

function exposureCostDescription(skill: RuntimeSkillRecord, setLabel: string): string {
  if (!skill.enabled)
    return "The skill is disabled, so it is neither in the prompt nor searchable.";
  if (skill.exposure === "catalog") {
    return `Adds its name, description and path to the system prompt on every request (${setLabel} set default${skill.exposureOverride ? ", overridden here" : ""}).`;
  }
  if (skill.exposure === "deferred") {
    return `Hidden from the prompt until tool_search loads "${skill.toolName ?? skill.name}".`;
  }
  return "Hidden from the model; only the slash command runs it.";
}
