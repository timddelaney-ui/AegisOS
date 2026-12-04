"""Coiled-tubing fatigue tracking: DAQ CSV job import, string setup, bend events, per-section damage.

Read-only towards equipment: nothing here (or in the edge adapters it can reuse) writes to a PLC, OPC UA
server or controls anything. Every damage figure is labelled UNVALIDATED (physics/fatigue_models.py).

Data origins never mix: each job is ``imported``, ``manual`` or ``simulated``. Simulated jobs are accepted
only on sandbox reels, and a CSV whose leading comments say "SYNTHETIC" is always treated as simulated.
Cumulative damage is re-evaluated from stored events, so undo and model changes stay consistent.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import logging
import math
import uuid
from typing import Any, Dict, List, Literal, Optional, Tuple

import numpy as np
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.encoders import jsonable_encoder
from fastapi.responses import Response
from pydantic import BaseModel, Field
from pymongo.errors import DuplicateKeyError

from phase1_modules import now_utc, require_crew, require_shared_scope, require_supervisor
from physics import ct_string as cts
from physics.fatigue_models import (CITATIONS, VALIDATION_NOTE, VALIDATION_STATUS, ModelConfigError,
                                    PressureDerating, build_model, list_models)
from services import job_import as ji
from services.job_samples import (FIELDS, ORIGINS, REAL_ORIGINS, SampleBlock, block_from_records, safe_text,
                                  units_for)

logger = logging.getLogger(__name__)

EVENT_CHUNK = 5000
MAX_EVENTS = 2_000_000
SHARE_SCOPES = {"all", "fatigue", "reels"}
MATERIAL_KEYS = ("youngs_modulus_psi", "fatigue_model", "pressure_derating", "welds", "prior_fatigue")
EVENT_ROUND = {"section": None, "etype": None, "t": 3, "depth_ft": 2, "c_ft": 3, "bend_radius_in": 4,
               "circ_psi": 1, "whp_psi": 1}
JOB_LIST_PROJECTION = {"_id": 0, "qc": 0, "mapping": 0, "sniff": 0}


# ----------------------------------------------------------------------------- helpers
def clean(v: Any) -> Any:
    """numpy scalars/arrays and non-finite floats -> plain JSON/BSON values."""
    if isinstance(v, dict):
        return {str(k): clean(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [clean(x) for x in v]
    if isinstance(v, np.ndarray):
        return clean(v.tolist())
    if isinstance(v, np.bool_):
        return bool(v)
    if isinstance(v, np.integer):
        return int(v)
    if isinstance(v, (float, np.floating)):
        f = float(v)
        return f if math.isfinite(f) else None
    return v


def rounded(a: Any, nd: int) -> List[Optional[float]]:
    return [round(x, nd) if math.isfinite(x) else None for x in np.asarray(a, float).tolist()]


def problem(status: int, message: str, problems: Optional[List[str]] = None, **extra: Any) -> HTTPException:
    return HTTPException(status, jsonable_encoder(clean({"message": message, "problems": list(problems or []), **extra})))


def hash_json(obj: Any) -> str:
    return hashlib.sha256(json.dumps(clean(obj), sort_keys=True, default=str).encode()).hexdigest()


def taper_hash(reel: Dict[str, Any]) -> str:
    ivs = sorted(reel.get("intervals") or [], key=lambda r: float(r.get("start_md_ft") or 0))
    rows = []
    for iv in ivs:
        smys = iv.get("smys_psi")
        rows.append([float(iv.get("start_md_ft") or 0), float(iv.get("end_md_ft") or 0), float(iv.get("od_in") or 0),
                     float(iv.get("wt_in") or 0), str(iv.get("grade") or "").upper(),
                     float(smys) if smys not in (None, "") else None])
    return hash_json({"length": float(reel.get("total_length_ft") or 0), "intervals": rows})


def material_signature(reel: Dict[str, Any], setup: Dict[str, Any]) -> str:
    """Everything that changes the damage of events already recorded."""
    return hash_json({"taper": taper_hash(reel), **{k: setup.get(k) for k in MATERIAL_KEYS}})


def load_string(reel: Dict[str, Any]):
    """(StringModel, FatigueModel, PressureDerating|None, problems). Never substitutes defaults."""
    setup = reel.get("ct_setup") or {}
    problems: List[str] = []
    model = fm = der = None
    if not setup:
        problems.append("String setup has not been saved for this reel.")
    elif setup.get("taper_hash") != taper_hash(reel):
        problems.append("Reel length or taper (OD / wall / grade) changed since String Setup was saved. "
                        "Review and save String Setup.")
    try:
        model = cts.build_string(reel, setup)
    except cts.SetupError as e:
        problems += e.problems
    try:
        fm = build_model(setup.get("fatigue_model"))
    except ModelConfigError as e:
        problems += [f"fatigue model: {p}" for p in e.problems]
    try:
        der = PressureDerating.from_config(setup.get("pressure_derating"))
    except ModelConfigError as e:
        problems += e.problems
    return model, fm, der, problems


def require_string(reel: Dict[str, Any]):
    model, fm, der, problems = load_string(reel)
    if problems:
        raise problem(422, "String setup is incomplete for this reel.", problems)
    return model, fm, der


def encode_events(ev: cts.EventSet) -> Dict[str, List[Any]]:
    cols: Dict[str, List[Any]] = {}
    for k in cts.EventSet.COLUMNS:
        a = getattr(ev, k)
        cols[k] = a.astype(int).tolist() if EVENT_ROUND[k] is None else rounded(a, EVENT_ROUND[k])
    return cols


def decode_events(chunks: List[Dict[str, Any]]) -> cts.EventSet:
    cols: Dict[str, List[Any]] = {k: [] for k in cts.EventSet.COLUMNS}
    for ch in sorted(chunks, key=lambda c: c["chunk"]):
        for k in cols:
            cols[k].extend(ch["columns"][k])
    return cts.EventSet.from_columns({k: [math.nan if v is None else v for v in vals] for k, vals in cols.items()})


def damage_warnings(der: Optional[PressureDerating], stats: Dict[str, Any]) -> List[str]:
    out = []
    if der is None:
        out.append("Pressure effect NOT modeled: no pressure derating configured for this reel.")
    elif stats.get("events_missing_pressure"):
        out.append(f"{stats['events_missing_pressure']} events had no circulating pressure; the most severe "
                   "derating factor was used for them.")
    if stats.get("out_of_model_range_events"):
        out.append(f"{stats['out_of_model_range_events']} events are outside the fatigue model's tabulated range "
                   "(clamped / extrapolated).")
    if stats.get("elastic_only_events"):
        out.append(f"{stats['elastic_only_events']} events had no plastic strain under the model (no damage counted).")
    return out


def section_position(model: cts.StringModel, i: Optional[int]) -> Optional[Dict[str, float]]:
    if i is None:
        return None
    c0, c1 = i * model.section_length_ft, (i + 1) * model.section_length_ft
    return {"section": int(i), "material_start_ft": c0, "material_end_ft": c1,
            "from_core_end_ft": round(max(c0 - model.c_lo, 0.0), 3),
            "from_downhole_end_ft": round(max(model.c_hi - c1, 0.0), 3)}


def iso_or_none(ts: Optional[float], absolute: bool) -> Optional[str]:
    return ji.iso(ts, absolute) if ts is not None else None


# ----------------------------------------------------------------------------- request bodies
class TaperInterval(BaseModel):
    start_md_ft: float = Field(..., ge=0, le=100000, allow_inf_nan=False)
    end_md_ft: float = Field(..., gt=0, le=100000, allow_inf_nan=False)
    od_in: float = Field(..., gt=0, le=10, allow_inf_nan=False)
    wt_in: float = Field(..., gt=0, le=2, allow_inf_nan=False)
    grade: str = Field(..., min_length=1, max_length=40)  # no default grade
    smys_psi: Optional[float] = Field(None, gt=0, le=200000, allow_inf_nan=False)


class Taper(BaseModel):
    total_length_ft: float = Field(..., gt=0, le=100000, allow_inf_nan=False)
    intervals: List[TaperInterval] = Field(..., min_length=1, max_length=200)


class SetupBody(BaseModel):
    section_length_ft: Optional[float] = None
    reel_core_diameter_in: Optional[float] = None
    wraps_per_layer: Optional[float] = None
    gooseneck_radius_in: Optional[float] = None
    gooseneck_arc_deg: Optional[float] = None
    ref_to_gooseneck_ft: Optional[float] = None
    gooseneck_to_reel_ft: Optional[float] = None
    youngs_modulus_psi: Optional[float] = None
    reversal_deadband_ft: Optional[float] = None
    fatigue_model: Optional[Dict[str, Any]] = None
    pressure_derating: Optional[Dict[str, Any]] = None
    welds: List[Dict[str, Any]] = Field(default_factory=list, max_length=500)
    prior_fatigue: List[Dict[str, Any]] = Field(default_factory=list, max_length=2000)
    taper: Optional[Taper] = None
    reevaluate_history: bool = False
    reason: Optional[str] = Field(None, max_length=500)


class CutBody(BaseModel):
    end: Literal["downhole", "core"]
    length_ft: float = Field(..., gt=0, le=100000, allow_inf_nan=False)
    reason: str = Field(..., min_length=3, max_length=500)


class ReasonBody(BaseModel):
    reason: str = Field(..., min_length=3, max_length=500)


class MappingBody(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    mapping: Dict[str, Any]
    header: Optional[List[str]] = Field(None, max_length=500)


class ManualPoint(BaseModel):
    depth_ft: float = Field(..., ge=-1000, le=100000, allow_inf_nan=False)
    ts: Optional[float] = Field(None, ge=0, le=1e7, allow_inf_nan=False)  # seconds from job start
    circulating_pressure_psi: Optional[float] = Field(None, ge=-1000, le=50000, allow_inf_nan=False)
    wellhead_pressure_psi: Optional[float] = Field(None, ge=-1000, le=50000, allow_inf_nan=False)


class ManualJob(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    job_date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    origin: Literal["manual", "simulated"] = "manual"
    bha_length_ft: float = Field(..., ge=0, le=2000, allow_inf_nan=False)
    points: List[ManualPoint] = Field(..., min_length=2, max_length=20000)
    notes: Optional[str] = Field(None, max_length=500)


# ----------------------------------------------------------------------------- indexes
async def ensure_indexes(db) -> None:
    await db.ct_jobs.create_index("job_id", unique=True)
    await db.ct_jobs.create_index([("team_id", 1), ("reel_id", 1), ("status", 1), ("committed_at", 1)])
    # A job can be applied once per team: undone jobs drop out of the partial index and may be re-imported.
    await db.ct_jobs.create_index([("team_id", 1), ("content_sha256", 1)], unique=True, name="ct_jobs_applied_content",
                                  partialFilterExpression={"status": "applied"})
    await db.ct_jobs.create_index([("team_id", 1), ("raw_sha256", 1)], unique=True, name="ct_jobs_applied_file",
                                  partialFilterExpression={"status": "applied", "raw_sha256": {"$type": "string"}})
    await db.ct_job_events.create_index([("job_id", 1), ("chunk", 1)], unique=True)
    await db.ct_import_mappings.create_index([("team_id", 1), ("name", 1)], unique=True)
    await db.ct_reel_damage.create_index([("team_id", 1), ("reel_id", 1)], unique=True)
    await db.ct_cuts.create_index([("team_id", 1), ("reel_id", 1), ("created_at", -1)])
    await db.ct_setup_history.create_index([("team_id", 1), ("reel_id", 1), ("revision", -1)])


async def delete_reel_data(db, team_id: str, reel_id: str) -> None:
    q = {"team_id": team_id, "reel_id": reel_id}
    for coll in ("ct_job_events", "ct_jobs", "ct_cuts", "ct_reel_damage", "ct_setup_history"):
        await db[coll].delete_many(q)


# ----------------------------------------------------------------------------- router
def build_router(*, require_user, db, chain_audit=None) -> APIRouter:
    r = APIRouter(prefix="/ct-fatigue", tags=["ct-fatigue"])

    async def audit(user, action, *, target=None, meta=None, payload_hash=None):
        if chain_audit is not None:
            await chain_audit(user, action, target=target, meta=clean(meta or {}), payload_hash=payload_hash)

    def team_of(user: dict) -> str:
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "Create a crew/workspace first.")
        return team_id

    def share_guard(user: dict, reel_id: Optional[str]) -> None:
        share = require_shared_scope(user, SHARE_SCOPES)
        if share:
            allowed = share.get("reel_id") or (share.get("target_id") if share.get("scope") in {"fatigue", "reels"} else None)
            if not allowed:
                raise HTTPException(403, "This shared link is not assigned to a reel.")
            if reel_id != allowed:
                raise HTTPException(403, "This shared link is limited to its assigned reel.")

    async def get_reel(team_id: str, reel_id: str, *, writable: bool = False) -> Dict[str, Any]:
        reel = await db.reels.find_one({"reel_id": reel_id, "team_id": team_id}, {"_id": 0})
        if not reel:
            raise HTTPException(404, "Reel not found.")
        if writable and reel.get("retired"):
            raise HTTPException(400, "Reel is retired.")
        return reel

    async def get_job(team_id: str, job_id: str, projection=None) -> Dict[str, Any]:
        job = await db.ct_jobs.find_one({"job_id": job_id, "team_id": team_id}, projection or {"_id": 0})
        if not job:
            raise HTTPException(404, "Job not found.")
        return job

    async def applied_jobs(team_id: str, reel_id: str) -> List[Dict[str, Any]]:
        return await db.ct_jobs.find(
            {"team_id": team_id, "reel_id": reel_id, "status": "applied"},
            {"_id": 0, "job_id": 1, "origin": 1, "name": 1, "committed_at": 1}).sort("committed_at", 1).to_list(20000)

    async def load_events(job_id: str) -> cts.EventSet:
        return decode_events(await db.ct_job_events.find({"job_id": job_id}, {"_id": 0}).to_list(100000))

    async def cumulative(team_id: str, reel: Dict[str, Any], model, fm, der) -> Dict[str, Any]:
        reel_id = reel["reel_id"]
        jobs = await applied_jobs(team_id, reel_id)
        key = hash_json({"v": 1, "setup": reel.get("ct_setup"), "taper": taper_hash(reel),
                         "jobs": [j["job_id"] for j in jobs]})
        cached = await db.ct_reel_damage.find_one({"team_id": team_id, "reel_id": reel_id}, {"_id": 0})
        if cached and cached.get("key") == key:
            return cached
        n = model.n_sections
        by_origin = {o: np.zeros(n) for o in ORIGINS}
        counts = np.zeros((n, 4), dtype=np.int64)
        pmax = np.full(n, np.nan)
        totals = {"events": 0, "events_without_section_properties": 0, "elastic_only_events": 0,
                  "out_of_model_range_events": 0, "events_missing_pressure": 0}
        per_job = []
        for j in jobs:
            res = cts.evaluate_damage(model, await load_events(j["job_id"]), fm, der)
            by_origin[j["origin"]] += res.section_damage
            counts += res.section_counts
            pmax = np.fmax(pmax, res.section_max_circ_psi)
            for k in totals:
                totals[k] += int(res.stats.get(k) or 0)
            per_job.append({"job_id": j["job_id"], "name": j.get("name"), "origin": j["origin"],
                            "damage_max": res.stats["job_damage_max"], "section": res.stats["job_damage_section"]})
        prior = model.prior_damage()
        total = prior + sum(by_origin.values())
        live = model.live_mask()
        doc = {
            "team_id": team_id, "reel_id": reel_id, "key": key, "computed_at": now_utc(),
            "n_sections": n, "section_length_ft": model.section_length_ft,
            "live": live.tolist(), "prior": rounded(prior, 8), "total": rounded(total, 8),
            "by_origin": {o: rounded(v, 8) for o, v in by_origin.items()},
            "counts": {name: counts[:, i].tolist() for i, name in enumerate(cts.EVENT_TYPES)},
            "max_circ_psi": rounded(pmax, 1), "per_job": clean(per_job), "stats": totals,
        }
        await db.ct_reel_damage.replace_one({"team_id": team_id, "reel_id": reel_id}, dict(doc), upsert=True)
        return doc

    def summarize(doc: Dict[str, Any], model) -> Dict[str, Any]:
        total = np.array([x or 0.0 for x in doc["total"]])
        live = np.array(doc["live"], dtype=bool)
        if live.any() and total[live].max() > 0:
            i = int(np.flatnonzero(live)[np.argmax(total[live])])
            worst = {**section_position(model, i), "damage": float(total[i])}
        else:
            worst = None
        dead = ~live & (total > 0)
        return {"damage_max_live": float(total[live].max()) if live.any() else 0.0, "worst_section": worst,
                "removed_sections_with_damage": int(dead.sum()),
                "removed_damage_max": float(total[dead].max()) if dead.any() else 0.0,
                "applied_jobs": len(doc["per_job"]), "events": doc["stats"]["events"]}

    async def find_duplicate(team_id: str, *, raw_sha: Optional[str], content_sha: Optional[str],
                             reel_id: Optional[str] = None, time_range=None, absolute: bool = False):
        proj = {"_id": 0, "job_id": 1, "name": 1, "reel_id": 1, "committed_at": 1, "raw_sha256": 1, "origin": 1}
        ors = [q for q in ({"raw_sha256": raw_sha} if raw_sha else None,
                           {"content_sha256": content_sha} if content_sha else None) if q]
        if ors:
            d = await db.ct_jobs.find_one({"team_id": team_id, "status": "applied", "$or": ors}, proj)
            if d:
                return d, ("same file" if raw_sha and d.get("raw_sha256") == raw_sha else "same time and depth data")
        if reel_id and absolute and time_range:
            d = await db.ct_jobs.find_one({"team_id": team_id, "reel_id": reel_id, "status": "applied",
                                           "absolute_time": True, "time_start": {"$lt": time_range[1]},
                                           "time_end": {"$gt": time_range[0]}}, proj)
            if d:
                return d, "time range overlaps a job already applied to this reel"
        return None, None

    def duplicate_error(dup: Dict[str, Any], why: str) -> HTTPException:
        return problem(409, f"Job already imported ({why}): '{dup.get('name')}'. Undo that job first to re-import.",
                       [f"existing job {dup['job_id']} on reel {dup['reel_id']}"],
                       duplicate_of={k: dup.get(k) for k in ("job_id", "name", "reel_id", "committed_at")}, match=why)

    def check_origin(reel: Dict[str, Any], origin: str) -> None:
        if origin not in ORIGINS:
            raise problem(422, f"origin must be one of {list(ORIGINS)}")
        if origin == "simulated" and not reel.get("sandbox"):
            raise problem(400, "Simulated data cannot be added to a real reel. Use a sandbox reel.",
                          ["Simulated jobs never enter real reel history."])

    async def read_upload(file: UploadFile) -> bytes:
        raw = await file.read(ji.MAX_IMPORT_BYTES + 1)
        if len(raw) > ji.MAX_IMPORT_BYTES:
            raise problem(413, f"File too large (max {ji.MAX_IMPORT_BYTES // (1024 * 1024)} MB).")
        if not raw:
            raise problem(422, "The uploaded file is empty.")
        return raw

    def sniff_or_422(raw: bytes) -> Dict[str, Any]:
        try:
            return ji.sniff(raw)
        except ji.ImportProblem as e:
            raise problem(e.status, "File could not be read.", e.problems)

    def resolve_origin(requested: Optional[str], sn: Dict[str, Any]) -> Tuple[str, bool]:
        if sn.get("synthetic_marker"):
            return "simulated", True
        o = (requested or "imported").strip().lower()
        if o not in ("imported", "simulated"):
            raise problem(422, "A file import is 'imported' (real DAQ data) or 'simulated'.")
        return o, False

    def parse_or_422(raw: bytes, mapping_json: str, origin: str, sn: Dict[str, Any]) -> ji.ParseResult:
        try:
            mapping = json.loads(mapping_json) if mapping_json else None
        except json.JSONDecodeError:
            raise problem(422, "mapping must be a JSON object.")
        if not isinstance(mapping, dict):
            raise problem(422, "mapping must be a JSON object.")
        try:
            return ji.parse(raw, mapping, origin=origin, sn=sn)
        except ji.ImportProblem as e:
            raise problem(e.status, "Import could not be parsed.", e.problems, candidates=e.candidates)
        except ValueError as e:
            raise problem(422, "Import could not be parsed.", [str(e)])

    def run_events(model, block: SampleBlock, bha_length_ft: float) -> cts.EventSet:
        try:
            ev = cts.detect_events(model, block.ts, block.depth_ft,
                                   circ_psi=block.channel("circulating_pressure_psi"),
                                   whp_psi=block.channel("wellhead_pressure_psi"), bha_length_ft=bha_length_ft)
        except cts.DepthRangeError as e:
            raise problem(422, "Depth data does not fit this string.", [str(e)])
        if len(ev) > MAX_EVENTS:
            raise problem(422, f"{len(ev)} bend events exceeds the limit of {MAX_EVENTS}.",
                          ["If the depth signal jitters, set a reversal deadband in String Setup."])
        return ev

    def event_summary(model, ev: cts.EventSet, res: cts.DamageResult) -> Dict[str, Any]:
        runs = ev.runs
        notes = []
        if runs.get("micro_runs"):
            notes.append(f"{runs['micro_runs']} depth reversals were shorter than one section "
                         f"({model.section_length_ft:g} ft). If these are encoder jitter, set a reversal deadband.")
        return {"events": len(ev), "counts": ev.type_counts(), "runs": runs, "notes": notes,
                "job_damage_max": res.stats["job_damage_max"],
                "worst_section": section_position(model, res.stats["job_damage_section"]), "stats": res.stats}

    async def commit_block(user: dict, team_id: str, reel: Dict[str, Any], block: SampleBlock, *, name: str,
                           origin: str, bha_length_ft: float, source: Dict[str, Any], content_sha: str,
                           raw_sha: Optional[str], qc: Optional[Dict[str, Any]] = None,
                           mapping: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Shared commit path for CSV, manual and (future) edge/OPC UA blocks."""
        check_origin(reel, origin)
        model, fm, der = require_string(reel)
        dup, why = await find_duplicate(team_id, raw_sha=raw_sha, content_sha=content_sha, reel_id=reel["reel_id"],
                                        time_range=block.time_range(), absolute=block.absolute_time)
        if dup:
            raise duplicate_error(dup, why)
        ev = run_events(model, block, bha_length_ft)
        res = cts.evaluate_damage(model, ev, fm, der)
        job_id = f"ctjob_{uuid.uuid4().hex[:12]}"
        cols = encode_events(ev)
        for k, start in enumerate(range(0, max(len(ev), 1), EVENT_CHUNK)):
            await db.ct_job_events.insert_one({
                "job_id": job_id, "team_id": team_id, "reel_id": reel["reel_id"], "chunk": k,
                "n": len(cols["section"][start:start + EVENT_CHUNK]),
                "columns": {c: v[start:start + EVENT_CHUNK] for c, v in cols.items()}})
        tr = block.time_range()
        now = now_utc()
        setup = reel.get("ct_setup") or {}
        job = clean({
            "job_id": job_id, "team_id": team_id, "reel_id": reel["reel_id"], "reel_name": reel.get("name"),
            "reel_sandbox": bool(reel.get("sandbox")), "name": name, "origin": origin, "status": "applied",
            "source": source, "raw_sha256": raw_sha, "content_sha256": content_sha,
            "absolute_time": block.absolute_time, "time_start": tr[0] if block.absolute_time else None,
            "time_end": tr[1] if block.absolute_time else None,
            "time_range_iso": [ji.iso(tr[0], block.absolute_time), ji.iso(tr[1], block.absolute_time)],
            "samples": len(block), "channels": block.mapped_channels, "qc": qc, "mapping": mapping,
            "params": {"bha_length_ft": bha_length_ft, "setup_revision": setup.get("revision"),
                       "string": {k: v for k, v in model.describe().items() if k != "reel_layers"},
                       "fatigue_model_id": fm.model_id, "pressure_derating": der is not None},
            "summary": event_summary(model, ev, res), "event_count": len(ev),
            "validation_status": VALIDATION_STATUS,
        })
        job["committed_at"] = now
        job["committed_by"] = user.get("email")
        try:
            await db.ct_jobs.insert_one(dict(job))
        except DuplicateKeyError:
            await db.ct_job_events.delete_many({"job_id": job_id})
            dup, why = await find_duplicate(team_id, raw_sha=raw_sha, content_sha=content_sha)
            raise duplicate_error(dup or {"job_id": "?", "reel_id": "?"}, why or "concurrent import")
        except Exception:
            await db.ct_job_events.delete_many({"job_id": job_id})
            raise
        await audit(user, "ct_fatigue.job.commit", target=job_id, payload_hash=raw_sha or content_sha,
                    meta={"reel_id": reel["reel_id"], "origin": origin, "events": len(ev), "name": name})
        doc = await cumulative(team_id, reel, model, fm, der)
        job.pop("_id", None)
        return {"job": job, "cumulative": summarize(doc, model),
                "warnings": damage_warnings(der, res.stats), "validation_status": VALIDATION_STATUS,
                "validation_note": VALIDATION_NOTE}

    # ------------------------------------------------------------------ reference data
    @r.get("/models")
    async def models(user: dict = Depends(require_user)):
        return {
            "models": list_models(), "citations": CITATIONS, "event_types": list(cts.EVENT_TYPES),
            "setup_fields": {k: {"min": lo, "max": hi, "unit": u, "description": d, "required": True}
                             for k, (lo, hi, u, d) in cts.SETUP_NUMBERS.items()}
            | {k: {"min": lo, "max": hi, "unit": u, "description": d, "required": False}
               for k, (lo, hi, u, d) in cts.OPTIONAL_NUMBERS.items()},
            "grades": cts.GRADE_SMYS_PSI, "origins": list(ORIGINS),
            "import": {"fields": {f: {"key": s["key"], "dimension": s["dimension"], "required": s["required"],
                                      "label": s["label"], "units": units_for(s["dimension"])
                                      if s["dimension"] != "time" else []} for f, s in FIELDS.items()},
                       "time_formats": list(ji.TIME_FORMATS), "null_values": list(ji.DEFAULT_NULL_VALUES),
                       "options": ji.DEFAULT_OPTIONS, "max_bytes": ji.MAX_IMPORT_BYTES, "max_rows": ji.MAX_IMPORT_ROWS},
            "validation_status": VALIDATION_STATUS, "validation_note": VALIDATION_NOTE,
        }

    # ------------------------------------------------------------------ reel setup
    async def reel_state(team_id: str, reel: Dict[str, Any]) -> Dict[str, Any]:
        model, fm, der, problems = load_string(reel)
        reel_id = reel["reel_id"]
        n_applied = await db.ct_jobs.count_documents({"team_id": team_id, "reel_id": reel_id, "status": "applied"})
        cuts = await db.ct_cuts.find({"team_id": team_id, "reel_id": reel_id},
                                     {"_id": 0, "before": 0}).sort("created_at", -1).to_list(500)
        return clean({
            "reel": {k: reel.get(k) for k in ("reel_id", "name", "serial", "total_length_ft", "intervals", "sandbox",
                                               "retired", "is_active")},
            "setup": reel.get("ct_setup"), "setup_complete": not problems, "problems": problems,
            "string": model.describe() if model else None,
            "fatigue_model": {"model_id": fm.model_id, "title": fm.title, "params": fm.params} if fm else None,
            "pressure_derating": der.to_dict() if der else None,
            "warnings": [] if (der or problems) else ["Pressure effect NOT modeled: no pressure derating configured."],
            "applied_jobs": n_applied, "cuts": cuts,
            "locks": {"section_length_ft": n_applied > 0, "total_length_ft": n_applied > 0},
            "validation_status": VALIDATION_STATUS, "validation_note": VALIDATION_NOTE,
        })

    @r.get("/reels/{reel_id}")
    async def get_reel_state(reel_id: str, user: dict = Depends(require_user)):
        share_guard(user, reel_id)
        team_id = team_of(user)
        return await reel_state(team_id, await get_reel(team_id, reel_id))

    @r.put("/reels/{reel_id}/setup")
    async def put_setup(reel_id: str, body: SetupBody, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = team_of(user)
        reel = await get_reel(team_id, reel_id, writable=True)
        old = reel.get("ct_setup") or {}
        if body.taper is None and not (old and old.get("taper_hash") == taper_hash(reel)):
            raise problem(422, "Confirm the taper before saving String Setup.",
                          ["taper: confirm OD, wall thickness and grade for every interval. Stored reel records "
                           "may hold defaults (the reel manager assumes QT-900 when no grade was entered)."],
                          requires="taper")
        n_applied = await db.ct_jobs.count_documents({"team_id": team_id, "reel_id": reel_id, "status": "applied"})
        has_cuts = await db.ct_cuts.count_documents({"team_id": team_id, "reel_id": reel_id, "status": "applied"})
        new_reel = dict(reel)
        if body.taper is not None:
            parsed, probs = cts.validate_intervals([iv.model_dump() for iv in body.taper.intervals],
                                                   body.taper.total_length_ft)
            if probs:
                raise problem(422, "Taper is invalid.", probs)
            new_reel["total_length_ft"] = body.taper.total_length_ft
            new_reel["intervals"] = [{"start_md_ft": iv.start_ft, "end_md_ft": iv.end_ft, "od_in": iv.od_in,
                                      "wt_in": iv.wt_in, "grade": iv.grade, "smys_psi": iv.smys_psi} for iv in parsed]
        length = float(new_reel.get("total_length_ft") or 0)
        if n_applied and old:
            prev = float(old.get("confirmed_length_ft") or 0)
            if abs(length - prev) > 0.01:
                raise problem(409, "String length cannot change while jobs are applied. Record a cut instead.",
                              [f"length at last setup {prev:g} ft, now {length:g} ft"])
        if n_applied and old.get("section_length_ft") is not None \
                and body.section_length_ft != old.get("section_length_ft"):
            raise problem(409, "Section length is locked while jobs are applied (undo all jobs to change it).")
        core_offset = float(old.get("core_offset_ft") or 0.0)
        keep_history = bool(n_applied or has_cuts)
        new_setup: Dict[str, Any] = {
            **body.model_dump(include=set(cts.SETUP_NUMBERS) | set(cts.OPTIONAL_NUMBERS)),
            "fatigue_model": body.fatigue_model, "pressure_derating": body.pressure_derating or None,
            "welds": body.welds, "prior_fatigue": body.prior_fatigue, "core_offset_ft": core_offset,
            "original_length_ft": max(float(old.get("original_length_ft") or 0) if keep_history else 0.0,
                                      core_offset + length),
            "retired_sections": (old.get("retired_sections") or [])
            if body.section_length_ft == old.get("section_length_ft") else [],
        }
        new_setup["taper_hash"] = taper_hash(new_reel)
        new_reel["ct_setup"] = new_setup
        model, fm, der, problems = load_string(new_reel)
        if problems:
            raise problem(422, "String setup is incomplete or invalid.", problems)
        new_setup.update(fatigue_model={"model_id": fm.model_id, "params": fm.params},
                         pressure_derating=der.to_dict() if der else None, welds=model.welds,
                         prior_fatigue=model.prior_fatigue)
        material_changed = bool(old) and material_signature(reel, old) != material_signature(new_reel, new_setup)
        if n_applied and material_changed and not body.reevaluate_history:
            raise problem(409, f"This change re-evaluates the damage of {n_applied} applied job(s). "
                               "Confirm to re-evaluate history.", requires="reevaluate_history")
        now = now_utc()
        new_setup.update(revision=int(old.get("revision") or 0) + 1, updated_at=now, updated_by=user.get("email"),
                         confirmed_length_ft=length)
        if old:
            await db.ct_setup_history.insert_one({
                "team_id": team_id, "reel_id": reel_id, "revision": old.get("revision"), "setup": old,
                "taper": {"total_length_ft": reel.get("total_length_ft"), "intervals": reel.get("intervals")},
                "replaced_at": now, "replaced_by": user.get("email"), "reason": safe_text(body.reason, 500)})
        update = {"ct_setup": clean(new_setup), "updated_at": now}
        if body.taper is not None:
            update.update(total_length_ft=new_reel["total_length_ft"], intervals=new_reel["intervals"])
        await db.reels.update_one({"reel_id": reel_id, "team_id": team_id}, {"$set": update})
        await audit(user, "ct_fatigue.setup.update", target=reel_id,
                    meta={"revision": new_setup["revision"], "material_changed": material_changed,
                          "reevaluated_jobs": n_applied if material_changed else 0,
                          "reason": safe_text(body.reason, 500)})
        return await reel_state(team_id, await get_reel(team_id, reel_id))

    # ------------------------------------------------------------------ cuts
    @r.post("/reels/{reel_id}/cuts")
    async def add_cut(reel_id: str, body: CutBody, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = team_of(user)
        reel = await get_reel(team_id, reel_id, writable=True)
        model, fm, der = require_string(reel)
        setup = reel["ct_setup"]
        try:
            new_iv, new_len, new_off = cts.cut_string(reel["intervals"], float(reel["total_length_ft"]),
                                                      model.core_offset_ft, body.end, body.length_ft)
        except ValueError as e:
            raise problem(422, str(e))
        doc = await cumulative(team_id, reel, model, fm, der)
        od, wt, sy = model.section_props()
        e = model.section_edges()
        after_live = (e[1:] > new_off + cts.EPS) & (e[:-1] < new_off + new_len - cts.EPS)
        newly_dead = np.flatnonzero(model.live_mask() & ~after_live)
        retired = list(setup.get("retired_sections") or []) + [
            {"section": int(i), "od_in": float(od[i]), "wt_in": float(wt[i]), "smys_psi": float(sy[i])}
            for i in newly_dead if np.isfinite(od[i])]
        total = np.array([x or 0.0 for x in doc["total"]])
        removed = [model.c_hi - body.length_ft, model.c_hi] if body.end == "downhole" \
            else [model.c_lo, model.c_lo + body.length_ft]
        new_reel = {**reel, "total_length_ft": new_len, "intervals": new_iv}
        new_setup = {**setup, "core_offset_ft": new_off, "retired_sections": retired,
                     "original_length_ft": max(float(setup.get("original_length_ft") or 0), model.c_hi),
                     "confirmed_length_ft": new_len}
        new_setup["taper_hash"] = taper_hash(new_reel)
        now = now_utc()
        cut_id = f"ctcut_{uuid.uuid4().hex[:12]}"
        cut = clean({
            "cut_id": cut_id, "team_id": team_id, "reel_id": reel_id, "end": body.end, "length_ft": body.length_ft,
            "reason": safe_text(body.reason, 500), "status": "applied", "created_by": user.get("email"),
            "removed_material_ft": removed, "removed_sections": len(newly_dead),
            "removed_damage_max": float(total[newly_dead].max()) if len(newly_dead) else 0.0,
            "length_before_ft": reel["total_length_ft"], "length_after_ft": new_len,
            "setup_revision": setup.get("revision"), "after_taper_hash": new_setup["taper_hash"],
            "before": {"total_length_ft": reel["total_length_ft"], "intervals": reel["intervals"], "ct_setup": setup},
        })
        cut["created_at"] = now
        await db.ct_cuts.insert_one(dict(cut))
        await db.reels.update_one({"reel_id": reel_id, "team_id": team_id},
                                  {"$set": {"total_length_ft": new_len, "intervals": new_iv,
                                            "ct_setup": new_setup, "updated_at": now}})
        await audit(user, "ct_fatigue.cut", target=cut_id,
                    meta={"reel_id": reel_id, "end": body.end, "length_ft": body.length_ft,
                          "removed_damage_max": cut["removed_damage_max"]})
        return await reel_state(team_id, await get_reel(team_id, reel_id))

    @r.post("/cuts/{cut_id}/undo")
    async def undo_cut(cut_id: str, body: ReasonBody, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = team_of(user)
        cut = await db.ct_cuts.find_one({"cut_id": cut_id, "team_id": team_id}, {"_id": 0})
        if not cut or cut.get("status") != "applied":
            raise HTTPException(404, "Applied cut not found.")
        reel = await get_reel(team_id, cut["reel_id"], writable=True)
        latest = await db.ct_cuts.find({"team_id": team_id, "reel_id": cut["reel_id"], "status": "applied"},
                                       {"_id": 0, "cut_id": 1}).sort("created_at", -1).to_list(1)
        if latest and latest[0]["cut_id"] != cut_id:
            raise problem(409, "Only the most recent cut can be undone.")
        later = await db.ct_jobs.find_one({"team_id": team_id, "reel_id": cut["reel_id"], "status": "applied",
                                           "committed_at": {"$gt": cut["created_at"]}}, {"_id": 0, "job_id": 1})
        if later:
            raise problem(409, "A job was applied after this cut. Undo that job first.", [later["job_id"]])
        setup = reel.get("ct_setup") or {}
        if setup.get("revision") != cut.get("setup_revision") or taper_hash(reel) != cut.get("after_taper_hash"):
            raise problem(409, "The string was changed after this cut, so it cannot be undone automatically.")
        b = cut["before"]
        now = now_utc()
        await db.reels.update_one({"reel_id": cut["reel_id"], "team_id": team_id},
                                  {"$set": {"total_length_ft": b["total_length_ft"], "intervals": b["intervals"],
                                            "ct_setup": b["ct_setup"], "updated_at": now}})
        await db.ct_cuts.update_one({"cut_id": cut_id, "team_id": team_id},
                                    {"$set": {"status": "undone", "undone_at": now, "undone_by": user.get("email"),
                                              "undo_reason": safe_text(body.reason, 500)}})
        await audit(user, "ct_fatigue.cut.undo", target=cut_id, meta={"reel_id": cut["reel_id"]})
        return await reel_state(team_id, await get_reel(team_id, cut["reel_id"]))

    # ------------------------------------------------------------------ saved mappings
    @r.get("/mappings")
    async def list_mappings(user: dict = Depends(require_user)):
        require_crew(user)
        team_id = team_of(user)
        docs = await db.ct_import_mappings.find({"team_id": team_id}, {"_id": 0}).sort("name", 1).to_list(500)
        return {"mappings": docs}

    @r.post("/mappings")
    async def save_mapping(body: MappingBody, user: dict = Depends(require_user)):
        require_crew(user)
        team_id = team_of(user)
        cols = [str(c.get("column")) for c in (body.mapping.get("columns") or {}).values() if isinstance(c, dict)
                and c.get("column")]
        date_col = ((body.mapping.get("timestamp") or {}).get("date_column"))
        header = body.header or (cols + ([date_col] if date_col else []))
        try:
            normalized = ji.normalize_mapping(body.mapping, header)
        except ji.ImportProblem as e:
            raise problem(422, "Mapping is invalid.", e.problems)
        name = safe_text(body.name, 80)
        if not name:
            raise problem(422, "Mapping name is required.")
        now = now_utc()
        existing = await db.ct_import_mappings.find_one({"team_id": team_id, "name": name}, {"_id": 0, "mapping_id": 1})
        mapping_id = existing["mapping_id"] if existing else f"ctmap_{uuid.uuid4().hex[:12]}"
        await db.ct_import_mappings.update_one(
            {"team_id": team_id, "name": name},
            {"$set": {"mapping": normalized, "updated_at": now, "updated_by": user.get("email")},
             "$setOnInsert": {"mapping_id": mapping_id, "team_id": team_id, "name": name, "created_at": now}},
            upsert=True)
        return await db.ct_import_mappings.find_one({"team_id": team_id, "name": name}, {"_id": 0})

    @r.delete("/mappings/{mapping_id}")
    async def delete_mapping(mapping_id: str, user: dict = Depends(require_user)):
        require_supervisor(user)
        res = await db.ct_import_mappings.delete_one({"mapping_id": mapping_id, "team_id": team_of(user)})
        if not res.deleted_count:
            raise HTTPException(404, "Mapping not found.")
        return {"success": True}

    # ------------------------------------------------------------------ import
    @r.post("/import/inspect")
    async def import_inspect(file: UploadFile = File(...), user: dict = Depends(require_user)):
        require_crew(user)
        team_id = team_of(user)
        raw = await read_upload(file)
        sn = sniff_or_422(raw)
        header = set(sn["header"])
        saved = await db.ct_import_mappings.find({"team_id": team_id}, {"_id": 0}).sort("name", 1).to_list(500)
        for m in saved:
            needed = [c["column"] for c in m["mapping"]["columns"].values()]
            if m["mapping"]["timestamp"].get("date_column"):
                needed.append(m["mapping"]["timestamp"]["date_column"])
            m["matches_header"] = all(c in header for c in needed)
        saved.sort(key=lambda m: not m["matches_header"])
        raw_sha = hashlib.sha256(raw).hexdigest()
        dup, why = await find_duplicate(team_id, raw_sha=raw_sha, content_sha=None)
        return clean({"filename": safe_text(file.filename, 120), "sniff": ji.public_sniff(sn),
                      "suggested": ji.suggest_mapping(sn), "saved_mappings": saved, "raw_sha256": raw_sha,
                      "origin_forced": "simulated" if sn.get("synthetic_marker") else None,
                      "already_imported": {k: dup.get(k) for k in ("job_id", "name", "reel_id")} if dup else None,
                      "validation_status": VALIDATION_STATUS})

    @r.post("/import/preview")
    async def import_preview(file: UploadFile = File(...), mapping: str = Form(...),
                             reel_id: Optional[str] = Form(None), origin: Optional[str] = Form(None),
                             bha_length_ft: Optional[float] = Form(None), user: dict = Depends(require_user)):
        require_crew(user)
        team_id = team_of(user)
        raw = await read_upload(file)
        sn = sniff_or_422(raw)
        origin_, forced = resolve_origin(origin, sn)
        pr = parse_or_422(raw, mapping, origin_, sn)
        block = pr.block
        blocking: List[str] = []
        warnings: List[str] = []
        if forced:
            warnings.append("File is marked SYNTHETIC in its header comments: it is treated as simulated data.")
        dup, why = await find_duplicate(team_id, raw_sha=pr.raw_sha256, content_sha=pr.content_sha256,
                                        reel_id=reel_id, time_range=block.time_range(), absolute=block.absolute_time)
        if dup:
            blocking.append(f"Already imported ({why}) as '{dup.get('name')}' ({dup['job_id']}). Undo it to re-import.")
        if not block.absolute_time:
            warnings.append("Timestamps are relative (no start time): time-overlap checks are skipped.")
        dry = None
        setup_problems: List[str] = []
        if reel_id:
            reel = await get_reel(team_id, reel_id)
            if reel.get("retired"):
                blocking.append("Reel is retired.")
            if origin_ == "simulated" and not reel.get("sandbox"):
                blocking.append("Simulated data cannot be added to a real reel. Use a sandbox reel.")
            if block.absolute_time:
                tr = block.time_range()
                others = await db.ct_jobs.find(
                    {"team_id": team_id, "status": "applied", "absolute_time": True, "reel_id": {"$ne": reel_id},
                     "time_start": {"$lt": tr[1]}, "time_end": {"$gt": tr[0]}},
                    {"_id": 0, "job_id": 1, "name": 1, "reel_id": 1}).to_list(5)
                for o in others:
                    warnings.append(f"Time range overlaps job '{o.get('name')}' on another reel ({o['reel_id']}).")
            model, fm, der, setup_problems = load_string(reel)
            if bha_length_ft is None:
                setup_problems.append("BHA length (ft) is required to place the pipe end (0 if depth is the CT end).")
            elif not 0 <= bha_length_ft <= 2000:
                setup_problems.append("BHA length must be between 0 and 2000 ft.")
            if not setup_problems:
                try:
                    ev = run_events(model, block, bha_length_ft)
                except HTTPException as e:
                    blocking.extend(e.detail.get("problems") or [e.detail.get("message")])
                    ev = None
                if ev is not None:
                    res = cts.evaluate_damage(model, ev, fm, der)
                    doc = await cumulative(team_id, reel, model, fm, der)
                    before = np.array([x or 0.0 for x in doc["total"]])
                    after = before + res.section_damage
                    live = model.live_mask()
                    dry = {**event_summary(model, ev, res), "section_damage": rounded(res.section_damage, 8),
                           "cumulative_before": rounded(before, 8), "cumulative_after": rounded(after, 8),
                           "cumulative_after_max_live": float(after[live].max()) if live.any() else 0.0,
                           "section_length_ft": model.section_length_ft, "live": live.tolist(),
                           "warnings": damage_warnings(der, res.stats)}
        return clean({
            "filename": safe_text(file.filename, 120), "origin": origin_, "origin_forced": forced,
            "mapping": pr.mapping, "qc": pr.qc, "series": ji.decimate(block), "raw_sha256": pr.raw_sha256,
            "content_sha256": pr.content_sha256, "absolute_time": block.absolute_time,
            "time_range_iso": [ji.iso(t, block.absolute_time) for t in block.time_range()],
            "channels": block.mapped_channels, "blocking": blocking, "warnings": warnings,
            "setup_problems": setup_problems, "dry_run": dry, "can_commit": bool(reel_id) and not blocking
            and not setup_problems, "validation_status": VALIDATION_STATUS, "validation_note": VALIDATION_NOTE})

    @r.post("/import/commit")
    async def import_commit(file: UploadFile = File(...), mapping: str = Form(...), reel_id: str = Form(...),
                            job_name: str = Form(...), bha_length_ft: float = Form(..., ge=0, le=2000),
                            origin: Optional[str] = Form(None), acknowledge_qc: bool = Form(False),
                            save_mapping_as: Optional[str] = Form(None), user: dict = Depends(require_user)):
        require_crew(user)
        team_id = team_of(user)
        name = safe_text(job_name, 120)
        if not name:
            raise problem(422, "Job name is required.")
        reel = await get_reel(team_id, reel_id, writable=True)
        raw = await read_upload(file)
        sn = sniff_or_422(raw)
        origin_, forced = resolve_origin(origin, sn)
        check_origin(reel, origin_)
        pr = parse_or_422(raw, mapping, origin_, sn)
        if pr.qc["flag_total"] and not acknowledge_qc:
            raise problem(409, f"{pr.qc['flag_total']} data-quality flags must be reviewed and acknowledged first.",
                          requires="acknowledge_qc")
        source = {"kind": "csv", "filename": safe_text(file.filename, 120), "encoding": sn["encoding"],
                  "delimiter": sn["delimiter"], "header": sn["header"][:200], "comment_lines": sn["comment_lines"],
                  "synthetic_marker": bool(sn.get("synthetic_marker")), "origin_forced": forced}
        out = await commit_block(user, team_id, reel, pr.block, name=name, origin=origin_,
                                 bha_length_ft=bha_length_ft, source=source, content_sha=pr.content_sha256,
                                 raw_sha=pr.raw_sha256, qc=pr.qc, mapping=pr.mapping)
        if save_mapping_as and safe_text(save_mapping_as, 80):
            await save_mapping(MappingBody(name=save_mapping_as, mapping=pr.mapping, header=sn["header"]), user)
        return out

    @r.post("/reels/{reel_id}/manual-job")
    async def manual_job(reel_id: str, body: ManualJob, user: dict = Depends(require_user)):
        require_crew(user)
        team_id = team_of(user)
        reel = await get_reel(team_id, reel_id, writable=True)
        check_origin(reel, body.origin)
        has_ts = [p.ts is not None for p in body.points]
        if any(has_ts) and not all(has_ts):
            raise problem(422, "Give a time for every point or for none (then points are 60 s apart).")
        recs = [{"ts": p.ts if p.ts is not None else 60.0 * i, "depth_ft": p.depth_ft,
                 "circulating_pressure_psi": p.circulating_pressure_psi,
                 "wellhead_pressure_psi": p.wellhead_pressure_psi} for i, p in enumerate(body.points)]
        if any(b["ts"] <= a["ts"] for a, b in zip(recs, recs[1:])):
            raise problem(422, "Point times must be strictly increasing.")
        name = safe_text(body.name, 120)
        block = block_from_records(recs, origin=body.origin, absolute_time=False,
                                   source={"kind": "manual_entry", "job_date": body.job_date})
        content = hash_json({"manual": True, "job_date": body.job_date, "name": name,
                             "content": block.content_sha256(), "reel_id": reel_id})
        return await commit_block(user, team_id, reel, block, name=name, origin=body.origin,
                                  bha_length_ft=body.bha_length_ft, content_sha=content, raw_sha=None,
                                  source={"kind": "manual_entry", "job_date": body.job_date,
                                          "points": len(recs), "notes": safe_text(body.notes, 500)})

    # ------------------------------------------------------------------ damage & history
    @r.get("/reels/{reel_id}/damage")
    async def reel_damage(reel_id: str, job_id: Optional[str] = Query(None, max_length=64),
                          user: dict = Depends(require_user)):
        share_guard(user, reel_id)
        team_id = team_of(user)
        reel = await get_reel(team_id, reel_id)
        model, fm, der, problems = load_string(reel)
        base = {"reel_id": reel_id, "sandbox": bool(reel.get("sandbox")), "validation_status": VALIDATION_STATUS,
                "validation_note": VALIDATION_NOTE}
        if problems:
            return {**base, "setup_complete": False, "problems": problems}
        doc = await cumulative(team_id, reel, model, fm, der)
        overlay = None
        if job_id:
            job = await get_job(team_id, job_id, {"_id": 0, "job_id": 1, "name": 1, "origin": 1, "status": 1,
                                                  "reel_id": 1})
            if job["reel_id"] != reel_id:
                raise HTTPException(404, "Job not found on this reel.")
            res = cts.evaluate_damage(model, await load_events(job_id), fm, der)
            overlay = {**job, "damage": rounded(res.section_damage, 8), "stats": res.stats}
        warnings = damage_warnings(der, doc["stats"])
        if reel.get("sandbox"):
            warnings.insert(0, "SANDBOX reel: may contain simulated data. Not real reel history.")
        return clean({
            **base, "setup_complete": True, "problems": [],
            **{k: doc[k] for k in ("n_sections", "section_length_ft", "live", "prior", "total", "by_origin", "counts",
                                   "max_circ_psi", "per_job", "stats", "computed_at")},
            "live_range_ft": [model.c_lo, model.c_hi], "core_offset_ft": model.core_offset_ft,
            "summary": summarize(doc, model), "overlay": overlay, "warnings": warnings,
            "model": {"model_id": fm.model_id, "title": fm.title, "equation": fm.equation,
                      "coefficient_source": fm.params.get("coefficient_source"),
                      "pressure_derating": der.to_dict() if der else None},
            "origin_labels": {"prior": "manual (prior fatigue entered in String Setup)", "imported": "imported",
                              "manual": "manual", "simulated": "simulated (sandbox only)"},
        })

    @r.get("/reels/{reel_id}/history")
    async def reel_history(reel_id: str, user: dict = Depends(require_user)):
        share_guard(user, reel_id)
        team_id = team_of(user)
        reel = await get_reel(team_id, reel_id)
        jobs = await db.ct_jobs.find({"team_id": team_id, "reel_id": reel_id},
                                     JOB_LIST_PROJECTION).sort("committed_at", -1).to_list(2000)
        cuts = await db.ct_cuts.find({"team_id": team_id, "reel_id": reel_id},
                                     {"_id": 0, "before": 0}).sort("created_at", -1).to_list(500)
        revisions = await db.ct_setup_history.find(
            {"team_id": team_id, "reel_id": reel_id},
            {"_id": 0, "revision": 1, "replaced_at": 1, "replaced_by": 1, "reason": 1}).sort("revision", -1).to_list(200)
        return clean({"reel_id": reel_id, "jobs": jobs, "cuts": cuts, "setup_revisions": revisions,
                      "setup_revision": (reel.get("ct_setup") or {}).get("revision"),
                      "validation_status": VALIDATION_STATUS})

    @r.get("/jobs/{job_id}")
    async def job_detail(job_id: str, user: dict = Depends(require_user)):
        team_id = team_of(user)
        job = await get_job(team_id, job_id)
        share_guard(user, job["reel_id"])
        return clean(job)

    @r.post("/jobs/{job_id}/undo")
    async def undo_job(job_id: str, body: ReasonBody, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = team_of(user)
        job = await get_job(team_id, job_id, {"_id": 0, "job_id": 1, "reel_id": 1, "status": 1, "name": 1})
        if job["status"] != "applied":
            raise problem(409, "Job is not applied (already undone).")
        res = await db.ct_jobs.update_one(
            {"job_id": job_id, "team_id": team_id, "status": "applied"},
            {"$set": {"status": "undone", "undone_at": now_utc(), "undone_by": user.get("email"),
                      "undo_reason": safe_text(body.reason, 500)}})
        if not res.modified_count:
            raise problem(409, "Job is not applied (already undone).")
        await audit(user, "ct_fatigue.job.undo", target=job_id,
                    meta={"reel_id": job["reel_id"], "reason": safe_text(body.reason, 500)})
        reel = await get_reel(team_id, job["reel_id"])
        model, fm, der, problems = load_string(reel)
        summary = summarize(await cumulative(team_id, reel, model, fm, der), model) if not problems else None
        return {"job_id": job_id, "status": "undone", "cumulative": summary, "validation_status": VALIDATION_STATUS}

    async def job_events_table(team_id: str, user: dict, job_id: str):
        job = await get_job(team_id, job_id, {"_id": 0, "job_id": 1, "reel_id": 1, "name": 1, "origin": 1,
                                              "absolute_time": 1, "status": 1})
        share_guard(user, job["reel_id"])
        reel = await get_reel(team_id, job["reel_id"])
        ev = await load_events(job_id)
        model, fm, der, problems = load_string(reel)
        res = cts.evaluate_damage(model, ev, fm, der) if not problems else None
        return job, ev, model if not problems else None, res, problems

    @r.get("/jobs/{job_id}/events")
    async def job_events(job_id: str, offset: int = Query(0, ge=0), limit: int = Query(1000, ge=1, le=5000),
                         user: dict = Depends(require_user)):
        team_id = team_of(user)
        job, ev, model, res, problems = await job_events_table(team_id, user, job_id)
        sl = slice(offset, offset + limit)
        cols = encode_events(ev.subset(np.arange(len(ev))[sl]))
        cols["event"] = [cts.EVENT_TYPES[i] for i in cols.pop("etype")]
        if res is not None:
            cols["strain_range"] = rounded(res.strain_range[sl], 6)
            cols["cycles_to_failure"] = rounded(res.cycles_to_failure[sl], 1)
            cols["damage"] = rounded(res.event_damage[sl], 10)
        return clean({"job": job, "total": len(ev), "offset": offset, "limit": limit, "columns": cols,
                      "problems": problems, "validation_status": VALIDATION_STATUS})

    @r.get("/jobs/{job_id}/events.csv")
    async def job_events_csv(job_id: str, user: dict = Depends(require_user)):
        team_id = team_of(user)
        job, ev, model, res, problems = await job_events_table(team_id, user, job_id)
        buf = io.StringIO()
        buf.write(f"# AegisOS CT bend events - {VALIDATION_STATUS}: engineering estimate, not a certified fatigue life\n")
        buf.write(f"# job {job['job_id']} ({job['origin']}, {job['status']}); positions are material ft from the "
                  "ORIGINAL core end; pressures in psi\n")
        w = csv.writer(buf)
        w.writerow(["section", "event", "time", "depth_ft", "material_position_ft", "bend_radius_in", "circ_psi",
                    "whp_psi", "strain_range", "cycles_to_failure", "damage"])
        absolute = bool(job.get("absolute_time"))
        for k in range(len(ev)):
            def f(x, nd):
                return "" if not math.isfinite(x) else round(float(x), nd)
            w.writerow([int(ev.section[k]), cts.EVENT_TYPES[int(ev.etype[k])], ji.iso(float(ev.t[k]), absolute),
                        f(ev.depth_ft[k], 2), f(ev.c_ft[k], 3), f(ev.bend_radius_in[k], 3), f(ev.circ_psi[k], 1),
                        f(ev.whp_psi[k], 1),
                        f(res.strain_range[k], 6) if res is not None else "",
                        f(res.cycles_to_failure[k], 1) if res is not None else "",
                        f(res.event_damage[k], 10) if res is not None else ""])
        return Response(buf.getvalue(), media_type="text/csv",
                        headers={"Content-Disposition": f'attachment; filename="{job_id}_events.csv"'})

    return r
