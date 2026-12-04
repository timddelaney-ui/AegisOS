import React from "react";
import { Link2 } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { isGuest, isSupervisorOrHigher } from "../../lib/roles";
import { canOfferCreateLink, openCreateLink } from "../../lib/shareLink";

/** Who gets a Create link entry point. The server still enforces supervisor + crew membership. */
export function useCanCreateLink() {
  const { user } = useAuth();
  return canOfferCreateLink(user, { isSupervisor: isSupervisorOrHigher(user), isGuest: isGuest(user) });
}

const STYLES = {
  primary: "job-primary w-full sm:w-auto sm:px-6 min-h-11 gap-2",
  bar: "app-create-link",
  compact: "inline-flex min-h-11 min-w-11 items-center justify-center rounded border border-white/40 text-white hover:bg-white/10",
  inline: "inline-flex min-h-11 items-center gap-1.5 rounded border border-white/40 px-3 text-sm font-bold text-white hover:bg-white/10",
};

// Every entry point renders this one button, which opens the single CreateLinkPanel mounted in the AppShell.
export default function CreateLinkButton({ variant = "primary", context, label = "Create link", testId = "create-link-btn", className = "", title }) {
  const allowed = useCanCreateLink();
  if (!allowed) return null;
  const compact = variant === "compact";
  return (
    <button
      type="button" data-testid={testId} onClick={() => openCreateLink(context)}
      aria-label={compact ? label : undefined} title={title || (compact ? label : undefined)}
      className={`${STYLES[variant] || STYLES.primary} ${className}`}
    >
      <Link2 className="h-4 w-4" aria-hidden="true" />{!compact && <span>{label}</span>}
    </button>
  );
}
