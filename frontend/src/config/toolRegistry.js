import {
  Activity, AlertOctagon, Box, BriefcaseBusiness, Calculator, Calendar, CheckSquare, ClipboardList,
  DollarSign, FileSpreadsheet, FileText, Flame, Gauge, GraduationCap, Layers, Mail, Menu, Package,
  ShieldCheck, UserCog, Users, Wrench, Ticket, MessageSquarePlus, Zap, LayoutDashboard,
  ScanEye, FolderOpen,
} from "lucide-react";
import { canView, planRole } from "../lib/roles";

const allRoles = ["guest", "crew", "supervisor", "management"];
const crewRoles = ["crew", "supervisor", "management"];
const leaders = ["supervisor", "management"];
const allPhases = ["plan", "rig-up", "run", "handover"];
function tool(id, title, route, category, icon, options = {}) {
  return { id, title, route, category, icon, phases: allPhases, roles: allRoles, badge: null, legacyHub: true, ...options };
}
// `section` puts a tool under one of the five primary tabs (default: engineering -> Calc, else More).
// `group: "support"` marks rarely used items that live under More > Settings & support.
export const TOOL_REGISTRY = [
  tool("live-ops", "Live Ops", "/live", "operations", Zap, { feature: "live_ops", aliases: ["/live-ops"], phases: ["rig-up", "run"], badge: "LIVE", required: true, section: "live" }),
  tool("workbook", "Workbook (17 Sheets)", "/app", "engineering", FileSpreadsheet, { feature: "workbooks", legacyHub: false }),
  tool("ctd-calculator", "CT Drilling Calculator", "/ctd-calculator", "engineering", Flame, { feature: "ct_drill_calc", phases: ["plan", "run"] }),
  tool("reels", "String & Reel Manager", "/reels", "engineering", Layers, { feature: "reels_mgmt", phases: ["plan", "rig-up", "handover"] }),
  tool("stress", "Triaxial / Von Mises Egg", "/stress", "engineering", Gauge, { feature: "von_mises", phases: ["plan", "run"] }),
  tool("fatigue", "Reel Fatigue Heatmap", "/fatigue", "engineering", Activity, { feature: "reel_fatigue", phases: ["plan", "run", "handover"] }),
  tool("wellbore", "3D Wellbore Viewer", "/wellbore", "engineering", Box, { view: "calculators", feature: "wellbore_3d", phases: ["plan", "rig-up", "run"] }),
  tool("daq", "DAQ Listeners", "/daq", "operations", Activity, { feature: "daq_ingest", roles: crewRoles, phases: ["rig-up", "run"], section: "live" }),
  tool("equipment", "Equipment & Assets", "/equipment", "operations", Wrench, { feature: "equipment_assets", roles: crewRoles, phases: ["plan", "rig-up", "handover"] }),
  tool("treatment", "Treatment Log / Notes", "/log", "operations", ClipboardList, { feature: "treatment_log", aliases: ["/treatment"], phases: ["rig-up", "run", "handover"], section: "log", view: "treatment_log" }),
  tool("certs", "Crew Certifications", "/certs", "crew", ShieldCheck, { feature: "certifications", roles: crewRoles, phases: ["plan", "rig-up"] }),
  tool("tasks", "Daily Tasks", "/tasks", "crew", CheckSquare, { feature: "daily_tasks", roles: crewRoles }),
  tool("parts-orders", "Parts Orders", "/parts-orders", "crew", Package, { feature: "parts_orders", roles: crewRoles }),
  tool("timecards", "Timecards & Payroll", "/timecards", "crew", DollarSign, { feature: "timecards", roles: crewRoles, phases: ["handover"] }),
  tool("crew-admin", "Crew Admin", "/crew-admin", "crew", UserCog, { feature: "rbac_admin", roles: ["management"], phases: ["plan"] }),
  tool("schedule", "Crew Schedule", "/schedule", "crew", Calendar, { feature: "crew_schedule", roles: crewRoles, phases: ["plan", "handover"] }),
  tool("crew-contacts", "Crew Email Contacts", "/crew-contacts", "crew", Mail, { feature: "crew_contacts", phases: ["plan", "handover"] }),
  tool("team-hub", "Team Hub", "/team", "crew", Users, { feature: "team_mgmt", roles: crewRoles, legacyHub: false }),
  tool("jobs", "Saved Calculations", "/jobs", "engineering", FolderOpen, { feature: "jobs_ledger", roles: crewRoles, legacyHub: false }),
  tool("documents", "Company Documents", "/documents", "resources", FileText, { feature: "documents" }),
  tool("erp-template", "Site-Specific ERP Template", "/erp-template", "resources", AlertOctagon, { feature: "erp_templates", phases: ["plan", "rig-up"] }),
  tool("emergency", "Emergency SOPs", "/sop", "resources", AlertOctagon, { feature: "workbooks", pinned: true, required: true, badge: "SAFETY", view: "sop" }),
  tool("security", "Security & Compliance", "/security", "resources", ShieldCheck, { feature: "security_compliance", roles: crewRoles, group: "support" }),
  tool("manager", "Manager Dashboard", "/manager", "crew", LayoutDashboard, { feature: "manager_dashboard", roles: leaders, legacyHub: false }),
  tool("executive", "Executive Dashboard", "/executive", "operations", LayoutDashboard, { feature: "exec_dashboard", roles: leaders, legacyHub: false }),
  tool("unified-platform", "Unified Aegis Platform", "/unified-platform", "operations", LayoutDashboard, { feature: "fleet_assignments", roles: crewRoles, legacyHub: false }),
  tool("shadow", "Shadow Mode Verification", "/shadow", "engineering", ScanEye, { feature: "shadow_mode", roles: crewRoles, legacyHub: false }),
  tool("handover", "Shift-end Handover", "/job?handover=1", "operations", Mail, { feature: "handover", roles: crewRoles, phases: ["handover"], legacyHub: false, section: "job" }),
  tool("training", "Training Mode", "#training", "resources", GraduationCap, { feature: "training", group: "support" }),
  tool("redeem", "Redeem Access Code", "#redeem", "resources", Ticket, { group: "support" }),
  tool("feedback", "Send Feedback", "#feedback", "resources", MessageSquarePlus, { group: "support" }),
];

