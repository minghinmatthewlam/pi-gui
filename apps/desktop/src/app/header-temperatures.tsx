import { useEffect, useState } from "react";
import type { PiDesktopApi, SystemTemperatureSample } from "../../contracts/ipc";

/*
 * GPU temperature chip next to the RAM chip in the status bar. CPU, RAM and
 * SSD readings were removed from the status bar; the main process still
 * caches the full sample. The component polls once per second (while visible)
 * and only re-renders when the GPU value actually changes. Sensors without a
 * plausible reading show an em-dash.
 */

function sameSample(a: SystemTemperatureSample | undefined, b: SystemTemperatureSample): boolean {
  return a !== undefined && a.gpuCelsius === b.gpuCelsius;
}

function formatCelsius(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : `${value}°C`;
}

export function HeaderTemperatures({ api }: { readonly api: PiDesktopApi }) {
  const [sample, setSample] = useState<SystemTemperatureSample>();
  useEffect(() => {
    let stopped = false;
    let pending = false;
    const measure = () => {
      if (document.hidden || pending) return;
      pending = true;
      void api.readSystemTemperature().then(
        (next) => {
          pending = false;
          if (stopped) return;
          setSample((current) => (sameSample(current, next) ? current : next));
        },
        () => {
          pending = false;
        },
      );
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

  return (
    <div className="topbar__temps" data-testid="header-temperatures">
      <span title="NVIDIA GPU temperature via nvidia-smi.">
        GPU <strong>{formatCelsius(sample?.gpuCelsius)}</strong>
      </span>
    </div>
  );
}
