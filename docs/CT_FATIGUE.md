# CT fatigue tracking and DAQ job import

> **UNVALIDATED.** Bend counts and fatigue damage are engineering estimates from a model that has
> not been benchmarked against full-scale coiled-tubing fatigue tests or a qualified tracking
> system. Fatigue coefficients are user-supplied. Do not use the results as the sole basis for pipe
> retirement, cutting or job decisions. Every API response, events CSV and screen carries this label.

The feature only reads recorded data and computes estimates. Nothing in it writes to a PLC, an OPC
UA server or any controller.

- Screen: **CT Fatigue · Job Import** (`/ct-fatigue`), tabs Damage, Import CSV, String Setup,
  History & cuts, Manual job. Same entitlement as reel fatigue (`reel_fatigue`, Field Pilot and up).
- API: `/api/ct-fatigue/*`, gated with the Field Pilot prefixes in `backend/server.py`.

| Code | Purpose |
|---|---|
| `backend/services/job_samples.py` | Common job-sample format (`SampleBlock`), units, origins, edge snapshot adapter |
| `backend/services/job_import.py` | CSV sniffing, column/unit mapping, parsing, QC flags |
| `backend/physics/ct_string.py` | String model (taper, sections, reel layers, surface path), bend event detection, damage, cuts |
| `backend/physics/fatigue_models.py` | Swappable fatigue-model interface, models, pressure derating, citations |
| `backend/routes/ct_fatigue.py` | API, storage, duplicate blocking, origin rules, undo, audit |
| `frontend/src/pages/CTFatiguePage.jsx`, `frontend/src/components/ctfatigue/` | UI |
| `backend/scripts/generate_synthetic_ct_job.py`, `docs/samples/synthetic_ct_job.csv` | Synthetic sample job |

## Quick start with the synthetic sample

1. **Reels**: create a reel and tick **Sandbox**. The sample is synthetic, so it imports as
   `simulated`, and simulated data is accepted only on sandbox reels. Use a length of at least
   9,000 ft and enter the taper (OD, wall and grade per interval).
2. **CT Fatigue → String Setup** (supervisor): confirm the taper, then enter the reel core diameter,
   wraps per layer, gooseneck radius and arc, both surface path lengths, Young's modulus, section
   length, and a fatigue model with coefficients **and their source**. Nothing is pre-filled.
3. **Import CSV**: choose `docs/samples/synthetic_ct_job.csv`. The mapping and units (m, kPa, daN,
   m³/min, m³) are suggested from the headers; review them, set the BHA length (30 ft) and preview.
4. Review the QC flags, tick the acknowledgement and commit.
5. **Damage** shows damage along the string, stacked by origin. **History & cuts** lists the job
   with undo.

Expected preview. Counts are pinned by `backend/tests/test_ct_job_import.py`; line numbers are
stable because CI checks the file against its seeded generator (`--check`).

| Check | Result |
|---|---|
| Rows read / used | 1,762 / 1,760 (duplicate-timestamp rows dropped) |
| Origin | forced to `simulated` (leading `# SYNTHETIC` comment) |
| Gaps | 1: 190 s between lines 407 and 408 (threshold 5 × the 10 s median step) |
| Spikes | 2: depth at line 1338, circulating pressure at line 846 (excluded) |
| Duplicates | 1 exact (line 1008), 1 conflicting (line 621); first row kept |
| Out of order | 1 (line 1539); sorted into place |
| Missing | 7: depth line 721, circulating pressure line 987, wellhead pressure lines 238–242 |
| Invalid | 1: weight line 1023 |
| **Total flags** | **14** |
| Depth / duration | 0–2,400 m (7,874 ft); 4 h 56 min |

## Common data format (and the future OPC UA feed)

Every source is converted to one `SampleBlock` before bend counting, so the fatigue engine never sees
source-specific columns or units. Canonical units are imperial and match
`edge_gateway/adapters/units.py` (a parity test guards this); missing values are NaN.