// The five top-level destinations, in order. Tabs that are gated by plan or role are hidden for
// users who cannot open them, so a tab never bounces back to the Job screen.
export const PRIMARY_NAV = [
  { id: "job", label: "Job", route: "/job", icon: BriefcaseBusiness },
  { id: "live", label: "Live", route: "/live", icon: Activity, feature: "live_ops", view: "cockpit" },
  { id: "log", label: "Log", route: "/log", icon: ClipboardList, feature: "treatment_log", view: "treatment_log" },
  { id: "calc", label: "Calc", route: "/calc", icon: Calculator },
  { id: "more", label: "More", route: "/more", icon: Menu },
];

// Screens that are not tools (no tile, no customization) but still need a title, section and breadcrumb.
export const PAGE_REGISTRY = [
  { id: "job", title: "Job", route: "/job", section: "job", icon: BriefcaseBusiness, guest: true },
  { id: "calc", title: "Workbook & engineering", route: "/calc", section: "calc", icon: Calculator, guest: true },
  { id: "more", title: "All tools", route: "/more", section: "more", icon: Menu, guest: true },
  { id: "hub", title: "Job", route: "/hub", section: "job", icon: BriefcaseBusiness, guest: true },
  { id: "cockpit", title: "Operator Cockpit", route: "/cockpit", section: "live", icon: Gauge, view: "cockpit" },
  { id: "approvals", title: "Approvals & Docs", route: "/approvals", section: "more", icon: FileText, view: "parts" },
  { id: "admin-feedback", title: "Feedback inbox", route: "/admin/feedback", section: "more", icon: MessageSquarePlus },
  { id: "admin-invites", title: "Invite codes", route: "/admin/invites", section: "more", icon: Ticket },
];
export const TOOL_CATEGORIES = [
  { id: "operations", title: "Rig operations" },
  { id: "engineering", title: "Engineering & calculations" },
  { id: "crew", title: "Crew & planning" },
  { id: "resources", title: "Documents, safety & support" },
];
export const getTool = (id) => TOOL_REGISTRY.find((item) => item.id === id);
// Action routes such as "/job?handover=1" are deep links into a page, not a page of their own.
const isPathRoute = (route) => !route.includes("?") && !route.startsWith("#");
export const toolForPath = (pathname) => TOOL_REGISTRY.find((item) => isPathRoute(item.route) && (
  item.route === pathname || item.aliases?.includes(pathname) || (item.id === "erp-template" && pathname.startsWith("/erp-template/"))));
export const pageForPath = (pathname) => PAGE_REGISTRY.find((page) => page.route === pathname);

