"""
Phase 1 modules: RBAC, Reels, Fatigue, Surveys, Certifications,
Tasks, Job Packages, Parts Approval, Timecards, Pay Codes, Payroll.

Imported by server.py — relies on `api_router`, `db`, `require_user`,
`get_current_user`, `_serialize`, `_is_admin`, and `_user_role` from server.py.
"""

from fastapi import APIRouter, HTTPException, Depends, UploadFile, File, Form, Response
from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any, Literal
from datetime import datetime, timezone, timedelta
import csv
import io
import math
import uuid
from pymongo.errors import DuplicateKeyError


# ---------- RBAC: four-role mapping with legacy aliases ----------
# Plan roles: guest | crew | supervisor | management
# Legacy roles (kept on DB rows):  guest | crew | field_manager | ops_manager
LEGACY_TO_PLAN = {
    "guest": "guest",
    "crew": "crew",
    "field_manager": "supervisor",
    "ops_manager": "management",
    "supervisor": "supervisor",
    "management": "management",
    "admin": "management",
}
PLAN_TO_LEGACY = {
    "guest": "guest",
    "crew": "crew",
    "supervisor": "field_manager",
    "management": "ops_manager",
}


def role_of(user: dict) -> str:
    raw = (user or {}).get("role") or "crew"
    return LEGACY_TO_PLAN.get(raw, "crew")


def is_guest(user: dict) -> bool:
    return role_of(user) == "guest"


def is_crew_or_higher(user: dict) -> bool:
    return role_of(user) in ("crew", "supervisor", "management")


def is_supervisor_or_higher(user: dict) -> bool:
    return role_of(user) in ("supervisor", "management")


def is_management(user: dict) -> bool:
    return role_of(user) == "management"


def require_crew(user: dict) -> dict:
    """Blocks guests from writing internal data (pay, schedule, parts, etc.)."""
    if not is_crew_or_higher(user):
        raise HTTPException(403, "Crew role or higher required (guest is view-only operational).")
    return user


def require_supervisor(user: dict) -> dict:
    if not is_supervisor_or_higher(user):
        raise HTTPException(403, "Supervisor or Management role required.")
    return user


def require_shared_scope(user: dict, allowed_scopes: set[str]) -> Optional[dict]:
    if not is_guest(user):
        return None
    context = user.get("_share_context")
    if not context or context.get("scope") not in allowed_scopes:
        raise HTTPException(403, "This shared link does not include that data.")
    return context


def require_management(user: dict) -> dict:
    if not is_management(user):
        raise HTTPException(403, "Management role required.")
    return user


def personal_wellbore_workspace(user: dict) -> str:
    return f"personal:{user['user_id']}"


def wellbore_workspace(user: dict) -> str:
    """Personal keys are never null and cannot collide with generated team IDs."""
    return user.get("team_id") or personal_wellbore_workspace(user)


def wellbore_scope(user: dict) -> dict:
    return {"team_id": {"$in": list({wellbore_workspace(user), personal_wellbore_workspace(user)})}}


def require_wellbore_write(user: dict, workspace: Optional[str] = None) -> dict:
    if (workspace or wellbore_workspace(user)) == personal_wellbore_workspace(user):
        return require_crew(user)
    return require_supervisor(user)


# ---------- helper ----------
def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def ser(doc: Optional[dict]) -> Optional[dict]:
    if doc is None:
        return None
    out = {}
    for k, v in doc.items():
        if isinstance(v, datetime):
            out[k] = v.isoformat()
        else:
            out[k] = v
    return out


MAX_REPLAY_AGE = timedelta(days=14)
MAX_CLOCK_SKEW = timedelta(minutes=10)


def parse_event_at(raw: Optional[str], now: Optional[datetime] = None) -> datetime:
    """Client-supplied event time for offline replay; falls back to server time when
    missing, unparseable, in the future, or older than MAX_REPLAY_AGE."""
    now = now or now_utc()
    if not raw:
        return now
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except Exception:
        return now
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    if dt > now + MAX_CLOCK_SKEW or dt < now - MAX_REPLAY_AGE:
        return now
    return dt