| Field | Key | Unit | Required |
|---|---|---|---|
| Timestamp | `ts` | s (epoch, or elapsed when the file has no date) | yes |
| Depth | `depth_ft` | ft | yes |
| Circulating pressure | `circulating_pressure_psi` | psi | no |
| Wellhead pressure | `wellhead_pressure_psi` | psi | no |
| Weight | `pipe_weight_lbs` | lbf | no |
| Pump rate | `pump_rate_bpm` | bbl/min | no |
| Volume | `volume_bbl` | bbl | no |

| Source | Path into `commit_block()` | Origin |
|---|---|---|
| CSV / DAQ export | `job_import.parse` | `imported` (or `simulated`) |
| Manual entry | `block_from_records` | `manual` (or `simulated` on a sandbox reel) |
| Edge gateway, e.g. Siemens OPC UA (not wired yet) | `from_edge_snapshots` | `imported` |

To add a fleet OPC UA feed later:

1. Configure the existing edge `OpcUaAdapter`. It only reads or subscribes, and it rejects
   unsecured endpoints except on explicitly enabled localhost.
2. Map tags to the canonical channels in a tag map. Depth uses the median of
   `encoder_{1,2,3}_depth_ft`; pump rate and volume come from `fluids_total_rate` and
   `fluids_total_vol`.
3. Pass a job's `TelemetrySnapshot` records to `from_edge_snapshots()`, then to the same
   `commit_block()`.

Not built yet: the route and the rule that splits a continuous feed into jobs. No step in this path
writes to equipment.

## CSV import

1. `POST /import/inspect` detects the encoding, delimiter, decimal mark, header row and units row,
   suggests a mapping and reports an already-imported file.
2. `POST /import/preview` parses the file and returns QC, bend events and damage. It writes nothing.
3. `POST /import/commit` stores the job. If QC flagged anything, the request needs `acknowledge_qc`.

Mapping rules:

- Timestamp and depth are required. Every mapped numeric column needs an explicit unit; nothing is
  assumed. Accepted units:
  - length: ft, m, in
  - pressure: psi, kPa, MPa, bar
  - force: lbs, klbs, kN, daN, kg
  - rate: bbl/min, bbl/h, m³/min, m³/h, gal/min, L/min
  - volume: bbl, m³, gal, L
- Time formats: ISO, epoch s, epoch ms, elapsed s, Excel days, or a strftime pattern. If the format
  is ambiguous (day/month order, or plain numbers that could be elapsed seconds or Excel days), the
  user must choose. A separate date column and a UTC offset are supported.
- Mappings are saved per team (`/mappings`). Inspect lists them with the ones whose columns all
  exist in the file's header first.

| QC flag | Rule | Effect |
|---|---|---|
| Unparseable timestamp | value cannot be read with the chosen format | row dropped |
| Out of order | timestamp earlier than one before it | sorted into place (stable) |
| Duplicates | repeated timestamp, `exact` (same values) or `conflicting` | first row kept |
| Missing | empty or a null token (`-999.25`, `N/A`, `-`, …) | NaN |
| Invalid | not a number | NaN |
| Spike | single-sample out-and-back step > k × 1.4826 × MAD of steps (k = 10), floored at 1 % of the p1–p99 range | excluded (default) |
| Gap | step > 5 × median step | kept; bend counts across a gap are a lower bound |

**Re-import is blocked.** Within a team, an applied job cannot be committed again if it has the same
raw-file SHA-256 or the same canonical time and depth content (enforced by unique partial MongoDB
indexes), or if its absolute time range overlaps an applied job on the same reel. The API returns
409 with `duplicate_of`. Undoing the job allows a re-import.

## String setup (no defaults)

`PUT /reels/{id}/setup` (supervisor). Every save is a numbered revision with a reason
(`ct_setup_history`).

