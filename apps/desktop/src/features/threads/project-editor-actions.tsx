import { useEffect, useState } from "react";
import type { DesktopEditorDescriptor } from "../../../contracts/editors";
import type { PiDesktopApi } from "../../../contracts/ipc";

/** Shared by workspace actions and discovered-project actions; main owns detection. */
export function ProjectEditorActions({
  api,
  open,
}: {
  readonly api: PiDesktopApi;
  readonly open: (editorId: string) => Promise<unknown>;
}) {
  const [editors, setEditors] = useState<readonly DesktopEditorDescriptor[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    void api
      .listEditors()
      .then((list) => {
        if (!cancelled) setEditors(list.editors);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(String(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [api]);
  const refresh = () => {
    setBusy(true);
    setError(undefined);
    void api
      .listEditors(true)
      .then((list) => setEditors(list.editors))
      .catch((cause: unknown) => setError(String(cause)))
      .finally(() => setBusy(false));
  };
  return (
    <>
      {editors.map((editor) => (
        <button
          className="workspace-menu__item"
          type="button"
          key={editor.id}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError(undefined);
            void open(editor.id)
              .catch((cause: unknown) => setError(String(cause)))
              .finally(() => setBusy(false));
          }}
        >
          Open in {editor.label}
        </button>
      ))}
      <button className="workspace-menu__item" type="button" disabled={busy} onClick={refresh}>
        {busy ? "Looking for editors…" : "Refresh editors"}
      </button>
      {error ? (
        <p role="status" className="open-in-editor__error">
          {error}
        </p>
      ) : null}
    </>
  );
}
