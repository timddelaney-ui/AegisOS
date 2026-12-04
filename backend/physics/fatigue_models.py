"""Swappable coiled-tubing fatigue (strain-life) models.

Every model maps a bending strain *range* (outer-fibre, geometric: r_o / R)
to cycles-to-failure N_f. Damage per bending event is accumulated with the
Palmgren-Miner linear rule by the caller (one bend or one straighten = half
a cycle).

Design rules (deliberate):
  * No fatigue coefficient has a built-in default. Every coefficient must be
    entered by the user together with a ``coefficient_source`` (supplier
    test data, lab report, publication). The equations below are cited; the
    numbers are not ours to invent.
  * Plastic strain, not elastic stress: elastic ``E * r / R`` is meaningless
    once CT yields on the reel and gooseneck, which it always does.
  * Every result produced from these models is labelled UNVALIDATED.

References for the equation forms (not for any coefficient values):
"""
from __future__ import annotations

import math
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any, ClassVar, Dict, List, Mapping, Optional, Sequence, Tuple, Type

import numpy as np

VALIDATION_STATUS = "UNVALIDATED"
VALIDATION_NOTE = (
    "UNVALIDATED engineering estimate. Bend counts and fatigue damage come from a model that has not been "
    "benchmarked against full-scale coiled-tubing fatigue tests or a qualified tracking system. Coefficients are "
    "user-supplied. Do not use as the sole basis for pipe retirement, cutting or job decisions."
)

CITATIONS: Dict[str, str] = {
    "palmgren1924": "Palmgren, A. (1924). Die Lebensdauer von Kugellagern. Zeitschrift des VDI 68: 339-341.",
    "miner1945": "Miner, M.A. (1945). Cumulative damage in fatigue. Journal of Applied Mechanics 12: A159-A164.",
    "manson1953": "Manson, S.S. (1953). Behavior of materials under conditions of thermal stress. NACA Technical Note 2933.",
    "coffin1954": ("Coffin, L.F. (1954). A study of the effects of cyclic thermal stresses on a ductile metal. "
                   "Transactions of the ASME 76: 931-950."),
    "basquin1910": "Basquin, O.H. (1910). The exponential law of endurance tests. Proceedings of the ASTM 10: 625-630.",
    "morrow1965": ("Morrow, J.D. (1965). Cyclic plastic strain energy and fatigue of metals. In: Internal Friction, "
                   "Damping, and Cyclic Plasticity, ASTM STP 378."),
    "masing1926": ("Masing, G. (1926). Eigenspannungen und Verfestigung beim Messing. Proceedings of the 2nd "
                   "International Congress of Applied Mechanics, Zurich: 332-335."),
    "lame": "Lame thick-walled cylinder solution, e.g. Timoshenko, S.P. & Goodier, J.N., Theory of Elasticity.",
    "api_rp_5c7": ("API RP 5C7, Recommended Practice for Coiled Tubing Operations in Oil and Gas Well Services "
                   "(general guidance on CT fatigue tracking; use the edition in force)."),
}
__doc__ += "\n".join(f"  [{k}] {v}" for k, v in CITATIONS.items())


class ModelConfigError(ValueError):
    """Raised with a list of human-readable problems in a model configuration."""

    def __init__(self, problems: Sequence[str]):
        self.problems = list(problems)
        super().__init__("; ".join(self.problems))


@dataclass(frozen=True)
class ParamSpec:
    name: str
    unit: str
    description: str
    lo: Optional[float] = None     # exclusive lower bound
    hi: Optional[float] = None     # inclusive upper bound
    required: bool = True

    def to_dict(self) -> Dict[str, Any]:
        return {"name": self.name, "unit": self.unit, "description": self.description,
                "min_exclusive": self.lo, "max": self.hi, "required": self.required}


def _num(params: Mapping[str, Any], spec: ParamSpec, problems: List[str]) -> Optional[float]:
    raw = params.get(spec.name)
    if raw is None or raw == "":
        if spec.required:
            problems.append(f"{spec.name} is required ({spec.description})")
        return None
    try:
        v = float(raw)
    except (TypeError, ValueError):
        problems.append(f"{spec.name} must be a number")
        return None
    if not math.isfinite(v):
        problems.append(f"{spec.name} must be finite")
        return None
    if spec.lo is not None and v <= spec.lo:
        problems.append(f"{spec.name} must be > {spec.lo}")
    if spec.hi is not None and v > spec.hi:
        problems.append(f"{spec.name} must be <= {spec.hi}")
    return v


