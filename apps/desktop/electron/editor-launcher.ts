import { spawn } from "node:child_process";
import { appendFile, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FILE_MANAGER_OPEN_ID, type EditorDescriptor } from "../src/ipc";

/**
 * Detects which code editors are installed and opens a folder in them.
 *
 * Detection is read-only: it probes a fixed catalog of well-known install
 * locations (macOS `.app` bundles, Windows install dirs and JetBrains Toolbox,
 * Linux package/Flatpak paths) plus `PATH`. It never installs anything and
 * never launches an editor on its own — `open()` is always user-driven. The
 * file-manager entry is the only non-editor target and goes through
 * `shell.openPath` in the caller.
 *
 * Results are cached for the process lifetime because editors rarely appear or
 * disappear mid-session; `list(true)` re-probes on demand (the renderer exposes
 * that as the "re-detect editors" menu entry, and the main process pre-warms the
 * cache at startup).
 */

/** One directory entry, trimmed down so detection is unit-testable. */
export interface EditorProbeDirectoryEntry {
  readonly name: string;
  readonly isDirectory: boolean;
  /** JetBrains Toolbox links its apps, so symlinked bundles still count. */
  readonly isSymbolicLink?: boolean;
}

/** Narrow filesystem surface used by detection. */
export interface EditorProbeFs {
  readonly readDirectory: (directory: string) => Promise<readonly EditorProbeDirectoryEntry[]>;
  readonly isFile: (candidate: string) => Promise<boolean>;
}

export interface DetectedEditor extends EditorDescriptor {
  /** Absolute path of the executable (or macOS `.app` bundle) that opens folders. */
  readonly command: string;
}

export interface FolderOpenService {
  /** Editors available on this machine, in catalog order. */
  list(force?: boolean): Promise<readonly EditorDescriptor[]>;
  /** Opens `folderPath` in `editorId`, or in the OS file manager for `file-manager`. */
  open(editorId: string, folderPath: string): Promise<void>;
}
export interface FolderOpenServiceOptions {
  /** Opens the folder with the OS file manager (Electron's `shell.openPath`). */
  readonly openInFileManager: (folderPath: string) => Promise<void>;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly probeFs?: EditorProbeFs;
  readonly spawnEditor?: (launch: EditorLaunchCommand) => Promise<void>;
}

interface EditorCandidate {
  readonly id: string;
  readonly label: string;
  /** CLI shims looked up on `PATH`. */
  readonly cliNames: readonly string[];
  /** `.app` bundle basenames (without the extension) inside the macOS app dirs. */
  readonly macAppNames: readonly string[];
  /** Windows install locations; `{TOKEN}` is expanded from the environment. */
  readonly winPaths: readonly string[];
  /** Linux install locations; `{TOKEN}` is expanded from the environment. */
  readonly linuxPaths: readonly string[];
  /** JetBrains-style installs, which nest the executable under a versioned `bin`. */
  readonly jetbrains?: {
    readonly directoryPrefixes: readonly string[];
    readonly windowsExecutables: readonly string[];
    readonly linuxExecutables: readonly string[];
  };
}

const MAC_APP_DIRECTORIES = [
  "/Applications",
  "{HOME}/Applications",
  "{HOME}/Applications/JetBrains Toolbox",
];

const WINDOWS_JETBRAINS_ROOTS = [
  "{ProgramFiles}\\JetBrains",
  "{ProgramW6432}\\JetBrains",
  "{ProgramFiles(x86)}\\JetBrains",
  "{LOCALAPPDATA}\\JetBrains\\Toolbox\\apps",
];

const LINUX_JETBRAINS_ROOTS = ["{HOME}/.local/share/JetBrains/Toolbox/apps"];

const APP_BUNDLE_SUFFIX = ".app";

/** How deep to look for `<product>/…/bin/<executable>` below a Toolbox root. */
const JETBRAINS_SEARCH_DEPTH = 3;

/** Test seam: replaces detection with a fixed catalog (see `tests/core/editor-open.spec.ts`). */
const TEST_EDITORS_ENV = "PI_APP_TEST_EDITORS";
/** Test seam: records launches as JSON lines instead of spawning an editor. */
const TEST_LAUNCH_LOG_ENV = "PI_APP_EDITOR_LAUNCH_LOG";

