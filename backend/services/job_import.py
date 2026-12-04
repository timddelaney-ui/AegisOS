"""DAQ CSV job import: sniff -> suggest a column/unit mapping -> parse to canonical samples
(services.job_samples) -> data-quality flags.

Nothing is guessed silently: every mapped numeric column needs an explicit unit, ambiguous
date formats must be chosen by the user, and every dropped or altered row is counted and
reported with example line numbers (1-based physical lines of the uploaded file).
"""
from __future__ import annotations

import csv
import hashlib
import io
import math
import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from statistics import median
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

import numpy as np

from services.job_samples import FIELDS, NUMERIC_FIELDS, SampleBlock, convert, dimension_of, normalize_unit

MAX_IMPORT_BYTES = 25 * 1024 * 1024
MAX_IMPORT_ROWS = 300_000
MAX_EXAMPLE_LINES = 50
DELIMITERS = (",", ";", "\t", "|")
DEFAULT_NULL_VALUES = ("", "nan", "null", "none", "n/a", "#n/a", "na", "-", "--", "#value!", "-999.25", "-9999")
TIME_FORMATS = ("auto", "iso", "epoch_s", "epoch_ms", "elapsed_s", "excel_days", "strftime")
STRFTIME_CANDIDATES = (
    "%m/%d/%Y %H:%M:%S", "%m/%d/%Y %H:%M:%S.%f", "%m/%d/%Y %H:%M", "%m/%d/%Y %I:%M:%S %p",
    "%d/%m/%Y %H:%M:%S", "%d/%m/%Y %H:%M:%S.%f", "%d/%m/%Y %H:%M",
    "%Y/%m/%d %H:%M:%S", "%Y/%m/%d %H:%M:%S.%f", "%d.%m.%Y %H:%M:%S", "%d-%b-%Y %H:%M:%S",
    "%d-%b-%y %H:%M:%S", "%Y%m%d %H%M%S",
)
DEFAULT_OPTIONS = {"gap_factor": 5.0, "min_gap_s": 0.0, "spike_k": 10.0, "spike_policy": "exclude"}

FIELD_ALIASES: Dict[str, Tuple[str, ...]] = {
    "timestamp": ("timestamp", "time stamp", "date time", "datetime", "date and time", "time", "elapsed time",
                  "elapsed", "sample time", "log time"),
    "depth": ("depth", "ct depth", "coil depth", "measured depth", "md", "bit depth", "tool depth", "string depth",
              "depth md", "ct md"),
    "circulating_pressure": ("circulating pressure", "circ pressure", "circ press", "circulating press", "pump pressure",
                             "pump press", "ct pressure", "coil pressure", "ct press", "coil press", "cp", "ctp", "circ p"),
    "wellhead_pressure": ("wellhead pressure", "well head pressure", "wellhead press", "whp", "wh pressure", "wh press",
                          "well pressure", "thp", "tubing head pressure"),
    "weight": ("weight", "ct weight", "coil weight", "string weight", "pipe weight", "hookload", "hook load",
               "injector weight", "weight indicator", "wt ind", "load"),
    "pump_rate": ("pump rate", "circ rate", "circulating rate", "flow rate", "fluid rate", "total rate", "pump flow",
                  "rate"),
    "volume": ("total volume", "total vol", "cum volume", "cumulative volume", "pumped volume", "volume", "vol",
               "cum vol"),
}


class ImportProblem(ValueError):
    """User-fixable import problem(s). ``candidates`` lists choices for ambiguous settings."""

    def __init__(self, problems: Sequence[str], *, candidates: Optional[List[str]] = None, status: int = 422):
        self.problems = list(problems)
        self.candidates = candidates
        self.status = status
        super().__init__("; ".join(self.problems))


# ----------------------------------------------------------------------------- sniffing
def decode(raw: bytes) -> Tuple[str, str]:
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16"), "utf-16"
    if b"\x00" in raw[:4096]:
        raise ImportProblem(["file looks binary; export the DAQ data as CSV/text"])
    for enc in ("utf-8-sig", "cp1252"):
        try:
            return raw.decode(enc), enc
        except UnicodeDecodeError:
            continue
    return raw.decode("latin-1"), "latin-1"


def _is_number(s: str) -> bool:
    try:
        return math.isfinite(float(s.strip().replace(",", ".")))
    except ValueError:
        return False


