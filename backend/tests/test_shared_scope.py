import pytest
from fastapi import HTTPException

from phase1_modules import require_shared_scope


def test_guest_share_only_receives_authorized_scope():
    guest = {"role": "guest", "_share_context": {"scope": "wellbore"}}

    assert require_shared_scope(guest, {"all", "wellbore"})["scope"] == "wellbore"
    with pytest.raises(HTTPException) as error:
        require_shared_scope(guest, {"all", "live-ops"})
    assert error.value.status_code == 403


def test_guest_without_share_context_is_denied_and_members_are_unchanged():
    with pytest.raises(HTTPException) as error:
        require_shared_scope({"role": "guest"}, {"all"})
    assert error.value.status_code == 403

    assert require_shared_scope({"role": "crew"}, {"all"}) is None
