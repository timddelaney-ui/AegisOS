import React, { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import UnitNumberInput from "../UnitNumberInput";
import { useUnits } from "../../context/UnitContext";
import {
  apiError, ctApi, dimForUnit, rowKey, SETUP_NUMBER_KEYS, setupBodyFromForm, setupFormFromState,
} from "../../lib/ctFatigue";

const box = "border rounded px-1.5 py-0.5 w-full bg-white disabled:bg-[#F3F4F6]";
const taperKey = (f) => JSON.stringify({ L: f.total_length_ft, iv: f.intervals });

function Problems({ items, testId, tone = "error" }) {
  if (!items?.length) return null;
  const cls = tone === "error" ? "bg-[#F8D7DA] border-[#F5C2C7] text-[#842029]" : "bg-[#FFF3CD] border-[#FFE69C] text-[#856404]";
  return (
    <ul className={`rounded border px-3 py-1.5 text-[11px] list-disc pl-6 ${cls}`} data-testid={testId}>
      {items.map((p) => <li key={p}>{p}</li>)}
    </ul>
  );
}

/** String Setup for one reel: taper, reel/gooseneck geometry, fatigue model, derating, welds, prior fatigue. */
export default function StringSetupForm({ reelId, state, models, canEdit, onSaved }) {
  const u = useUnits();
  const [form, setForm] = useState(() => setupFormFromState(state));
  const [initialTaper, setInitialTaper] = useState(() => taperKey(setupFormFromState(state)));
  const [confirmed, setConfirmed] = useState(false);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState([]);
  const [pendingReevaluate, setPendingReevaluate] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const f = setupFormFromState(state);
    setForm(f);
    setInitialTaper(taperKey(f));
    setConfirmed(false);
    setPendingReevaluate(null);
  }, [state]);

  const grades = useMemo(() => models?.grades || {}, [models]);
  const fields = models?.setup_fields || {};
  const spec = (models?.models || []).find((m) => m.model_id === form.model_id);
  const locks = state?.locks || {};
  const taperDirty = taperKey(form) !== initialTaper;
  const taperStale = !state?.setup?.taper_hash
    || (state?.problems || []).some((p) => p.includes("changed since String Setup"));
  const needTaper = taperDirty || taperStale;

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setParam = (k, v) => setForm((f) => ({ ...f, params: { ...f.params, [k]: v } }));
  const setRow = (list, i, k, v) => setForm((f) => ({ ...f, [list]: f[list].map((r, j) => (j === i ? { ...r, [k]: v } : r)) }));
  const addRow = (list, row) => setForm((f) => ({ ...f, [list]: [...f[list], { ...row, _k: rowKey() }] }));
  const delRow = (list, i) => setForm((f) => ({ ...f, [list]: f[list].filter((_, j) => j !== i) }));

  async function save(reevaluate = false) {
    const { body, errors: errs } = setupBodyFromForm(form, {
      includeTaper: confirmed || needTaper, models: models?.models || [], reason: reason.trim(), reevaluate,
    });
    if (needTaper && !confirmed) {
      errs.unshift("Tick the taper confirmation: OD, wall thickness and grade must be confirmed for every interval.");
    }
    setErrors(errs);
    if (errs.length) return;
    setBusy(true);
    try {
      const next = await ctApi.saveSetup(reelId, body);
      toast.success(`String setup saved (revision ${next?.setup?.revision ?? "?"}).`);
      setReason("");
      setErrors([]);
      onSaved?.(next);
    } catch (err) {
      const e = apiError(err);
      if (e.requires === "reevaluate_history") {
        setPendingReevaluate(e.message);
      } else {
        setErrors([e.message, ...e.problems]);
      }
    } finally {
      setBusy(false);
    }
  }

  const str = state?.string;
  return (
    <form className="space-y-3" data-testid="ct-setup-form" onSubmit={(e) => { e.preventDefault(); save(false); }}>
      {!canEdit && (
        <p className="rounded border border-[#D4D4D4] bg-[#F3F4F6] px-3 py-1.5 text-[11px]" data-testid="setup-readonly">
          Read-only: a Supervisor or higher can change String Setup.
        </p>
      )}
      <Problems items={state?.problems} testId="setup-state-problems" tone="warn" />
      {str && (
        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-1 text-[11px] rounded border border-[#E5E5E5] bg-white p-2" data-testid="setup-string-summary">
          <dt className="text-[#595959]">Sections</dt><dd className="font-bold">{str.n_sections} × {u.fmt(str.section_length_ft, "depth", { digits: 1 })}</dd>
          <dt className="text-[#595959]">Live string</dt><dd className="font-bold">{u.fmt(str.length_ft, "depth", { digits: 0 })}</dd>
          <dt className="text-[#595959]">Cut from core end</dt><dd className="font-bold">{u.fmt(str.core_offset_ft, "depth", { digits: 1 })}</dd>
          <dt className="text-[#595959]">Deepest pipe end</dt><dd className="font-bold">{u.fmt(str.max_pipe_end_depth_ft, "depth", { digits: 0 })}</dd>
          <dt className="text-[#595959]">Reel layers</dt>
          <dd className="font-bold col-span-3">
            {(str.reel_layers || []).length} · innermost R {u.fmt(str.reel_layers?.[0]?.radius_in, "bend_radius", { digits: u.isMetric ? 3 : 1 })}
            {" "}· outermost R {u.fmt(str.reel_layers?.[str.reel_layers.length - 1]?.radius_in, "bend_radius", { digits: u.isMetric ? 3 : 1 })}
          </dd>
        </dl>
      )}

      <fieldset disabled={!canEdit || busy} className="space-y-3">
        <section className="rounded border border-[#D4D4D4] bg-white p-2 space-y-2" aria-labelledby="taper-h">
          <h3 id="taper-h" className="text-xs font-bold uppercase">Taper (OD, wall, grade by section)</h3>
          <p className="text-[10px] text-[#595959]">
            Positions are ft from the <b>current reel-core end</b> toward the downhole end, as in Reels. The reel manager stores
            2.0&quot; × 0.175&quot; QT-900 when nothing is entered: check every value against the mill / tally record.
          </p>
          <label className="flex items-center gap-2 text-[11px]">
            <span className="w-40">String length ({u.label("depth")})</span>
            <UnitNumberInput dim="depth" value={form.total_length_ft} onChange={(v) => set("total_length_ft", v)}
              className={`${box} max-w-[10rem]`} disabled={locks.total_length_ft} data-testid="setup-length" aria-label="String length" />
            {locks.total_length_ft && <span className="text-[10px] text-[#856404]">Locked while jobs are applied: record a cut instead.</span>}
          </label>
          <div className="overflow-x-auto">
            <table className="min-w-full text-[11px]" data-testid="setup-taper-table">
              <thead><tr className="text-left text-[#595959]">
                <th className="pr-1">From ({u.label("depth")})</th><th className="pr-1">To ({u.label("depth")})</th>
                <th className="pr-1">OD ({u.label("od")})</th><th className="pr-1">Wall ({u.label("wt")})</th>
                <th className="pr-1">Grade</th><th className="pr-1">SMYS ({u.label("stress")})</th><th />
              </tr></thead>
              <tbody>
                {form.intervals.map((iv, i) => {
                  const known = grades[String(iv.grade || "").toUpperCase()];
                  return (
                    <tr key={iv._k}>
                      <td className="pr-1"><UnitNumberInput dim="depth" value={iv.start_md_ft} onChange={(v) => setRow("intervals", i, "start_md_ft", v)} className={box} aria-label={`Interval ${i + 1} start`} /></td>
                      <td className="pr-1"><UnitNumberInput dim="depth" value={iv.end_md_ft} onChange={(v) => setRow("intervals", i, "end_md_ft", v)} className={box} aria-label={`Interval ${i + 1} end`} /></td>
                      <td className="pr-1"><UnitNumberInput dim="od" value={iv.od_in} onChange={(v) => setRow("intervals", i, "od_in", v)} className={box} aria-label={`Interval ${i + 1} OD`} /></td>
                      <td className="pr-1"><UnitNumberInput dim="wt" value={iv.wt_in} onChange={(v) => setRow("intervals", i, "wt_in", v)} className={box} aria-label={`Interval ${i + 1} wall`} /></td>
                      <td className="pr-1">
                        <select value={known || !iv.grade ? String(iv.grade || "").toUpperCase() : "__other"} className={box}
                          aria-label={`Interval ${i + 1} grade`} data-testid={`setup-grade-${i}`}
                          onChange={(e) => setRow("intervals", i, "grade", e.target.value === "__other" ? "Other" : e.target.value)}>
                          <option value="">Select…</option>
                          {Object.keys(grades).map((g) => <option key={g} value={g}>{g}</option>)}
                          <option value="__other">Other…</option>
                        </select>
                        {!known && iv.grade && (
                          <input value={iv.grade} onChange={(e) => setRow("intervals", i, "grade", e.target.value)} className={`${box} mt-0.5`}
                            aria-label={`Interval ${i + 1} grade name`} placeholder="grade name" />
                        )}
                      </td>
                      <td className="pr-1">
                        <UnitNumberInput dim="stress" value={iv.smys_psi} onChange={(v) => setRow("intervals", i, "smys_psi", v)} className={box}
                          placeholder={known ? `${u.fmt(known, "stress", { digits: 0 })} (grade)` : "required"} aria-label={`Interval ${i + 1} SMYS`} />
                      </td>
                      <td><button type="button" className="text-[#C00000] px-1" onClick={() => delRow("intervals", i)} aria-label={`Remove interval ${i + 1}`}>×</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <button type="button" className="text-[11px] underline text-[#0056B3]" data-testid="setup-add-interval"
            onClick={() => addRow("intervals", {
              start_md_ft: form.intervals.length ? form.intervals[form.intervals.length - 1].end_md_ft : 0,
              end_md_ft: null, od_in: null, wt_in: null, grade: "", smys_psi: null,
            })}>+ Add interval</button>
          <label className={`flex items-start gap-2 text-[11px] rounded px-2 py-1 ${needTaper ? "bg-[#FFF3CD]" : ""}`}>
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} data-testid="setup-taper-confirm" className="mt-0.5" />
            <span>
              I confirm the length, OD, wall thickness and grade of every interval are the real values for this reel
              {needTaper ? <b> (required{taperDirty ? ": taper edited" : ": not yet confirmed for String Setup"})</b> : " (re-confirm to save the taper again)"}.
            </span>
          </label>
        </section>

        <section className="rounded border border-[#D4D4D4] bg-white p-2" aria-labelledby="geom-h">
          <h3 id="geom-h" className="text-xs font-bold uppercase mb-1">Reel, gooseneck and tracking</h3>
          <div className="grid gap-2 sm:grid-cols-3">
            {SETUP_NUMBER_KEYS.filter((k) => fields[k]).map((k) => {
              const f = fields[k];
              const dim = dimForUnit(f.unit);
              const locked = k === "section_length_ft" && locks.section_length_ft;
              const shownUnit = dim ? u.label(dim) : f.unit;
              const lo = dim ? u.fmt(f.min, dim, { suffix: false }) : f.min;
              const hi = dim ? u.fmt(f.max, dim, { suffix: false }) : f.max;
              return (
                <label key={k} className="text-[11px] flex flex-col">
                  <span className="font-bold">{f.description}{f.required ? " *" : ""} ({shownUnit})</span>
                  <UnitNumberInput dim={dim || undefined} value={form[k]} onChange={(v) => set(k, v)} className={box}
                    disabled={locked} data-testid={`setup-${k}`} aria-label={f.description} />
                  <span className="text-[10px] text-[#595959]">{locked ? "Locked while jobs are applied." : `${lo} – ${hi}`}</span>
                </label>
              );
            })}
          </div>
        </section>

        <section className="rounded border border-[#D4D4D4] bg-white p-2 space-y-2" aria-labelledby="model-h">
          <h3 id="model-h" className="text-xs font-bold uppercase">Fatigue model (plastic strain, swappable)</h3>
          <select value={form.model_id} onChange={(e) => set("model_id", e.target.value)} className={`${box} max-w-md`} data-testid="setup-model" aria-label="Fatigue model">
            <option value="">Select a model…</option>
            {(models?.models || []).map((m) => <option key={m.model_id} value={m.model_id}>{m.title}</option>)}
          </select>
          {spec && (
            <>
              <p className="text-[10px] font-mono bg-[#F3F4F6] rounded px-2 py-1 break-words" data-testid="setup-model-equation">{spec.equation}</p>
              <p className="text-[10px] text-[#856404]">
                No default coefficients. Enter values from a cited source (supplier test data or a published test report) and name it.
                Results stay UNVALIDATED.
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                {spec.parameters.map((p) => (
                  <label key={p.name} className="text-[11px] flex flex-col">
                    <span className="font-bold">{p.description || p.name}{p.required ? " *" : ""}{p.unit && p.unit !== "-" && p.unit !== "text" && p.name !== "points" ? ` (${p.unit === "psi" ? u.label("stress") : p.unit})` : ""}</span>
                    {p.name === "points" ? (
                      <textarea rows={4} value={form.points_text} onChange={(e) => set("points_text", e.target.value)} className={`${box} font-mono`}
                        placeholder={"strain range, cycles to failure (one pair per line)"} data-testid="setup-points" />
                    ) : p.unit === "text" ? (
                      <input value={form.params[p.name] || ""} onChange={(e) => setParam(p.name, e.target.value)} className={box} data-testid={`setup-param-${p.name}`} />
                    ) : (
                      <UnitNumberInput dim={p.unit === "psi" ? "stress" : undefined} value={form.params[p.name] ?? null}
                        onChange={(v) => setParam(p.name, v)} className={box} data-testid={`setup-param-${p.name}`} />
                    )}
                    {p.max !== undefined && p.name !== "points" && p.unit !== "text" && (
                      <span className="text-[10px] text-[#595959]">
                        {p.unit === "psi" ? `${u.fmt(p.min_exclusive, "stress", { suffix: false })} < x ≤ ${u.fmt(p.max, "stress", { suffix: false })}` : `${p.min_exclusive} < x ≤ ${p.max}`}
                      </span>
                    )}
                  </label>
                ))}
              </div>
              <details className="text-[10px] text-[#595959]">
                <summary>Method references</summary>
                <ul className="list-disc pl-5">{spec.citations.map((c) => <li key={c}>{c}</li>)}</ul>
              </details>
            </>
          )}
        </section>

        <section className="rounded border border-[#D4D4D4] bg-white p-2 space-y-2" aria-labelledby="der-h">
          <h3 id="der-h" className="text-xs font-bold uppercase">Pressure effect</h3>
          <label className="flex items-center gap-2 text-[11px]">
            <input type="checkbox" checked={form.derating_enabled} onChange={(e) => set("derating_enabled", e.target.checked)} data-testid="setup-derating" />
            Apply a pressure derating table (life factor vs pressure)
          </label>
          {!form.derating_enabled && <p className="text-[10px] text-[#856404]">Pressure effect NOT modeled. Event pressures are still recorded.</p>}
          {form.derating_enabled && (
            <div className="grid gap-2 sm:grid-cols-3 text-[11px]">
              <label className="flex flex-col"><span className="font-bold">Basis *</span>
                <select value={form.derating_basis} onChange={(e) => set("derating_basis", e.target.value)} className={box}>
                  <option value="">Select…</option>
                  <option value="hoop_ratio">x = hoop stress / SMYS</option>
                  <option value="pressure_psi">x = circulating pressure (psi)</option>
                </select>
              </label>
              <label className="flex flex-col"><span className="font-bold">Points * (x, life factor 0–1 per line)</span>
                <textarea rows={4} value={form.derating_points_text} onChange={(e) => set("derating_points_text", e.target.value)} className={`${box} font-mono`} />
              </label>
              <label className="flex flex-col"><span className="font-bold">Source *</span>
                <input value={form.derating_source} onChange={(e) => set("derating_source", e.target.value)} className={box} placeholder="citation / test report" />
              </label>
            </div>
          )}
        </section>

        <section className="rounded border border-[#D4D4D4] bg-white p-2 space-y-2" aria-labelledby="welds-h">
          <h3 id="welds-h" className="text-xs font-bold uppercase">Welds and prior fatigue</h3>
          <p className="text-[10px] text-[#595959]">
            Positions are {u.label("depth")} from the <b>original</b> reel-core end (material position; unchanged by cuts).
            {Number(str?.core_offset_ft) > 0 && ` ${u.fmt(str.core_offset_ft, "depth", { digits: 1 })} has been cut from the core end.`}
          </p>
          <table className="text-[11px]" data-testid="setup-welds">
            <thead><tr className="text-left text-[#595959]"><th>Weld at ({u.label("depth")})</th><th>Life factor (0–1]</th><th>Label</th><th /></tr></thead>
            <tbody>
              {form.welds.map((w, i) => (
                <tr key={w._k}>
                  <td className="pr-1"><UnitNumberInput dim="depth" value={w.position_ft} onChange={(v) => setRow("welds", i, "position_ft", v)} className={box} aria-label={`Weld ${i + 1} position`} /></td>
                  <td className="pr-1"><UnitNumberInput value={w.life_factor} onChange={(v) => setRow("welds", i, "life_factor", v)} className={box} aria-label={`Weld ${i + 1} life factor`} /></td>
                  <td className="pr-1"><input value={w.label} onChange={(e) => setRow("welds", i, "label", e.target.value)} className={box} aria-label={`Weld ${i + 1} label`} /></td>
                  <td><button type="button" className="text-[#C00000] px-1" onClick={() => delRow("welds", i)} aria-label={`Remove weld ${i + 1}`}>×</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="button" className="text-[11px] underline text-[#0056B3]" onClick={() => addRow("welds", { position_ft: null, life_factor: null, label: "" })}>+ Add weld</button>
          <table className="text-[11px]" data-testid="setup-prior">
            <thead><tr className="text-left text-[#595959]"><th>From ({u.label("depth")})</th><th>To ({u.label("depth")})</th><th>Damage fraction (0–5)</th><th /></tr></thead>
            <tbody>
              {form.prior_fatigue.map((p, i) => (
                <tr key={p._k}>
                  <td className="pr-1"><UnitNumberInput dim="depth" value={p.start_ft} onChange={(v) => setRow("prior_fatigue", i, "start_ft", v)} className={box} aria-label={`Prior ${i + 1} from`} /></td>
                  <td className="pr-1"><UnitNumberInput dim="depth" value={p.end_ft} onChange={(v) => setRow("prior_fatigue", i, "end_ft", v)} className={box} aria-label={`Prior ${i + 1} to`} /></td>
                  <td className="pr-1"><UnitNumberInput value={p.damage} onChange={(v) => setRow("prior_fatigue", i, "damage", v)} className={box} aria-label={`Prior ${i + 1} damage`} /></td>
                  <td><button type="button" className="text-[#C00000] px-1" onClick={() => delRow("prior_fatigue", i)} aria-label={`Remove prior fatigue ${i + 1}`}>×</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="button" className="text-[11px] underline text-[#0056B3]" onClick={() => addRow("prior_fatigue", { start_ft: null, end_ft: null, damage: null })}>+ Add prior fatigue range</button>
          <p className="text-[10px] text-[#595959]">Prior fatigue is labelled <b>manual</b> in the damage chart.</p>
        </section>

        <label className="flex flex-col text-[11px]">
          <span className="font-bold">Reason for change (kept in revision history)</span>
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} className={box} data-testid="setup-reason" />
        </label>
        <Problems items={errors} testId="setup-errors" />
        {pendingReevaluate && (
          <div className="rounded border border-[#FFE69C] bg-[#FFF3CD] px-3 py-2 text-[11px] space-y-1" data-testid="setup-reevaluate">
            <p className="font-bold">{pendingReevaluate}</p>
            <p>The recorded bend events are kept; their damage is recalculated with the new setup. The old setup stays in the revision history.</p>
            <div className="flex gap-2">
              <button type="button" className="rounded bg-[#856404] text-white px-2 py-0.5 font-bold" data-testid="setup-reevaluate-confirm"
                onClick={() => { setPendingReevaluate(null); save(true); }}>Re-evaluate history and save</button>
              <button type="button" className="rounded border px-2 py-0.5" onClick={() => setPendingReevaluate(null)}>Cancel</button>
            </div>
          </div>
        )}
        <button type="submit" className="rounded bg-[#262626] text-white px-3 py-1 text-xs font-bold disabled:opacity-50" data-testid="setup-save">
          {busy ? "Saving…" : "Save String Setup"}
        </button>
      </fieldset>
    </form>
  );
}
