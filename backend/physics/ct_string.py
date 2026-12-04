"""Coiled-tubing string model, reel layering and bend/straighten event detection.

Coordinates
-----------
Material coordinate ``c`` (ft) runs along the pipe from the ORIGINAL reel-core end, so every
section keeps its identity and history when pipe is cut from either end:

    live string = [core_offset_ft, core_offset_ft + length_ft]
    section i   = [i * dx, (i + 1) * dx)

Reel ``intervals`` (the taper) keep the repo convention: 0 ft at the *current* core end, increasing
to the BHA end (see physics/fatigue.py).

Surface path, measured along the pipe above the depth datum (where DAQ depth = 0):
    P_gl   = ref_to_gooseneck_ft                     lower gooseneck tangent (injector side)
    P_gu   = P_gl + R_gn * theta                     upper gooseneck tangent
    P_reel = P_gu + gooseneck_to_reel_ft             reel spool-off point
With the pipe end at depth D (DAQ depth minus BHA length) material ``c`` is at path position
``p = (c_hi - c) - D``.

Events (each one is a half cycle with geometric strain range r_o / R):

    boundary   RIH (depth increasing)   POOH (depth decreasing)
    P_reel     reel_straighten          reel_bend
    P_gu       gooseneck_bend           gooseneck_straighten
    P_gl       gooseneck_straighten     gooseneck_bend

A full trip in and out gives every point that passes all three boundaries 6 events (3 cycles).
Short cycles (reciprocation, partial pulls) are counted for exactly the pipe that crosses a
boundary. A section's events are those of its worst point (any material in it that crossed), so
counts at a run's turnaround are conservative.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

import numpy as np

from physics.fatigue_models import FatigueModel, PressureDerating

EVENT_TYPES = ("reel_bend", "reel_straighten", "gooseneck_bend", "gooseneck_straighten")
EVT = {name: i for i, name in enumerate(EVENT_TYPES)}
# Same grade table as the reel manager (phase1_modules.GRADE_SMYS). Any other grade needs an explicit SMYS;
# unknown grades are rejected instead of falling back to 90 ksi.
GRADE_SMYS_PSI = {"QT-800": 80000, "QT-900": 90000, "QT-1000": 100000, "CT-80": 80000, "CT-90": 90000,
                  "CT-100": 100000, "CT-110": 110000}
EPS = 1e-9
MAX_SECTIONS = 20000

# name: (min exclusive/inclusive, max, unit, description)
SETUP_NUMBERS: Dict[str, Tuple[float, float, str, str]] = {
    "section_length_ft": (1.0, 500.0, "ft", "Tracking section length (locked once jobs exist)"),
    "reel_core_diameter_in": (12.0, 400.0, "in", "Reel core (drum) diameter"),
    "wraps_per_layer": (1.0, 500.0, "wraps", "Wraps per layer across the reel"),
    "gooseneck_radius_in": (12.0, 600.0, "in", "Gooseneck radius to pipe centreline"),
    "gooseneck_arc_deg": (1.0, 180.0, "deg", "Gooseneck arc angle the pipe wraps"),
    "ref_to_gooseneck_ft": (0.0, 500.0, "ft", "Pipe path length from depth datum up to the lower gooseneck tangent"),
    "gooseneck_to_reel_ft": (0.0, 1000.0, "ft", "Pipe path length from upper gooseneck tangent to reel spool-off"),
    "youngs_modulus_psi": (1e6, 5e7, "psi", "Young's modulus E (steel is typically ~29-30e6 psi; confirm)"),
}
OPTIONAL_NUMBERS: Dict[str, Tuple[float, float, str, str]] = {
    "reversal_deadband_ft": (0.0, 50.0, "ft", "Ignore depth reversals smaller than this (encoder jitter); 0 = count all"),
}


class SetupError(ValueError):
    def __init__(self, problems: Sequence[str]):
        self.problems = list(problems)
        super().__init__("; ".join(self.problems))


class DepthRangeError(ValueError):
    pass


@dataclass(frozen=True)
class Interval:
    start_ft: float
    end_ft: float
    od_in: float
    wt_in: float
    grade: str
    smys_psi: float


def validate_intervals(raw: Sequence[Mapping[str, Any]], length_ft: float) -> Tuple[List[Interval], List[str]]:
    problems: List[str] = []
    out: List[Interval] = []
    if not raw:
        return [], ["taper intervals (OD, wall thickness, grade by section) are required"]
    for k, iv in enumerate(sorted(raw, key=lambda r: float(r.get("start_md_ft", r.get("start_ft", 0)) or 0))):
        try:
            s = float(iv.get("start_md_ft", iv.get("start_ft")))
            e = float(iv.get("end_md_ft", iv.get("end_ft")))
            od, wt = float(iv["od_in"]), float(iv["wt_in"])
        except (KeyError, TypeError, ValueError):
            problems.append(f"interval {k + 1}: start, end, OD and wall thickness are required numbers")
            continue
        grade = str(iv.get("grade") or "").strip().upper()
        smys = iv.get("smys_psi")
        smys = float(smys) if smys not in (None, "") else float(GRADE_SMYS_PSI.get(grade, 0))
        if not grade:
            problems.append(f"interval {k + 1}: grade is required")
        if smys <= 0:
            problems.append(f"interval {k + 1}: unknown grade {grade!r}; enter SMYS (psi) explicitly")
        if not (0 < od <= 10) or not (0 < wt < od / 2):
            problems.append(f"interval {k + 1}: need 0 < OD <= 10 in and 0 < wall < OD/2")
        if e <= s:
            problems.append(f"interval {k + 1}: end must be greater than start")
        out.append(Interval(s, e, od, wt, grade, smys))
    if out and not problems:
        if abs(out[0].start_ft) > 0.01:
            problems.append("taper must start at 0 ft (core end)")
        for a, b in zip(out, out[1:]):
            if abs(b.start_ft - a.end_ft) > 0.01:
                problems.append(f"taper gap/overlap between {a.end_ft:g} ft and {b.start_ft:g} ft")
        if abs(out[-1].end_ft - length_ft) > 0.01:
            problems.append(f"taper ends at {out[-1].end_ft:g} ft but string length is {length_ft:g} ft")
    return out, problems


@dataclass
class StringModel:
    section_length_ft: float
    length_ft: float
    intervals: List[Interval]
    reel_core_diameter_in: float
    wraps_per_layer: float
    gooseneck_radius_in: float
    gooseneck_arc_deg: float
    ref_to_gooseneck_ft: float
    gooseneck_to_reel_ft: float
    youngs_modulus_psi: float
    core_offset_ft: float = 0.0
    original_length_ft: float = 0.0
    reversal_deadband_ft: float = 0.0
    # section index -> (od_in, wt_in, smys_psi) recorded when the section was cut off the string
    retired_sections: Dict[int, Tuple[float, float, float]] = field(default_factory=dict)
    welds: List[Dict[str, Any]] = field(default_factory=list)
    prior_fatigue: List[Dict[str, Any]] = field(default_factory=list)

    # ---- geometry
    @property
    def c_lo(self) -> float:
        return self.core_offset_ft

    @property
    def c_hi(self) -> float:
        return self.core_offset_ft + self.length_ft

    @property
    def n_sections(self) -> int:
        return int(math.ceil(max(self.c_hi, self.original_length_ft) / self.section_length_ft - EPS))

    def boundaries(self) -> Dict[str, float]:
        p_gl = self.ref_to_gooseneck_ft
        p_gu = p_gl + (self.gooseneck_radius_in / 12.0) * math.radians(self.gooseneck_arc_deg)
        return {"gooseneck_lower": p_gl, "gooseneck_upper": p_gu, "reel": p_gu + self.gooseneck_to_reel_ft}

    @property
    def max_pipe_end_depth_ft(self) -> float:
        """Deepest pipe-end depth before the core end would have to leave the reel."""
        return self.length_ft - self.boundaries()["reel"]

    def section_edges(self) -> np.ndarray:
        return np.arange(self.n_sections + 1) * self.section_length_ft

    def live_mask(self) -> np.ndarray:
        e = self.section_edges()
        return (e[1:] > self.c_lo + EPS) & (e[:-1] < self.c_hi - EPS)

    def _section_span(self, c0: float, c1: float) -> Tuple[int, int]:
        dx = self.section_length_ft
        i0 = max(0, int(math.floor(c0 / dx + EPS)))
        i1 = min(self.n_sections - 1, int(math.ceil(c1 / dx - EPS)) - 1)
        return i0, i1

    def section_props(self) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Per-section OD/WT/SMYS. A section straddling a taper change takes the most conservative
        combination (largest OD, thinnest wall, lowest SMYS). Sections cut off the string keep the
        properties recorded at the cut so their history can still be evaluated; never-seen sections are NaN."""
        n = self.n_sections
        od, wt, sy = np.full(n, -np.inf), np.full(n, np.inf), np.full(n, np.inf)
        for iv in self.intervals:
            i0, i1 = self._section_span(self.c_lo + iv.start_ft, self.c_lo + iv.end_ft)
            if i1 < i0:
                continue
            sl = slice(i0, i1 + 1)
            od[sl] = np.maximum(od[sl], iv.od_in)
            wt[sl] = np.minimum(wt[sl], iv.wt_in)
            sy[sl] = np.minimum(sy[sl], iv.smys_psi)
        live = self.live_mask() & np.isfinite(od)
        od, wt, sy = np.where(live, od, np.nan), np.where(live, wt, np.nan), np.where(live, sy, np.nan)
        for i, (o, w, s) in self.retired_sections.items():
            if 0 <= i < n and not live[i]:
                od[i], wt[i], sy[i] = o, w, s
        return od, wt, sy

    def od_at(self, s_ft: float) -> float:
        for iv in self.intervals:
            if s_ft < iv.end_ft:
                return iv.od_in
        return self.intervals[-1].od_in

    def reel_layers(self) -> List[Tuple[float, float, float]]:
        """(start_ft, end_ft, bend radius in) per layer, current coordinates, spooled from the core."""
        layers: List[Tuple[float, float, float]] = []
        s, base = 0.0, self.reel_core_diameter_in / 2.0
        while s < self.length_ft and len(layers) < 2000:
            od = self.od_at(s)
            r = base + od / 2.0
            ln = self.wraps_per_layer * 2.0 * math.pi * r / 12.0
            layers.append((s, s + ln, r))
            base += od
            s += ln
        return layers

    def reel_radius_at(self, c_ft: np.ndarray) -> np.ndarray:
        layers = self.reel_layers()
        starts = np.array([lay[0] for lay in layers])
        radii = np.array([lay[2] for lay in layers])
        k = np.clip(np.searchsorted(starts, np.asarray(c_ft, float) - self.c_lo, side="right") - 1, 0, len(radii) - 1)
        return radii[k]

    def weld_factors(self) -> np.ndarray:
        f = np.ones(self.n_sections)
        for w in self.welds:
            i0, _ = self._section_span(float(w["position_ft"]), float(w["position_ft"]))
            if 0 <= i0 < self.n_sections:
                f[i0] = min(f[i0], float(w["life_factor"]))
        return f

    def prior_damage(self) -> np.ndarray:
        d = np.zeros(self.n_sections)
        for p in self.prior_fatigue:
            i0, i1 = self._section_span(float(p["start_ft"]), float(p["end_ft"]))
            if i1 >= i0:
                d[i0:i1 + 1] = np.maximum(d[i0:i1 + 1], float(p["damage"]))
        return d

    def describe(self) -> Dict[str, Any]:
        b = self.boundaries()
        return {"section_length_ft": self.section_length_ft, "n_sections": self.n_sections,
                "core_offset_ft": self.core_offset_ft, "length_ft": self.length_ft,
                "live_range_ft": [self.c_lo, self.c_hi], "original_length_ft": self.original_length_ft,
                "boundaries_ft": b, "max_pipe_end_depth_ft": self.max_pipe_end_depth_ft,
                "reel_layers": [{"start_ft": round(a, 3), "end_ft": round(e, 3), "radius_in": round(r, 4)}
                                for a, e, r in self.reel_layers()],
                "gooseneck_radius_in": self.gooseneck_radius_in, "youngs_modulus_psi": self.youngs_modulus_psi,
                "reversal_deadband_ft": self.reversal_deadband_ft}


