import React, { useMemo } from "react";
import { Canvas } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { StressElement } from "./StressStateDiagram";
import UnitNumberInput from "./UnitNumberInput";
import { getStressArrowData } from "../lib/stressState";
import { segmentStress } from "../lib/ctSegmentStress";
import { E_STEEL_PSI } from "../lib/ctPhysics";
import { useUnits } from "../context/UnitContext";

const pct = (v, d = 3) => (Number.isFinite(v) ? `${(v * 100).toFixed(d)} %` : "—");

function SegmentModel({ tensionLabel, bendRadiusIn }) {
  // Illustration only: arch size follows log10(R); straight pipe draws the flattest arch.
  const R = Number(bendRadiusIn);
  const t = R > 0 ? Math.min(Math.max((Math.log10(R) - 1) / 3, 0), 1) : 1;
  const r = 30 + t * 54;
  const cx = 150, cy = 150;
  const a0 = Math.PI * 1.15, a1 = Math.PI * 1.85;
  const pt = (a, rad) => [cx + rad * Math.cos(a), cy + rad * Math.sin(a)];
  const [x0, y0] = pt(a0, r + 8);
  const [x1, y1] = pt(a1, r + 8);
  const [sx, sy] = pt((a0 + a1) / 2, r + 8);
  return (
    <svg viewBox="0 0 300 200" className="w-full h-auto" role="img" aria-label="Coiled tubing segment bending over a reel or gooseneck">
      <path d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`} fill="none" stroke="#64748B" strokeWidth="3" strokeDasharray="4 3" />
      <path d={`M ${x0} ${y0} A ${r + 8} ${r + 8} 0 0 1 ${x1} ${y1}`} fill="none" stroke="#0891B2" strokeWidth="10" strokeLinecap="round" />
      <circle cx={sx} cy={sy} r="6" fill="#F59E0B" stroke="#111" strokeWidth="1.5" />
      <text x={sx} y={sy - 12} textAnchor="middle" fontSize="9" fill="#111" fontWeight="700">Outer fibre</text>
      <line x1={x1} y1={y1} x2={x1 + 40} y2={y1 + 40} stroke="#DC2626" strokeWidth="3" />
      <polygon points={`${x1 + 40},${y1 + 40} ${x1 + 30},${y1 + 38} ${x1 + 38},${y1 + 30}`} fill="#DC2626" />
      <text x={x1 - 60} y={y1 + 56} fontSize="10" fill="#B91C1C" fontWeight="700">F axial {tensionLabel}</text>
      <text x="8" y="192" fontSize="9" fill="#444">Schematic — not to scale</text>
    </svg>
  );
}

function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((m) => m * p).find((m) => m >= v);
}

/**
 * CT segment workbench. A controlled view of the shared stress inputs (hooks/useStressInputs):
 * the same pipe, pressures and axial force as the Von Mises egg, in the user's units.
 */
export default function CTSegmentStressWorkbench({ inputs }) {
  const u = useUnits();
  const { pipe, youngs, setEnteredE, p_i, setPi, p_o, F_axial, setF, bendOptions, bendKey, setBendKey,
    customRadius, setCustomRadius, bendRadiusIn } = inputs;

  const s = useMemo(() => (pipe ? segmentStress({
    od_in: pipe.od_in, wt_in: pipe.wt_in, smys_psi: pipe.smys_psi, youngs_psi: youngs.value,
    p_i_psi: p_i, p_o_psi: p_o, axial_lbf: F_axial, bend_radius_in: bendRadiusIn,
  }) : null), [pipe, youngs.value, p_i, p_o, F_axial, bendRadiusIn]);
  const arrows = useMemo(
    () => (s ? getStressArrowData({ sigma_h: s.hoop, sigma_r: s.radial, sigma_a: s.governing_axial ?? s.axial }) : []),
    [s],
  );

  if (!pipe) {
    return (
      <section className="bg-white border border-[#D4D4D4] rounded-lg p-3" data-testid="ct-segment-workbench" aria-label="CT segment stress workbench">
        <h2 className="text-xs font-bold uppercase tracking-wide text-[#262626]">CT segment workbench</h2>
        <p className="text-xs text-[#856404] mt-1" data-testid="ct-segment-no-pipe">
          No pipe selected. Set an active reel or enter OD, wall and grade above; no default pipe is assumed.
        </p>
      </section>
    );
  }

  const pYield = s?.yield_pressure_psi;
  const pMax = Math.max(niceMax((pYield || 10000) * 1.2), Number(p_i) || 0);
  const fYield = s?.yield_load_lbf || 1;
  const fMax = Math.max(niceMax(fYield), Math.abs(Number(F_axial) || 0));
  const pressureDigits = u.isMetric ? 1 : 0;

  return (
    <section className="bg-white border border-[#D4D4D4] rounded-lg p-3 space-y-3" data-testid="ct-segment-workbench" aria-label="CT segment stress workbench">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-xs font-bold uppercase tracking-wide text-[#262626]">CT segment workbench · outer fibre with bend</h2>
        <span className="text-[10px] text-[#595959]" data-testid="ct-segment-pipe">
          OD {u.fmt(pipe.od_in, "od", { digits: u.isMetric ? 1 : 3 })} · WT {u.fmt(pipe.wt_in, "wt", { digits: u.isMetric ? 2 : 3 })}
          {" · "}{pipe.grade || "grade n/a"} · SMYS {u.fmt(pipe.smys_psi, "stress", { digits: 0 })} · {pipe.label}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        <span className="font-bold text-[#595959]">Young&apos;s modulus E ({u.label("stress")})</span>
        <UnitNumberInput data-testid="ct-segment-e" dim="stress" value={youngs.value}
          onChange={(v) => setEnteredE(v)} placeholder="enter E" className="border rounded px-1.5 py-0.5 w-32" aria-label="Young's modulus" />
        <span className="text-[#595959]">{youngs.source ? `from ${youngs.source}` : "required for the bend check"}</span>
        {!youngs.value && (
          <button type="button" className="underline text-[#0056B3]" data-testid="ct-segment-e-typical"
            onClick={() => setEnteredE(E_STEEL_PSI)}>
            Use {u.fmt(E_STEEL_PSI, "stress", { digits: 0 })} (typical carbon steel; confirm)
          </button>
        )}
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <SegmentModel tensionLabel={u.fmt(F_axial, "force", { digits: u.isMetric ? 1 : 0 })} bendRadiusIn={bendRadiusIn} />
        </div>
        <div>
          <div className="relative h-48 rounded bg-[#0B0D12] overflow-hidden" data-testid="ct-segment-3d">
            {s && (
              <Canvas camera={{ position: [0, 2.5, 6], fov: 40 }} dpr={[1, 1.5]} frameloop="demand">
                <color attach="background" args={["#0B0D12"]} />
                <ambientLight intensity={1.4} />
                <directionalLight position={[4, 5, 6]} intensity={2} />
                <group position={[-1, 0, 0]}><StressElement arrows={arrows} /></group>
                <OrbitControls makeDefault enablePan={false} enableZoom={false} />
              </Canvas>
            )}
            <div className="pointer-events-none absolute left-2 top-2 text-[10px] text-slate-200">
              <span className="text-[#F87171]">σ axial</span> · <span className="text-[#60A5FA]">σ hoop</span> (outer fibre)
            </div>
          </div>
          {s && (
            <dl className="mt-2 text-[11px] tabular-nums grid grid-cols-[1fr_auto] gap-x-2" data-testid="ct-segment-breakdown">
              <dt>Bending strain r<sub>o</sub>/R</dt><dd className="font-bold">{s.bent ? pct(s.bending_strain) : "0 (straight)"}</dd>
              <dt>Yield strain SMYS/E</dt><dd className="font-bold">{pct(s.yield_strain)}</dd>
              <dt>Bending stress</dt>
              <dd className="font-bold">{s.plastic ? "plastic: elastic ±E·r/R not valid" : `± ${u.fmt(s.bending, "stress", { digits: 0 })}`}</dd>
              <dt>Axial F/A</dt><dd className="font-bold">{u.fmt(s.axial, "stress", { digits: 0 })}</dd>
            </dl>
          )}
        </div>
      </div>

      {s ? (
        <>
          {s.plastic && (
            <p className="rounded border border-[#F5C2C7] bg-[#F8D7DA] px-2 py-1 text-[11px] font-bold text-[#842029]" data-testid="ct-segment-plastic">
              PLASTIC BEND: strain {pct(s.bending_strain)} is {s.strain_ratio.toFixed(1)}× the yield strain {pct(s.yield_strain)}.
              The fibre yields on every bend and straighten; this is a low-cycle fatigue cycle, tracked per section in CT Fatigue.
            </p>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]" data-testid="ct-segment-kpis">
            {[
              ["Hoop (outer)", u.fmt(s.hoop, "stress", { digits: 0 })],
              ["Axial F/A", u.fmt(s.axial, "stress", { digits: 0 })],
              ["Bend / yield strain", s.bent ? `${s.strain_ratio.toFixed(2)}×` : "straight"],
              ["Von Mises", s.von_mises == null ? "n/a (plastic)" : u.fmt(s.von_mises, "stress", { digits: 0 })],
              ["% SMYS", s.yield_pct == null ? "> 100 % (plastic)" : `${s.yield_pct.toFixed(1)} %`],
            ].map(([k, v]) => (
              <div key={k} className="rounded border border-[#E5E5E5] px-2 py-1">
                <div className="text-[#595959]">{k}</div>
                <div className={`font-bold tabular-nums ${(k === "% SMYS" && (s.plastic || s.yield_pct >= 80)) ? "text-[#B91C1C]" : ""}`}>{v}</div>
              </div>
            ))}
          </div>
        </>
      ) : (
        <p className="text-xs text-[#856404]" data-testid="ct-segment-need-e">Enter Young&apos;s modulus to check the bend.</p>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        <label className="text-[11px] text-[#262626] block">
          <span className="flex justify-between"><span>Internal pressure (shared with egg)</span><b className="tabular-nums">{u.fmt(p_i, "pressure", { digits: pressureDigits })}</b></span>
          <input type="range" min={0} max={pMax} step={pMax / 400} value={Number(p_i) || 0}
            onChange={(e) => setPi(Number(e.target.value))} className="w-full"
            aria-label={`Internal pressure (${u.label("pressure")})`} data-testid="slider-pressure" />
          <span className="text-[10px] text-[#595959]" data-testid="slider-pressure-range">
            0 – {u.fmt(pMax, "pressure", { digits: pressureDigits })} · inner-wall yield ≈ {pYield ? u.fmt(pYield, "pressure", { digits: pressureDigits }) : "—"}
          </span>
        </label>
        <label className="text-[11px] text-[#262626] block">
          <span className="flex justify-between"><span>Axial force F (shared with egg)</span><b className="tabular-nums">{u.fmt(F_axial, "force", { digits: u.isMetric ? 1 : 0 })}</b></span>
          <input type="range" min={-fMax} max={fMax} step={fMax / 200} value={Number(F_axial) || 0}
            onChange={(e) => setF(Number(e.target.value))} className="w-full"
            aria-label={`Axial force (${u.label("force")})`} data-testid="slider-axial" />
          <span className="text-[10px] text-[#595959]">± yield load {u.fmt(fYield, "force", { digits: u.isMetric ? 1 : 0 })}</span>
        </label>
        <div className="text-[11px] text-[#262626]">
          <label className="block">
            <span>Bend radius (from String Setup)</span>
            <select data-testid="bend-select" value={bendKey} onChange={(e) => setBendKey(e.target.value)} className="w-full border rounded px-1 py-0.5">
              {bendOptions.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}{o.radius_in ? ` · R ${u.fmt(o.radius_in, "bend_radius", { digits: u.isMetric ? 2 : 1 })}` : ""}
                </option>
              ))}
            </select>
          </label>
          {bendKey === "custom" && (
            <label className="mt-1 flex items-center gap-1">
              <span>R ({u.label("bend_radius")})</span>
              <UnitNumberInput data-testid="bend-custom" dim="bend_radius" value={customRadius} onChange={setCustomRadius}
                className="border rounded px-1.5 py-0.5 w-24" aria-label="Custom bend radius" />
            </label>
          )}
          {bendOptions.length <= 2 && (
            <p className="text-[10px] text-[#595959] mt-1">Reel core and gooseneck radii appear here once saved in CT Fatigue › String setup.</p>
          )}
        </div>
      </div>
      <p className="text-[10px] leading-snug text-[#595959]">
        Outer-fibre Lamé hoop and radial stress, axial F/A with the same pipe, pressures and F as the Von Mises egg.
        The bend is checked as strain (r<sub>o</sub>/R against SMYS/E). Reel and gooseneck bends are plastic, so an elastic
        bend stress is not shown for them. Engineering decision-support only, UNVALIDATED: not FEA, not certified sign-off,
        and it does not replace unit safety systems.
      </p>
    </section>
  );
}
