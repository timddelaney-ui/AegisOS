# Aegis OS: colleague review

**Not ready for a general engineering demo.** Selected arithmetic agrees with synthetic reference cases, not independently observed jobs. Rehearse only the isolated sequence below; no rig, real job, operating limits or equipment decisions.

Baseline `d210562`; branch `review/engineering-demo`. **Decision support only.** Confirm source, timestamp, units, datum, geometry and inputs before interpreting any result. Do not substitute estimates for the operator's approved procedure.

## System map

| Path | Exposure and boundaries |
|---|---|
| `edge_gateway/__main__.py`, `outbox.py:298`, `backend/daq_listeners.py` | Default WITS0 and Modbus TCP listeners → durable SQLite outbox → MQTT. **Not** the OPC UA path. |
| `edge_gateway/shadow.py:46`, `adapters/`, `store.py`, `replay.py` | A tag map selects a separate acquisition, storage and acknowledged replay path including OPC UA. `modbus_tcp.py:80` sends read functions 3/4; `opcua_adapter.py:69,93` subscribes/reads. No control changes. |
| `backend/services/mqtt_{consumer,liveops}.py`, `liveops_broadcast.py`; `frontend/src/lib/{operatorConfig,cockpitTelemetry,aegisTelemetry}.js` | Telemetry, rates/volumes, depth, direction, freshness and comparisons. `/live`, `/live-ops`, `/cockpit`, shared views. Do not equate a held value with a new measurement. |
| `backend/phase1_modules.py`, `plugs_module.py`; `frontend/src/lib/{surveyInterp,wellboreGeometry}.js` | `/wellbore`, operator and shared views. Survey, annotations, offsets and plug runs. Viewing a trajectory is not a force calculation. |
| `frontend/src/lib/formulas.js`, `mock/workbookData.js`, `ctdCalculator.js` | `/app` and `/sop` share the workbook; `/ctd-calculator` is separate. Stretch, cleanout, milling, drilling, pill, two fracture paths, two sleeves, purge, kickoff, acid, squeeze, cement, abandonment, perforating and fishing. [Detailed workbook, fluids and units table](review-fluids.md). |
| `frontend/src/lib/{ctPhysics,ctSegmentStress,stressState,ctSimulator}.js`, `backend/physics/ct_string.py` | `/stress`, operator displays, simulation and separate report calculations. Independent mechanics review incomplete. |
| `backend/phase1_modules.py`, `backend/{physics,routes,services}/`, `frontend/src/lib/ctFatigue.js` | `/fatigue` and `/ct-fatigue` are distinct histories, not interchangeable estimates. Independent fatigue review incomplete. |
| `frontend/src/App.js:121–155`, `config/toolRegistry.js`; `backend/server.py`, `phase1_modules.py`, `routes/` | Job selection, workbook, logs, handover, sharing, crew, equipment, approvals, documents, schedules, time, administration. Route availability depends on role and plan. Business workflows are not verified engineering models. |

## Calculation verification: survey, telemetry and cross-screen risks

Statuses describe the baseline unless marked **now**. Correct = arithmetic on the stated domain only. Questionable = limited assumptions. Wrong = reproducible counterexample. Unverifiable = missing evidence, not assumed correct.

