import React from "react";
import { Link } from "react-router-dom";

// One tab used by both the bottom bar (phones/tablets) and the sidebar (desktop).
// `aria-current="page"` marks the exact screen; "true" marks the section a deeper screen belongs to.
export default function ShellTab({ route, id, label, icon: Icon, pathname, section, className, iconOnlyTitle }) {
  const here = pathname === route;
  const inSection = !here && section === id;
  return (
    <Link
      to={route} title={iconOnlyTitle ? label : undefined}
      className={`${className}${here || inSection ? " active" : ""}`}
      aria-current={here ? "page" : inSection ? "true" : undefined}
    >
      <Icon size={20} aria-hidden="true" /><span className="app-tab-label">{label}</span>
    </Link>
  );
}