def _num(setup: Mapping[str, Any], name: str, spec, problems: List[str], required: bool = True) -> Optional[float]:
    lo, hi, unit, desc = spec
    raw = setup.get(name)
    if raw is None or raw == "":
        if required:
            problems.append(f"{name} is required ({desc}, {unit})")
        return None
    try:
        v = float(raw)
    except (TypeError, ValueError):
        problems.append(f"{name} must be a number")
        return None
    if not math.isfinite(v) or v < lo or v > hi:
        problems.append(f"{name} must be between {lo:g} and {hi:g} {unit}")
        return None
    return v


def build_string(reel: Mapping[str, Any], setup: Optional[Mapping[str, Any]]) -> StringModel:
    """Validate a reel + its CT setup. Raises SetupError listing *every* missing/invalid item;
    nothing falls back to a default pipe."""
    setup = setup or {}
    problems: List[str] = []
    try:
        length = float(reel.get("total_length_ft"))
        if not (0 < length <= 100000):
            raise ValueError
    except (TypeError, ValueError):
        problems.append("reel total_length_ft must be between 0 and 100000 ft")
        length = 0.0
    intervals, iv_problems = validate_intervals(reel.get("intervals") or [], length)
    problems += iv_problems
    vals = {k: _num(setup, k, spec, problems) for k, spec in SETUP_NUMBERS.items()}
    deadband = _num(setup, "reversal_deadband_ft", OPTIONAL_NUMBERS["reversal_deadband_ft"], problems, required=False)
    core_offset = float(setup.get("core_offset_ft") or 0.0)
    original = float(setup.get("original_length_ft") or 0.0)
    retired: Dict[int, Tuple[float, float, float]] = {}
    for r in setup.get("retired_sections") or []:
        retired[int(r["section"])] = (float(r["od_in"]), float(r["wt_in"]), float(r["smys_psi"]))
    welds: List[Dict[str, Any]] = []
    for k, w in enumerate(setup.get("welds") or []):
        try:
            pos, lf = float(w["position_ft"]), float(w["life_factor"])
            if not (0 < lf <= 1) or pos < 0:
                raise ValueError
            welds.append({"position_ft": pos, "life_factor": lf, "label": str(w.get("label") or "")[:80]})
        except (KeyError, TypeError, ValueError):
            problems.append(f"weld {k + 1}: position_ft >= 0 and life_factor in (0, 1] are required")
    prior: List[Dict[str, Any]] = []
    for k, p in enumerate(setup.get("prior_fatigue") or []):
        try:
            a, b, d = float(p["start_ft"]), float(p["end_ft"]), float(p["damage"])
            if b <= a or a < 0 or not (0 <= d <= 5):
                raise ValueError
            prior.append({"start_ft": a, "end_ft": b, "damage": d})
        except (KeyError, TypeError, ValueError):
            problems.append(f"prior fatigue {k + 1}: start_ft < end_ft and damage fraction in [0, 5] required")
    if problems:
        raise SetupError(problems)
    model = StringModel(
        section_length_ft=vals["section_length_ft"], length_ft=length, intervals=intervals,
        reel_core_diameter_in=vals["reel_core_diameter_in"], wraps_per_layer=vals["wraps_per_layer"],
        gooseneck_radius_in=vals["gooseneck_radius_in"], gooseneck_arc_deg=vals["gooseneck_arc_deg"],
        ref_to_gooseneck_ft=vals["ref_to_gooseneck_ft"], gooseneck_to_reel_ft=vals["gooseneck_to_reel_ft"],
        youngs_modulus_psi=vals["youngs_modulus_psi"], core_offset_ft=core_offset, original_length_ft=original,
        reversal_deadband_ft=deadband or 0.0, welds=welds, prior_fatigue=prior, retired_sections=retired)
    if model.max_pipe_end_depth_ft <= 0:
        raise SetupError(["surface path (datum to reel) is longer than the string"])
    if model.n_sections > MAX_SECTIONS:
        raise SetupError([f"{model.n_sections} sections is too many (max {MAX_SECTIONS}); increase section_length_ft"])
    return model


