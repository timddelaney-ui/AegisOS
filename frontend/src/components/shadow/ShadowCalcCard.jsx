import React, { useMemo, useState } from "react";
import { CATEGORIES, pctDelta, classifyDelta } from "../../lib/shadow/variance";
import DeltaBadge from "./DeltaBadge";
import DeltaGauge from "./DeltaGauge";

/**
 * One comparison input card. `fields` drive the Aegis-side calculation; the user
 * enters the legacy/measured reference and sees the live delta before logging it.
 */
export default function ShadowCalcCard({ category, fields, compute, unit, onRecord, disabled }) {
  const cfg = CATEGORIES[category];
  const [vals, setVals] = useState(() => Object.fromEntries(fields.map((f) => [f.key, f.default])));
  const metric = cfg.metrics[0];
  const [reference, setReference] = useState("");

  const [confirmed, setConfirmed] = useState(false);
  const aegis = useMemo(() => confirmed ? compute(vals) : null, [compute, vals, confirmed]);
  const delta = pctDelta(aegis, reference);
  const status = classifyDelta(delta);
  const ready = delta != null && Number.isFinite(aegis);

  return (
    <section className="cab-card p-4" data-testid={`shadow-card-${category}`}>
      <h3 className="text-sm font-bold text-white">{metric} · Unverified</h3>
      <p className="mb-3 text-xs text-slate-400">vs {cfg.reference}</p>
      <div className="grid grid-cols-2 gap-2">
        {fields.map((f) => (
          <label key={f.key} className="block">
            <span className="cab-label">{f.label}</span>
            <input className="cab-input" type="number" inputMode="decimal" step={f.step || "any"} value={vals[f.key]}
              onChange={(e) => { setConfirmed(false); setVals({ ...vals, [f.key]: e.target.value }); }} data-testid={`${category}-${f.key}`} />
          </label>
        ))}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <label className="block">
          <span className="cab-label">Aegis ({unit})</span>
          <output className="cab-input block">{Number.isFinite(aegis) ? aegis.toFixed(3) : "—"}</output>
        </label>
        <label className="block">
          <span className="cab-label">Reference ({unit})</span>
          <input className="cab-input" type="number" inputMode="decimal" value={reference} onChange={(e) => { setConfirmed(false); setReference(e.target.value); }} data-testid={`${category}-reference`} />
        </label>
      </div>
      <label className="flex min-h-12 items-center gap-2 text-sm">
        <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} data-testid={`${category}-confirm`} />
        I confirm inputs, units and equivalent reference conditions.
      </label>
      {confirmed && !ready && <p role="alert">Check positive inputs and a nonzero reference. Percent difference requires a valid baseline.</p>}
      <div className="mt-3 flex items-center justify-between gap-3">
        <DeltaBadge delta={delta} status={status} />
        <button type="button" className="cab-btn disabled:opacity-40" disabled={disabled || !ready}
          onClick={() => { if (onRecord({ category, metric, aegis, reference, unit, note: JSON.stringify(vals) })) { setReference(""); setConfirmed(false); } }} data-testid={`${category}-record`}>
          Log comparison
        </button>
      </div>
      <div className="mt-2"><DeltaGauge delta={delta} status={status} /></div>
    </section>
  );
}
