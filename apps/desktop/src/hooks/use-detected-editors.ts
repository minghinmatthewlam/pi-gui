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
  /** Re-probes the machine, so an editor installed mid-session shows up. */
  readonly refreshEditors: () => void;
  /** True while a probe is in flight, so the menu can say so. */
  readonly probing: boolean;
}

export function useDetectedEditors(api: PiDesktopApi | undefined): DetectedEditorsState {
  const [editors, setEditors] = useState<readonly EditorDescriptor[] | undefined>(undefined);
  const [probing, setProbing] = useState(false);
  const loadedRef = useRef(false);
  const pendingRef = useRef(false);

  const probe = useCallback(
    (force: boolean) => {
      if (!api || pendingRef.current) {
        return;
      }
      if (!force && loadedRef.current) {
        return;
      }
      if (typeof api.listAvailableEditors !== "function") {
        // A preload from before this feature must never stop a menu from opening.
        return;
      }

      pendingRef.current = true;
      setProbing(true);
      void api
        .listAvailableEditors(force)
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
          setProbing(false);
        });
    },
    [api],
  );

  const loadEditors = useCallback(() => {
    probe(false);
  }, [probe]);
  const refreshEditors = useCallback(() => {
    probe(true);
  }, [probe]);

  return { editors, loadEditors, refreshEditors, probing };
}