def _source(params: Mapping[str, Any], problems: List[str]) -> str:
    src = str(params.get("coefficient_source") or "").strip()
    if len(src) < 3:
        problems.append("coefficient_source is required: cite where the coefficients come from")
    return src[:500]


class FatigueModel(ABC):
    """Interface every damage model implements. Register subclasses in ``MODELS``."""

    model_id: ClassVar[str]
    title: ClassVar[str]
    equation: ClassVar[str]
    citations: ClassVar[Tuple[str, ...]]
    param_specs: ClassVar[Tuple[ParamSpec, ...]] = ()

    def __init__(self, params: Mapping[str, Any]):
        self.params = self.validate_params(params or {})

    @classmethod
    def validate_params(cls, params: Mapping[str, Any]) -> Dict[str, Any]:
        problems: List[str] = []
        out: Dict[str, Any] = {s.name: _num(params, s, problems) for s in cls.param_specs}
        out["coefficient_source"] = _source(params, problems)
        if problems:
            raise ModelConfigError(problems)
        return out

    @abstractmethod
    def cycles_to_failure(self, strain_range: np.ndarray, *, smys_psi: np.ndarray,
                          youngs_modulus_psi: float) -> np.ndarray:
        """N_f (full cycles) for each geometric bending strain range. ``inf`` = no fatigue damage."""

    def out_of_range(self, strain_range: np.ndarray) -> np.ndarray:
        return np.zeros(np.shape(strain_range), dtype=bool)

    @classmethod
    def describe(cls) -> Dict[str, Any]:
        return {
            "model_id": cls.model_id, "title": cls.title, "equation": cls.equation,
            "parameters": [s.to_dict() for s in cls.param_specs]
            + [{"name": "coefficient_source", "unit": "text", "required": True,
                "description": "Citation / test report the coefficients were taken from."}],
            "citations": [CITATIONS[c] for c in cls.citations],
            "default_coefficients": None,
            "validation_status": VALIDATION_STATUS,
        }


def _elastic_range(smys_psi: np.ndarray, youngs_modulus_psi: float, cyclic_yield_psi: Optional[float]) -> np.ndarray:
    """Masing elastic strain range 2*sigma_y/E (elastic-perfectly-plastic hysteresis loop)."""
    sy = np.full(np.shape(smys_psi), cyclic_yield_psi, dtype=float) if cyclic_yield_psi else np.asarray(smys_psi, float)
    return 2.0 * sy / youngs_modulus_psi


class CoffinMansonPlastic(FatigueModel):
    model_id = "coffin_manson_plastic"
    title = "Coffin-Manson (plastic strain range)"
    equation = ("d_eps_p = max(d_eps - 2*sigma_y/E, 0);  d_eps_p/2 = eps_f' * (2*N_f)^c;  "
                "sigma_y = cyclic_yield_strength_psi if given, else section SMYS")
    citations = ("coffin1954", "manson1953", "masing1926", "miner1945", "palmgren1924")
    param_specs = (
        ParamSpec("fatigue_ductility_coefficient", "-", "eps_f', fatigue ductility coefficient", lo=0.0, hi=10.0),
        ParamSpec("fatigue_ductility_exponent", "-", "c, fatigue ductility exponent (negative)", lo=-3.0, hi=-1e-6),
        ParamSpec("cyclic_yield_strength_psi", "psi",
                  "Optional cyclic yield strength for the elastic range; blank = use section SMYS",
                  lo=0.0, hi=300000.0, required=False),
    )

    def cycles_to_failure(self, strain_range, *, smys_psi, youngs_modulus_psi):
        de = np.asarray(strain_range, float)
        dep = np.maximum(de - _elastic_range(smys_psi, youngs_modulus_psi,
                                             self.params.get("cyclic_yield_strength_psi")), 0.0)
        ef, c = self.params["fatigue_ductility_coefficient"], self.params["fatigue_ductility_exponent"]
        with np.errstate(divide="ignore", over="ignore"):
            nf = 0.5 * np.power(dep / (2.0 * ef), 1.0 / c)
        return np.where(dep > 0, nf, np.inf)


