import type { AppView } from "../../contracts/desktop-state";
import type { SettingsSection } from "../features/settings/settings-view";

type WorkspaceSelection = { id: string; setId: (id: string) => void };

export function createSecondaryNavigation(options: {
  enabled: boolean;
  workspaces: readonly { id: string }[];
  settings: WorkspaceSelection;
  skills: WorkspaceSelection;
  extensions: WorkspaceSelection;
  setSection: (section: SettingsSection) => void;
  openView: (view: AppView) => void;
}) {
  const open = (view: "settings" | "skills" | "extensions", workspaceId?: string) => {
    const selection = options[view];
    const next =
      workspaceId && options.workspaces.some((workspace) => workspace.id === workspaceId)
        ? workspaceId
        : selection.id || options.workspaces[0]?.id || "";
    if (next) selection.setId(next);
    options.openView(view);
  };
  return {
    openSettings: (id?: string, section?: SettingsSection) => {
      if (!options.enabled) return;
      if (section) options.setSection(section);
      open("settings", id);
    },
    openSkills: (id?: string) => open("skills", id),
    openExtensions: (id?: string) => open("extensions", id),
  };
}
