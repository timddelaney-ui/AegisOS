"""Bend/straighten event counting, string setup validation, taper and cuts."""
import math
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from physics import ct_string as cs
from physics import fatigue_models as fm

SETUP = {"section_length_ft": 10, "reel_core_diameter_in": 96, "wraps_per_layer": 20, "gooseneck_radius_in": 72,
         "gooseneck_arc_deg": 90, "ref_to_gooseneck_ft": 20, "gooseneck_to_reel_ft": 40, "youngs_modulus_psi": 29.0e6}
FATIGUE = fm.build_model({"model_id": "coffin_manson_plastic",
                          "params": {"fatigue_ductility_coefficient": 0.5, "fatigue_ductility_exponent": -0.6,
                                     "coefficient_source": "unit-test values only"}})


def reel(length=10000.0, intervals=None):
    return {"total_length_ft": length, "intervals": intervals or [
        {"start_md_ft": 0, "end_md_ft": length, "od_in": 2.0, "wt_in": 0.175, "grade": "CT-90"}]}


def model(length=10000.0, intervals=None, **setup):
    return cs.build_string(reel(length, intervals), {**SETUP, **setup})


def trip(*depths, step=5.0):
    """Piecewise-linear depth path through the given waypoints, 1 s per sample."""
    d = [depths[0]]
    for a, b in zip(depths, depths[1:]):
        n = max(1, int(round(abs(b - a) / step)))
        d.extend(np.linspace(a, b, n + 1)[1:])
    d = np.asarray(d, float)
    return np.arange(len(d), dtype=float), d


def counts_by_section(ev, n):
    return np.bincount(ev.section, minlength=n)


def test_setup_never_falls_back_to_a_default_pipe():
    with pytest.raises(cs.SetupError) as e:
        cs.build_string({"total_length_ft": 10000, "intervals": []}, {})
    text = " | ".join(e.value.problems)
    assert "taper intervals" in text
    for key in cs.SETUP_NUMBERS:
        assert key in text
    with pytest.raises(cs.SetupError) as e:
        cs.build_string(reel(intervals=[{"start_md_ft": 0, "end_md_ft": 10000, "od_in": 2.0, "wt_in": 0.175}]), SETUP)
    assert any("grade is required" in p for p in e.value.problems)
    with pytest.raises(cs.SetupError) as e:
        cs.build_string(reel(intervals=[{"start_md_ft": 0, "end_md_ft": 10000, "od_in": 2.0, "wt_in": 0.175,
                                         "grade": "XYZ-77"}]), SETUP)
    assert any("unknown grade" in p for p in e.value.problems)
    m = cs.build_string(reel(intervals=[{"start_md_ft": 0, "end_md_ft": 10000, "od_in": 2.0, "wt_in": 0.175,
                                         "grade": "XYZ-77", "smys_psi": 95000}]), SETUP)
    assert m.intervals[0].smys_psi == 95000
    with pytest.raises(cs.SetupError) as e:
        cs.build_string(reel(intervals=[{"start_md_ft": 0, "end_md_ft": 9000, "od_in": 2.0, "wt_in": 0.175,
                                         "grade": "CT-90"}]), SETUP)
    assert any("string length is 10000" in p for p in e.value.problems)


def test_full_trip_gives_six_events_per_section_in_physical_order():
    m = model()
    t, d = trip(0, 5000, 0)
    ev = cs.detect_events(m, t, d, bha_length_ft=0.0)
    c = counts_by_section(ev, m.n_sections)
    assert c.max() == 6
    # every section that passed reel, upper and lower gooseneck tangent: c in [c_hi - B - 5000, c_hi - B]
    b = m.boundaries()
    lo, hi = 10000 - b["gooseneck_lower"] - 5000, 10000 - b["reel"]
    full = np.arange(math.ceil(lo / 10), math.floor(hi / 10))
    assert (c[full] == 6).all()
    tc = ev.type_counts()
    assert tc["reel_bend"] == tc["reel_straighten"] and tc["gooseneck_bend"] == tc["gooseneck_straighten"]
    sec = ev.section == 700
    order = [cs.EVENT_TYPES[k] for k in ev.etype[sec][np.argsort(ev.t[sec])]]
    assert order == ["reel_straighten", "gooseneck_bend", "gooseneck_straighten",
                     "gooseneck_bend", "gooseneck_straighten", "reel_bend"]
    gn = np.isin(ev.etype, [cs.EVT["gooseneck_bend"], cs.EVT["gooseneck_straighten"]])
    assert np.allclose(ev.bend_radius_in[gn], 72.0)
    assert ev.runs["rih"] == 1 and ev.runs["pooh"] == 1


def test_reel_radius_follows_layers_from_the_core():
    m = model()
    first_layer_ft = 20 * 2 * math.pi * 49 / 12
    assert m.reel_radius_at(np.array([0.0, first_layer_ft + 1])).tolist() == [49.0, 51.0]


def test_pressure_is_recorded_at_each_event_time():
    m = model()
    t, d = trip(0, 3000, 0)
    circ = 1000.0 + t
    whp = np.full(len(t), 500.0)
    whp[10:20] = np.nan  # missing values are interpolated over
    ev = cs.detect_events(m, t, d, circ_psi=circ, whp_psi=whp)
    assert len(ev) > 0
    assert np.allclose(ev.circ_psi, 1000.0 + ev.t)
    assert np.allclose(ev.whp_psi, 500.0)
    no_p = cs.detect_events(m, t, d)
    assert np.isnan(no_p.circ_psi).all()