| Calculation | Source | Status | Evidence | Fix |
|---|---|---|---|---|
| Minimum curvature, TVD, north/east | [1], standard geometry; `phase1_modules.py:873` | correct on ordinary arcs; wrong at unsupported tie-ins | With down/N/E tangent `u=(cos I,sin I cos A,sin I sin A)`, angle `b=acos(u·v)`, displacement `L(u+v)tan(b/2)/b`. First MD 50 ft previously became TVD 0 without a tie-in. | **Now** require a zero origin and increasing MD in input order. Reject ambiguous units, missing rows, nonfinite values, out-of-range angles and antipodal tangents. Recheck existing records; no migration. |
| Dogleg and DLS | [1], `degrees(b) × 100 / ΔMD_ft` | questionable | `acos` can round a 0.00000001° turn to zero; an exact reversal has no unique plane. | **Now** `h=atan2(norm(v−u),norm(v+u))`, `b=2h`. Independent derivation: arc radius `L/b`, chord `2(L/b)sin h` along normalized bisector; limit `L` at zero. Machine-precision guard is numerical, not a physical tolerance. Near reversals still need engineering review. |
| Display coordinates and interpolation | [1,2], `surveyInterp.js`, `wellboreGeometry.js` | wrong at wrap; questionable between stations | `t=(MD−MD₁)/L`, `p=p₁+t(p₂−p₁)`, scene `(E,−TVD,−N)` centered and scaled equally. 359→1° formerly read 180° midway. For a 90° circular build, midpoint TVD is `R/√2` vs chord `R/2`. | **Now** shorter azimuth turn, no artificial minimum denominator. Still a chord, not arc interpolation. Never extrapolate endpoint-clamped coordinates for hydraulics. |
| Contact coloring | `SurveyWellbore3D.jsx:70–82` | wrong | `κ² + sin² I` adds inverse length squared and a dimensionless term. No load or friction input. | Removed contact and combined modes; DLS colors are display preferences only. |
| Depth and correlation | [2], `MainOperatorScreen.jsx:94`, `operatorConfig.js:125–142` | questionable | Marker MD = counter + offset when moving string. Speed `60 abs(Δft)/Δs`; 10 ft in 5 s = 120 ft/min. Nonpositive elapsed time yields unknown motion, but mapper can retain prior speed. | Capture datum, offset target, sign, time and quality. Viewer slider no longer writes shared reel depth or its persistent log. Validate cable stretch/slip separately. |
| Encoder agreement | [3], `edge_gateway/consensus.py`, `aegisTelemetry.js:68` | wrong for NaN | Maximum `abs(di−dj)`; median in browser. 100 and 102 ft do not exceed a 2 ft setting; 102.01 does. NaN could compare as agreement. | **Now** exclude nonfinite readings; reject invalid threshold. Browser and edge still differ on partial sets. Calibrate against counter resolution, drift and synchronization. |
| Rate/volume totals | [2], `FluidTotalizersPanel.jsx:48–80`, `aegisTelemetry.js:13` | correct for simultaneous, independent, like-unit channels | `ΣQi`, `ΣVi`, not integrated flow. Test gives 42 and 420 respectively. Panel checks completeness and common unit labels, helper alone fills omissions with zero. Edge `_vol` and panel `_volume` names and default units differ. | Verify mappings, common time basis, meter resets, aliases and instrument calibration. Never sum duplicate channels. |
| Edge conversions | [4], `adapters/units.py` | questionable | `0.3048 m=1 ft`, `42 US gal=1 bbl`, `1 psi≈6.894757 kPa`, `1 lbf≈4.448222 N`. DLS per 30 m = per 100 ft × `30/30.48`. Unknown units raise, absent units pass through; kg mass and force share `lbs` label. | Require source dimension and unit per channel; resolve mass versus force and gauge versus absolute at commissioning. |
| Dossier stress and damage | [5], `phase1_modules.py:2197–2245` | wrong as a full-string assessment | `A=π(OD²−ID²)/4`, `σh=ΔP·rm/t`, `σa=F/A`, `VM²=σh²−σhσa+σa²`. Plane stress, no radial/bending terms. First interval for every sample, missing pressure/load or damage treated as zero. `fatigue_delta` is current maximum, not a change. | Withhold report from demo. Require section/time match, common stress convention, explicit missing data, baseline and qualified limits. |

**Independent vectors.** `docs/samples/SYNTHETIC-east-lateral.csv` is an idealized trajectory, not a measured station program. Vertical 6000 ft, then 1200 ft quarter circle east, then 8000 ft straight. Radius `2400/π = 763.944 ft`; at MD 15200 ft expect TVD 6763.944 ft, east 8763.944 ft, north zero, build 7.5°/100 ft, straight DLS zero. `backend/tests/test_personal_wellbore.py` exercises both endpoints, including `1e-310` ft spacing overflow. `tests/frontend/wellboreGeometry.test.mjs` checks axis projection, nonuniform spacing, camera fit, endpoint clamps and interpolation. The built-in example below is a **different** synthetic well.

