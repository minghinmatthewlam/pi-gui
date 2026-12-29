import { useEffect, useState, type ReactNode } from "react";

/** Retain only closing content briefly; collapsed tool output stays lazy. */
export function AnimatedDisclosure({
  open,
  children,
  className = "",
}: {
  readonly open: boolean;
  readonly children: ReactNode | (() => ReactNode);
  readonly className?: string;
}) {
  const [retained, setRetained] = useState(open);
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (open) {
      setRetained(true);
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        setSettled(true);
        return;
      }
      const timer = window.setTimeout(() => setSettled(true), 170);
      return () => window.clearTimeout(timer);
    }
    setSettled(false);
    if (!retained) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setRetained(false);
      return;
    }
    const timer = window.setTimeout(() => setRetained(false), 170);
    return () => window.clearTimeout(timer);
  }, [open, retained]);
  const present = open || retained;
  return (
    <div
      className={`motion-disclosure ${className}`}
      data-open={open}
      data-settled={open && settled}
      hidden={!present}
      inert={!open}
      aria-hidden={!open}
    >
      <div className="motion-disclosure__body">
        {present ? (typeof children === "function" ? children() : children) : null}
      </div>
    </div>
  );
}