def test_short_cycles_are_counted_and_deadband_filters_jitter():
    m = model()
    t, d = trip(3000, *([3005, 3000] * 5), step=0.5)
    ev = cs.detect_events(m, t, d)
    c = counts_by_section(ev, m.n_sections)
    assert ev.runs["count"] == 10 and ev.runs["micro_runs"] == 10
    # 5 ft moves: lower gooseneck crosses section 697 only, upper 696-697, reel 692-693
    assert c[697] == 20 and c[696] == 10 and c[692] == 10 and c[693] == 10
    assert len(ev) == 50
    filtered = cs.detect_events(model(reversal_deadband_ft=10), t, d)
    assert filtered.runs["count"] == 1 and len(filtered) == 5


def test_turning_points_hysteresis():
    x = np.array([0, 1, 2, 1.5, 3, 2.9, 0], float)
    assert cs.turning_points(x, 0.0).tolist() == [0, 2, 3, 4, 6]
    assert cs.turning_points(x, 0.6).tolist() == [0, 4, 6]


def test_depth_beyond_string_reach_is_rejected():
    m = model()
    t, d = trip(0, 9950, step=50)
    with pytest.raises(cs.DepthRangeError):
        cs.detect_events(m, t, d)
    cs.detect_events(m, t, d, bha_length_ft=30.0)  # pipe end = depth - BHA is within reach


def test_section_straddling_a_taper_change_takes_worst_case():
    ivs = [{"start_md_ft": 0, "end_md_ft": 5005, "od_in": 2.0, "wt_in": 0.19, "grade": "CT-100"},
           {"start_md_ft": 5005, "end_md_ft": 10000, "od_in": 1.75, "wt_in": 0.156, "grade": "CT-80"}]
    od, wt, sy = model(intervals=ivs).section_props()
    assert (od[500], wt[500], sy[500]) == (2.0, 0.156, 80000)
    assert (od[499], wt[499], sy[499]) == (2.0, 0.19, 100000)
    assert (od[501], wt[501], sy[501]) == (1.75, 0.156, 80000)


def test_welds_and_prior_fatigue_use_material_positions():
    base = model()
    welded = model(welds=[{"position_ft": 7005, "life_factor": 0.5}],
                   prior_fatigue=[{"start_ft": 0, "end_ft": 1000, "damage": 0.2}])
    t, d = trip(0, 5000, 0)
    ev = cs.detect_events(base, t, d)
    a = cs.evaluate_damage(base, ev, FATIGUE, None).section_damage
    b = cs.evaluate_damage(welded, ev, FATIGUE, None).section_damage
    assert b[700] == pytest.approx(2 * a[700])
    assert np.allclose(np.delete(a, 700), np.delete(b, 700))
    prior = welded.prior_damage()
    assert (prior[:100] == 0.2).all() and (prior[100:] == 0).all()


def test_downhole_cut_keeps_history_of_removed_sections():
    m = model()
    t, d = trip(0, 5000, 0)
    ev = cs.detect_events(m, t, d)
    before = cs.evaluate_damage(m, ev, FATIGUE, None)
    ivs, new_len, off = cs.cut_string(reel()["intervals"], 10000, 0.0, "downhole", 2000)
    assert (new_len, off) == (8000, 0.0) and ivs[-1]["end_md_ft"] == 8000
    od, wt, sy = m.section_props()
    retired = [{"section": i, "od_in": od[i], "wt_in": wt[i], "smys_psi": sy[i]} for i in range(800, 1000)]
    cut = cs.build_string({"total_length_ft": new_len, "intervals": ivs},
                          {**SETUP, "core_offset_ft": off, "original_length_ft": 10000, "retired_sections": retired})
    assert cut.n_sections == 1000 and not cut.live_mask()[800:].any()
    after = cs.evaluate_damage(cut, ev, FATIGUE, None)
    assert np.allclose(after.section_damage, before.section_damage)
    assert after.stats["events_without_section_properties"] == 0
    forgot = cs.build_string({"total_length_ft": new_len, "intervals": ivs},
                             {**SETUP, "original_length_ft": 10000})
    assert cs.evaluate_damage(forgot, ev, FATIGUE, None).stats["events_without_section_properties"] > 0
    t2, d2 = trip(0, 3000, 0)
    new = cs.detect_events(cut, t2, d2)
    assert new.section.max() < 800  # the new pipe end is material position 8000 ft


def test_core_end_cut_shifts_the_live_window_not_material_positions():
    ivs = [{"start_md_ft": 0, "end_md_ft": 3000, "od_in": 2.0, "wt_in": 0.204, "grade": "CT-90"},
           {"start_md_ft": 3000, "end_md_ft": 10000, "od_in": 2.0, "wt_in": 0.175, "grade": "CT-90"}]
    m = model(intervals=ivs)
    new_iv, new_len, off = cs.cut_string(ivs, 10000, 0.0, "core", 1000)
    assert (new_len, off) == (9000, 1000) and new_iv[0]["end_md_ft"] == 2000
    cut = cs.build_string({"total_length_ft": new_len, "intervals": new_iv},
                          {**SETUP, "core_offset_ft": off, "original_length_ft": 10000})
    assert (cut.c_lo, cut.c_hi) == (1000, 10000)
    _, wt_before, _ = m.section_props()
    _, wt_after, _ = cut.section_props()
    assert np.array_equal(wt_before[100:], wt_after[100:])
    assert np.isnan(wt_after[:100]).all()
    with pytest.raises(ValueError):
        cs.cut_string(ivs, 10000, 0.0, "middle", 10)
    with pytest.raises(ValueError):
        cs.cut_string(ivs, 10000, 0.0, "core", 10000)
