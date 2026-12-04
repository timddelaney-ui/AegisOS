"""Swappable fatigue models: no default coefficients, plastic-strain basis, cited sources."""
import math
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from physics import fatigue_models as fm

CM_PARAMS = {"fatigue_ductility_coefficient": 0.5, "fatigue_ductility_exponent": -0.6,
             "coefficient_source": "unit-test values only"}
E = 29.0e6
SMYS = 90000.0


def test_no_model_or_coefficients_are_assumed():
    for cfg in (None, {}, {"model_id": ""}):
        with pytest.raises(fm.ModelConfigError) as e:
            fm.build_model(cfg)
        assert "model_id is required" in e.value.problems[0]
    with pytest.raises(fm.ModelConfigError) as e:
        fm.build_model({"model_id": "coffin_manson_plastic", "params": {}})
    text = " ".join(e.value.problems)
    assert "fatigue_ductility_coefficient" in text and "fatigue_ductility_exponent" in text
    assert "coefficient_source" in text
    with pytest.raises(fm.ModelConfigError):
        fm.build_model({"model_id": "made_up"})


def test_every_model_is_described_without_defaults_and_cites_sources():
    models = fm.list_models()
    assert {m["model_id"] for m in models} == {"coffin_manson_plastic", "strain_life_total", "tabulated"}
    for m in models:
        assert m["validation_status"] == "UNVALIDATED"
        assert m["default_coefficients"] is None
        assert m["citations"] and all(c in fm.CITATIONS.values() for c in m["citations"])


def test_coffin_manson_uses_plastic_strain_range_not_elastic_bending():
    model = fm.build_model({"model_id": "coffin_manson_plastic", "params": CM_PARAMS})
    de = np.array([0.02, 0.004])
    nf = model.cycles_to_failure(de, smys_psi=np.full(2, SMYS), youngs_modulus_psi=E)
    dep = 0.02 - 2 * SMYS / E  # Masing elastic range removed
    assert nf[0] == pytest.approx(0.5 * (dep / (2 * 0.5)) ** (1 / -0.6), rel=1e-12)
    assert math.isinf(nf[1])  # below 2*sigma_y/E: no plastic strain, no low-cycle damage


def test_cyclic_yield_override_changes_elastic_range():
    params = {**CM_PARAMS, "cyclic_yield_strength_psi": 70000}
    model = fm.build_model({"model_id": "coffin_manson_plastic", "params": params})
    nf = model.cycles_to_failure(np.array([0.02]), smys_psi=np.array([SMYS]), youngs_modulus_psi=E)
    dep = 0.02 - 2 * 70000 / E
    assert nf[0] == pytest.approx(0.5 * (dep / 1.0) ** (1 / -0.6))


def test_total_strain_life_inverts_the_strain_life_equation():
    p = {"fatigue_strength_coefficient_psi": 150000, "fatigue_strength_exponent": -0.09,
         "fatigue_ductility_coefficient": 0.4, "fatigue_ductility_exponent": -0.55, "coefficient_source": "test"}
    model = fm.build_model({"model_id": "strain_life_total", "params": p})
    for n_true in (300.0, 5_000.0, 2e5):
        ea = (p["fatigue_strength_coefficient_psi"] / E) * (2 * n_true) ** p["fatigue_strength_exponent"] \
            + p["fatigue_ductility_coefficient"] * (2 * n_true) ** p["fatigue_ductility_exponent"]
        nf = model.cycles_to_failure(np.array([2 * ea]), smys_psi=np.array([SMYS]), youngs_modulus_psi=E)
        assert nf[0] == pytest.approx(n_true, rel=1e-6)


def test_tabulated_curve_interpolates_clamps_and_flags_out_of_range():
    cfg = {"model_id": "tabulated", "params": {"points": [[0.01, 10000], [0.02, 1000]], "coefficient_source": "test curve"}}
    model = fm.build_model(cfg)
    sy = np.full(4, SMYS)
    nf = model.cycles_to_failure(np.array([0.01, math.sqrt(0.01 * 0.02), 0.005, 0.04]), smys_psi=sy, youngs_modulus_psi=E)
    assert nf[0] == pytest.approx(10000)
    assert nf[1] == pytest.approx(math.sqrt(10000 * 1000))  # log-log midpoint
    assert nf[2] == pytest.approx(10000)  # clamped below the curve (conservative)
    assert nf[3] == pytest.approx(100)  # last-segment slope extrapolated
    assert model.out_of_range(np.array([0.005, 0.015, 0.04])).tolist() == [True, False, True]
    with pytest.raises(fm.ModelConfigError):
        fm.build_model({"model_id": "tabulated", "params": {"points": [[0.01, 100], [0.02, 1000]],
                                                            "coefficient_source": "x y z"}})


def test_pressure_derating_requires_source_and_flags_missing_pressure():
    assert fm.PressureDerating.from_config(None) is None
    with pytest.raises(fm.ModelConfigError) as e:
        fm.PressureDerating.from_config({"basis": "pressure_psi", "points": [[0, 1.0], [5000, 0.5]]})
    assert any("source" in p for p in e.value.problems)
    der = fm.PressureDerating.from_config({"basis": "pressure_psi", "points": [[0, 1.0], [5000, 0.5]],
                                           "source": "supplier test data rev A"})
    f, missing = der.factor(np.array([0.0, 2500.0, 9000.0, np.nan]), 2.0, 0.2, SMYS)
    assert f.tolist() == pytest.approx([1.0, 0.75, 0.5, 0.5])
    assert missing.tolist() == [False, False, False, True]


def test_lame_hoop_ratio():
    ro, ri = 1.0, 0.8
    expected = 5000 * (ro ** 2 + ri ** 2) / (ro ** 2 - ri ** 2) / SMYS
    assert fm.lame_hoop_ratio(5000, 2.0, 0.2, SMYS) == pytest.approx(expected)
    hoop = fm.PressureDerating.from_config({"basis": "hoop_ratio", "points": [[0, 1.0], [1.0, 0.2]], "source": "test"})
    f, _ = hoop.factor(np.array([5000.0]), np.array([2.0]), np.array([0.2]), np.array([SMYS]))
    assert f[0] == pytest.approx(1.0 - 0.8 * expected)
