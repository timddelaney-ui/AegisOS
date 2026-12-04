"""HTTP tests for /ct-fatigue: setup gate, CSV import with QC acknowledgement, duplicate blocking, data origins,
undo, cuts, setup locks, saved mappings, guest share scope and reel deletion."""
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi import FastAPI, Header, HTTPException
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from phase1_modules import register_phase1
from routes import ct_fatigue

SAMPLE = Path(__file__).resolve().parents[2] / "docs" / "samples" / "synthetic_ct_job.csv"
TAPER = {"total_length_ft": 10000, "intervals": [
    {"start_md_ft": 0, "end_md_ft": 6000, "od_in": 1.75, "wt_in": 0.175, "grade": "CT-90"},
    {"start_md_ft": 6000, "end_md_ft": 10000, "od_in": 1.75, "wt_in": 0.156, "grade": "CT-90"}]}
COFFIN = {"model_id": "coffin_manson_plastic",
          "params": {"fatigue_ductility_coefficient": 0.5, "fatigue_ductility_exponent": -0.6,
                     "coefficient_source": "unit-test values only"}}
SETUP = {"section_length_ft": 10, "reel_core_diameter_in": 96, "wraps_per_layer": 20, "gooseneck_radius_in": 72,
         "gooseneck_arc_deg": 90, "ref_to_gooseneck_ft": 20, "gooseneck_to_reel_ft": 40,
         "youngs_modulus_psi": 29.0e6, "reversal_deadband_ft": 1, "fatigue_model": COFFIN, "taper": TAPER}


def H(user):
    return {"x-user": user}


@pytest.fixture
def api():
    team = {"team_id": "team_one"}
    users = {
        "crew": {"user_id": "crew", "email": "crew@example.test", "role": "crew", **team},
        "sup": {"user_id": "sup", "email": "sup@example.test", "role": "field_manager", **team},
        "boss": {"user_id": "boss", "email": "boss@example.test", "role": "ops_manager", **team},
        "rival": {"user_id": "rival", "email": "rival@example.test", "role": "field_manager", "team_id": "team_two"},
        "guest": {"user_id": "guest", "email": "guest@example.test", "role": "guest", **team,
                  "_share_context": {"scope": "plugs"}},
    }

    async def require_user(x_user: str = Header(default="crew")):
        if x_user not in users:
            raise HTTPException(401, "Not authenticated")
        return users[x_user]

    db = AsyncMongoMockClient().ctfatigue
    app = FastAPI()
    register_phase1(app, db, require_user, require_user, lambda user: False)
    app.include_router(ct_fatigue.build_router(require_user=require_user, db=db))
    with TestClient(app) as client:
        yield client, users


def make_reel(client, *, sandbox=False, length=10000.0):
    r = client.post("/reels", headers=H("sup"), json={
        "name": "Sandbox reel" if sandbox else "Reel 7", "total_length_ft": length, "sandbox": sandbox,
        "intervals": [{"start_md_ft": 0, "end_md_ft": length, "od_in": 1.75, "wt_in": 0.175}]})
    assert r.status_code == 200, r.text
    return r.json()["reel_id"]


def put_setup(client, reel_id, user="sup", **over):
    return client.put(f"/ct-fatigue/reels/{reel_id}/setup", headers=H(user), json={**SETUP, **over})


def ready_reel(client, **kw):
    reel_id = make_reel(client, **kw)
    r = put_setup(client, reel_id)
    assert r.status_code == 200, r.text
    return reel_id


def trip_csv(start="2024-02-01T00:00:00", max_depth=3000, step=10, dt=5, depth_offset=0.0, comments=()):
    """A clean RIH/POOH trip: no gaps, spikes, duplicates or missing values."""
    depths = list(range(0, max_depth + 1, step)) + list(range(max_depth - step, -1, -step))
    t0 = datetime.fromisoformat(start).replace(tzinfo=timezone.utc)
    lines = [f"# {c}" for c in comments] + ["Time,Depth (ft),Circ Press (psi),WHP (psi)"]
    for i, d in enumerate(depths):
        ts = (t0 + timedelta(seconds=i * dt)).strftime("%Y-%m-%dT%H:%M:%SZ")
        lines.append(f"{ts},{d + depth_offset},{1500 + d * 0.1:.1f},200")
    return ("\n".join(lines) + "\n").encode()