# ----------------------------------------------------------------------------- events
def turning_points(x: np.ndarray, deadband: float = 0.0) -> np.ndarray:
    """Indices of confirmed reversals (hysteresis/zig-zag filter) plus the first and last extreme.
    A reversal is confirmed once the signal retraces more than ``deadband`` from the running
    extreme; with deadband 0 every strict reversal counts. A record that never moves more than
    ``deadband`` still counts its largest excursion as one run."""
    n = len(x)
    if n == 0:
        return np.zeros(0, dtype=int)
    tps = [0]
    direction, ext = 0, 0
    for i in range(1, n):
        xi = x[i]
        if direction == 0:
            if xi - x[0] > deadband:
                direction, ext = 1, i
            elif x[0] - xi > deadband:
                direction, ext = -1, i
        elif direction > 0:
            if xi > x[ext]:
                ext = i
            elif x[ext] - xi > deadband:
                tps.append(ext)
                direction, ext = -1, i
        else:
            if xi < x[ext]:
                ext = i
            elif xi - x[ext] > deadband:
                tps.append(ext)
                direction, ext = 1, i
    if direction == 0:
        # never moved more than the deadband: still count the largest excursion once (conservative)
        k = int(np.argmax(np.abs(np.asarray(x, float) - x[0])))
        if x[k] != x[0]:
            tps.append(k)
    elif ext != tps[-1]:
        tps.append(ext)
    return np.asarray(tps, dtype=int)


