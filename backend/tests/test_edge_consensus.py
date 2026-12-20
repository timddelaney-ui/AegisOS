import os
import sys
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(__file__))))
from edge_gateway.consensus import evaluate_encoder_consensus as ev  # noqa: E402


def test_threshold_is_strictly_greater_than_two_feet():
    d = {"encoder_1_depth_ft": 100.0, "encoder_2_depth_ft": 102.0, "encoder_3_depth_ft": 101.0}
    assert ev(d)["status"] == "ok"
    d["encoder_2_depth_ft"] = 102.01
    r = ev(d)
    assert r["status"] == "warning" and r["exceeding_pairs"][0][:2] == ("encoder_1_depth_ft", "encoder_2_depth_ft")


def test_excluded_and_missing_encoders():
    d = {"encoder_1_depth_ft": 100.0, "encoder_2_depth_ft": 100.5, "encoder_3_depth_ft": 150.0}
    assert ev(d, excluded=["encoder_3_depth_ft"])["status"] == "ok"
    assert ev({"encoder_1_depth_ft": 1.0})["status"] == "insufficient"


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), -float("inf")])
def test_nonfinite_counter_cannot_establish_agreement(bad):
    readings = {"encoder_1_depth_ft": 10, "encoder_2_depth_ft": bad}
    assert ev(readings)["status"] == "insufficient"
    with pytest.raises(ValueError):
        ev(readings, threshold_ft=bad)


def test_adapter_unit_reference_points():
    from edge_gateway.adapters.units import normalize

    for value, unit, expected, canonical in [
        (0.3048, "m", 1, "ft"), (0.3048, "m/s", 60, "ft/min"),
        (42, "gpm", 1, "bbl/min"), (158.987294928, "l", 1, "bbl"),
        (6.894757293168361, "kPa", 1, "psi"), (4.4482216152605, "kN", 1000, "lbs"),
    ]:
        actual, label = normalize(value, unit)
        assert label == canonical
        assert actual == pytest.approx(expected, rel=1e-8)
    with pytest.raises(ValueError, match="unsupported unit"):
        normalize(1, "unknown")
