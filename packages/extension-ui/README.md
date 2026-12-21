# Desktop extension author helper

The existing Pi extension owns the backend. An optional browser module owns the
view. This package connects them through Chord without scanning or loading a
second extension instance.

```ts
import { registerDesktopView } from "@pi-gui/extension-ui";
import { defineFacet } from "@earendil-works/chord";

export default function extension(pi) {
  registerDesktopView(pi, {
    id: "review",
    title: "Review",
    source: import.meta.url,
    frontend: new URL("./dist/desktop.js", import.meta.url),
    backend: () =>
      defineFacet({
        id: "review-backend",
        setup(env) {
          // Use env.replicatedState and provide your shared service token here.
          // Close over the same Pi extension's commands, tools, and saved state.
        },
      }),
  });
}
```

`registerDesktopView` returns an object with `available` and `dispose()`. Terminal
Pi reports `available === false`. Availability acknowledges discovery; the desktop
validates the loaded extension source and browser assets before activating the
backend. Discovery replays the same declaration, and session shutdown unregisters
it. The helper does not invoke the backend factory.

## Thread context-menu commands

An ordinary Pi extension can contribute an item without a browser view:

```ts
import { registerThreadMenuItem } from "@pi-gui/extension-ui";

export default function extension(pi) {
  pi.registerCommand("name-ai", {
    description: "Name this thread",
    handler: async (_args, ctx) => {
      // Generate a name from ctx.sessionManager.getBranch(), for example.
      pi.setSessionName("A thread name");
    },
  });
  registerThreadMenuItem(pi, {
    id: "name-thread",
    title: "Auto-rename thread",
    command: "name-ai", // the existing extension command, without a leading slash
  });
}
```

Desktop discovers registrations for the right-clicked thread and executes the command
in that thread's Pi session, without selecting it or sending a user message. The
thread may be loaded when its menu opens, so ordinary Pi `session_start` handlers run.
Commands receive Pi's normal command context and can use `pi.setSessionName()`;
pi-gui reflects the resulting session-name change. Registrations are session-scoped,
replayed during desktop discovery, removed on disposal or session shutdown, and
ignored in terminal Pi. The returned `available` and `dispose()` behave like view
registration. IDs and commands must be 1–64 letters, digits, dots, underscores or
hyphens; IDs start with a lowercase letter. Titles are limited to 120 characters.
Commands must be registered Pi extension commands, not arbitrary prompts or shell
commands. The item appears only while its declaration is registered. An existing
extension must add the registration itself or supply a companion extension; installing
this hook alone does not add a menu item to third-party extensions.

## Desktop views

The browser entry exports `mount(root, host)`, returning a cleanup function or a
promise of one. `DesktopViewContext` is exported from
`@pi-gui/extension-ui/browser`. Its `services` is a Chord `RemoteServiceSource`, so
the frontend can create its own facet host with `serviceSources: [host.services]`.
Use `env.use(Service)` during setup, then subscribe to state in `env.onActivate`.
Bundle the browser's framework and Chord dependencies. Backend facets must create
state with `env.replicatedState`, which uses the host's Chord instance.

`host.actions.openFile({ path, line?, column? })` opens a scoped file target.
`host.actions.prepareTaskDraft({ title, prompt, files? })` prepares a task draft.
`host.actions.openUrl(url)` opens an https link in the browser.
`host.actions.openThread(sessionId)` opens another thread of the same folder or its
pi-gui worktrees, by pi session id; any other thread is refused. It resolves once the
thread is found, and the app's switch to it then closes the view.
None accepts a workspace or window identity. The desktop binds actions
to the initiating connection. The host supplies theme colors and an `AbortSignal`
that reports connection loss; the frontend should stop using old service handles
when that signal aborts.

`@pi-gui/extension-ui/transport` provides server and client connections over an
ordered JSON message channel. Each connection owns a Chord endpoint; Chord owns
service dispatch and replicated state. The adapter validates complete messages,
uses a separate state codec per subscription, and buffers updates until hydration
is installed. Closing a connection releases subscriptions and rejects waiting
client requests. Accepted backend work continues, and late responses are discarded.
An explicit request cancellation propagates its abort signal to the backend method.
Connection teardown never disposes the shared backend host.

The package build emits `dist/frame-bridge.js`, a self-contained browser module for
the app-owned frame bootstrap. It exports `createChordClientConnection` and
`parseDesktopHostAction`. The desktop supplies and scopes the channel; this package
does not expose Electron, Node, filesystem access, or general IPC to the browser.

Run `pnpm --filter @pi-gui/extension-ui test` for registration, action validation,
transport lifecycle, malformed-message, and separate-browser-bundle checks. The
bundle test executes two distinct browser-target modules in Node to prove the
Chord module boundary; desktop tests separately prove the real iframe/IPC flow.

Desktop development starts `pnpm --filter @pi-gui/extension-ui watch` alongside
the other shared-package watchers. Each TypeScript emit is followed by a browser
bridge rebuild, so edits update both the normal modules and the self-contained
frame entry. The watcher closes both compiler and bundler resources on shutdown.
