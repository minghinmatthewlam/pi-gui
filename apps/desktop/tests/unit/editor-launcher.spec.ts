import { expect, test } from "@playwright/test";
import {
  buildEditorLaunch,
  createFolderOpenService,
  detectAvailableEditors,
  type DetectedEditor,
  type EditorProbeDirectoryEntry,
  type EditorProbeFs,
} from "../../electron/editor-launcher";

/**
 * A directory listing is written as a tree: entries ending in `/` are
 * directories, everything else is a file. Paths are compared with `/` so the
 * spec gives the same answer on every host.
 */
function fakeProbeFs(tree: Readonly<Record<string, readonly string[]>>): EditorProbeFs {
  const normalize = (value: string) =>
    value.replaceAll("\\", "/").replace(/\/{2,}/g, "/").replace(/\/$/, "");
  const directories = new Map<string, EditorProbeDirectoryEntry[]>();
  const files = new Set<string>();

  for (const [directory, children] of Object.entries(tree)) {
    const parent = normalize(directory);
    directories.set(
      parent,
      children.map((child) => {
        const isDirectory = child.endsWith("/");
        const name = isDirectory ? child.slice(0, -1) : child;
        if (!isDirectory) {
          files.add(`${parent}/${name}`);
        }
        return { name, isDirectory };
      }),
    );
  }

  return {
    readDirectory: async (directory) => directories.get(normalize(directory)) ?? [],
    isFile: async (candidate) => files.has(normalize(candidate)),
  };
}

function editorById(editors: readonly DetectedEditor[], id: string): DetectedEditor {
  const editor = editors.find((entry) => entry.id === id);
  if (!editor) {
    throw new Error(`Expected to detect ${id}, got ${editors.map((entry) => entry.id).join(", ")}`);
  }
  return editor;
}

test("detects macOS app bundles in catalog order and opens them with `open -a`", async () => {
  const probeFs = fakeProbeFs({
    "/Applications": ["Visual Studio Code.app/", "Trae.app/", "Safari.app/"],
    "/Users/dev/Applications": ["Zed.app/"],
  });

  const editors = await detectAvailableEditors({
    platform: "darwin",
    env: {},
    homeDir: "/Users/dev",
    probeFs,
  });

  expect(editors.map((entry) => entry.id)).toEqual(["vscode", "trae", "zed"]);
  expect(editorById(editors, "vscode").label).toBe("VS Code");
  expect(editorById(editors, "trae").command).toBe("/Applications/Trae.app");
  expect(buildEditorLaunch(editorById(editors, "trae"), "/repo")).toEqual({
    command: "open",
    args: ["-a", "/Applications/Trae.app", "/repo"],
  });
});

test("finds Windows installs, JetBrains Toolbox apps and PATH shims", async () => {
  const probeFs = fakeProbeFs({
    "C:\\Users\\dev\\AppData\\Local\\Programs\\Microsoft VS Code": ["Code.exe"],
    "C:\\Program Files\\JetBrains": ["IntelliJ IDEA 2024.1/"],
    "C:\\Program Files\\JetBrains\\IntelliJ IDEA 2024.1": ["bin/"],
    "C:\\Program Files\\JetBrains\\IntelliJ IDEA 2024.1\\bin": ["idea64.exe"],
    "C:\\Users\\dev\\AppData\\Local\\JetBrains\\Toolbox\\apps": ["WebStorm/"],
    "C:\\Users\\dev\\AppData\\Local\\JetBrains\\Toolbox\\apps\\WebStorm": ["ch-0/"],
    "C:\\Users\\dev\\AppData\\Local\\JetBrains\\Toolbox\\apps\\WebStorm\\ch-0": ["243.1/"],
    "C:\\Users\\dev\\AppData\\Local\\JetBrains\\Toolbox\\apps\\WebStorm\\ch-0\\243.1": ["bin/"],
    "C:\\Users\\dev\\AppData\\Local\\JetBrains\\Toolbox\\apps\\WebStorm\\ch-0\\243.1\\bin": [
      "webstorm64.exe",
    ],
    "C:\\Tools\\zed": ["zed.exe"],
  });

  const editors = await detectAvailableEditors({
    platform: "win32",
    env: {
      LOCALAPPDATA: "C:\\Users\\dev\\AppData\\Local",
      ProgramFiles: "C:\\Program Files",
      PATH: "C:\\Windows\\System32;C:\\Tools\\zed",
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
    },
    homeDir: "C:\\Users\\dev",
    probeFs,
  });

  expect(editors.map((entry) => entry.id)).toEqual(["vscode", "zed", "intellij-idea", "webstorm"]);
  expect(editorById(editors, "vscode").command).toBe(
    "C:\\Users\\dev\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe",
  );
  expect(editorById(editors, "intellij-idea").command).toBe(
    "C:\\Program Files\\JetBrains\\IntelliJ IDEA 2024.1\\bin\\idea64.exe",
  );
  expect(editorById(editors, "webstorm").command).toBe(
    "C:\\Users\\dev\\AppData\\Local\\JetBrains\\Toolbox\\apps\\WebStorm\\ch-0\\243.1\\bin\\webstorm64.exe",
  );
  expect(editorById(editors, "zed").command).toBe("C:\\Tools\\zed\\zed.exe");
  expect(buildEditorLaunch(editorById(editors, "zed"), "D:\\repo")).toEqual({
    command: "C:\\Tools\\zed\\zed.exe",
    args: ["D:\\repo"],
  });
});

