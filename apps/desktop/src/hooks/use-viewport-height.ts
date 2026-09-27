import { useEffect, useState } from "react";

/**
 * Tracks the renderer viewport height. Bottom-pinned sections use it to keep
 * room for the content above them while their splitter is dragged, which a CSS
 * media query cannot express once those sections are user-resizable.
 */
export function useViewportHeight(): number {
  const [height, setHeight] = useState(() => globalThis.window.innerHeight);

  useEffect(() => {
    const handleResize = () => setHeight(globalThis.window.innerHeight);
    globalThis.window.addEventListener("resize", handleResize);
    return () => {
      globalThis.window.removeEventListener("resize", handleResize);
    };
  }, []);

  return height;
}