def inspect(client, raw, user="crew"):
    r = client.post("/ct-fatigue/import/inspect", headers=H(user), files={"file": ("job.csv", raw, "text/csv")})
    assert r.status_code == 200, r.text
    return r.json()


def form(raw, reel_id=None, mapping=None, **fields):
    data = {"mapping": json.dumps(mapping), **{k: str(v).lower() if isinstance(v, bool) else str(v)
                                               for k, v in fields.items() if v is not None}}
    if reel_id:
        data["reel_id"] = reel_id
    return {"files": {"file": ("job.csv", raw, "text/csv")}, "data": data}


def commit(client, reel_id, raw, *, user="crew", name="Job", bha=0, ack=True, mapping=None, **fields):
    mapping = mapping or inspect(client, raw)["suggested"]
    return client.post("/ct-fatigue/import/commit", headers=H(user),
                       **form(raw, reel_id, mapping, job_name=name, bha_length_ft=bha, acknowledge_qc=ack, **fields))


def damage(client, reel_id, user="crew", **params):
    r = client.get(f"/ct-fatigue/reels/{reel_id}/damage", headers=H(user), params=params)
    assert r.status_code == 200, r.text
    return r.json()


def test_setup_is_required_and_never_defaults_the_pipe(api):
    client, _ = api
    reel_id = make_reel(client)
    state = client.get(f"/ct-fatigue/reels/{reel_id}", headers=H("crew")).json()
    assert state["setup_complete"] is False and state["validation_status"] == "UNVALIDATED"
    raw = trip_csv()
    mapping = inspect(client, raw)["suggested"]
    prev = client.post("/ct-fatigue/import/preview", headers=H("crew"),
                       **form(raw, reel_id, mapping, bha_length_ft=0)).json()
    assert prev["can_commit"] is False and prev["dry_run"] is None and prev["setup_problems"]
    r = commit(client, reel_id, raw)
    assert r.status_code == 422 and "String setup" in r.json()["detail"]["message"]

    no_taper = {k: v for k, v in SETUP.items() if k != "taper"}
    r = client.put(f"/ct-fatigue/reels/{reel_id}/setup", headers=H("sup"), json=no_taper)
    assert r.status_code == 422 and r.json()["detail"]["requires"] == "taper"
    r = put_setup(client, reel_id, gooseneck_radius_in=None,
                  fatigue_model={"model_id": "coffin_manson_plastic", "params": {}})
    problems = " | ".join(r.json()["detail"]["problems"])
    assert r.status_code == 422
    assert "gooseneck_radius_in" in problems and "coefficient_source is required" in problems
    assert "fatigue_ductility_coefficient is required" in problems
    r = put_setup(client, reel_id, taper={"total_length_ft": 10000, "intervals": [
        {"start_md_ft": 0, "end_md_ft": 10000, "od_in": 1.75, "wt_in": 0.175, "grade": "MYSTERY"}]})
    assert r.status_code == 422 and "unknown grade" in " ".join(r.json()["detail"]["problems"])
    assert put_setup(client, reel_id, user="crew").status_code == 403

    r = put_setup(client, reel_id)
    assert r.status_code == 200, r.text
    state = r.json()
    assert state["setup_complete"] is True and state["setup"]["revision"] == 1
    assert [iv["grade"] for iv in state["reel"]["intervals"]] == ["CT-90", "CT-90"]
    assert state["warnings"] == ["Pressure effect NOT modeled: no pressure derating configured."]
    assert client.put(f"/ct-fatigue/reels/{reel_id}/setup", headers=H("sup"), json=no_taper).status_code == 200
    models = client.get("/ct-fatigue/models", headers=H("crew")).json()
    assert {m["model_id"] for m in models["models"]} >= {"coffin_manson_plastic", "strain_life_total", "tabulated"}
    assert all(m["default_coefficients"] is None for m in models["models"])


