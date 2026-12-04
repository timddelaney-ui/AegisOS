import React from "react";
import { Link } from "react-router-dom";
import { CircleUser, Keyboard, Link2, LogOut, MessageSquarePlus, Ticket, WalletCards } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { useAuth } from "../../context/AuthContext";
import { ROLE_LABEL, planRole } from "../../lib/roles";
import { useCanCreateLink } from "../links/CreateLinkButton";
import { openCreateLink } from "../../lib/shareLink";

// Account menu. Radix provides arrow-key navigation, Escape to close and focus return to the trigger.
export default function UserMenu({ onShowShortcuts }) {
  const { user, logout } = useAuth();
  const role = planRole(user);
  const guest = role === "guest";
  const canCreateLink = useCanCreateLink();
  const fire = (name) => () => document.dispatchEvent(new CustomEvent(name));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="app-user-trigger" aria-label="Account menu" data-testid="user-menu">
          <CircleUser size={22} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuLabel>
          <span className="block font-semibold">{user?.name || "Signed in"}</span>
          {user?.email && <span className="block text-xs font-normal">{user.email}</span>}
          <span className="block text-xs font-normal">{ROLE_LABEL[role] || role}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {canCreateLink && <DropdownMenuItem onSelect={() => openCreateLink()} data-testid="user-menu-create-link"><Link2 size={16} aria-hidden="true" className="mr-2" />Create link</DropdownMenuItem>}
        {!guest && <DropdownMenuItem asChild><Link to="/pricing"><WalletCards size={16} aria-hidden="true" className="mr-2" />Plans &amp; pricing</Link></DropdownMenuItem>}
        {!guest && <DropdownMenuItem onSelect={fire("open-redeem")}><Ticket size={16} aria-hidden="true" className="mr-2" />Redeem access code</DropdownMenuItem>}
        <DropdownMenuItem onSelect={fire("open-feedback")}><MessageSquarePlus size={16} aria-hidden="true" className="mr-2" />Send feedback</DropdownMenuItem>
        <DropdownMenuItem onSelect={onShowShortcuts}><Keyboard size={16} aria-hidden="true" className="mr-2" />Keyboard shortcuts</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={logout}><LogOut size={16} aria-hidden="true" className="mr-2" />Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