| Field | Unit | Range | Note |
|---|---|---|---|
| Taper intervals | ft, in | — | start/end from the current core end, OD, wall, grade, optional SMYS |
| `section_length_ft` | ft | 1–500 | locked while jobs are applied |
| `reel_core_diameter_in` | in | 12–400 | drum diameter |
| `wraps_per_layer` | wraps | 1–500 | "wraps" is read as wraps per layer |
| `gooseneck_radius_in` | in | 12–600 | to the pipe centreline |
| `gooseneck_arc_deg` | deg | 1–180 | arc the pipe wraps |
| `ref_to_gooseneck_ft` | ft | 0–500 | pipe path from depth datum (depth 0) to lower gooseneck tangent |
| `gooseneck_to_reel_ft` | ft | 0–1000 | pipe path from upper gooseneck tangent to the reel spool-off point |
| `youngs_modulus_psi` | psi | 1e6–5e7 | confirm for the material |
| `reversal_deadband_ft` | ft | 0–50 | optional; ignores smaller depth reversals (encoder jitter) |
| Welds | ft, factor | factor in (0, 1] | life factor applied to the section holding the weld |
| Prior fatigue | ft, fraction | 0–5 | existing damage over a material range (shown as "prior") |
| Fatigue model | — | — | model id, coefficients and `coefficient_source` |
| Pressure derating | — | factor in (0, 1] | optional user table with source |

- No default pipe is used. A grade outside the built-in table (QT-800/900/1000, CT-80/90/100/110)
  needs an explicit SMYS.
- The Reels manager may hold defaults: a missing grade is stored as QT-900. So String Setup must
  confirm the taper once, and again whenever the reel's length or taper changes (`taper_hash`).
  Until then, imports cannot be committed and the damage view lists the problems instead of results.
- After a job is applied, the string length can only change through a cut. A change to E, the
  model, the derating, welds or prior fatigue re-evaluates all history, so it needs
  `reevaluate_history`.
- Reel layers are built from the core: layer *k* has bend radius core/2 + (*k* − ½)·OD and holds
  wraps × 2π·radius of pipe. The core end is the innermost layer.

## Bend counting

**Material coordinate.** Position *c* (ft) is measured along the pipe from the **original**
core end, and section *i* is [*i*·Δx, (*i*+1)·Δx). A cut removes material from one end but never
renumbers the remaining pipe, so every section keeps its history.

**Surface path.** Distances are measured along the pipe above the depth datum:

- lower gooseneck tangent: P_gl = `ref_to_gooseneck_ft`
- upper gooseneck tangent: P_gu = P_gl + R_gn·θ
- reel spool-off point: P_reel = P_gu + `gooseneck_to_reel_ft`

With pipe-end depth D = DAQ depth − BHA length, material *c* sits at path position
p = (c_hi − c) − D, where c_hi is the live downhole end.

**Events.** Depth is split into monotonic runs at confirmed reversals (a zig-zag filter with the
deadband). In each run, every piece of material that crosses a boundary gets one event, which is
half a cycle:

| Boundary | Running in (depth ↑) | Pulling out (depth ↓) |
|---|---|---|
| P_reel | reel straighten | reel bend |
| P_gu | gooseneck bend | gooseneck straighten |
| P_gl | gooseneck straighten | gooseneck bend |

- Pipe that passes all three boundaries on a full trip in and out gets 6 events (3 cycles).
- Short cycles, such as reciprocation, wiper trips and partial pulls, count exactly the pipe that
  crosses a boundary. Runs that reverse before travelling the reel-to-datum path (`short_runs`) or
  one section (`micro_runs`) are reported, and their events are still counted. If micro runs are
  encoder jitter, set a deadband.
- Each event records its time and depth, the material position, the bend radius (reel layer radius
  or gooseneck radius), and the circulating and wellhead pressures interpolated at the event time.
- A section takes the events of its worst point, so counts at a run's turnaround are conservative.
- Depth that would pull the core end off the reel (D > length − P_reel) is rejected as a mapping,
  unit or BHA error.

**Limitations.**

- Pipe within P_gl of the downhole end does not normally reach the gooseneck during a recorded job
  (only if the pipe end is pulled above the depth datum).
- Rig-up stabbing and mill spooling are not in the trace. Enter them as prior fatigue or as a
  manual job.
- Reversals inside a data gap are invisible, so counts across gaps are a lower bound.

## Fatigue models (swappable, plastic strain)

