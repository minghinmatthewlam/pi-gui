import { useRef, useState } from "react";
import type { TurnChangeSummary, TurnChangedFile } from "../../../contracts/review";
import { extensionToLanguage } from "../../ui/syntax-highlight";
import { InlineDiff } from "../../ui/diff-inline";
import { ChevronDownIcon, ChevronRightIcon, FileDiffIcon } from "../../ui/icons";

const COLLAPSED_FILE_COUNT = 5;

export type OpenTurnChange = (turn: TurnChangeSummary, path: string) => void;

/** Lazily loads one file's unified diff for the inline card expansion. */
export type LoadTurnFileDiff = (turn: TurnChangeSummary, path: string) => Promise<string | null>;

type InlineDiffState =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly patch: string }
  | { readonly state: "unavailable" };

/** The files one agent turn changed; each row opens that file's diff in the Changes panel. */
export function TurnChangesCard({
  turn,
  onOpen,
  loadFileDiff,
}: {
  readonly turn: TurnChangeSummary;
  readonly onOpen?: OpenTurnChange;
  readonly loadFileDiff?: LoadTurnFileDiff;
}) {
  const [expanded, setExpanded] = useState(false);
  const listRef = useRef<HTMLUListElement | null>(null);
  const { files } = turn;
  const hidden = expanded ? 0 : Math.max(0, files.length - COLLAPSED_FILE_COUNT);
  const shown = hidden ? files.slice(0, COLLAPSED_FILE_COUNT) : files;
  const totals = files.reduce(
    (sum, file) => ({
      added: sum.added + (file.lines?.added ?? 0),
      removed: sum.removed + (file.lines?.removed ?? 0),
    }),
    { added: 0, removed: 0 },
  );
  const firstFile = files[0];

  return (
    <section
      className="turn-changes"
      aria-label="Files changed in this turn"
      data-testid="turn-changes"
    >
      <header className="turn-changes__header">
        <span className="turn-changes__glyph" aria-hidden="true">
          <FileDiffIcon />
        </span>
        <div className="turn-changes__summary">
          <span className="turn-changes__title">
            {`Edited ${files.length} ${files.length === 1 ? "file" : "files"}`}
          </span>
          <LineStats lines={totals} />
        </div>
        {firstFile && onOpen ? (
          <button
            type="button"
            className="turn-changes__review"
            onClick={() => onOpen(turn, firstFile.path)}
          >
            Review
          </button>
        ) : null}
      </header>
      <ul className="turn-changes__files" ref={listRef}>
        {shown.map((file) => (
          <TurnFileRow
            key={file.path}
            turn={turn}
            file={file}
            onOpen={onOpen}
            loadFileDiff={loadFileDiff}
          />
        ))}
        {hidden ? (
          <li>
            <button
              type="button"
              className="turn-changes__file turn-changes__more"
              onClick={() => {
                setExpanded(true);
                // The button unmounts; keep keyboard focus on the first newly shown file.
                requestAnimationFrame(() =>
                  listRef.current
                    ?.querySelectorAll<HTMLButtonElement>(".turn-changes__file")
                    [COLLAPSED_FILE_COUNT]?.focus(),
                );
              }}
            >
              {`Show ${hidden} more`}
            </button>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

function TurnFileRow({
  turn,
  file,
  onOpen,
  loadFileDiff,
}: {
  readonly turn: TurnChangeSummary;
  readonly file: TurnChangedFile;
  readonly onOpen?: OpenTurnChange;
  readonly loadFileDiff?: LoadTurnFileDiff;
}) {
  const [diff, setDiff] = useState<InlineDiffState | null>(null);
  const open = diff !== null;
  const toggle = () => {
    if (open || !loadFileDiff) {
      setDiff(null);
      return;
    }
    setDiff({ state: "loading" });
    loadFileDiff(turn, file.path)
      .then((patch) => setDiff(patch ? { state: "ready", patch } : { state: "unavailable" }))
      .catch(() => setDiff({ state: "unavailable" }));
  };
  return (
    <li className={open ? "turn-changes__item turn-changes__item--open" : "turn-changes__item"}>
      <div className="turn-changes__row">
        {loadFileDiff && file.lines ? (
          <button
            type="button"
            className="turn-changes__toggle"
            aria-expanded={open}
            aria-label={open ? "Hide diff" : "Show diff"}
            onClick={toggle}
          >
            {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
          </button>
        ) : (
          <span className="turn-changes__toggle-space" aria-hidden="true" />
        )}
        <button
          type="button"
          className="turn-changes__file"
          data-file-path={file.path}
          disabled={!onOpen}
          title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
          onClick={() => onOpen?.(turn, file.path)}
        >
          <FilePath path={file.path} />
          <FileStats file={file} />
        </button>
      </div>
      {diff?.state === "loading" ? (
        <div className="turn-changes__diff" role="status">
          Loading diff…
        </div>
      ) : null}
      {diff?.state === "ready" ? (
        <div className="turn-changes__diff">
          <InlineDiff diff={diff.patch} language={extensionToLanguage(file.path)} unmodifiedGaps />
        </div>
      ) : null}
      {diff?.state === "unavailable" ? (
        <div className="turn-changes__diff turn-changes__diff--empty">
          No text diff is available for this file.
        </div>
      ) : null}
    </li>
  );
}

function FilePath({ path }: { readonly path: string }) {
  const slash = path.lastIndexOf("/");
  return (
    <span className="turn-changes__path">
      {slash >= 0 ? <span className="turn-changes__dir">{path.slice(0, slash + 1)}</span> : null}
      <span className="turn-changes__name">{path.slice(slash + 1)}</span>
    </span>
  );
}

function FileStats({ file }: { readonly file: TurnChangedFile }) {
  return file.lines ? (
    <LineStats lines={file.lines} />
  ) : (
    <span className="turn-changes__stats turn-changes__binary">Binary</span>
  );
}

function LineStats({
  lines,
}: {
  readonly lines: { readonly added: number; readonly removed: number };
}) {
  return (
    <span className="turn-changes__stats">
      <span className="turn-changes__added">+{lines.added}</span>
      <span className="turn-changes__removed">-{lines.removed}</span>
    </span>
  );
}
