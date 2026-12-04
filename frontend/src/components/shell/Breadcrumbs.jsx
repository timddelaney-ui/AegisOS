import React from "react";
import { Link } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { breadcrumbsForPath } from "../../config/toolRegistry";

// Job > section > screen. The last crumb is the current screen and is not a link.
export default function Breadcrumbs({ pathname }) {
  const crumbs = breadcrumbsForPath(pathname);
  return (
    <nav aria-label="Breadcrumb" className="app-crumbs">
      <ol>
        {crumbs.map((crumb, index) => (
          <li key={crumb.label}>
            {index > 0 && <ChevronRight size={14} aria-hidden="true" />}
            {crumb.current ? <span aria-current="page">{crumb.label}</span> : <Link to={crumb.to}>{crumb.label}</Link>}
          </li>
        ))}
      </ol>
    </nav>
  );
}
