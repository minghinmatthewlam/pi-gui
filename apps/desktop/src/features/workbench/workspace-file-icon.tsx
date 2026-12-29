import { FileIcon, SettingsIcon } from "../../ui/icons";

/** Small language marks stay legible in both the tree and compact file tabs. */
export function WorkspaceFileIcon({ path }: { readonly path: string }) {
  const name = path.split("/").at(-1)?.toLowerCase() ?? "";
  const ext = name.split(".").at(-1) ?? "";
  let kind = "file";
  let mark = "";
  if (["ts", "tsx"].includes(ext)) {
    kind = "typescript";
    mark = ext === "tsx" ? "TX" : "TS";
  } else if (["js", "jsx", "mjs", "cjs"].includes(ext)) {
    kind = "javascript";
    mark = "JS";
  } else if (["json", "jsonc"].includes(ext)) {
    kind = "data";
    mark = "{}";
  } else if (["md", "mdx", "txt"].includes(ext)) {
    kind = "document";
    mark = ext === "txt" ? "≡" : "M↓";
  } else if (["css", "scss", "sass", "less"].includes(ext)) {
    kind = "style";
    mark = "#";
  } else if (["html", "xml", "svg"].includes(ext)) {
    kind = "markup";
    mark = "<>";
  } else if (["py", "rs", "go", "cs", "java", "c", "cpp", "h"].includes(ext)) {
    kind = "source";
    mark = ext.slice(0, 2).toUpperCase();
  } else if (["png", "jpg", "jpeg", "webp", "gif", "ico"].includes(ext)) {
    kind = "image";
    mark = "▧";
  } else if (name.startsWith(".") || ["yml", "yaml", "toml", "ini", "config"].includes(ext))
    kind = "config";
  return (
    <span className={`workspace-file-icon workspace-file-icon--${kind}`} aria-hidden="true">
      {mark ? (
        <svg viewBox="0 0 20 20" fill="none">
          <text
            x="10"
            y="14"
            textAnchor="middle"
            fill="currentColor"
            fontSize={mark.length > 1 ? "10" : "15"}
            fontWeight="650"
            fontFamily="var(--font-mono)"
          >
            {mark}
          </text>
        </svg>
      ) : kind === "config" ? (
        <SettingsIcon />
      ) : (
        <FileIcon />
      )}
    </span>
  );
}