function jetbrainsCandidate(
  id: string,
  label: string,
  options: {
    readonly directoryPrefixes: readonly string[];
    readonly cliNames?: readonly string[];
    readonly macAppNames: readonly string[];
    readonly windowsExecutables: readonly string[];
    readonly linuxExecutables: readonly string[];
  },
): EditorCandidate {
  return {
    id,
    label,
    cliNames: options.cliNames ?? options.directoryPrefixes.map((prefix) => prefix.toLowerCase()),
    macAppNames: options.macAppNames,
    winPaths: [],
    linuxPaths: [],
    jetbrains: {
      directoryPrefixes: options.directoryPrefixes,
      windowsExecutables: options.windowsExecutables,
      linuxExecutables: options.linuxExecutables,
    },
  };
}

/**
 * The editors we know how to find, in the order the menu offers them.
 *
 * Labels are product names on purpose: they are the same in every locale.
 */
const EDITOR_CANDIDATES: readonly EditorCandidate[] = [
  {
    id: "vscode",
    label: "VS Code",
    cliNames: ["code"],
    macAppNames: ["Visual Studio Code"],
    winPaths: [
      "{LOCALAPPDATA}\\Programs\\Microsoft VS Code\\Code.exe",
      "{ProgramFiles}\\Microsoft VS Code\\Code.exe",
      "{ProgramW6432}\\Microsoft VS Code\\Code.exe",
      "{ProgramFiles(x86)}\\Microsoft VS Code\\Code.exe",
    ],
    linuxPaths: [
      "/usr/share/code/code",
      "/usr/bin/code",
      "/snap/bin/code",
      "/var/lib/flatpak/exports/bin/com.visualstudio.code",
      "{HOME}/.local/bin/code",
    ],
  },
  {
    id: "vscode-insiders",
    label: "VS Code Insiders",
    cliNames: ["code-insiders"],
    macAppNames: ["Visual Studio Code - Insiders"],
    winPaths: [
      "{LOCALAPPDATA}\\Programs\\Microsoft VS Code Insiders\\Code - Insiders.exe",
      "{ProgramFiles}\\Microsoft VS Code Insiders\\Code - Insiders.exe",
      "{ProgramW6432}\\Microsoft VS Code Insiders\\Code - Insiders.exe",
    ],
    linuxPaths: [
      "/usr/share/code-insiders/code-insiders",
      "/usr/bin/code-insiders",
      "/snap/bin/code-insiders",
      "{HOME}/.local/bin/code-insiders",
    ],
  },
  {
    id: "trae",
    label: "Trae",
    cliNames: ["trae", "trae-cn"],
    macAppNames: ["Trae", "Trae CN"],
    winPaths: [
      "{LOCALAPPDATA}\\Programs\\Trae\\Trae.exe",
      "{LOCALAPPDATA}\\Programs\\Trae CN\\Trae CN.exe",
      "{ProgramFiles}\\Trae\\Trae.exe",
    ],
    linuxPaths: ["/opt/trae/trae", "{HOME}/.local/bin/trae"],
  },
  {
    id: "cursor",
    label: "Cursor",
    cliNames: ["cursor"],
    macAppNames: ["Cursor"],
    winPaths: [
      "{LOCALAPPDATA}\\Programs\\cursor\\Cursor.exe",
      "{LOCALAPPDATA}\\Programs\\Cursor\\Cursor.exe",
      "{ProgramFiles}\\cursor\\Cursor.exe",
    ],
    linuxPaths: [
      "/usr/bin/cursor",
      "/usr/share/cursor/cursor",
      "/opt/cursor/cursor",
      "{HOME}/.local/bin/cursor",
    ],
  },
  {
    id: "windsurf",
    label: "Windsurf",
    cliNames: ["windsurf"],
    macAppNames: ["Windsurf"],
    winPaths: [
      "{LOCALAPPDATA}\\Programs\\Windsurf\\Windsurf.exe",
      "{ProgramFiles}\\Windsurf\\Windsurf.exe",
    ],
    linuxPaths: ["/usr/bin/windsurf", "{HOME}/.local/bin/windsurf"],
  },
  {
    id: "zed",
    label: "Zed",
    cliNames: ["zed"],
    macAppNames: ["Zed"],
    winPaths: ["{LOCALAPPDATA}\\Programs\\Zed\\Zed.exe", "{ProgramFiles}\\Zed\\Zed.exe"],
    linuxPaths: ["/usr/bin/zed", "/usr/local/bin/zed", "{HOME}/.local/bin/zed"],
  },
  {
    id: "sublime-text",
    label: "Sublime Text",
    cliNames: ["subl"],
    macAppNames: ["Sublime Text", "Sublime Text 3", "Sublime Text 2"],
    winPaths: [
      "{ProgramFiles}\\Sublime Text\\subl.exe",
      "{ProgramFiles}\\Sublime Text 3\\subl.exe",
      "{ProgramFiles(x86)}\\Sublime Text\\subl.exe",
    ],
    linuxPaths: ["/opt/sublime_text/sublime_text", "/usr/bin/subl"],
  },
  jetbrainsCandidate("intellij-idea", "IntelliJ IDEA", {
    directoryPrefixes: ["IntelliJ IDEA"],
    cliNames: ["idea"],
    macAppNames: [
      "IntelliJ IDEA",
      "IntelliJ IDEA CE",
      "IntelliJ IDEA Ultimate",
      "IntelliJ IDEA Community Edition",
    ],
    windowsExecutables: ["idea64.exe"],
    linuxExecutables: ["idea.sh"],
  }),
  jetbrainsCandidate("pycharm", "PyCharm", {
    directoryPrefixes: ["PyCharm"],
    cliNames: ["pycharm"],
    macAppNames: ["PyCharm", "PyCharm CE", "PyCharm Professional", "PyCharm Community Edition"],
    windowsExecutables: ["pycharm64.exe"],
    linuxExecutables: ["pycharm.sh"],
  }),
  jetbrainsCandidate("webstorm", "WebStorm", {
    directoryPrefixes: ["WebStorm"],
    cliNames: ["webstorm"],
    macAppNames: ["WebStorm"],
    windowsExecutables: ["webstorm64.exe"],
    linuxExecutables: ["webstorm.sh"],
  }),
  jetbrainsCandidate("goland", "GoLand", {
    directoryPrefixes: ["GoLand"],
    cliNames: ["goland"],
    macAppNames: ["GoLand"],
    windowsExecutables: ["goland64.exe"],
    linuxExecutables: ["goland.sh"],
  }),
  jetbrainsCandidate("clion", "CLion", {
    directoryPrefixes: ["CLion"],
    cliNames: ["clion"],
    macAppNames: ["CLion"],
    windowsExecutables: ["clion64.exe"],
    linuxExecutables: ["clion.sh"],
  }),
  jetbrainsCandidate("phpstorm", "PhpStorm", {
    directoryPrefixes: ["PhpStorm"],
    cliNames: ["phpstorm"],
    macAppNames: ["PhpStorm"],
    windowsExecutables: ["phpstorm64.exe"],
    linuxExecutables: ["phpstorm.sh"],
  }),
  jetbrainsCandidate("rubymine", "RubyMine", {
    directoryPrefixes: ["RubyMine"],
    cliNames: ["rubymine"],
    macAppNames: ["RubyMine"],
    windowsExecutables: ["rubymine64.exe"],
    linuxExecutables: ["rubymine.sh"],
  }),
  jetbrainsCandidate("rider", "Rider", {
    directoryPrefixes: ["Rider"],
    cliNames: ["rider"],
    macAppNames: ["Rider"],
    windowsExecutables: ["rider64.exe"],
    linuxExecutables: ["rider.sh"],
  }),
  jetbrainsCandidate("datagrip", "DataGrip", {
    directoryPrefixes: ["DataGrip"],
    cliNames: ["datagrip"],
    macAppNames: ["DataGrip"],
    windowsExecutables: ["datagrip64.exe"],
    linuxExecutables: ["datagrip.sh"],
  }),
  jetbrainsCandidate("android-studio", "Android Studio", {
    directoryPrefixes: ["Android Studio"],
    cliNames: ["studio"],
    macAppNames: ["Android Studio"],
    windowsExecutables: ["studio64.exe"],
    linuxExecutables: ["studio.sh"],
  }),
];

