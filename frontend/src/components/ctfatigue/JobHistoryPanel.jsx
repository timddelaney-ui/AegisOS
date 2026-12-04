import React, { useState } from "react";
import { toast } from "sonner";
import { useUnits } from "../../context/UnitContext";
import { apiError, ctApi, ORIGIN_STYLE, saveBlob } from "../../lib/ctFatigue";

const pct = (d, digits = 3) => (Number.isFinite(Number(d)) ? `${(Number(d) * 100).toFixed(digits)} %` : "—");
const when = (iso) => (iso ? String(iso).replace("T", " ").slice(0, 16) : "—");

export function OriginBadge({ origin }) {
  const s = ORIGIN_STYLE[origin] || { short: origin, color: "#595959" };
  return (
    <span className="rounded px-1.5 py-0.5 text-[10px] font-bold uppercase text-white" style={{ background: s.color }} data-testid={`origin-${origin}`}>
      {s.short}
    </span>
  );
}

/** Inline "reason + confirm" control used for undo actions (reason is kept in the audit trail). */
export function ReasonConfirm({ label, onConfirm, onCancel, busy, testId }) {
  const [reason, setReason] = useState("");
  return (
    <span className="inline-flex flex-wrap items-center gap-1" data-testid={testId}>
      <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="reason (required)" maxLength={500}
        className="border rounded px-1 py-0.5 text-[11px] w-40" aria-label="Reason" autoFocus />
      <button type="button" disabled={reason.trim().length < 3 || busy} onClick={() => onConfirm(reason.trim())}
        className="rounded bg-[#C00000] text-white px-1.5 py-0.5 text-[10px] font-bold disabled:opacity-40">{label}</button>
      <button type="button" onClick={onCancel} className="rounded border px-1.5 py-0.5 text-[10px]">Cancel</button>
    </span>
  );
}

/** Job history for one reel: origin, status, undo (supervisor), overlay on the damage chart and events CSV. */
export default function JobHistoryPanel({ jobs = [], canUndo, overlayJobId, onOverlay, onChanged }) {
  const u = useUnits();
  const [undoing, setUndoing] = useState(null);
  const [busy, setBusy] = useState(false);

  async function undo(job, reason) {
    setBusy(true);
    try {
      await ctApi.undoJob(job.job_id, reason);
      toast.success(`Job "${job.name}" undone; its damage is removed from the reel total.`);
      setUndoing(null);
      if (overlayJobId === job.job_id) onOverlay?.(null);
      onChanged?.();
    } catch (err) {
      const e = apiError(err);
      toast.error([e.message, ...e.problems].join(" "));
    } finally {
      setBusy(false);
    }
  }

  async function download(job) {
    try {
      saveBlob(await ctApi.eventsCsv(job.job_id), `${job.job_id}_events.csv`);
    } catch (err) {
      toast.error(apiError(err).message);
    }
  }

  if (!jobs.length) return <p className="text-[11px] text-[#595959]" data-testid="history-empty">No jobs recorded on this reel yet.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-[11px]" data-testid="history-table">
        <thead>
          <tr className="text-left text-[#595959]">
            <th className="pr-2">Committed</th><th className="pr-2">Job</th><th className="pr-2">Origin</th><th className="pr-2">Status</th>
            <th className="pr-2 text-right">Events</th><th className="pr-2">Data time</th><th className="pr-2 text-right">Job damage (max)</th><th />
          </tr>
        </thead>
        <tbody>
          {jobs.map((j) => {
            const undone = j.status !== "applied";
            const ws = j.summary?.worst_section;
            return (
              <tr key={j.job_id} className={`border-t align-top ${undone ? "text-[#8B8B8B] bg-[#FAFAFA]" : ""}`} data-testid={`history-${j.job_id}`}>
                <td className="pr-2 py-1 whitespace-nowrap">{when(j.committed_at)}<br /><span className="text-[10px]">{j.committed_by}</span></td>
                <td className="pr-2 py-1">
                  <b>{j.name}</b>
                  <br /><span className="text-[10px]">{j.source?.kind === "csv" ? j.source.filename : j.source?.kind === "manual_entry" ? `manual entry ${j.source.job_date || ""}` : j.source?.kind}</span>
                </td>
                <td className="pr-2 py-1"><OriginBadge origin={j.origin} /></td>
                <td className="pr-2 py-1">
                  {undone ? (
                    <span title={j.undo_reason || ""}><b>UNDONE</b> {when(j.undone_at)}<br /><span className="text-[10px]">{j.undone_by}: {j.undo_reason}</span></span>
                  ) : "applied"}
                </td>
                <td className="pr-2 py-1 text-right tabular-nums">{j.event_count}</td>
                <td className="pr-2 py-1 text-[10px]">{j.time_range_iso?.[0] || "—"}<br />→ {j.time_range_iso?.[1] || "—"}</td>
                <td className="pr-2 py-1 text-right tabular-nums">
                  {pct(j.summary?.job_damage_max)}
                  {ws && <><br /><span className="text-[10px]">{u.fmt(ws.from_downhole_end_ft, "depth", { digits: 0 })} from downhole end at commit</span></>}
                </td>
                <td className="py-1 whitespace-nowrap">
                  <div className="flex flex-wrap gap-1 justify-end">
                    <button type="button" onClick={() => onOverlay?.(overlayJobId === j.job_id ? null : j.job_id)} aria-pressed={overlayJobId === j.job_id}
                      className={`rounded border px-1.5 py-0.5 ${overlayJobId === j.job_id ? "bg-[#111827] text-white" : ""}`} data-testid={`history-overlay-${j.job_id}`}>
                      {overlayJobId === j.job_id ? "Hide on chart" : "Show on chart"}
                    </button>
                    <button type="button" onClick={() => download(j)} className="rounded border px-1.5 py-0.5" data-testid={`history-csv-${j.job_id}`}>Events CSV</button>
                    {canUndo && !undone && undoing !== j.job_id && (
                      <button type="button" onClick={() => setUndoing(j.job_id)} className="rounded border border-[#C00000] text-[#C00000] px-1.5 py-0.5" data-testid={`history-undo-${j.job_id}`}>Undo…</button>
                    )}
                    {undoing === j.job_id && (
                      <ReasonConfirm label="Undo job" busy={busy} testId={`history-undo-confirm-${j.job_id}`}
                        onConfirm={(reason) => undo(j, reason)} onCancel={() => setUndoing(null)} />
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="text-[10px] text-[#595959] mt-1">
        Undo keeps the job and its events for audit; the reel total is recalculated without it. A job can be re-imported after it is undone.
      </p>
    </div>
  );
}