def test_synthetic_file_is_simulated_and_never_enters_a_real_reel(api):
    client, _ = api
    real = ready_reel(client)
    sandbox = ready_reel(client, sandbox=True)
    raw = SAMPLE.read_bytes()
    info = inspect(client, raw)
    assert info["origin_forced"] == "simulated" and info["already_imported"] is None
    prev = client.post("/ct-fatigue/import/preview", headers=H("crew"),
                       **form(raw, real, info["suggested"], bha_length_ft=30, origin="imported")).json()
    assert prev["origin"] == "simulated" and prev["can_commit"] is False
    assert any("real reel" in b for b in prev["blocking"])
    r = commit(client, real, raw, origin="imported", bha=30)
    assert r.status_code == 400 and "real reel" in r.json()["detail"]["message"]

    prev = client.post("/ct-fatigue/import/preview", headers=H("crew"),
                       **form(raw, sandbox, info["suggested"], bha_length_ft=30)).json()
    assert prev["can_commit"] is True and prev["qc"]["flag_total"] == 14
    dry = prev["dry_run"]
    assert dry["events"] > 1000 and len(dry["section_damage"]) == 1000
    assert max(dry["cumulative_after"]) == pytest.approx(max(dry["section_damage"]))

    r = commit(client, sandbox, raw, bha=30, ack=False)
    assert r.status_code == 409 and r.json()["detail"]["requires"] == "acknowledge_qc"
    r = commit(client, sandbox, raw, bha=30, name="Synthetic job", save_mapping_as="Synthetic DAQ")
    assert r.status_code == 200, r.text
    job = r.json()["job"]
    assert job["origin"] == "simulated" and job["source"]["origin_forced"] is True
    assert job["validation_status"] == "UNVALIDATED" and job["event_count"] == dry["events"]
    d = damage(client, sandbox)
    assert max(d["by_origin"]["simulated"]) == pytest.approx(max(dry["section_damage"]))
    assert max(d["by_origin"]["imported"]) == 0 and max(d["by_origin"]["manual"]) == 0
    assert d["warnings"][0].startswith("SANDBOX reel")
    assert max(damage(client, real)["total"]) == 0
    saved = client.get("/ct-fatigue/mappings", headers=H("crew")).json()["mappings"]
    assert [m["name"] for m in saved] == ["Synthetic DAQ"]
    again = inspect(client, raw)
    assert again["already_imported"]["job_id"] == job["job_id"] and again["saved_mappings"][0]["matches_header"]


def test_reimport_is_blocked_until_the_job_is_undone(api):
    client, _ = api
    reel_id = ready_reel(client)
    raw = trip_csv()
    r = commit(client, reel_id, raw, name="Trip 1")
    assert r.status_code == 200, r.text
    job_id = r.json()["job"]["job_id"]
    assert r.json()["job"]["qc"]["flag_total"] == 0 and r.json()["job"]["origin"] == "imported"
    before = damage(client, reel_id)
    assert max(before["by_origin"]["imported"]) > 0 and before["summary"]["worst_section"]["damage"] > 0

    dup = commit(client, reel_id, raw, name="Trip 1 again")
    assert dup.status_code == 409 and dup.json()["detail"]["match"] == "same file"
    assert dup.json()["detail"]["duplicate_of"]["job_id"] == job_id
    reshaped = raw.decode().replace("Time,Depth (ft),Circ Press (psi),WHP (psi)", "Time,Depth (ft),CP (psi),WHP (psi)")
    dup = commit(client, reel_id, ("# re-exported\n" + reshaped).encode())
    assert dup.status_code == 409 and dup.json()["detail"]["match"] == "same time and depth data"
    other = ready_reel(client)
    assert commit(client, other, raw).status_code == 409  # the same job cannot be applied to a second reel
    dup = commit(client, reel_id, trip_csv(depth_offset=1.0))
    assert dup.status_code == 409 and "overlaps" in dup.json()["detail"]["match"]
    prev = client.post("/ct-fatigue/import/preview", headers=H("crew"),
                       **form(raw, reel_id, inspect(client, raw)["suggested"], bha_length_ft=0)).json()
    assert prev["can_commit"] is False and "Already imported" in prev["blocking"][0]

    assert client.post(f"/ct-fatigue/jobs/{job_id}/undo", headers=H("crew"), json={"reason": "wrong reel"}).status_code == 403
    r = client.post(f"/ct-fatigue/jobs/{job_id}/undo", headers=H("sup"), json={"reason": "wrong reel"})
    assert r.status_code == 200 and r.json()["cumulative"]["applied_jobs"] == 0
    assert max(damage(client, reel_id)["total"]) == 0
    assert client.post(f"/ct-fatigue/jobs/{job_id}/undo", headers=H("sup"), json={"reason": "again"}).status_code == 409
    r = commit(client, reel_id, raw, name="Trip 1 redo")
    assert r.status_code == 200, r.text
    assert damage(client, reel_id)["total"] == before["total"]
    hist = client.get(f"/ct-fatigue/reels/{reel_id}/history", headers=H("crew")).json()
    assert [j["status"] for j in hist["jobs"]] == ["applied", "undone"]
    assert "qc" not in hist["jobs"][0]


