import { useLayoutEffect, useRef, type RefObject } from "react";

type Row = { rect: DOMRect; title: string; pinned: string | undefined };

/** FLIP only sidebar state changes, never transcript/streaming updates. */
export function useListMotion(container: RefObject<HTMLElement | null>, signature: string): void {
  const previous = useRef(new Map<string, Row>());
  const animations = useRef<Animation[]>([]);
  const ghosts = useRef<HTMLElement[]>([]);
  useLayoutEffect(() => {
    for (const animation of animations.current) animation.cancel();
    for (const ghost of ghosts.current) ghost.remove();
    animations.current = [];
    ghosts.current = [];
    const next = new Map<string, Row>();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const element of container.current?.querySelectorAll<HTMLElement>(
      "[data-session-id]:not(.session-row--overlay)",
    ) ?? []) {
      const key = element.dataset.sessionId!;
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const old = previous.current.get(key);
      if (old && !reduced) {
        const dx = old.rect.x - rect.x;
        const dy = old.rect.y - rect.y;
        if (Math.abs(dx) + Math.abs(dy) > 1)
          animations.current.push(
            element.animate(
              [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
              { duration: 170, easing: "ease-out" },
            ),
          );
        if (old.pinned !== element.dataset.sessionPinned) {
          const icon = element.querySelector(".session-row__pin-action svg");
          if (icon)
            animations.current.push(
              icon.animate([{ transform: "scale(1.18) rotate(-8deg)" }, { transform: "none" }], {
                duration: 170,
                easing: "ease-out",
              }),
            );
        }
      }
      next.set(key, {
        rect,
        title: element.querySelector(".session-row__title")?.textContent ?? "",
        pinned: element.dataset.sessionPinned,
      });
    }
    if (!reduced)
      for (const [key, old] of previous.current) {
        if (next.has(key) || !old.title) continue;
        const ghost = document.createElement("div");
        ghost.className = "motion-row-ghost";
        ghost.setAttribute("aria-hidden", "true");
        ghost.textContent = old.title;
        Object.assign(ghost.style, {
          left: `${old.rect.x}px`,
          top: `${old.rect.y}px`,
          width: `${old.rect.width}px`,
          height: `${old.rect.height}px`,
        });
        document.body.append(ghost);
        ghosts.current.push(ghost);
        const animation = ghost.animate(
          [
            { opacity: 0.8, transform: "translateX(0)" },
            { opacity: 0, transform: "translateX(-5px)" },
          ],
          { duration: 140, easing: "ease-out" },
        );
        animations.current.push(animation);
        animation.finished.then(
          () => ghost.remove(),
          () => ghost.remove(),
        );
      }
    previous.current = next;
  }, [container, signature]);
  useLayoutEffect(
    () => () => {
      for (const animation of animations.current) animation.cancel();
      for (const ghost of ghosts.current) ghost.remove();
    },
    [],
  );
}
