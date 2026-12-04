import React, { useMemo, useState, useEffect, useRef } from "react";
import { Phase1PageHeader } from "../components/Phase1Header";
import { useStressInputs } from "../hooks/useStressInputs";
import { useUnits } from "../context/UnitContext";
import { GRADE_SMYS, triaxialVonMises, vmEnvelope } from "../lib/ctPhysics";
import { AlertTriangle, Volume2, VolumeX } from "lucide-react";
import ShareLinksButton from "../components/ShareLinksButton";
import StressStateDiagram from "../components/StressStateDiagram";
import CTSegmentStressWorkbench from "../components/CTSegmentStressWorkbench";
import UnitNumberInput from "../components/UnitNumberInput";
import { EngineeringDisclaimer } from "../components/AdvisoryDisclaimer";

const PAD = 44;
const W = 680, H = 380;

const num = (v, def = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
};

// Symmetric ticks in display units; integer stepping avoids float drift ("-0").
function niceTicks(maxAbs) {
  if (!(maxAbs > 0)) return [];
  const step = Math.pow(10, Math.floor(Math.log10(maxAbs))) / 2;
  const ticks = [];
  for (let i = Math.ceil(-maxAbs / step); i * step <= maxAbs; i += 1) ticks.push(i * step);
  return ticks;
}

const tickLabel = (t) => (Math.abs(t) >= 1000 ? `${(t / 1000).toFixed(0)}k` : `${Number(t.toFixed(1))}`);

