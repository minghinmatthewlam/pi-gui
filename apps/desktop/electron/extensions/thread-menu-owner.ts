import { randomUUID } from "node:crypto";
import { isThreadMenuDeclaration, type ThreadMenuDeclaration } from "@pi-gui/extension-ui";
import { sessionKey, type SessionRef } from "@pi-gui/session-driver";

interface RuntimeMenu {
  readonly generation: string;
  readonly items: Map<
    ThreadMenuDeclaration,
    { readonly id: string; readonly title: string; readonly command: string }
  >;
}

/** Owns per-session menu capabilities; callbacks and command names never cross to the renderer. */
export class ThreadMenuOwner {
  private readonly runtimes = new Map<string, RuntimeMenu>();

  replaceRuntime(input: {
    readonly target: SessionRef;
    readonly generation: string;
    readonly threadMenuItems: readonly ThreadMenuDeclaration[];
  }): void {
    const key = sessionKey(input.target);
    let runtime = this.runtimes.get(key);
    if (runtime?.generation !== input.generation) {
      runtime = { generation: input.generation, items: new Map() };
      this.runtimes.set(key, runtime);
    }
    const declarations = new Set(
      input.threadMenuItems.filter(isThreadMenuDeclaration).slice(0, 64),
    );
    for (const declaration of runtime.items.keys()) {
      if (!declarations.has(declaration)) runtime.items.delete(declaration);
    }
    for (const declaration of declarations) {
      if (!runtime.items.has(declaration)) {
        runtime.items.set(declaration, {
          id: randomUUID(),
          title: declaration.title.trim(),
          command: declaration.command,
        });
      }
    }
  }

  invalidateRuntime(target: SessionRef, generation: string): void {
    const key = sessionKey(target);
    if (this.runtimes.get(key)?.generation === generation) this.runtimes.delete(key);
  }

  listItems(target: SessionRef): readonly { readonly id: string; readonly title: string }[] {
    const runtime = this.runtimes.get(sessionKey(target));
    return [...(runtime?.items.values() ?? [])].map(({ id, title }) => ({ id, title }));
  }

  resolveCommand(target: SessionRef, id: string): string | undefined {
    const runtime = this.runtimes.get(sessionKey(target));
    return [...(runtime?.items.values() ?? [])].find((item) => item.id === id)?.command;
  }
}
