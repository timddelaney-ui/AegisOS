import React, { useCallback, useEffect, useRef, useState } from "react";
import axios from "axios";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, Check, ChevronDown, Copy, Link2, Loader2, Share2, WifiOff } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import { API, useAuth } from "../../context/AuthContext";
import { useRig, rigLabel } from "../../context/RigContext";
import { useBreakpoint } from "../../lib/breakpoints";
import { isGuest, isSupervisorOrHigher } from "../../lib/roles";
import {
  CREATE_LINK_EVENT, DEFAULT_LINK_FORM, LABEL_MAX, LINK_MODES, LINK_SCOPES, LINK_TTL_OPTIONS, TEAM_NAME_MAX,
  buildLinkPayload, buildShareUrl, copyText, describeLinkError, expiryPhrase, scopeLabel, shareLink, validateLinkForm,
} from "../../lib/shareLink";
import LinkList from "./LinkList";

// The "!" overrides the app-wide dark form-control styles in index.css, because this panel is light.
const FIELD = "min-h-11 w-full rounded-md border !border-slate-500 aria-invalid:!border-red-700 !bg-white px-3 text-base !text-slate-900 placeholder:!text-slate-600";
const PRIMARY = "inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-md bg-[#B94106] px-4 text-base font-bold text-white hover:bg-[#8A3704] disabled:opacity-70";
const SECONDARY = "inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-slate-400 bg-white px-4 text-base font-semibold text-slate-900 hover:bg-slate-100";

function useOnline() {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);
  return online;
}

function FieldError({ id, message }) {
  return message ? <p id={id} className="mt-1 flex items-start gap-1.5 text-sm font-medium text-red-800"><AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden="true" />{message}</p> : null;
}

