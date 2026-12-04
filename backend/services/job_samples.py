"""Canonical coiled-tubing job sample format.

Every data source is normalised to this one shape before bend counting, so the
fatigue engine never sees source-specific column names or units:

  * CSV / DAQ export import   -> services.job_import
  * manual entry               -> routes.ct_fatigue (manual-job)
  * sandbox simulation         -> routes.ct_fatigue (manual-job, origin "simulated")
  * edge gateway snapshots     -> from_edge_snapshots(); this is the read-only path a
    fleet OPC UA (e.g. Siemens S7 / WinCC OPC UA server) feed will use: the edge
    OPC UA adapter only reads/subscribes, maps tags to canonical channels
    (edge_gateway/adapters/tag_map.py) and publishes TelemetrySnapshot records.

Canonical units are imperial and identical to edge_gateway/adapters/units.py and
the frontend unit system. Missing values are NaN.
"""
from __future__ import annotations

import hashlib
import math
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, List, Mapping, Optional

import numpy as np

# Data origin labels. Only REAL_ORIGINS may enter a real (non-sandbox) reel's history.
ORIGINS = ("imported", "manual", "simulated")
REAL_ORIGINS = frozenset({"imported", "manual"})

# logical field -> canonical array key, dimension, label
FIELDS: Dict[str, Dict[str, Any]] = {
    "timestamp": {"key": "ts", "dimension": "time", "required": True, "label": "Timestamp"},
    "depth": {"key": "depth_ft", "dimension": "length", "required": True, "label": "Depth"},
    "circulating_pressure": {"key": "circulating_pressure_psi", "dimension": "pressure", "required": False,
                             "label": "Circulating pressure"},
    "wellhead_pressure": {"key": "wellhead_pressure_psi", "dimension": "pressure", "required": False,
                          "label": "Wellhead pressure"},
    "weight": {"key": "pipe_weight_lbs", "dimension": "force", "required": False, "label": "Weight"},
    "pump_rate": {"key": "pump_rate_bpm", "dimension": "rate", "required": False, "label": "Pump rate"},
    "volume": {"key": "volume_bbl", "dimension": "volume", "required": False, "label": "Volume"},
}
NUMERIC_FIELDS = tuple(f for f, spec in FIELDS.items() if spec["dimension"] != "time")
CHANNEL_KEYS = tuple(FIELDS[f]["key"] for f in NUMERIC_FIELDS if f != "depth")  # optional channels

CANONICAL_UNIT = {"length": "ft", "pressure": "psi", "force": "lbs", "rate": "bbl/min", "volume": "bbl"}

# Factors to canonical. Keys are lower-case; values mirror edge_gateway/adapters/units.py
# exactly (a parity test guards this, because the backend image cannot import edge_gateway).
UNITS: Dict[str, Dict[str, float]] = {
    "length": {"ft": 1.0, "m": 3.280839895, "in": 1 / 12},
    "pressure": {"psi": 1.0, "kpa": 0.145037738, "mpa": 145.037738, "bar": 14.5037738},
    "force": {"lbs": 1.0, "lb": 1.0, "lbf": 1.0, "klbs": 1000.0, "kn": 224.808943, "dan": 2.24808943,
              "kg": 2.20462262},
    "rate": {"bbl/min": 1.0, "m3/min": 6.289810770, "gal/min": 1 / 42, "l/min": 0.00628981077,
             "m3/h": 6.289810770 / 60, "bbl/h": 1 / 60},
    "volume": {"bbl": 1.0, "m3": 6.289810770, "gal": 1 / 42, "l": 0.00628981077},
}
UNIT_ALIASES = {
    # shared with the edge gateway
    "gpm": "gal/min", "bpm": "bbl/min", "us_gal": "gal", "liter": "l",
    # common DAQ header spellings
    "feet": "ft", "foot": "ft", "meter": "m", "meters": "m", "metre": "m", "metres": "m", "inch": "in",
    "kilopascal": "kpa", "megapascal": "mpa", "lbs.": "lbs", "pounds": "lbs", "klb": "klbs", "kips": "klbs",
    "kip": "klbs", "kgf": "kg", "litre": "l", "litres": "l", "liters": "l", "lpm": "l/min", "m3/hr": "m3/h",
    "bbl/hr": "bbl/h", "bbls": "bbl", "bbls/min": "bbl/min", "gals": "gal",
}


