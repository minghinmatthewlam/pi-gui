import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { FileIcon } from "../../ui/icons";
import type { MessageReference } from "./markdown-references";
import type { WorkspaceFileLine } from "./workspace-file-line";
import {
  filterAndSortTable,
  isTabularJson,
  parseWorkspaceTable,
  type TableSort,
  type WorkspaceTable,
} from "./workspace-table";

const MAX_VISIBLE_ROWS = 200;
const MAX_TABLE_CARDS = 4;
const TABLE_FILE_EXTENSION = /\.(?:csv|tsv|json)$/i;

type TableState =
  | { readonly status: "loading" }
  | {
      readonly status: "ready";
      readonly table: WorkspaceTable;
      readonly sourceTruncated: boolean;
    }
  | { readonly status: "unavailable" };

function TableCard({
  path,
  workspaceId,
  onOpenWorkspaceFileLine,
}: {
  readonly path: string;
  readonly workspaceId: string;
  readonly onOpenWorkspaceFileLine?: (target: WorkspaceFileLine) => void;
}) {
  const [state, setState] = useState<TableState>({ status: "loading" });
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [sort, setSort] = useState<TableSort | null>(null);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    const api = window.piApp;
    if (!api?.readWorkspaceFile) {
      setState({ status: "unavailable" });
      return undefined;
    }
    void api.readWorkspaceFile(workspaceId, path).then(
      (preview) => {
        if (cancelled) return;
        if (preview.directory || preview.binary) {
          setState({ status: "unavailable" });
          return;
        }
        try {
          if (/\.json$/i.test(path) && !isTabularJson(preview.content)) {
            setState({ status: "unavailable" });
            return;
          }
          setState({
            status: "ready",
            table: parseWorkspaceTable(preview.content, path),
            sourceTruncated: preview.truncated,
          });
        } catch {
          setState({ status: "unavailable" });
        }
      },
      () => {
        // Missing, escaped or unreadable files are ordinary prose mentions, not errors.
        if (!cancelled) setState({ status: "unavailable" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [path, workspaceId]);

  const visible = useMemo(() => {
    if (state.status !== "ready") return { rows: [], total: 0 };
    const matched = filterAndSortTable(state.table, deferredQuery, sort);
    return { rows: matched.slice(0, MAX_VISIBLE_ROWS), total: matched.length };
  }, [deferredQuery, sort, state]);
  const visibleRows = visible.rows;
  const filteredCount = visible.total;

  const toggleSort = (column: string) => {
    setSort((current) => {
      if (current?.column !== column) return { column, direction: "asc" };
      return {
        column,
        direction: current.direction === "asc" ? "desc" : "asc",
      };
    });
  };

  if (state.status !== "ready") return null;

  return (
    <section
      className="workspace-table-card"
      data-testid="workspace-data-table"
      data-table-path={path}
    >
      <div className="workspace-table-card__toolbar">
        <span className="workspace-table-card__title" title={path}>
          <FileIcon />
          <span>{path}</span>
        </span>
        {onOpenWorkspaceFileLine ? (
          <button
            className="message-preview__toggle"
            data-testid="workspace-table-open-file"
            type="button"
            onClick={() => onOpenWorkspaceFileLine({ path })}
          >
            Open file
          </button>
        ) : null}
      </div>
      {state.table.columns.length === 0 ? (
        <div className="workspace-table-card__status" role="status">
          Table is empty.
        </div>
      ) : (
        <>
          <div className="workspace-table-card__controls">
            <input
              aria-label={`Search rows in ${path}`}
              className="workspace-table-card__search"
              data-testid="workspace-table-search"
              placeholder="Search rows…"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            <span className="workspace-table-card__count" data-testid="workspace-table-status">
              {filteredCount === state.table.totalRows
                ? `${state.table.totalRows} rows`
                : `${filteredCount} of ${state.table.totalRows} rows`}
              {state.table.truncated || state.sourceTruncated ? " (preview truncated)" : ""}
            </span>
          </div>
          <div className="workspace-table-card__scroll">
            <table>
              <thead>
                <tr>
                  {state.table.columns.map((column) => {
                    const active = sort?.column === column;
                    return (
                      <th
                        aria-sort={
                          active ? (sort.direction === "asc" ? "ascending" : "descending") : "none"
                        }
                        key={column}
                      >
                        <button
                          data-column={column}
                          data-testid="workspace-table-header"
                          type="button"
                          onClick={() => toggleSort(column)}
                        >
                          <span>{column}</span>
                          <span aria-hidden="true" className="workspace-table-card__sort">
                            {active ? (sort.direction === "asc" ? "▲" : "▼") : "↕"}
                          </span>
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {visibleRows.length === 0 ? (
                  <tr>
                    <td
                      className="workspace-table-card__empty"
                      colSpan={state.table.columns.length}
                    >
                      No matching rows
                    </td>
                  </tr>
                ) : (
                  visibleRows.map((row, index) => (
                    <tr data-testid="workspace-table-row" key={index}>
                      {state.table.columns.map((column) => (
                        <td key={column}>{row[column]}</td>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {filteredCount > MAX_VISIBLE_ROWS ? (
            <div className="workspace-table-card__note" role="status">
              Showing the first {MAX_VISIBLE_ROWS} of {filteredCount} matching rows.
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

/** Interactive CSV/TSV/JSON table previews for data files referenced by an assistant reply. */
export function MessageDataTables({
  references,
  workspaceId,
  onOpenWorkspaceFileLine,
}: {
  readonly references: readonly MessageReference[];
  readonly workspaceId?: string;
  readonly onOpenWorkspaceFileLine?: (target: WorkspaceFileLine) => void;
}) {
  const paths = useMemo(() => {
    const result: string[] = [];
    const seen = new Set<string>();
    for (const reference of references) {
      if (reference.kind !== "file" || !TABLE_FILE_EXTENSION.test(reference.path)) continue;
      if (seen.has(reference.path)) continue;
      seen.add(reference.path);
      result.push(reference.path);
      if (result.length >= MAX_TABLE_CARDS) break;
    }
    return result;
  }, [references]);
  if (!workspaceId || paths.length === 0) return null;
  return (
    <div className="message-data-tables" data-testid="message-data-tables">
      {paths.map((path) => (
        <TableCard
          key={path}
          onOpenWorkspaceFileLine={onOpenWorkspaceFileLine}
          path={path}
          workspaceId={workspaceId}
        />
      ))}
    </div>
  );
}
