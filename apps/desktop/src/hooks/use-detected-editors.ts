import { useCallback, useRef, useState } from "react";
import type { EditorDescriptor, PiDesktopApi } from "../ipc";

export interface DetectedEditorsState {
  /** `undefined` until the probe finishes, so "none detected" is never a guess. */
  readonly editors: readonly EditorDescriptor[] | undefined;
  /**
   * Loads the editor catalog once. Menus call this when they open so a machine
   * with no editors never pays for the probe, and a failed probe can retry on
   * the next open.
   */
  readonly loadEditors: () => void;
}

export function useDetectedEditors(api: PiDesktopApi | undefined): DetectedEditorsState {
  const [editors, setEditors] = useState<readonly EditorDescriptor[] | undefined>(undefined);
  const loadedRef = useRef(false);
  const pendingRef = useRef(false);

  const loadEditors = useCallback(() => {
    if (!api || loadedRef.current || pendingRef.current) {
      return;
    }
    if (typeof api.listAvailableEditors !== "function") {
      // A preload from before this feature must never stop a menu from opening.
      return;
    }
    pendingRef.current = true;
    void api
      .listAvailableEditors()
      .then((detected) => {
        // An empty list is a real answer (no editors installed), not a failure.
        loadedRef.current = true;
        setEditors(detected);
      })
      .catch((error: unknown) => {
        console.error("[renderer] listAvailableEditors failed", error);
      })
      .finally(() => {
        pendingRef.current = false;
      });
  }, [api]);

  return { editors, loadEditors };
}