def normalize_unit(unit: Optional[str]) -> Optional[str]:
    if unit is None:
        return None
    u = str(unit).strip().strip("()[]{}").strip().lower()
    u = re.sub(r"\s+per\s+", "/", u.replace("\u00b3", "3").replace("^3", "3")).replace(" ", "")
    return UNIT_ALIASES.get(u, u) or None


def dimension_of(unit: Optional[str]) -> Optional[str]:
    u = normalize_unit(unit)
    return next((dim for dim, table in UNITS.items() if u in table), None)


def units_for(dimension: str) -> List[str]:
    return list(UNITS.get(dimension, {}))


def convert(values: Any, unit: Optional[str], dimension: str) -> np.ndarray:
    """Convert to canonical units. A unit is always required -- nothing is assumed."""
    if not unit:
        raise ValueError(f"a {dimension} unit is required (choose one of {units_for(dimension)})")
    u = normalize_unit(unit)
    table = UNITS.get(dimension)
    if table is None:
        raise ValueError(f"unknown dimension {dimension!r}")
    if u not in table:
        other = dimension_of(u)
        hint = f" ({unit!r} is a {other} unit)" if other else ""
        raise ValueError(f"{unit!r} is not a {dimension} unit{hint}; choose one of {units_for(dimension)}")
    return np.asarray(values, dtype=float) * table[u]


@dataclass
class SampleBlock:
    """Column arrays in canonical units, sorted by strictly increasing ``ts`` (epoch s UTC, or
    relative seconds when ``absolute_time`` is False). Unmapped channels are absent (None)."""

    ts: np.ndarray
    depth_ft: np.ndarray
    channels: Dict[str, np.ndarray] = field(default_factory=dict)
    origin: str = "imported"
    absolute_time: bool = True
    source: Dict[str, Any] = field(default_factory=dict)

    def __post_init__(self):
        self.ts = np.asarray(self.ts, float)
        self.depth_ft = np.asarray(self.depth_ft, float)
        self.channels = {k: np.asarray(v, float) for k, v in (self.channels or {}).items() if v is not None}
        if self.origin not in ORIGINS:
            raise ValueError(f"origin must be one of {ORIGINS}")
        n = len(self.ts)
        if len(self.depth_ft) != n or any(len(v) != n for v in self.channels.values()):
            raise ValueError("all sample columns must have the same length")
        unknown = set(self.channels) - set(CHANNEL_KEYS)
        if unknown:
            raise ValueError(f"unknown channels {sorted(unknown)}")
        if n and (not np.all(np.isfinite(self.ts)) or np.any(np.diff(self.ts) <= 0)):
            raise ValueError("timestamps must be finite and strictly increasing")

    def __len__(self) -> int:
        return len(self.ts)

    def channel(self, key: str) -> Optional[np.ndarray]:
        return self.channels.get(key)

    @property
    def mapped_channels(self) -> List[str]:
        return ["depth_ft", *sorted(self.channels)]

    def time_range(self) -> Optional[List[float]]:
        return [float(self.ts[0]), float(self.ts[-1])] if len(self) else None

    def content_sha256(self) -> str:
        """Fingerprint of the pipe movement (time + depth) independent of file format, column
        names and units: the same job exported twice hashes the same."""
        ts = np.round(self.ts * 1000.0).astype(np.int64)
        d = np.where(np.isfinite(self.depth_ft), np.round(self.depth_ft * 100.0), -2 ** 62).astype(np.int64)
        h = hashlib.sha256(b"aegis-ct-job-v1|abs=%d|" % int(self.absolute_time))
        h.update(ts.tobytes())
        h.update(d.tobytes())
        return h.hexdigest()

    def records(self, limit: Optional[int] = None) -> List[Dict[str, Any]]:
        n = len(self) if limit is None else min(limit, len(self))

        def clean(v: float) -> Optional[float]:
            return float(v) if math.isfinite(v) else None

        return [{"ts": float(self.ts[i]), "depth_ft": clean(self.depth_ft[i]),
                 **{k: clean(v[i]) for k, v in self.channels.items()}} for i in range(n)]


