import React, { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { Menu, LogOut, Users, FolderOpen, Sparkles, X, Crown, MessageSquarePlus, ShieldAlert, ShieldCheck, Gift, Ticket, Home, RefreshCw, HelpCircle, GraduationCap } from "lucide-react";
import axios from "axios";
import { useAuth, API, isProUser, isPaidUser } from "../context/AuthContext";
import { useTier } from "../context/TierContext";
import { TIER_SPECS } from "../lib/tiers";
import TierTutorial from "./TierTutorial";
import CoilAegisLogo from "./CoilAegisLogo";
import WelcomeTour, { useWelcomeTour } from "./WelcomeTour";

/**
 * Hard reset the installed PWA: unregister any service worker and nuke caches,
 * then reload. The user comes back on the latest JS/CSS as if freshly installed.
 */
async function hardResetApp() {
  try {
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister().catch(() => {})));
    }
    if (window.caches) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k).catch(() => {})));
    }
  } catch {}
  // Full reload (bypass bfcache)
  window.location.replace(window.location.pathname + "?r=" + Date.now());
}

const AppHeader = () => {
  const { user, logout } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [secStatus, setSecStatus] = useState(null);
  const navigate = useNavigate();
  const isPro = isProUser(user);
  const { open: tourOpen, openTour, closeTour } = useWelcomeTour();
  const [tierTutOpen, setTierTutOpen] = useState(false);
  const { tier, freeTesting } = useTier();
  const isPaid = isPaidUser(user);
  const tierSpec = TIER_SPECS[tier];

  useEffect(() => {
    if (!user) return;
    axios.get(`${API}/admin/whoami`, { withCredentials: true }).then((r) => setIsAdmin(r.data.is_admin)).catch(() => {});
    // Transport-layer / privacy chip in the header — refreshed on login
    // so a tier flip (Personal → Enterprise) immediately surfaces the
    // encrypted/scrubbed state without a page reload.
    axios.get(`${API}/security/status`, { withCredentials: true }).then((r) => setSecStatus(r.data)).catch(() => {});
  }, [user]);

  return (
    <>
      <header
        data-testid="app-header"
        className="bg-[#0D1A24] text-white h-14 flex items-center justify-between px-4 border-b border-black/40 flex-shrink-0 safe-x"
        style={{ boxShadow: "0 1px 0 rgba(255,107,26,0.25)" }}
      >
        <button
          data-testid="brand-home"
          onClick={() => navigate("/hub")}
          className="flex items-center gap-2 min-w-0 hover:opacity-90 transition-opacity"
          aria-label="CoilAegis home"
        >
          <CoilAegisLogo size={26} variant="full" tone="light" />
          {isPro && isPaid && (
            <span className="ml-1 text-[9px] bg-[#FF6B1A] text-[#0D1A24] px-1.5 py-[2px] rounded font-bold flex items-center gap-0.5 flex-shrink-0">
              <Crown className="w-2.5 h-2.5" strokeWidth={3} /> PRO
            </span>
          )}
          {isPro && !isPaid && freeTesting && (
            <span data-testid="free-testing-badge" className="ml-1 text-[9px] bg-[#14532D] text-white px-1.5 py-[2px] rounded font-bold flex-shrink-0">FREE TESTING</span>
          )}
          {secStatus?.beta_unlock && tier !== "fleet" && (
            <span
              data-testid="header-demo-chip"
              onClick={(e) => { e.stopPropagation(); navigate("/pricing"); }}
              title={`You're in the Field Pilot environment. Your current tier is ${tierSpec?.label || tier}.`}
              className="ml-1 text-[9px] px-1.5 py-[2px] rounded font-bold flex items-center gap-0.5 flex-shrink-0 cursor-pointer bg-gradient-to-r from-amber-400 to-yellow-300 text-black hover:brightness-110"
            >
              <Sparkles className="w-2.5 h-2.5" strokeWidth={3} /> FIELD PILOT
            </span>
          )}
          {secStatus?.tls_version && (
            <span
              data-testid="header-tls-chip"
              onClick={(e) => { e.stopPropagation(); navigate("/security"); }}
              title={`${secStatus.tls_version}${secStatus.data_region ? ` · ${secStatus.data_region}` : ""}${secStatus.team_isolated ? " · team-isolated" : ""}${secStatus.secure_mode_active ? " · secure mode on" : ""}`}
              className={`ml-1 text-[9px] px-1.5 py-[2px] rounded font-bold flex items-center gap-0.5 flex-shrink-0 cursor-pointer transition-colors ${
                secStatus.secure_mode_active
                  ? "bg-emerald-500 text-black"
                  : "bg-white/10 text-emerald-300 hover:bg-white/15"
              }`}
            >
              <ShieldCheck className="w-2.5 h-2.5" strokeWidth={3} /> {secStatus.secure_mode_active ? "SECURE" : "TLS 1.3"}
            </span>
          )}
        </button>
        <div className="flex items-center gap-1">
          <button
            data-testid="header-help-btn"
            onClick={openTour}
            className="p-2 hover:bg-white/10 rounded tap-44 text-white/70 hover:text-white"
            aria-label="Open tutorial"
            title="Replay welcome tour"
          >
            <HelpCircle className="w-5 h-5" />
          </button>
          <button onClick={() => setMenuOpen(true)} data-testid="menu-open" className="p-2 hover:bg-white/10 rounded tap-44" aria-label="Open menu">
            <Menu className="w-5 h-5" />
          </button>
        </div>
      </header>

      {menuOpen && (
        <div className="fixed inset-0 bg-black/60 z-50" onClick={() => setMenuOpen(false)}>
          <div className="absolute top-0 right-0 w-72 h-full bg-[#111827] text-white shadow-2xl border-l border-white/10" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 py-3 bg-[#0D1A24] border-b border-white/10">
              <CoilAegisLogo size={20} variant="full" tone="light" />
              <button onClick={() => setMenuOpen(false)} className="p-1 hover:bg-white/10 rounded"><X className="w-5 h-5" /></button>
            </div>
            {user && (
              <div className="p-4 border-b border-white/10 flex items-center gap-3">
                {user.picture
                  ? <img src={user.picture} alt="" className="w-10 h-10 rounded-full ring-2 ring-[#FF6B1A]/60" />
                  : <div className="w-10 h-10 rounded-full bg-white/10 flex items-center justify-center text-sm font-bold">{user.name?.charAt(0)}</div>}
                <div className="min-w-0">
                  <p className="text-sm font-semibold truncate">{user.name}</p>
                  <p className="text-[11px] text-white/60 truncate">{user.email}</p>
                </div>
              </div>
            )}
            <nav className="p-2">
              <button onClick={() => { setMenuOpen(false); navigate("/hub"); }} className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-white/5 rounded text-sm font-medium">
                <Home className="w-4 h-4 text-[#FF6B1A]" /> Hub
              </button>
              <button onClick={() => { setMenuOpen(false); navigate("/jobs"); }} className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-white/5 rounded text-sm font-medium">
                <FolderOpen className="w-4 h-4 text-[#FF6B1A]" /> Saved Jobs
              </button>
              <button onClick={() => { setMenuOpen(false); navigate("/team"); }} className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-white/5 rounded text-sm font-medium">
                <Users className="w-4 h-4 text-[#FF6B1A]" /> Crew / Team
              </button>
              <button onClick={() => { setMenuOpen(false); document.dispatchEvent(new CustomEvent("open-redeem")); }} className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-white/5 rounded text-sm font-medium">
                <Ticket className="w-4 h-4 text-[#FF6B1A]" /> Redeem Invite Code
              </button>
              <button onClick={() => { setMenuOpen(false); document.dispatchEvent(new CustomEvent("open-feedback")); }} className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-white/5 rounded text-sm font-medium">
                <MessageSquarePlus className="w-4 h-4 text-[#F59E0B]" /> Beta feedback
              </button>
              {isAdmin && (
                <>
                  <button onClick={() => { setMenuOpen(false); navigate("/admin/feedback"); }} className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-white/5 rounded text-sm font-medium">
                    <ShieldAlert className="w-4 h-4 text-[#F87171]" /> Admin: Feedback Inbox
                  </button>
                  <button onClick={() => { setMenuOpen(false); navigate("/admin/invites"); }} className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-white/5 rounded text-sm font-medium">
                    <Gift className="w-4 h-4 text-[#F87171]" /> Admin: Invite Codes
                  </button>
                </>
              )}
              {(!isPro || (freeTesting && !isPaid)) && (
                <button onClick={() => { setMenuOpen(false); navigate("/pricing"); }} className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-white/5 rounded text-sm font-medium">
                  <Sparkles className="w-4 h-4 text-[#FBBF24]" /> {freeTesting ? "Plans & pricing" : "Upgrade to Pro"}
                </button>
              )}
              <div className="border-t border-white/10 my-2"></div>
              <button
                data-testid="menu-plan-tutorial"
                onClick={() => { setMenuOpen(false); setTierTutOpen(true); }}
                className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-white/5 rounded text-sm font-medium"
              >
                <GraduationCap className="w-4 h-4" style={{ color: tierSpec?.accent || "#FF6B1A" }} />
                <span className="flex-1 text-left">Show plan tutorial</span>
                <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded"
                      style={{ background: `${tierSpec?.accent || "#FF6B1A"}20`, color: tierSpec?.accent || "#FF6B1A" }}>
                  {tierSpec?.label || "Personal"}
                </span>
              </button>
              <button
                data-testid="menu-replay-tour"
                onClick={() => { setMenuOpen(false); openTour(); }}
                className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-white/5 rounded text-sm font-medium"
              >
                <HelpCircle className="w-4 h-4 text-[#FF6B1A]" /> Replay welcome tour
              </button>
              <button
                data-testid="menu-reset-app"
                onClick={() => {
                  if (window.confirm("Reset the app? Clears cached files and reloads with the latest version. Your data on the server is unaffected.")) {
                    hardResetApp();
                  }
                }}
                className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-white/5 rounded text-sm font-medium"
              >
                <RefreshCw className="w-4 h-4 text-[#FF6B1A]" /> Reset app / clear cache
              </button>
              <button onClick={logout} className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-[#C00000]/20 rounded text-sm font-medium text-[#F87171]">
                <LogOut className="w-4 h-4" /> Sign Out
              </button>
            </nav>
          </div>
        </div>
      )}
      <WelcomeTour open={tourOpen} onClose={closeTour} />
      <TierTutorial open={tierTutOpen} onClose={() => setTierTutOpen(false)} />
    </>
  );
};

export default AppHeader;
