import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FileIcon,
  FolderIcon,
  RefreshIcon,
} from "../../ui/icons";
import { ancestorDirectoryPaths } from "./file-workbench-state";
import { buildFileTree, filterWorkspaceFiles, type FileTreeNode } from "./file-tree";
import { WorkspaceFileIcon } from "./workspace-file-icon";
import { AnimatedDisclosure } from "../../ui/animated-disclosure";

interface FileExplorerProps {
  readonly directoryPath?: string;
  readonly navigationNonce?: number;
  readonly files: readonly string[] | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly selectedPath: string | null;
  readonly onSelect: (path: string) => void;
  readonly onRefresh: () => void;
}

export function FileExplorer({
  directoryPath,
  navigationNonce,
  files,
  loading,
  error,
  selectedPath,
  onSelect,
  onRefresh,
}: FileExplorerProps) {
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedDirectory, setSelectedDirectory] = useState<string | null>(null);
  const filterActive = filter.trim().length > 0;
  const visibleFiles = useMemo(
    () => (files ? filterWorkspaceFiles(files, filter) : []),
    [files, filter],
  );
  const tree = useMemo(
    () => buildFileTree(visibleFiles, directoryPath ? [directoryPath] : []),
    [visibleFiles, directoryPath],
  );

  useEffect(() => {
    setSelectedDirectory(directoryPath ?? null);
    if (!directoryPath) return;
    setFilter("");
    setExpanded(
      (current) => new Set([...current, ...ancestorDirectoryPaths(directoryPath), directoryPath]),
    );
  }, [directoryPath, navigationNonce]);

  useEffect(() => {
    if (!selectedPath) {
      return;
    }
    setExpanded((current) => {
      const next = new Set(current);
      let changed = false;
      for (const directory of ancestorDirectoryPaths(selectedPath)) {
        if (!next.has(directory)) {
          next.add(directory);
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [selectedPath]);

  const emptyCopy = error
    ? error
    : files === null
      ? "Loading files..."
      : files.length === 0 && !directoryPath
        ? "No indexed files"
        : visibleFiles.length === 0 && !directoryPath
          ? "No matching files"
          : null;

  return (
    <section
      className="file-explorer"
      data-testid="file-explorer"
      aria-label="File explorer"
      aria-busy={loading}
    >
      <div className="file-explorer__toolbar">
        <input
          aria-label="Filter files"
          className="file-explorer__filter"
          data-testid="file-workbench-filter"
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Filter files…"
          type="search"
          value={filter}
        />
        <button
          aria-label="Refresh"
          className="icon-button"
          disabled={loading}
          onClick={onRefresh}
          type="button"
        >
          <RefreshIcon />
        </button>
      </div>
      {emptyCopy ? (
        <div className="diff-panel__empty" role={error ? "alert" : "status"}>
          {error ? (
            <FileIcon />
          ) : loading || files === null ? (
            <RefreshIcon />
          ) : filterActive ? (
            <FileIcon />
          ) : (
            <FolderIcon />
          )}
          <span>{emptyCopy}</span>
          {!loading && !error && filterActive && (
            <button type="button" className="button" onClick={() => setFilter("")}>
              Clear filter
            </button>
          )}
        </div>
      ) : (
        <div className="file-workbench__tree" data-testid="file-workbench-tree">
          {tree.map((node) => (
            <FileTreeRow
              key={node.path || node.name}
              expandAll={filterActive}
              expanded={expanded}
              node={node}
              selectedPath={selectedDirectory ? null : selectedPath}
              selectedDirectory={selectedDirectory}
              navigationNonce={navigationNonce}
              onSelect={(path) => {
                setSelectedDirectory(null);
                onSelect(path);
              }}
              onToggleDirectory={(path) => {
                setExpanded((current) => {
                  const next = new Set(current);
                  if (next.has(path)) {
                    next.delete(path);
                  } else {
                    next.add(path);
                  }
                  return next;
                });
              }}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function FileTreeRow({
  node,
  expandAll,
  expanded,
  selectedPath,
  selectedDirectory,
  navigationNonce,
  onSelect,
  onToggleDirectory,
}: {
  readonly node: FileTreeNode;
  readonly expandAll: boolean;
  readonly expanded: ReadonlySet<string>;
  readonly selectedPath: string | null;
  readonly selectedDirectory: string | null;
  readonly navigationNonce?: number;
  readonly onSelect: (path: string) => void;
  readonly onToggleDirectory: (path: string) => void;
}) {
  const selected = node.kind === "directory" && selectedDirectory === node.path;
  const directoryRef = useSelectedTreeRow(selected, navigationNonce);
  if (node.kind === "directory") {
    const isExpanded = expandAll || expanded.has(node.path);
    return (
      <div>
        <button
          aria-expanded={isExpanded}
          ref={directoryRef}
          data-directory-path={node.path}
          className={`file-workbench__tree-row file-workbench__tree-row--dir${selected ? " file-workbench__tree-row--selected" : ""}`}
          style={{ "--depth": depthFromPath(node.path) } as CSSProperties}
          type="button"
          onClick={() => onToggleDirectory(node.path)}
        >
          <span className="file-workbench__tree-icon">
            {isExpanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
          </span>
          <span className="file-workbench__tree-icon">
            <FolderIcon />
          </span>
          <span>{node.name}</span>
        </button>
        <AnimatedDisclosure open={isExpanded}>
          {() =>
            node.children.map((child) => (
              <FileTreeRow
                key={child.path || child.name}
                expandAll={expandAll}
                expanded={expanded}
                node={child}
                selectedPath={selectedPath}
                selectedDirectory={selectedDirectory}
                navigationNonce={navigationNonce}
                onSelect={onSelect}
                onToggleDirectory={onToggleDirectory}
              />
            ))
          }
        </AnimatedDisclosure>
      </div>
    );
  }

  return (
    <FileTreeFileRow
      name={node.name}
      path={node.path}
      selected={selectedPath === node.path}
      onSelect={onSelect}
    />
  );
}

function FileTreeFileRow({
  name,
  path,
  selected,
  onSelect,
}: {
  readonly name: string;
  readonly path: string;
  readonly selected: boolean;
  readonly onSelect: (path: string) => void;
}) {
  const rowRef = useSelectedTreeRow(selected);
  return (
    <button
      className={`file-workbench__tree-row file-workbench__tree-row--file ${selected ? "file-workbench__tree-row--selected" : ""}`}
      data-file-path={path}
      ref={rowRef}
      style={{ "--depth": depthFromPath(path) } as CSSProperties}
      type="button"
      onClick={() => onSelect(path)}
    >
      <span className="file-workbench__tree-icon">
        <WorkspaceFileIcon path={path} />
      </span>
      <span>{name}</span>
    </button>
  );
}

function useSelectedTreeRow(selected: boolean, nonce?: number) {
  const rowRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const row = rowRef.current;
    if (!selected || !row) return;
    const reveal = () => scrollIntoContainer(row, ".file-workbench__tree");
    reveal();
    // Expanded folders grow after the row mounts. Keep the selection in view
    // as their height settles, and when its pane is restored or resized.
    const observer = new ResizeObserver(reveal);
    let parent = row.parentElement;
    while (parent) {
      if (parent.matches(".motion-disclosure, .file-workbench__tree")) observer.observe(parent);
      if (parent.matches(".file-workbench__tree")) break;
      parent = parent.parentElement;
    }
    return () => observer.disconnect();
  }, [selected, nonce]);
  return rowRef;
}

function depthFromPath(path: string): number {
  return path.split("/").filter(Boolean).length - 1;
}

function scrollIntoContainer(element: HTMLElement, containerSelector: string): void {
  const container = element.closest(containerSelector);
  if (!(container instanceof HTMLElement)) {
    return;
  }
  const elementRect = element.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  if (elementRect.top >= containerRect.top && elementRect.bottom <= containerRect.bottom) {
    return;
  }
  const top =
    container.scrollTop +
    (elementRect.top - containerRect.top) -
    container.clientHeight / 2 +
    elementRect.height / 2;
  container.scrollTop = Math.max(0, top);
}
