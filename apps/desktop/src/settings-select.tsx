import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDownIcon } from "./icons";

export interface SettingsSelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
  /** Native `title` for the row, used for the longer explanation of a choice. */
  readonly description?: string;
}

interface SettingsSelectProps<T extends string> {
  readonly value: T;
  readonly options: readonly SettingsSelectOption<T>[];
  readonly ariaLabel: string;
  readonly testId: string;
  readonly onChange: (value: T) => void;
}

/**
 * Single-select dropdown in the app's own visual language.
 *
 * A native `<select>` cannot be themed: Electron renders its popup with the OS
 * widget, so in dark mode it still opens a light system menu. This reuses the
 * shell's dropdown surface (`.settings-select` trigger + `.workspace-menu`
 * panel), matching the sidebar and model-picker menus.
 *
 * Keyboard model: the trigger opens with Enter/Space/ArrowDown, ArrowUp/Down
 * move the highlight, Enter/Space commit, Escape/Focus-out close — the same
 * contract the other menus in the shell implement.
 */
export function SettingsSelect<T extends string>({
  value,
  options,
  ariaLabel,
  testId,
  onChange,
}: SettingsSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(() =>
    Math.max(
      0,
      options.findIndex((option) => option.value === value),
    ),
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());

  const selected = options.find((option) => option.value === value);

  const close = useCallback((restoreHighlight = true) => {
    setOpen(false);
    if (restoreHighlight) {
      setHighlightedIndex(0);
    }
  }, []);

  const openMenu = useCallback(
    (index?: number) => {
      const nextIndex = index ?? Math.max(0, options.findIndex((o) => o.value === value));
      setHighlightedIndex(nextIndex);
      setOpen(true);
    },
    [options, value],
  );

  const commit = useCallback(
    (option: SettingsSelectOption<T>) => {
      close();
      onChange(option.value);
    },
    [close, onChange],
  );

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        close();
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [open, close]);

  // Keep the roving highlight visible while arrowing through a long list.
  useEffect(() => {
    if (!open) {
      return;
    }
    const option = options[highlightedIndex];
    if (option) {
      itemRefs.current.get(option.value)?.focus();
    }
  }, [open, highlightedIndex, options]);

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openMenu();
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      openMenu(options.length - 1);
    }
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      containerRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setHighlightedIndex((current) => (current + delta + options.length) % options.length);
      return;
    }
    if (event.key === "Tab") {
      close();
    }
  };

  return (
    <div className="settings-select-field" ref={containerRef}>
      <button
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={ariaLabel}
        className="settings-select settings-select--trigger"
        data-testid={testId}
        type="button"
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="settings-select__value">{selected?.label ?? ""}</span>
        <span className="settings-select__chevron" aria-hidden="true">
          <ChevronDownIcon />
        </span>
      </button>
      {open ? (
        <div
          className="workspace-menu settings-select__menu"
          role="menu"
          onKeyDown={handleMenuKeyDown}
        >
          {options.map((option, index) => (
            <button
              aria-checked={option.value === value}
              className="workspace-menu__item settings-select__option"
              data-value={option.value}
              key={option.value}
              ref={(node) => {
                if (node) {
                  itemRefs.current.set(option.value, node);
                } else {
                  itemRefs.current.delete(option.value);
                }
              }}
              role="menuitemradio"
              title={option.description}
              type="button"
              onClick={() => commit(option)}
              onMouseEnter={() => setHighlightedIndex(index)}
            >
              <span>{option.label}</span>
              {option.value === value ? (
                <span className="workspace-menu__shortcut" aria-hidden="true">
                  ✓
                </span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
