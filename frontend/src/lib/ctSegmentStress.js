// Outer-fibre stress state of a CT segment, with the bend checked as STRAIN.
//
// Inputs are canonical IMPERIAL (in, psi, lbf) — the same state the Von Mises egg uses
// (hooks/useStressInputs.js), so both panels always show one set of inputs. There is no
// default pipe: OD, wall, SMYS and E must be supplied or the function returns null.
//
//   Lamé at the outer fibre (where bending strain is largest):
//     σ_h(r_o) = [2·p_i·r_i² − p_o·(r_o² + r_i²)] / (r_o² − r_i²)
//     σ_r(r_o) = −p_o
//   axial           σ_a = F / A_steel      (F = true wall force, the egg's "F axial")
//   bending strain  ε_b = r_o / R          (geometry only; R to the pipe centreline)
//   yield strain    ε_y = SMYS / E
//   ε_b ≤ ε_y → elastic: σ_b = ±E·ε_b, Von Mises at both fibres, governing fibre reported.
//   ε_b > ε_y → PLASTIC: ±E·r_o/R is not valid (on a reel it gives several times SMYS).
//               No elastic stress is reported; the bend is a plastic strain cycle that
//               CT Fatigue counts per section.

const num = (v) => (v === null || v === undefined || v === "" ? NaN : Number(v));

function tube(od_in, wt_in) {
  const od = num(od_in);
  const wt = num(wt_in);
  if (!(od > 0) || !(wt > 0) || !(2 * wt < od)) return null;
  const r_o = od / 2;
  const r_i = r_o - wt;
  return { r_o, r_i, area: Math.PI * (r_o * r_o - r_i * r_i) };
}

const vonMises = (h, r, a) => Math.sqrt(0.5 * ((h - r) ** 2 + (r - a) ** 2 + (a - h) ** 2));

/** Internal pressure (psi) at which the inner-wall Lamé Von Mises stress reaches SMYS
 *  with no axial load or external pressure — the same model as the Von Mises egg. */
export function yieldPressurePsi({ od_in, wt_in, smys_psi }) {
  const t = tube(od_in, wt_in);
  const smys = num(smys_psi);
  if (!t || !(smys > 0)) return null;
  const k = (t.r_i ** 2 + t.r_o ** 2) / (t.r_o ** 2 - t.r_i ** 2);
  return smys / Math.sqrt(0.5 * ((k + 1) ** 2 + 1 + k ** 2));
}

/** Axial load (lbf) that brings the plain pipe wall to SMYS. */
export function yieldLoadLbf({ od_in, wt_in, smys_psi }) {
  const t = tube(od_in, wt_in);
  const smys = num(smys_psi);
  return t && smys > 0 ? smys * t.area : null;
}

export function segmentStress({
  od_in, wt_in, smys_psi, youngs_psi,
  p_i_psi = 0, p_o_psi = 0, axial_lbf = 0, bend_radius_in = null,
} = {}) {
  const t = tube(od_in, wt_in);
  const smys = num(smys_psi);
  const E = num(youngs_psi);
  if (!t || !(smys > 0) || !(E > 0)) return null;
  const fin = (v) => (Number.isFinite(num(v)) ? num(v) : 0);
  const pi = Math.max(0, fin(p_i_psi));
  const po = Math.max(0, fin(p_o_psi));
  const { r_o, r_i, area } = t;

  const hoop = (2 * pi * r_i * r_i - po * (r_o * r_o + r_i * r_i)) / (r_o * r_o - r_i * r_i);
  const radial = po > 0 ? -po : 0; // avoid -0, which Intl formats as "-0"
  const axial = fin(axial_lbf) / area;

  const R = num(bend_radius_in);
  const bent = Number.isFinite(R) && R > 0;
  const bending_strain = bent ? r_o / R : 0;
  const yield_strain = smys / E;
  const strain_ratio = bending_strain / yield_strain;
  const plastic = bending_strain > yield_strain;

  const base = {
    hoop, radial, axial, area_in2: area,
    bending_strain, yield_strain, strain_ratio, plastic, bent,
    yield_pressure_psi: yieldPressurePsi({ od_in, wt_in, smys_psi: smys }),
    yield_load_lbf: smys * area,
    smys_psi: smys, youngs_psi: E,
  };
  if (plastic) {
    return { ...base, bending: null, governing_axial: null, von_mises: null, yield_pct: null };
  }
  const bending = E * bending_strain;
  const fibres = [axial + bending, axial - bending];
  const governing_axial = fibres.reduce((g, a) => (vonMises(hoop, radial, a) > vonMises(hoop, radial, g) ? a : g));
  const vm = vonMises(hoop, radial, governing_axial);
  return { ...base, bending, governing_axial, von_mises: vm, yield_pct: (vm / smys) * 100 };
}
