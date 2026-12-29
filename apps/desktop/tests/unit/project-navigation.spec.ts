import { expect, test } from "@playwright/test";
import type { PiDesktopApi } from "../../contracts/ipc";
import { createProjectNavigation } from "../../src/app/project-navigation";

test("double-clicking new project chat creates only one session and allows a later new chat", async () => {
  let created = 0;
  const selections: string[] = [];
  const workspace = { id: "workspace", path: "D:/Project", sessions: [] as { id: string }[] };
  const api = {
    getState: async () => ({ workspaces: [workspace] }),
    createSession: async () => {
      const id = `session-${++created}`;
      workspace.sessions.unshift({ id });
      return { workspaces: [workspace] };
    },
    selectSession: async ({ sessionId }: { sessionId: string }) => {
      selections.push(sessionId);
    },
    setActiveView: async () => undefined,
  } as unknown as PiDesktopApi;
  const project = { id: "p", name: "Project", folderPaths: ["D:\\Project"], createdAt: "" };
  const nav = createProjectNavigation(api);
  await Promise.all([nav.openProjectChat(project), nav.openProjectChat(project)]);
  expect(created).toBe(1);
  expect(selections).toEqual(["session-1"]);
  await nav.openProjectChat(project);
  expect(created).toBe(2);
});