test("finds Linux packages and JetBrains Toolbox installs", async () => {
  const probeFs = fakeProbeFs({
    "/usr/share/code": ["code"],
    "/home/dev/.local/share/JetBrains/Toolbox/apps": ["WebStorm/"],
    "/home/dev/.local/share/JetBrains/Toolbox/apps/WebStorm": ["ch-0/"],
    "/home/dev/.local/share/JetBrains/Toolbox/apps/WebStorm/ch-0": ["243.1/"],
    "/home/dev/.local/share/JetBrains/Toolbox/apps/WebStorm/ch-0/243.1": ["bin/"],
    "/home/dev/.local/share/JetBrains/Toolbox/apps/WebStorm/ch-0/243.1/bin": ["webstorm.sh"],
  });

  const editors = await detectAvailableEditors({
    platform: "linux",
    env: { PATH: "/usr/local/bin:/usr/bin" },
    homeDir: "/home/dev",
    probeFs,
  });

  expect(editors.map((entry) => entry.id)).toEqual(["vscode", "webstorm"]);
  expect(editorById(editors, "vscode").command).toBe("/usr/share/code/code");
  expect(buildEditorLaunch(editorById(editors, "webstorm"), "/repo")).toEqual({
    command:
      "/home/dev/.local/share/JetBrains/Toolbox/apps/WebStorm/ch-0/243.1/bin/webstorm.sh",
    args: ["/repo"],
  });
});

test("prefers a real executable over a batch shim on the Windows PATH", async () => {
  const env = {
    PATH: "C:\\shims;C:\\tools",
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
  };
  // The shim sits earlier on PATH, but `.cmd` cannot be spawned without a shell.
  const both = await detectAvailableEditors({
    platform: "win32",
    env,
    homeDir: "C:\\Users\\dev",
    probeFs: fakeProbeFs({ "C:\\shims": ["zed.cmd"], "C:\\tools": ["zed.exe"] }),
  });
  expect(editorById(both, "zed").command).toBe("C:\\tools\\zed.exe");

  // With nothing but a shim available it is still used — launch adapts to it.
  const shimOnly = await detectAvailableEditors({
    platform: "win32",
    env,
    homeDir: "C:\\Users\\dev",
    probeFs: fakeProbeFs({ "C:\\shims": ["zed.cmd"] }),
  });
  expect(editorById(shimOnly, "zed").command).toBe("C:\\shims\\zed.cmd");
});

test("runs Windows batch shims through cmd.exe with quoted paths", () => {
  const launch = buildEditorLaunch(
    {
      id: "vscode",
      label: "VS Code",
      command: "C:\\Users\\dev\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd",
    },
    "D:\\my repo\\pi-gui",
  );

  // Node refuses to spawn `.cmd`/`.bat` itself (spawn EINVAL), so cmd.exe gets a
  // pre-quoted command line — `/s` strips the outer pair, keeping spaces intact.
  expect(launch.windowsVerbatimArguments).toBe(true);
  expect(launch.command.toLowerCase()).toMatch(/cmd(\.exe)?$/);
  expect(launch.args).toEqual([
    "/d",
    "/s",
    "/c",
    '"C:\\Users\\dev\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd" "D:\\my repo\\pi-gui"',
  ]);
});

test("caches the probe until a refresh is asked for", async () => {
  const files = new Set<string>(["/usr/share/code/code"]);
  const service = createFolderOpenService({
    openInFileManager: async () => undefined,
    platform: "linux",
    env: { PATH: "/usr/bin" },
    homeDir: "/home/dev",
    probeFs: {
      readDirectory: async () => [],
      isFile: async (candidate) => files.has(candidate),
    },
    spawnEditor: async () => undefined,
  });

  expect((await service.list()).map((entry) => entry.id)).toEqual(["vscode"]);

  // Something new gets installed; the cached catalog does not notice.
  files.add("/usr/bin/zed");
  expect((await service.list()).map((entry) => entry.id)).toEqual(["vscode"]);

  // Forcing a probe is what the menu's re-detect entry does.
  expect((await service.list(true)).map((entry) => entry.id)).toEqual(["vscode", "zed"]);
});

test("does not cache a failed probe", async () => {
  let failing = true;
  const service = createFolderOpenService({
    openInFileManager: async () => undefined,
    platform: "linux",
    env: { PATH: "/usr/bin" },
    homeDir: "/home/dev",
    probeFs: {
      readDirectory: async () => [],
      isFile: async () => {
        if (failing) {
          throw new Error("probe failed");
        }
        return false;
      },
    },
    spawnEditor: async () => undefined,
  });

  await expect(service.list()).rejects.toThrow("probe failed");
  // A rejection must not stick: the next menu open retries.
  failing = false;
  await expect(service.list()).resolves.toEqual([]);
});

test("reports no editors when nothing is installed", async () => {
  const editors = await detectAvailableEditors({
    platform: "linux",
    env: { PATH: "/usr/bin" },
    homeDir: "/home/dev",
    probeFs: fakeProbeFs({}),
  });

  expect(editors).toEqual([]);
});
