"""FREE_TESTING: everything below Fleet / Enterprise is free; Fleet and Enterprise stay gated either way."""
import asyncio
import os
import sys
from pathlib import Path

import pytest
from starlette.requests import Request
from starlette.responses import JSONResponse

os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "test")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import access_policy  # noqa: E402
import server  # noqa: E402

PLANS = ("free", "workbook_pro", "field_pilot", "aegis_fleet")
USERS = {
    "free": {"user_id": "u-free"},
    "workbook_pro": {"user_id": "u-pro", "subscription_status": "active", "subscription_plan": "workbook_pro"},
    "aegis_fleet": {"user_id": "u-fleet", "subscription_status": "active", "subscription_plan": "aegis_fleet"},
}


def _gate(monkeypatch, path, user, method="GET"):
    async def fake_user(_token):
        return user

    monkeypatch.setattr(server, "_user_from_session_token", fake_user)
    request = Request({
        "type": "http", "method": method, "path": path, "query_string": b"", "scheme": "http",
        "headers": [(b"cookie", b"session_token=abc"), (b"host", b"test")],
    })

    async def call_next(_request):
        return JSONResponse({"ok": True})

    return asyncio.run(server.fleet_plan_gate(request, call_next)).status_code


@pytest.fixture
def flag(monkeypatch):
    return lambda on: monkeypatch.setattr(access_policy, "FREE_TESTING", on)


def test_flag_off_keeps_plan_based_access(flag):
    flag(False)
    assert [access_policy.access_plan(p) for p in PLANS] == list(PLANS)
    assert not access_policy.can_access("pro", "free")
    assert not access_policy.can_access("field_pilot", "workbook_pro")
    assert access_policy.can_access("pro", "workbook_pro")
    assert access_policy.can_access("field_pilot", "field_pilot")


def test_flag_on_unlocks_pro_and_field_pilot_for_everyone(flag):
    flag(True)
    assert [access_policy.access_plan(p) for p in PLANS] == ["field_pilot", "field_pilot", "field_pilot", "aegis_fleet"]
    for plan in PLANS:
        assert access_policy.can_access("pro", plan)
        assert access_policy.can_access("field_pilot", plan)


@pytest.mark.parametrize("on", [False, True])
def test_fleet_and_enterprise_are_never_unlocked_by_the_flag(flag, on):
    flag(on)
    assert [access_policy.can_access("fleet", p) for p in PLANS] == [False, False, False, True]


def test_flag_never_changes_the_stored_plan(flag):
    flag(True)
    user = dict(USERS["workbook_pro"])
    before = dict(user)
    assert server.get_effective_plan(user) == "workbook_pro"
    assert user == before


def test_middleware_pro_paths_follow_the_flag(flag, monkeypatch):
    flag(False)
    assert _gate(monkeypatch, "/api/share-links", USERS["free"]) == 403
    assert _gate(monkeypatch, "/api/teams", USERS["free"]) == 403
    flag(True)
    assert _gate(monkeypatch, "/api/share-links", USERS["free"]) == 200
    assert _gate(monkeypatch, "/api/teams", USERS["free"], "POST") == 200


def test_middleware_pilot_paths_follow_the_flag(flag, monkeypatch):
    flag(False)
    assert _gate(monkeypatch, "/api/liveops/stream", USERS["workbook_pro"]) == 403
    flag(True)
    assert _gate(monkeypatch, "/api/liveops/stream", USERS["workbook_pro"]) == 200


@pytest.mark.parametrize("on", [False, True])
@pytest.mark.parametrize("path,method", [
    ("/api/approvals", "GET"), ("/api/org/rigs", "GET"), ("/api/rbac/promote", "POST"),
    ("/api/timecards/approve-payroll", "POST"), ("/api/liveops/stream", "DELETE"),
])
def test_middleware_fleet_paths_stay_gated(flag, monkeypatch, on, path, method):
    flag(on)
    assert _gate(monkeypatch, path, USERS["free"], method) == 403
    assert _gate(monkeypatch, path, USERS["workbook_pro"], method) == 403
    assert _gate(monkeypatch, path, USERS["aegis_fleet"], method) == 200


def test_pro_services_and_ai_follow_the_flag(flag):
    flag(False)
    assert not server._user_is_pro(USERS["free"])
    assert not server._user_has_ai_access(USERS["free"])
    flag(True)
    assert server._user_is_pro(USERS["free"])
    assert server._user_has_ai_access(USERS["free"])


def test_tier_and_me_report_flag_state_without_changing_the_real_plan(flag, monkeypatch):
    flag(True)
    result = asyncio.run(server.my_tier(USERS["free"]))
    assert result["effective_plan"] == "free" and result["tier"] == "free"
    assert result["access_plan"] == "field_pilot"
    assert result["free_testing"] is True
    flag(False)
    result = asyncio.run(server.my_tier(USERS["free"]))
    assert result["access_plan"] == "free" and result["free_testing"] is False
