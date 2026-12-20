import csv
import json
import sys
from types import SimpleNamespace

import pytest

from edge_gateway.job_review import compare, main
from edge_gateway.store import EdgeStore


@pytest.fixture
def job(tmp_path):
    args = SimpleNamespace(archive=tmp_path / "closed.db", reference=tmp_path / "reference.csv",
                           output=tmp_path / "review", trial="SYNTHETIC", source="REF1", map_revision="M1",
                           org="bench", rig="fixture", channel="encoder_1_depth_ft", window_ms=100,
                           start="2026-01-01T00:00:00Z", end="2026-01-01T00:00:04Z")
    store = EdgeStore(str(args.archive), args.org, args.rig)
    for second, depth in [(0, 0), (1, 11), (2, 18), (4, 999)]:
        store.record_snapshots([{"ts": f"2026-01-01T00:00:0{second}Z", "channels": {args.channel: depth}}],
                               is_historical_sync=int(second == 2))
    store.close()
    args.reference.write_text(
        "trial,source,timestamp,channel,unit,value\n"
        "SYNTHETIC,REF1,2026-01-01T00:00:00Z,encoder_1_depth_ft,ft,0\n"
        "SYNTHETIC,REF1,2026-01-01T01:00:01.100+01:00,encoder_1_depth_ft,ft,10\n"
        "SYNTHETIC,REF1,2026-01-01T00:00:02Z,encoder_1_depth_ft,ft,20\n"
        "SYNTHETIC,REF1,2026-01-01T00:00:03Z,encoder_1_depth_ft,ft,30\n")
    return args


def test_completed_job_cli_preserves_sources_and_reports_unmatched(job, monkeypatch):
    before = job.archive.read_bytes(), job.reference.read_bytes()
    command = ["review", str(job.archive), str(job.reference), str(job.output)]
    for key, value in vars(job).items():
        if key not in ("archive", "reference", "output"):
            command.extend(["--" + key.replace("_", "-"), str(value)])
    monkeypatch.setattr(sys, "argv", command)
    with pytest.raises(SystemExit):
        main()
    assert not job.output.exists()
    command.append("--confirm-inputs")
    main()
    summary = json.loads((job.output / "summary.json").read_text())
    assert summary["status"].startswith("UNVERIFIED")
    assert summary["paired"] == 3 and summary["unpaired_reference"] == 1
    assert summary["edge_count"] == 3 and summary["historical_edge_count"] == 1
    assert summary["mean_edge_minus_reference"] == pytest.approx(-1 / 3)
    assert summary["mean_absolute_difference"] == 1
    assert summary["maximum_absolute_difference"] == 2
    with (job.output / "differences.csv").open() as stream:
        rows = list(csv.DictReader(stream))
    assert float(rows[1]["edge_minus_reference_ms"]) == -100
    assert rows[-1]["pairing"] == "reference_only"
    assert before == (job.archive.read_bytes(), job.reference.read_bytes())
    with pytest.raises(FileExistsError):
        compare(job)


def test_ambiguous_points_are_not_reused_or_reported_as_zero_error(job):
    job.window_ms = 1200
    summary = compare(job)
    assert summary["paired"] == 0
    assert summary["mean_absolute_difference"] is None
    assert summary["unpaired_edge"] == 3 and summary["unpaired_reference"] == 4
    assert "ambiguous_reference" in (job.output / "differences.csv").read_text()


@pytest.mark.parametrize("old,new", [("ft,0", "m,0"), ("ft,0", "ft,nan"), ("REF1", "REF2"),
                                     ("SYNTHETIC", "other"), ("00:00:00Z", "00:00:00"),
                                     ("00:00:03Z", "00:00:02Z"), ("00:00:03Z", "00:00:04Z")])
def test_reject_mixed_or_untraceable_reference(job, old, new):
    job.reference.write_text(job.reference.read_text().replace(old, new))
    with pytest.raises(ValueError):
        compare(job)
    assert not job.output.exists()
