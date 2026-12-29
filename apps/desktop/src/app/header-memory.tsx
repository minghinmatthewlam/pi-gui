import { useEffect, useState } from "react";
import type { DesktopMemoryUsage, PiDesktopApi } from "../../contracts/ipc";

export function HeaderMemory({ api }: { readonly api: PiDesktopApi }) {
  const [sample, setSample] = useState<DesktopMemoryUsage>();
  useEffect(() => {
    let stopped = false;
    let pending = false;
    const measure = () => {
      if (document.hidden || pending) return;
      pending = true;
      const update = (next: DesktopMemoryUsage | undefined) => {
        pending = false;
        if (stopped) return;
        setSample((current) =>
          current?.systemTotalBytes === next?.systemTotalBytes &&
          current?.systemUsedBytes === next?.systemUsedBytes &&
          current?.strataPrivateWorkingSetBytes === next?.strataPrivateWorkingSetBytes &&
          current?.llamaServerPrivateWorkingSetBytes === next?.llamaServerPrivateWorkingSetBytes
            ? current
            : next,
        );
      };
      void api.readMemoryUsage().then(update, () => update(undefined));
    };
    measure();
    const timer = setInterval(measure, 1000);
    document.addEventListener("visibilitychange", measure);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", measure);
    };
  }, [api]);

  // Measurement failure must not look like "nothing to track" (design.md #23):
  // keep the chip with an explicit em-dash and a reason.
  if (!sample || sample.systemTotalBytes <= 0) {
    return (
      <div className="topbar__memory" data-testid="header-memory">
        <span title="Memory tracking is unavailable right now — measurements failed or the tracker is starting up.">
          RAM <strong>—</strong>
        </span>
      </div>
    );
  }
  const percent = Math.min(
    100,
    Math.round((sample.systemUsedBytes * 100) / sample.systemTotalBytes),
  );
  const tone =
    percent >= 95 ? "critical" : percent >= 85 ? "high" : percent >= 70 ? "elevated" : "normal";
  const gib = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);
  const llamaServer = sample.llamaServerPrivateWorkingSetBytes;
  const strata = sample.strataPrivateWorkingSetBytes;
  return (
    <div className="topbar__memory" data-tone={tone} data-testid="header-memory">
      {llamaServer !== undefined && llamaServer > 0 && (
        <span title="Private working set of llama-server.exe. If several instances are running, their RAM is added together.">
          llama-server.exe <strong>{(llamaServer / 1024 ** 2).toFixed(1)} MiB</strong>
        </span>
      )}
      {strata !== undefined && strata > 0 && (
        <span title="Combined private working set of Strata inference and vision engines. Refreshed once per second.">
          Strata{" "}
          <strong>
            {strata < 1024 ** 3 ? `${(strata / 1024 ** 2).toFixed(1)} MiB` : `${gib(strata)} GiB`}
          </strong>
        </span>
      )}
      <span
        title={`${gib(sample.systemUsedBytes)} / ${gib(sample.systemTotalBytes)} GiB system RAM used`}
      >
        RAM <strong>{percent}%</strong>
      </span>
    </div>
  );
}
