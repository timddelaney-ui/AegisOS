import math

import pytest

from edge_gateway.adapters.base import EdgeSink, Reading
from edge_gateway.adapters.tag_map import parse_tag_map
from edge_gateway.shadow import check_unique_channels
from edge_gateway.store import EdgeStore


def make_sink():
    return EdgeSink(EdgeStore(":memory:", "org", "rig"))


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