export default function VonMisesPage() {
  // One shared input source for the egg, the stress-state diagram and the CT segment workbench.
  const inputs = useStressInputs();
  const { activeReel, seed, depth, setDepth, p_i, setPi, p_o, setPo, F_axial, setF,
    manual, setManual, pipe, problems, notes } = inputs;
  const u = useUnits();
  const [muted, setMuted] = useState(() => {
    try { return localStorage.getItem("coilaegis_vm_muted") === "1"; } catch { return false; }
  });
  const nearLimitRef = useRef(false);

  const dp = num(p_i) - num(p_o);
  const stress = useMemo(() => (pipe ? triaxialVonMises({
    OD: pipe.od_in, WT: pipe.wt_in, p_i: num(p_i), p_o: num(p_o), F_axial: num(F_axial), smys: pipe.smys_psi,
  }) : null), [pipe, p_i, p_o, F_axial]);

  const env80  = useMemo(() => (pipe ? vmEnvelope({ OD: pipe.od_in, WT: pipe.wt_in, smys: pipe.smys_psi, p_o: num(p_o), utilization_target: 1.0 }) : []),  [pipe, p_o]);
  const env100 = useMemo(() => (pipe ? vmEnvelope({ OD: pipe.od_in, WT: pipe.wt_in, smys: pipe.smys_psi, p_o: num(p_o), utilization_target: 1.25 }) : []), [pipe, p_o]);

  // Compute plot ranges from envelope — symmetric around origin for a proper egg
  const { xMin, xMax, yMin, yMax } = useMemo(() => {
    const pts = env100;
    if (!pts.length) return { xMin: -5000, xMax: 5000, yMin: -50000, yMax: 50000 };
    const xMax = Math.max(...pts.map((p) => Math.abs(p.dp))) * 1.15;
    const yMax = Math.max(...pts.map((p) => Math.abs(p.F_axial))) * 1.15;
    return { xMin: -xMax, xMax, yMin: -yMax, yMax };
  }, [env100]);

  const toSvg = (dpv, Fv) => ({
    x: PAD + ((dpv - xMin) / (xMax - xMin)) * (W - 2 * PAD),
    y: H - PAD - ((Fv - yMin) / (yMax - yMin)) * (H - 2 * PAD),
  });

  const envPath = (env) => env.map((p, i) => {
    const { x, y } = toSvg(p.dp, p.F_axial);
    return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ") + " Z";

  const op = stress ? toSvg(stress.dp, num(F_axial)) : { x: PAD, y: H / 2 };
  const util = stress?.utilization || 0;
  const alert = util >= 0.95;
  const warn = util >= 0.80;

  // Audio chirp when operating point first enters the 95%-of-80%-SMYS band.
  useEffect(() => {
    const wasNear = nearLimitRef.current;
    nearLimitRef.current = alert;
    if (alert && !wasNear && !muted) {
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const o = ctx.createOscillator(); const g = ctx.createGain();
        o.type = "square"; o.frequency.value = 880;
        g.gain.value = 0.08;
        o.connect(g); g.connect(ctx.destination);
        o.start();
        setTimeout(() => { try { o.stop(); ctx.close(); } catch (e) { console.debug("[VonMises] oscillator teardown failed", e?.message); } }, 220);
      } catch (e) { console.debug("[VonMises] audio unsupported", e?.message); }
    }
  }, [alert, muted]);

  // Nice tick marks, chosen in the user's units (psi/lbf or MPa/kN) and plotted in canonical units.
  const xTicks = niceTicks(Math.abs(u.from(xMax, "pressure")));
  const yTicks = niceTicks(Math.abs(u.from(yMax, "force")));

  return (
    <div className="min-h-screen ca-console-shell relative">
      <p className="job-muted px-3 py-2">Initial snapshot / Depth: {seed.sources.depth}; internal pressure: {seed.sources.internalPress}; external pressure: {seed.sources.annulusPress}; axial force: {seed.telemetry?.axial_force_lbf != null ? seed.sources.axial_force_lbf : "manual default"}. Results are calculated, not live readings.</p>
      <div className="relative z-10">
      <Phase1PageHeader title="API RP 5C7 Triaxial · Von Mises Egg" subtitle="Thick-wall Lamé · 80 % SMYS working limit · 100 % SMYS yield · [API RP 5C7 §4.2.1 / ISO 13628-7]" right={
        <div className="flex items-center gap-1">
          <button
            data-testid="vm-mute-toggle"
            onClick={() => {
              const next = !muted;
              setMuted(next);
              try { localStorage.setItem("coilaegis_vm_muted", next ? "1" : "0"); } catch (e) { console.debug("[VonMises] localStorage write failed", e?.message); }
            }}
            title={muted ? "Enable 95% warning chirp" : "Mute 95% warning chirp"}
            className="text-[10px] font-bold px-2 py-0.5 rounded bg-white/10 border border-white/20 hover:bg-white/20 flex items-center gap-1"
          >
            {muted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
          </button>
          <ShareLinksButton scope="stress" targetId={activeReel?.reel_id} reelId={activeReel?.reel_id} compact />
        </div>
      } />
      <div className="max-w-6xl mx-auto p-2 space-y-2">
        {!activeReel && (
          <div className="bg-[#FFF3CD] text-[#856404] text-[11px] rounded p-2 border border-[#FFE69C] space-y-1" data-testid="vm-manual-pipe">
            <p>No active reel. No default pipe is assumed: enter the pipe here or set an active reel in <b>Reels</b>.</p>
            <div className="grid gap-2 sm:grid-cols-4">
              <label className="flex flex-col"><span className="font-bold text-[10px] uppercase">OD ({u.label("od")})</span>
                <UnitNumberInput data-testid="vm-manual-od" dim="od" value={manual.od_in}
                  onChange={(v) => setManual((m) => ({ ...m, od_in: v }))} className="border rounded px-1.5 py-0.5 bg-white" />
              </label>
              <label className="flex flex-col"><span className="font-bold text-[10px] uppercase">Wall ({u.label("wt")})</span>
                <UnitNumberInput data-testid="vm-manual-wt" dim="wt" value={manual.wt_in}
                  onChange={(v) => setManual((m) => ({ ...m, wt_in: v }))} className="border rounded px-1.5 py-0.5 bg-white" />
              </label>
              <label className="flex flex-col"><span className="font-bold text-[10px] uppercase">Grade</span>
                <select data-testid="vm-manual-grade" value={manual.grade}
                  onChange={(e) => setManual((m) => ({ ...m, grade: e.target.value }))} className="border rounded px-1 py-0.5 bg-white">
                  <option value="">Select…</option>
                  {Object.keys(GRADE_SMYS).map((g) => <option key={g} value={g}>{g}</option>)}
                  <option value="Other">Other (enter SMYS)</option>
                </select>
              </label>
              <label className="flex flex-col"><span className="font-bold text-[10px] uppercase">SMYS ({u.label("stress")})</span>
                <UnitNumberInput data-testid="vm-manual-smys" dim="stress" value={manual.smys_psi}
                  placeholder={GRADE_SMYS[manual.grade] ? `${u.fmt(GRADE_SMYS[manual.grade], "stress", { digits: 0 })} from grade` : "required"}
                  onChange={(v) => setManual((m) => ({ ...m, smys_psi: v }))} className="border rounded px-1.5 py-0.5 bg-white" />
              </label>
            </div>
          </div>
        )}
        {problems.length > 0 && (
          <ul className="bg-[#F8D7DA] text-[#842029] text-[11px] rounded p-2 border border-[#F5C2C7] list-disc pl-5" data-testid="vm-pipe-problems">
            {problems.map((p) => <li key={p}>{p}</li>)}
          </ul>
        )}
        {notes.map((n) => (
          <p key={n} className="text-[10px] text-[#856404]" data-testid="vm-pipe-note">{n}</p>
        ))}

        {/* Combined input + metric strip */}
        <div className="bg-white border border-[#D4D4D4] rounded-lg p-2">
          <div className="grid gap-2 sm:grid-cols-8 text-[11px]">
            <label className="flex flex-col"><span className="font-bold text-[#595959] text-[10px] uppercase">Depth {u.label("depth")}</span>
              <input data-testid="vm-depth" type="number"
                value={Number(u.from(depth, "depth").toFixed(1))}
                onChange={(e) => setDepth(u.to(num(e.target.value), "depth"))}
                className="border rounded px-1.5 py-0.5" />
            </label>
            <label className="flex flex-col"><span className="font-bold text-[#595959] text-[10px] uppercase">P int ({u.label("pressure")})</span>
              <input data-testid="vm-pi" type="number"
                value={Number(u.from(num(p_i), "pressure").toFixed(1))}
                onChange={(e) => setPi(u.to(num(e.target.value), "pressure"))}
                className="border rounded px-1.5 py-0.5" />
            </label>
            <label className="flex flex-col"><span className="font-bold text-[#595959] text-[10px] uppercase">P ext ({u.label("pressure")})</span>
              <input data-testid="vm-po" type="number"
                value={Number(u.from(num(p_o), "pressure").toFixed(1))}
                onChange={(e) => setPo(u.to(num(e.target.value), "pressure"))}
                className="border rounded px-1.5 py-0.5" />
            </label>
            <label className="flex flex-col"><span className="font-bold text-[#595959] text-[10px] uppercase">F axial ({u.label("force")})</span>
              <input data-testid="vm-fax" type="number"
                value={Number(u.from(num(F_axial), "force").toFixed(1))}
                onChange={(e) => setF(u.to(num(e.target.value), "force"))}
                className="border rounded px-1.5 py-0.5" />
            </label>
            <div className={`flex flex-col rounded px-1.5 py-0.5 ${alert ? "bg-[#F8D7DA] animate-pulse" : warn ? "bg-[#FFF3CD]" : "bg-[#FFF7EF]"}`}>
              <span className="font-bold text-[9px] uppercase text-[#595959]">Von Mises</span>
              <span className="font-bold tabular-nums text-[12px]" data-testid="vm-value">{stress?.von_mises != null ? u.fmt(stress.von_mises, "stress", { digits: 0 }) : "—"}</span>
            </div>
            <div className={`flex flex-col rounded px-1.5 py-0.5 ${alert ? "bg-[#F8D7DA]" : warn ? "bg-[#FFF3CD]" : "bg-[#FFF7EF]"}`}>
              <span className="font-bold text-[9px] uppercase text-[#595959]">% 80% SMYS</span>
              <span className="font-bold tabular-nums text-[12px]" data-testid="vm-util">{stress ? `${(util * 100).toFixed(1)}%` : "—"}</span>
            </div>
            <div className="flex flex-col">
              <span className="font-bold text-[9px] uppercase text-[#595959]">Δp · σh · σa</span>
              <span className="tabular-nums text-[11px]">{u.fmt(dp, "pressure", { digits: u.isMetric ? 1 : 0, suffix: false })} · {u.fmt(stress?.sigma_h, "stress", { digits: 0, suffix: false })} · {u.fmt(stress?.sigma_a, "stress", { digits: 0, suffix: false })}</span>
            </div>
            <div className="flex flex-col">
              <span className="font-bold text-[9px] uppercase text-[#595959]">Pipe</span>
              <span className="text-[11px]" data-testid="vm-pipe">{pipe
                ? <>OD {u.fmt(pipe.od_in, "od", { digits: u.isMetric ? 1 : 3 })} · WT {u.fmt(pipe.wt_in, "wt", { digits: u.isMetric ? 2 : 3 })} · {pipe.grade || "grade n/a"} · SMYS {u.fmt(pipe.smys_psi, "stress", { digits: 0 })}</>
                : "not set"}</span>
            </div>
          </div>
          {alert && (
            <p className="mt-1 text-[11px] font-bold text-[#C00000] flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" />Operating point crossed 95% of 80% SMYS working limit. [API RP 5C7 §4.2.1 / ISO 13628-7]</p>
          )}
        </div>

        <EngineeringDisclaimer />
        <CTSegmentStressWorkbench inputs={inputs} />
        <StressStateDiagram
          stress={stress}
          formatStress={(value) => u.fmt(value, "stress", { digits: 1 })}
        />

        <div className="bg-white border border-[#D4D4D4] rounded-lg p-1">
          {!pipe ? (
            <p className="text-[11px] text-[#595959] p-3" data-testid="vm-egg-empty">The envelope is drawn once the pipe OD, wall and SMYS are known.</p>
          ) : (
          <svg data-testid="vm-egg-svg" viewBox={`0 0 ${W} ${H}`} className="w-full h-auto">
            <rect x={PAD} y={PAD} width={W - 2 * PAD} height={H - 2 * PAD} fill="#FAFAFA" stroke="#E5E5E5" />
            {/* grid */}
            {xTicks.map((t, i) => (
              <g key={`x${i}`}>
                <line x1={toSvg(u.to(t, "pressure"), 0).x} y1={PAD} x2={toSvg(u.to(t, "pressure"), 0).x} y2={H - PAD} stroke="#EDEDED" />
                <text x={toSvg(u.to(t, "pressure"), 0).x} y={H - PAD + 12} textAnchor="middle" fontSize="9" fill="#8B8B8B">{tickLabel(t)}</text>
              </g>
            ))}
            {yTicks.map((t, i) => (
              <g key={`y${i}`}>
                <line x1={PAD} y1={toSvg(0, u.to(t, "force")).y} x2={W - PAD} y2={toSvg(0, u.to(t, "force")).y} stroke="#EDEDED" />
                <text x={PAD - 4} y={toSvg(0, u.to(t, "force")).y + 3} textAnchor="end" fontSize="9" fill="#8B8B8B">{tickLabel(t)}</text>
              </g>
            ))}
            {/* envelopes */}
            <path d={envPath(env100)} fill="rgba(214,69,69,0.08)" stroke="#8B0000" strokeDasharray="4 3" strokeWidth="1.5" />
            <path d={envPath(env80)}  fill="rgba(16,124,65,0.10)" stroke="#FF6B1A" strokeWidth="2.2" />
            {/* axes */}
            <line x1={toSvg(0, yMin).x} y1={toSvg(0, yMin).y} x2={toSvg(0, yMax).x} y2={toSvg(0, yMax).y} stroke="#262626" strokeWidth="1" />
            <line x1={toSvg(xMin, 0).x} y1={toSvg(xMin, 0).y} x2={toSvg(xMax, 0).x} y2={toSvg(xMax, 0).y} stroke="#262626" strokeWidth="1" />
            {/* operating point */}
            <circle cx={op.x} cy={op.y} r="7" fill={alert ? "#C00000" : warn ? "#C36600" : "#C44A08"} stroke="#fff" strokeWidth="2" />
            {/* labels */}
            <text x={W / 2} y={H - 4} textAnchor="middle" fontSize="10" fill="#595959">Δp ({u.label("pressure")}) · burst (+) → ← (−) collapse</text>
            <text x={10} y={H / 2} transform={`rotate(-90 10 ${H / 2})`} textAnchor="middle" fontSize="10" fill="#595959">F axial ({u.label("force")}) · tension ↑ / compression ↓</text>
            <text x={W - PAD} y={PAD - 4} textAnchor="end" fontSize="10" fill="#FF6B1A">80% SMYS limit</text>
            <text x={W - PAD} y={PAD + 10} textAnchor="end" fontSize="10" fill="#8B0000">100% SMYS yield</text>
          </svg>
          )}
        </div>
      </div>
      </div>
    </div>
  );
}
