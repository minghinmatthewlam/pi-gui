import { FILE_MANAGER_OPEN_ID, type EditorDescriptor } from "./ipc";
import { useTranslation } from "./i18n";

interface EditorMenuItemsProps {
  /** `undefined` while the probe is still running. */
  readonly editors: readonly EditorDescriptor[] | undefined;
  /** Receives the chosen editor id. */
  readonly onOpen: (editorId: string) => void;
}

/**
 * One entry per detected editor, shared by the workspace, thread and pi-history
 * menus so they all offer the same list in the same order.
 */
export function EditorMenuItems({ editors, onOpen }: EditorMenuItemsProps) {
  const { t } = useTranslation();

  return (
    <>
      {editors !== undefined && editors.length === 0 ? (
        <p className="workspace-menu__note">{t("sidebar.editor.noneDetected")}</p>
      ) : null}
      {editors?.map((editor) => (
        <button
          className="workspace-menu__item"
          key={editor.id}
          type="button"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onOpen(editor.id);
          }}
        >
          {t("sidebar.editor.openIn", { editor: editor.label })}
        </button>
      ))}
    </>
  );
}

interface FileManagerMenuItemProps {
  /** `undefined` while the renderer has no `piApp` bridge yet. */
  readonly platform: NodeJS.Platform | undefined;
  readonly onOpen: (editorId: string) => void;
}

/** The file manager is an OS product name, so it is translated per platform. */
function fileManagerNameKey(platform: NodeJS.Platform | undefined): string {
  switch (platform) {
    case "darwin":
      return "sidebar.editor.fileManager.finder";
    case "win32":
      return "sidebar.editor.fileManager.explorer";
    default:
      return "sidebar.editor.fileManager.files";
  }
}

/** Last entry of the folder menus that are not a workspace menu (which already
 * has "Open folder"). */
export function FileManagerMenuItem({ platform, onOpen }: FileManagerMenuItemProps) {
  const { t } = useTranslation();

  return (
    <button
      className="workspace-menu__item"
      type="button"
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onOpen(FILE_MANAGER_OPEN_ID);
      }}
    >
      {t("sidebar.editor.openInFileManager", {
        fileManager: t(fileManagerNameKey(platform)),
      })}
    </button>
  );
}