def _detect_delimiter(lines: List[str]) -> str:
    best, best_score = ",", -1.0
    for d in DELIMITERS:
        counts = [len(next(csv.reader([ln], delimiter=d))) for ln in lines[:20]]
        if not counts or counts[0] < 2:
            continue
        consistent = sum(1 for c in counts if c == counts[0]) / len(counts)
        score = consistent * 100 + counts[0]
        if score > best_score:
            best, best_score = d, score
    return best


_BRACKET_UNIT = re.compile(r"[\(\[\{]\s*([^\)\]\}]+?)\s*[\)\]\}]\s*$")


def unit_hint(name: str, units_cell: Optional[str] = None) -> Optional[str]:
    """Known unit from 'Depth (m)', 'WHP [kPa]', 'depth_ft' or a units row cell; None if unknown."""
    cands = []
    if units_cell:
        cands.append(units_cell)
    m = _BRACKET_UNIT.search(name or "")
    if m:
        cands.append(m.group(1))
    toks = re.split(r"[\s_]+", (name or "").strip())
    if len(toks) > 1:
        cands.append(toks[-1])
    for c in cands:
        if dimension_of(c):
            return normalize_unit(c)
    return None


def _norm_header(name: str) -> str:
    s = _BRACKET_UNIT.sub("", (name or "")).lower()
    s = re.sub(r"[^a-z0-9]+", " ", s).strip()
    toks = s.split()
    if len(toks) > 1 and dimension_of(toks[-1]):
        toks = toks[:-1]
    return " ".join(toks)


