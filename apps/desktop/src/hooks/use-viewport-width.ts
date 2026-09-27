import { useEffect, useState } from "react";

/**
 * Tracks the renderer viewport width. The shell uses it to decide whether both
 * side columns plus the reading measure still fit, which a media query cannot
 * express once the sidebar widths are user-resizable.
 */
export function useViewportWidth(): number {
  const [width, setWidth] = useState(() => globalThis.window.innerWidth);

  useEffect(() => {
    const handleResize = () => setWidth(globalThis.window.innerWidth);
    globalThis.window.addEventListener("resize", handleResize);
    return () => {
      globalThis.window.removeEventListener("resize", handleResize);
    };
  }, []);

  return width;
}