// One Create link experience for every screen size: a right-hand side panel on tablet/desktop, a full-screen sheet on phones.
// Opened from anywhere with openCreateLink() (see lib/shareLink.js), so the shell, Job page and tool pages share it.
export default function CreateLinkPanel() {
  const { user, checkAuth } = useAuth();
  const { rigId } = useRig();
  const navigate = useNavigate();
  const breakpoint = useBreakpoint();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const [context, setContext] = useState({});
  const [tab, setTab] = useState("new");
  const [form, setForm] = useState(DEFAULT_LINK_FORM);
  const [teamName, setTeamName] = useState("");
  const [teamReady, setTeamReady] = useState(false);
  const [errors, setErrors] = useState({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [status, setStatus] = useState("idle");
  const [submitError, setSubmitError] = useState(null);
  const [created, setCreated] = useState(null);
  const [notice, setNotice] = useState("");
  const [list, setList] = useState({ status: "idle", items: [], error: "" });
  const [confirmId, setConfirmId] = useState(null);
  const [revokingId, setRevokingId] = useState(null);
  const labelRef = useRef(null);
  const teamRef = useRef(null);
  const headingRef = useRef(null);

  const guest = isGuest(user);
  // Creating a crew promotes the user to manager on the server; until /auth/me refreshes, teamReady keeps the panel open.
  const bootstrapping = !!user && !guest && (!user.team_id || teamReady);
  const needsTeam = bootstrapping && !teamReady;
  const allowed = !!user && !guest && (isSupervisorOrHigher(user) || bootstrapping);
  const hasTeam = !!user?.team_id || teamReady;
  const scopeFixed = !!context.scope;

  const loadLinks = useCallback(async () => {
    setList((previous) => ({ ...previous, status: "loading", error: "" }));
    try {
      const { data } = await axios.get(`${API}/share-links`, { withCredentials: true });
      setList({ status: "ready", items: data?.links || [], error: "" });
    } catch (error) {
      setList((previous) => ({ ...previous, status: "error", error: describeLinkError(error, "list").message }));
    }
  }, []);

  useEffect(() => {
    const onOpen = (event) => {
      setContext(event.detail || {});
      setForm({ ...DEFAULT_LINK_FORM });
      setErrors({});
      setSubmitError(null);
      setCreated(null);
      setStatus("idle");
      setNotice("");
      setConfirmId(null);
      setAdvancedOpen(false);
      setTab("new");
      setOpen(true);
    };
    window.addEventListener(CREATE_LINK_EVENT, onOpen);
    return () => window.removeEventListener(CREATE_LINK_EVENT, onOpen);
  }, []);

  useEffect(() => { if (open && hasTeam && allowed) loadLinks(); }, [open, hasTeam, allowed, loadLinks]);
  useEffect(() => { if (created) headingRef.current?.focus(); }, [created]);
  useEffect(() => { if (!notice) return undefined; const timer = setTimeout(() => setNotice(""), 4000); return () => clearTimeout(timer); }, [notice]);

  const setField = (key, value) => setForm((previous) => ({ ...previous, [key]: value }));
  const validate = () => validateLinkForm(form, { needsTeam, teamName, scopeFixed });
  const blurValidate = (key) => () => setErrors((previous) => ({ ...previous, [key]: validate()[key] }));

  const onCopy = async (url) => setNotice((await copyText(url)) ? "Link copied to clipboard." : "Couldn't copy automatically. Select the link and copy it by hand.");
  const onShare = async (url, title) => {
    const result = await shareLink({ url, title });
    if (result === "copied") setNotice("Link copied. Paste it into a message to share it.");
    else if (result === "shared") setNotice("Shared.");
    else if (result === "failed") setNotice("Couldn't share automatically. Select the link and copy it by hand.");
  };

  const submit = async (event) => {
    event.preventDefault();
    if (status === "submitting") return;
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length) {
      (found.teamName ? teamRef : labelRef).current?.focus();
      return;
    }
    if (!online) {
      setSubmitError({ message: "You're offline. Links need a connection. Reconnect and try again.", retryable: true });
      return;
    }
    setStatus("submitting");
    setSubmitError(null);
    let step = "link";
    try {
      if (needsTeam) {
        step = "team";
        await axios.post(`${API}/teams`, { name: teamName.trim() }, { withCredentials: true });
        setTeamReady(true);
        step = "link";
        checkAuth?.();
      }
      const payload = buildLinkPayload(form, { ...context, rigId: context.rigId || rigId });
      const { data } = await axios.post(`${API}/share-links`, payload, { withCredentials: true });
      setCreated({ url: buildShareUrl(data.share_url_path), label: data.label || payload.label, ttlHours: form.ttlHours, mode: form.mode, scope: payload.scope });
      setStatus("success");
      loadLinks();
    } catch (error) {
      setStatus("idle");
      setSubmitError(describeLinkError(error, step));
    }
  };

  const revoke = async (id) => {
    setRevokingId(id);
    try {
      await axios.delete(`${API}/share-links/${id}`, { withCredentials: true });
      setNotice("Link revoked. It stops working immediately.");
      setConfirmId(null);
      await loadLinks();
    } catch (error) {
      setNotice(describeLinkError(error, "revoke").message);
    } finally {
      setRevokingId(null);
    }
  };

  const errorAction = () => {
    const action = submitError?.action;
    if (action === "pricing") return <button type="button" className={SECONDARY} onClick={() => { setOpen(false); navigate("/pricing"); }}>See plans</button>;
    if (action === "login") return <button type="button" className={SECONDARY} onClick={() => { setOpen(false); navigate("/login"); }}>Sign in</button>;
    if (action === "team") return <button type="button" className={SECONDARY} onClick={() => { setOpen(false); navigate("/team"); }}>Open Team</button>;
    return null;
  };

  const resetForAnother = () => { setCreated(null); setStatus("idle"); setForm({ ...DEFAULT_LINK_FORM }); setSubmitError(null); setErrors({}); };
  const side = breakpoint === "mobile" ? "bottom" : "right";
  const target = context.rigId || rigId;

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent
        side={side}
        data-testid="share-links-modal"
        data-layout={breakpoint === "mobile" ? "sheet" : "panel"}
        className={`flex flex-col gap-0 bg-white p-0 text-slate-900 ${side === "bottom" ? "h-[100dvh] max-h-none w-full rounded-none border-0" : "w-full sm:max-w-md"}`}
      >
        <SheetHeader className="border-b border-slate-200 p-4 pr-14 text-left">
          <SheetTitle className="flex items-center gap-2 text-lg text-slate-900"><Link2 className="h-5 w-5" aria-hidden="true" />Create a link</SheetTitle>
          <SheetDescription className="text-sm text-slate-700">Share a read-only view with a client or crew member. They don't need to sign in.</SheetDescription>
        </SheetHeader>

        <div role="status" aria-live="polite" className="sr-only">{notice}</div>
        {notice && <p className="border-b border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-900" data-testid="share-notice">{notice}</p>}

        <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
          <TabsList className="m-3 mb-0 h-12 w-auto bg-slate-100 text-slate-800">
            <TabsTrigger value="new" className="min-h-10 flex-1 text-sm data-[state=active]:bg-white data-[state=active]:text-slate-900">New link</TabsTrigger>
            <TabsTrigger value="manage" data-testid="share-tab-manage" className="min-h-10 flex-1 text-sm data-[state=active]:bg-white data-[state=active]:text-slate-900">Your links{list.status === "ready" ? ` (${list.items.length})` : ""}</TabsTrigger>
          </TabsList>

          <TabsContent value="new" className="mt-0 flex min-h-0 flex-1 flex-col focus-visible:outline-none">
            {!allowed ? (
              <div className="flex-1 overflow-y-auto p-4" data-testid="share-not-allowed">
                <div role="alert" className="rounded-lg border border-amber-400 bg-amber-50 p-4 text-amber-950">
                  <p className="font-semibold">Only supervisors and managers can create links.</p>
                  <p className="mt-1 text-sm">{guest ? "Guest links are read-only." : "Ask your supervisor for a link, or check your role and crew on the Team page."}</p>
                  {!guest && <button type="button" className={`${SECONDARY} mt-3`} onClick={() => { setOpen(false); navigate("/team"); }}>Open Team</button>}
                </div>
              </div>
            ) : created ? (
              <div className="flex-1 overflow-y-auto p-4" data-testid="share-success">
                <div className="flex items-center gap-2 text-emerald-800"><Check className="h-6 w-6" aria-hidden="true" /><h3 ref={headingRef} tabIndex={-1} className="text-lg font-bold outline-none">Your link is ready</h3></div>
                <p className="mt-1 text-sm text-slate-700">{created.label} · {scopeLabel(created.scope)} · {created.mode === "training" ? "Training" : "Read-only"} · {expiryPhrase(created.ttlHours)}</p>
                <label htmlFor="share-created-url" className="mt-4 block text-sm font-semibold text-slate-900">Link</label>
                <input id="share-created-url" readOnly value={created.url} data-testid="share-created-url" onFocus={(event) => event.target.select()} className={`${FIELD} font-mono text-sm`} />
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <button type="button" data-testid="share-copy-created" onClick={() => onCopy(created.url)} className={PRIMARY}><Copy className="h-5 w-5" aria-hidden="true" />Copy</button>
                  <button type="button" data-testid="share-share-created" onClick={() => onShare(created.url, created.label)} className={SECONDARY}><Share2 className="h-5 w-5" aria-hidden="true" />Share</button>
                </div>
                <div className="mt-5 rounded-lg border border-slate-300 bg-slate-50 p-3 text-sm text-slate-800">
                  <p className="font-semibold text-slate-900">Next step</p>
                  <p className="mt-1">Send this link to your client. Anyone with it can open the view until it expires. You can revoke it any time under Your links.</p>
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  <button type="button" className={SECONDARY} onClick={() => setTab("manage")}>Manage links</button>
                  <button type="button" className={SECONDARY} onClick={resetForAnother}>Create another</button>
                  <button type="button" className={SECONDARY} onClick={() => setOpen(false)} data-testid="share-done">Done</button>
                </div>
              </div>
            ) : (
              <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col" data-testid="share-form">
                <div className="flex-1 space-y-4 overflow-y-auto p-4">
                  {!online && <p role="status" className="flex items-center gap-2 rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm font-medium text-amber-950"><WifiOff className="h-4 w-4" aria-hidden="true" />You're offline. Links need a connection.</p>}
                  {needsTeam && (
                    <div>
                      <label htmlFor="share-team-name" className="block text-sm font-semibold text-slate-900">Crew name</label>
                      <p id="share-team-hint" className="text-sm text-slate-700">You don't have a crew yet. We'll create one now and make you its manager. No payment needed.</p>
                      <input
                        id="share-team-name" ref={teamRef} data-testid="share-team-name" value={teamName} maxLength={TEAM_NAME_MAX + 20}
                        onChange={(event) => setTeamName(event.target.value)} onBlur={blurValidate("teamName")}
                        aria-invalid={!!errors.teamName} aria-describedby={`share-team-hint${errors.teamName ? " share-team-error" : ""}`} aria-required="true"
                        placeholder="e.g. Rig 12 night crew" autoComplete="organization" className={`${FIELD} mt-1`}
                      />
                      <FieldError id="share-team-error" message={errors.teamName} />
                    </div>
                  )}
                  <div>
                    <label htmlFor="share-label" className="block text-sm font-semibold text-slate-900">Link name</label>
                    <input
                      id="share-label" ref={labelRef} data-testid="share-label" value={form.label}
                      onChange={(event) => setField("label", event.target.value)} onBlur={blurValidate("label")}
                      aria-invalid={!!errors.label} aria-describedby={`share-label-hint${errors.label ? " share-label-error" : ""}`} aria-required="true"
                      placeholder="e.g. Acme day shift" className={`${FIELD} mt-1`}
                    />
                    <p id="share-label-hint" className="mt-1 text-sm text-slate-700">Only you see this name. {form.label.trim().length}/{LABEL_MAX}</p>
                    <FieldError id="share-label-error" message={errors.label} />
                  </div>
                  <p className="text-sm text-slate-700" data-testid="share-summary">
                    Opens straight into <strong>{scopeLabel(context.scope || form.scope)}</strong>{target ? <> for <strong>{rigLabel(target)}</strong></> : null}. {expiryPhrase(form.ttlHours)}.
                  </p>

                  <div>
                    <button
                      type="button" data-testid="share-advanced-toggle" aria-expanded={advancedOpen} aria-controls="share-advanced"
                      onClick={() => setAdvancedOpen((value) => !value)}
                      className="inline-flex min-h-11 items-center gap-1.5 text-sm font-bold text-slate-900 underline-offset-2 hover:underline"
                    >
                      <ChevronDown className={`h-4 w-4 transition-transform ${advancedOpen ? "rotate-180" : ""}`} aria-hidden="true" />Advanced options
                    </button>
                    <div id="share-advanced" hidden={!advancedOpen} className="mt-2 space-y-4 rounded-lg border border-slate-300 bg-slate-50 p-3">
                      <fieldset>
                        <legend className="text-sm font-semibold text-slate-900">Expires</legend>
                        <div className="mt-1 flex flex-wrap gap-2">
                          {LINK_TTL_OPTIONS.map((option) => (
                            <label key={option.hours} className="relative">
                              <input type="radio" name="share-ttl" data-testid={`share-ttl-${option.hours}`} className="peer sr-only" checked={form.ttlHours === option.hours} onChange={() => setField("ttlHours", option.hours)} />
                              <span className="flex min-h-11 cursor-pointer items-center rounded-md border border-slate-400 bg-white px-3 text-sm font-semibold text-slate-900 peer-checked:border-[#8A3704] peer-checked:bg-[#8A3704] peer-checked:text-white peer-focus-visible:ring-2 peer-focus-visible:ring-offset-2">{option.label}</span>
                            </label>
                          ))}
                        </div>
                        <FieldError id="share-ttl-error" message={errors.ttlHours} />
                      </fieldset>
                      <fieldset>
                        <legend className="text-sm font-semibold text-slate-900">Access</legend>
                        <div className="mt-1 grid gap-2">
                          {LINK_MODES.map((mode) => (
                            <label key={mode.id} className="relative block">
                              <input type="radio" name="share-mode" data-testid={`share-mode-${mode.id}`} className="peer sr-only" checked={form.mode === mode.id} onChange={() => setField("mode", mode.id)} />
                              <span className="block min-h-11 cursor-pointer rounded-md border border-slate-400 bg-white px-3 py-2 text-slate-900 peer-checked:border-[#8A3704] peer-checked:ring-2 peer-checked:ring-[#8A3704] peer-focus-visible:ring-2 peer-focus-visible:ring-offset-2">
                                <span className="block text-sm font-bold">{mode.label}</span>
                                <span className="block text-sm text-slate-700">{mode.hint}</span>
                              </span>
                            </label>
                          ))}
                        </div>
                      </fieldset>
                      {!scopeFixed && (
                        <div>
                          <label htmlFor="share-scope" className="block text-sm font-semibold text-slate-900">What to share</label>
                          <select id="share-scope" data-testid="share-scope" value={form.scope} onChange={(event) => setField("scope", event.target.value)} className={`${FIELD} mt-1`}>
                            {LINK_SCOPES.map((scope) => <option key={scope.id} value={scope.id}>{scope.label}</option>)}
                          </select>
                        </div>
                      )}
                    </div>
                  </div>

                  {submitError && (
                    <div role="alert" className="rounded-lg border border-red-400 bg-red-50 p-3 text-red-950" data-testid="share-error">
                      <p className="flex items-start gap-2 font-semibold"><AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden="true" />{submitError.message}</p>
                      <div className="mt-2 flex flex-wrap gap-2">{errorAction()}</div>
                    </div>
                  )}
                </div>
                <div className="border-t border-slate-200 bg-white p-4">
                  <button type="submit" data-testid="share-create" disabled={status === "submitting"} aria-busy={status === "submitting"} className={PRIMARY}>
                    {status === "submitting" ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <Link2 className="h-5 w-5" aria-hidden="true" />}
                    {status === "submitting" ? (needsTeam ? "Setting up your crew…" : "Creating link…") : submitError?.retryable ? "Try again" : "Create link"}
                  </button>
                </div>
              </form>
            )}
          </TabsContent>

          <TabsContent value="manage" className="mt-0 min-h-0 flex-1 overflow-y-auto p-4 focus-visible:outline-none">
            {!allowed ? (
              <p className="text-sm text-slate-700">Only supervisors and managers can manage links.</p>
            ) : !hasTeam ? (
              <LinkList state={{ status: "ready", items: [] }} onNew={() => setTab("new")} />
            ) : (
              <LinkList
                state={list} onRetry={loadLinks} onNew={() => setTab("new")} onCopy={onCopy} onShare={onShare}
                confirmId={confirmId} onAskRevoke={setConfirmId} onCancelRevoke={() => setConfirmId(null)} onRevoke={revoke} revokingId={revokingId}
              />
            )}
          </TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}