1. Sawaryn & Thorogood, [A Compendium of Directional Calculations Based on the Minimum Curvature Method](https://doi.org/10.2118/84246-PA), 2005. See also the open [ratio-factor example](https://www.drillingformulas.com/minimum-curvature-method/).
2. OpenStax, [University Physics I, §3.1](https://openstax.org/books/university-physics-volume-1/pages/3-1-position-displacement-and-average-velocity), [§14.5](https://openstax.org/books/university-physics-volume-1/pages/14-5-fluid-dynamics). Interpolation and coordinate mapping above are definitions, not correlations.
3. [NIST statistical handbook, measures of location](https://www.itl.nist.gov/div898/handbook/eda/section3/eda351.htm). Spread threshold is application policy, not a published tolerance.
4. [NIST SP 811, Appendix B](https://physics.nist.gov/cuu/pdf/sp811.pdf). US oil barrel convention, not any other barrel.
5. Roylance, [Pressure Vessels](https://web.mit.edu/course/3/3.11/www/modules/pv.pdf), thin-wall membrane theory; [Yield and Plastic Flow](https://web.mit.edu/course/3/3.11/www/modules/yield.pdf), distortion energy. Not a CT assembly rating.

## Review branch: behavior changes and reasons

Use `git diff d210562 -- backend edge_gateway frontend` for the runtime patch. Review before adoption; outputs and import compatibility intentionally change.

```diff
- Re = 7742 × ppg × ft/s × in / cP
+ Re = (ppg × kg/m³ per ppg) × (ft/s × 0.3048) × (in × 0.0254) / (cP × 0.001)
- Metric gradient and cement yield passed through; drilling unit change loaded defaults
+ Convert kPa/m and m³/sk before calculating; convert existing drilling inputs
- Missing pressure could yield a favorable verdict; gas solver suggested choke changes
+ Withhold invalid and two-phase outputs; compare liquid estimates to both gradients
- Cuttings from annular area; height-only compliance verdict; infinite reach reassurance
+ Hide standalone cuttings estimate; no compliance verdict; nonfinite reach indeterminate
- No workbook warnings implied permission; inspection changed persistent reel depth
+ Confirm revised results; keep warnings visible; separate inspection from shared depth
- Sort or skip survey rows; assume tie-in; acos; interpolate azimuth through south
+ Reject invalid input; zero datum; stable half-angle; shortest wrap; no contact proxy
- Nonfinite encoder pair could pass comparison
+ Finite pairs only, insufficient below two; no PLC commands
- Absent/reset legacy ledger rendered zero; stale data and job-only pressure could follow a reel switch
+ API flags ledger absence; UI withholds missing history, isolates inputs per reel and confirms manual writes
```

Baseline pressure losses were low by about 41% in the turbulent test; metric kickoff and cement outputs were off by factors of 22.6 and 35.3. See the fluids table for the derivation. No new fatigue coefficients, equipment limits or actuator functions. Confirmation is implemented for the workbook panel, standalone drilling and wellbore inspection, **not** every legacy output, export or alert. Legacy fatigue inputs previously saved without reel identity are not reused. Re-enter them after checking source. `has_ledger` denotes stored nodes, not a complete history. Older API responses without the flag show as unavailable; other consumers may still read the compatibility zeros.

## Priorities and effort

| Priority | Evidence / next action | Estimate |
|---|---|---|
| P0 | Reconcile fatigue histories, duplicate/correction handling, calibrated strain-life curves and section identities before any remaining-life claim. | 1–3 engineering weeks plus lab campaign |
| P0 | Separate MD/TVD through all sheets, reject incomplete geometry, align dossier and stress paths, and enforce per-input confirmation across reports, alerts, AI and shared views. `SheetContent.jsx:174–209` can still evaluate partial signals. | 1–2 weeks plus independent review |
| P1 | `operatorConfig.js:125–149` can reuse earlier readings. Preserve source, age, invalid state and missingness end-to-end; prevent stale TVD prefills outside survey bounds. | 3–5 days |
| P1 | `outbox.py` defaults to unlimited pending events, prunes published events; `store.py` retains synced history. Establish disk budget, alert, backpressure and approved archival policy. Do not discard unacknowledged samples. | 2–4 days plus outage soak |
| P1 | `/surveys` returns up to 100 full paths; cache duplicates data. Use paged metadata and fetch selected geometry. Main JS over 600 kB compressed in local build; split infrequent routes. | 2–4 days |
| P1 | Sign-in, entitlements and first-use dialogs can exceed three actions. From an eligible signed-in shell: Calc → 3D Wellbore Viewer → confirm. Missing survey, saved-data refresh and upload feedback need testing under network loss. | 1–2 days |
| P2 | Small toolbar text, canvas-only plug selection and reliance on color remain. Provide a keyboard-accessible plug list, high-contrast daylight theme, larger text and non-color DLS cues; test with crew PPE. | 2–4 days |

**Efficiency evidence.** Renderer formerly revalidated and walked the entire array per sample. One validation plus binary search takes at most 20 depth reads for the tested 16,385-station lookup; exact equality against a linear reference at all demo stations and intermediate samples except intentionally corrected edge cases. Camera fit no longer spreads a large array into arguments. Old SQLite index required a temporary sort. In a local in-memory comparison of 100 oldest-ready queries over 20,000 ready rows, old/new were 0.397/0.00020 s. This excludes writes, disk and transport. Added pending-only index has write cost and may scan many deferred retries. A 300-event test compares every eligible ID and payload against a sort including timestamp ties and a deferred retry.

**Field UX evidence.** Isolated browser fixture with the real viewer and synthetic empty account, not full sign-in. At 1366×768, 768×1024 and 375×812: canvas mounted, no horizontal document overflow, 48 px depth control, MD 14233 → TVD 7007 ft. Moved clipped phone warning out of header. Browser reported GPU readback stalls; no errors on final fresh fixture load. No physical gloves, sunlight, battery, assistive technology or rugged-PC testing.

## Ten-minute rehearsal

Use a fresh, authorized **synthetic-only** account and browser profile, empty well list, no real rig, team, outbound sharing, analytics collection or notifications. Verify isolation first; if unavailable use local tests only. Do not seed a shared workspace. Do not use customer names or screenshots.

| Minutes | Show and say |
|---|---|
| 0–2 | Calc → 3D Wellbore Viewer. Read the synthetic label, confirm units. Start with Side, then Plan, Fit and 3D. Explain MD follows the path; TVD measures vertical displacement. |
| 2–4 | Inspect the build, then the lateral beyond 8000 ft MD. The built-in vertical section is 6357 ft and radius 650 ft, so TVD settles at 7007 ft. Inspect a simulated plug. Change units, reconfirm. No live bit or drag calculation. |
| 4–6 | Show the separate synthetic CSV and quarter-circle check above. Use the offline API test, not a team upload. Explain why a missing station or nonzero tie-in is rejected. |
| 6–8 | Show the SI test case in the fluids table, not a job design. Confirm units. Explain how the old factor changed friction. Show missing rate withholds standalone output. No pressure recommendation. |
| 8–9 | Show local SQLite restart and ordering tests. Explain that stored events are not proof of sensor accuracy or delivery to a specific field installation. |
| 9–10 | Show limitations, invite comparison to an independently reduced job and ask which measurements resolve disagreement. Skip fatigue life, pressure limits, reach, treatment advice, AI, reports and live connections. |

**Skeptical questions.** Is the well measured? No. Can the colors establish limits? No. Does the gateway operate machinery? No control functions in the reviewed paths. Does replay prove no loss? No; test outages and acknowledgements end-to-end. Can I use this to retire or keep a string, set pressure or predict lockup? No. Does matching a textbook prove a field prediction? No; assumptions, calibration and independent validation remain.

**Evidence to obtain with permission.** Anonymized synchronized raw counters, timestamps, quality flags, depth references, reset/offset history and outage logs; independent survey solution with datum, north reference and uncertainty; full-scale bend-to-failure tests by lot, weld, pressure, radius and measured wall/ovality with corrosion/erosion inspections and cut history; pressure/load proof data and manufacturer-authorized ratings; measured pickup/slackoff, injector/stripper loads, buoyancy, reach and stall observations; calibrated fluid density, rheograms, temperature, rates, pressure taps and returns by section. Record instrument uncertainties and define acceptance criteria with the responsible engineer **before** comparing held-out jobs.

## Distribution and originality

No distribution license found. Do not infer reuse rights from visibility. Existing terms/advisories are not a validation record. Tracked `.screenshots/`, `test_reports/`, `memory/PRD.md`, `plan/plan.md`, `auth_testing.md`, `test_result.md` and environment examples require owner review before sharing. A limited tracked-text key/token pattern check did not establish that history, binaries or data are clear. No customer provenance clearance. Review external analytics, font loads, consent and redaction before a connected presentation.

No commercial reference screens were used. Standard engineering names and equations are not evidence of copying. Spreadsheet-style chrome (`ExcelHeader.jsx`, `FormulaBar.jsx`, `SheetTabs.jsx`) and the “egg” label in `toolRegistry.js` warrant design review: prefer a task-first input card, assumptions drawer and **Stress interaction plot**. Give reports an independent layout with source, input timestamp, uncertainty and reviewer fields. Public previews no longer claim compliance or a trial. Product and legacy names, icons, screenshots, imported tables, document rights, licensing and trade dress require legal advice; this is not an IP clearance.