const featureVisible = (feature, { canAccess = () => true, hidesCompletely = () => false } = {}) =>
  !feature || canAccess(feature) || !hidesCompletely(feature);

export function filterTools({ query = "", phase = "all", group = "all", user, hidden = [], canAccess = () => true, hidesCompletely = () => false } = {}) {
  const search = query.trim().toLowerCase();
  const role = planRole(user);
  const hiddenIds = new Set(hidden);
  return TOOL_REGISTRY.filter((item) =>
    item.roles.includes(role) &&
    (group === "all" || (group === "support") === (item.group === "support")) &&
    (!hiddenIds.has(item.id) || item.required) &&
    (phase === "all" || item.phases.includes(phase) || item.pinned) &&
    (!search || `${item.title} ${item.category} ${item.id}`.toLowerCase().includes(search)) &&
    (!item.fleetOnly || user?.effective_plan === "aegis_fleet") &&
    featureVisible(item.feature, { canAccess, hidesCompletely }));
}

/** Top-level tabs this user can actually open, in display order. */
export function visiblePrimaryNav({ user, canAccess, hidesCompletely } = {}) {
  return PRIMARY_NAV.filter((item) => (!item.view || canView(user, item.view)) && featureVisible(item.feature, { canAccess, hidesCompletely }));
}

// Secondary links shown under the header today; the desktop sidebar will reuse the same list.
export const SHELL_LINK_ROUTES = ["/cockpit", "/log", "/wellbore", "/sop", "/approvals"];

/** Shell links this user's role may open (each entry's `view` is checked against the role matrix). */
export function shellLinks(user) {
  return SHELL_LINK_ROUTES.map((route) => {
    const entry = pageForPath(route) || toolForPath(route);
    return entry && (!entry.view || canView(user, entry.view)) ? { to: route, label: entry.title } : null;
  }).filter(Boolean);
}

/** Which primary tab owns a pathname (null for unknown paths). */
export function sectionForPath(pathname) {
  const entry = pageForPath(pathname) || toolForPath(pathname);
  if (!entry) return null;
  return entry.section || (entry.category === "engineering" ? "calc" : "more");
}

export const titleForPath = (pathname) => (pageForPath(pathname) || toolForPath(pathname))?.title || "Aegis OS";

/** Job > section > screen trail for the page header. The last crumb is the current screen. */
export function breadcrumbsForPath(pathname) {
  const home = PRIMARY_NAV[0];
  const section = PRIMARY_NAV.find((item) => item.id === sectionForPath(pathname));
  const entry = pageForPath(pathname) || toolForPath(pathname);
  const trail = [{ label: home.label, to: home.route }];
  if (section && section !== home) trail.push({ label: section.label, to: section.route });
  if (entry && entry.route !== (section || home).route && entry.route !== home.route) trail.push({ label: entry.title, to: pathname });
  const { to, ...current } = trail[trail.length - 1];
  return [...trail.slice(0, -1), { ...current, current: true }];
}

/** Client / guest sessions can only open these (view-only) screens. */
export function isGuestPath(pathname) {
  const entry = pageForPath(pathname) || toolForPath(pathname);
  return Boolean(entry && (entry.guest || entry.roles?.includes("guest")));
}

/** Menu/search entry for a route, from whichever registry owns it. */
export function navItemForRoute(route) {
  const entry = pageForPath(route) || toolForPath(route) || PRIMARY_NAV.find((item) => item.route === route);
  if (!entry) return null;
  return { to: route, label: entry.label || entry.title, Icon: entry.icon, id: entry.id };
}

/** Global search: primary screens first, then tools the user's role and plan allow. */
export function searchRegistry({ query = "", ...access } = {}) {
  const search = query.trim().toLowerCase();
  if (!search) return [];
  const tools = filterTools({ ...access, query }).map((item) => ({ id: item.id, title: item.title, route: item.route, icon: item.icon, kind: item.route.startsWith("#") ? "action" : "tool", badge: item.badge }));
  const toolRoutes = new Set(tools.map((item) => item.route));
  const screens = visiblePrimaryNav(access)
    .filter((item) => `${item.label} ${item.id}`.toLowerCase().includes(search) && !toolRoutes.has(item.route))
    .map((item) => ({ id: `screen:${item.id}`, title: item.label, route: item.route, icon: item.icon, kind: "screen" }));
  return [...screens, ...tools];
}
