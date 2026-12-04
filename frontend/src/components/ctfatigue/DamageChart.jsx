import React, { useMemo } from "react";
import { useUnits } from "../../context/UnitContext";
import { damageBins, niceCeil, niceTicks, ORIGIN_STYLE, refPosition, STACK_ORDER } from "../../lib/ctFatigue";

const W = 760, H = 270;
const PAD = { l: 52, r: 14, t: 18, b: 42 };
const pct = (d, digits = 2) => `${(d * 100).toFixed(digits)} %`;

/**
 * Damage vs string length. Bars are stacked by data origin; each bar is the worst section in its
 * range. x = distance from the current downhole end (or core end); removed sections stay visible
 * in grey so cut history is never lost.
 */
export default function DamageChart({
  sectionLengthFt, live, stacks, liveRange, keys = STACK_ORDER, series = ORIGIN_STYLE,
  overlay = null, overlayLabel = "", reference = "downhole", onReference, title = "Damage vs length",
  testId = "ct-damage-chart",
}) {
  const u = useUnits();
  const bins = useMemo(
    () => damageBins({ sectionLengthFt, live, stacks, keys, overlay }),
    [sectionLengthFt, live, stacks, keys, overlay],
  );
  if (!bins.length) return null;

  const span = bins.map((b) => {
    const a = refPosition(b.start_ft, reference, liveRange);
    const c = refPosition(b.end_ft, reference, liveRange);
    return [Math.min(a, c), Math.max(a, c)];
  });
  const xLo = Math.min(...span.map((s) => s[0]));
  const xHi = Math.max(...span.map((s) => s[1]));
  const peak = Math.max(...bins.map((b) => b.total), ...bins.map((b) => b.overlay || 0));
  const yMax = Math.max(niceCeil(peak * 1.1), 0.01);
  const sx = (x) => PAD.l + ((x - xLo) / (xHi - xLo || 1)) * (W - PAD.l - PAD.r);
  const sy = (d) => H - PAD.b - (d / yMax) * (H - PAD.t - PAD.b);
  const xTicks = niceTicks(u.from(xLo, "depth"), u.from(xHi, "depth"), 8);
  const yTicks = niceTicks(0, yMax, 5);
  const removed = bins.filter((b) => !b.live).length;
  const livePeak = Math.max(0, ...bins.filter((b) => b.live).map((b) => b.total));
  const overlayPts = overlay
    ? bins.map((b, i) => [(span[i][0] + span[i][1]) / 2, b.overlay]).filter((p) => p[1] !== null).sort((a, b) => a[0] - b[0])
    : [];
  const refLabel = reference === "core" ? "from core end" : "from downhole end";

  return (
    <figure className="bg-white border border-[#D4D4D4] rounded-lg p-2" data-testid={testId}>
      <figcaption className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="font-bold text-[#262626]">
          {title} <span className="ml-1 rounded bg-[#F8D7DA] px-1.5 py-0.5 text-[10px] font-bold text-[#842029]" data-testid="ct-chart-unvalidated">UNVALIDATED</span>
        </span>
        {onReference && (
          <span className="inline-flex rounded border border-[#D4D4D4] overflow-hidden" role="group" aria-label="Distance reference">
            {[["downhole", "From downhole end"], ["core", "From core end"]].map(([k, l]) => (
              <button key={k} type="button" onClick={() => onReference(k)} aria-pressed={reference === k}
                className={`px-2 py-0.5 ${reference === k ? "bg-[#262626] text-white" : "bg-white text-[#262626]"}`}>{l}</button>
            ))}
          </span>
        )}
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img"
        aria-label={`${title}: highest live-section damage ${pct(livePeak)} of the Miner limit; ${removed} removed bins shown in grey`}>
        <rect x={PAD.l} y={PAD.t} width={W - PAD.l - PAD.r} height={H - PAD.t - PAD.b} fill="#FAFAFA" stroke="#E5E5E5" />
        {yTicks.map((t) => (
          <g key={`y${t}`}>
            <line x1={PAD.l} x2={W - PAD.r} y1={sy(t)} y2={sy(t)} stroke="#EDEDED" />
            <text x={PAD.l - 4} y={sy(t) + 3} textAnchor="end" fontSize="9" fill="#595959">{pct(t, t < 0.01 ? 2 : t < 0.1 ? 1 : 0)}</text>
          </g>
        ))}
        {xTicks.map((t) => {
          const x = sx(u.to(t, "depth"));
          return (
            <g key={`x${t}`}>
              <line x1={x} x2={x} y1={H - PAD.b} y2={H - PAD.b + 4} stroke="#8B8B8B" />
              <text x={x} y={H - PAD.b + 14} textAnchor="middle" fontSize="9" fill="#595959">{t}</text>
            </g>
          );
        })}
        {bins.map((b, i) => {
          const x0 = sx(span[i][0]);
          const w = Math.max(sx(span[i][1]) - x0, 0.6);
          let acc = 0;
          const tip = [
            `Sections ${b.first}${b.last > b.first ? `–${b.last} (worst: ${b.section})` : ""}`,
            `${u.fmt(span[i][0], "depth", { digits: 0 })} – ${u.fmt(span[i][1], "depth", { digits: 0 })} ${refLabel}`,
            ...keys.map((k) => `${series[k]?.short || k}: ${pct(b.values[k], 3)}`),
            `total: ${pct(b.total, 3)}`,
            b.overlay !== null ? `${overlayLabel || "overlay"}: ${pct(b.overlay, 3)}` : null,
            b.live ? null : "REMOVED by cut (history kept)",
          ].filter(Boolean).join("\n");
          return (
            <g key={b.first} data-live={b.live ? "1" : "0"}>
              <title>{tip}</title>
              {b.live ? keys.map((k) => {
                const v = b.values[k];
                if (!(v > 0)) return null;
                const y1 = sy(acc);
                acc += v;
                return <rect key={k} x={x0} width={w} y={sy(acc)} height={Math.max(y1 - sy(acc), 0.5)} fill={series[k]?.color || "#999"} />;
              }) : (b.total > 0 && <rect x={x0} width={w} y={sy(b.total)} height={Math.max(sy(0) - sy(b.total), 0.5)} fill="#BDBDBD" />)}
              {!b.live && <rect x={x0} width={w} y={PAD.t} height={H - PAD.t - PAD.b} fill="#9E9E9E" opacity="0.12" />}
            </g>
          );
        })}
        {yMax >= 1 && (
          <g data-testid="ct-chart-miner-line">
            <line x1={PAD.l} x2={W - PAD.r} y1={sy(1)} y2={sy(1)} stroke="#C00000" strokeDasharray="5 3" />
            <text x={W - PAD.r - 2} y={sy(1) - 3} textAnchor="end" fontSize="9" fill="#C00000">100 % Miner sum</text>
          </g>
        )}
        {overlayPts.length > 1 && (
          <polyline data-testid="ct-chart-overlay" fill="none" stroke="#111827" strokeWidth="1.4"
            points={overlayPts.map(([x, d]) => `${sx(x).toFixed(1)},${sy(d).toFixed(1)}`).join(" ")} />
        )}
        <text x={(PAD.l + W - PAD.r) / 2} y={H - 6} textAnchor="middle" fontSize="10" fill="#595959">
          Distance {refLabel} ({u.label("depth")}) · section length {u.fmt(sectionLengthFt, "depth", { digits: 1 })}
        </text>
        <text x={12} y={(PAD.t + H - PAD.b) / 2} transform={`rotate(-90 12 ${(PAD.t + H - PAD.b) / 2})`} textAnchor="middle" fontSize="10" fill="#595959">
          Damage (fraction of life)
        </text>
      </svg>
      <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-[#262626]" data-testid="ct-chart-legend">
        {keys.map((k) => (
          <li key={k} className="flex items-center gap-1">
            <span className="inline-block w-3 h-3 rounded-sm" style={{ background: series[k]?.color }} />{series[k]?.label || k}
          </li>
        ))}
        {removed > 0 && (
          <li className="flex items-center gap-1"><span className="inline-block w-3 h-3 rounded-sm bg-[#BDBDBD]" />Removed by cut (history kept)</li>
        )}
        {overlayPts.length > 1 && <li className="flex items-center gap-1"><span className="inline-block w-3 h-0.5 bg-[#111827]" />{overlayLabel || "Overlay"}</li>}
        {yMax < 1 && <li className="text-[#595959]">100 % Miner line is off-scale (peak {pct(peak)})</li>}
      </ul>
    </figure>
  );
}
