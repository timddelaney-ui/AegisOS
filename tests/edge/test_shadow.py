import math
from pathlib import Path

import pytest

from edge_gateway.adapters.base import EdgeSink, Reading
from edge_gateway.adapters.tag_map import load_tag_map, parse_tag_map
from edge_gateway.shadow import check_unique_channels, validate_shadow_map
from edge_gateway.store import EdgeStore


def make_sink():
    return EdgeSink(EdgeStore(":memory:", "org", "rig"))


def test_example_passes_offline_shadow_preflight():
    path = Path(__file__).resolve().parents[2] / "edge_gateway/config/tag_map.example.yaml"
    validate_shadow_map(load_tag_map(str(path)))


def test_drift_detected_across_adapters():
    sink = make_sink()
    sink.ingest([Reading("encoder_1_depth_ft", 1000.0)])
    assert sink.ingest([Reading("encoder_3_depth_ft", 1050.0)])["consensus"]["status"] == "warning"


def test_stale_encoder_is_not_compared():
    sink = make_sink()
    sink.encoder_max_age_s = -1
    sink.ingest([Reading("encoder_1_depth_ft", 1000.0)])
    assert sink.ingest([Reading("encoder_3_depth_ft", 1050.0)])["consensus"]["status"] == "insufficient"


def test_non_finite_value_does_not_drop_sample():
    out = make_sink().ingest([Reading("encoder_1_depth_ft", 1000.0), Reading("wellhead_pressure_psi", math.nan)])
    assert out["channels"] == {"encoder_1_depth_ft": 1000.0}
    assert out["bad"] == ["wellhead_pressure_psi"]


def test_duplicate_channel_across_adapters_rejected():
    tag = {"channel": "encoder_1_depth_ft", "source": {"code": "0108"}}
    configs = parse_tag_map({"adapters": [{"name": n, "protocol": "wits", "tags": [tag]} for n in "ab"]})
    with pytest.raises(ValueError):
        check_unique_channels(configs)


@pytest.mark.parametrize("extra", [{}, {"unit": "psi"}, {"unit": "ft", "scale": 0},
                                    {"unit": "ft", "offset": math.nan}])
def test_shadow_requires_dimensionally_valid_map(extra):
    tag = {"channel": "encoder_1_depth_ft", "source": {"code": "0108"}, **extra}
    config = parse_tag_map({"adapters": [{"name": "bench", "protocol": "wits", "tags": [tag]}]})
    with pytest.raises(ValueError):
        validate_shadow_map(config)


def test_missing_poll_invalidates_encoder_even_when_only_pressure_arrives():
    sink = make_sink()
    sink.ingest([Reading("encoder_1_depth_ft", 100)])
    sink.ingest([Reading("wellhead_pressure_psi", 20)], missing=["encoder_1_depth_ft"])
    assert sink.ingest([Reading("encoder_2_depth_ft", 100)])["consensus"]["status"] == "insufficient"


def test_historical_depth_never_joins_or_replaces_live_consensus():
    sink = make_sink()
    sink.ingest([Reading("encoder_1_depth_ft", 100)])
    old = sink.ingest([Reading("encoder_2_depth_ft", 999)], historical=1)
    assert old["consensus"]["status"] == "insufficient"
    assert sink.ingest([Reading("encoder_3_depth_ft", 100)])["consensus"]["status"] == "ok"