def test_manual_and_imported_jobs_stay_labelled_and_events_export(api):
    client, _ = api
    reel_id = ready_reel(client)
    assert commit(client, reel_id, trip_csv(), origin="simulated").status_code == 400
    imported = commit(client, reel_id, trip_csv()).json()["job"]
    manual = {"name": "Paper log 12", "job_date": "2023-11-02", "origin": "manual", "bha_length_ft": 0,
              "points": [{"depth_ft": 0}, {"depth_ft": 2000, "circulating_pressure_psi": 3000}, {"depth_ft": 0}]}
    r = client.post(f"/ct-fatigue/reels/{reel_id}/manual-job", headers=H("crew"), json=manual)
    assert r.status_code == 200, r.text
    assert r.json()["job"]["origin"] == "manual" and r.json()["job"]["event_count"] > 0
    dup = client.post(f"/ct-fatigue/reels/{reel_id}/manual-job", headers=H("crew"), json=manual)
    assert dup.status_code == 409
    sim = client.post(f"/ct-fatigue/reels/{reel_id}/manual-job", headers=H("crew"),
                      json={**manual, "name": "What-if", "origin": "simulated"})
    assert sim.status_code == 400
    bad = client.post(f"/ct-fatigue/reels/{reel_id}/manual-job", headers=H("crew"),
                      json={**manual, "name": "Bad times", "points": [{"depth_ft": 0, "ts": 0}, {"depth_ft": 10}]})
    assert bad.status_code == 422

    d = damage(client, reel_id, job_id=imported["job_id"])
    assert max(d["by_origin"]["imported"]) > 0 and max(d["by_origin"]["manual"]) > 0
    assert max(d["by_origin"]["simulated"]) == 0
    total = [a + b for a, b in zip(d["by_origin"]["imported"], d["by_origin"]["manual"])]
    assert d["total"] == pytest.approx(total, abs=1e-7)
    assert d["overlay"]["job_id"] == imported["job_id"] and len(d["overlay"]["damage"]) == d["n_sections"]
    assert d["model"]["coefficient_source"] == "unit-test values only"

    ev = client.get(f"/ct-fatigue/jobs/{imported['job_id']}/events", headers=H("crew"), params={"limit": 7}).json()
    assert ev["total"] == imported["event_count"] and len(ev["columns"]["event"]) == 7
    assert set(ev["columns"]["event"]) <= set(ct_fatigue.cts.EVENT_TYPES)
    assert all(p is not None for p in ev["columns"]["circ_psi"])
    assert len(ev["columns"]["strain_range"]) == 7 and ev["validation_status"] == "UNVALIDATED"
    csv_text = client.get(f"/ct-fatigue/jobs/{imported['job_id']}/events.csv", headers=H("crew")).text
    lines = csv_text.splitlines()
    assert lines[0].startswith("# AegisOS CT bend events - UNVALIDATED")
    assert lines[2].startswith("section,event,time,depth_ft") and len(lines) == 3 + imported["event_count"]