export const defaultEditorProbeFs: EditorProbeFs = {
  readDirectory: async (directory) => {
    try {
      const entries = await readdir(directory, { withFileTypes: true });
      return entries.map((entry) => ({
        name: entry.name,
        isDirectory: entry.isDirectory(),
        isSymbolicLink: entry.isSymbolicLink(),
      }));
    } catch {
      return [];
    }
  },
  isFile: async (candidate) => {
    try {
      return (await stat(candidate)).isFile();
    } catch {
      return false;
    }
  },
};

interface DetectEnvironment {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
}

interface DetectionContext extends DetectEnvironment {
  readonly platform: NodeJS.Platform;
  readonly fs: EditorProbeFs;
  /** Joined with the *simulated* platform's rules, not the host's. */
  readonly path: typeof path.posix;
}

/** Expands `{HOME}` / `{LOCALAPPDATA}` / … templates; unknown tokens stay literal. */
function expandTemplate(template: string, context: DetectEnvironment): string {
  return template.replace(/\{([^}]+)\}/g, (match: string, token: string): string => {
    if (token === "HOME") {
      return context.homeDir;
    }
    return context.env[token] ?? match;
  });
}

/** Directories we can descend into: real directories and linked app bundles. */
function isTraversableDirectory(entry: EditorProbeDirectoryEntry): boolean {
  return entry.isDirectory || entry.isSymbolicLink === true;
}

