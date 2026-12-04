import React from "react";
import { Link } from "react-router-dom";
import { PanelLeftClose, PanelLeftOpen, ShieldCheck } from "lucide-react";
import ShellTab from "./ShellTab";

// Desktop-only (CSS shows it from the desktop breakpoint up); the bottom bar covers smaller screens.
export default function SidebarNav({ tabs, quick, pathname, section, collapsed, onToggle }) {
  return (
    <aside className="app-sidebar" aria-label="Sidebar" data-collapsed={collapsed || undefined} data-testid="app-sidebar">
      <Link to="/job" className="app-sidebar-brand" aria-label="Aegis OS home">
        <ShieldCheck size={22} aria-hidden="true" /><span className="app-tab-label">Aegis OS</span>
      </Link>
      <nav aria-label="Main navigation" className="app-sidebar-nav">
        {tabs.map((tab) => (
          <ShellTab key={tab.route} {...tab} pathname={pathname} section={section} className="app-sidebar-link" iconOnlyTitle={collapsed} />
        ))}
      </nav>
      {quick.length > 0 && (
        <nav aria-label="Quick access" className="app-sidebar-nav">
          <p className="app-sidebar-heading app-tab-label">Quick access</p>
          {quick.map(({ to, label, Icon, id }) => (
            <ShellTab key={to} route={to} id={id} label={label} icon={Icon} pathname={pathname} section={null} className="app-sidebar-link" iconOnlyTitle={collapsed} />
          ))}
        </nav>
      )}
      <button type="button" className="app-sidebar-toggle" onClick={onToggle} aria-expanded={!collapsed} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
        {collapsed ? <PanelLeftOpen size={20} aria-hidden="true" /> : <PanelLeftClose size={20} aria-hidden="true" />}
        <span className="app-tab-label">Collapse</span>
      </button>
    </aside>
  );
}
