import React, { useState } from "react";
import { toast } from "sonner";
import UnitNumberInput from "../UnitNumberInput";
import { ReasonConfirm } from "./JobHistoryPanel";
import { useUnits } from "../../context/UnitContext";
import { apiError, ctApi } from "../../lib/ctFatigue";

const box = "border rounded px-1.5 py-0.5 bg-white disabled:bg-[#F3F4F6]";
const pct = (d, digits = 3) => (Number.isFinite(Number(d)) ? `${(Number(d) * 100).toFixed(digits)} %` : "—");
const when = (iso) => (iso ? String(iso).replace("T", " ").slice(0, 16) : "—");

/** Record / undo string cuts. Removed sections keep their damage history (shown grey on the chart). */
export default function CutsPanel({ reelState, cuts = [], revisions = [], canEdit, onChanged }) {
  const u = useUnits();
  const reelId = reelState?.reel?.reel_id;
  const liveLen = Number(reelState?.string?.length_ft ?? reelState?.reel?.total_length_ft);
  const [end, setEnd] = useState("downhole");
  const [lengthFt, setLengthFt] = useState(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [undoing, setUndoing] = useState(null);
  const latestApplied = cuts.find((c) => c.status === "applied");
  const valid = Number(lengthFt) > 0 && (!Number.isFinite(liveLen) || lengthFt < liveLen) && reason.trim().length >= 3;

  async function record() {
    setBusy(true);
    setError(null);
    try {
      const next = await ctApi.addCut(reelId, { end, length_ft: lengthFt, reason: reason.trim() });
      toast.success(`Cut of ${u.fmt(lengthFt, "depth", { digits: 1 })} recorded at the ${end === "core" ? "core" : "downhole"} end.`);
      setLengthFt(null);
      setReason("");
      onChanged?.(next);
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  }

  async function undo(cut, why) {
    setBusy(true);
    setError(null);
    try {
      const next = await ctApi.undoCut(cut.cut_id, why);
      toast.success("Cut undone; the string length and taper are restored.");
      setUndoing(null);
      onChanged?.(next);
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3" data-testid="ct-cuts-panel">
      {canEdit && (
        <section className="rounded border border-[#D4D4D4] bg-white p-2 space-y-2" aria-labelledby="cut-h">
          <h3 id="cut-h" className="text-xs font-bold uppercase">Record a cut</h3>
          {!reelState?.setup_complete ? (
            <p className="text-[11px] text-[#856404]">Save a complete String Setup before recording cuts.</p>
          ) : (
            <>
              <div className="grid gap-2 sm:grid-cols-3 text-[11px]">
                <label className="flex flex-col"><span className="font-bold">End</span>
                  <select value={end} onChange={(e) => setEnd(e.target.value)} className={box} data-testid="cut-end">
                    <option value="downhole">Downhole (BHA) end</option>
                    <option value="core">Reel-core end</option>
                  </select>
                </label>
                <label className="flex flex-col"><span className="font-bold">Length cut ({u.label("depth")})</span>
                  <UnitNumberInput dim="depth" value={lengthFt} onChange={setLengthFt} className={box} data-testid="cut-length" aria-label="Cut length" />
                </label>
                <label className="flex flex-col"><span className="font-bold">Reason</span>
                  <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} className={box} data-testid="cut-reason" />
                </label>
              </div>
              {Number(lengthFt) > 0 && Number.isFinite(liveLen) && (
                <p className="text-[11px]" data-testid="cut-preview">
                  Live string {u.fmt(liveLen, "depth", { digits: 0 })} → <b>{u.fmt(liveLen - lengthFt, "depth", { digits: 0 })}</b>.
                  The removed sections keep their recorded damage (shown grey on the chart).
                </p>
              )}
              <button type="button" onClick={record} disabled={!valid || busy} data-testid="cut-record"
                className="rounded bg-[#262626] text-white px-3 py-1 text-xs font-bold disabled:opacity-40">Record cut</button>
            </>
          )}
        </section>
      )}
      {error && (
        <div className="rounded border border-[#F5C2C7] bg-[#F8D7DA] px-3 py-1.5 text-[11px] text-[#842029]" data-testid="cut-error">
          <b>{error.message}</b>{error.problems?.length ? ` ${error.problems.join("; ")}` : ""}
        </div>
      )}
      <section aria-labelledby="cuts-h">
        <h3 id="cuts-h" className="text-xs font-bold uppercase mb-1">Cuts</h3>
        {!cuts.length ? <p className="text-[11px] text-[#595959]">No cuts recorded.</p> : (
          <table className="min-w-full text-[11px]" data-testid="cuts-table">
            <thead><tr className="text-left text-[#595959]"><th className="pr-2">When</th><th className="pr-2">End</th><th className="pr-2">Length</th>
              <th className="pr-2">Removed sections</th><th className="pr-2">Max damage removed</th><th className="pr-2">Reason</th><th /></tr></thead>
            <tbody>
              {cuts.map((c) => (
                <tr key={c.cut_id} className={`border-t align-top ${c.status === "applied" ? "" : "text-[#8B8B8B]"}`} data-testid={`cut-${c.cut_id}`}>
                  <td className="pr-2 py-1 whitespace-nowrap">{when(c.created_at)}<br /><span className="text-[10px]">{c.created_by}</span></td>
                  <td className="pr-2 py-1">{c.end}</td>
                  <td className="pr-2 py-1">{u.fmt(c.length_ft, "depth", { digits: 1 })}<br />
                    <span className="text-[10px]">{u.fmt(c.length_before_ft, "depth", { digits: 0 })} → {u.fmt(c.length_after_ft, "depth", { digits: 0 })}</span></td>
                  <td className="pr-2 py-1">{c.removed_sections}</td>
                  <td className="pr-2 py-1">{pct(c.removed_damage_max)}</td>
                  <td className="pr-2 py-1">{c.reason}{c.status !== "applied" && <><br /><b>UNDONE</b> {when(c.undone_at)}: {c.undo_reason}</>}</td>
                  <td className="py-1 whitespace-nowrap">
                    {canEdit && latestApplied?.cut_id === c.cut_id && undoing !== c.cut_id && (
                      <button type="button" onClick={() => setUndoing(c.cut_id)} className="rounded border border-[#C00000] text-[#C00000] px-1.5 py-0.5" data-testid={`cut-undo-${c.cut_id}`}>Undo…</button>
                    )}
                    {undoing === c.cut_id && (
                      <ReasonConfirm label="Undo cut" busy={busy} testId={`cut-undo-confirm-${c.cut_id}`} onConfirm={(why) => undo(c, why)} onCancel={() => setUndoing(null)} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="text-[10px] text-[#595959] mt-1">Only the latest cut can be undone, and only if no job was applied and the string was not changed after it.</p>
      </section>
      <section aria-labelledby="rev-h">
        <h3 id="rev-h" className="text-xs font-bold uppercase mb-1">String Setup revisions</h3>
        {!revisions.length ? <p className="text-[11px] text-[#595959]">No earlier revisions.</p> : (
          <ul className="text-[11px] space-y-0.5" data-testid="setup-revisions">
            {revisions.map((r) => (
              <li key={r.revision}>Revision {r.revision} replaced {when(r.replaced_at)} by {r.replaced_by || "—"}{r.reason ? `: ${r.reason}` : ""}</li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