export interface DetectAvailableEditorsOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly probeFs?: EditorProbeFs;
}

/**
 * Probes every candidate and returns the ones that exist on this machine, in
 * catalog order. Safe to call repeatedly — the caller decides what to cache.
 */
export async function detectAvailableEditors(
  options: DetectAvailableEditorsOptions = {},
): Promise<readonly DetectedEditor[]> {
  const context: DetectionContext = {
    platform: options.platform ?? process.platform,
    env: options.env ?? process.env,
    homeDir: options.homeDir ?? os.homedir(),
    fs: options.probeFs ?? defaultEditorProbeFs,
    path: platformPath(options.platform ?? process.platform),
  };

  const detected: DetectedEditor[] = [];
  for (const candidate of EDITOR_CANDIDATES) {
    const command = await resolveCandidate(candidate, context);
    if (command) {
      detected.push({ id: candidate.id, label: candidate.label, command });
    }
  }
  return detected;
}

async function resolveCandidate(
  candidate: EditorCandidate,
  context: DetectionContext,
): Promise<string | undefined> {
  if (context.platform === "darwin") {
    const app = await resolveMacApp(candidate, context);
    return app ?? resolveOnPath(candidate.cliNames, context);
  }

  if (context.platform === "win32") {
    const installed = await resolveFirstFile(candidate.winPaths, context);
    if (installed) {
      return installed;
    }
    const jetbrains = await resolveJetBrainsInstall(candidate, context);
    return jetbrains ?? resolveOnPath(candidate.cliNames, context);
  }

  const installed =
    (await resolveJetBrainsInstall(candidate, context)) ??
    (await resolveFirstFile(candidate.linuxPaths, context));
  return installed ?? resolveOnPath(candidate.cliNames, context);
}

async function resolveMacApp(
  candidate: EditorCandidate,
  context: DetectionContext,
): Promise<string | undefined> {
  if (candidate.macAppNames.length === 0) {
    return undefined;
  }
  for (const template of MAC_APP_DIRECTORIES) {
    const directory = expandTemplate(template, context);
    for (const entry of await context.fs.readDirectory(directory)) {
      if (!isTraversableDirectory(entry) || !entry.name.endsWith(APP_BUNDLE_SUFFIX)) {
        continue;
      }
      const bundleName = entry.name.slice(0, -APP_BUNDLE_SUFFIX.length);
      if (candidate.macAppNames.includes(bundleName)) {
        return context.path.join(directory, entry.name);
      }
    }
  }
  return undefined;
}