@dataclass
class EventSet:
    section: np.ndarray
    etype: np.ndarray
    t: np.ndarray
    depth_ft: np.ndarray
    c_ft: np.ndarray
    bend_radius_in: np.ndarray
    circ_psi: np.ndarray
    whp_psi: np.ndarray
    runs: Dict[str, Any]

    COLUMNS = ("section", "etype", "t", "depth_ft", "c_ft", "bend_radius_in", "circ_psi", "whp_psi")

    def __len__(self) -> int:
        return len(self.section)

    def type_counts(self) -> Dict[str, int]:
        c = np.bincount(self.etype.astype(int), minlength=4) if len(self) else np.zeros(4, int)
        return {name: int(c[i]) for i, name in enumerate(EVENT_TYPES)}

    @classmethod
    def from_columns(cls, cols: Mapping[str, Any], runs: Optional[Dict[str, Any]] = None) -> "EventSet":
        dt = {"section": np.int32, "etype": np.int8}
        return cls(**{k: np.asarray(cols[k], dtype=dt.get(k, float)) for k in cls.COLUMNS}, runs=runs or {})

    def subset(self, mask: np.ndarray) -> "EventSet":
        return EventSet(**{k: getattr(self, k)[mask] for k in self.COLUMNS}, runs=self.runs)


