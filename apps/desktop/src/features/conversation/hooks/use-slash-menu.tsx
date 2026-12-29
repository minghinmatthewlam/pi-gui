import { useEffect, useState, type Dispatch, type KeyboardEvent, type SetStateAction } from "react";
import type { RuntimeCommandRecord, RuntimeSnapshot } from "@pi-gui/session-driver/runtime-types";
import type {
  DesktopAppState,
  ExtensionCommandCompatibilityRecord,
  SessionRecord,
  WorkspaceRecord,
} from "../../../../contracts/desktop-state";
import {
  buildModelOptions,
  isExactSlashCommand,
  buildSlashCommandSections,
  flattenSlashSections,
  slashOptionEmptyState,
  slashOptionsForCommand,
  type ComposerSlashCommand,
  type ComposerSlashCommandSection,
  type ComposerSlashOptionEmptyState,
  type ComposerSlashOption,
} from "../composer-commands";
import type { PiDesktopApi } from "../../../../contracts/ipc";
import { deriveModelOnboardingState } from "../../settings/model-onboarding";
import type { SettingsSection } from "../../settings/settings-view";

interface ActiveSlashFlow {
  readonly command: ComposerSlashCommand;
}

interface ActiveSlashQuery {
  readonly query: string;
  readonly start: number;
  readonly end: number;
  readonly isPrimary: boolean;
}

export function nextMenuIndex(current: number, delta: number, total: number): number {
  if (!total) {
    return 0;
  }
  return (current + delta + total) % total;
}

function extractActiveSlashQuery(text: string): ActiveSlashQuery | undefined {
  const match = /\/[^\s]*$/.exec(text);
  if (!match || match.index < 0) {
    return undefined;
  }

  const query = match[0];
  const start = match.index;
  const prefix = text.slice(0, start);
  return {
    query,
    start,
    end: start + query.length,
    isPrimary: prefix.trim().length === 0,
  };
}

interface UseSlashMenuParams {
  readonly composerDraft: string;
  readonly setComposerDraft: Dispatch<SetStateAction<string>>;
  readonly selectedRuntime: RuntimeSnapshot | undefined;
  readonly selectedModelRuntime: RuntimeSnapshot | undefined;
  readonly sessionCommands: readonly RuntimeCommandRecord[];
  readonly commandCompatibility: readonly ExtensionCommandCompatibilityRecord[];
  readonly selectedSessionKey: string;
  readonly selectedSession: SessionRecord | undefined;
  readonly selectedWorkspace: WorkspaceRecord | undefined;
  readonly isRunning: boolean;
  readonly api: PiDesktopApi | undefined;
  readonly setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>;
  readonly focusComposer: () => void;
  readonly openSettings: (workspaceId?: string, section?: SettingsSection) => void;
  readonly updateSnapshot: (
    setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>,
    action: () => Promise<DesktopAppState>,
  ) => Promise<DesktopAppState>;
  readonly allowTreeCommand?: boolean;
  readonly immediateCommandMode?: "submit" | "prefill";
  readonly onRunTreeCommand?: () => void;
  readonly onOpenReview?: () => void;
  readonly onSelectModelOption?: (provider: string, modelId: string) => void;
  readonly onSelectThinkingOption?: (level: string) => void;
  readonly onSelectLoginProvider?: (providerId: string) => void;
  readonly onSelectLogoutProvider?: (providerId: string) => void;
}

export interface SlashMenuState {
  readonly slashSections: readonly ComposerSlashCommandSection[];
  readonly slashSuggestions: readonly ComposerSlashCommand[];
  readonly showSlashMenu: boolean;
  readonly showSlashOptionMenu: boolean;
  readonly selectedSlashCommand: ComposerSlashCommand | undefined;
  readonly selectedSlashOption: ComposerSlashOption | undefined;
  readonly slashOptions: readonly ComposerSlashOption[];
  readonly slashOptionEmptyState: ComposerSlashOptionEmptyState | undefined;
  readonly activeSlashFlow: ActiveSlashFlow | undefined;
  readonly activeSlashOptionCommand: ComposerSlashCommand | undefined;
  /** The runtime command already applied in the composer draft, shown as a pill. */
  readonly appliedSlashCommand: ComposerSlashCommand | undefined;
  readonly resetSlashUi: () => void;
  readonly applySlashCommandSelection: (
    command: ComposerSlashCommand,
    mode: "click" | "tab" | "enter",
  ) => void;
  readonly applySlashOptionSelection: (option: ComposerSlashOption) => void;
  readonly handleSlashKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  readonly fillComposerFromSlash: (draft: string, options?: { suppressMenu?: boolean }) => void;
}