def register_phase1(
    api_router: APIRouter, db, require_user, get_current_user, _is_admin,
    liveops_notifier=None, require_pilot_rig=None,
):
    """Attach all Phase 1 endpoints to the main api_router."""

    def check_pilot_rig(user, rig_id):
        if require_pilot_rig:
            require_pilot_rig(user, rig_id)

    # -----------------------------------------------------------------
    # RBAC admin endpoints
    # -----------------------------------------------------------------
    class RolePromote(BaseModel):
        user_id: str
        role: str  # crew | supervisor | management

    @api_router.get("/rbac/me")
    async def rbac_me(user: dict = Depends(require_user)):
        return {
            "user_id": user["user_id"],
            "email": user["email"],
            "role_plan": role_of(user),
            "role_raw": user.get("role") or "crew",
            "team_id": user.get("team_id"),
            "is_supervisor": is_supervisor_or_higher(user),
            "is_management": is_management(user),
        }

    @api_router.get("/rbac/members")
    async def rbac_members(user: dict = Depends(require_user)):
        team_id = user.get("team_id")
        if not team_id:
            return {"members": []}
        members = await db.users.find(
            {"team_id": team_id},
            {"_id": 0, "user_id": 1, "email": 1, "name": 1, "role": 1, "picture": 1,
             "position": 1, "position_label": 1, "hourly_rate": 1, "base_rate_hourly": 1,
             "designation_updated_at": 1}
        ).to_list(500)
        out = []
        for m in members:
            # Normalize hourly_rate to a single top-level field (legacy support)
            m["hourly_rate"] = m.get("hourly_rate") or m.get("base_rate_hourly") or 0.0
            out.append({
                **m,
                "role_plan": LEGACY_TO_PLAN.get(m.get("role") or "crew", "crew"),
            })
        return {"members": out}

    # -----------------------------------------------------------------
    # USER PREFS — Hub tile customization, home page, live-ops layout
    # -----------------------------------------------------------------
    DEFAULT_HUB_TILES = [
        "live-ops", "workbook", "ctd-calculator", "reels", "stress", "fatigue",
        "wellbore", "certs", "tasks", "parts-orders", "timecards", "crew-admin",
        "documents", "team-hub", "treatment", "handover", "ai-sop", "crew-contacts",
    ]

    class UserPrefsUpdate(BaseModel):
        hub_tiles: Optional[List[Dict[str, Any]]] = None  # [{id,visible,order}]
        home_default: Optional[str] = None  # 'hub' | 'live-ops' | 'workbook'
        liveops_layout: Optional[List[str]] = None  # ordered panel ids: ['vm','fatigue','weight','pressure','chart']

    @api_router.get("/me/prefs")
    async def get_my_prefs(user: dict = Depends(require_user)):
        p = await db.user_prefs.find_one({"user_id": user["user_id"]}, {"_id": 0}) or {}
        defaults = {
            "user_id": user["user_id"],
            "hub_tiles": [{"id": t, "visible": True, "order": i} for i, t in enumerate(DEFAULT_HUB_TILES)],
            "home_default": "hub",
            "liveops_layout": ["vm", "fatigue", "weight", "pressure", "chart"],
        }
        for k, v in defaults.items():
            p.setdefault(k, v)
        return ser(p)

    @api_router.patch("/me/prefs")
    async def patch_my_prefs(body: UserPrefsUpdate, user: dict = Depends(require_user)):
        update: Dict[str, Any] = {"updated_at": now_utc()}
        if body.hub_tiles is not None:
            # Keep only known tiles, re-order
            seen = set()
            clean = []
            for t in body.hub_tiles:
                tid = str(t.get("id") or "")
                if not tid or tid in seen:
                    continue
                seen.add(tid)
                clean.append({"id": tid, "visible": bool(t.get("visible", True)), "order": int(t.get("order", len(clean)))})
            clean.sort(key=lambda x: x["order"])
            update["hub_tiles"] = clean
        if body.home_default is not None:
            if body.home_default not in ("hub", "live-ops", "workbook"):
                raise HTTPException(400, "home_default must be hub|live-ops|workbook")
            update["home_default"] = body.home_default
        if body.liveops_layout is not None:
            update["liveops_layout"] = [str(s) for s in body.liveops_layout]
        await db.user_prefs.update_one(
            {"user_id": user["user_id"]},
            {"$set": update, "$setOnInsert": {"user_id": user["user_id"], "created_at": now_utc()}},
            upsert=True,
        )
        p = await db.user_prefs.find_one({"user_id": user["user_id"]}, {"_id": 0})
        return ser(p)

    # -----------------------------------------------------------------
    # LIVE OPS — DAQ feed ring buffer (weight, pressure, depth)
    # -----------------------------------------------------------------
    # Phase 1: client-side simulator POSTs samples; team sees the latest.
    # Phase 2 will swap in real WITS 0 / WITSML / Modbus listeners.
    # 1 Hz recorder — rolling 1-hour per-rig buffer so crews can scrub back
    # to the exact second a sticky-pipe event happened.
    LIVEOPS_MAX_SAMPLES = 3600  # ~1 hr @ 1 Hz, PER (team_id, rig_id)

    class LiveSample(BaseModel):
        rig_id: Optional[str] = Field(None, max_length=64)
        reel_id: Optional[str] = Field(None, max_length=64)
        weight_lb: Optional[float] = Field(None, ge=-1e7, le=1e7, allow_inf_nan=False)
        pressure_psi: Optional[float] = Field(None, ge=0, le=30000, allow_inf_nan=False)
        traction_pressure_psi: Optional[float] = Field(None, ge=0, le=30000, allow_inf_nan=False)
        depth_ft: Optional[float] = Field(None, ge=0, le=100000, allow_inf_nan=False)
        p_internal_psi: Optional[float] = Field(None, ge=0, le=30000, allow_inf_nan=False)
        p_external_psi: Optional[float] = Field(None, ge=0, le=30000, allow_inf_nan=False)
        axial_force_lbf: Optional[float] = Field(None, ge=-1e7, le=1e7, allow_inf_nan=False)
        # Signed quantities: differential pressure, depth/TVD offsets and temperature can legitimately be negative.
        diff_pressure_psi: Optional[float] = Field(None, ge=-30000, le=30000, allow_inf_nan=False)
        tvd_offset_ft: Optional[float] = Field(None, ge=-100000, le=100000, allow_inf_nan=False)
        temperature_f: Optional[float] = Field(None, ge=-100, le=1000, allow_inf_nan=False)
        vm_utilization: Optional[float] = Field(None, ge=0, le=10, allow_inf_nan=False)   # 0..1 Von Mises / 80%-SMYS envelope util
        fatigue_worst: Optional[float] = Field(None, ge=0, le=1, allow_inf_nan=False)    # 0..1 reel worst-node damage snapshot
        source: str = Field("simulated", max_length=32)  # 'simulated' | 'wits' | 'modbus' | 'manual'
        client_id: Optional[str] = Field(None, min_length=8, max_length=64)  # idempotency key (offline replay)
        event_at: Optional[str] = Field(None, max_length=40)                 # when the sample was actually taken

    _liveops_index_ready = {"ok": False}

    @api_router.post("/liveops/feed")
    async def feed_liveops(body: LiveSample, user: dict = Depends(require_user)):
        require_crew(user)
        check_pilot_rig(user, body.rig_id)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        if body.reel_id and body.source == "simulated":
            reel = await db.reels.find_one({"reel_id": body.reel_id, "team_id": team_id}, {"_id": 0, "sandbox": 1})
            if reel and not reel.get("sandbox"):
                raise HTTPException(400, "Simulated data cannot be attached to a real reel. Use a sandbox reel.")
        now = now_utc()
        event_at = parse_event_at(body.event_at, now)
        if body.client_id and not _liveops_index_ready["ok"]:
            await db.liveops_samples.create_index(
                [("team_id", 1), ("client_id", 1)], unique=True,
                partialFilterExpression={"client_id": {"$type": "string"}},
            )
            _liveops_index_ready["ok"] = True
        payload = body.model_dump(exclude={"event_at"})
        if not body.client_id:
            payload.pop("client_id", None)
        doc = {**payload, "team_id": team_id, "created_at": event_at, "event_at": event_at, "received_at": now, "user_email": user["email"]}
        try:
            await db.liveops_samples.insert_one(doc)
        except DuplicateKeyError:
            return {"duplicate": True, "client_id": body.client_id}
        if liveops_notifier:
            await liveops_notifier(team_id, body.rig_id, doc)
        # Keep only the last N samples per (team, rig) — pruned opportunistically
        rig_scope = {"team_id": team_id, "rig_id": body.rig_id}
        count = await db.liveops_samples.count_documents(rig_scope)
        if count > LIVEOPS_MAX_SAMPLES * 2:
            cutoff = await db.liveops_samples.find(rig_scope, {"created_at": 1, "_id": 0}).sort("created_at", -1).skip(LIVEOPS_MAX_SAMPLES).limit(1).to_list(1)
            if cutoff:
                await db.liveops_samples.delete_many({**rig_scope, "created_at": {"$lt": cutoff[0]["created_at"]}})
        doc.pop("_id", None)
        return ser(doc)

    @api_router.get("/liveops/stream")
    async def stream_liveops(
        limit: int = 600,
        since: Optional[str] = None,
        rig_id: Optional[str] = None,
        user: dict = Depends(require_user),
    ):
        share = require_shared_scope(user, {"all", "live-ops"})
        if share:
            if not share.get("rig_id"):
                raise HTTPException(403, "This shared link is not assigned to a rig.")
            if rig_id and rig_id != share["rig_id"]:
                raise HTTPException(403, "This shared link is limited to its assigned rig.")
            rig_id = share["rig_id"]
        check_pilot_rig(user, rig_id)
        team_id = user.get("team_id")
        if not team_id:
            return {"samples": [], "latest": None}
        q: Dict[str, Any] = {"team_id": team_id}
        if rig_id:
            q["rig_id"] = rig_id
        if since:
            try:
                q["created_at"] = {"$gt": datetime.fromisoformat(since.replace("Z", "+00:00"))}
            except Exception:
                pass
        docs = await db.liveops_samples.find(q, {"_id": 0}).sort("created_at", -1).limit(min(limit, LIVEOPS_MAX_SAMPLES)).to_list(min(limit, LIVEOPS_MAX_SAMPLES))
        docs.reverse()
        latest = docs[-1] if docs else None
        return {"samples": [ser(d) for d in docs], "latest": ser(latest) if latest else None}

    @api_router.delete("/liveops/stream")
    async def clear_liveops(user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        res = await db.liveops_samples.delete_many({"team_id": team_id})
        return {"cleared": res.deleted_count}

    @api_router.post("/rbac/promote")
    async def rbac_promote(body: RolePromote, user: dict = Depends(require_user)):
        require_management(user)
        if body.role not in ("guest", "crew", "supervisor", "management"):
            raise HTTPException(400, "role must be guest|crew|supervisor|management")
        # Only management can promote TO management
        if body.role == "management" and not is_management(user):
            raise HTTPException(403, "Only Management can promote to Management.")
        target = await db.users.find_one({"user_id": body.user_id}, {"_id": 0})
        if not target:
            raise HTTPException(404, "User not found.")
        if (not target.get("team_id") or target.get("team_id") != user.get("team_id")) and not _is_admin(user):
            raise HTTPException(403, "User belongs to a different workspace.")
        legacy = PLAN_TO_LEGACY[body.role]
        await db.users.update_one({"user_id": body.user_id}, {"$set": {"role": legacy, "role_updated_at": now_utc(), "role_updated_by": user["email"]}})
        return {"success": True, "user_id": body.user_id, "role_plan": body.role, "role_raw": legacy}

    # Allowed-email domain allowlist on the team workspace
    class DomainAllowlist(BaseModel):
        domains: List[str]  # ['acme.com', 'acme-energy.com']

    @api_router.patch("/rbac/workspace/domains")
    async def set_workspace_domains(body: DomainAllowlist, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        cleaned = [d.strip().lower().lstrip("@") for d in (body.domains or []) if d and "." in d]
        await db.teams.update_one({"team_id": team_id}, {"$set": {"allowed_domains": cleaned, "domains_updated_at": now_utc()}})
        return {"team_id": team_id, "allowed_domains": cleaned}

    @api_router.get("/rbac/workspace/domains")
    async def get_workspace_domains(user: dict = Depends(require_user)):
        team_id = user.get("team_id")
        if not team_id:
            return {"allowed_domains": []}
        t = await db.teams.find_one({"team_id": team_id}, {"_id": 0, "allowed_domains": 1})
        return {"allowed_domains": (t or {}).get("allowed_domains", [])}

    # -----------------------------------------------------------------
    # MODULE 1 — String & Reel Manager
    # -----------------------------------------------------------------
    # Reel = full physical pipe asset. Intervals = tapered sections (OD, ID derived from WT, grade, length).
    #   grade: QT-800 | QT-900 | QT-1000 | CT-110
    class ReelInterval(BaseModel):
        start_md_ft: float = Field(0.0, ge=0, le=100000, allow_inf_nan=False)
        end_md_ft: float = Field(..., gt=0, le=100000, allow_inf_nan=False)
        od_in: float = Field(..., gt=0, le=10, allow_inf_nan=False)
        wt_in: float = Field(..., gt=0, le=2, allow_inf_nan=False)
        grade: str = "QT-900"
        smys_psi: Optional[int] = Field(None, gt=0, le=200000)  # if omitted, derived from grade

    class ReelCreate(BaseModel):
        name: str
        serial: Optional[str] = None
        total_length_ft: float = Field(..., gt=0, le=100000, allow_inf_nan=False)
        intervals: List[ReelInterval]
        notes: Optional[str] = None
        source: Optional[str] = None  # 'manual'|'csv'|'json'
        sandbox: bool = False  # training/simulation reel — only sandbox reels accept simulated feeds

    class ReelUpdate(BaseModel):
        name: Optional[str] = None
        serial: Optional[str] = None
        total_length_ft: Optional[float] = None
        intervals: Optional[List[ReelInterval]] = None
        notes: Optional[str] = None
        retired: Optional[bool] = None

    GRADE_SMYS = {"QT-800": 80000, "QT-900": 90000, "QT-1000": 100000, "CT-110": 110000, "CT-80": 80000, "CT-90": 90000, "CT-100": 100000}

    def _default_smys(grade: str) -> int:
        return GRADE_SMYS.get((grade or "").upper(), 90000)

    @api_router.post("/reels")
    async def create_reel(body: ReelCreate, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "Create a crew/workspace first.")
        reel_id = f"reel_{uuid.uuid4().hex[:12]}"
        now = now_utc()
        intervals = []
        for seg in body.intervals:
            smys = seg.smys_psi or _default_smys(seg.grade)
            intervals.append({**seg.model_dump(), "smys_psi": smys})
        doc = {
            "reel_id": reel_id,
            "team_id": team_id,
            "name": body.name.strip(),
            "serial": (body.serial or "").strip() or None,
            "total_length_ft": body.total_length_ft,
            "intervals": intervals,
            "source": body.source or "manual",
            "sandbox": bool(body.sandbox),
            "notes": (body.notes or "").strip() or None,
            "retired": False,
            "is_active": False,
            "created_by": user["email"],
            "created_at": now,
            "updated_at": now,
        }
        await db.reels.insert_one(doc)
        doc.pop("_id", None)
        return ser(doc)

    @api_router.get("/reels")
    async def list_reels(user: dict = Depends(require_user)):
        team_id = user.get("team_id")
        if not team_id:
            return {"reels": [], "active_reel_id": None}
        docs = await db.reels.find({"team_id": team_id}, {"_id": 0}).sort("created_at", -1).to_list(500)
        active = next((d["reel_id"] for d in docs if d.get("is_active") and not d.get("retired")), None)
        return {"reels": [ser(d) for d in docs], "active_reel_id": active}

    @api_router.patch("/reels/{reel_id}")
    async def patch_reel(reel_id: str, body: ReelUpdate, user: dict = Depends(require_user)):
        require_supervisor(user)
        reel = await db.reels.find_one({"reel_id": reel_id, "team_id": user.get("team_id")}, {"_id": 0})
        if not reel:
            raise HTTPException(404, "Reel not found.")
        update: Dict[str, Any] = {"updated_at": now_utc()}
        if body.name is not None:        update["name"] = body.name.strip()
        if body.serial is not None:      update["serial"] = body.serial.strip() or None
        if body.total_length_ft is not None: update["total_length_ft"] = body.total_length_ft
        if body.notes is not None:       update["notes"] = body.notes.strip() or None
        if body.retired is not None:     update["retired"] = bool(body.retired)
        if body.intervals is not None:
            intervals = []
            for seg in body.intervals:
                smys = seg.smys_psi or _default_smys(seg.grade)
                intervals.append({**seg.model_dump(), "smys_psi": smys})
            update["intervals"] = intervals
        await db.reels.update_one({"reel_id": reel_id, "team_id": user.get("team_id")}, {"$set": update})
        updated = await db.reels.find_one({"reel_id": reel_id, "team_id": user.get("team_id")}, {"_id": 0})
        return ser(updated)

    @api_router.post("/reels/{reel_id}/activate")
    async def activate_reel(reel_id: str, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        reel = await db.reels.find_one({"reel_id": reel_id, "team_id": team_id}, {"_id": 0})
        if not reel:
            raise HTTPException(404, "Reel not found.")
        if reel.get("retired"):
            raise HTTPException(400, "Cannot activate a retired reel.")
        await db.reels.update_many({"team_id": team_id}, {"$set": {"is_active": False}})
        await db.reels.update_one({"reel_id": reel_id, "team_id": user.get("team_id")}, {"$set": {"is_active": True, "activated_at": now_utc(), "activated_by": user["email"]}})
        return {"success": True, "active_reel_id": reel_id}

    @api_router.delete("/reels/{reel_id}")
    async def delete_reel(reel_id: str, user: dict = Depends(require_user)):
        require_management(user)
        res = await db.reels.delete_one({"reel_id": reel_id, "team_id": user.get("team_id")})
        if res.deleted_count == 0:
            raise HTTPException(404, "Reel not found.")
        await db.reel_fatigue.delete_many({"reel_id": reel_id, "team_id": user.get("team_id")})
        from routes.ct_fatigue import delete_reel_data
        await delete_reel_data(db, user.get("team_id"), reel_id)
        return {"success": True}

    @api_router.post("/reels/upload")
    async def upload_reel(
        file: UploadFile = File(...),
        name: str = Form(...),
        serial: Optional[str] = Form(None),
        user: dict = Depends(require_user),
    ):
        """Parse CSV/JSON. CSV columns (case-insensitive):
           start_md_ft,end_md_ft,od_in,wt_in,grade[,smys_psi]
        """
        require_supervisor(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "Create a crew first.")
        raw = await file.read()
        if len(raw) > 2 * 1024 * 1024:
            raise HTTPException(413, "File too large (max 2 MB).")
        intervals: List[Dict[str, Any]] = []
        text = raw.decode("utf-8-sig", errors="replace")
        fn = (file.filename or "").lower()
        try:
            if fn.endswith(".json"):
                import json
                data = json.loads(text)
                for row in (data if isinstance(data, list) else data.get("intervals", [])):
                    intervals.append({
                        "start_md_ft": float(row["start_md_ft"]),
                        "end_md_ft": float(row["end_md_ft"]),
                        "od_in": float(row["od_in"]),
                        "wt_in": float(row["wt_in"]),
                        "grade": str(row.get("grade", "QT-900")).upper(),
                        "smys_psi": int(row["smys_psi"]) if row.get("smys_psi") else _default_smys(row.get("grade", "QT-900")),
                    })
            else:
                reader = csv.DictReader(io.StringIO(text))
                keymap = {}
                for col in (reader.fieldnames or []):
                    keymap[col.lower().strip().replace(" ", "_")] = col
                for row in reader:
                    def gv(k, default=None):
                        src = keymap.get(k)
                        return row[src] if src and row.get(src) is not None else default
                    g = str(gv("grade", "QT-900") or "QT-900").upper()
                    intervals.append({
                        "start_md_ft": float(gv("start_md_ft") or gv("start") or 0),
                        "end_md_ft": float(gv("end_md_ft") or gv("end")),
                        "od_in": float(gv("od_in") or gv("od")),
                        "wt_in": float(gv("wt_in") or gv("wt")),
                        "grade": g,
                        "smys_psi": int(gv("smys_psi") or _default_smys(g)),
                    })
        except Exception as e:
            raise HTTPException(400, f"Could not parse file: {e}")
        if not intervals:
            raise HTTPException(400, "No intervals parsed.")
        intervals.sort(key=lambda s: s["start_md_ft"])
        total = max(s["end_md_ft"] for s in intervals)
        reel_id = f"reel_{uuid.uuid4().hex[:12]}"
        now = now_utc()
        doc = {
            "reel_id": reel_id, "team_id": team_id,
            "name": name.strip(), "serial": (serial or "").strip() or None,
            "total_length_ft": total, "intervals": intervals,
            "source": "json" if fn.endswith(".json") else "csv",
            "retired": False, "is_active": False,
            "created_by": user["email"], "created_at": now, "updated_at": now,
        }
        await db.reels.insert_one(doc)
        doc.pop("_id", None)
        return ser(doc)

    # -----------------------------------------------------------------
    # MODULE 3 — Fatigue engine
    # -----------------------------------------------------------------
    # Palmgren-Miner linear damage per station node. Pressure feed:
    #   - traction_pressure_psi: live injector-skate hydraulic pressure
    #   - cycle_count: how many bending events happened in this feed window
    #     (defaults to 1 — the client advises e.g. 1 cycle per depth-trip)
    #   - depth_ft: current operating depth → identifies which station is bending now
    #
    # Simple published-form Manson-Coffin curve:
    #   N_f(epsilon_p) = (epsilon_p / 0.5)^(-1 / 0.5)        # strain-life exponent approximation
    # Plastic bending strain range at wrap:
    #   epsilon_p = (OD / 2 / R_bend)
    # R_bend baseline from reel core radius (worst node).
    # Pressure-scaled contact / ovality uplift:
    #   uplift = 1 + k*(P/P_ref - 1), bounded [0.5, 2.5]
    # Public references: Palmgren(1924), Miner(1945), Tipton(1994),
    #   API RP 5C7 §8 fatigue testing of CT (open-domain).

    NODE_SPACING_FT_DEFAULT = 100
    REEL_CORE_RADIUS_FT = 72.0 / 12.0        # 72 in core radius (standard CT reel)
    P_REF_PSI = 1200.0                       # reference injector traction pressure
    PRESSURE_UPLIFT_K = 0.6                  # pressure sensitivity

    def _node_count(total_ft: float, spacing_ft: int) -> int:
        return max(1, int(math.ceil(total_ft / max(spacing_ft, 1))) + 1)

    def _interval_at(reel: dict, md_ft: float) -> Optional[dict]:
        for seg in reel.get("intervals", []):
            if seg["start_md_ft"] <= md_ft <= seg["end_md_ft"]:
                return seg
        if reel.get("intervals"):
            return reel["intervals"][-1 if md_ft > reel["intervals"][-1]["end_md_ft"] else 0]
        return None

    def _nf_cycles(od_in: float, bend_radius_ft: float, grade_smys: int) -> float:
        od_ft = od_in / 12.0
        eps_p = (od_ft / 2.0) / max(bend_radius_ft, 0.1)
        # Grade uplift: higher SMYS → more cycles tolerated
        grade_factor = (grade_smys / 90000.0) ** 1.2
        base_nf = (eps_p / 0.5) ** (-2.0)
        return max(50.0, base_nf * grade_factor)

    class PressureFeed(BaseModel):
        reel_id: str = Field(..., max_length=64)
        depth_ft: float = Field(..., ge=0, le=100000, allow_inf_nan=False)
        traction_pressure_psi: float = Field(..., ge=0, le=30000, allow_inf_nan=False)
        cycle_count: int = Field(1, ge=1, le=100)  # bending events this feed window
        source: Literal["manual", "simulated", "daq"] = "manual"
        client_id: Optional[str] = Field(None, min_length=8, max_length=64)  # idempotency key
        event_at: Optional[str] = Field(None, max_length=40)

    _fatigue_index_ready = {"ok": False}
    _fatigue_ledger_index_ready = {"ok": False}

    @api_router.post("/fatigue/feed")
    async def feed_fatigue(body: PressureFeed, user: dict = Depends(require_user)):
        require_crew(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        reel = await db.reels.find_one({"reel_id": body.reel_id, "team_id": team_id}, {"_id": 0})
        if not reel:
            raise HTTPException(404, "Reel not found.")
        if reel.get("retired"):
            raise HTTPException(400, "Reel retired. Reset or activate a new reel.")
        if body.source == "simulated" and not reel.get("sandbox"):
            raise HTTPException(400, "Simulated feed blocked: this is a real reel. Use a sandbox reel for simulation.")

        state = await db.reel_fatigue.find_one({"reel_id": body.reel_id, "team_id": team_id}, {"_id": 0})
        spacing = int((state or {}).get("spacing_ft") or NODE_SPACING_FT_DEFAULT)
        total = reel.get("total_length_ft") or (reel["intervals"][-1]["end_md_ft"] if reel.get("intervals") else 10000)
        if body.depth_ft > total + 1e-6:
            raise HTTPException(422, f"Depth {body.depth_ft:.0f} ft exceeds reel length {total:.0f} ft.")
        n_nodes = _node_count(total, spacing)

        now = now_utc()
        event_at = parse_event_at(body.event_at, now)

        # Idempotency: claim the client_id before touching damage so a replay is a no-op.
        if body.client_id:
            if not _fatigue_index_ready["ok"]:
                await db.reel_fatigue_events.create_index(
                    [("team_id", 1), ("client_id", 1)], unique=True,
                    partialFilterExpression={"client_id": {"$type": "string"}},
                )
                _fatigue_index_ready["ok"] = True
            try:
                await db.reel_fatigue_events.insert_one({
                    "reel_id": body.reel_id, "team_id": team_id, "client_id": body.client_id,
                    "status": "pending", "created_at": now,
                })
            except DuplicateKeyError:
                cur = await db.reel_fatigue.find_one({"reel_id": body.reel_id, "team_id": team_id}, {"_id": 0}) or {}
                dmg = cur.get("damage") or [0.0] * n_nodes
                return {"reel_id": body.reel_id, "duplicate": True, "spacing_ft": spacing, "node_count": n_nodes,
                        "damage": dmg, "worst_damage": max(dmg) if dmg else 0.0, "derate_warning": (max(dmg) if dmg else 0.0) >= 0.8}

        # Make sure the ledger exists and is long enough, then apply damage with atomic $inc.
        try:
            await db.reel_fatigue.update_one(
                {"reel_id": body.reel_id, "team_id": team_id},
                {"$setOnInsert": {"reel_id": body.reel_id, "team_id": team_id, "spacing_ft": spacing,
                                  "node_count": n_nodes, "damage": [0.0] * n_nodes, "created_at": now}},
                upsert=True,
            )
        except DuplicateKeyError:
            await db.reel_fatigue.update_one(
                {"reel_id": body.reel_id, "team_id": team_id},
                {"$setOnInsert": {"reel_id": body.reel_id, "team_id": team_id, "spacing_ft": spacing,
                                  "node_count": n_nodes, "damage": [0.0] * n_nodes, "created_at": now}},
            )
        cur_len = len((state or {}).get("damage") or [])
        if state and cur_len < n_nodes:
            await db.reel_fatigue.update_one(
                {"reel_id": body.reel_id, "team_id": team_id},
                {"$push": {"damage": {"$each": [0.0] * (n_nodes - cur_len)}}},
            )

        bend_node = min(int(body.depth_ft / spacing), n_nodes - 1)
        uplift = max(0.5, min(2.5, 1 + PRESSURE_UPLIFT_K * (body.traction_pressure_psi / P_REF_PSI - 1)))
        # Phase 2 Module 4: multiply by reel's K_t (gripper block stress concentration)
        uplift *= float(reel.get("k_t") or 1.0)
        # Nodes that bend during the trip (reel core + gooseneck zone)
        affected = sorted({bend_node, max(0, bend_node - 1), min(n_nodes - 1, bend_node + 1)})
        new_events: List[Dict[str, Any]] = []
        inc: Dict[str, float] = {}
        for ni in affected:
            md = ni * spacing
            seg = _interval_at(reel, md) or (reel.get("intervals") or [{}])[0]
            od_in = seg.get("od_in", 2.0)
            smys = seg.get("smys_psi", 90000)
            nf = _nf_cycles(od_in, REEL_CORE_RADIUS_FT, smys)
            add = body.cycle_count * uplift / nf
            inc[f"damage.{ni}"] = add
            new_events.append({"node_idx": ni, "md_ft": md, "nf_cycles": nf, "damage_add": add})

        after = await db.reel_fatigue.find_one_and_update(
            {"reel_id": body.reel_id, "team_id": team_id},
            {"$inc": inc, "$set": {
                "spacing_ft": spacing, "node_count": n_nodes, "updated_at": now,
                "last_pressure_psi": body.traction_pressure_psi,
                "last_depth_ft": body.depth_ft, "last_source": body.source,
            }},
            return_document=True, projection={"_id": 0},
        )
        damage = [min(1.0, float(d)) for d in (after or {}).get("damage", [])]

        event_doc = {
            "reel_id": body.reel_id, "team_id": team_id,
            "pressure_psi": body.traction_pressure_psi,
            "depth_ft": body.depth_ft,
            "cycles": body.cycle_count,
            "uplift": uplift,
            "source": body.source,
            "events": new_events,
            "user_email": user["email"],
            "status": "applied",
            "created_at": now,
            "event_at": event_at,
        }
        if body.client_id:
            await db.reel_fatigue_events.update_one(
                {"team_id": team_id, "client_id": body.client_id}, {"$set": event_doc})
        else:
            await db.reel_fatigue_events.insert_one(event_doc)
        worst = max(damage) if damage else 0.0
        return {"reel_id": body.reel_id, "spacing_ft": spacing, "node_count": n_nodes, "damage": damage, "worst_damage": worst, "derate_warning": worst >= 0.8}

    @api_router.get("/fatigue/state")
    async def get_fatigue(reel_id: str, user: dict = Depends(require_user)):
        share = require_shared_scope(user, {"all", "fatigue", "reels"})
        if share:
            authorized_reel_id = share.get("reel_id") or (
                share.get("target_id") if share.get("scope") in {"fatigue", "reels"} else None
            )
            if not authorized_reel_id:
                raise HTTPException(403, "This shared link is not assigned to a reel.")
            if reel_id != authorized_reel_id:
                raise HTTPException(403, "This shared link is limited to its assigned reel.")
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        state = await db.reel_fatigue.find_one({"reel_id": reel_id, "team_id": team_id}, {"_id": 0})
        if not state:
            reel = await db.reels.find_one({"reel_id": reel_id, "team_id": team_id}, {"_id": 0})
            if not reel:
                raise HTTPException(404, "Reel not found.")
            total = reel.get("total_length_ft") or 10000
            n = _node_count(total, NODE_SPACING_FT_DEFAULT)
            return {"reel_id": reel_id, "has_ledger": False, "spacing_ft": NODE_SPACING_FT_DEFAULT,
                    "node_count": n, "damage": [0.0] * n, "worst_damage": 0.0, "derate_warning": False}
        damage = state.get("damage") or []
        return {**ser(state), "has_ledger": bool(damage), "worst_damage": max(damage) if damage else 0.0,
                "derate_warning": (max(damage) if damage else 0.0) >= 0.8}

    @api_router.post("/fatigue/reset")
    async def reset_fatigue(reel_id: str, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        reel = await db.reels.find_one({"reel_id": reel_id, "team_id": team_id}, {"_id": 0})
        if not reel:
            raise HTTPException(404, "Reel not found.")
        await db.reel_fatigue.delete_one({"reel_id": reel_id, "team_id": user.get("team_id")})
        await db.reel_fatigue_events.insert_one({
            "reel_id": reel_id, "team_id": team_id, "source": "reset",
            "user_email": user["email"], "created_at": now_utc(),
        })
        return {"success": True}

    class FatigueImport(BaseModel):
        reel_id: str = Field(..., max_length=64)
        spacing_ft: int = Field(NODE_SPACING_FT_DEFAULT, ge=10, le=1000)
        damage: List[float] = Field(..., min_length=1, max_length=5000)  # per-station fraction 0..1
        source: Literal["cerberus", "reel-trak", "csv", "las"] = "csv"
        filename: Optional[str] = Field(None, max_length=200)
        overwrite: bool = False

    @api_router.post("/fatigue/import")
    async def import_fatigue(body: FatigueImport, user: dict = Depends(require_user)):
        """Seed a reel's station fatigue ledger from a legacy-system export (supervisor+)."""
        require_supervisor(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        if not _fatigue_ledger_index_ready["ok"]:
            await db.reel_fatigue.create_index([("team_id", 1), ("reel_id", 1)], unique=True)
            _fatigue_ledger_index_ready["ok"] = True
        reel = await db.reels.find_one({"reel_id": body.reel_id, "team_id": team_id}, {"_id": 0})
        if not reel:
            raise HTTPException(404, "Reel not found.")
        if reel.get("retired"):
            raise HTTPException(400, "Reel retired.")
        if any((not math.isfinite(d)) or d < 0 or d > 1 for d in body.damage):
            raise HTTPException(422, "Damage values must be finite fractions between 0 and 1.")
        total = reel.get("total_length_ft") or (reel["intervals"][-1]["end_md_ft"] if reel.get("intervals") else 10000)
        n_nodes = _node_count(total, body.spacing_ft)
        if len(body.damage) != n_nodes:
            raise HTTPException(422, f"Expected {n_nodes} stations for {total:.0f} ft at {body.spacing_ft} ft spacing; got {len(body.damage)}.")
        now = now_utc()
        ledger_filter = {"reel_id": body.reel_id, "team_id": team_id}
        if not body.overwrite:
            ledger_filter["$or"] = [
                {"damage": {"$exists": False}},
                {"damage": {"$not": {"$elemMatch": {"$gt": 0}}}},
            ]
        try:
            result = await db.reel_fatigue.update_one(
                ledger_filter,
                {"$set": {"reel_id": body.reel_id, "team_id": team_id, "spacing_ft": body.spacing_ft,
                          "node_count": n_nodes, "damage": body.damage, "updated_at": now,
                          "last_source": f"import:{body.source}"},
                 "$setOnInsert": {"created_at": now}},
                upsert=True,
            )
        except DuplicateKeyError:
            raise HTTPException(409, "Reel already has fatigue history. Re-submit with overwrite=true to replace it.")
        if not body.overwrite and result.matched_count == 0 and result.upserted_id is None:
            raise HTTPException(409, "Reel already has fatigue history. Re-submit with overwrite=true to replace it.")
        await db.reel_fatigue_events.insert_one({
            "reel_id": body.reel_id, "team_id": team_id, "source": f"import:{body.source}",
            "filename": body.filename, "overwrite": body.overwrite, "node_count": n_nodes,
            "user_email": user["email"], "status": "applied", "created_at": now,
        })
        worst = max(body.damage)
        return {"reel_id": body.reel_id, "spacing_ft": body.spacing_ft, "node_count": n_nodes,
                "damage": body.damage, "worst_damage": worst, "derate_warning": worst >= 0.8}

    # -----------------------------------------------------------------
    # MODULE 6 — Directional Survey (3D wellbore)
    # -----------------------------------------------------------------
    class SurveyStation(BaseModel):
        md_ft: float
        inc_deg: float
        azi_deg: float
        tvd_ft: Optional[float] = None
        dls_deg_per_100ft: Optional[float] = None

    class SurveyCreate(BaseModel):
        well_name: str
        stations: List[SurveyStation]
        notes: Optional[str] = None

    def _mcm_tvd(stations: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """Minimum curvature method: fill TVD, N, E and DLS."""
        out: List[Dict[str, Any]] = []
        position = (0.0, 0.0, 0.0)
        previous = None
        for index, s in enumerate(stations):
            md, inc_deg, azi_deg = s["md_ft"], s["inc_deg"], s["azi_deg"]
            if not all(map(math.isfinite, (md, inc_deg, azi_deg))):
                raise HTTPException(400, "Survey depths and angles must be finite numbers.")
            if not index and md != 0:
                raise HTTPException(400, "Start at MD 0 ft. A nonzero tie-in needs coordinates not supported here.")
            if not (0 <= inc_deg <= 180 and 0 <= azi_deg <= 360):
                raise HTTPException(400, f"Station {index + 1}: use inclination 0–180 and azimuth 0–360 degrees.")
            inc, azi = math.radians(inc_deg), math.radians(azi_deg % 360)
            horizontal = 0.0 if inc_deg == 180 else math.sin(inc)
            tangent = (math.cos(inc), horizontal * math.cos(azi), horizontal * math.sin(azi))
            dls = 0.0
            if previous is not None:
                length = md - out[-1]["md_ft"]
                if length <= 0:
                    raise HTTPException(400, "Survey measured depths must be distinct and increasing.")
                # Half-angle chord form of minimum curvature (see docs/review.md).
                bisector = tuple(a + b for a, b in zip(previous, tangent))
                norm = math.hypot(*bisector)
                half = math.atan2(math.dist(previous, tangent), norm)
                if math.isclose(half, math.pi / 2, rel_tol=0, abs_tol=math.ulp(math.pi)):
                    raise HTTPException(400, "Opposite survey directions have no unique arc. Supply intermediate stations.")
                chord = length * (math.sin(half) / half if half else 1.0)
                position = tuple(p + chord * (v / norm) for p, v in zip(position, bisector))
                dls = math.degrees(2 * half) * 100 / length
                if not all(map(math.isfinite, (*position, dls))):
                    raise HTTPException(400, "Survey result overflow. Check depths and station spacing in feet.")
            out.append({"md_ft": md, "inc_deg": inc_deg, "azi_deg": azi_deg,
                        "tvd_ft": position[0], "north_ft": position[1], "east_ft": position[2],
                        "dls_deg_per_100ft": dls})
            previous = tangent
        return out

    @api_router.post("/surveys")
    async def create_survey(body: SurveyCreate, user: dict = Depends(require_user)):
        require_wellbore_write(user)
        team_id = wellbore_workspace(user)
        if not body.stations or len(body.stations) < 2:
            raise HTTPException(400, "Need at least 2 survey stations.")
        stations = [s.model_dump() for s in body.stations]
        computed = _mcm_tvd(stations)
        survey_id = f"srv_{uuid.uuid4().hex[:12]}"
        now = now_utc()
        doc = {
            "survey_id": survey_id, "team_id": team_id, "well_name": body.well_name.strip(),
            "stations": computed, "notes": (body.notes or "").strip() or None,
            "is_active": False,
            "created_by": user["email"], "created_at": now, "updated_at": now,
        }
        await db.surveys.insert_one(doc)
        doc.pop("_id", None)
        return ser(doc)

    @api_router.post("/surveys/upload")
    async def upload_survey(
        file: UploadFile = File(...),
        well_name: str = Form(...),
        user: dict = Depends(require_user),
    ):
        require_wellbore_write(user)
        team_id = wellbore_workspace(user)
        if not (file.filename or "").lower().endswith((".csv", ".txt")):
            raise HTTPException(400, "Upload a survey CSV with md_ft, inc_deg, azi_deg columns. PDFs are not supported.")
        raw = await file.read(4 * 1024 * 1024 + 1)
        if len(raw) > 4 * 1024 * 1024:
            raise HTTPException(413, "File too large (max 4 MB).")
        text = raw.decode("utf-8-sig", errors="replace")
        try:
            reader = csv.DictReader(io.StringIO(text))
            names = reader.fieldnames or []
            km = {c.lower().strip().replace(" ", "_"): c for c in names}
            if len(km) != len(names):
                raise HTTPException(400, "Duplicate survey columns. Use one column per measurement.")
            columns = []
            for aliases in (("md_ft", "depth_ft"), ("inc_deg",), ("azi_deg", "az_deg")):
                matches = [km[k] for k in aliases if k in km]
                if len(matches) != 1:
                    raise HTTPException(400, "Use explicit units: md_ft, inc_deg, azi_deg, each exactly once.")
                columns.append(matches[0])
            stations: List[Dict[str, Any]] = []
            for row in reader:
                if None in row or any(not row[c] for c in columns):
                    raise HTTPException(400, f"Check missing or extra fields on survey line {reader.line_num}.")
                md, inc, azi = (float(row[c]) for c in columns)
                stations.append({"md_ft": md, "inc_deg": inc, "azi_deg": azi})
        except (csv.Error, ValueError) as e:
            raise HTTPException(400, f"Check survey numbers and delimiters on line {reader.line_num}.") from e
        if len(stations) < 2:
            raise HTTPException(400, "Need at least 2 stations (columns: md_ft, inc_deg, azi_deg).")
        computed = _mcm_tvd(stations)
        survey_id = f"srv_{uuid.uuid4().hex[:12]}"
        now = now_utc()
        doc = {
            "survey_id": survey_id, "team_id": team_id, "well_name": well_name.strip(),
            "stations": computed, "is_active": False,
            "created_by": user["email"], "created_at": now, "updated_at": now,
        }
        await db.surveys.insert_one(doc)
        doc.pop("_id", None)
        return ser(doc)

    @api_router.get("/surveys")
    async def list_surveys(user: dict = Depends(require_user)):
        share = require_shared_scope(user, {"all", "wellbore"})
        query = wellbore_scope(user)
        if share:
            survey_id = share.get("survey_id") or (share.get("target_id") if share.get("scope") == "wellbore" else None)
            if not survey_id:
                raise HTTPException(403, "This shared link is not assigned to a wellbore.")
            query["survey_id"] = survey_id
        docs = await db.surveys.find(query, {"_id": 0}).sort("created_at", -1).to_list(100)
        active = next((d["survey_id"] for d in docs if d.get("is_active")), None)
        return {"surveys": [ser(d) for d in docs], "active_survey_id": active}

    @api_router.get("/surveys/{survey_id}")
    async def get_survey(survey_id: str, user: dict = Depends(require_user)):
        share = require_shared_scope(user, {"all", "wellbore"})
        if share:
            authorized_survey_id = share.get("survey_id") or (
                share.get("target_id") if share.get("scope") == "wellbore" else None
            )
            if not authorized_survey_id:
                raise HTTPException(403, "This shared link is not assigned to a wellbore.")
            if survey_id != authorized_survey_id:
                raise HTTPException(403, "This shared link is limited to its assigned wellbore.")
        s = await db.surveys.find_one({"survey_id": survey_id, **wellbore_scope(user)}, {"_id": 0})
        if not s:
            raise HTTPException(404, "Survey not found.")
        return ser(s)

    @api_router.post("/surveys/{survey_id}/activate")
    async def activate_survey(survey_id: str, user: dict = Depends(require_user)):
        s = await db.surveys.find_one({"survey_id": survey_id, **wellbore_scope(user)}, {"_id": 0})
        if not s:
            raise HTTPException(404, "Survey not found.")
        team_id = s["team_id"]
        require_wellbore_write(user, team_id)
        await db.surveys.update_many({"team_id": team_id}, {"$set": {"is_active": False}})
        await db.surveys.update_one({"survey_id": survey_id, "team_id": team_id}, {"$set": {"is_active": True}})
        return {"success": True, "active_survey_id": survey_id}

    @api_router.delete("/surveys/{survey_id}")
    async def delete_survey(survey_id: str, user: dict = Depends(require_user)):
        survey = await db.surveys.find_one({"survey_id": survey_id, **wellbore_scope(user)})
        if not survey:
            raise HTTPException(404, "Not found.")
        team_id = survey["team_id"]
        require_wellbore_write(user, team_id)
        res = await db.surveys.delete_one({"survey_id": survey_id, "team_id": team_id})
        if res.deleted_count == 0:
            raise HTTPException(404, "Not found.")
        await db.survey_plugs.delete_many({"survey_id": survey_id, "team_id": team_id})
        await db.plug_runs.delete_many({"survey_id": survey_id, "team_id": team_id})
        await db.depth_correlations.delete_many({"survey_id": survey_id, "team_id": team_id})
        await db.depth_correlation_log.delete_many({"survey_id": survey_id, "team_id": team_id})
        return {"success": True}

    # -----------------------------------------------------------------
    # MODULE A — Certification Ledger
    # -----------------------------------------------------------------
    CERT_CATEGORIES = {"lifting", "iron", "pce", "ct_unit", "snubbing", "h2s", "first_aid", "other"}

    class CertCreate(BaseModel):
        user_id: Optional[str] = None  # defaults to self
        category: str
        issuing_body: Optional[str] = None
        cert_number: Optional[str] = None
        issue_date: str  # YYYY-MM-DD
        expiry_date: str
        attachment_id: Optional[str] = None
        notes: Optional[str] = None

    class CertUpdate(BaseModel):
        category: Optional[str] = None
        issuing_body: Optional[str] = None
        cert_number: Optional[str] = None
        issue_date: Optional[str] = None
        expiry_date: Optional[str] = None
        attachment_id: Optional[str] = None
        notes: Optional[str] = None

    def _parse_date(s: str) -> datetime:
        try:
            return datetime.strptime(s[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc)
        except Exception:
            raise HTTPException(400, f"Date must be YYYY-MM-DD (got {s!r})")

    @api_router.post("/certifications")
    async def create_cert(body: CertCreate, user: dict = Depends(require_user)):
        require_crew(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        target_uid = body.user_id or user["user_id"]
        if target_uid != user["user_id"] and not is_supervisor_or_higher(user):
            raise HTTPException(403, "Only supervisors can edit another crew member's certs.")
        if body.category not in CERT_CATEGORIES:
            raise HTTPException(400, f"category must be one of {sorted(CERT_CATEGORIES)}")
        issue = _parse_date(body.issue_date)
        expiry = _parse_date(body.expiry_date)
        if expiry < issue:
            raise HTTPException(400, "expiry_date must be on or after issue_date.")
        cert_id = f"cert_{uuid.uuid4().hex[:12]}"
        now = now_utc()
        target = await db.users.find_one({"user_id": target_uid}, {"_id": 0, "name": 1, "email": 1, "team_id": 1})
        if not target or target.get("team_id") != team_id:
            raise HTTPException(404, "Crew member not found.")
        doc = {
            "cert_id": cert_id, "team_id": team_id, "user_id": target_uid,
            "user_name": (target or {}).get("name") or "", "user_email": (target or {}).get("email") or "",
            "category": body.category,
            "issuing_body": (body.issuing_body or "").strip() or None,
            "cert_number": (body.cert_number or "").strip() or None,
            "issue_date": issue, "expiry_date": expiry,
            "attachment_id": body.attachment_id or None,
            "notes": (body.notes or "").strip() or None,
            "created_by": user["email"], "created_at": now, "updated_at": now,
        }
        await db.certifications.insert_one(doc)
        doc.pop("_id", None)
        return ser(doc)

    @api_router.get("/certifications")
    async def list_certs(user_id: Optional[str] = None, user: dict = Depends(require_user)):
        team_id = user.get("team_id")
        if not team_id:
            return {"certifications": []}
        q: Dict[str, Any] = {"team_id": team_id}
        if user_id:
            # Non-supervisors can only see their own
            if user_id != user["user_id"] and not is_supervisor_or_higher(user):
                raise HTTPException(403, "Crew can only view own cert profile.")
            q["user_id"] = user_id
        docs = await db.certifications.find(q, {"_id": 0}).sort("expiry_date", 1).to_list(500)
        today = datetime.now(timezone.utc)
        out = []
        for d in docs:
            ds = ser(d)
            exp = d.get("expiry_date")
            if isinstance(exp, datetime):
                if exp.tzinfo is None:
                    exp = exp.replace(tzinfo=timezone.utc)
                days = (exp - today).days
                ds["days_to_expiry"] = days
                if days < 0:
                    ds["status"] = "expired"
                elif days <= 30:
                    ds["status"] = "amber"
                else:
                    ds["status"] = "green"
            out.append(ds)
        return {"certifications": out}

    @api_router.patch("/certifications/{cert_id}")
    async def patch_cert(cert_id: str, body: CertUpdate, user: dict = Depends(require_user)):
        require_crew(user)
        doc = await db.certifications.find_one({"cert_id": cert_id, "team_id": user.get("team_id")}, {"_id": 0})
        if not doc:
            raise HTTPException(404, "Cert not found.")
        if doc["user_id"] != user["user_id"] and not is_supervisor_or_higher(user):
            raise HTTPException(403, "Only supervisors can edit others' certs.")
        update: Dict[str, Any] = {"updated_at": now_utc()}
        if body.category is not None:
            if body.category not in CERT_CATEGORIES:
                raise HTTPException(400, "Invalid category")
            update["category"] = body.category
        for k in ("issuing_body", "cert_number", "notes", "attachment_id"):
            v = getattr(body, k)
            if v is not None:
                update[k] = v.strip() if isinstance(v, str) else v
        if body.issue_date is not None:   update["issue_date"] = _parse_date(body.issue_date)
        if body.expiry_date is not None:  update["expiry_date"] = _parse_date(body.expiry_date)
        await db.certifications.update_one({"cert_id": cert_id, "team_id": user.get("team_id")}, {"$set": update})
        return ser(await db.certifications.find_one({"cert_id": cert_id, "team_id": user.get("team_id")}, {"_id": 0}))

    @api_router.delete("/certifications/{cert_id}")
    async def delete_cert(cert_id: str, user: dict = Depends(require_user)):
        require_supervisor(user)
        res = await db.certifications.delete_one({"cert_id": cert_id, "team_id": user.get("team_id")})
        if res.deleted_count == 0:
            raise HTTPException(404, "Not found.")
        return {"success": True}

    # -----------------------------------------------------------------
    # Job log is scoped to the current job and tenant; guest share sessions are read-only.
    class JobLogRow(BaseModel):
        id: str = Field(min_length=1, max_length=128)
        job_id: str = Field(min_length=1, max_length=128)
        time: str = Field(default="", max_length=40)
        depth: str = Field(default="", max_length=40)
        coil: str = Field(default="", max_length=40)
        wh: str = Field(default="", max_length=40)
        diff: str = Field(default="", max_length=40)
        weight: str = Field(default="", max_length=40)
        pump: str = Field(default="", max_length=40)
        notes: str = Field(default="", max_length=4000)
        by: str = Field(default="", max_length=160)
        status: str = Field(default="Draft", max_length=40)

    def job_log_scope(user: dict, job_id: str) -> dict:
        scope = {"job_id": job_id}
        if user.get("team_id"):
            scope["team_id"] = user["team_id"]
        else:
            scope["user_id"] = user["user_id"]
        return scope

    @api_router.get("/job-log/rows")
    async def list_job_log_rows(job_id: str, user: dict = Depends(require_user)):
        if is_guest(user):
            raise HTTPException(403, "Shared viewers cannot access editable job logs.")
        rows = await db.job_log_rows.find(job_log_scope(user, job_id), {"_id": 0}).sort("created_at", 1).to_list(500)
        return {"rows": [_serialize(row) for row in rows]}

    @api_router.post("/job-log/rows")
    async def save_job_log_row(body: JobLogRow, user: dict = Depends(require_user)):
        if is_guest(user):
            raise HTTPException(403, "Shared viewers cannot edit job logs.")
        now = now_utc()
        scope = {**job_log_scope(user, body.job_id), "id": body.id}
        row = body.model_dump()
        row.update({"team_id": user.get("team_id"), "user_id": user["user_id"], "updated_at": now})
        await db.job_log_rows.update_one(
            scope,
            {"$set": row, "$setOnInsert": {"created_at": now, "created_by": user.get("email")}},
            upsert=True,
        )
        return {"success": True, "row": _serialize(row)}

    @api_router.delete("/job-log/rows/{row_id}")
    async def delete_job_log_row(row_id: str, job_id: str, user: dict = Depends(require_user)):
        if is_guest(user):
            raise HTTPException(403, "Shared viewers cannot edit job logs.")
        result = await db.job_log_rows.delete_one({**job_log_scope(user, job_id), "id": row_id})
        if result.deleted_count == 0:
            raise HTTPException(404, "Job-log entry not found.")
        return {"success": True, "id": row_id}

    # MODULE B — Daily Tasks + Job Packages
    # -----------------------------------------------------------------
    class TaskCreate(BaseModel):
        rig_id: Optional[str] = None
        title: str
        detail: Optional[str] = None
        assignee_user_id: Optional[str] = None
        due_date: Optional[str] = None  # YYYY-MM-DD

    class TaskUpdate(BaseModel):
        title: Optional[str] = None
        detail: Optional[str] = None
        assignee_user_id: Optional[str] = None
        status: Optional[str] = None  # open | done
        due_date: Optional[str] = None

    @api_router.post("/tasks")
    async def create_task(body: TaskCreate, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        task_id = f"task_{uuid.uuid4().hex[:12]}"
        now = now_utc()
        doc = {
            "task_id": task_id, "team_id": team_id, "rig_id": body.rig_id,
            "title": body.title.strip()[:200],
            "detail": (body.detail or "").strip() or None,
            "assignee_user_id": body.assignee_user_id,
            "due_date": _parse_date(body.due_date) if body.due_date else None,
            "status": "open",
            "created_by": user["email"], "created_by_user_id": user["user_id"],
            "created_at": now, "updated_at": now,
        }
        await db.daily_tasks.insert_one(doc)
        doc.pop("_id", None)
        return ser(doc)

    @api_router.get("/tasks")
    async def list_tasks(rig_id: Optional[str] = None, status: Optional[str] = None, user: dict = Depends(require_user)):
        team_id = user.get("team_id")
        if not team_id:
            return {"tasks": []}
        q: Dict[str, Any] = {"team_id": team_id}
        if rig_id:    q["rig_id"] = rig_id
        if status:    q["status"] = status
        docs = await db.daily_tasks.find(q, {"_id": 0}).sort([("status", 1), ("due_date", 1), ("created_at", -1)]).to_list(500)
        return {"tasks": [ser(d) for d in docs]}

    @api_router.patch("/tasks/{task_id}")
    async def patch_task(task_id: str, body: TaskUpdate, user: dict = Depends(require_user)):
        if not is_supervisor_or_higher(user):
            require_crew(user)
        doc = await db.daily_tasks.find_one({"task_id": task_id, "team_id": user.get("team_id")}, {"_id": 0})
        if not doc:
            raise HTTPException(404, "Task not found.")
        # Crew can only mark their assigned task done
        is_edit = any(getattr(body, k) is not None for k in ("title", "detail", "assignee_user_id", "due_date"))
        if is_edit and not is_supervisor_or_higher(user):
            raise HTTPException(403, "Only supervisors can edit task content.")
        if not is_supervisor_or_higher(user):
            if body.status != "done" or doc.get("assignee_user_id") != user["user_id"]:
                raise HTTPException(403, "Crew can only complete their assigned tasks.")
        update: Dict[str, Any] = {"updated_at": now_utc()}
        if body.title is not None:            update["title"] = body.title.strip()[:200]
        if body.detail is not None:           update["detail"] = body.detail.strip() or None
        if body.assignee_user_id is not None: update["assignee_user_id"] = body.assignee_user_id or None
        if body.due_date is not None:         update["due_date"] = _parse_date(body.due_date) if body.due_date else None
        if body.status is not None:
            if body.status not in ("open", "done"):
                raise HTTPException(400, "status must be open|done")
            update["status"] = body.status
            if body.status == "done":
                update["completed_by"] = user["email"]
                update["completed_at"] = now_utc()
            else:
                update["completed_by"] = None
                update["completed_at"] = None
        await db.daily_tasks.update_one({"task_id": task_id, "team_id": user.get("team_id")}, {"$set": update})
        return ser(await db.daily_tasks.find_one({"task_id": task_id, "team_id": user.get("team_id")}, {"_id": 0}))

    @api_router.delete("/tasks/{task_id}")
    async def delete_task(task_id: str, user: dict = Depends(require_user)):
        require_supervisor(user)
        res = await db.daily_tasks.delete_one({"task_id": task_id, "team_id": user.get("team_id")})
        if res.deleted_count == 0:
            raise HTTPException(404, "Not found.")
        return {"success": True}

    # Job Packages
    class JobPackageCreate(BaseModel):
        rig_id: str
        job_number: str
        well_name: Optional[str] = None
        target_date: str  # YYYY-MM-DD
        program_summary: Optional[str] = None
        attachment_ids: Optional[List[str]] = None
        reel_id: Optional[str] = None
        survey_id: Optional[str] = None

    @api_router.post("/job-packages")
    async def create_jobpkg(body: JobPackageCreate, user: dict = Depends(require_user)):
        require_management(user)  # Management pushes job files
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        pkg_id = f"jpkg_{uuid.uuid4().hex[:12]}"
        now = now_utc()
        doc = {
            "pkg_id": pkg_id, "team_id": team_id, "rig_id": body.rig_id,
            "job_number": body.job_number.strip(),
            "well_name": (body.well_name or "").strip() or None,
            "target_date": _parse_date(body.target_date),
            "program_summary": (body.program_summary or "").strip() or None,
            "attachment_ids": list(body.attachment_ids or []),
            "reel_id": body.reel_id, "survey_id": body.survey_id,
            "status": "pending",       # pending | acknowledged | active | archived
            "pushed_by": user["email"], "created_at": now, "updated_at": now,
            "acknowledged_at": None, "acknowledged_by": None,
        }
        await db.job_packages.insert_one(doc)
        doc.pop("_id", None)
        return ser(doc)

    @api_router.get("/job-packages")
    async def list_jobpkgs(rig_id: Optional[str] = None, status: Optional[str] = None, user: dict = Depends(require_user)):
        team_id = user.get("team_id")
        if not team_id:
            return {"packages": []}
        q: Dict[str, Any] = {"team_id": team_id}
        if rig_id: q["rig_id"] = rig_id
        if status: q["status"] = status
        docs = await db.job_packages.find(q, {"_id": 0}).sort("created_at", -1).to_list(200)
        return {"packages": [ser(d) for d in docs]}

    @api_router.post("/job-packages/{pkg_id}/acknowledge")
    async def ack_jobpkg(pkg_id: str, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        pkg = await db.job_packages.find_one({"pkg_id": pkg_id, "team_id": team_id}, {"_id": 0})
        if not pkg:
            raise HTTPException(404, "Package not found.")
        # Auto-attach reel + survey if specified
        if pkg.get("reel_id"):
            await db.reels.update_many({"team_id": team_id}, {"$set": {"is_active": False}})
            await db.reels.update_one({"reel_id": pkg["reel_id"], "team_id": team_id}, {"$set": {"is_active": True}})
        if pkg.get("survey_id"):
            await db.surveys.update_many({"team_id": team_id}, {"$set": {"is_active": False}})
            await db.surveys.update_one({"survey_id": pkg["survey_id"], "team_id": team_id}, {"$set": {"is_active": True}})
        await db.job_packages.update_one({"pkg_id": pkg_id, "team_id": user.get("team_id")}, {"$set": {
            "status": "active",
            "acknowledged_at": now_utc(),
            "acknowledged_by": user["email"],
            "updated_at": now_utc(),
        }})
        return ser(await db.job_packages.find_one({"pkg_id": pkg_id, "team_id": user.get("team_id")}, {"_id": 0}))

    # -----------------------------------------------------------------
    # MODULE C — Parts Orders with Approval Chain
    # -----------------------------------------------------------------
    class PartsOrderCreate(BaseModel):
        rig_id: Optional[str] = None
        part_number: Optional[str] = None
        description: str
        quantity: int = 1
        needed_by: Optional[str] = None  # YYYY-MM-DD
        note: Optional[str] = None

    @api_router.post("/parts-orders")
    async def create_parts_order(body: PartsOrderCreate, user: dict = Depends(require_user)):
        require_crew(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        po_id = f"po_{uuid.uuid4().hex[:12]}"
        now = now_utc()
        # Crew → pending supervisor approval. Supervisor/Mgmt orders auto-approved.
        if is_supervisor_or_higher(user):
            status = "approved"
            approved_by = user["email"]
            approved_at = now
        else:
            status = "pending_supervisor"
            approved_by = None
            approved_at = None
        doc = {
            "po_id": po_id, "team_id": team_id, "rig_id": body.rig_id,
            "part_number": (body.part_number or "").strip() or None,
            "description": body.description.strip()[:400],
            "quantity": max(1, int(body.quantity)),
            "needed_by": _parse_date(body.needed_by) if body.needed_by else None,
            "note": (body.note or "").strip() or None,
            "status": status,
            "created_by": user["email"], "created_by_user_id": user["user_id"],
            "approved_by": approved_by, "approved_at": approved_at,
            "created_at": now, "updated_at": now,
            "history": [{"action": "created", "by": user["email"], "at": now.isoformat(), "status": status}],
        }
        await db.parts_orders.insert_one(doc)
        doc.pop("_id", None)
        return ser(doc)

    @api_router.get("/parts-orders")
    async def list_parts_orders(status: Optional[str] = None, rig_id: Optional[str] = None, user: dict = Depends(require_user)):
        team_id = user.get("team_id")
        if not team_id:
            return {"orders": []}
        q: Dict[str, Any] = {"team_id": team_id}
        if status: q["status"] = status
        if rig_id: q["rig_id"] = rig_id
        docs = await db.parts_orders.find(q, {"_id": 0}).sort("created_at", -1).to_list(500)
        return {"orders": [ser(d) for d in docs]}

    class PartsOrderAction(BaseModel):
        comment: Optional[str] = None
        new_status: Optional[str] = None  # for free-form status move (ordered, received, rejected)

    @api_router.post("/parts-orders/{po_id}/approve")
    async def approve_parts(po_id: str, body: PartsOrderAction, user: dict = Depends(require_user)):
        require_supervisor(user)
        po = await db.parts_orders.find_one({"po_id": po_id, "team_id": user.get("team_id")}, {"_id": 0})
        if not po:
            raise HTTPException(404, "Order not found.")
        now = now_utc()
        hist = (po.get("history") or []) + [{"action": "approved", "by": user["email"], "at": now.isoformat(), "comment": body.comment or ""}]
        await db.parts_orders.update_one({"po_id": po_id, "team_id": user.get("team_id")}, {"$set": {
            "status": "approved",
            "approved_by": user["email"], "approved_at": now,
            "updated_at": now, "history": hist,
        }})
        return ser(await db.parts_orders.find_one({"po_id": po_id, "team_id": user.get("team_id")}, {"_id": 0}))

    @api_router.post("/parts-orders/{po_id}/reject")
    async def reject_parts(po_id: str, body: PartsOrderAction, user: dict = Depends(require_user)):
        require_supervisor(user)
        po = await db.parts_orders.find_one({"po_id": po_id, "team_id": user.get("team_id")}, {"_id": 0})
        if not po:
            raise HTTPException(404, "Order not found.")
        now = now_utc()
        hist = (po.get("history") or []) + [{"action": "rejected", "by": user["email"], "at": now.isoformat(), "comment": body.comment or ""}]
        await db.parts_orders.update_one({"po_id": po_id, "team_id": user.get("team_id")}, {"$set": {
            "status": "rejected", "updated_at": now, "history": hist,
        }})
        return ser(await db.parts_orders.find_one({"po_id": po_id, "team_id": user.get("team_id")}, {"_id": 0}))

    @api_router.post("/parts-orders/{po_id}/status")
    async def set_parts_status(po_id: str, body: PartsOrderAction, user: dict = Depends(require_user)):
        require_supervisor(user)
        if body.new_status not in ("ordered", "received", "approved", "pending_supervisor"):
            raise HTTPException(400, "invalid status")
        po = await db.parts_orders.find_one({"po_id": po_id, "team_id": user.get("team_id")}, {"_id": 0})
        if not po:
            raise HTTPException(404, "Order not found.")
        now = now_utc()
        hist = (po.get("history") or []) + [{"action": body.new_status, "by": user["email"], "at": now.isoformat(), "comment": body.comment or ""}]
        await db.parts_orders.update_one({"po_id": po_id, "team_id": user.get("team_id")}, {"$set": {
            "status": body.new_status, "updated_at": now, "history": hist,
        }})
        return ser(await db.parts_orders.find_one({"po_id": po_id, "team_id": user.get("team_id")}, {"_id": 0}))

    # -----------------------------------------------------------------
    # Position Designations — the promotion ladder.
    # Replaces the bare "base_rate_hourly" with a per-team catalog of
    # positions (CT Trainee → Operations Manager) each with a default
    # wage. User designation = position + hourly_rate (editable). Wage
    # pre-fills from the position's default on promotion but the field
    # stays editable so promotions, retro raises, and per-hire
    # negotiations never require editing the catalog.
    # -----------------------------------------------------------------
    DEFAULT_POSITIONS = [
        {"position": "trainee",     "label": "CT Trainee",            "ladder": 10, "default_hourly": 22.0},
        {"position": "operator_1",  "label": "CT Operator I",         "ladder": 20, "default_hourly": 32.0},
        {"position": "operator_2",  "label": "CT Operator II",        "ladder": 25, "default_hourly": 38.0},
        {"position": "senior_op",   "label": "CT Senior Operator",    "ladder": 30, "default_hourly": 45.0},
        {"position": "supervisor_1","label": "CT Supervisor I",       "ladder": 40, "default_hourly": 55.0},
        {"position": "supervisor_2","label": "CT Supervisor II",      "ladder": 45, "default_hourly": 62.0},
        {"position": "field_eng",   "label": "Field Engineer",        "ladder": 50, "default_hourly": 68.0},
        {"position": "specialist",  "label": "CT Specialist",         "ladder": 55, "default_hourly": 75.0},
        {"position": "ops_mgr",     "label": "Operations Manager",    "ladder": 70, "default_hourly": 90.0},
    ]

    async def _ensure_positions(team_id: str) -> None:
        existing = {d["position"] async for d in db.positions.find({"team_id": team_id}, {"position": 1, "_id": 0})}
        now = now_utc()
        for p in DEFAULT_POSITIONS:
            if p["position"] not in existing:
                await db.positions.insert_one({"team_id": team_id, **p, "is_default": True, "created_at": now, "updated_at": now})

    class PositionUpsert(BaseModel):
        position: str
        label: str
        ladder: Optional[int] = None
        default_hourly: float

    @api_router.get("/positions")
    async def list_positions(user: dict = Depends(require_user)):
        team_id = user.get("team_id")
        if not team_id:
            return {"positions": []}
        await _ensure_positions(team_id)
        docs = await db.positions.find({"team_id": team_id}, {"_id": 0}).sort("ladder", 1).to_list(100)
        return {"positions": [ser(d) for d in docs]}

    @api_router.post("/positions")
    async def upsert_position(body: PositionUpsert, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        pos = body.position.strip().lower().replace(" ", "_")
        now = now_utc()
        await db.positions.update_one(
            {"team_id": team_id, "position": pos},
            {"$set": {
                "label": body.label.strip()[:80],
                "ladder": int(body.ladder) if body.ladder is not None else 50,
                "default_hourly": float(body.default_hourly),
                "updated_at": now,
            }, "$setOnInsert": {"team_id": team_id, "position": pos, "is_default": False, "created_at": now}},
            upsert=True,
        )
        return ser(await db.positions.find_one({"team_id": team_id, "position": pos}, {"_id": 0}))

    @api_router.delete("/positions/{position}")
    async def delete_position(position: str, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        if position in {p["position"] for p in DEFAULT_POSITIONS}:
            raise HTTPException(400, "Default positions can be edited but not deleted.")
        await db.positions.delete_one({"team_id": team_id, "position": position})
        return {"success": True}

    # Assign designation (position + wage) to a crew member — promotion flow.
    class DesignationSet(BaseModel):
        user_id: str
        position: str
        hourly_rate: float

    @api_router.post("/users/designation")
    async def set_designation(body: DesignationSet, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        target = await db.users.find_one({"user_id": body.user_id, "team_id": team_id}, {"_id": 0})
        if not target:
            raise HTTPException(404, "User not found in your workspace.")
        pos_doc = await db.positions.find_one({"team_id": team_id, "position": body.position}, {"_id": 0})
        if not pos_doc:
            raise HTTPException(400, "Unknown position. Pick one from the designation ladder.")
        now = now_utc()
        wage = float(body.hourly_rate)
        prev_pos = target.get("position")
        prev_wage = target.get("base_rate_hourly") or target.get("hourly_rate")
        await db.users.update_one(
            {"user_id": body.user_id},
            {"$set": {
                "position": body.position,
                "position_label": pos_doc["label"],
                "hourly_rate": wage,
                "base_rate_hourly": wage,  # legacy alias — timecards still read this
                "designation_updated_at": now,
                "designation_updated_by": user["email"],
            }},
        )
        # Audit trail — tracks every promotion / wage edit for payroll compliance.
        await db.designation_log.insert_one({
            "log_id": f"des_{uuid.uuid4().hex[:12]}",
            "team_id": team_id,
            "user_id": body.user_id,
            "prev_position": prev_pos,
            "prev_hourly": prev_wage,
            "new_position": body.position,
            "new_label": pos_doc["label"],
            "new_hourly": wage,
            "changed_by": user["email"],
            "changed_at": now,
        })
        return {
            "success": True,
            "user_id": body.user_id,
            "position": body.position,
            "position_label": pos_doc["label"],
            "hourly_rate": wage,
        }

    # -----------------------------------------------------------------
    # MODULE D — Timecards + Pay Codes + Payroll
    # -----------------------------------------------------------------
    # Default pay codes seeded per workspace. Workspace can override multipliers, rates, labels.
    # Rate resolution per line:
    #   • is_per_diem=True   → total = flat_rate_per_day × days
    #   • flat_rate_per_hour → total = flat_rate_per_hour × hours (overrides base rate)
    #   • multiplier         → total = base_rate_hourly × multiplier × hours
    DEFAULT_PAY_CODES = [
        {"code": "regular", "label": "Regular (base rate)", "multiplier": 1.0, "flat_rate_per_hour": None, "flat_rate_per_day": None, "is_per_diem": False},
        {"code": "overtime", "label": "Overtime (1.5×)", "multiplier": 1.5, "flat_rate_per_hour": None, "flat_rate_per_day": None, "is_per_diem": False},
        {"code": "double_time", "label": "Double-time (2.0×)", "multiplier": 2.0, "flat_rate_per_hour": None, "flat_rate_per_day": None, "is_per_diem": False},
        {"code": "field_rate", "label": "Field rate", "multiplier": None, "flat_rate_per_hour": 60.0, "flat_rate_per_day": None, "is_per_diem": False},
        {"code": "shop_rate", "label": "Shop rate", "multiplier": None, "flat_rate_per_hour": 40.0, "flat_rate_per_day": None, "is_per_diem": False},
        {"code": "travel_rate", "label": "Travel rate", "multiplier": None, "flat_rate_per_hour": 35.0, "flat_rate_per_day": None, "is_per_diem": False},
        {"code": "moving_equipment", "label": "Moving equipment", "multiplier": None, "flat_rate_per_hour": 55.0, "flat_rate_per_day": None, "is_per_diem": False},
        {"code": "per_diem", "label": "Per Diem (days)", "multiplier": None, "flat_rate_per_hour": None, "flat_rate_per_day": 100.0, "is_per_diem": True},
        {"code": "days_off_premium", "label": "Days-off premium (2.0×)", "multiplier": 2.0, "flat_rate_per_hour": None, "flat_rate_per_day": None, "is_per_diem": False},
        {"code": "standby", "label": "Standby (0.75×)", "multiplier": 0.75, "flat_rate_per_hour": None, "flat_rate_per_day": None, "is_per_diem": False},
    ]

    async def _ensure_paycodes(team_id: str):
        """Seed default pay codes and backfill any missing new defaults for existing workspaces."""
        existing_codes = set()
        async for d in db.pay_codes.find({"team_id": team_id}, {"code": 1, "_id": 0}):
            existing_codes.add(d["code"])
        now = now_utc()
        for pc in DEFAULT_PAY_CODES:
            if pc["code"] not in existing_codes:
                await db.pay_codes.insert_one({"team_id": team_id, **pc, "created_at": now, "updated_at": now})
        # Migration: rename legacy 'travel_standby' label if it still exists
        await db.pay_codes.update_one(
            {"team_id": team_id, "code": "travel_standby"},
            {"$set": {"label": "Standby (legacy)"}},
        )

    class PayCodeUpsert(BaseModel):
        code: str
        label: str
        multiplier: Optional[float] = None
        flat_rate_per_hour: Optional[float] = None
        flat_rate_per_day: Optional[float] = None
        is_per_diem: bool = False

    @api_router.get("/paycodes")
    async def list_paycodes(user: dict = Depends(require_user)):
        team_id = user.get("team_id")
        if not team_id:
            return {"paycodes": []}
        await _ensure_paycodes(team_id)
        docs = await db.pay_codes.find({"team_id": team_id}, {"_id": 0}).sort("code", 1).to_list(100)
        return {"paycodes": [ser(d) for d in docs]}

    @api_router.post("/paycodes")
    async def upsert_paycode(body: PayCodeUpsert, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        code = body.code.strip().lower().replace(" ", "_")
        now = now_utc()
        await db.pay_codes.update_one(
            {"team_id": team_id, "code": code},
            {"$set": {
                "label": body.label.strip(),
                "multiplier": body.multiplier,
                "flat_rate_per_hour": body.flat_rate_per_hour,
                "flat_rate_per_day": body.flat_rate_per_day,
                "is_per_diem": bool(body.is_per_diem),
                "updated_at": now,
            }, "$setOnInsert": {"team_id": team_id, "code": code, "created_at": now}},
            upsert=True,
        )
        return ser(await db.pay_codes.find_one({"team_id": team_id, "code": code}, {"_id": 0}))

    @api_router.delete("/paycodes/{code}")
    async def delete_paycode(code: str, user: dict = Depends(require_user)):
        require_supervisor(user)
        # Default codes can be edited but not deleted
        if code in {pc["code"] for pc in DEFAULT_PAY_CODES}:
            raise HTTPException(400, "Default pay codes can be edited but not deleted.")
        await db.pay_codes.delete_one({"team_id": user.get("team_id"), "code": code})
        return {"success": True}

    # Per-user base rate (hourly)
    class BaseRateSet(BaseModel):
        user_id: str
        base_rate_hourly: float

    @api_router.post("/paycodes/base-rate")
    async def set_base_rate(body: BaseRateSet, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        target = await db.users.find_one({"user_id": body.user_id, "team_id": team_id}, {"_id": 0})
        if not target:
            raise HTTPException(404, "User not found in your workspace.")
        await db.users.update_one({"user_id": body.user_id}, {"$set": {"base_rate_hourly": float(body.base_rate_hourly), "base_rate_updated_at": now_utc()}})
        return {"success": True, "user_id": body.user_id, "base_rate_hourly": float(body.base_rate_hourly)}

    # Timecard lines
    class TimecardLineCreate(BaseModel):
        work_date: str  # YYYY-MM-DD
        hours: float = 0.0
        description: str
        job_number: str
        pay_code: str
        rig_id: Optional[str] = None
        # for per-diem: `hours` field is reused as "days" (per plan)

    class TimecardLineUpdate(BaseModel):
        work_date: Optional[str] = None
        hours: Optional[float] = None
        description: Optional[str] = None
        job_number: Optional[str] = None
        pay_code: Optional[str] = None
        rig_id: Optional[str] = None

    async def _compute_line_cost(team_id: str, user_doc: dict, pay_code: str, hours: float) -> Dict[str, Any]:
        pc = await db.pay_codes.find_one({"team_id": team_id, "code": pay_code}, {"_id": 0})
        if not pc:
            raise HTTPException(400, f"Unknown pay_code '{pay_code}'. Use GET /api/paycodes.")
        if pc.get("is_per_diem"):
            rate = float(pc.get("flat_rate_per_day") or 0.0)
            total = rate * hours  # 'hours' here means 'days'
            return {"pay_code_label": pc["label"], "rate_used": rate, "multiplier": None, "line_total": round(total, 2)}
        # Flat hourly rate on the pay code overrides base rate
        if pc.get("flat_rate_per_hour") is not None:
            rate = float(pc["flat_rate_per_hour"])
            return {"pay_code_label": pc["label"], "rate_used": rate, "multiplier": None, "line_total": round(rate * hours, 2)}
        # Otherwise: base rate × multiplier
        base = float(user_doc.get("base_rate_hourly") or 0.0)
        mult = float(pc.get("multiplier") or 1.0)
        return {"pay_code_label": pc["label"], "rate_used": base, "multiplier": mult, "line_total": round(base * mult * hours, 2)}

    @api_router.post("/timecards/lines")
    async def create_tc_line(body: TimecardLineCreate, user: dict = Depends(require_user)):
        require_crew(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        await _ensure_paycodes(team_id)
        wd = _parse_date(body.work_date)
        cost = await _compute_line_cost(team_id, user, body.pay_code, float(body.hours))
        line_id = f"tcl_{uuid.uuid4().hex[:12]}"
        now = now_utc()
        doc = {
            "line_id": line_id, "team_id": team_id,
            "user_id": user["user_id"], "user_email": user["email"],
            "user_name": user.get("name") or "",
            "work_date": wd, "hours": float(body.hours),
            "description": body.description.strip()[:500],
            "job_number": body.job_number.strip()[:60],
            "pay_code": body.pay_code,
            "rig_id": body.rig_id,
            **cost,
            "status": "draft",   # draft | submitted | approved_supervisor | approved_payroll | rejected
            "history": [{"action": "created", "by": user["email"], "at": now.isoformat()}],
            "created_at": now, "updated_at": now,
        }
        await db.timecard_lines.insert_one(doc)
        doc.pop("_id", None)
        return ser(doc)

    class TimecardShiftActivity(BaseModel):
        hours: float
        pay_code: str
        description: str

    class TimecardShiftBatch(BaseModel):
        work_date: str
        job_number: str
        rig_id: Optional[str] = None
        activities: List[TimecardShiftActivity]

    @api_router.post("/timecards/shift")
    async def create_tc_shift(body: TimecardShiftBatch, user: dict = Depends(require_user)):
        """One shift = one date + one job #, but multiple activities at different rates
        (shop, field, travel, moving equipment, OT, per-diem day, etc.) in one submission."""
        require_crew(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        if not body.activities:
            raise HTTPException(400, "At least one activity required.")
        await _ensure_paycodes(team_id)
        wd = _parse_date(body.work_date)
        now = now_utc()
        inserted: List[Dict[str, Any]] = []
        for act in body.activities:
            if float(act.hours) <= 0:
                continue
            cost = await _compute_line_cost(team_id, user, act.pay_code, float(act.hours))
            line_id = f"tcl_{uuid.uuid4().hex[:12]}"
            doc = {
                "line_id": line_id, "team_id": team_id,
                "user_id": user["user_id"], "user_email": user["email"],
                "user_name": user.get("name") or "",
                "work_date": wd, "hours": float(act.hours),
                "description": act.description.strip()[:500],
                "job_number": body.job_number.strip()[:60],
                "pay_code": act.pay_code,
                "rig_id": body.rig_id,
                **cost,
                "status": "draft",
                "shift_batch_id": f"shift_{wd.strftime('%Y%m%d')}_{user['user_id']}_{int(now.timestamp())}",
                "history": [{"action": "created", "by": user["email"], "at": now.isoformat()}],
                "created_at": now, "updated_at": now,
            }
            await db.timecard_lines.insert_one(doc)
            doc.pop("_id", None)
            inserted.append(ser(doc))
        if not inserted:
            raise HTTPException(400, "All activities had zero hours.")
        return {"inserted": inserted, "count": len(inserted), "total": sum(d["line_total"] for d in inserted)}

    @api_router.get("/timecards/lines")
    async def list_tc_lines(
        user_id: Optional[str] = None,
        status: Optional[str] = None,
        start: Optional[str] = None,
        end: Optional[str] = None,
        user: dict = Depends(require_user),
    ):
        team_id = user.get("team_id")
        if not team_id:
            return {"lines": []}
        q: Dict[str, Any] = {"team_id": team_id}
        # Access: crew sees own; supervisor+ sees all team
        if not is_supervisor_or_higher(user):
            q["user_id"] = user["user_id"]
        else:
            if user_id:
                q["user_id"] = user_id
        if status: q["status"] = status
        if start or end:
            q["work_date"] = {}
            if start: q["work_date"]["$gte"] = _parse_date(start)
            if end:   q["work_date"]["$lte"] = _parse_date(end)
        docs = await db.timecard_lines.find(q, {"_id": 0}).sort([("work_date", -1), ("created_at", -1)]).to_list(2000)
        return {"lines": [ser(d) for d in docs]}

    @api_router.patch("/timecards/lines/{line_id}")
    async def patch_tc_line(line_id: str, body: TimecardLineUpdate, user: dict = Depends(require_user)):
        require_crew(user)
        line = await db.timecard_lines.find_one({"line_id": line_id, "team_id": user.get("team_id")}, {"_id": 0})
        if not line:
            raise HTTPException(404, "Line not found.")
        is_owner = line["user_id"] == user["user_id"]
        is_sup = is_supervisor_or_higher(user)
        if not (is_owner or is_sup):
            raise HTTPException(403, "Not allowed.")
        # Owners can edit only while in draft/rejected; supervisor can edit until approved_payroll
        if is_owner and line["status"] not in ("draft", "rejected", "submitted"):
            raise HTTPException(400, "Line already approved. Supervisor must edit.")
        if line["status"] == "approved_payroll":
            raise HTTPException(400, "Line locked by payroll approval.")
        update: Dict[str, Any] = {"updated_at": now_utc()}
        new_pay_code = body.pay_code if body.pay_code is not None else line["pay_code"]
        new_hours = float(body.hours) if body.hours is not None else float(line["hours"])
        if body.work_date is not None:   update["work_date"] = _parse_date(body.work_date)
        if body.description is not None: update["description"] = body.description.strip()[:500]
        if body.job_number is not None:  update["job_number"] = body.job_number.strip()[:60]
        if body.rig_id is not None:      update["rig_id"] = body.rig_id or None
        if body.pay_code is not None or body.hours is not None:
            target_user = await db.users.find_one({"user_id": line["user_id"]}, {"_id": 0}) or user
            cost = await _compute_line_cost(user["team_id"], target_user, new_pay_code, new_hours)
            update.update(cost)
            update["pay_code"] = new_pay_code
            update["hours"] = new_hours
        hist = line.get("history", []) + [{"action": "edited", "by": user["email"], "at": now_utc().isoformat()}]
        update["history"] = hist
        await db.timecard_lines.update_one({"line_id": line_id, "team_id": user.get("team_id")}, {"$set": update})
        return ser(await db.timecard_lines.find_one({"line_id": line_id, "team_id": user.get("team_id")}, {"_id": 0}))

    @api_router.delete("/timecards/lines/{line_id}")
    async def delete_tc_line(line_id: str, user: dict = Depends(require_user)):
        require_crew(user)
        line = await db.timecard_lines.find_one({"line_id": line_id, "team_id": user.get("team_id")}, {"_id": 0})
        if not line:
            raise HTTPException(404, "Line not found.")
        is_owner = line["user_id"] == user["user_id"]
        if not (is_owner or is_supervisor_or_higher(user)):
            raise HTTPException(403, "Not allowed.")
        if line["status"] in ("approved_supervisor", "approved_payroll"):
            raise HTTPException(400, "Line locked by approval chain.")
        await db.timecard_lines.delete_one({"line_id": line_id, "team_id": user.get("team_id")})
        return {"success": True}

    class TCBatchAction(BaseModel):
        line_ids: List[str]
        comment: Optional[str] = None

    @api_router.post("/timecards/submit")
    async def submit_timecard(body: TCBatchAction, user: dict = Depends(require_user)):
        require_crew(user)
        team_id = user.get("team_id")
        now = now_utc()
        n = 0
        for lid in body.line_ids:
            res = await db.timecard_lines.update_one(
                {"line_id": lid, "team_id": team_id, "user_id": user["user_id"], "status": {"$in": ["draft", "rejected"]}},
                {"$set": {"status": "submitted", "submitted_at": now, "updated_at": now},
                 "$push": {"history": {"action": "submitted", "by": user["email"], "at": now.isoformat(), "comment": body.comment or ""}}},
            )
            n += res.modified_count
        return {"submitted": n}

    @api_router.post("/timecards/approve-supervisor")
    async def approve_tc_supervisor(body: TCBatchAction, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        now = now_utc()
        n = 0
        for lid in body.line_ids:
            res = await db.timecard_lines.update_one(
                {"line_id": lid, "team_id": team_id, "status": "submitted"},
                {"$set": {"status": "approved_supervisor", "supervisor_approved_by": user["email"], "supervisor_approved_at": now, "updated_at": now},
                 "$push": {"history": {"action": "approved_supervisor", "by": user["email"], "at": now.isoformat(), "comment": body.comment or ""}}},
            )
            n += res.modified_count
        return {"approved": n}

    @api_router.post("/timecards/approve-payroll")
    async def approve_tc_payroll(body: TCBatchAction, user: dict = Depends(require_user)):
        require_management(user)
        team_id = user.get("team_id")
        now = now_utc()
        n = 0
        for lid in body.line_ids:
            res = await db.timecard_lines.update_one(
                {"line_id": lid, "team_id": team_id, "status": "approved_supervisor"},
                {"$set": {"status": "approved_payroll", "payroll_approved_by": user["email"], "payroll_approved_at": now, "updated_at": now},
                 "$push": {"history": {"action": "approved_payroll", "by": user["email"], "at": now.isoformat(), "comment": body.comment or ""}}},
            )
            n += res.modified_count
        return {"approved": n}

    @api_router.post("/timecards/reject")
    async def reject_tc(body: TCBatchAction, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        now = now_utc()
        n = 0
        for lid in body.line_ids:
            res = await db.timecard_lines.update_one(
                {"line_id": lid, "team_id": team_id, "status": {"$in": ["submitted", "approved_supervisor"]}},
                {"$set": {"status": "rejected", "rejected_by": user["email"], "rejected_at": now, "updated_at": now,
                          "rejection_comment": body.comment or ""},
                 "$push": {"history": {"action": "rejected", "by": user["email"], "at": now.isoformat(), "comment": body.comment or ""}}},
            )
            n += res.modified_count
        return {"rejected": n}

    @api_router.get("/timecards/export")
    async def export_timecards(
        start: str, end: str,
        status: Optional[str] = "approved_payroll",
        user: dict = Depends(require_user),
    ):
        require_supervisor(user)
        team_id = user.get("team_id")
        s = _parse_date(start); e = _parse_date(end)
        q: Dict[str, Any] = {"team_id": team_id, "work_date": {"$gte": s, "$lte": e}}
        if status and status != "any":
            q["status"] = status
        lines = await db.timecard_lines.find(q, {"_id": 0}).sort([("user_email", 1), ("work_date", 1)]).to_list(10000)
        # CSV
        out = io.StringIO()
        w = csv.writer(out)
        w.writerow(["user_name", "user_email", "work_date", "job_number", "pay_code", "hours_or_days", "rate_used", "multiplier", "line_total_usd", "description", "rig_id", "status"])
        for ln in lines:
            w.writerow([
                ln.get("user_name") or "", ln.get("user_email") or "",
                (ln["work_date"].isoformat()[:10] if isinstance(ln.get("work_date"), datetime) else ln.get("work_date") or ""),
                ln.get("job_number") or "", ln.get("pay_code") or "",
                ln.get("hours") or 0, ln.get("rate_used") or 0, ln.get("multiplier") or "",
                ln.get("line_total") or 0, (ln.get("description") or "").replace("\n", " "),
                ln.get("rig_id") or "", ln.get("status") or "",
            ])
        return {"csv": out.getvalue(), "row_count": len(lines)}

    # -----------------------------------------------------------------
    # PHASE 2 — DAQ Configs + Listener skeletons (WITS 0 / Modbus / WITSML)
    # -----------------------------------------------------------------
    # Phase 2 SCAFFOLD: stores connection profiles + an in-process "listener"
    # status flag. Real socket/serial listeners get bolted on when field
    # testing starts. The Live Ops page "Connected to unit" button reads
    # this collection to show real status.
    SUPPORTED_PROTOCOLS = {"wits0_tcp", "wits0_serial", "modbus_tcp", "witsml_rest"}

    class DaqConfig(BaseModel):
        name: str
        protocol: str
        host: Optional[str] = None
        port: Optional[int] = None
        serial_port: Optional[str] = None
        baud: Optional[int] = 9600
        witsml_url: Optional[str] = None
        witsml_version: Optional[str] = "1.4.1.1"
        rig_id: Optional[str] = None
        channel_map: Optional[Dict[str, str]] = None
        modbus_unit_id: Optional[int] = 1
        enabled: bool = False
        notes: Optional[str] = None

    @api_router.get("/daq/configs")
    async def list_daq_configs(user: dict = Depends(require_user)):
        require_crew(user)  # guests cannot see DAQ internals
        team_id = user.get("team_id")
        if not team_id:
            return {"configs": []}
        docs = await db.daq_configs.find({"team_id": team_id}, {"_id": 0}).sort("created_at", -1).to_list(100)
        if require_pilot_rig:
            scoped = []
            for config in docs:
                try:
                    check_pilot_rig(user, config.get("rig_id"))
                    scoped.append(config)
                except HTTPException:
                    continue
            docs = scoped
        return {"configs": [ser(d) for d in docs]}

    @api_router.post("/daq/configs")
    async def create_daq_config(body: DaqConfig, user: dict = Depends(require_user)):
        require_supervisor(user)
        check_pilot_rig(user, body.rig_id)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        if body.protocol not in SUPPORTED_PROTOCOLS:
            raise HTTPException(400, f"protocol must be one of {sorted(SUPPORTED_PROTOCOLS)}")
        config_id = f"daq_{uuid.uuid4().hex[:12]}"
        now = now_utc()
        doc = {
            "config_id": config_id, "team_id": team_id,
            **body.model_dump(),
            "status": "idle",             # idle | connecting | connected | error
            "last_sample_at": None,
            "last_error": None,
            "created_by": user["email"], "created_at": now, "updated_at": now,
        }
        await db.daq_configs.insert_one(doc)
        doc.pop("_id", None)
        return ser(doc)

    class DaqConfigPatch(BaseModel):
        name: Optional[str] = None
        host: Optional[str] = None
        port: Optional[int] = None
        serial_port: Optional[str] = None
        baud: Optional[int] = None
        witsml_url: Optional[str] = None
        witsml_version: Optional[str] = None
        rig_id: Optional[str] = None
        channel_map: Optional[Dict[str, str]] = None
        enabled: Optional[bool] = None
        notes: Optional[str] = None

    @api_router.patch("/daq/configs/{config_id}")
    async def patch_daq_config(config_id: str, body: DaqConfigPatch, user: dict = Depends(require_user)):
        require_supervisor(user)
        cfg = await db.daq_configs.find_one({"config_id": config_id, "team_id": user.get("team_id")}, {"_id": 0})
        if not cfg:
            raise HTTPException(404, "Config not found.")
        check_pilot_rig(user, body.rig_id if body.rig_id is not None else cfg.get("rig_id"))
        update = {k: v for k, v in body.model_dump().items() if v is not None}
        update["updated_at"] = now_utc()
        # Toggling enabled flips status to connecting (listener engages on next tick)
        if body.enabled is True and cfg.get("status") != "connected":
            update["status"] = "connecting"
        if body.enabled is False:
            update["status"] = "idle"
        await db.daq_configs.update_one({"config_id": config_id, "team_id": user.get("team_id")}, {"$set": update})
        return ser(await db.daq_configs.find_one({"config_id": config_id, "team_id": user.get("team_id")}, {"_id": 0}))

    @api_router.delete("/daq/configs/{config_id}")
    async def delete_daq_config(config_id: str, user: dict = Depends(require_user)):
        require_supervisor(user)
        cfg = await db.daq_configs.find_one({"config_id": config_id, "team_id": user.get("team_id")}, {"_id": 0})
        if not cfg:
            raise HTTPException(404, "Config not found.")
        check_pilot_rig(user, cfg.get("rig_id"))
        res = await db.daq_configs.delete_one({"config_id": config_id, "team_id": user.get("team_id")})
        if res.deleted_count == 0:
            raise HTTPException(404, "Config not found.")
        return {"success": True}

    # -----------------------------------------------------------------
    # DAQ connection test — supervisor+ validates endpoint before enabling
    # -----------------------------------------------------------------
    class DaqTestBody(BaseModel):
        protocol: str
        rig_id: Optional[str] = None
        host: Optional[str] = None
        port: Optional[int] = None
        witsml_url: Optional[str] = None
        witsml_version: Optional[str] = "2.0"
        channel_map: Optional[Dict[str, str]] = None
        modbus_unit_id: Optional[int] = 1
        timeout_s: Optional[float] = 10.0

    @api_router.post("/daq/test")
    async def test_daq_connection(body: DaqTestBody, user: dict = Depends(require_user)):
        require_supervisor(user)
        check_pilot_rig(user, body.rig_id)
        from daq_listeners import connection_probe
        cfg = body.model_dump()
        if cfg["protocol"] not in SUPPORTED_PROTOCOLS:
            raise HTTPException(400, f"protocol must be one of {sorted(SUPPORTED_PROTOCOLS)}")
        try:
            result = await connection_probe(cfg, timeout_s=cfg.get("timeout_s") or 10.0)
            return result
        except Exception as e:
            raise HTTPException(500, f"Probe failed: {e}")

    class DaqStatusPatch(BaseModel):
        """Called by in-process listener (Phase 2) or health check to flip status."""
        status: str  # idle | connecting | connected | error
        last_error: Optional[str] = None
        last_sample_at: Optional[str] = None

    @api_router.post("/daq/configs/{config_id}/status")
    async def set_daq_status(config_id: str, body: DaqStatusPatch, user: dict = Depends(require_user)):
        require_supervisor(user)
        cfg = await db.daq_configs.find_one({"config_id": config_id, "team_id": user.get("team_id")}, {"_id": 0})
        if not cfg:
            raise HTTPException(404, "Not found.")
        check_pilot_rig(user, cfg.get("rig_id"))
        if body.status not in ("idle", "connecting", "connected", "error"):
            raise HTTPException(400, "invalid status")
        update: Dict[str, Any] = {"status": body.status, "updated_at": now_utc()}
        if body.last_error is not None:
            update["last_error"] = body.last_error
        if body.last_sample_at is not None:
            try:
                update["last_sample_at"] = datetime.fromisoformat(body.last_sample_at.replace("Z", "+00:00"))
            except Exception:
                pass
        await db.daq_configs.update_one({"config_id": config_id, "team_id": user.get("team_id")}, {"$set": update})
        return {"success": True}

    # -----------------------------------------------------------------
    # PHASE 2 — Module 4 scaffold: K_t (stress concentration) per reel
    # -----------------------------------------------------------------
    # Updated fatigue uplift uses: uplift *= K_t (gripper block ovality factor).
    # Default K_t = 1.0 (neutral) until test data lands.
    class KtSet(BaseModel):
        reel_id: str
        k_t: float  # 1.0 .. 2.0 typical

    @api_router.post("/fatigue/kt")
    async def set_kt(body: KtSet, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        reel = await db.reels.find_one({"reel_id": body.reel_id, "team_id": team_id}, {"_id": 0})
        if not reel:
            raise HTTPException(404, "Reel not found.")
        if not (0.5 <= body.k_t <= 3.0):
            raise HTTPException(400, "k_t must be between 0.5 and 3.0")
        await db.reels.update_one({"reel_id": body.reel_id, "team_id": user.get("team_id")}, {"$set": {"k_t": body.k_t, "kt_updated_at": now_utc()}})
        return {"success": True, "reel_id": body.reel_id, "k_t": body.k_t}

    # -----------------------------------------------------------------
    # PHASE 2 — Engineering Audit Dossier (default outline, HTML/markdown)
    # -----------------------------------------------------------------
    @api_router.get("/dossier")
    async def generate_dossier(
        start: Optional[str] = None,
        end: Optional[str] = None,
        user: dict = Depends(require_user),
    ):
        require_crew(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        # Window: default = last 24 h
        now = now_utc()
        try:
            start_dt = datetime.fromisoformat(start) if start else now - timedelta(hours=24)
            end_dt = datetime.fromisoformat(end) if end else now
        except Exception:
            raise HTTPException(400, "Invalid start/end ISO date.")

        active_reel = await db.reels.find_one({"team_id": team_id, "is_active": True}, {"_id": 0})
        samples = await db.liveops_samples.find(
            {"team_id": team_id, "created_at": {"$gte": start_dt, "$lte": end_dt}},
            {"_id": 0}
        ).sort("created_at", 1).to_list(2000)
        treatments = await db.treatments.find({"team_id": team_id}, {"_id": 0}).sort("started_at", -1).limit(5).to_list(5)
        tc_lines = await db.timecard_lines.find(
            {"team_id": team_id, "work_date": {"$gte": start_dt, "$lte": end_dt}},
            {"_id": 0, "user_name": 1, "hours": 1, "pay_code_label": 1, "job_number": 1, "description": 1}
        ).limit(200).to_list(200)
        fatigue = await db.reel_fatigue.find_one({"reel_id": (active_reel or {}).get("reel_id")}, {"_id": 0}) if active_reel else None

        # Compute sparkline summaries
        def sparkline(series_key: str):
            vals = [s.get(series_key) for s in samples if isinstance(s.get(series_key), (int, float))]
            if not vals:
                return {"min": None, "max": None, "avg": None, "count": 0}
            return {"min": min(vals), "max": max(vals), "avg": sum(vals) / len(vals), "count": len(vals)}

        # Alerts: any sample that would push VM past 0.80 at active reel
        alerts: List[Dict[str, Any]] = []
        if active_reel and active_reel.get("intervals"):
            seg = active_reel["intervals"][0]
            smys = seg.get("smys_psi", 90000)
            safe = 0.8 * smys
            r_m = ((seg["od_in"] - seg["wt_in"]) / 2.0)
            area = math.pi * ((seg["od_in"] / 2) ** 2 - ((seg["od_in"] - 2 * seg["wt_in"]) / 2) ** 2)
            for s in samples:
                dp = (s.get("p_internal_psi") or 0) - (s.get("p_external_psi") or 0)
                F = s.get("axial_force_lbf") or 0
                sh = dp * r_m / max(seg["wt_in"], 1e-6)
                sa = F / max(area, 1e-6)
                vm = math.sqrt(sh * sh - sh * sa + sa * sa)
                if vm >= safe:
                    alerts.append({"ts": s.get("created_at").isoformat() if isinstance(s.get("created_at"), datetime) else s.get("created_at"),
                                   "vm": round(vm, 0), "pct_of_safe": round(vm / safe * 100, 1)})

        dossier = {
            "team_id": team_id,
            "generated_at": now.isoformat(),
            "generated_by": user["email"],
            "window": {"start": start_dt.isoformat(), "end": end_dt.isoformat()},
            "job_header": {
                "crew_lead": user.get("name") or user.get("email"),
                "active_reel": ser(active_reel) if active_reel else None,
                "fatigue_worst": max(fatigue.get("damage") or [0]) if fatigue else 0.0,
                "fatigue_spacing_ft": (fatigue or {}).get("spacing_ft", 100),
            },
            "pump_schedule": [{"treatment": t.get("name"), "started_at": t.get("started_at").isoformat() if isinstance(t.get("started_at"), datetime) else t.get("started_at"), "entries": t.get("entry_count", 0)} for t in treatments],
            "recorded_channels": {
                "weight_lb": sparkline("weight_lb"),
                "p_internal_psi": sparkline("p_internal_psi"),
                "p_external_psi": sparkline("p_external_psi"),
                "traction_pressure_psi": sparkline("traction_pressure_psi"),
                "axial_force_lbf": sparkline("axial_force_lbf"),
                "depth_ft": sparkline("depth_ft"),
            },
            "vm_alerts": alerts[:50],
            "vm_alert_count": len(alerts),
            "fatigue_delta": {
                "worst_damage_now": max((fatigue or {}).get("damage") or [0]) if fatigue else 0.0,
                "node_count": ((fatigue or {}).get("damage") or []).__len__(),
            },
            "crew_hours": [{
                "user_name": ln.get("user_name"),
                "pay_code": ln.get("pay_code_label"),
                "hours": ln.get("hours"),
                "job_number": ln.get("job_number"),
                "description": ln.get("description"),
            } for ln in tc_lines],
            "crew_signatures": [],  # populated client-side at print time
            "sample_count": len(samples),
        }
        return dossier

    # -----------------------------------------------------------------
    # PHASE 2 — Guest Share Links (7-day read-only URL to Live Ops)
    # -----------------------------------------------------------------
    import secrets as _secrets

    class ShareLinkCreate(BaseModel):
        label: Optional[str] = None
        days: int = 7                              # legacy; kept for compat
        ttl_hours: Optional[int] = None            # overrides `days` when provided; 0 = never expires
        scope: Optional[str] = "live-ops"          # which page: live-ops | stress | fatigue | wellbore | reels | treatment | job
        mode: Optional[str] = "readonly"           # readonly | training (training adds AI panel on shared page)
        target_id: Optional[str] = None            # e.g. reel_id or job_id when the scope needs one
        rig_id: Optional[str] = Field(None, max_length=64)
        reel_id: Optional[str] = Field(None, max_length=64)
        survey_id: Optional[str] = Field(None, max_length=64)

    ALLOWED_SCOPES = {"live-ops", "stress", "fatigue", "wellbore", "reels", "treatment", "job", "all"}
    ALLOWED_MODES = {"readonly", "training"}

    @api_router.post("/share-links")
    async def create_share_link(body: ShareLinkCreate, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        scope = (body.scope or "live-ops").lower()
        if scope not in ALLOWED_SCOPES:
            raise HTTPException(400, f"scope must be one of {ALLOWED_SCOPES}")
        mode = (body.mode or "readonly").lower()
        if mode not in ALLOWED_MODES:
            raise HTTPException(400, f"mode must be one of {ALLOWED_MODES}")
        # TTL: ttl_hours precedes days. ttl_hours=0 => never expires.
        ttl_hours = body.ttl_hours
        if ttl_hours is None:
            ttl_hours = max(1, min(int(body.days or 7), 30)) * 24
        else:
            ttl_hours = max(0, min(int(ttl_hours), 24 * 365))  # cap at 1 year
        token = _secrets.token_urlsafe(32)
        link_id = f"share_{uuid.uuid4().hex[:12]}"
        now = now_utc()
        expires_at = None if ttl_hours == 0 else (now + timedelta(hours=ttl_hours))
        doc = {
            "link_id": link_id, "team_id": team_id, "token": token,
            "label": (body.label or "Client view").strip()[:80],
            "scope": scope, "mode": mode, "target_id": (body.target_id or None),
            "rig_id": (body.rig_id or None), "reel_id": (body.reel_id or None),
            "survey_id": (body.survey_id or None),
            "ttl_hours": ttl_hours,
            "created_by": user["email"], "created_at": now,
            "expires_at": expires_at, "revoked": False,
            "last_used_at": None, "use_count": 0,
        }
        await db.share_links.insert_one(doc)
        doc.pop("_id", None)
        return ser({**doc, "share_url_path": f"/share/{token}"})

    @api_router.get("/share-links")
    async def list_share_links(user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        if not team_id:
            return {"links": []}
        docs = await db.share_links.find({"team_id": team_id}, {"_id": 0}).sort("created_at", -1).to_list(100)
        now = now_utc()
        out = []
        for d in docs:
            exp = d.get("expires_at")
            if isinstance(exp, datetime) and exp.tzinfo is None:
                exp = exp.replace(tzinfo=timezone.utc)
            d["is_expired"] = bool(isinstance(exp, datetime) and exp < now)
            d["share_url_path"] = f"/share/{d['token']}"
            out.append(ser(d))
        return {"links": out}

    @api_router.delete("/share-links/{link_id}")
    async def revoke_share_link(link_id: str, user: dict = Depends(require_user)):
        require_supervisor(user)
        res = await db.share_links.update_one(
            {"link_id": link_id, "team_id": user.get("team_id")},
            {"$set": {"revoked": True, "revoked_at": now_utc(), "revoked_by": user["email"]}},
        )
        if res.matched_count == 0:
            raise HTTPException(404, "Not found.")
        return {"success": True}

    # -----------------------------------------------------------------
    # PHASE 2 — Playback Annotations (manual + rig-computer sourced)
    # Timestamped notes on the Live Ops timeline, visible in playback,
    # exported in CSV/LAS. Rig-computer rules (threshold-driven) write
    # to the same collection via /liveops/annotations/ingest. The
    # ingest pathway is the hand-off point for real WITS 0 / Modbus
    # listeners (Phase 2) and currently accepts jobs from the browser
    # simulator or any trusted feeder.
    # -----------------------------------------------------------------
    SEVERITIES = ("info", "warn", "critical")

    class AnnotationCreate(BaseModel):
        timestamp_ms: int                      # unix epoch ms of the sample this note refers to
        note: str
        severity: str = "info"                 # info | warn | critical
        depth_ft: Optional[float] = None       # snapshot of depth at drop time (optional)
        channel: Optional[str] = None          # e.g. "pressure_psi", "weight_lb" — if attached to one series
        value: Optional[float] = None          # snapshotted channel value

    class AnnotationIngestItem(BaseModel):
        timestamp_ms: int
        note: str
        severity: str = "warn"
        rule_id: Optional[str] = None          # which threshold rule fired
        channel: Optional[str] = None
        value: Optional[float] = None
        depth_ft: Optional[float] = None

    class AnnotationIngest(BaseModel):
        items: List[AnnotationIngestItem]
        source: str = "rig_computer"           # 'rig_computer' | 'daq_rule' | 'wits0' | 'modbus' | 'witsml'

    class AnnotationUpdate(BaseModel):
        note: Optional[str] = None
        severity: Optional[str] = None

    def _ser_annot(d: dict) -> dict:
        return ser(d)

    @api_router.post("/liveops/annotations")
    async def create_annotation(body: AnnotationCreate, user: dict = Depends(require_user)):
        """Supervisor-or-higher drops a timestamped note on the playback timeline."""
        require_supervisor(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        sev = (body.severity or "info").lower()
        if sev not in SEVERITIES:
            raise HTTPException(400, f"severity must be one of {SEVERITIES}")
        note = (body.note or "").strip()
        if not note:
            raise HTTPException(400, "note required")
        annot_id = f"annot_{uuid.uuid4().hex[:12]}"
        doc = {
            "annot_id": annot_id,
            "team_id": team_id,
            "timestamp_ms": int(body.timestamp_ms),
            "note": note[:500],
            "severity": sev,
            "depth_ft": body.depth_ft,
            "channel": body.channel,
            "value": body.value,
            "author_user_id": user["user_id"],
            "author_name": user.get("name") or user.get("email"),
            "author_email": user.get("email"),
            "source": "manual",
            "rule_id": None,
            "created_at": now_utc(),
        }
        await db.playback_annotations.insert_one(doc)
        doc.pop("_id", None)
        return _ser_annot(doc)

    @api_router.post("/liveops/annotations/ingest")
    async def ingest_annotations(body: AnnotationIngest, user: dict = Depends(require_user)):
        """
        Rig-computer / DAQ ingest pathway. Accepts a batch of auto-generated
        notes (e.g. "pressure spike at 9120 psi — exceeded 9000 psi hard cap").
        Any crew+ user may call this (the rig computer runs under a team session).
        Phase 2 hand-off: real WITS 0 / Modbus / WITSML listeners will POST
        here after evaluating threshold rules (see /liveops/annotations/rules).
        """
        require_crew(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        src = (body.source or "rig_computer").lower()
        if src not in ("rig_computer", "daq_rule", "wits0", "modbus", "witsml", "simulated"):
            src = "rig_computer"
        now = now_utc()
        docs = []
        for it in body.items:
            sev = (it.severity or "warn").lower()
            if sev not in SEVERITIES:
                sev = "warn"
            note = (it.note or "").strip()
            if not note:
                continue
            docs.append({
                "annot_id": f"annot_{uuid.uuid4().hex[:12]}",
                "team_id": team_id,
                "timestamp_ms": int(it.timestamp_ms),
                "note": note[:500],
                "severity": sev,
                "depth_ft": it.depth_ft,
                "channel": it.channel,
                "value": it.value,
                "author_user_id": f"rig_{src}",
                "author_name": f"Rig Computer · {src}",
                "author_email": None,
                "source": src,
                "rule_id": it.rule_id,
                "created_at": now,
            })
        if not docs:
            return {"inserted": 0, "items": []}
        await db.playback_annotations.insert_many(docs)
        for d in docs:
            d.pop("_id", None)
        return {"inserted": len(docs), "items": [_ser_annot(d) for d in docs]}

    @api_router.get("/liveops/annotations")
    async def list_annotations(
        from_ms: Optional[int] = None,
        to_ms: Optional[int] = None,
        limit: int = 500,
        user: dict = Depends(require_user),
    ):
        """List annotations for the user's team within an optional time window."""
        team_id = user.get("team_id")
        if not team_id:
            return {"annotations": []}
        q: Dict[str, Any] = {"team_id": team_id}
        if from_ms is not None or to_ms is not None:
            rng: Dict[str, Any] = {}
            if from_ms is not None: rng["$gte"] = int(from_ms)
            if to_ms is not None: rng["$lte"] = int(to_ms)
            q["timestamp_ms"] = rng
        docs = await db.playback_annotations.find(q, {"_id": 0}).sort("timestamp_ms", 1).limit(min(limit, 2000)).to_list(min(limit, 2000))
        return {"annotations": [_ser_annot(d) for d in docs]}

    @api_router.patch("/liveops/annotations/{annot_id}")
    async def update_annotation(annot_id: str, body: AnnotationUpdate, user: dict = Depends(require_user)):
        """Author or management can edit a manual annotation. Rig-sourced notes are immutable."""
        require_crew(user)
        existing = await db.playback_annotations.find_one({"annot_id": annot_id, "team_id": user.get("team_id")}, {"_id": 0})
        if not existing:
            raise HTTPException(404, "Not found.")
        if existing.get("source") != "manual":
            raise HTTPException(403, "Rig-sourced annotations cannot be edited.")
        if existing.get("author_user_id") != user["user_id"] and not is_management(user):
            raise HTTPException(403, "Only the author or management can edit this note.")
        update: Dict[str, Any] = {}
        if body.note is not None:
            note = body.note.strip()
            if not note:
                raise HTTPException(400, "note cannot be empty")
            update["note"] = note[:500]
        if body.severity is not None:
            sev = body.severity.lower()
            if sev not in SEVERITIES:
                raise HTTPException(400, f"severity must be one of {SEVERITIES}")
            update["severity"] = sev
        if not update:
            return _ser_annot(existing)
        update["updated_at"] = now_utc()
        await db.playback_annotations.update_one({"annot_id": annot_id}, {"$set": update})
        merged = {**existing, **update}
        return _ser_annot(merged)

    @api_router.delete("/liveops/annotations/{annot_id}")
    async def delete_annotation(annot_id: str, user: dict = Depends(require_user)):
        require_crew(user)
        existing = await db.playback_annotations.find_one({"annot_id": annot_id, "team_id": user.get("team_id")}, {"_id": 0})
        if not existing:
            raise HTTPException(404, "Not found.")
        # Author can delete their own manual note; management can delete any note on their team.
        if existing.get("source") == "manual":
            if existing.get("author_user_id") != user["user_id"] and not is_management(user):
                raise HTTPException(403, "Only the author or management can delete.")
        else:
            if not is_management(user):
                raise HTTPException(403, "Only management can delete rig-sourced annotations.")
        await db.playback_annotations.delete_one({"annot_id": annot_id})
        return {"success": True}

    # ---- Rig-computer threshold rules (Phase 2 pathway) ----
    # These are the user-tunable triggers the rig computer / DAQ listener
    # evaluates in real time against each incoming WITS 0 / Modbus sample.
    # Shipping defaults are safe — users approve / tune them before testing
    # with real company data.
    DEFAULT_RULES = [
        {"rule_id": "p_hard_cap",    "channel": "p_internal_psi",       "op": ">",  "threshold": 9000,  "severity": "critical", "note": "Pressure hard cap breached"},
        {"rule_id": "p_warn",        "channel": "p_internal_psi",       "op": ">",  "threshold": 7500,  "severity": "warn",     "note": "Pressure warning threshold"},
        {"rule_id": "w_overpull",    "channel": "weight_lb",            "op": ">",  "threshold": 27000, "severity": "critical", "note": "Overpull — approaching string yield"},
        {"rule_id": "w_slack",       "channel": "weight_lb",            "op": "<",  "threshold": 1500,  "severity": "warn",     "note": "Low weight — possible slack / stuck"},
        {"rule_id": "traction_hi",   "channel": "traction_pressure_psi","op": ">",  "threshold": 1800,  "severity": "warn",     "note": "Injector traction pressure high"},
    ]

    @api_router.get("/liveops/annotations/rules")
    async def list_annotation_rules(user: dict = Depends(require_user)):
        team_id = user.get("team_id")
        if not team_id:
            return {"rules": DEFAULT_RULES, "defaults": True}
        docs = await db.rig_annotation_rules.find({"team_id": team_id}, {"_id": 0}).to_list(100)
        if not docs:
            return {"rules": DEFAULT_RULES, "defaults": True}
        return {"rules": [ser(d) for d in docs], "defaults": False}

    class RuleUpsert(BaseModel):
        rule_id: str
        channel: str
        op: str                         # '>' or '<'
        threshold: float
        severity: str = "warn"
        note: str
        enabled: bool = True

    @api_router.put("/liveops/annotations/rules")
    async def upsert_annotation_rules(rules: List[RuleUpsert], user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        await db.rig_annotation_rules.delete_many({"team_id": team_id})
        payload = []
        for r in rules:
            if r.op not in (">", "<"):
                raise HTTPException(400, "op must be '>' or '<'")
            if r.severity not in SEVERITIES:
                raise HTTPException(400, f"severity must be one of {SEVERITIES}")
            payload.append({
                **r.model_dump(),
                "team_id": team_id,
                "updated_by": user["email"],
                "updated_at": now_utc(),
            })
        if payload:
            await db.rig_annotation_rules.insert_many(payload)
        return {"saved": len(payload)}

    # -----------------------------------------------------------------
    # PHASE 2 — Admin Rig Rename (per-team labels for RIG1..RIG25 + YARD)
    # Any authenticated user can read labels (needed to render the rig
    # selector dropdown). Only management can write.
    # -----------------------------------------------------------------
    class RigLabelsUpdate(BaseModel):
        labels: Dict[str, str]  # { "RIG1": "North Pad Unit", ... }

    @api_router.get("/rigs/labels")
    async def get_rig_labels(user: dict = Depends(require_user)):
        team_id = user.get("team_id")
        if not team_id:
            return {"labels": {}}
        docs = await db.rig_labels.find({"team_id": team_id}, {"_id": 0}).to_list(50)
        return {"labels": {d["rig_id"]: d["label"] for d in docs if d.get("label")}}

    @api_router.put("/rigs/labels")
    async def put_rig_labels(body: RigLabelsUpdate, user: dict = Depends(require_user)):
        require_management(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        allowed = set([f"RIG{i}" for i in range(1, 26)]) | {"YARD"} | {
            f"CT-UNIT-{i:02d}" for i in range(1, 5)
        }
        now = now_utc()
        saved = 0
        for rig_id, label in body.labels.items():
            if rig_id not in allowed:
                continue
            label_clean = (label or "").strip()[:60]
            if label_clean:
                await db.rig_labels.update_one(
                    {"team_id": team_id, "rig_id": rig_id},
                    {"$set": {"team_id": team_id, "rig_id": rig_id, "label": label_clean,
                              "updated_by": user["email"], "updated_at": now}},
                    upsert=True,
                )
                saved += 1
            else:
                # Empty string = reset to default (delete override)
                await db.rig_labels.delete_one({"team_id": team_id, "rig_id": rig_id})
        return {"saved": saved}

    # -----------------------------------------------------------------
    # PHASE 2 — Rig Fleet Status (Running / Standby / Down / Yard)
    # Supervisor+ can set a per-rig status so management sees fleet state
    # at a glance in the rig dropdown. Any authenticated user can read.
    # -----------------------------------------------------------------
    ALLOWED_RIG_STATUSES = ("running", "standby", "down", "yard")

    class RigStatusItem(BaseModel):
        status: str                          # 'running' | 'standby' | 'down' | 'yard'
        note: Optional[str] = None           # optional short reason (down reason, standby waiting on …)

    class RigStatusUpdate(BaseModel):
        statuses: Dict[str, RigStatusItem]   # { "RIG1": {status: "running", note: ""}, ... }

    @api_router.get("/rigs/status")
    async def get_rig_status(user: dict = Depends(require_user)):
        team_id = user.get("team_id")
        if not team_id:
            return {"statuses": {}}
        docs = await db.rig_status.find({"team_id": team_id}, {"_id": 0}).to_list(50)
        out = {}
        for d in docs:
            rig_id = d.get("rig_id")
            if not rig_id:
                continue
            if require_pilot_rig:
                try:
                    check_pilot_rig(user, rig_id)
                except HTTPException:
                    continue
            out[rig_id] = {
                "status": d.get("status") or "yard",
                "note": d.get("note"),
                "updated_by": d.get("updated_by"),
                "updated_at": d.get("updated_at").isoformat() if isinstance(d.get("updated_at"), datetime) else d.get("updated_at"),
            }
        return {"statuses": out}

    @api_router.put("/rigs/status")
    async def put_rig_status(body: RigStatusUpdate, user: dict = Depends(require_user)):
        require_supervisor(user)
        team_id = user.get("team_id")
        if not team_id:
            raise HTTPException(400, "No team.")
        allowed_rigs = set([f"RIG{i}" for i in range(1, 26)]) | {"YARD"} | {
            f"CT-UNIT-{i:02d}" for i in range(1, 5)
        }
        now = now_utc()
        saved = 0
        for rig_id, item in body.statuses.items():
            check_pilot_rig(user, rig_id)
            if rig_id not in allowed_rigs:
                continue
            st = (item.status or "").lower()
            if st not in ALLOWED_RIG_STATUSES:
                continue
            await db.rig_status.update_one(
                {"team_id": team_id, "rig_id": rig_id},
                {"$set": {
                    "team_id": team_id, "rig_id": rig_id,
                    "status": st,
                    "note": (item.note or "").strip()[:120] or None,
                    "updated_by": user["email"], "updated_at": now,
                }},
                upsert=True,
            )
            saved += 1
        return {"saved": saved}

    # PUBLIC — no auth required. Validates share token, creates a guest session, sets cookie.
    @api_router.get("/share/{token}")
    async def redeem_share_link(token: str, response: Response):
        link = await db.share_links.find_one({"token": token}, {"_id": 0})
        if not link:
            raise HTTPException(404, "Invalid or expired link.")
        if link.get("revoked"):
            raise HTTPException(403, "This share link has been revoked.")
        exp = link.get("expires_at")
        if isinstance(exp, datetime) and exp.tzinfo is None:
            exp = exp.replace(tzinfo=timezone.utc)
        now = now_utc()
        if isinstance(exp, datetime) and exp < now:
            raise HTTPException(403, "This share link has expired.")

        guest_user_id = f"shareguest_{link['link_id']}"
        await db.users.update_one(
            {"user_id": guest_user_id},
            {"$set": {
                "user_id": guest_user_id,
                "email": f"guest+{link['link_id']}@share.local",
                "name": link.get("label") or "Client Guest",
                "role": "guest",
                "team_id": link["team_id"],
                "subscription_status": "active",
                "last_login": now,
            }},
            upsert=True,
        )
        session_token = _secrets.token_urlsafe(48)
        await db.user_sessions.insert_one({
            "session_token": session_token,
            "user_id": guest_user_id,
            "created_at": now,
            "expires_at": min(exp, now + timedelta(days=7)) if isinstance(exp, datetime) else (now + timedelta(days=7)),
            "share_link_id": link["link_id"],
        })
        await db.share_links.update_one(
            {"link_id": link["link_id"]},
            {"$inc": {"use_count": 1}, "$set": {"last_used_at": now}},
        )
        response.set_cookie(
            key="session_token", value=session_token, httponly=True,
            samesite="none", secure=True, path="/",
            max_age=7 * 24 * 3600,
        )
        # Route the shared viewer to the correct tool, with training-mode flag
        scope = (link.get("scope") or "live-ops").lower()
        mode = (link.get("mode") or "readonly").lower()
        from urllib.parse import urlencode
        share_query = {"scope": scope}
        if link.get("target_id"):
            share_query["target_id"] = str(link["target_id"])
        for key in ("rig_id", "reel_id", "survey_id"):
            if link.get(key):
                share_query[key] = str(link[key])
        redirect = f"/shared-cockpit?{urlencode(share_query)}"
        if mode == "training":
            share_query["training"] = "1"
            redirect = f"/shared-cockpit?{urlencode(share_query)}"
        return {
            "success": True, "redirect": redirect,
            "scope": scope, "mode": mode, "target_id": link.get("target_id"),
            "rig_id": link.get("rig_id"), "reel_id": link.get("reel_id"),
            "survey_id": link.get("survey_id"),
            "label": link.get("label"), "team_id": link["team_id"],
        }

    return api_router