def _interp_channel(ts: np.ndarray, values: Optional[np.ndarray], at: np.ndarray) -> np.ndarray:
    if values is None:
        return np.full(len(at), np.nan)
    ok = np.isfinite(values)
    if ok.sum() == 0:
        return np.full(len(at), np.nan)
    return np.interp(at, ts[ok], values[ok])


def detect_events(model: StringModel, ts: np.ndarray, depth_ft: np.ndarray, *,
                  circ_psi: Optional[np.ndarray] = None, whp_psi: Optional[np.ndarray] = None,
                  bha_length_ft: float = 0.0) -> EventSet:
    ok = np.isfinite(depth_ft) & np.isfinite(ts)
    t_all = np.asarray(ts, float)
    t, depth = t_all[ok], np.asarray(depth_ft, float)[ok]
    D = depth - bha_length_ft
    if len(D) < 2:
        raise DepthRangeError("need at least 2 valid depth samples")
    if D.max() > model.max_pipe_end_depth_ft + 1.0:
        raise DepthRangeError(
            f"pipe-end depth reaches {D.max():.1f} ft but this string can only reach "
            f"{model.max_pipe_end_depth_ft:.1f} ft (length minus surface path). Check depth units, BHA length "
            f"and string length.")
    tp = turning_points(D, model.reversal_deadband_ft)
    a, b = tp[:-1], tp[1:]
    dirs = np.sign(D[b] - D[a])
    d_lo, d_hi = np.minimum(D[a], D[b]), np.maximum(D[a], D[b])
    bnd = model.boundaries()
    plan = (("reel", EVT["reel_straighten"], EVT["reel_bend"]),
            ("gooseneck_upper", EVT["gooseneck_bend"], EVT["gooseneck_straighten"]),
            ("gooseneck_lower", EVT["gooseneck_straighten"], EVT["gooseneck_bend"]))
    dx, c_lo, c_hi = model.section_length_ft, model.c_lo, model.c_hi
    parts = []
    for name, rih, pooh in plan:
        B = bnd[name]
        lo = np.maximum(c_hi - B - d_hi, c_lo)
        hi = np.minimum(c_hi - B - d_lo, c_hi)
        valid = np.flatnonzero(hi - lo > EPS)
        if not len(valid):
            continue
        i0 = np.maximum(np.floor(lo[valid] / dx + EPS).astype(np.int64), 0)
        i1 = np.minimum(np.ceil(hi[valid] / dx - EPS).astype(np.int64) - 1, model.n_sections - 1)
        cnt = np.maximum(i1 - i0 + 1, 0)
        run = np.repeat(valid, cnt)
        offs = np.arange(cnt.sum()) - np.repeat(np.cumsum(cnt) - cnt, cnt)
        sec = np.repeat(i0, cnt) + offs
        cstar = np.clip((sec + 0.5) * dx, lo[run], hi[run])
        parts.append((run, sec, cstar, c_hi - cstar - B, np.where(dirs[run] > 0, rih, pooh), name))
    if parts:
        run = np.concatenate([p[0] for p in parts])
        sec = np.concatenate([p[1] for p in parts])
        cstar = np.concatenate([p[2] for p in parts])
        dstar = np.concatenate([p[3] for p in parts])
        etype = np.concatenate([p[4] for p in parts]).astype(np.int8)
        is_reel = np.concatenate([np.full(len(p[0]), p[5] == "reel") for p in parts])
    else:
        run = sec = np.zeros(0, dtype=np.int64)
        cstar = dstar = np.zeros(0)
        etype = np.zeros(0, dtype=np.int8)
        is_reel = np.zeros(0, dtype=bool)

    tstar = np.empty(len(run))
    order = np.argsort(run, kind="stable")
    bounds = np.flatnonzero(np.diff(run[order])) + 1
    for grp in np.split(order, bounds) if len(order) else []:
        r = run[grp[0]]
        seg_d, seg_t = D[a[r]:b[r] + 1], t[a[r]:b[r] + 1]
        if dirs[r] > 0:
            tstar[grp] = np.interp(dstar[grp], np.maximum.accumulate(seg_d), seg_t)
        else:
            tstar[grp] = np.interp(dstar[grp], np.minimum.accumulate(seg_d)[::-1], seg_t[::-1])
    radius = np.where(is_reel, model.reel_radius_at(cstar) if len(cstar) else 0.0, model.gooseneck_radius_in)
    order = np.lexsort((sec, tstar))
    moves = np.abs(D[b] - D[a])
    runs_info = {
        "count": int(len(a)), "rih": int((dirs > 0).sum()), "pooh": int((dirs < 0).sum()),
        "short_runs": int((moves < bnd["reel"]).sum()), "micro_runs": int((moves < dx).sum()),
        "min_run_ft": float(moves.min()) if len(moves) else None,
        "total_travel_ft": float(moves.sum()), "deadband_ft": model.reversal_deadband_ft,
        "max_depth_ft": float(depth.max()), "min_depth_ft": float(depth.min()),
        "bha_length_ft": bha_length_ft,
        "note": "short_runs reverse before pipe travels from reel to datum; their events are still counted.",
    }
    return EventSet(section=sec[order].astype(np.int32), etype=etype[order], t=tstar[order],
                    depth_ft=dstar[order] + bha_length_ft, c_ft=cstar[order],
                    bend_radius_in=np.asarray(radius, float)[order] if len(order) else np.zeros(0),
                    circ_psi=_interp_channel(t_all, circ_psi, tstar[order]),
                    whp_psi=_interp_channel(t_all, whp_psi, tstar[order]), runs=runs_info)


