import {
  Children,
  isValidElement,
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { CodeBlock } from "../../ui/code-block";
import { MarkdownChart } from "./markdown-chart";
import { MarkdownCompare } from "./markdown-compare";
import { MarkdownDiff } from "./markdown-diff";
import { MarkdownImage, MarkdownMediaPlayer } from "./markdown-image";
import { MarkdownMermaid } from "./markdown-mermaid";
import { parseWorkspaceMediaPath, type PreviewKind } from "./markdown-media";
import { MarkdownPreview } from "./markdown-preview";
import { MessageLinkMenu, type MessageLinkMenuTarget } from "./message-link-menu";
import { rehypeStreamingWords } from "./streaming-words";
import {
  remarkWorkspaceFileLines,
  workspaceFileLineFromAnchorProps,
  type WorkspaceFileLine,
} from "./workspace-file-line";

const REMARK_PLUGINS = [remarkGfm, remarkMath];
const MATH_PLUGINS: Parameters<typeof ReactMarkdown>[0]["rehypePlugins"] = [
  [rehypeKatex, { trust: false, throwOnError: false, maxExpand: 1000, maxSize: 20 }],
];

interface MarkdownComponentOptions {
  readonly workspaceId?: string;
  readonly workspacePath?: string;
  readonly onOpenWorkspaceFileLine?: (target: WorkspaceFileLine) => void;
  readonly onLinkMenu?: (target: MessageLinkMenuTarget) => void;
}

function fencedBlock(children: ReactNode): {
  readonly language?: string;
  readonly meta: string;
  readonly code: string;
} | null {
  for (const child of Children.toArray(children)) {
    if (!isValidElement(child)) continue;
    const props = child.props as {
      className?: string;
      children?: ReactNode;
      node?: { data?: { meta?: unknown } };
    };
    const language = /(?:^|\s)language-([\w+#.-]+)/.exec(props.className ?? "")?.[1]?.toLowerCase();
    const meta = typeof props.node?.data?.meta === "string" ? props.node.data.meta : "";
    return { language, meta, code: String(props.children ?? "").replace(/\n$/, "") };
  }
  return null;
}

function previewKind(fence: { language?: string; meta: string }): PreviewKind | null {
  if (!/\bpreview\b/i.test(fence.meta)) return null;
  return fence.language === "html" || fence.language === "svg" ? fence.language : null;
}

function markdownComponents(options: MarkdownComponentOptions = {}): Components {
  const { onLinkMenu, onOpenWorkspaceFileLine, workspaceId, workspacePath } = options;
  return {
    pre: ({ children }) => {
      const fence = fencedBlock(children);
      if (fence) {
        const preview = previewKind(fence);
        if (preview) {
          return (
            <MarkdownPreview
              code={fence.code}
              kind={preview}
              onOpenWorkspaceFileLine={onOpenWorkspaceFileLine}
              workspacePath={workspacePath}
            />
          );
        }
        if (fence.language === "mermaid") return <MarkdownMermaid code={fence.code} />;
        if (fence.language === "diff" || fence.language === "patch") {
          return (
            <MarkdownDiff
              code={fence.code}
              onOpenWorkspaceFileLine={onOpenWorkspaceFileLine}
              workspacePath={workspacePath}
            />
          );
        }
        if (fence.language === "chart") {
          return (
            <MarkdownChart
              code={fence.code}
              workspaceId={workspaceId}
              workspacePath={workspacePath}
            />
          );
        }
        if (fence.language === "compare") {
          return (
            <MarkdownCompare
              code={fence.code}
              workspaceId={workspaceId}
              workspacePath={workspacePath}
            />
          );
        }
        if (fence.language === "video" || fence.language === "audio") {
          const [firstLine = "", ...rest] = fence.code.split(/\r?\n/);
          const media = parseWorkspaceMediaPath(firstLine.trim(), workspacePath ?? null);
          if (media && media.kind === fence.language) {
            return (
              <MarkdownMediaPlayer
                kind={fence.language}
                label={rest.join(" ").trim()}
                path={media.path}
                workspaceId={workspaceId}
              />
            );
          }
        }
      }
      return <CodeBlock>{children}</CodeBlock>;
    },
    code: ({ className, children }) => {
      const code = String(children).replace(/\n$/, "");
      return <code className={className}>{code}</code>;
    },
    a: ({ href, children, ...props }) => {
      const file = onOpenWorkspaceFileLine ? workspaceFileLineFromAnchorProps(props) : null;
      if (file && onOpenWorkspaceFileLine) {
        return (
          <button
            className="message__file-link"
            data-end-line={file.endLine}
            data-line={file.line}
            data-path={file.path}
            data-testid="workspace-file-link"
            type="button"
            onClick={() => onOpenWorkspaceFileLine(file)}
            onContextMenu={(event) => {
              if (!onLinkMenu) return;
              event.preventDefault();
              event.stopPropagation();
              onLinkMenu({
                kind: "file",
                path: file.path,
                workspaceId,
                x: event.clientX,
                y: event.clientY,
                trigger: event.currentTarget,
              });
            }}
            onKeyDown={(event) => {
              if (!onLinkMenu) return;
              if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
              event.preventDefault();
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              onLinkMenu({
                kind: "file",
                path: file.path,
                workspaceId,
                x: rect.left + 8,
                y: rect.bottom + 4,
                trigger: event.currentTarget,
              });
            }}
          >
            {children}
          </button>
        );
      }
      return (
        <a
          href={href}
          rel="noreferrer"
          target="_blank"
          onContextMenu={(event) => {
            if (!onLinkMenu || !href || !/^(https?:|mailto:)/i.test(href)) return;
            event.preventDefault();
            event.stopPropagation();
            onLinkMenu({
              kind: "link",
              url: href,
              x: event.clientX,
              y: event.clientY,
              trigger: event.currentTarget,
            });
          }}
          onKeyDown={(event) => {
            if (!onLinkMenu || !href || !/^(https?:|mailto:)/i.test(href)) return;
            if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
            event.preventDefault();
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            onLinkMenu({
              kind: "link",
              url: href,
              x: rect.left + 8,
              y: rect.bottom + 4,
              trigger: event.currentTarget,
            });
          }}
        >
          {children}
        </a>
      );
    },
    table: ({ children }) => (
      <div className="message__table-scroll">
        <table>{children}</table>
      </div>
    ),
    img: ({ src, alt, title }) => (
      <MarkdownImage
        alt={alt}
        src={typeof src === "string" ? src : ""}
        title={title}
        workspaceId={workspaceId}
        workspacePath={workspacePath}
      />
    ),
  };
}

// Memoized: remark parsing is the dominant render cost on long threads, and the
// timeline re-renders on every streaming tick. `text` is a string, so shallow
// comparison skips the re-parse for every message except the one still growing.
export const MessageMarkdown = memo(function MessageMarkdown({
  text,
  workspacePath,
  workspaceId,
  onOpenWorkspaceFileLine,
  annotationRoot = false,
  streaming = false,
}: {
  readonly text: string;
  readonly streaming?: boolean;
  /** Marks this text as what transcript annotations anchor to. */
  readonly annotationRoot?: boolean;
  readonly workspaceId?: string;
  readonly workspacePath?: string;
  readonly onOpenWorkspaceFileLine?: (target: WorkspaceFileLine) => void;
}) {
  // A mounted/reopened partial answer is already visible. Only subsequent appends fade.
  const previousText = useRef(text);
  const previousLength = text.startsWith(previousText.current)
    ? previousText.current.length
    : text.length;
  useLayoutEffect(() => {
    previousText.current = text;
  }, [text]);
  const rehypePlugins = useMemo(
    () => [...MATH_PLUGINS, ...(streaming ? [rehypeStreamingWords(text, previousLength)] : [])],
    [streaming, text, previousLength],
  );
  const [linkMenu, setLinkMenu] = useState<MessageLinkMenuTarget | null>(null);
  const openLinkMenu = useCallback((target: MessageLinkMenuTarget) => setLinkMenu(target), []);
  const components = useMemo(
    () =>
      markdownComponents({
        workspaceId,
        workspacePath,
        onOpenWorkspaceFileLine,
        onLinkMenu: openLinkMenu,
      }),
    [openLinkMenu, onOpenWorkspaceFileLine, workspaceId, workspacePath],
  );
  const remarkPlugins = useMemo(
    () =>
      onOpenWorkspaceFileLine
        ? [...REMARK_PLUGINS, remarkWorkspaceFileLines(workspacePath ?? null)]
        : REMARK_PLUGINS,
    [onOpenWorkspaceFileLine, workspacePath],
  );
  return (
    <div className="message__content" data-annotation-root={annotationRoot ? "" : undefined}>
      <ReactMarkdown
        components={components}
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
      >
        {text}
      </ReactMarkdown>
      {linkMenu ? <MessageLinkMenu target={linkMenu} onClose={() => setLinkMenu(null)} /> : null}
    </div>
  );
});
