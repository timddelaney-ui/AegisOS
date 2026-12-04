// Shared inputs for the stress panels (Von Mises egg + CT segment workbench).
// Canonical IMPERIAL values only; the UI converts with lib/units.js.
// No default pipe: geometry comes from the active reel or from explicit manual entry.
import { GRADE_SMYS, intervalAt } from "./ctPhysics";

const pos = (v) => {
  const n = v === null || v === undefined || v === "" ? NaN : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

export const gradeSmys = (grade) => GRADE_SMYS[String(grade || "").trim().toUpperCase()] || null;

/**
 * Pipe at depth for the stress panels.
 * Returns { pipe, problems, notes }; pipe is null until OD, wall and SMYS are all known.
 */
export function resolvePipe({ reel, depthFt, manual } = {}) {
  const problems = [];
  const notes = [];
  if (reel) {
    if (!reel.intervals?.length) {
      return { pipe: null, problems: [`Reel ${reel.name || reel.reel_id} has no OD / wall intervals. Add them in Reels.`], notes };
    }
    const iv = intervalAt(reel, Number(depthFt) || 0);
    const od_in = pos(iv?.od_in);
    const wt_in = pos(iv?.wt_in);
    const smys_psi = pos(iv?.smys_psi) || gradeSmys(iv?.grade);
    if (!od_in || !wt_in) problems.push("The reel interval at this depth has no OD or wall thickness.");
    else if (2 * wt_in >= od_in) problems.push("The reel interval at this depth has a wall thickness of half the OD or more.");
    if (!smys_psi) problems.push(`Grade "${iv?.grade || "(blank)"}" has no SMYS on record. Set SMYS for the interval in Reels.`);
    const confirmed = Boolean(reel.ct_setup?.taper_hash);
    if (!confirmed) {
      notes.push("OD, wall and grade come from the reel record and are not confirmed in CT Fatigue › String setup "
        + "(reels created without a grade are stored as QT-900).");
    }
    if (problems.length) return { pipe: null, problems, notes };
    return {
      pipe: { od_in, wt_in, smys_psi, grade: iv.grade || null, source: "reel", confirmed,
        label: `${reel.name || reel.reel_id} @ ${Math.round(Number(depthFt) || 0)} ft` },
      problems, notes,
    };
  }
  const od_in = pos(manual?.od_in);
  const wt_in = pos(manual?.wt_in);
  const smys_psi = pos(manual?.smys_psi) || gradeSmys(manual?.grade);
  if (!od_in) problems.push("Enter the pipe OD.");
  if (!wt_in) problems.push("Enter the wall thickness.");
  if (od_in && wt_in && 2 * wt_in >= od_in) problems.push("Wall thickness must be less than half the OD.");
  if (!smys_psi) problems.push("Choose a grade or enter SMYS.");
  if (problems.length) return { pipe: null, problems, notes };
  return {
    pipe: { od_in, wt_in, smys_psi, grade: manual.grade || null, source: "manual", confirmed: false, label: "manual entry" },
    problems, notes,
  };
}

/** Bend radii for the workbench, taken from the reel's CT Fatigue String Setup (never assumed). */
export function bendOptions(reel, pipe) {
  const out = [{ key: "straight", label: "Straight (no bend)", radius_in: null }];
  const setup = reel?.ct_setup || {};
  const core = pos(setup.reel_core_diameter_in);
  if (core && pipe?.od_in) {
    // Innermost wrap, to the pipe centreline (same convention as the backend reel layers).
    out.push({ key: "reel_core", label: "Reel, innermost wrap", radius_in: core / 2 + pipe.od_in / 2 });
  }
  const goose = pos(setup.gooseneck_radius_in);
  if (goose) out.push({ key: "gooseneck", label: "Gooseneck", radius_in: goose });
  out.push({ key: "custom", label: "Custom radius", radius_in: null });
  return out;
}

/** Young's modulus: the reel's String Setup value, else an explicit user entry. */
export function resolveYoungs(reel, entered) {
  const fromReel = pos(reel?.ct_setup?.youngs_modulus_psi);
  if (pos(entered)) return { value: pos(entered), source: "entered" };
  if (fromReel) return { value: fromReel, source: "reel String Setup" };
  return { value: null, source: null };
}