async function resolveFirstFile(
  templates: readonly string[],
  context: DetectionContext,
): Promise<string | undefined> {
  for (const template of templates) {
    const candidate = expandTemplate(template, context);
    if (await context.fs.isFile(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

async function resolveJetBrainsInstall(
  candidate: EditorCandidate,
  context: DetectionContext,
): Promise<string | undefined> {
  const jetbrains = candidate.jetbrains;
  if (!jetbrains) {
    return undefined;
  }

  const roots = context.platform === "win32" ? WINDOWS_JETBRAINS_ROOTS : LINUX_JETBRAINS_ROOTS;
  const executables =
    context.platform === "win32" ? jetbrains.windowsExecutables : jetbrains.linuxExecutables;

  for (const template of roots) {
    const root = expandTemplate(template, context);
    for (const entry of await context.fs.readDirectory(root)) {
      if (!isTraversableDirectory(entry)) {
        continue;
      }
      if (!jetbrains.directoryPrefixes.some((prefix) => entry.name.startsWith(prefix))) {
        continue;
      }
      const match = await findFileUnder(
        context.path.join(root, entry.name),
        executables,
        context,
        JETBRAINS_SEARCH_DEPTH,
      );
      if (match) {
        return match;
      }
    }
  }
  return undefined;
}

async function findFileUnder(
  directory: string,
  executableNames: readonly string[],
  context: DetectionContext,
  depth: number,
): Promise<string | undefined> {
  for (const name of executableNames) {
    const candidate = context.path.join(directory, name);
    if (await context.fs.isFile(candidate)) {
      return candidate;
    }
  }
  if (depth <= 0) {
    return undefined;
  }
  for (const entry of await context.fs.readDirectory(directory)) {
    if (!isTraversableDirectory(entry)) {
      continue;
    }
    const match = await findFileUnder(
      context.path.join(directory, entry.name),
      executableNames,
      context,
      depth - 1,
    );
    if (match) {
      return match;
    }
  }
  return undefined;
}

async function resolveOnPath(
  names: readonly string[],
  context: DetectionContext,
): Promise<string | undefined> {
  if (names.length === 0) {
    return undefined;
  }
  const directories = (context.env.PATH ?? context.env.Path ?? "")
    .split(pathListSeparator(context.platform))
    .filter(Boolean);
  const extensions = context.platform === "win32" ? windowsExecutableExtensions(context.env) : [""];

  // Windows walks PATH directory by directory, but a `.bat`/`.cmd` shim cannot be
  // spawned directly (Node throws EINVAL), so real executables win even when a
  // shim sits earlier on the PATH.
  const extensionGroups =
    context.platform === "win32" ? splitWindowsExtensions(extensions) : [extensions];

  for (const extensionGroup of extensionGroups) {
    for (const directory of directories) {
      for (const name of names) {
        for (const extension of extensionGroup) {
          const candidate = context.path.join(directory, `${name}${extension}`);
          if (await context.fs.isFile(candidate)) {
            return candidate;
          }
        }
      }
    }
  }
  return undefined;
}

/** Native executables first, then the batch shims that need `cmd.exe` to run. */
function splitWindowsExtensions(extensions: readonly string[]): readonly (readonly string[])[] {
  const native = extensions.filter((extension) => !isWindowsBatchExtension(extension));
  const batch = extensions.filter(isWindowsBatchExtension);
  return batch.length > 0 ? [native, batch] : [native];
}

function isWindowsBatchExtension(extension: string): boolean {
  return extension === ".bat" || extension === ".cmd";
}

/** The simulated platform decides how paths are joined, not the host running the probe. */
function platformPath(platform: NodeJS.Platform): typeof path.posix {
  return platform === "win32" ? path.win32 : path.posix;
}

/** `path.delimiter` follows the *host*, which breaks simulated-platform detection. */
function pathListSeparator(platform: NodeJS.Platform): string {
  return platform === "win32" ? ";" : ":";
}

function windowsExecutableExtensions(env: NodeJS.ProcessEnv): readonly string[] {
  const pathext = env.PATHEXT?.trim() || ".COM;.EXE;.BAT;.CMD";
  return pathext
    .split(";")
    .filter(Boolean)
    .map((extension) => extension.toLowerCase());
}

export interface EditorLaunchCommand {
  readonly command: string;
  readonly args: readonly string[];
  /**
   * Set when `args` is an already-quoted command line for `cmd.exe`; without it
   * Node re-quotes (and mangles) the paths that contain spaces.
   */
  readonly windowsVerbatimArguments?: boolean;
}

/** `bin\code.cmd` style shims: real files, but not runnable without a shell. */
function isWindowsBatchScript(command: string): boolean {
  return isWindowsBatchExtension(path.extname(command).toLowerCase());
}

/** cmd.exe quoting: wrap every part, and escape embedded quotes by doubling. */
function quoteWindowsCommandLine(parts: readonly string[]): string {
  return parts.map((part) => `"${part.replaceAll('"', '""')}"`).join(" ");
}

/**
 * macOS app bundles go through `open -a`, Windows batch shims through `cmd.exe`
 * (Node refuses to spawn `.bat`/`.cmd` itself and fails with EINVAL), and every
 * real executable simply receives the folder as its argument.
 */
export function buildEditorLaunch(
  editor: DetectedEditor,
  folderPath: string,
): EditorLaunchCommand {
  if (editor.command.endsWith(APP_BUNDLE_SUFFIX)) {
    return { command: "open", args: ["-a", editor.command, folderPath] };
  }
  if (isWindowsBatchScript(editor.command)) {
    return {
      command: process.env.ComSpec?.trim() || "cmd.exe",
      // `/d` skips AutoRun, `/s` makes cmd strip the outer pair of quotes.
      args: ["/d", "/s", "/c", `"${quoteWindowsCommandLine([editor.command, folderPath])}"`],
      windowsVerbatimArguments: true,
    };
  }
  return { command: editor.command, args: [folderPath] };
}

async function spawnDetached(launch: EditorLaunchCommand): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(launch.command, [...launch.args], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    child.once("error", (error: Error) => {
      reject(error);
    });
    child.once("spawn", () => {
      // Detach so quitting pi-gui never kills the editor we just opened.
      child.unref();
      resolve();
    });
  });
}

function parseTestEditors(raw: string | undefined): readonly EditorDescriptor[] | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) {
    return undefined;
  }

  const editors: EditorDescriptor[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const { id, label } = entry as { readonly id?: unknown; readonly label?: unknown };
    if (typeof id === "string" && typeof label === "string") {
      editors.push({ id, label });
    }
  }
  return editors;
}

