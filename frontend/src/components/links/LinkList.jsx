import React from "react";
import { Copy, GraduationCap, Link2, Loader2, RefreshCw, Share2, Trash2 } from "lucide-react";
import { buildShareUrl, scopeLabel } from "../../lib/shareLink";

const BTN = "inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-100";

function StatusBadge({ link }) {
  if (link.revoked) return <span className="rounded bg-red-100 px-1.5 py-0.5 text-xs font-bold text-red-900">Revoked</span>;
  if (link.is_expired) return <span className="rounded bg-slate-200 px-1.5 py-0.5 text-xs font-bold text-slate-800">Expired</span>;
  return <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-xs font-bold text-emerald-900">Active</span>;
}

// Manage links: loading, error, empty and list states. All actions are buttons, so keyboard and touch both work.
export default function LinkList({ state, onRetry, onNew, onCopy, onShare, confirmId, onAskRevoke, onCancelRevoke, onRevoke, revokingId }) {
  if (state.status === "loading" || state.status === "idle") {
    return (
      <div role="status" aria-live="polite" className="flex items-center justify-center gap-2 py-10 text-slate-700" data-testid="share-links-loading">
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> Loading your links…
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-4 text-red-900" data-testid="share-links-error">
        <p className="font-semibold">Couldn't load your links.</p>
        <p className="mt-1 text-sm">{state.error}</p>
        <button type="button" onClick={onRetry} className={`${BTN} mt-3`}><RefreshCw className="h-4 w-4" aria-hidden="true" /> Try again</button>
      </div>
    );
  }
  if (!state.items.length) {
    return (
      <div className="rounded-lg border border-dashed border-slate-400 p-6 text-center" data-testid="share-links-empty">
        <Link2 className="mx-auto h-8 w-8 text-slate-600" aria-hidden="true" />
        <p className="mt-2 font-semibold text-slate-900">No links yet</p>
        <p className="mt-1 text-sm text-slate-700">Create a link to share a read-only view with a client or crew member. They don't need to sign in.</p>
        <button type="button" onClick={onNew} className="mt-3 inline-flex min-h-11 items-center justify-center rounded-md bg-[#B94106] px-4 text-sm font-bold text-white hover:bg-[#8A3704]">Create your first link</button>
      </div>
    );
  }
  return (
    <ul className="space-y-3" aria-label="Your links">
      {state.items.map((link) => {
        const url = buildShareUrl(link.share_url_path);
        const dead = link.revoked || link.is_expired;
        const confirming = confirmId === link.link_id;
        return (
          <li key={link.link_id} data-testid={`share-row-${link.link_id}`} className={`rounded-lg border p-3 ${dead ? "border-slate-300 bg-slate-100" : "border-slate-300 bg-white"}`}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-slate-900">{link.label || "Client view"}</span>
              <StatusBadge link={link} />
              {link.mode === "training" && <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-bold text-amber-950"><GraduationCap className="h-3 w-3" aria-hidden="true" />Training</span>}
              <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-xs font-bold text-indigo-950">{scopeLabel(link.scope || "live-ops")}</span>
              <span className="ml-auto text-xs text-slate-700">{link.use_count || 0} {link.use_count === 1 ? "use" : "uses"}</span>
            </div>
            <p className="mt-1 text-xs text-slate-700">{link.expires_at ? `Expires ${String(link.expires_at).slice(0, 10)}` : "Never expires"}</p>
            {!dead && (
              <>
                <input readOnly aria-label={`Link for ${link.label || "Client view"}`} value={url} data-testid={`share-url-${link.link_id}`} onFocus={(event) => event.target.select()} className="mt-2 w-full truncate rounded border border-slate-300 !bg-slate-50 px-2 py-2 font-mono text-sm !text-slate-900" />
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" data-testid={`share-copy-${link.link_id}`} onClick={() => onCopy(url)} className={BTN}><Copy className="h-4 w-4" aria-hidden="true" />Copy</button>
                  <button type="button" data-testid={`share-share-${link.link_id}`} onClick={() => onShare(url, link.label || "Client view")} className={BTN}><Share2 className="h-4 w-4" aria-hidden="true" />Share</button>
                  {confirming ? (
                    <span className="ml-auto flex flex-wrap gap-2" role="group" aria-label={`Confirm revoking ${link.label || "link"}`}>
                      <button type="button" data-testid={`share-revoke-confirm-${link.link_id}`} disabled={revokingId === link.link_id} onClick={() => onRevoke(link.link_id)} className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md bg-red-700 px-3 text-sm font-bold text-white hover:bg-red-800 disabled:opacity-70">
                        {revokingId === link.link_id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}Yes, revoke now
                      </button>
                      <button type="button" onClick={onCancelRevoke} className={BTN}>Keep link</button>
                    </span>
                  ) : (
                    <button type="button" data-testid={`share-revoke-${link.link_id}`} onClick={() => onAskRevoke(link.link_id)} className={`${BTN} ml-auto border-red-300 text-red-800 hover:bg-red-50`}><Trash2 className="h-4 w-4" aria-hidden="true" />Revoke</button>
                  )}
                </div>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}