def block_from_records(records: Iterable[Mapping[str, Any]], *, origin: str, absolute_time: bool,
                       source: Optional[Dict[str, Any]] = None) -> SampleBlock:
    """Build a block from canonical-unit dicts (manual entry, simulation, tests)."""
    rows = sorted(list(records), key=lambda r: float(r["ts"]))
    keys = {k for r in rows for k in r if k in CHANNEL_KEYS and r.get(k) is not None}

    def col(k):
        return [float(r[k]) if r.get(k) is not None else math.nan for r in rows]

    return SampleBlock(ts=col("ts"), depth_ft=col("depth_ft"), channels={k: col(k) for k in sorted(keys)},
                       origin=origin, absolute_time=absolute_time, source=source or {})


# --- Edge gateway / OPC UA (read-only) -------------------------------------------------
# Job field <- canonical edge channel(s) published in TelemetrySnapshot.channels.
EDGE_CHANNELS_FOR_FIELD: Dict[str, tuple] = {
    "depth_ft": ("encoder_1_depth_ft", "encoder_2_depth_ft", "encoder_3_depth_ft"),  # median of available
    "circulating_pressure_psi": ("circulating_pressure_psi",),
    "wellhead_pressure_psi": ("wellhead_pressure_psi",),
    "pipe_weight_lbs": ("pipe_weight_lbs",),
    "pump_rate_bpm": ("fluids_total_rate",),
    "volume_bbl": ("fluids_total_vol",),
}


def _epoch(ts: Any) -> float:
    if isinstance(ts, datetime):
        dt = ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    if isinstance(ts, (int, float)):
        return float(ts)
    dt = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
    return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).timestamp()


def from_edge_snapshots(snapshots: Iterable[Mapping[str, Any]], *, source: Optional[Dict[str, Any]] = None) -> SampleBlock:
    """Read-only conversion of edge TelemetrySnapshot dicts ({ts, channels{}}) into a job block.

    Edge channels are already canonical units (the edge normalises at the tag map), so no unit
    conversion happens here. Duplicate timestamps keep the first snapshot.
    """
    rows: Dict[float, Dict[str, float]] = {}
    for snap in snapshots:
        t = _epoch(snap["ts"])
        if not math.isfinite(t) or t in rows:
            continue
        ch = snap.get("channels") or {}
        row: Dict[str, float] = {}
        for key, names in EDGE_CHANNELS_FOR_FIELD.items():
            vals = [float(ch[n]) for n in names if ch.get(n) is not None and math.isfinite(float(ch[n]))]
            if vals:
                row[key] = float(np.median(vals))
        rows[t] = row
    records = [{"ts": t, **r} for t, r in rows.items()]
    for r in records:
        r.setdefault("depth_ft", None)
    return block_from_records(records, origin="imported", absolute_time=True,
                              source={"kind": "edge_snapshot", **(source or {})})


_SAFE = re.compile(r"[^A-Za-z0-9 _.,:;()\[\]/+\-#%]")


def safe_text(value: Any, limit: int = 200) -> str:
    """Strip control/markup characters from user-supplied labels before storing/echoing."""
    return _SAFE.sub("", str(value or ""))[:limit].strip()