def _looks_like_units_row(cells: List[str]) -> bool:
    vals = [c.strip() for c in cells if c.strip()]
    if not vals or any(_is_number(v) for v in vals):
        return False
    unitish = sum(1 for v in vals if dimension_of(v) or v.lower().strip("()[]") in ("s", "sec", "hh:mm:ss", "date", "time"))
    return unitish >= max(1, len(vals) // 2)


def sniff(raw: bytes) -> Dict[str, Any]:
    if len(raw) > MAX_IMPORT_BYTES:
        raise ImportProblem([f"file too large (max {MAX_IMPORT_BYTES // (1024 * 1024)} MB)"], status=413)
    text, encoding = decode(raw)
    lines = text.splitlines()
    comments: List[str] = []
    i = 0
    while i < len(lines) and (not lines[i].strip() or lines[i].lstrip().startswith("#")):
        if lines[i].strip():
            comments.append(lines[i].strip()[:300])
        i += 1
    if i >= len(lines):
        raise ImportProblem(["no header row found"])
    sample = [ln for ln in lines[i:i + 60] if ln.strip() and not ln.lstrip().startswith("#")]
    delimiter = _detect_delimiter(sample)
    header = [h.strip() for h in next(csv.reader([lines[i]], delimiter=delimiter))]
    if len(header) < 2:
        raise ImportProblem(["could not find at least two columns in the header row"])
    seen: Dict[str, int] = {}
    for k, h in enumerate(header):
        h = h or f"column_{k + 1}"
        if h in seen:
            seen[h] += 1
            h = f"{h} ({seen[h]})"
        else:
            seen[h] = 1
        header[k] = h
    j = i + 1
    while j < len(lines) and not lines[j].strip():
        j += 1
    units_row = None
    if j < len(lines):
        cells = next(csv.reader([lines[j]], delimiter=delimiter))
        if _looks_like_units_row(cells):
            units_row = [c.strip() for c in cells] + [""] * max(0, len(header) - len(cells))
            j += 1
    data_start = j  # 0-based index of the first data line
    preview = [next(csv.reader([ln], delimiter=delimiter)) for ln in lines[data_start:data_start + 400]
               if ln.strip() and not ln.lstrip().startswith("#")][:10]
    flat = [c.strip() for row in preview for c in row]
    decimal = "," if delimiter != "," and sum(bool(re.fullmatch(r"-?\d+,\d+", c)) for c in flat) > len(flat) / 4 else "."
    columns = []
    for k, h in enumerate(header):
        cell = units_row[k] if units_row and k < len(units_row) else None
        columns.append({"index": k, "name": h, "unit_hint": unit_hint(h, cell), "unit_text": cell or None,
                        "samples": [r[k].strip() for r in preview if k < len(r)][:5]})
    return {
        "encoding": encoding, "delimiter": delimiter, "decimal": decimal, "header": header,
        "header_line": i + 1, "units_row": units_row, "data_start_line": data_start + 1,
        "comment_lines": comments[:20], "synthetic_marker": any("synthetic" in c.lower() for c in comments),
        "columns": columns, "preview_rows": preview, "approx_data_rows": max(0, len(lines) - data_start),
        "_lines": lines,
    }


def public_sniff(sn: Mapping[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in sn.items() if not k.startswith("_")}


def suggest_mapping(sn: Mapping[str, Any]) -> Dict[str, Any]:
    cols = list(sn["columns"])
    names = {c["name"]: _norm_header(c["name"]) for c in cols}
    used: set = set()
    out: Dict[str, Any] = {}
    date_col = next((c["name"] for c in cols if names[c["name"]] == "date"), None)
    time_col = next((c["name"] for c in cols if names[c["name"]] == "time"), None)
    if date_col and time_col:
        out["timestamp"] = {"column": time_col}
        used.update({date_col, time_col})
    for field, aliases in FIELD_ALIASES.items():
        if field in out:
            continue
        best, best_score = None, 0
        for c in cols:
            if c["name"] in used:
                continue
            n = names[c["name"]]
            for a in aliases:
                score = (100 + len(a)) if n == a else (len(a) if re.search(rf"\b{re.escape(a)}\b", n) else 0)
                if score > best_score:
                    best, best_score = c, score
        if best is not None:
            used.add(best["name"])
            out[field] = {"column": best["name"], "confidence": "high" if best_score >= 100 else "low"}
            if field != "timestamp":
                hint = best.get("unit_hint")
                out[field]["unit"] = hint if hint and dimension_of(hint) == FIELDS[field]["dimension"] else None
    return {"columns": out,
            "timestamp": {"format": "auto", "date_column": date_col if (date_col and time_col) else None,
                          "utc_offset_minutes": 0},
            "decimal": sn.get("decimal", "."), "options": dict(DEFAULT_OPTIONS)}


# ----------------------------------------------------------------------------- mapping
def normalize_mapping(mapping: Mapping[str, Any], header: Sequence[str]) -> Dict[str, Any]:
    problems: List[str] = []
    cols_in = (mapping or {}).get("columns") or {}
    if not isinstance(cols_in, Mapping):
        raise ImportProblem(["mapping.columns must be an object"])
    cols: Dict[str, Dict[str, Any]] = {}
    for field, spec in FIELDS.items():
        m = cols_in.get(field) or {}
        col = str(m.get("column") or "").strip()
        if not col:
            if spec["required"]:
                problems.append(f"{spec['label']} column must be mapped")
            continue
        if col not in header:
            problems.append(f"column {col!r} mapped to {spec['label']} is not in the file header")
        if field == "timestamp":
            cols[field] = {"column": col}
            continue
        unit = m.get("unit")
        try:
            convert([0.0], unit, spec["dimension"])
        except ValueError as e:
            problems.append(f"{spec['label']}: {e}")
        cols[field] = {"column": col, "unit": normalize_unit(unit) if unit else None}
    used = [c["column"] for c in cols.values()]
    for dup in sorted({c for c in used if used.count(c) > 1}):
        problems.append(f"column {dup!r} is mapped to more than one field")
    ts_in = (mapping or {}).get("timestamp") or {}
    fmt = ts_in.get("format") or "auto"
    if fmt not in TIME_FORMATS:
        problems.append(f"timestamp format must be one of {list(TIME_FORMATS)}")
    pattern = (ts_in.get("pattern") or "").strip() or None
    if fmt == "strftime" and (not pattern or "%" not in pattern):
        problems.append("timestamp pattern (strftime, e.g. %d/%m/%Y %H:%M:%S) is required for format 'strftime'")
    try:
        offset = int(ts_in.get("utc_offset_minutes") or 0)
        if not -840 <= offset <= 840:
            raise ValueError
    except (TypeError, ValueError):
        problems.append("utc_offset_minutes must be an integer between -840 and 840")
        offset = 0
    date_col = (ts_in.get("date_column") or "").strip() or None
    if date_col and date_col not in header:
        problems.append(f"date column {date_col!r} is not in the file header")
    start_time = (ts_in.get("start_time") or "").strip() or None
    if start_time:
        try:
            datetime.fromisoformat(start_time.replace("Z", "+00:00"))
        except ValueError:
            problems.append("start_time must be ISO-8601 (e.g. 2024-03-01T06:00:00Z)")
    decimal = (mapping or {}).get("decimal") or "."
    if decimal not in (".", ","):
        problems.append("decimal must be '.' or ','")
    delimiter = (mapping or {}).get("delimiter") or None
    if delimiter and delimiter not in DELIMITERS:
        problems.append("delimiter must be one of , ; tab |")
    nulls = (mapping or {}).get("null_values")
    nulls = [str(x).strip().lower() for x in nulls][:50] if isinstance(nulls, list) else list(DEFAULT_NULL_VALUES)
    opts_in = (mapping or {}).get("options") or {}
    opts = dict(DEFAULT_OPTIONS)
    for k, lo, hi in (("gap_factor", 1.5, 1000.0), ("min_gap_s", 0.0, 86400.0), ("spike_k", 3.0, 1000.0)):
        if opts_in.get(k) is not None:
            try:
                v = float(opts_in[k])
                if not lo <= v <= hi:
                    raise ValueError
                opts[k] = v
            except (TypeError, ValueError):
                problems.append(f"options.{k} must be between {lo} and {hi}")
    if opts_in.get("spike_policy") is not None:
        if opts_in["spike_policy"] not in ("exclude", "keep"):
            problems.append("options.spike_policy must be 'exclude' or 'keep'")
        else:
            opts["spike_policy"] = opts_in["spike_policy"]
    if problems:
        raise ImportProblem(problems)
    return {"columns": cols,
            "timestamp": {"format": fmt, "pattern": pattern, "utc_offset_minutes": offset, "date_column": date_col,
                          "start_time": start_time},
            "decimal": decimal, "delimiter": delimiter, "null_values": nulls, "options": opts}


# ----------------------------------------------------------------------------- values
_THOUSANDS_DOT = re.compile(r"^-?\d{1,3}(\.\d{3})+(,\d+)?$")
_THOUSANDS_COMMA = re.compile(r"^-?\d{1,3}(,\d{3})+(\.\d+)?$")
OK, MISSING, INVALID = 0, 1, 2


def parse_numbers(values: Sequence[str], decimal: str, nulls: Sequence[str]) -> Tuple[np.ndarray, np.ndarray]:
    null_set = set(nulls)
    null_nums = set()
    for t in nulls:
        try:
            null_nums.add(float(t))
        except ValueError:
            pass
    if decimal == "." and "nan" in null_set:
        try:  # fast path: every cell is a plain number (the usual DAQ export)
            out = np.asarray(values, dtype=float)
        except (ValueError, TypeError):
            pass
        else:
            status = np.zeros(len(values), dtype=np.int8)
            nulls_hit = np.isnan(out) | np.isin(out, list(null_nums))
            status[nulls_hit] = MISSING
            status[np.isinf(out)] = INVALID
            out[nulls_hit | np.isinf(out)] = np.nan
            return out, status
    out = np.full(len(values), np.nan)
    status = np.zeros(len(values), dtype=np.int8)
    for i, raw in enumerate(values):
        t = (raw or "").strip()
        if t.lower() in null_set:
            status[i] = MISSING
            continue
        if decimal == ",":
            if _THOUSANDS_DOT.match(t):
                t = t.replace(".", "")
            t = t.replace(",", ".")
        elif "," in t and _THOUSANDS_COMMA.match(t):
            t = t.replace(",", "")
        try:
            v = float(t)
        except ValueError:
            status[i] = INVALID
            continue
        if not math.isfinite(v):
            status[i] = INVALID
        elif v in null_nums:
            status[i] = MISSING
        else:
            out[i] = v
    return out, status


def _iso(s: str) -> Optional[datetime]:
    try:
        return datetime.fromisoformat(s.strip().replace("Z", "+00:00"))
    except ValueError:
        return None


def _strp(s: str, pattern: str) -> Optional[datetime]:
    try:
        return datetime.strptime(s.strip(), pattern)
    except ValueError:
        return None


def detect_time_format(samples: Sequence[str]) -> Tuple[str, Optional[str]]:
    vals = [s.strip() for s in samples if s and s.strip()][:200]
    if not vals:
        raise ImportProblem(["timestamp column is empty"])
    nums = []
    for v in vals:
        try:
            nums.append(float(v))
        except ValueError:
            nums = None
            break
    if nums is not None:
        med = median(nums)
        if med > 1e11:
            return "epoch_ms", None
        if med > 1e8:
            return "epoch_s", None
        raise ImportProblem(["timestamps are plain numbers: choose 'elapsed_s' (seconds from start) or 'excel_days'"],
                            candidates=["elapsed_s", "excel_days"])
    need = max(1, math.ceil(0.95 * len(vals)))
    if sum(_iso(v) is not None for v in vals) >= need:
        return "iso", None
    ok = [p for p in STRFTIME_CANDIDATES if sum(_strp(v, p) is not None for v in vals) >= need]
    if len(ok) == 1:
        return "strftime", ok[0]
    if ok:
        raise ImportProblem([f"timestamp format is ambiguous ({' or '.join(ok)}); choose one explicitly"],
                            candidates=ok)
    raise ImportProblem([f"could not recognise timestamps like {vals[0]!r}; choose the format explicitly"],
                        candidates=list(STRFTIME_CANDIDATES))


def parse_timestamps(values: Sequence[str], ts_cfg: Mapping[str, Any]) -> Tuple[np.ndarray, Dict[str, Any]]:
    fmt, pattern = ts_cfg.get("format") or "auto", ts_cfg.get("pattern")
    if fmt == "auto":
        fmt, pattern = detect_time_format(values)
    offset_s = 60.0 * float(ts_cfg.get("utc_offset_minutes") or 0)
    out = np.full(len(values), np.nan)
    absolute, naive_seen = True, False
    if fmt in ("epoch_s", "epoch_ms", "elapsed_s", "excel_days"):
        nums, status = parse_numbers(values, ".", ("",))
        if fmt == "epoch_s":
            out = nums
        elif fmt == "epoch_ms":
            out = nums / 1000.0
        elif fmt == "excel_days":
            out = (nums - 25569.0) * 86400.0 - offset_s
            naive_seen = True
        else:
            start = ts_cfg.get("start_time")
            if start:
                dt = datetime.fromisoformat(start.replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    naive_seen = True
                    base = dt.replace(tzinfo=timezone.utc).timestamp() - offset_s
                else:
                    base = dt.timestamp()
                out = nums + base
            else:
                out, absolute = nums, False
    else:
        for i, v in enumerate(values):
            dt = _iso(v) if fmt == "iso" else _strp(v or "", pattern)
            if dt is None:
                continue
            if dt.tzinfo is None:
                naive_seen = True
                out[i] = dt.replace(tzinfo=timezone.utc).timestamp() - offset_s
            else:
                out[i] = dt.timestamp()
    info = {"format": fmt, "pattern": pattern, "absolute_time": absolute,
            "utc_offset_minutes": int(offset_s // 60) if naive_seen else None,
            "timezone_note": ("timestamps had no UTC offset; interpreted as UTC%+d min" % (offset_s // 60)) if naive_seen else None}
    return out, info


# ----------------------------------------------------------------------------- QC helpers
def _lines(line_nos: np.ndarray, mask: np.ndarray) -> Dict[str, Any]:
    sel = line_nos[mask]
    return {"count": int(mask.sum()), "lines": [int(x) for x in sel[:MAX_EXAMPLE_LINES]]}


def find_spikes(x: np.ndarray, k: float) -> Tuple[np.ndarray, float]:
    """Single-sample out-and-back excursions larger than k robust sigmas of the step size
    (1.4826*MAD of first differences), floored at 1% of the robust (p1-p99) range."""
    idx = np.flatnonzero(np.isfinite(x))
    if len(idx) < 5:
        return np.zeros(0, dtype=int), float("nan")
    v = x[idx]
    d = np.diff(v)
    mad = float(np.median(np.abs(d - np.median(d))))
    rng = float(np.percentile(v, 99) - np.percentile(v, 1))
    thr = max(k * 1.4826 * mad, 0.01 * rng, 1e-9)
    d1, d2 = v[1:-1] - v[:-2], v[2:] - v[1:-1]
    spike = (np.abs(d1) > thr) & (np.abs(d2) > thr) & (np.sign(d1) != np.sign(d2)) & (np.abs(v[2:] - v[:-2]) < thr)
    return idx[1:-1][spike], thr


@dataclass
class ParseResult:
    block: SampleBlock
    qc: Dict[str, Any]
    line_numbers: np.ndarray
    mapping: Dict[str, Any]
    sniff: Dict[str, Any]
    raw_sha256: str

    @property
    def content_sha256(self) -> str:
        return self.block.content_sha256()


def parse(raw: bytes, mapping: Mapping[str, Any], *, origin: str = "imported", sn: Optional[Dict[str, Any]] = None) -> ParseResult:
    sn = sn or sniff(raw)
    m = normalize_mapping(mapping, sn["header"])
    delimiter = m["delimiter"] or sn["delimiter"]
    header = sn["header"]
    col_idx = {name: k for k, name in enumerate(header)}
    lines: List[str] = sn["_lines"]
    start = sn["data_start_line"] - 1
    reader = csv.reader(io.StringIO("\n".join(lines[start:])), delimiter=delimiter)
    wanted = {f: col_idx[c["column"]] for f, c in m["columns"].items()}
    date_k = col_idx.get(m["timestamp"]["date_column"]) if m["timestamp"]["date_column"] else None
    raw_cols: Dict[str, List[str]] = {f: [] for f in wanted}
    dates: List[str] = []
    line_nos: List[int] = []
    blank = short = 0
    for cells in reader:
        if not any(c.strip() for c in cells) or cells[0].lstrip().startswith("#"):
            blank += 1
            continue
        if len(line_nos) >= MAX_IMPORT_ROWS:
            raise ImportProblem([f"too many rows (max {MAX_IMPORT_ROWS}); split the export"], status=413)
        if len(cells) < len(header):
            short += 1
        line_nos.append(start + reader.line_num)
        for f, k in wanted.items():
            raw_cols[f].append(cells[k] if k < len(cells) else "")
        if date_k is not None:
            dates.append(cells[date_k] if date_k < len(cells) else "")
    if not line_nos:
        raise ImportProblem(["no data rows found"])
    lines_arr = np.asarray(line_nos, dtype=np.int64)
    ts_vals = [f"{d.strip()} {t.strip()}" for d, t in zip(dates, raw_cols["timestamp"])] if date_k is not None else raw_cols["timestamp"]
    ts, ts_info = parse_timestamps(ts_vals, m["timestamp"])

    values: Dict[str, np.ndarray] = {}
    status: Dict[str, np.ndarray] = {}
    for f in wanted:
        if f == "timestamp":
            continue
        v, st = parse_numbers(raw_cols[f], m["decimal"], m["null_values"])
        values[f] = convert(v, m["columns"][f]["unit"], FIELDS[f]["dimension"])
        status[f] = st

    qc: Dict[str, Any] = {"rows_read": len(line_nos), "blank_or_comment_rows": blank, "short_rows": short}
    good_ts = np.isfinite(ts)
    qc["timestamp_unparseable"] = _lines(lines_arr, ~good_ts)
    if good_ts.sum() < 2:
        raise ImportProblem(["fewer than 2 rows have a valid timestamp; check the timestamp column and format"])
    keep = np.flatnonzero(good_ts)
    ts_k = ts[keep]
    prev_max = np.maximum.accumulate(np.concatenate([[-np.inf], ts_k[:-1]]))
    ooo = ts_k < prev_max
    qc["out_of_order"] = _lines(lines_arr[keep], ooo)
    keep = keep[np.argsort(ts_k, kind="stable")]  # sorted into place, file order kept for ties
    ts_s = ts[keep]
    dup = np.concatenate([[False], np.diff(ts_s) == 0])
    first_of_group = np.maximum.accumulate(np.where(~dup, np.arange(len(keep)), 0))
    same = np.ones(len(keep), dtype=bool)
    for f, v in values.items():
        a, b = v[keep], v[keep][first_of_group]
        same &= (a == b) | (np.isnan(a) & np.isnan(b))
    qc["duplicates"] = {"exact": _lines(lines_arr[keep], dup & same),
                        "conflicting": _lines(lines_arr[keep], dup & ~same),
                        "policy": "first row kept"}
    keep = keep[~dup]
    ts_f, ln_f = ts[keep], lines_arr[keep]
    cols_f = {f: v[keep].copy() for f, v in values.items()}

    qc["missing"] = {f: _lines(ln_f, status[f][keep] == MISSING) for f in cols_f}
    qc["invalid"] = {f: _lines(ln_f, status[f][keep] == INVALID) for f in cols_f}
    opts = m["options"]
    spikes: Dict[str, Any] = {}
    for f, v in cols_f.items():
        idx, thr = find_spikes(v, opts["spike_k"])
        mask = np.zeros(len(v), dtype=bool)
        mask[idx] = True
        spikes[f] = {**_lines(ln_f, mask), "threshold": None if math.isnan(thr) else round(thr, 6),
                     "unit": FIELDS[f]["dimension"], "excluded": opts["spike_policy"] == "exclude"}
        if opts["spike_policy"] == "exclude":
            v[mask] = np.nan
    qc["spikes"] = spikes

    dt = np.diff(ts_f)
    med_dt = float(np.median(dt)) if len(dt) else 0.0
    thr_gap = max(opts["gap_factor"] * med_dt, opts["min_gap_s"])
    gi = np.flatnonzero(dt > thr_gap) if med_dt > 0 else np.zeros(0, dtype=int)
    depth = cols_f["depth"]
    gaps = []
    for g in gi[:MAX_EXAMPLE_LINES]:
        before = depth[: g + 1][np.isfinite(depth[: g + 1])]
        after = depth[g + 1:][np.isfinite(depth[g + 1:])]
        gaps.append({"start_ts": float(ts_f[g]), "end_ts": float(ts_f[g + 1]), "duration_s": float(dt[g]),
                     "line_before": int(ln_f[g]), "line_after": int(ln_f[g + 1]),
                     "depth_change_ft": float(after[0] - before[-1]) if len(before) and len(after) else None})
    qc["gaps"] = {"count": int(len(gi)), "threshold_s": thr_gap, "median_dt_s": med_dt, "items": gaps,
                  "note": "Direction reversals inside a gap are not visible; bend counts across gaps are a lower bound."}
    finite_depth = np.isfinite(depth)
    if finite_depth.sum() < 2:
        raise ImportProblem(["fewer than 2 valid depth values after quality filtering"])
    qc["rows_used"] = int(len(ts_f))
    qc["depth_rows_used"] = int(finite_depth.sum())
    qc["time_range"] = [float(ts_f[0]), float(ts_f[-1])]
    qc["duration_s"] = float(ts_f[-1] - ts_f[0])
    qc["depth_range_ft"] = [float(np.nanmin(depth)), float(np.nanmax(depth))]
    qc["sampling"] = {"median_dt_s": med_dt, "min_dt_s": float(dt.min()) if len(dt) else None,
                      "max_dt_s": float(dt.max()) if len(dt) else None}
    qc["timestamp"] = ts_info
    flags = (qc["timestamp_unparseable"]["count"] + qc["out_of_order"]["count"] + qc["duplicates"]["exact"]["count"]
             + qc["duplicates"]["conflicting"]["count"] + qc["gaps"]["count"]
             + sum(x["count"] for x in qc["missing"].values()) + sum(x["count"] for x in qc["invalid"].values())
             + sum(x["count"] for x in spikes.values()))
    qc["flag_total"] = int(flags)

    channels = {FIELDS[f]["key"]: v for f, v in cols_f.items() if f != "depth"}
    block = SampleBlock(ts=ts_f, depth_ft=depth, channels=channels, origin=origin,
                        absolute_time=ts_info["absolute_time"], source={"kind": "csv"})
    return ParseResult(block=block, qc=qc, line_numbers=ln_f, mapping=m, sniff=sn,
                       raw_sha256=hashlib.sha256(raw).hexdigest())


def decimate(block: SampleBlock, max_points: int = 600) -> Dict[str, List[Optional[float]]]:
    """Light preview series for charts (stride decimation keeps the last sample)."""
    n = len(block)
    idx = np.unique(np.concatenate([np.linspace(0, n - 1, min(n, max_points)).astype(int), [n - 1]])) if n else []

    def col(a):
        return [float(a[i]) if math.isfinite(a[i]) else None for i in idx]

    out = {"ts": col(block.ts), "depth_ft": col(block.depth_ft)}
    for k in ("circulating_pressure_psi", "wellhead_pressure_psi"):
        if block.channel(k) is not None:
            out[k] = col(block.channel(k))
    return out


def iso(ts: Optional[float], absolute: bool = True) -> Optional[str]:
    if ts is None or not math.isfinite(ts):
        return None
    if not absolute:
        return str(timedelta(seconds=round(ts)))
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()