Each event is a half cycle with geometric outer-fibre strain range Δε = r_o / R. Damage uses the
Palmgren–Miner rule:

D_section = prior + Σ_events 0.5 / (N_f(Δε) × LF_pressure × LF_weld)

The model works in strain because CT yields on every reel and gooseneck bend. The old elastic stress
E·r_o/R is meaningless there: on a 48 in radius, 2 in pipe is at 2.08 % strain against a 0.30 % yield
strain.

**Interface.** `fatigue_models.FatigueModel` defines `validate_params`,
`cycles_to_failure(strain_range, smys_psi=, youngs_modulus_psi=)`, `out_of_range` and `describe`.
To add a model, subclass it and register it in `MODELS`. The String Setup form is built from
`GET /models`, so it needs no UI change.

| `model_id` | Equation | Parameters |
|---|---|---|
| `coffin_manson_plastic` | Δε_p = max(Δε − 2σ_y/E, 0) (Masing, elastic–perfectly plastic); Δε_p/2 = ε_f′(2N_f)^c | ε_f′, c, optional cyclic yield (else section SMYS) |
| `strain_life_total` | Δε/2 = (σ_f′/E)(2N_f)^b + ε_f′(2N_f)^c, solved by bisection; 2N_f ≥ 10¹⁵ is infinite life | σ_f′, b, ε_f′, c |
| `tabulated` | log–log interpolation of user (Δε, N_f) points; clamped below the first point, extrapolated and flagged above the last | points |

- **No coefficients are built in** (`default_coefficients: null`). Every model needs a
  `coefficient_source`, such as supplier test data or a lab report, and it is shown with the
  results.
- The citations cover only the equation forms: Coffin (1954), Manson (1953), Basquin (1910),
  Morrow (1965), Masing (1926), Palmgren (1924), Miner (1945), Lamé (Timoshenko & Goodier), and
  API RP 5C7 for general guidance. Full references are in `CITATIONS`.
- CT-specific empirical models used by commercial fatigue software are not included because their
  coefficients are not public. Add one as a new model with its cited source.
- **Pressure** is not modelled unless the user enters a derating table: life factor against Lamé
  inner-wall hoop stress / SMYS, or against pressure. It uses the circulating pressure at each event
  as the internal pressure at the bend; wellhead pressure is recorded but not used. Without a table,
  results warn "Pressure effect NOT modeled". Events with no pressure take the most severe factor
  and are counted.
- A section that straddles a taper change takes the largest OD, the thinnest wall and the lowest
  SMYS.

## Storage, history and undo

| Collection | Content |
|---|---|
| `ct_jobs` | one document per job: origin, status (`applied` / `undone`), hashes, QC, mapping, parameters, summary |
| `ct_job_events` | columnar event chunks (5,000 per document) |
| `ct_reel_damage` | per-reel cache: per-section damage by origin, event counts, peak pressure |
| `ct_cuts` | cuts with the pre-cut snapshot |
| `ct_setup_history` | String Setup revisions |
| `ct_import_mappings` | saved column/unit mappings |

- Cumulative damage per section = prior + Σ applied jobs. It is recomputed from the stored events
  whenever the setup, taper or set of applied jobs changes, so undo and model changes stay
  consistent.
- **Undo a job** (supervisor, reason ≥ 3 characters): the job and its events are kept for audit,
  the status becomes `undone` and the totals are recomputed.
- **Cuts** (supervisor, at the downhole or core end): removed sections keep their damage (shown grey
  on the chart) and their OD, wall and SMYS at the time of the cut. Only the latest cut can be
  undone, and only if no job was applied and the string was not changed after it.
- Job commits, undos, cuts and setup changes are written to the audit log. Deleting a reel deletes
  its CT fatigue data.
- `GET /jobs/{id}/events.csv` exports every event with its strain range, N_f and damage.

## Origins: imported, manual, simulated

- `imported`: DAQ/CSV (and the future edge feed). `manual`: hand-entered traces; prior fatigue is
  shown as prior (manual).
