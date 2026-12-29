import { useCallback, type CSSProperties } from "react";
import { usePersistedPaneWidth } from "../../ui/use-persisted-pane-width";

/** A window layout preference shared by all tools and tasks, independent of their contents. */
export function useWorkbenchWidth() {
  const [width, setWidth, rememberWidth] = usePersistedPaneWidth("pi-gui.workbench-width", {
    min: 320,
    max: 1200,
  });
  const style: CSSProperties & { "--workbench-width": string } = {
    "--workbench-width": `${width ?? 440}px`,
  };
  const previewWidth = useCallback(
    (next: number, pane: HTMLElement, main: HTMLElement) => {
      const value = `${next}px`;
      pane.style.setProperty("--workbench-width", value);
      main.style.setProperty("--workbench-width", value);
      rememberWidth(next);
    },
    [rememberWidth],
  );
  return { style, setWidth, previewWidth };
}
