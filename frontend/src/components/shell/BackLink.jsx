import React from "react";
import { Link } from "react-router-dom";
import { ChevronLeft } from "lucide-react";
import { breadcrumbsForPath } from "../../config/toolRegistry";

// Mobile/tablet "way back": goes to the parent crumb (e.g. Calc, More). Hidden on primary tabs, which have no parent.
export default function BackLink({ pathname }) {
  const crumbs = breadcrumbsForPath(pathname);
  const parent = crumbs.length > 1 ? crumbs[crumbs.length - 2] : null;
  if (!parent) return null;
  return (
    <Link to={parent.to} className="app-back" aria-label={`Back to ${parent.label}`}>
      <ChevronLeft size={18} aria-hidden="true" /><span>{parent.label}</span>
    </Link>
  );
}
