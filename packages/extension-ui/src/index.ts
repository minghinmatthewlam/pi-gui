import type { Facet } from "@earendil-works/chord";

export const DESKTOP_VIEW_REGISTER = "pi-gui:desktop-view:register";
export const DESKTOP_VIEW_DISCOVER = "pi-gui:desktop-view:discover";
export const DESKTOP_VIEW_UNREGISTER = "pi-gui:desktop-view:unregister";
export const THREAD_MENU_REGISTER = "pi-gui:thread-menu:register";
export const THREAD_MENU_DISCOVER = "pi-gui:thread-menu:discover";
export const THREAD_MENU_UNREGISTER = "pi-gui:thread-menu:unregister";

/** A thread menu action backed by an existing Pi extension command (without the slash). */
export interface ThreadMenuDeclaration {
  readonly id: string;
  readonly title: string;
  readonly command: string;
}

export interface ThreadMenuRegistrationEvent {
  readonly declaration: ThreadMenuDeclaration;
  readonly accept?: () => void;
}

export function isThreadMenuDeclaration(value: unknown): value is ThreadMenuDeclaration {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.id === "string" &&
    /^[a-z][a-z0-9._-]{0,63}$/.test(item.id) &&
    typeof item.title === "string" &&
    item.title.trim().length > 0 &&
    item.title.length <= 120 &&
    typeof item.command === "string" &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(item.command)
  );
}

export type ThreadMenuRegistration = DesktopViewRegistration;

/** Register a menu command on desktop; harmless in terminal Pi. */
export function registerThreadMenuItem(
  pi: DesktopExtensionAPI,
  declaration: ThreadMenuDeclaration,
): ThreadMenuRegistration {
  if (!isThreadMenuDeclaration(declaration)) throw new TypeError("Invalid thread menu declaration");
  // Copy the values so extension mutations cannot change an already presented action.
  const item = Object.freeze({ ...declaration });
  let available = false;
  let disposed = false;
  const publish = () => {
    if (!disposed)
      pi.events.emit(THREAD_MENU_REGISTER, {
        declaration: item,
        accept: () => {
          if (!disposed) available = true;
        },
      } satisfies ThreadMenuRegistrationEvent);
  };
  const stopDiscovery = pi.events.on(THREAD_MENU_DISCOVER, publish);
  const registration: DesktopViewRegistration = {
    get available() {
      return available;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      available = false;
      stopDiscovery();
      pi.events.emit(THREAD_MENU_UNREGISTER, item);
    },
  };
  pi.on("session_shutdown", () => registration.dispose());
  publish();
  return registration;
}

/** Trusted, in-process declaration. Never serialize a backend factory to a browser. */
export interface DesktopViewDeclaration {
  readonly id: string;
  readonly title: string;
  readonly source: string;
  readonly frontend: string | URL;
  readonly backend: () => Facet;
}

export interface DesktopViewRegistrationEvent {
  readonly declaration: DesktopViewDeclaration;
  /** Acknowledges discovery only; asset validation and activation happen later. */
  readonly accept?: () => void;
}

/** Structural subset of the public Pi extension API; no runtime Pi import. */
export interface DesktopExtensionAPI {
  readonly events: {
    emit(channel: string, data: unknown): void;
    on(channel: string, handler: (data: unknown) => void): () => void;
  };
  on(event: "session_shutdown", handler: () => void): void;
}

export interface DesktopViewRegistration {
  /** Whether a desktop host acknowledged this declaration; false in terminal Pi. */
  readonly available: boolean;
  dispose(): void;
}

/** Registers and replays the same declaration without re-running its backend factory. */
export function registerDesktopView(
  pi: DesktopExtensionAPI,
  declaration: DesktopViewDeclaration,
): DesktopViewRegistration {
  if (!/^[a-z][a-z0-9._-]{0,63}$/.test(declaration.id)) {
    throw new TypeError("Desktop view ID must be a lowercase identifier of at most 64 characters");
  }
  if (!declaration.title.trim() || declaration.title.length > 120) {
    throw new TypeError("Desktop view title must contain 1 to 120 characters");
  }
  let available = false;
  let disposed = false;
  const publish = () => {
    if (disposed) return;
    pi.events.emit(DESKTOP_VIEW_REGISTER, {
      declaration,
      accept: () => {
        if (!disposed) available = true;
      },
    } satisfies DesktopViewRegistrationEvent);
  };
  const stopDiscovery = pi.events.on(DESKTOP_VIEW_DISCOVER, publish);
  const registration: DesktopViewRegistration = {
    get available() {
      return available;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      available = false;
      stopDiscovery();
      pi.events.emit(DESKTOP_VIEW_UNREGISTER, declaration);
    },
  };
  pi.on("session_shutdown", () => registration.dispose());
  publish();
  return registration;
}
