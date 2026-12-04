"""Single source of truth for plan-based access, including the FREE_TESTING switch.

FREE_TESTING=true lifts everything below Fleet / Enterprise to the Field Pilot level so the
whole product can be exercised without payment details. It never grants Fleet or Enterprise,
never writes to the database and never touches stored subscriptions: it only changes the plan
the access gates *compare against*. Unset or false restores the plan-based behaviour exactly.
"""
import os

_TRUE = {"1", "true", "yes", "on"}


def _env_flag(name: str, default: bool = False) -> bool:
    raw = os.environ.get(name)
    return default if raw is None else raw.strip().lower() in _TRUE


# The one shared constant. Read at call time so tests (and ops) can flip it.
FREE_TESTING: bool = _env_flag("FREE_TESTING")

PLAN_ORDER = ("free", "workbook_pro", "field_pilot", "aegis_fleet")
# Highest plan the flag can grant. Fleet / Enterprise stay paid and gated.
FREE_TESTING_CEILING = "field_pilot"
# Gate names used by the route groups in server.py -> minimum real-or-granted plan.
MIN_PLAN = {"pro": "workbook_pro", "field_pilot": "field_pilot", "fleet": "aegis_fleet"}


def _rank(plan: str) -> int:
    return PLAN_ORDER.index(plan) if plan in PLAN_ORDER else 0


def access_plan(real_plan: str) -> str:
    """The plan used for feature gates: the real plan, raised to the ceiling while FREE_TESTING is on."""
    if FREE_TESTING and _rank(real_plan) < _rank(FREE_TESTING_CEILING):
        return FREE_TESTING_CEILING
    return real_plan


def can_access(requirement: str, real_plan: str) -> bool:
    """True if a user on `real_plan` may use a feature gated at `requirement` ('pro', 'field_pilot' or 'fleet')."""
    return _rank(access_plan(real_plan)) >= _rank(MIN_PLAN[requirement])