export function createFolderOpenService(options: FolderOpenServiceOptions): FolderOpenService {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? os.homedir();
  const probeFs = options.probeFs ?? defaultEditorProbeFs;
  const spawnEditor = options.spawnEditor ?? spawnDetached;
  const launchLogPath = env[TEST_LAUNCH_LOG_ENV]?.trim() || undefined;

  // Read on every probe, not once: a test can point the stub at a different
  // catalog and then ask for a refresh, the same way a real machine changes.
  const stubEditors = (): readonly EditorDescriptor[] | undefined =>
    parseTestEditors(env[TEST_EDITORS_ENV]);

  const detect = async (): Promise<readonly DetectedEditor[]> => {
    const stub = stubEditors();
    if (stub) {
      return stub.map((editor) => ({ ...editor, command: `stub-editor:${editor.id}` }));
    }
    return detectAvailableEditors({ platform, env, homeDir, probeFs });
  };

  let cached: Promise<readonly DetectedEditor[]> | undefined;

  return {
    list: async (force = false) => {
      if (force || !cached) {
        cached = detect().catch((error: unknown) => {
          // Never cache a failure: the next menu open (or refresh) retries.
          cached = undefined;
          throw error;
        });
      }
      // Only the stable id/label cross the IPC boundary; install paths stay in main.
      return (await cached).map(({ id, label }) => ({ id, label }));
    },
    open: async (editorId, folderPath) => {
      if (launchLogPath) {
        // Test seam: record the launch so specs can assert without a real editor.
        await appendFile(launchLogPath, `${JSON.stringify({ editorId, folderPath })}\n`, "utf8");
        return;
      }
      if (stubEditors()) {
        // Stub editors only drive the menu; test mode must never touch the OS,
        // so neither the stub nor the file-manager entry launches anything here.
        return;
      }
      if (editorId === FILE_MANAGER_OPEN_ID) {
        await options.openInFileManager(folderPath);
        return;
      }

      const editors = await (cached ?? (cached = detect()));
      const editor = editors.find((entry) => entry.id === editorId);
      if (!editor) {
        throw new Error(`Unknown editor: ${editorId}`);
      }
      const launch = buildEditorLaunch(editor, folderPath);
      await spawnEditor(launch).catch((error: unknown) => {
        // Name the executable that failed: "spawn EINVAL" alone says nothing.
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Could not launch ${editor.label} (${editor.command}): ${message}`);
      });
    },
  };
}
