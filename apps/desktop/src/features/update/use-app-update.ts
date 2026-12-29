import { useCallback, useEffect, useState } from "react";
import type { AppUpdateState } from "../../../contracts/app-update";
import type { PiDesktopApi } from "../../../contracts/ipc";

const idleState: AppUpdateState = { status: "idle" };

/** Mirrors the main-process updater state and exposes the download/install actions. */
export function useAppUpdate(api: PiDesktopApi | undefined) {
  const [state, setState] = useState<AppUpdateState>(idleState);

  useEffect(() => {
    if (!api) return;
    let active = true;
    void api
      .getAppUpdateState()
      .then((next) => {
        if (active) setState(next);
      })
      .catch(() => undefined);
    const unsubscribe = api.onAppUpdateState((next) => setState(next));
    return () => {
      active = false;
      unsubscribe();
    };
  }, [api]);

  const download = useCallback(() => {
    if (!api) return;
    void api
      .downloadAppUpdate()
      .then((next) => setState(next))
      .catch(() => undefined);
  }, [api]);

  const install = useCallback(() => {
    if (!api) return;
    api.installAppUpdate().catch(() => undefined);
  }, [api]);

  return { state, download, install };
}
