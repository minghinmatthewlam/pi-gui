import { useTranslation } from "../../i18n";
import type { Ref } from "react";
import { SidebarToggleIcon } from "../../ui/icons";

interface SidebarToggleButtonProps {
  readonly collapsed: boolean;
  readonly onToggle: () => void;
  readonly ref?: Ref<HTMLButtonElement>;
}

export function SidebarToggleButton({ collapsed, onToggle, ref }: SidebarToggleButtonProps) {
  const { t } = useTranslation();
  return (
    <div className="sidebar-toggle">
      <button
        aria-label={t("settings.shortcuts.toggleSidebar")}
        aria-pressed={!collapsed}
        className="icon-button sidebar-toggle__button"
        data-testid="sidebar-toggle"
        ref={ref}
        type="button"
        onClick={onToggle}
      >
        <SidebarToggleIcon />
      </button>
    </div>
  );
}