class StrainLifeTotal(FatigueModel):
    model_id = "strain_life_total"
    title = "Total strain-life (Basquin + Coffin-Manson)"
    equation = "d_eps/2 = (sigma_f'/E) * (2*N_f)^b + eps_f' * (2*N_f)^c   (solved numerically for N_f)"
    citations = ("basquin1910", "coffin1954", "manson1953", "morrow1965", "miner1945")
    param_specs = (
        ParamSpec("fatigue_strength_coefficient_psi", "psi", "sigma_f', fatigue strength coefficient", lo=0.0, hi=1e6),
        ParamSpec("fatigue_strength_exponent", "-", "b, fatigue strength exponent (negative)", lo=-1.0, hi=-1e-6),
        ParamSpec("fatigue_ductility_coefficient", "-", "eps_f', fatigue ductility coefficient", lo=0.0, hi=10.0),
        ParamSpec("fatigue_ductility_exponent", "-", "c, fatigue ductility exponent (negative)", lo=-3.0, hi=-1e-6),
    )

    LOG2N_MAX = 15.0  # 2N_f = 1e15 reversals is treated as infinite life

    def cycles_to_failure(self, strain_range, *, smys_psi, youngs_modulus_psi):
        ea = np.asarray(strain_range, float) / 2.0
        p = self.params
        sf, b = p["fatigue_strength_coefficient_psi"] / youngs_modulus_psi, p["fatigue_strength_exponent"]
        ef, c = p["fatigue_ductility_coefficient"], p["fatigue_ductility_exponent"]

        def rhs(log2n):
            n2 = np.power(10.0, log2n)
            return sf * np.power(n2, b) + ef * np.power(n2, c)

        lo = np.zeros_like(ea)
        hi = np.full_like(ea, self.LOG2N_MAX)
        for _ in range(64):  # rhs is monotonically decreasing in N: plain bisection in log space
            mid = 0.5 * (lo + hi)
            too_low = rhs(mid) > ea
            lo = np.where(too_low, mid, lo)
            hi = np.where(too_low, hi, mid)
        n2 = np.power(10.0, 0.5 * (lo + hi))
        nf = 0.5 * n2
        nf = np.where(ea >= rhs(np.zeros_like(ea)), 0.5, nf)
        return np.where((ea <= 0) | (ea <= rhs(np.full_like(ea, self.LOG2N_MAX))), np.inf, nf)


class TabulatedStrainLife(FatigueModel):
    model_id = "tabulated"
    title = "Tabulated strain range vs cycles (supplier / test curve)"
    equation = ("log-log interpolation of user points (d_eps, N_f); below the first point N_f is clamped to the "
                "first point (conservative); above the last point the last segment slope is extrapolated and flagged")
    citations = ("miner1945", "palmgren1924")

    @classmethod
    def validate_params(cls, params):
        problems: List[str] = []
        pts = params.get("points")
        clean: List[List[float]] = []
        if not isinstance(pts, (list, tuple)) or len(pts) < 2:
            problems.append("points must be a list of at least 2 [strain_range, cycles_to_failure] pairs")
        else:
            for i, p in enumerate(pts):
                try:
                    e, n = float(p[0]), float(p[1])
                except (TypeError, ValueError, IndexError):
                    problems.append(f"points[{i}] must be [strain_range, cycles_to_failure]")
                    continue
                if not (math.isfinite(e) and math.isfinite(n)) or e <= 0 or e >= 1 or n <= 0:
                    problems.append(f"points[{i}] needs 0 < strain_range < 1 and cycles_to_failure > 0")
                    continue
                clean.append([e, n])
            if len(clean) == len(pts):
                if any(b[0] <= a[0] for a, b in zip(clean, clean[1:])):
                    problems.append("points must have strictly increasing strain_range")
                if any(b[1] >= a[1] for a, b in zip(clean, clean[1:])):
                    problems.append("cycles_to_failure must strictly decrease as strain_range increases")
        src = _source(params, problems)
        if problems:
            raise ModelConfigError(problems)
        return {"points": clean, "coefficient_source": src}

    @classmethod
    def describe(cls):
        d = super().describe()
        d["parameters"] = [{"name": "points", "unit": "[strain range (-), cycles to failure]", "required": True,
                            "description": "At least 2 points, strain strictly increasing, N_f strictly decreasing."},
                           *d["parameters"]]
        return d

    def _arrays(self):
        pts = np.asarray(self.params["points"], float)
        return np.log10(pts[:, 0]), np.log10(pts[:, 1])

    def cycles_to_failure(self, strain_range, *, smys_psi, youngs_modulus_psi):
        le, ln = self._arrays()
        x = np.log10(np.maximum(np.asarray(strain_range, float), 1e-12))
        y = np.interp(x, le, ln)  # clamps at both ends
        slope = (ln[-1] - ln[-2]) / (le[-1] - le[-2])
        y = np.where(x > le[-1], ln[-1] + slope * (x - le[-1]), y)
        return np.power(10.0, y)

    def out_of_range(self, strain_range):
        le, _ = self._arrays()
        x = np.log10(np.maximum(np.asarray(strain_range, float), 1e-12))
        return (x < le[0]) | (x > le[-1])