- `simulated` is accepted **only on sandbox reels**. The sandbox flag is set when a reel is created
  and cannot be changed later. The API rejects simulated data on a real reel (400), and a file whose
  leading comments contain "SYNTHETIC" is always treated as simulated.
- The damage chart stacks the origins in separate colours. Real reels show prior, imported and
  manual; sandbox reels also show simulated, under a SANDBOX warning.

## API summary

| Method and path | Role |
|---|---|
| `GET /models` | models, citations, setup fields, grades, units, validation note |
| `GET /reels/{id}`, `PUT /reels/{id}/setup` | String Setup state / save (supervisor) |
| `POST /reels/{id}/cuts`, `POST /cuts/{id}/undo` | record / undo a cut (supervisor) |
| `GET/POST /mappings`, `DELETE /mappings/{id}` | saved mappings |
| `POST /import/inspect`, `/import/preview`, `/import/commit` | CSV import (multipart) |
| `POST /reels/{id}/manual-job` | manual depth trace |
| `GET /reels/{id}/damage[?job_id=]` | cumulative damage, optional per-job overlay |
| `GET /reels/{id}/history` | jobs, cuts, setup revisions |
| `GET /jobs/{id}`, `/jobs/{id}/events`, `/jobs/{id}/events.csv` | job detail and events |
| `POST /jobs/{id}/undo` | undo (supervisor) |

Errors return `detail` as a string, or as `{message, problems, requires, duplicate_of}`.

## Stress panels: one source of inputs

The Von Mises page has an envelope ("egg") and a CT segment workbench. They used different inputs:

- **Different pipe.** The workbench hard-coded 2 in × 0.157 in, E = 200 GPa, SMYS 620.5 MPa. The egg
  silently defaulted to 2 in × 0.175 in QT-900.
- **Different units and state.** The workbench kept its own SI state (80 MPa, 4 kN, 24 m) with
  fixed-SI sliders that ignored the unit switch. The egg used the user's units.
- **Elastic bending.** The workbench used σ_b = E·r_o/R. At a real 48 in reel radius that is about
  4,170 MPa (6.7 × SMYS). It only looks plausible at radii like **90 m** (56 MPa), tens of times
  larger than real reel and gooseneck radii (about 1–2.5 m).
- **133 MPa** (19,300 psi) on the 0–140 MPa slider is above the internal yield pressure of 2 in CT
  (inner-wall Lamé stresses, Von Mises, no axial load): 13,910 psi (95.9 MPa) at 0.157 in wall and
  15,445 psi (106.5 MPa) at 0.175 in, both 90 ksi.

Fix:

- Both panels now read one imperial state, `hooks/useStressInputs.js` and `lib/stressInputs.js`,
  and display it in the user's units.
- The pipe comes from the active reel interval at the selected depth or from explicit manual entry,
  never from a default. Bend radii come only from the reel's String Setup.
- The bend is checked as strain (r_o/R against SMYS/E). A plastic bend reports no elastic stress and
  points to CT Fatigue.

Still to align, outside this change:

- the Cockpit envelope and fatigue cards' fallbacks
- the `triaxialVonMises` `smys || 90000` default
- the Reels backend's QT-900 grade default and its 90 ksi `_default_smys` for unknown grades

CT Fatigue never uses these silently because it requires taper confirmation.

## Tests

- Backend:
  - `test_ct_fatigue_models.py`: models, no-default rule, derating
  - `test_ct_bending.py`: event geometry, short cycles, deadband, cuts
  - `test_ct_job_import.py`: mapping, units, QC, sample reproducibility, edge snapshots
  - `test_ct_fatigue_routes.py`: API, duplicates, origins/sandbox, undo, cuts
- Frontend:
  - `lib/__tests__/ctFatigue|stressInputs|ctSegmentStress`
  - `components/ctfatigue/__tests__/*`
  - `CTSegmentStressWorkbench.test.jsx`, `pages/__tests__/CTFatiguePage|VonMisesPage.inputs`

Regenerate the sample with `python backend/scripts/generate_synthetic_ct_job.py`. CI runs it with
`--check`.
