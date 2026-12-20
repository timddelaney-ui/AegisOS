import math
import sys
from pathlib import Path

import pytest
from fastapi import FastAPI, Header, HTTPException
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from phase1_modules import register_phase1
from plugs_module import build_router


@pytest.fixture
def api():
    users = {
        "alice": {"user_id": "alice", "email": "alice@example.test", "role": "crew"},
        "bob": {"user_id": "bob", "email": "bob@example.test", "role": "crew"},
        "manager": {"user_id": "manager", "email": "manager@example.test", "role": "ops_manager", "team_id": "team_one"},
        "crew": {"user_id": "crew", "email": "crew@example.test", "role": "crew", "team_id": "team_one"},
    }

    async def require_user(x_user: str = Header(default="alice")):
        if x_user not in users:
            raise HTTPException(401, "Not authenticated")
        return users[x_user]

    db = AsyncMongoMockClient().wellbore
    app = FastAPI()
    register_phase1(app, db, require_user, require_user, lambda user: False)
    app.include_router(build_router(require_user, db))
    with TestClient(app) as client:
        yield client, users


def upload(client, user="alice"):
    response = client.post(
        "/surveys/upload",
        headers={"x-user": user},
        data={"well_name": "Test well"},
        files={"file": ("survey.csv", b"md_ft,inc_deg,azi_deg\n0,0,0\n1000,0,0\n2000,90,90\n", "text/csv")},
    )
    assert response.status_code == 200, response.text
    return response.json()["survey_id"]


def test_solo_owner_can_save_activate_and_manage_well_records(api):
    client, _ = api
    survey = upload(client)
    assert client.post(f"/surveys/{survey}/activate").status_code == 200
    assert client.get("/surveys").json()["active_survey_id"] == survey
    plug = client.post(f"/surveys/{survey}/plugs", json={
        "name": "P1", "top_md_ft": 1500, "bottom_md_ft": 1505,
    })
    assert plug.status_code == 200, plug.text
    plug_id = plug.json()["plug_id"]
    assert client.get(f"/surveys/{survey}/plugs").json()["can_edit"] is True
    assert client.put(f"/plugs/{plug_id}", json={
        "name": "P1 edited", "top_md_ft": 1501, "bottom_md_ft": 1506,
    }).status_code == 200
    assert client.post(f"/surveys/{survey}/correlation", json={"offset_ft": 12}).status_code == 200
    assert client.get(f"/surveys/{survey}/correlation").json()["offset_ft"] == 12
    assert client.post(f"/surveys/{survey}/plug-runs", json={
        "start_md_ft": 0, "end_md_ft": 1800, "duration_s": 10,
    }).status_code == 200
    assert len(client.get(f"/surveys/{survey}/plug-runs").json()["runs"]) == 1
    assert client.delete(f"/surveys/{survey}").status_code == 200
    assert client.get(f"/surveys/{survey}/plugs").status_code == 404


def test_private_wells_stay_private_and_access_survives_joining_a_team(api):
    client, users = api
    survey = upload(client)
    plug = client.post(f"/surveys/{survey}/plugs", json={
        "name": "P1", "top_md_ft": 1500, "bottom_md_ft": 1505,
    }).json()
    for other in ("bob", "manager"):
        headers = {"x-user": other}
        assert client.get("/surveys", headers=headers).json()["surveys"] == []
        assert client.get(f"/surveys/{survey}", headers=headers).status_code == 404
        assert client.get(f"/surveys/{survey}/plugs", headers=headers).status_code == 404
        assert client.delete(f"/plugs/{plug['plug_id']}", headers=headers).status_code == 404
        assert client.post(f"/surveys/{survey}/correlation", headers=headers, json={"offset_ft": 10}).status_code == 404
    users["alice"]["team_id"] = "team_one"
    assert client.get(f"/surveys/{survey}").status_code == 200
    assert client.post(f"/surveys/{survey}/activate").status_code == 200
    assert client.delete(f"/plugs/{plug['plug_id']}").status_code == 200
    assert client.get(f"/surveys/{survey}", headers={"x-user": "manager"}).status_code == 404


def test_existing_shared_team_permissions_are_preserved(api):
    client, _ = api
    survey = upload(client, "manager")
    assert client.get(f"/surveys/{survey}", headers={"x-user": "crew"}).status_code == 200
    assert client.post(f"/surveys/{survey}/plugs", headers={"x-user": "crew"}, json={
        "name": "P1", "top_md_ft": 1500, "bottom_md_ft": 1505,
    }).status_code == 403
    assert client.get(f"/surveys/{survey}/plugs", headers={"x-user": "crew"}).json()["can_edit"] is False
    assert client.get(f"/surveys/{survey}", headers={"x-user": "bob"}).status_code == 404


