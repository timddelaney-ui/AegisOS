import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Outlet, Link, useLocation } from "react-router-dom";
import { AlertOctagon } from "lucide-react";
import ErrorBoundary from "./ErrorBoundary";
import RoleViewSwitcher from "./RoleViewSwitcher";
import BetaFeedbackDrawer from "./BetaFeedbackDrawer";
import { tierRole, useRoleView } from "../lib/roles";
import { quickLinks, sectionForPath, titleForPath, visiblePrimaryNav } from "../config/toolRegistry";
import { useTier } from "../context/TierContext";
import { useRig, rigLabel } from "../context/RigContext";
import { AdvisoryStrip } from "./AdvisoryDisclaimer";
import { useActiveJob } from "../context/ActiveJobContext";
import { OperatorTelemetryProvider } from "../context/OperatorTelemetryContext";
import { useAuth } from "../context/AuthContext";
import FieldToolsBar from "./FieldToolsBar";
import BackLink from "./shell/BackLink";
import Breadcrumbs from "./shell/Breadcrumbs";
import GlobalSearch from "./shell/GlobalSearch";
import ShellTab from "./shell/ShellTab";
import ShortcutsDialog from "./shell/ShortcutsDialog";
import CreateLinkPanel from "./links/CreateLinkPanel";
import CreateLinkButton, { useCanCreateLink } from "./links/CreateLinkButton";
import { openCreateLink } from "../lib/shareLink";
import SidebarNav from "./shell/SidebarNav";
import UserMenu from "./shell/UserMenu";
import { useShellShortcuts } from "./shell/useShellShortcuts";

const SIDEBAR_KEY = "aegis_sidebar_collapsed";
const readCollapsed = () => { try { return localStorage.getItem(SIDEBAR_KEY) === "1"; } catch { return false; } };

// One layout for every screen size. CSS (App.css, breakpoints from config/breakpoints.json) decides what shows:
// phones/tablets get the compact header + bottom tabs, desktop gets the sidebar, breadcrumbs and search.
// Navigation, tier and sidebar state live here, outside OperatorTelemetryProvider, so live gauges never re-render for them.
export default function AppShell() {
  useRoleView();
  const { rigId } = useRig();
  const job = useActiveJob();
  const { user, offlineWorkspace } = useAuth();
  const { canAccess, hidesCompletely } = useTier();
  const { pathname } = useLocation();
  const role = tierRole(user);
  const tabs = visiblePrimaryNav({ user, canAccess, hidesCompletely });
  const quick = quickLinks({ user, canAccess, hidesCompletely });
  const section = sectionForPath(pathname);
  const mainRef = useRef(null);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [helpOpen, setHelpOpen] = useState(false);
  const openHelp = useCallback(() => setHelpOpen(true), []);
  const routeKey = tabs.map((tab) => tab.route).join(",");
  const shortcutRoutes = useMemo(() => [...routeKey.split(",").filter(Boolean), "/sop"], [routeKey]);
  const canCreateLink = useCanCreateLink();
  const openLink = useCallback(() => openCreateLink(), []);
  useShellShortcuts({ routes: shortcutRoutes, onHelp: openHelp, onCreateLink: canCreateLink ? openLink : undefined });
  const toggleSidebar = () => setCollapsed((value) => {
    try { localStorage.setItem(SIDEBAR_KEY, value ? "0" : "1"); } catch { /* storage unavailable */ }
    return !value;
  });
  const pageTitle = titleForPath(pathname);
  useEffect(() => { document.title = `${pageTitle} · Aegis OS`; }, [pageTitle]);
  return (
    <div className="job-shell" data-testid="app-shell" data-sidebar={collapsed ? "collapsed" : "expanded"}>
      <a href="#main-content" className="skip-link" onClick={(event) => { event.preventDefault(); mainRef.current?.focus(); }}>Skip to main content</a>
      <SidebarNav tabs={tabs} quick={quick} pathname={pathname} section={section} collapsed={collapsed} onToggle={toggleSidebar} />
      <div className="app-main-col">
        <header className="job-shell-header app-topbar">
          <Link to="/job" className="job-brand app-brand-compact">Aegis OS</Link>
          <BackLink pathname={pathname} />
          <Breadcrumbs pathname={pathname} />
          <GlobalSearch />
          <select aria-label="Active job" className="job-switcher" value={job.jobId} onChange={(event) => event.target.value === "new" ? job.createJob() : job.selectJob(event.target.value)}>
            {job.jobs.map((item, index) => <option key={item.jobId} value={item.jobId}>{item.well.name || `Job ${index + 1}`} / Run {item.runNumber}</option>)}
            <option value="new">New job</option>
          </select>
          <span className="job-rig-badge app-rig-desktop">{rigLabel(rigId)}</span>
          <Link to="/sop" className="job-sop"><AlertOctagon size={18} aria-hidden="true" /> <span className="lg:hidden"><span className="sr-only">Emergency </span>SOP</span><span className="hidden lg:inline">Emergency SOPs</span></Link>
          <CreateLinkButton variant="bar" testId="topbar-create-link" />
          <UserMenu onShowShortcuts={openHelp} />
        </header>
        <div className="job-status-row" data-testid="persistent-nav" data-role={role}>
          <span className="job-muted app-page-title"><span className="lg:hidden">{pageTitle}</span>{offlineWorkspace ? <span className="lg:before:content-none before:content-[' · ']">Offline workspace / last verified access</span> : null}</span>
          <span className="job-rig-badge app-rig-mobile">{rigLabel(rigId)}</span>
          <RoleViewSwitcher />
          <FieldToolsBar inline />
        </div>
        <AdvisoryStrip />
        <main id="main-content" ref={mainRef} tabIndex={-1} className="job-shell-content"><OperatorTelemetryProvider><ErrorBoundary name="app-shell-content" resetKey={pathname}><Outlet key={`${job.jobId}:${job.rig}:${job.runNumber}:${role}`} /></ErrorBoundary></OperatorTelemetryProvider></main>
      </div>
      <nav className="job-bottom-nav" aria-label="Main navigation">
        {tabs.map((tab) => <ShellTab key={tab.route} {...tab} pathname={pathname} section={section} className="job-tab" />)}
      </nav>
      <ShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} canCreateLink={canCreateLink} />
      <CreateLinkPanel />
      <BetaFeedbackDrawer />
    </div>
  );
}
