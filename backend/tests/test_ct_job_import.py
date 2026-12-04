"""DAQ CSV import: sniffing, column/unit mapping, QC flags, synthetic sample and the edge/OPC UA contract."""
import importlib.util
import math
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from services import job_import as ji
from services import job_samples as js

ROOT = Path(__file__).resolve().parents[2]
SAMPLE = ROOT / "docs" / "samples" / "synthetic_ct_job.csv"


def load_generator():
    spec = importlib.util.spec_from_file_location("gen_ct", ROOT / "backend" / "scripts" / "generate_synthetic_ct_job.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def parse_text(text, mapping=None, **kw):
    raw = text.encode()
    sn = ji.sniff(raw)
    return ji.parse(raw, mapping or ji.suggest_mapping(sn), sn=sn, **kw)


def test_synthetic_sample_is_committed_and_reproducible():
    gen = load_generator()
    assert SAMPLE.read_text(encoding="utf-8") == gen.generate()
    sn = ji.sniff(SAMPLE.read_bytes())
    assert sn["synthetic_marker"] is True


def test_sample_auto_maps_every_field_with_units():
    sn = ji.sniff(SAMPLE.read_bytes())
    m = ji.suggest_mapping(sn)["columns"]
    assert set(m) == set(js.FIELDS)
    assert {f: m[f].get("unit") for f in m if f != "timestamp"} == {
        "depth": "m", "circulating_pressure": "kpa", "wellhead_pressure": "kpa", "weight": "dan",
        "pump_rate": "m3/min", "volume": "m3"}


def test_sample_qc_flags_exactly_the_planted_defects():
    expected = load_generator().EXPECTED_QC
    raw = SAMPLE.read_bytes()
    sn = ji.sniff(raw)
    qc = ji.parse(raw, ji.suggest_mapping(sn), sn=sn).qc
    assert qc["gaps"]["count"] == expected["gaps"] and qc["gaps"]["items"][0]["duration_s"] == 190
    assert qc["out_of_order"]["count"] == expected["out_of_order"]
    assert qc["duplicates"]["exact"]["count"] == expected["duplicates_exact"]
    assert qc["duplicates"]["conflicting"]["count"] == expected["duplicates_conflicting"]
    assert {k: v["count"] for k, v in qc["missing"].items() if v["count"]} == expected["missing"]
    assert {k: v["count"] for k, v in qc["invalid"].items() if v["count"]} == expected["invalid"]
    assert {k: v["count"] for k, v in qc["spikes"].items() if v["count"]} == expected["spikes"]
    assert qc["flag_total"] == 14
    assert qc["depth_range_ft"][1] == pytest.approx(2400 / 0.3048)


def test_units_convert_to_canonical_and_nothing_is_assumed():
    text = "Time,Depth (m),Circ Press (bar),Weight (kN)\n" + "\n".join(
        f"2024-01-01T00:00:{s:02d}Z,{s * 10},{100 + s},{10}" for s in range(10))
    r = parse_text(text)
    assert r.block.depth_ft[1] == pytest.approx(10 / 0.3048)
    assert r.block.channel("circulating_pressure_psi")[0] == pytest.approx(100 * 14.5037738)
    assert r.block.channel("pipe_weight_lbs")[0] == pytest.approx(10 * 224.808943)
    with pytest.raises(ValueError, match="unit is required"):
        js.convert([1.0], None, "length")
    with pytest.raises(ValueError, match="is a pressure unit"):
        js.convert([1.0], "kPa", "length")


def test_mapping_problems_are_all_reported():
    header = ["Time", "Depth", "Press"]
    with pytest.raises(ji.ImportProblem) as e:
        ji.normalize_mapping({"columns": {"timestamp": {"column": "Time"}, "depth": {"column": "Depth"},
                                          "circulating_pressure": {"column": "Depth", "unit": "psi"},
                                          "wellhead_pressure": {"column": "Nope", "unit": "ft"}},
                              "timestamp": {"format": "strftime"}}, header)
    text = " | ".join(e.value.problems)
    assert "Depth: a length unit is required" in text
    assert "'Nope' mapped to Wellhead pressure is not in the file header" in text
    assert "Wellhead pressure: 'ft' is not a pressure unit" in text
    assert "'Depth' is mapped to more than one field" in text
    assert "pattern" in text
    with pytest.raises(ji.ImportProblem, match="Depth column must be mapped"):
        ji.normalize_mapping({"columns": {"timestamp": {"column": "Time"}}}, header)


def test_semicolon_file_with_decimal_comma_and_units_row():
    text = "# export\nZeit;Tiefe;Druck\ndate;m;bar\n" + "\n".join(
        f"01.03.2024 06:00:{s:02d};{s},5;1.00{s},0" for s in range(6))
    sn = ji.sniff(text.encode())
    assert (sn["delimiter"], sn["decimal"]) == (";", ",")
    assert sn["units_row"] == ["date", "m", "bar"] and sn["synthetic_marker"] is False
    mapping = {"columns": {"timestamp": {"column": "Zeit"}, "depth": {"column": "Tiefe", "unit": "m"},
                           "circulating_pressure": {"column": "Druck", "unit": "bar"}}, "decimal": ","}
    r = ji.parse(text.encode(), mapping, sn=sn)
    assert r.block.depth_ft[1] == pytest.approx(1.5 / 0.3048)
    assert r.block.channel("circulating_pressure_psi")[2] == pytest.approx(1002 * 14.5037738)
    assert r.qc["timestamp"]["pattern"] == "%d.%m.%Y %H:%M:%S"


def test_ambiguous_or_relative_timestamps_need_an_explicit_choice():
    rows = "\n".join(f"{s * 5},{s}" for s in range(10))
    with pytest.raises(ji.ImportProblem) as e:
        parse_text("Elapsed,Depth (ft)\n" + rows)
    assert e.value.candidates == ["elapsed_s", "excel_days"]
    base = {"columns": {"timestamp": {"column": "Elapsed"}, "depth": {"column": "Depth (ft)", "unit": "ft"}}}
    rel = parse_text("Elapsed,Depth (ft)\n" + rows, {**base, "timestamp": {"format": "elapsed_s"}})
    assert rel.block.absolute_time is False
    ab = parse_text("Elapsed,Depth (ft)\n" + rows,
                    {**base, "timestamp": {"format": "elapsed_s", "start_time": "2024-03-01T06:00:00Z"}})
    assert ab.block.absolute_time is True and ab.block.ts[0] == pytest.approx(1709272800.0)
    amb = "\n".join(f"01/02/2024 06:00:{s:02d},{s}" for s in range(10))
    with pytest.raises(ji.ImportProblem) as e:
        parse_text("Time,Depth (ft)\n" + amb)
    assert {"%m/%d/%Y %H:%M:%S", "%d/%m/%Y %H:%M:%S"} <= set(e.value.candidates)
    local = parse_text("Time,Depth (ft)\n" + amb, {
        "columns": {"timestamp": {"column": "Time"}, "depth": {"column": "Depth (ft)", "unit": "ft"}},
        "timestamp": {"format": "strftime", "pattern": "%d/%m/%Y %H:%M:%S", "utc_offset_minutes": -360}})
    assert local.block.ts[0] == pytest.approx(1706767200.0 + 6 * 3600)  # 2024-02-01 06:00 at UTC-6
    assert "UTC" in local.qc["timestamp"]["timezone_note"]


def test_spike_policy_exclude_or_keep():
    depth = [float(s) for s in range(40)]
    depth[20] = 900.0
    text = "Time,Depth (ft)\n" + "\n".join(f"2024-01-01T00:{s // 60:02d}:{s % 60:02d}Z,{d}"
                                           for s, d in enumerate(depth))
    sn = ji.sniff(text.encode())
    m = ji.suggest_mapping(sn)
    excluded = ji.parse(text.encode(), m, sn=sn)
    assert excluded.qc["spikes"]["depth"]["count"] == 1 and math.isnan(excluded.block.depth_ft[20])
    kept = ji.parse(text.encode(), {**m, "options": {"spike_policy": "keep"}}, sn=sn)
    assert kept.qc["spikes"]["depth"]["count"] == 1 and kept.block.depth_ft[20] == 900.0


def test_content_hash_ignores_file_format_but_not_data():
    rows = [(f"2024-01-01T00:00:{s:02d}Z", s * 10.0, 1000 + s) for s in range(20)]
    a = parse_text("Time,Depth (ft),CP (psi)\n" + "\n".join(f"{t},{d},{p}" for t, d, p in rows))
    b = parse_text("# other export\nCP (psi);Time;Depth (ft);Extra\n" + "\n".join(f"{p};{t};{d};x" for t, d, p in rows))
    assert a.content_sha256 == b.content_sha256 and a.raw_sha256 != b.raw_sha256
    c = parse_text("Time,Depth (ft)\n" + "\n".join(f"{t},{d + 1}" for t, d, _ in rows))
    assert c.content_sha256 != a.content_sha256


def test_binary_and_oversized_files_are_rejected():
    with pytest.raises(ji.ImportProblem, match="binary"):
        ji.sniff(b"PK\x03\x04\x00\x00binary")
    with pytest.raises(ji.ImportProblem) as e:
        ji.sniff(b"a" * (ji.MAX_IMPORT_BYTES + 1))
    assert e.value.status == 413


def test_unit_tables_match_the_edge_gateway():
    from edge_gateway.adapters import units as edge

    canonical = {v: k for k, v in js.CANONICAL_UNIT.items()}
    checked = 0
    for unit, (factor, canon) in edge._LINEAR.items():
        dim = canonical.get(canon)
        if dim is None:  # speed units are not job fields
            continue
        assert js.UNITS[dim][unit.lower()] == pytest.approx(factor, rel=1e-12), unit
        checked += 1
    assert checked >= 20
    for alias, target in edge._ALIASES.items():
        assert js.UNIT_ALIASES[alias] == target


def test_edge_channels_exist_in_the_telemetry_schema():
    from services.telemetry_schema import CANONICAL_CHANNELS

    for key, names in js.EDGE_CHANNELS_FOR_FIELD.items():
        assert key in ("depth_ft", *js.CHANNEL_KEYS)
        assert set(names) <= CANONICAL_CHANNELS, names


def test_edge_snapshots_become_an_imported_block_without_conversion():
    snaps = [
        {"ts": "2024-01-01T00:00:10Z", "channels": {"encoder_1_depth_ft": 100.0, "encoder_2_depth_ft": 102.0,
                                                     "encoder_3_depth_ft": 400.0, "circulating_pressure_psi": 2000}},
        {"ts": "2024-01-01T00:00:00Z", "channels": {"encoder_1_depth_ft": 90.0, "fluids_total_rate": 2.5}},
        {"ts": "2024-01-01T00:00:10Z", "channels": {"encoder_1_depth_ft": 999.0}},  # duplicate timestamp
        {"ts": "2024-01-01T00:00:20Z", "channels": {"wellhead_pressure_psi": 500}},
    ]
    b = js.from_edge_snapshots(snaps, source={"gateway": "unit-test"})
    assert b.origin == "imported" and b.absolute_time and b.source["kind"] == "edge_snapshot"
    assert b.ts.tolist() == [1704067200.0, 1704067210.0, 1704067220.0]
    assert b.depth_ft[0] == 90.0 and b.depth_ft[1] == 102.0 and math.isnan(b.depth_ft[2])  # median of encoders
    assert b.channel("circulating_pressure_psi")[1] == 2000 and b.channel("pump_rate_bpm")[0] == 2.5
    assert np.isnan(b.channel("wellhead_pressure_psi")[:2]).all()
