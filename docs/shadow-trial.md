# Shadow observation protocol — UNVERIFIED

Decision support only. No field trial has occurred. **Do not connect.** Use
the [offline briefing](shadow-briefing.html) for the permission discussion.
The Fleet `/shadow` page separates temporary manual logs from live observation
by user, team, job, run, rig, trial ID and map revision. Previously saved
browser-wide comparisons are not imported or erased. Enter the same codes
in the same tab to reopen a trial. The manual cards require input confirmation
and compare static head and buoyed weight only; fatigue life is withheld.
Require end-to-end bench evidence and written approvals before a field start.

## End-of-job review without the browser

Plan for a passive copy of approved rig signals, not a connection through
another application. Have OT confirm the extra load, isolation and read-only
point access. Compare each authorized export separately. If the devices share
a transducer, counter, clock or derived signal, document that dependency:
agreement tests the recording chain, not independent physical accuracy.

1. Before the job, agree on a common interval, time zone, channel definitions,
   sensor/reference independence, sampling intervals, acceptable clock skew
   and error limits. Preserve unedited originals, signed mapping notes and
   transformation history under the site's data policy. Never upload job files
   to source control. Use a distinct code per trial, source and map revision.
2. Have the authorized custodian make a consistent standalone SQLite backup of
   the **tag-map** gateway after acquisition stops. Do not copy just the main
   file of a running WAL database. The reviewer reads `telemetry_snapshots`,
   not the default outbox, browser feed, consensus or simulated cockpit.
   That table has no job ID. Confirm that the selected organization, rig and
   half-open time interval identify one run with one map and no overlapping job.
3. Obtain an approved neutral export for **one channel per source**. A
   reviewer must map the reading to the same physical quantity, units and
   sign; do not rename hook load as pipe weight or calculated head as measured
   pressure. No native third-party format is parsed. Example synthetic CSV:

```csv
trial,source,timestamp,channel,unit,value
SYNTHETIC,REF1,2026-01-01T00:00:00Z,encoder_1_depth_ft,ft,0
SYNTHETIC,REF1,2026-01-01T00:00:01Z,encoder_1_depth_ft,ft,10
```

Use ISO timestamps with offsets (up to six fractional digits). Supported
units: encoder depths `ft`, wellhead and circulating pressure `psi`, pipe
weight `lbf`, injector speed `ft/min`. Example with exact timestamp matching,
not a recommended field tolerance:

```sh
python -m edge_gateway.job_review closed.db reference.csv review-REF1-depth \
  --org bench --rig fixture --trial SYNTHETIC --source REF1 --map-revision M1 \
  --start 2026-01-01T00:00:00Z --end 2026-01-01T00:00:02Z \
  --channel encoder_1_depth_ft --window-ms 0 --confirm-inputs
```

Repeat for each source/channel in a new output directory. The window is
inclusive and must be fixed **before** seeing differences. A pair requires
exactly one candidate in both directions. The tool never fits clock shifts,
reuses a reading or fills gaps. Duplicate timestamps are rejected.
`differences.csv` preserves unmatched and ambiguous points, timestamp offsets,
historical flags and signed differences. `summary.json` records both input
SHA-256 digests, counts, mean signed difference, mean absolute difference and
maximum absolute difference over pairs only. For `e = edge − reference`,
these are `sum(e)/n`, `sum(|e|)/n`, `max(|e|)` (descriptive statistics;
see Hyndman & Athanasopoulos, [accuracy measures](https://otexts.com/fpp3/accuracy.html)).
Zero pairs means no statistics, not zero error. Inspect timing and coverage
against the planned cadence, including gaps shared by both files; neither
counts nor matching rows reveal what both missed. Historical rows support
post-job reconciliation, not evidence of live availability. Do not use output
from an interrupted run. The tool holds the selected channel in memory.

To rehearse entirely offline with synthetic archives and reference files:
`python -m pytest -q tests/edge/test_job_review.py`. No commissioning or
qualified sign-off is implied. For model validation, separately obtain
approved input histories, boundary conditions and independent measurements
or lab results; exported telemetry agreement alone cannot validate fatigue,
stress, buckling, drag or hydraulic predictions.

## Review gates

1. Obtain written site owner, operations and OT approval for scope, dates,
   isolation, read-only identity, sample load, stop authority, data recipients,
   retention and destruction. Confirm no path to control functions. Review
   browser analytics, external requests and device access before using job data.
2. The qualified engineer records the software revision, pseudonymous trial
   code, rig/run crosswalk kept separately, point-map revision, source tags,
   dimensions, sign, pressure basis, zero/datum, scaling, calibration records,
   uncertainty and independent reference. Predeclare timestamp alignment,
   maximum age, coverage and error criteria per channel. No display color
   constitutes acceptance. Confirm clock offsets before and after observation.
3. On an isolated synthetic bench, traverse adapter → SQLite → broker →
   consumer → authenticated socket → recorder → CSV. Verify units at zero,
   both travel directions and known checkpoints. Inject missing, delayed,
   duplicate, historical and bad readings, network loss, restart and full
   storage. Reconcile IDs and counts with independent logs. A simulator can
   publish MQTT: the transport does not prove origin.
4. Only after the gates above, confirm inputs and start a short observation
   with a designated observer. Stop for any unexpected equipment/network
   effect, disputed mapping, clock drift, storage failure, gaps or site request.
   Follow the approved site procedure, never the shadow display. Preserve
   gaps and restart only after review. No automatic restart.
5. Export before changing scope or closing the tab. Session storage is temporary,
   not tamper-evident; 5,000 rows include exclusions and markers, and quota can
   stop capture sooner. Keep the original export and independent reference in
   approved storage. Record missing stop markers, unmatched points and timing
   uncertainty. Do not interpolate gaps away. Have the reviewer document
   disposition, rejected intervals, residuals, revision, scope and date.
   No automatic promotion from UNVERIFIED.

## Behavioral diff and rationale

```diff
- Accept any mapped unit; keep some omitted counters through dropout.
+ Reject incompatible units, ambiguous kg load and invalid scales at tag-map startup.
+ Invalidate omitted polled counters and disconnected sources; isolate historical consensus.
- Use receipt metadata alone for cockpit freshness.
+ Use MQTT snapshot ts, exclude wrong rig, replay, non-snapshot and future frames.
- Infer percent agreement at zero; present display bands as acceptance.
+ Leave percent undefined at zero; keep the signed physical difference.
- Export unrelated job telemetry and client metadata with manual reports.
+ Restrict manual report rows to the selected job ID and omit telemetry and identities.
- Show missing fatigue history as full remaining life on the dashboard.
+ Show unknown or the unverified reel-specific damage index, not remaining life.
```

The recorder reads raw frames before cockpit simulation, channel holding or
depth correction. It compares only encoder 1 and 2 in one snapshot. Signed
difference is `d1 − d2` ft; relative difference is `100(d1 − d2)/|d2|` percent
for nonzero `d2` (arithmetic definitions, not empirical models; see NIST
Dataplot, [Relative Error](https://www.itl.nist.gov/div898/software/dataplot/refman2/auxillar/relerr.htm)
for relative error conventions). Neither channel is ground truth. Edge time
is not individual instrument time. Separate adapter snapshots are not paired.
Broadcast does not establish database persistence. Compare pressures and
loads only to independent like-for-like measurements, not static head or
buoyed weight. Fatigue requires separate cycle histories and material tests.