export function useSlashMenu(params: UseSlashMenuParams): SlashMenuState {
  const {
    composerDraft,
    setComposerDraft,
    selectedRuntime,
    selectedModelRuntime,
    sessionCommands,
    commandCompatibility,
    selectedSessionKey,
    selectedSession,
    selectedWorkspace,
    isRunning,
    api,
    setSnapshot,
    focusComposer,
    openSettings,
    updateSnapshot,
    allowTreeCommand = true,
    immediateCommandMode = "submit",
    onRunTreeCommand,
    onOpenReview,
    onSelectModelOption,
    onSelectThinkingOption,
    onSelectLoginProvider,
    onSelectLogoutProvider,
  } = params;

  const [slashIndex, setSlashIndex] = useState(0);
  const [slashOptionIndex, setSlashOptionIndex] = useState(0);
  const [activeSlashFlow, setActiveSlashFlow] = useState<ActiveSlashFlow | undefined>();
  const [slashMenuSuppressedDraft, setSlashMenuSuppressedDraft] = useState("");

  const activeSlashQuery = extractActiveSlashQuery(composerDraft);
  const slashQuery = activeSlashQuery?.query ?? "";
  const slashSections = activeSlashQuery
    ? buildSlashCommandSections(
        slashQuery,
        selectedRuntime,
        sessionCommands,
        commandCompatibility,
        {
          allowTreeCommand,
        },
      )
    : [];
  const slashSuggestions = flattenSlashSections(slashSections);
  const exactSlashCommand = slashSuggestions.find((cmd) => isExactSlashCommand(slashQuery, cmd));
  const activeSlashOptionCommand =
    activeSlashFlow?.command ??
    (exactSlashCommand?.submitMode === "pick-option" ? exactSlashCommand : undefined);
  const showSlashMenu =
    !isRunning &&
    Boolean(activeSlashQuery) &&
    !activeSlashOptionCommand &&
    composerDraft !== slashMenuSuppressedDraft &&
    slashSuggestions.length > 0;
  const selectedSlashCommand = showSlashMenu
    ? slashSuggestions[slashIndex % slashSuggestions.length]
    : undefined;
  const slashOptions =
    activeSlashOptionCommand?.kind === "model"
      ? buildModelOptions(selectedModelRuntime)
      : slashOptionsForCommand(activeSlashOptionCommand, selectedRuntime);
  const activeSlashOptionEmptyState = slashOptionEmptyState(
    activeSlashOptionCommand,
    activeSlashOptionCommand?.kind === "model" ? undefined : selectedRuntime,
  );
  const modelSlashEmptyState =
    activeSlashOptionCommand?.kind === "model" && slashOptions.length === 0
      ? (() => {
          const state = deriveModelOnboardingState(selectedModelRuntime, {
            provider: undefined,
            modelId: undefined,
          });
          return {
            title: state.emptyModelTitle,
            description: state.emptyModelDescription,
          };
        })()
      : undefined;
  const showSlashOptionMenu =
    !isRunning &&
    Boolean(activeSlashOptionCommand) &&
    (slashOptions.length > 0 || Boolean(modelSlashEmptyState ?? activeSlashOptionEmptyState));
  const appliedSlashMatch = /^\s*(\/[^\s]+)(?:\s|$)/.exec(composerDraft);
  const appliedSlashCommand = appliedSlashMatch?.[1]
    ? flattenSlashSections(
        buildSlashCommandSections(
          appliedSlashMatch[1],
          selectedRuntime,
          sessionCommands,
          commandCompatibility,
          { allowTreeCommand },
        ),
      ).find(
        (command) =>
          command.section === "runtime" && isExactSlashCommand(appliedSlashMatch[1]!, command),
      )
    : undefined;
  const selectedSlashOption = showSlashOptionMenu
    ? slashOptions[slashOptionIndex % slashOptions.length]
    : undefined;

  useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery]);

  useEffect(() => {
    if (slashMenuSuppressedDraft && composerDraft !== slashMenuSuppressedDraft) {
      setSlashMenuSuppressedDraft("");
    }
  }, [composerDraft, slashMenuSuppressedDraft]);

  useEffect(() => {
    if (!activeSlashQuery) {
      if (!composerDraft.trim() && activeSlashFlow) {
        return;
      }
      setActiveSlashFlow(undefined);
      setSlashOptionIndex(0);
      return;
    }

    if (
      activeSlashFlow?.command &&
      slashQuery.trim().length > activeSlashFlow.command.command.length
    ) {
      setActiveSlashFlow(undefined);
      setSlashOptionIndex(0);
    }
  }, [activeSlashFlow, activeSlashQuery, slashQuery]);

  useEffect(() => {
    setActiveSlashFlow(undefined);
    setSlashOptionIndex(0);
    setSlashMenuSuppressedDraft("");
  }, [selectedSessionKey]);

  const closeSlashOptionMenu = () => {
    setActiveSlashFlow(undefined);
    setSlashOptionIndex(0);
  };

  const resetSlashUi = () => {
    closeSlashOptionMenu();
    setSlashMenuSuppressedDraft("");
  };

  const submitSlashCommand = (commandText: string) => {
    if (!api) return;
    resetSlashUi();
    setComposerDraft(commandText);
    void updateSnapshot(setSnapshot, () => api.submitComposer(commandText))
      .then((state) => {
        setComposerDraft(state.composerDraft);
      })
      .catch((error: unknown) => {
        console.error("[renderer] submitComposer failed", error);
      });
  };

  const fillComposerFromSlash = (draft: string, options?: { suppressMenu?: boolean }) => {
    const nextDraft = activeSlashQuery
      ? `${composerDraft.slice(0, activeSlashQuery.start)}${draft}${composerDraft.slice(activeSlashQuery.end)}`
      : draft;
    setComposerDraft(nextDraft);
    setSlashMenuSuppressedDraft(options?.suppressMenu ? nextDraft : "");
    focusComposer();
  };

  const openSlashOptionMenu = (command: ComposerSlashCommand) => {
    if (!activeSlashQuery?.isPrimary) {
      closeSlashOptionMenu();
      fillComposerFromSlash(command.command);
      return;
    }
    setSlashMenuSuppressedDraft("");
    setActiveSlashFlow({ command });
    setSlashOptionIndex(0);
    setComposerDraft("");
    focusComposer();
  };

  const applySlashCommandSelection = (
    command: ComposerSlashCommand,
    mode: "click" | "tab" | "enter",
  ) => {
    const submitMode = command.submitMode ?? "prefill";
    if (submitMode === "pick-option") {
      openSlashOptionMenu(command);
      return;
    }

    if (!activeSlashQuery?.isPrimary) {
      closeSlashOptionMenu();
      fillComposerFromSlash(submitMode === "prefill" ? command.template : command.command, {
        suppressMenu: true,
      });
      return;
    }

    if (command.kind === "settings" || command.kind === "scoped-models") {
      resetSlashUi();
      setComposerDraft("");
      openSettings(
        selectedWorkspace?.rootWorkspaceId ?? selectedWorkspace?.id,
        command.kind === "scoped-models" ? "models" : undefined,
      );
      return;
    }

    if (command.kind === "tree") {
      resetSlashUi();
      setComposerDraft("");
      onRunTreeCommand?.();
      return;
    }

    if (command.kind === "review") {
      resetSlashUi();
      setComposerDraft("");
      onOpenReview?.();
      return;
    }

    if (submitMode === "immediate") {
      if (mode === "enter" && immediateCommandMode === "submit") {
        submitSlashCommand(command.command);
        return;
      }

      closeSlashOptionMenu();
      fillComposerFromSlash(command.command, { suppressMenu: true });
      return;
    }

    closeSlashOptionMenu();
    fillComposerFromSlash(command.template, { suppressMenu: true });
  };

  const applySlashOptionSelection = (option: ComposerSlashOption) => {
    if (!activeSlashOptionCommand) {
      return;
    }

    if (!activeSlashQuery?.isPrimary) {
      closeSlashOptionMenu();
      fillComposerFromSlash(`${activeSlashOptionCommand.command} ${option.value}`, {
        suppressMenu: true,
      });
      return;
    }

    if (activeSlashOptionCommand.kind === "model") {
      const modelOption = option as Extract<ComposerSlashOption, { value: string }> & {
        providerId?: string;
      };
      const providerId = modelOption.providerId;
      if (!providerId) {
        return;
      }
      resetSlashUi();
      setComposerDraft("");
      if (onSelectModelOption) {
        onSelectModelOption(providerId, option.value);
        return;
      }
      if (!selectedWorkspace || !selectedSession || !api) {
        return;
      }
      const target = { workspaceId: selectedWorkspace.id, sessionId: selectedSession.id };
      // The pick consumed the command text: save the cleared draft now rather than after the
      // debounce, so quitting right away cannot bring "/model" back.
      void updateSnapshot(setSnapshot, async () => {
        await api.updateComposerDraft("", target);
        return api.setSessionModel(target.workspaceId, target.sessionId, providerId, option.value);
      }).catch((error: unknown) => {
        console.error("[renderer] updateSnapshot failed", error);
      });
      return;
    }

    if (activeSlashOptionCommand.kind === "thinking") {
      resetSlashUi();
      setComposerDraft("");
      if (onSelectThinkingOption) {
        onSelectThinkingOption(option.value);
        return;
      }
      if (!selectedWorkspace || !selectedSession || !api) {
        return;
      }
      const target = { workspaceId: selectedWorkspace.id, sessionId: selectedSession.id };
      void updateSnapshot(setSnapshot, async () => {
        await api.updateComposerDraft("", target);
        return api.setSessionThinkingLevel(
          target.workspaceId,
          target.sessionId,
          option.value as NonNullable<RuntimeSnapshot["settings"]["defaultThinkingLevel"]>,
        );
      }).catch((error: unknown) => {
        console.error("[renderer] updateSnapshot failed", error);
      });
      return;
    }

    if (activeSlashOptionCommand.kind === "login") {
      resetSlashUi();
      setComposerDraft("");
      if (onSelectLoginProvider) {
        onSelectLoginProvider(option.value);
        return;
      }
      if (!selectedWorkspace || !api) {
        return;
      }
      void updateSnapshot(setSnapshot, () => api.loginProvider(selectedWorkspace.id, option.value))
        .then((state) => {
          setComposerDraft(state.composerDraft);
        })
        .catch((error: unknown) => {
          console.error("[renderer] loginProvider failed", error);
        });
      return;
    }

    if (activeSlashOptionCommand.kind === "logout") {
      resetSlashUi();
      setComposerDraft("");
      if (onSelectLogoutProvider) {
        onSelectLogoutProvider(option.value);
        return;
      }
      if (!selectedWorkspace || !api) {
        return;
      }
      void updateSnapshot(setSnapshot, () => api.logoutProvider(selectedWorkspace.id, option.value))
        .then((state) => {
          setComposerDraft(state.composerDraft);
        })
        .catch((error: unknown) => {
          console.error("[renderer] logoutProvider failed", error);
        });
      return;
    }

    closeSlashOptionMenu();
    fillComposerFromSlash(`${activeSlashOptionCommand.command} ${option.value}`);
  };

  const handleSlashKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if ((showSlashMenu || showSlashOptionMenu) && event.key === "Escape") {
      event.preventDefault();
      resetSlashUi();
      return true;
    }

    if (showSlashOptionMenu && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setSlashOptionIndex((current) =>
        nextMenuIndex(current, event.key === "ArrowDown" ? 1 : -1, slashOptions.length),
      );
      return true;
    }

    if (
      showSlashOptionMenu &&
      (event.key === "Tab" || event.key === "Enter") &&
      selectedSlashOption
    ) {
      event.preventDefault();
      applySlashOptionSelection(selectedSlashOption);
      return true;
    }

    if (showSlashMenu && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setSlashIndex((current) =>
        nextMenuIndex(current, event.key === "ArrowDown" ? 1 : -1, slashSuggestions.length),
      );
      return true;
    }

    if (showSlashMenu && event.key === "Tab" && selectedSlashCommand) {
      event.preventDefault();
      applySlashCommandSelection(selectedSlashCommand, "tab");
      return true;
    }

    if (
      showSlashMenu &&
      event.key === "Enter" &&
      selectedSlashCommand &&
      activeSlashQuery?.isPrimary &&
      !slashQuery.includes(" ")
    ) {
      event.preventDefault();
      if (
        selectedSlashCommand.kind === "runtime" &&
        selectedSlashCommand.runtimeCommand?.source === "extension"
      ) {
        submitSlashCommand(selectedSlashCommand.command);
        return true;
      }
      applySlashCommandSelection(selectedSlashCommand, "enter");
      return true;
    }

    return false;
  };

  return {
    slashSections,
    slashSuggestions,
    showSlashMenu,
    showSlashOptionMenu,
    selectedSlashCommand,
    selectedSlashOption,
    slashOptions,
    slashOptionEmptyState: modelSlashEmptyState ?? activeSlashOptionEmptyState,
    activeSlashFlow,
    activeSlashOptionCommand,
    appliedSlashCommand,
    resetSlashUi,
    applySlashCommandSelection,
    applySlashOptionSelection,
    handleSlashKeyDown,
    fillComposerFromSlash,
  };
}