# ----------------------------------------------------------------------------- damage
@dataclass
class DamageResult:
    # per input event (NaN where the section has no known properties)
    event_damage: np.ndarray
    strain_range: np.ndarray
    cycles_to_failure: np.ndarray
    section_damage: np.ndarray
    section_counts: np.ndarray       # (n_sections, 4) by EVENT_TYPES
    section_max_circ_psi: np.ndarray
    stats: Dict[str, Any]


def evaluate_damage(model: StringModel, events: EventSet, fatigue: FatigueModel,
                    derating: Optional[PressureDerating]) -> DamageResult:
    n = model.n_sections
    od, wt, sy = model.section_props()
    live = np.isfinite(od)
    keep = (events.section >= 0) & (events.section < n)
    keep[keep] = live[events.section[keep]]
    ev = events.subset(keep) if not keep.all() else events
    sec = ev.section.astype(np.int64)
    strain = (od[sec] / 2.0) / ev.bend_radius_in
    nf = fatigue.cycles_to_failure(strain, smys_psi=sy[sec], youngs_modulus_psi=model.youngs_modulus_psi)
    if derating is not None:
        lf, missing = derating.factor(ev.circ_psi, od[sec], wt[sec], sy[sec])
    else:
        lf, missing = np.ones(len(sec)), np.zeros(len(sec), dtype=bool)
    wf = model.weld_factors()[sec]
    with np.errstate(divide="ignore", invalid="ignore"):
        d = np.where(np.isfinite(nf), 0.5 / (nf * lf * wf), 0.0)
    sd = np.bincount(sec, weights=d, minlength=n)[:n]
    counts = np.zeros((n, 4), dtype=np.int64)
    np.add.at(counts, (sec, ev.etype.astype(np.int64)), 1)
    pmax = np.full(n, np.nan)
    if len(sec):
        np.fmax.at(pmax, sec, ev.circ_psi)
    stats = {
        "events": int(len(sec)), "events_without_section_properties": int((~keep).sum()),
        "elastic_only_events": int((~np.isfinite(nf)).sum()),
        "out_of_model_range_events": int(fatigue.out_of_range(strain).sum()) if len(sec) else 0,
        "events_missing_pressure": int(missing.sum()) if derating is not None else None,
        "pressure_derating": derating is not None,
        "max_strain_range": float(strain.max()) if len(sec) else None,
        "min_cycles_to_failure": float(nf.min()) if len(sec) else None,
        "job_damage_max": float(sd.max()) if n else 0.0,
        "job_damage_section": int(sd.argmax()) if n and sd.max() > 0 else None,
    }
    def full(vals: np.ndarray) -> np.ndarray:
        out = np.full(len(keep), np.nan)
        out[keep] = vals
        return out

    return DamageResult(event_damage=full(d), strain_range=full(strain), cycles_to_failure=full(nf), section_damage=sd,
                        section_counts=counts, section_max_circ_psi=pmax, stats=stats)


# ----------------------------------------------------------------------------- cuts
def cut_string(intervals: Sequence[Mapping[str, Any]], length_ft: float, core_offset_ft: float,
               end: str, cut_ft: float) -> Tuple[List[Dict[str, Any]], float, float]:
    """Remove ``cut_ft`` from the 'downhole' (BHA) or 'core' end. Returns (intervals in current
    coordinates, new length, new core offset). Material coordinates of remaining pipe are unchanged."""
    if end not in ("downhole", "core"):
        raise ValueError("end must be 'downhole' or 'core'")
    if not (0 < cut_ft < length_ft):
        raise ValueError("cut length must be > 0 and shorter than the string")
    new_len = length_ft - cut_ft
    shift = cut_ft if end == "core" else 0.0
    out = []
    for iv in sorted(intervals, key=lambda r: float(r["start_md_ft"])):
        s, e = float(iv["start_md_ft"]) - shift, float(iv["end_md_ft"]) - shift
        s, e = max(s, 0.0), min(e, new_len)
        if e - s > 1e-6:
            out.append({**iv, "start_md_ft": round(s, 6), "end_md_ft": round(e, 6)})
    return out, new_len, core_offset_ft + shift