def test_cut_keeps_history_and_undo_rules(api):
    client, _ = api
    reel_id = ready_reel(client)
    assert commit(client, reel_id, trip_csv()).status_code == 200
    before = damage(client, reel_id)
    assert client.post(f"/ct-fatigue/reels/{reel_id}/cuts", headers=H("crew"),
                       json={"end": "downhole", "length_ft": 500, "reason": "kink"}).status_code == 403
    r = client.post(f"/ct-fatigue/reels/{reel_id}/cuts", headers=H("sup"),
                    json={"end": "downhole", "length_ft": 500, "reason": "kinked joint"})
    assert r.status_code == 200, r.text
    state = r.json()
    assert state["reel"]["total_length_ft"] == 9500 and state["reel"]["intervals"][-1]["end_md_ft"] == 9500
    cut = state["cuts"][0]
    assert cut["removed_sections"] == 50 and cut["removed_damage_max"] > 0
    after = damage(client, reel_id)
    assert after["total"] == before["total"]  # history kept, removed sections are only flagged
    assert sum(after["live"]) == 950 and after["live"][-50:] == [False] * 50
    # the last 20 ft sits below the gooseneck (ref_to_gooseneck_ft) at 0 ft depth, so it never bent
    assert after["summary"]["removed_sections_with_damage"] == 48 == sum(x > 0 for x in before["total"][-50:])
    assert after["summary"]["worst_section"]["from_downhole_end_ft"] >= 0

    r = commit(client, reel_id, trip_csv(start="2024-03-01T00:00:00"))
    assert r.status_code == 200, r.text
    later = r.json()["job"]["job_id"]
    r = client.post(f"/ct-fatigue/cuts/{cut['cut_id']}/undo", headers=H("sup"), json={"reason": "entered by mistake"})
    assert r.status_code == 409 and later in r.json()["detail"]["problems"]
    assert client.post(f"/ct-fatigue/jobs/{later}/undo", headers=H("sup"), json={"reason": "undo"}).status_code == 200
    core = client.post(f"/ct-fatigue/reels/{reel_id}/cuts", headers=H("sup"),
                       json={"end": "core", "length_ft": 100, "reason": "core end damage"})
    assert core.status_code == 200 and core.json()["string"]["core_offset_ft"] == 100
    r = client.post(f"/ct-fatigue/cuts/{cut['cut_id']}/undo", headers=H("sup"), json={"reason": "wrong one"})
    assert r.status_code == 409 and "most recent" in r.json()["detail"]["message"]
    for c in (core.json()["cuts"][0]["cut_id"], cut["cut_id"]):
        r = client.post(f"/ct-fatigue/cuts/{c}/undo", headers=H("sup"), json={"reason": "entered by mistake"})
        assert r.status_code == 200, r.text
    assert r.json()["reel"]["total_length_ft"] == 10000 and r.json()["string"]["core_offset_ft"] == 0
    assert damage(client, reel_id)["total"] == before["total"]


def test_setup_changes_are_locked_or_explicitly_reevaluated(api):
    client, _ = api
    reel_id = ready_reel(client)
    assert commit(client, reel_id, trip_csv()).status_code == 200
    before = max(damage(client, reel_id)["total"])
    r = put_setup(client, reel_id, section_length_ft=20)
    assert r.status_code == 409 and "locked" in r.json()["detail"]["message"]
    longer = {"total_length_ft": 10500, "intervals": [{**TAPER["intervals"][0]},
                                                      {**TAPER["intervals"][1], "end_md_ft": 10500}]}
    r = put_setup(client, reel_id, taper=longer)
    assert r.status_code == 409 and "Record a cut" in r.json()["detail"]["message"]
    weaker = {**COFFIN, "params": {**COFFIN["params"], "fatigue_ductility_coefficient": 0.25}}
    r = put_setup(client, reel_id, fatigue_model=weaker)
    assert r.status_code == 409 and r.json()["detail"]["requires"] == "reevaluate_history"
    r = put_setup(client, reel_id, fatigue_model=weaker, reevaluate_history=True, reason="supplier curve rev B")
    assert r.status_code == 200 and r.json()["setup"]["revision"] == 2
    assert max(damage(client, reel_id)["total"]) > before
    assert put_setup(client, reel_id, fatigue_model=weaker, reversal_deadband_ft=2).status_code == 200
    revs = client.get(f"/ct-fatigue/reels/{reel_id}/history", headers=H("crew")).json()["setup_revisions"]
    assert [x["revision"] for x in revs] == [2, 1] and revs[1]["reason"] == "supplier curve rev B"


