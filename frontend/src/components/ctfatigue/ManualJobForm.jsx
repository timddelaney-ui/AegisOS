import React, { useState } from "react";
import { toast } from "sonner";
import UnitNumberInput from "../UnitNumberInput";
import { useUnits } from "../../context/UnitContext";
import { apiError, ctApi, ORIGIN_STYLE, parseManualPoints } from "../../lib/ctFatigue";

const box = "border rounded px-1.5 py-0.5 bg-white disabled:bg-[#F3F4F6]";
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Hand-entered depth trace (e.g. from a paper tally). Labelled "manual"; "simulated" only on sandbox reels. */
export default function ManualJobForm({ reelState, canEdit, onCommitted }) {
  const u = useUnits();
  const reel = reelState?.reel || {};
  const [name, setName] = useState("");
  const [jobDate, setJobDate] = useState(today);
  const [origin, setOrigin] = useState("manual");
  const [bhaFt, setBhaFt] = useState(null);
  const [text, setText] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  if (!canEdit) return <p className="text-xs text-[#595959]" data-testid="manual-no-access">Crew role or higher is needed to enter job data.</p>;

  const { points, errors } = parseManualPoints(text, {
    toDepthFt: (x) => u.to(x, "depth"), toPsi: (x) => u.to(x, "pressure"),
  });
  const problems = [...(text.trim() ? errors : [])];
  if (!name.trim()) problems.push("Job name is required.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(jobDate)) problems.push("Job date is required.");
  if (bhaFt === null || bhaFt === undefined) problems.push("BHA length is required (0 if the depth is the CT end).");
  if (origin === "simulated" && !reel.sandbox) problems.push("Simulated data is only allowed on a sandbox reel.");
  if (!reelState?.setup_complete) problems.push("Save a complete String Setup first.");
  const ready = text.trim() && !errors.length && !problems.length;

  async function submit(e) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const res = await ctApi.manualJob(reel.reel_id, {
        name: name.trim(), job_date: jobDate, origin, bha_length_ft: bhaFt, points, notes: notes.trim() || null,
      });
      toast.success(`Manual job "${res?.job?.name || name}" recorded (${res?.job?.event_count ?? 0} bend events). UNVALIDATED.`);
      setName(""); setText(""); setNotes("");
      onCommitted?.(res);
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="space-y-2 text-[11px]" onSubmit={submit} data-testid="ct-manual-form">
      <p className="text-[#595959]">
        Enter a depth trace by hand when there is no DAQ file. Each line: <code>depth, circulating pressure, wellhead pressure, time (s)</code> in
        {" "}{u.label("depth")} and {u.label("pressure")}. Pressures and time are optional (use <code>-</code> or leave blank between commas);
        without times, points are 60 s apart. Include every reversal: bend counts come only from depth changes.
      </p>
      <div className="grid gap-2 sm:grid-cols-4">
        <label className="flex flex-col"><span className="font-bold">Job name *</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className={box} data-testid="manual-name" />
        </label>
        <label className="flex flex-col"><span className="font-bold">Job date *</span>
          <input type="date" value={jobDate} onChange={(e) => setJobDate(e.target.value)} className={box} data-testid="manual-date" />
        </label>
        <label className="flex flex-col"><span className="font-bold">BHA length ({u.label("depth")}) *</span>
          <UnitNumberInput dim="depth" value={bhaFt} onChange={setBhaFt} className={box} data-testid="manual-bha" aria-label="BHA length" />
        </label>
        <label className="flex flex-col"><span className="font-bold">Origin</span>
          <select value={origin} onChange={(e) => setOrigin(e.target.value)} className={box} data-testid="manual-origin">
            <option value="manual">{ORIGIN_STYLE.manual.label}</option>
            <option value="simulated" disabled={!reel.sandbox}>{ORIGIN_STYLE.simulated.label}</option>
          </select>
        </label>
      </div>
      <label className="flex flex-col"><span className="font-bold">Depth trace *</span>
        <textarea rows={8} value={text} onChange={(e) => setText(e.target.value)} className={`${box} font-mono`} data-testid="manual-points"
          placeholder={"# depth, circ, whp, time_s\n0, 0, 0\n2000, 3500, 500\n1900, 3500, 500\n2000, 3600, 500\n0, 0, 0"} />
      </label>
      {text.trim() && <p data-testid="manual-count">{points.length} point{points.length === 1 ? "" : "s"} parsed.</p>}
      <label className="flex flex-col"><span className="font-bold">Notes</span>
        <input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} className={box} />
      </label>
      {problems.length > 0 && text.trim() && (
        <ul className="list-disc pl-5 text-[#856404]" data-testid="manual-problems">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
      )}
      {error && (
        <div className="rounded border border-[#F5C2C7] bg-[#F8D7DA] px-3 py-1.5 text-[#842029]" data-testid="manual-error">
          <b>{error.message}</b>{error.problems?.length ? ` ${error.problems.join("; ")}` : ""}
          {error.duplicate_of && ` Already recorded as "${error.duplicate_of.name}" (${error.duplicate_of.job_id}).`}
        </div>
      )}
      <button type="submit" disabled={!ready || busy} className="rounded bg-[#262626] text-white px-3 py-1 text-xs font-bold disabled:opacity-40" data-testid="manual-submit">
        {busy ? "Saving…" : `Record ${origin} job`}
      </button>
    </form>
  );
}