MODELS: Dict[str, Type[FatigueModel]] = {m.model_id: m for m in (CoffinMansonPlastic, StrainLifeTotal, TabulatedStrainLife)}


def build_model(config: Optional[Mapping[str, Any]]) -> FatigueModel:
    if not config or not config.get("model_id"):
        raise ModelConfigError(["fatigue_model.model_id is required"])
    cls = MODELS.get(str(config["model_id"]))
    if cls is None:
        raise ModelConfigError([f"unknown fatigue model {config['model_id']!r}; choose one of {sorted(MODELS)}"])
    return cls(config.get("params") or {})


def list_models() -> List[Dict[str, Any]]:
    return [m.describe() for m in MODELS.values()]


def lame_hoop_ratio(pressure_psi, od_in, wt_in, smys_psi) -> np.ndarray:
    """Inner-wall Lame hoop stress for internal pressure only (pipe at surface), divided by SMYS."""
    ro = np.asarray(od_in, float) / 2.0
    ri = ro - np.asarray(wt_in, float)
    p = np.maximum(np.asarray(pressure_psi, float), 0.0)
    return p * (ro ** 2 + ri ** 2) / (ro ** 2 - ri ** 2) / np.asarray(smys_psi, float)


@dataclass
class PressureDerating:
    """User-supplied life factor vs internal pressure (or hoop-stress ratio); linear interpolation, clamped."""

    basis: str
    points: List[List[float]]
    source: str

    @classmethod
    def from_config(cls, cfg: Optional[Mapping[str, Any]]) -> Optional["PressureDerating"]:
        if not cfg:
            return None
        problems: List[str] = []
        basis = cfg.get("basis")
        if basis not in ("hoop_ratio", "pressure_psi"):
            problems.append("pressure_derating.basis must be 'hoop_ratio' or 'pressure_psi'")
        pts = cfg.get("points") or []
        clean: List[List[float]] = []
        for i, p in enumerate(pts):
            try:
                x, f = float(p[0]), float(p[1])
            except (TypeError, ValueError, IndexError):
                problems.append(f"pressure_derating.points[{i}] must be [x, life_factor]")
                continue
            if not (math.isfinite(x) and math.isfinite(f)) or x < 0 or not (0 < f <= 1):
                problems.append(f"pressure_derating.points[{i}] needs x >= 0 and 0 < life_factor <= 1")
                continue
            clean.append([x, f])
        if len(clean) < 2:
            problems.append("pressure_derating needs at least 2 points")
        elif any(b[0] <= a[0] for a, b in zip(clean, clean[1:])):
            problems.append("pressure_derating x values must be strictly increasing")
        src = str(cfg.get("source") or "").strip()
        if len(src) < 3:
            problems.append("pressure_derating.source is required: cite the derating data")
        if problems:
            raise ModelConfigError(problems)
        return cls(basis=basis, points=clean, source=src[:500])

    def factor(self, pressure_psi, od_in, wt_in, smys_psi) -> Tuple[np.ndarray, np.ndarray]:
        """Life factor per event; missing pressure takes the most severe (lowest) factor and is flagged."""
        p = np.asarray(pressure_psi, float)
        x = lame_hoop_ratio(p, od_in, wt_in, smys_psi) if self.basis == "hoop_ratio" else np.maximum(p, 0.0)
        pts = np.asarray(self.points, float)
        missing = ~np.isfinite(p)
        f = np.interp(np.where(missing, 0.0, x), pts[:, 0], pts[:, 1])
        return np.where(missing, pts[:, 1].min(), f), missing

    def to_dict(self) -> Dict[str, Any]:
        return {"basis": self.basis, "points": self.points, "source": self.source}