def test_saved_mappings_are_validated_and_team_scoped(api):
    client, _ = api
    bad = {"columns": {"timestamp": {"column": "Time"}, "depth": {"column": "Depth"}}}
    r = client.post("/ct-fatigue/mappings", headers=H("crew"), json={"name": "Bad", "mapping": bad})
    assert r.status_code == 422 and r.json()["detail"]["problems"][0].startswith("Depth: a length unit is required")
    good = {"columns": {"timestamp": {"column": "Time"}, "depth": {"column": "Depth", "unit": "m"}}}
    first = client.post("/ct-fatigue/mappings", headers=H("crew"), json={"name": "Unit 3 DAQ", "mapping": good}).json()
    second = client.post("/ct-fatigue/mappings", headers=H("crew"), json={"name": "Unit 3 DAQ", "mapping": good}).json()
    assert first["mapping_id"] == second["mapping_id"] and second["mapping"]["columns"]["depth"]["unit"] == "m"
    assert client.get("/ct-fatigue/mappings", headers=H("rival")).json()["mappings"] == []
    mid = first["mapping_id"]
    assert client.delete(f"/ct-fatigue/mappings/{mid}", headers=H("crew")).status_code == 403
    assert client.delete(f"/ct-fatigue/mappings/{mid}", headers=H("rival")).status_code == 404
    assert client.delete(f"/ct-fatigue/mappings/{mid}", headers=H("sup")).status_code == 200
    assert client.get("/ct-fatigue/mappings", headers=H("crew")).json()["mappings"] == []


def test_guest_share_and_other_teams_only_see_the_assigned_reel(api):
    client, users = api
    shared = ready_reel(client)
    private = ready_reel(client)
    job = commit(client, private, trip_csv()).json()["job"]["job_id"]
    assert client.get(f"/ct-fatigue/reels/{shared}", headers=H("guest")).status_code == 403  # scope "plugs"
    users["guest"]["_share_context"] = {"scope": "fatigue", "reel_id": shared}
    assert client.get(f"/ct-fatigue/reels/{shared}", headers=H("guest")).status_code == 200
    assert client.get(f"/ct-fatigue/reels/{shared}/damage", headers=H("guest")).status_code == 200
    assert client.get(f"/ct-fatigue/reels/{private}", headers=H("guest")).status_code == 403
    assert client.get(f"/ct-fatigue/jobs/{job}", headers=H("guest")).status_code == 403
    assert client.get(f"/ct-fatigue/jobs/{job}/events.csv", headers=H("guest")).status_code == 403
    assert client.get("/ct-fatigue/mappings", headers=H("guest")).status_code == 403
    assert client.post("/ct-fatigue/import/inspect", headers=H("guest"),
                       files={"file": ("a.csv", trip_csv(), "text/csv")}).status_code == 403
    assert client.get(f"/ct-fatigue/reels/{private}", headers=H("rival")).status_code == 404
    assert client.get(f"/ct-fatigue/jobs/{job}", headers=H("rival")).status_code == 404


def test_deleting_a_reel_removes_its_ct_history(api):
    client, _ = api
    reel_id = ready_reel(client)
    job = commit(client, reel_id, trip_csv()).json()["job"]["job_id"]
    assert client.get(f"/ct-fatigue/jobs/{job}", headers=H("crew")).status_code == 200
    assert client.delete(f"/reels/{reel_id}", headers=H("boss")).status_code == 200
    assert client.get(f"/ct-fatigue/jobs/{job}", headers=H("crew")).status_code == 404
    assert client.get(f"/ct-fatigue/reels/{reel_id}", headers=H("crew")).status_code == 404
    other = ready_reel(client)
    assert commit(client, other, trip_csv()).status_code == 200  # deleted history no longer blocks the file
