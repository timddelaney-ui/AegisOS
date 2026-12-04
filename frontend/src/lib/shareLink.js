// Pure helpers for the Create link flow. No React, so they are easy to test and reuse.

export const CREATE_LINK_EVENT = "aegis:create-link";

/** Opens the single Create link panel mounted in the AppShell. `detail` may carry scope, rigId, reelId, surveyId, targetId. */
export const openCreateLink = (detail = {}) => {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(CREATE_LINK_EVENT, { detail }));
};

export const LABEL_MAX = 80;
export const TEAM_NAME_MIN = 2;
export const TEAM_NAME_MAX = 60;

// 0 = never expires (matches the backend `ttl_hours` contract).
export const LINK_TTL_OPTIONS = [
  { hours: 4, label: "4 hours" },
  { hours: 24, label: "24 hours" },
  { hours: 7 * 24, label: "7 days" },
  { hours: 0, label: "Never" },
];

export const LINK_MODES = [
  { id: "readonly", label: "Read-only", hint: "Guests can look but not change anything." },
  { id: "training", label: "Training (AI panel)", hint: "Adds a TRAINING SIMULATION banner and an AI assistant for what-if questions." },
];

// Scopes a user can pick when they open Create link from the shell. Page-specific scopes (wellbore, fatigue, ...)
// need an id, so those pages pass them in and the picker is hidden.
export const LINK_SCOPES = [
  { id: "live-ops", label: "Live operations" },
  { id: "all", label: "Everything (live, wellbore, string health)" },
];
const SCOPE_LABELS = {
  "live-ops": "Live operations", all: "Everything", wellbore: "Wellbore", fatigue: "Reel fatigue",
  stress: "Stress", reels: "Reels", treatment: "Treatment log", job: "Job",
};
export const scopeLabel = (scope) => SCOPE_LABELS[scope] || scope;

export const DEFAULT_LINK_FORM = { label: "Client view", ttlHours: 7 * 24, mode: "readonly", scope: "live-ops" };

export const ttlLabel = (hours) => LINK_TTL_OPTIONS.find((item) => item.hours === hours)?.label || `${hours} hours`;
export const expiryPhrase = (hours) => (hours === 0 ? "Never expires" : `Expires in ${ttlLabel(hours).toLowerCase()}`);

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Returns `{ field: message }`. An empty object means the form is valid. Only required fields are checked strictly. */
export function validateLinkForm(form, { needsTeam = false, teamName = "", scopeFixed = false } = {}) {
  const errors = {};
  const label = (form.label || "").trim();
  if (!label) errors.label = "Enter a name for this link, for example \"Acme day shift\".";
  else if (label.length > LABEL_MAX) errors.label = `Keep the name to ${LABEL_MAX} characters or fewer (now ${label.length}).`;
  else if (CONTROL_CHARS.test(label)) errors.label = "The name can't contain line breaks or control characters.";
  if (!LINK_TTL_OPTIONS.some((item) => item.hours === form.ttlHours)) errors.ttlHours = "Choose when the link expires.";
  if (!LINK_MODES.some((item) => item.id === form.mode)) errors.mode = "Choose read-only or training access.";
  if (!scopeFixed && !LINK_SCOPES.some((item) => item.id === form.scope)) errors.scope = "Choose what to share.";
  if (needsTeam) {
    const name = (teamName || "").trim();
    if (!name) errors.teamName = "Enter a crew name. It is created once and you become its manager.";
    else if (name.length < TEAM_NAME_MIN) errors.teamName = `Crew name needs at least ${TEAM_NAME_MIN} characters.`;
    else if (name.length > TEAM_NAME_MAX) errors.teamName = `Keep the crew name to ${TEAM_NAME_MAX} characters or fewer (now ${name.length}).`;
  }
  return errors;
}

export const buildLinkPayload = (form, context = {}) => ({
  label: form.label.trim(),
  ttl_hours: form.ttlHours,
  scope: context.scope || form.scope,
  mode: form.mode,
  target_id: context.targetId || null,
  rig_id: context.rigId || null,
  reel_id: context.reelId || null,
  survey_id: context.surveyId || null,
});

export const buildShareUrl = (path, origin = typeof window !== "undefined" ? window.location.origin : "") => `${origin}${path}`;

/** Who sees the Create link buttons. Server still enforces supervisor + team; users with no team can bootstrap one. */
export const canOfferCreateLink = (user, { isSupervisor, isGuest }) => !!user && !isGuest && (isSupervisor || !user.team_id);

/** Turns a failed request into a specific, actionable message plus an optional follow-up action. */
export function describeLinkError(error, step = "link") {
  const status = error?.response?.status;
  const detail = error?.response?.data?.detail;
  const text = typeof detail === "string" ? detail : Array.isArray(detail) ? detail.map((item) => item.msg).filter(Boolean).join(" ") : "";
  if (!error?.response) return { message: "You appear to be offline or the server can't be reached. Check your connection and try again.", retryable: true };
  if (status === 401) return { message: "Your session has expired. Sign in again, then retry.", action: "login" };
  if (status === 402 || (status === 403 && /plan|pro|fleet|pilot/i.test(text))) {
    return { message: text || "Your plan does not include links.", action: "pricing" };
  }
  if (status === 403) return { message: text || "Only supervisors and managers can create links. Ask your supervisor.", action: "team" };
  if (status === 400 && /no team/i.test(text)) return { message: "Create your crew first, then the link.", action: "team-name" };
  if (status === 400 && /already in a team/i.test(text)) return { message: "You are already in a crew. Reload and try again.", retryable: true };
  if (status === 422) return { message: text || "Some fields are not valid. Check the form and try again.", retryable: true };
  if (status === 429) return { message: "Too many requests. Wait a minute and try again.", retryable: true };
  if (status >= 500) return { message: step === "team" ? "We couldn't create your crew. Try again in a moment." : "We couldn't create the link. Try again in a moment.", retryable: true };
  return { message: text || "Something went wrong. Try again.", retryable: true };
}

/** Clipboard write with a textarea fallback for non-secure contexts. Resolves true on success. */
export async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through to the legacy path */ }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand?.("copy");
    document.body.removeChild(area);
    return !!ok;
  } catch {
    return false;
  }
}

/**
 * Share with the Web Share API where it exists (phones), otherwise copy to the clipboard.
 * Resolves "shared" | "copied" | "cancelled" | "failed".
 */
export async function shareLink({ url, title }) {
  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share({ title, text: `${title}: read-only view from Aegis OS`, url });
      return "shared";
    } catch (error) {
      if (error?.name === "AbortError") return "cancelled";
    }
  }
  return (await copyText(url)) ? "copied" : "failed";
}
