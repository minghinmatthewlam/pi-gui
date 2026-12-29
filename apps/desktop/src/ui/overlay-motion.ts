/** Visual dismissal only; domain operations remain owned by their existing callers. */
export function dismissOverlay(element: HTMLElement | null, close: () => void): void {
  if (!element || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    close();
    return;
  }
  if (element.dataset.closing === "true") return;
  element.dataset.closing = "true";
  element.inert = true;
  const animation = element.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: 120,
    easing: "ease-out",
    fill: "forwards",
  });
  const finish = () => {
    if (element.isConnected) close();
  };
  animation.finished.then(finish, finish);
}

/** Menus must never defer an action or Escape; only their inert visual copy fades. */
export function dismissMenu(element: HTMLElement | null, close: () => void): void {
  if (element && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const rect = element.getBoundingClientRect();
    const ghost = element.cloneNode(true) as HTMLElement;
    ghost.inert = true;
    ghost.setAttribute("aria-hidden", "true");
    ghost.removeAttribute("role");
    ghost.dataset.motionGhost = "true";
    for (const child of [ghost, ...ghost.querySelectorAll<HTMLElement>("[id], [data-testid]")]) {
      child.removeAttribute("id");
      child.removeAttribute("data-testid");
    }
    Object.assign(ghost.style, {
      position: "fixed",
      left: `${rect.x}px`,
      top: `${rect.y}px`,
      right: "auto",
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      pointerEvents: "none",
      zIndex: "249",
      animation: "none",
      transform: "none",
    });
    document.body.append(ghost);
    dismissOverlay(ghost, () => ghost.remove());
  }
  close();
}
