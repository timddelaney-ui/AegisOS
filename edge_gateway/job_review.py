"""Offline, read-only comparison of a completed edge archive and a neutral reference CSV."""
import argparse
import csv
import hashlib
import json
import math
import re
import sqlite3
from bisect import bisect_left, bisect_right
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .channels import ENCODER_CHANNELS

UNITS = {**dict.fromkeys(ENCODER_CHANNELS, "ft"), "wellhead_pressure_psi": "psi",
         "circulating_pressure_psi": "psi", "pipe_weight_lbs": "lbf",
         "injector_speed_ft_per_min": "ft/min"}
HEADER = ["trial", "source", "timestamp", "channel", "unit", "value"]


def utc(text):
    if not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)", text):
        raise ValueError("expected ISO timestamp with explicit UTC offset, up to microseconds")
    return datetime.fromisoformat(text.replace("Z", "+00:00")).astimezone(timezone.utc)


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def edge_points(args, start, end):
    if any(Path(str(args.archive) + suffix).exists() for suffix in ("-wal", "-journal")):
        raise ValueError("use a closed, self-contained SQLite backup, not a live database")
    uri = args.archive.resolve().as_uri() + "?mode=ro&immutable=1"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        rows = db.execute("SELECT ts, channels, is_historical_sync FROM telemetry_snapshots "
                          "WHERE org_id=? AND rig_id=?", (args.org, args.rig))
        for stamp, payload, historical in rows:
            time = utc(stamp)
            if not start <= time < end:
                continue
            channels = json.loads(payload)
            if args.channel not in channels:
                continue
            value = channels[args.channel]
            if type(value) not in (int, float) or not math.isfinite(value) or historical not in (0, 1):
                raise ValueError("invalid edge value or historical flag")
            yield time, value, historical


def reference_points(args, start, end):
    with args.reference.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        if next(reader, None) != HEADER:
            raise ValueError(f"expected reference columns: {','.join(HEADER)}")
        for line, fields in enumerate(reader, 2):
            trial, source, stamp, channel, unit, raw = fields
            if (trial, source, channel, unit) != (args.trial, args.source, args.channel, UNITS[args.channel]):
                raise ValueError(f"reference row {line}: trial, source, channel or unit mismatch")
            time, value = utc(stamp), float(raw)
            if not math.isfinite(value) or not start <= time < end:
                raise ValueError(f"reference row {line}: invalid value or outside trial interval")
            yield time, value


def unique_points(points, label):
    rows = sorted(points)
    if not rows:
        raise ValueError(f"no {label} points for this selection")
    if any(a[0] == b[0] for a, b in zip(rows, rows[1:])):
        raise ValueError(f"duplicate {label} timestamp; reconcile source records first")
    return rows


def candidates(times, time, window):
    return range(bisect_left(times, time - window), bisect_right(times, time + window))


def compare(args):
    start, end = utc(args.start), utc(args.end)
    if start >= end or args.window_ms < 0:
        raise ValueError("require start < end and a nonnegative alignment window")
    window = timedelta(milliseconds=args.window_ms)
    for code in (args.trial, args.source, args.map_revision):
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", code):
            raise ValueError("use pseudonymous codes of 1-64 letters, digits, dots, underscores or hyphens")
    hashes = [digest(args.archive), digest(args.reference)]
    edge = unique_points(edge_points(args, start, end), "edge")
    ref = unique_points(reference_points(args, start, end), "reference")
    if hashes != [digest(args.archive), digest(args.reference)]:
        raise ValueError("source files changed during review")
    et, rt = [p[0] for p in edge], [p[0] for p in ref]
    used, errors = set(), []
    args.output.mkdir(exist_ok=False)
    with (args.output / "differences.csv").open("x", encoding="utf-8", newline="") as out:
        writer = csv.writer(out)
        writer.writerow(["status", "trial", "source", "channel", "unit", "pairing", "edge_utc",
                         "historical_sync", "edge_value", "reference_utc", "reference_value",
                         "edge_minus_reference_ms", "edge_minus_reference"])
        prefix = ["UNVERIFIED", args.trial, args.source, args.channel, UNITS[args.channel]]
        for time, value, historical in edge:
            matches = candidates(rt, time, window)
            # Require uniqueness in both directions. Never reuse or interpolate a reference.
            if len(matches) == 1 and len(candidates(et, rt[matches[0]], window)) == 1:
                index = matches[0]
                other, baseline = ref[index]
                error = value - baseline
                if not math.isfinite(error):
                    raise ValueError("difference overflow")
                used.add(index)
                errors.append(error)
                writer.writerow(prefix + ["paired", time.isoformat(), historical, value,
                                          other.isoformat(), baseline, (time - other) / timedelta(milliseconds=1), error])
            else:
                writer.writerow(prefix + ["ambiguous_edge" if matches else "edge_only",
                                          time.isoformat(), historical, value, None, None, None, None])
        for index, (time, value) in enumerate(ref):
            if index not in used:
                reason = "ambiguous_reference" if candidates(et, time, window) else "reference_only"
                writer.writerow(prefix + [reason, None, None, None, time.isoformat(), value, None, None])
    n = len(errors)
    summary = {
        "status": "UNVERIFIED - decision support only; qualified engineer review required",
        "trial": args.trial, "source": args.source, "map_revision": args.map_revision,
        "channel": args.channel, "unit": UNITS[args.channel], "window_ms": args.window_ms,
        "start_utc": start.isoformat(), "end_exclusive_utc": end.isoformat(),
        "archive_sha256": hashes[0], "reference_sha256": hashes[1],
        "edge_count": len(edge), "reference_count": len(ref), "paired": n,
        "unpaired_edge": len(edge) - n, "unpaired_reference": len(ref) - n,
        "historical_edge_count": sum(p[2] for p in edge),
        "mean_edge_minus_reference": math.fsum(x / n for x in errors) if n else None,
        "mean_absolute_difference": math.fsum(abs(x) / n for x in errors) if n else None,
        "maximum_absolute_difference": max(map(abs, errors), default=None),
    }
    with (args.output / "summary.json").open("x", encoding="utf-8") as out:
        json.dump(summary, out, indent=2, allow_nan=False)
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("archive", "reference", "output"):
        parser.add_argument(name, type=Path)
    for name in ("org", "rig", "trial", "source", "map-revision", "start", "end"):
        parser.add_argument("--" + name, required=True)
    parser.add_argument("--channel", choices=UNITS, required=True)
    parser.add_argument("--window-ms", required=True, type=int)
    parser.add_argument("--confirm-inputs", required=True, action="store_true",
                        help="Confirm authorization, scope, units, clocks, map and alignment window")
    args = parser.parse_args()
    try:
        summary = compare(args)
    except (ValueError, OSError, sqlite3.Error, csv.Error, OverflowError) as exc:
        parser.error(f"comparison incomplete; discard any partial output: {exc}")
    print(f"UNVERIFIED: {summary['paired']} pairs; review summary.json and differences.csv")
    if not summary["paired"]:
        parser.exit(1, "No unambiguous pairs; no agreement statistics available.\n")


if __name__ == "__main__":
    main()