def test_guest_share_is_limited_to_its_assigned_wellbore(api):
    client, users = api
    shared_survey = upload(client, "manager")
    other_survey = upload(client, "manager")
    users["guest"] = {
        "user_id": "guest", "email": "guest@example.test", "role": "guest", "team_id": "team_one",
        "_share_context": {"scope": "wellbore", "survey_id": shared_survey},
    }

    assert [s["survey_id"] for s in client.get("/surveys", headers={"x-user": "guest"}).json()["surveys"]] == [shared_survey]
    assert client.get(f"/surveys/{shared_survey}/plugs", headers={"x-user": "guest"}).status_code == 200
    assert client.get(f"/surveys/{other_survey}/plugs", headers={"x-user": "guest"}).status_code == 403
    assert client.get(f"/surveys/{other_survey}/correlation", headers={"x-user": "guest"}).status_code == 403

    users["guest"]["_share_context"] = {"scope": "live-ops"}
    assert client.get("/surveys", headers={"x-user": "guest"}).status_code == 403
    assert client.get("/liveops/stream", headers={"x-user": "guest"}).status_code == 403


def test_pdf_upload_is_rejected_and_personal_channel_names_are_isolated(api):
    client, _ = api
    response = client.post("/surveys/upload", data={"well_name": "Invalid file"},
                           files={"file": ("program.pdf", b"%PDF", "application/pdf")})
    assert response.status_code == 400
    assert "PDF" in response.json()["detail"]
    assert client.put("/team/channel-config", json={"order": ["whp"], "names": {"whp": "My pressure"}}).status_code == 200
    assert client.get("/team/channel-config", headers={"x-user": "bob"}).json()["names"] == {}


@pytest.mark.parametrize("rows", [
    b"0,0,0\n0,90,90\n",
    b"0,0,0\n1000,nan,90\n",
    b"-1,0,0\n100,0,0\n",
    b"50,0,0\n100,0,0\n",
    b"0,0,0\n100,0,0\n50,0,0\n",
    b"0,0,0\n100,181,0\n",
    b"0,0,0\n100,90,-1\n",
    b"0,0,0\n100,90,361\n",
    b"0,0,0\n100,90\n200,90,90\n",
    b"0,0,0\n100,180,0\n",
    b"0,90,270\n100,90,90\n",
    b"0,0,0\n1e-310,90,0\n",
    b"0,0,0\n1e400,90,90\n",
])
def test_invalid_survey_geometry_is_rejected_before_saving(api, rows):
    client, _ = api
    response = client.post("/surveys/upload", data={"well_name": "Invalid path"},
                           files={"file": ("survey.csv", b"md_ft,inc_deg,azi_deg\n" + rows, "text/csv")})
    assert response.status_code == 400
    assert client.get("/surveys").json()["surveys"] == []


@pytest.mark.parametrize("header", ["md_m,inc_deg,azi_deg", "md,inc,azi", "md_ft,md_ft,inc_deg,azi_deg"])
def test_ambiguous_units_or_columns(api, header):
    client, _ = api
    response = client.post("/surveys/upload", data={"well_name": "Synthetic"},
                           files={"file": ("survey.csv", f"{header}\n0,0,0\n100,0,0\n", "text/csv")})
    assert response.status_code == 400


def test_synthetic_east_build_and_lateral(api):
    client, _ = api
    path = Path(__file__).resolve().parents[2] / "docs/samples/SYNTHETIC-east-lateral.csv"
    response = client.post("/surveys/upload", data={"well_name": "SYNTHETIC DEMO"},
                           files={"file": (path.name, path.read_bytes(), "text/csv")})
    assert response.status_code == 200
    stations = response.json()["stations"]
    # Quarter of a circle: arc = pi R/2; vertical and east increments both R.
    radius = 2 * 1200 / math.pi
    assert stations[1]["tvd_ft"] == pytest.approx(6000)
    assert stations[-2]["dls_deg_per_100ft"] == pytest.approx(7.5)
    assert stations[-1]["tvd_ft"] == pytest.approx(6000 + radius)
    assert stations[-1]["east_ft"] == pytest.approx(8000 + radius)
    assert stations[-1]["north_ft"] == pytest.approx(0, abs=1e-9)
    assert stations[-1]["dls_deg_per_100ft"] == 0


@pytest.mark.parametrize("start,end,angle", [(359, 1, 2), (0, 360, 0), (0, 1e-8, 1e-8)])
def test_horizontal_turns_across_north(api, start, end, angle):
    client, _ = api
    response = client.post("/surveys", json={"well_name": "Synthetic", "stations": [
        {"md_ft": 0, "inc_deg": 90, "azi_deg": start},
        {"md_ft": 100, "inc_deg": 90, "azi_deg": end},
    ]})
    assert response.status_code == 200
    toe = response.json()["stations"][-1]
    assert toe["dls_deg_per_100ft"] == pytest.approx(angle, abs=1e-13)
    half = math.radians(angle / 2)
    chord = 100 * math.sin(half) / half if half else 100
    assert toe["north_ft"] == pytest.approx(chord * math.cos(math.radians(start) + half))
    assert toe["tvd_ft"] == pytest.approx(0, abs=1e-12)
