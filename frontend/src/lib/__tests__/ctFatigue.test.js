jest.mock("../../api/client", () => ({ api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() } }));
jest.mock("../../context/AuthContext", () => ({ API: "/api" }));

import { api } from "../../api/client";
import {
  apiError, applyTimestampCandidate, cleanMapping, ctApi, damageBins, errorText, importForm, niceCeil, niceTicks,
  pairsText, parseManualPoints, parsePairs, qcFlags, refPosition, setupBodyFromForm, setupFormFromState,
} from "../ctFatigue";

// QC block as returned for docs/samples/synthetic_ct_job.csv (flag_total 14).
const SAMPLE_QC = {
  flag_total: 14,
  timestamp_unparseable: { count: 0, lines: [] },
  out_of_order: { count: 1, lines: [1539] },
  duplicates: { exact: { count: 1, lines: [1008] }, conflicting: { count: 1, lines: [621] }, policy: "first row kept" },
  gaps: { count: 1, threshold_s: 50, items: [{ duration_s: 190, line_before: 407, line_after: 408 }] },
  missing: { depth: { count: 1, lines: [721] }, circulating_pressure: { count: 1, lines: [987] }, wellhead_pressure: { count: 5, lines: [238, 239, 240, 241, 242] }, weight: { count: 0, lines: [] } },
  invalid: { depth: { count: 0, lines: [] }, weight: { count: 1, lines: [1023] } },
  spikes: { depth: { count: 1, lines: [1338], excluded: true }, circulating_pressure: { count: 1, lines: [846], excluded: true } },
};

const MODELS = [
  { model_id: "coffin_manson_plastic", parameters: [
    { name: "fatigue_ductility_coefficient", unit: "-", required: true },
    { name: "fatigue_ductility_exponent", unit: "-", required: true },
    { name: "cyclic_yield_strength_psi", unit: "psi", required: false },
    { name: "coefficient_source", unit: "text", required: true, description: "Source of the coefficients" },
  ] },
  { model_id: "tabulated", parameters: [
    { name: "points", unit: "[[strain, N_f]]", required: true },
    { name: "coefficient_source", unit: "text", required: true },
  ] },
];

describe("QC flags", () => {
  test("rows add up to flag_total and carry line numbers", () => {
    const rows = qcFlags(SAMPLE_QC, { wellhead_pressure: "Wellhead pressure" });
    expect(rows.reduce((s, r) => s + r.count, 0)).toBe(14);
    expect(rows.find((r) => r.key === "missing_wellhead_pressure")).toMatchObject({ label: "Missing Wellhead pressure", count: 5 });
    expect(rows.find((r) => r.key === "gaps").detail).toBe("3.2 min after line 407");
    expect(rows.find((r) => r.key === "spikes_depth").label).toMatch(/excluded/);
    expect(qcFlags(null)).toEqual([]);
  });
});

describe("damageBins", () => {
  test("each bar is the worst section in its range and live sections beat removed ones", () => {
    const bins = damageBins({
      sectionLengthFt: 10,
      live: [false, true, true, true],
      stacks: { prior: [0.9, 0.1, null, 0.05], imported: [0, 0.2, 0.5, 0] },
      keys: ["prior", "imported"],
      overlay: [0.3, 0.1, 0.4, null],
      maxBins: 2,
    });
    expect(bins).toHaveLength(2);
    expect(bins[0]).toMatchObject({ start_ft: 0, end_ft: 20, section: 1, live: true, overlay: 0.3 });
    expect(bins[0].total).toBeCloseTo(0.3, 12);
    expect(bins[1]).toMatchObject({ section: 2, values: { prior: 0, imported: 0.5 }, overlay: 0.4 });
  });

  test("an all-removed bin still shows its worst damage, and empty input gives no bins", () => {
    const [b] = damageBins({ sectionLengthFt: 5, live: [false, false], stacks: { prior: [0.2, 0.6] }, keys: ["prior"], maxBins: 1 });
    expect(b).toMatchObject({ live: false, section: 1, total: 0.6 });
    expect(damageBins({ sectionLengthFt: 0, stacks: { prior: [1] } })).toEqual([]);
  });
});

describe("manual depth trace", () => {
  test("converts display units, keeps blanks and comments", () => {
    const text = "# metric trace\n0, 0\n1000,,2.5\n500 ; - ; 1\n\n200\t10\t\t";
    const { points, errors } = parseManualPoints(text, { toDepthFt: (m) => m / 0.3048, toPsi: (mpa) => mpa * 145 });
    expect(errors).toEqual([]);
    expect(points).toHaveLength(4);
    expect(points[1]).toEqual({ depth_ft: 1000 / 0.3048, wellhead_pressure_psi: 362.5 });
    expect(points[2]).toEqual({ depth_ft: 500 / 0.3048, wellhead_pressure_psi: 145 });
    expect(points[3]).toEqual({ depth_ft: 200 / 0.3048, circulating_pressure_psi: 1450 });
  });

  test("reports bad lines, mixed times and too few points", () => {
    expect(parseManualPoints("1,2,3,4,5\n2").errors[0]).toMatch(/line 1: at most 4/);
    expect(parseManualPoints("abc\n1").errors[0]).toMatch(/line 1: values must be numbers/);
    expect(parseManualPoints(",5\n1").errors[0]).toMatch(/depth is required/);
    expect(parseManualPoints("0,,,0\n10").errors[0]).toMatch(/time for every point/);
    expect(parseManualPoints("10").errors).toEqual(["Enter at least 2 points."]);
    expect(parseManualPoints("0 1 2 0\n10 1 2 60").points[1]).toEqual({ depth_ft: 10, circulating_pressure_psi: 1, wellhead_pressure_psi: 2, ts: 60 });
  });

  test("pairs round-trip and reject anything but two numbers", () => {
    const { pairs, errors } = parsePairs("0.01, 1000\n0.02 200\n# note");
    expect(errors).toEqual([]);
    expect(pairs).toEqual([[0.01, 1000], [0.02, 200]]);
    expect(parsePairs(pairsText(pairs)).pairs).toEqual(pairs);
    expect(parsePairs("1,2,3\nx,1").errors).toHaveLength(2);
  });
});

describe("String Setup form", () => {
  const filled = () => ({
    ...setupFormFromState({ reel: { total_length_ft: 15000, intervals: [{ start_md_ft: 0, end_md_ft: 15000, od_in: 2, wt_in: 0.175, grade: "QT-900" }] } }),
    section_length_ft: 10, reel_core_diameter_in: 96, model_id: "coffin_manson_plastic",
    params: { fatigue_ductility_coefficient: 0.5, fatigue_ductility_exponent: -0.6, coefficient_source: "Supplier test report 123" },
  });

  test("an empty state has no defaults", () => {
    const f = setupFormFromState({});
    expect(f.section_length_ft).toBeNull();
    expect(f.youngs_modulus_psi).toBeNull();
    expect(f.model_id).toBe("");
    expect(f.intervals).toEqual([]);
  });

  test("requires a model and a coefficient source", () => {
    expect(setupBodyFromForm(setupFormFromState({}), { models: MODELS }).errors).toContain("Choose a fatigue model.");
    const f = filled();
    f.params.coefficient_source = "  ";
    expect(setupBodyFromForm(f, { models: MODELS }).errors.join(" ")).toMatch(/Source of the coefficients is required/);
  });

  test("builds the PUT body, omits the taper unless confirmed and strips row keys", () => {
    const f = filled();
    f.welds = [{ _k: "row9", position_ft: 120, life_factor: 0.8, label: "" }];
    const { body, errors } = setupBodyFromForm(f, { models: MODELS, reason: "new reel" });
    expect(errors).toEqual([]);
    expect(body).not.toHaveProperty("taper");
    expect(body.fatigue_model).toEqual({ model_id: "coffin_manson_plastic", params: { fatigue_ductility_coefficient: 0.5, fatigue_ductility_exponent: -0.6, coefficient_source: "Supplier test report 123" } });
    expect(body.welds).toEqual([{ position_ft: 120, life_factor: 0.8, label: "" }]);
    expect(body).toMatchObject({ section_length_ft: 10, reel_core_diameter_in: 96, gooseneck_radius_in: null, pressure_derating: null, reevaluate_history: false, reason: "new reel" });

    const withTaper = setupBodyFromForm(f, { models: MODELS, includeTaper: true, reevaluate: true }).body;
    expect(withTaper.taper).toEqual({ total_length_ft: 15000, intervals: [{ start_md_ft: 0, end_md_ft: 15000, od_in: 2, wt_in: 0.175, grade: "QT-900" }] });
    expect(withTaper.reevaluate_history).toBe(true);
  });

  test("taper rows need a grade and numbers; derating needs a basis; tabulated curves are parsed", () => {
    const f = filled();
    f.intervals[0].grade = "";
    f.derating_enabled = true;
    f.derating_points_text = "0, 1\n0.5";
    const { errors } = setupBodyFromForm(f, { models: MODELS, includeTaper: true });
    expect(errors).toEqual(expect.arrayContaining([
      "Taper interval 1: grade is required.", "Pressure derating: choose the basis.", "Pressure derating line 2: expected two numbers",
    ]));
    const t = { ...filled(), model_id: "tabulated", points_text: "0.01, 5000\n0.02, 900", params: { coefficient_source: "Lab data" } };
    expect(setupBodyFromForm(t, { models: MODELS }).body.fatigue_model.params).toEqual({ points: [[0.01, 5000], [0.02, 900]], coefficient_source: "Lab data" });
  });
});

describe("API helpers", () => {
  test("apiError handles dict, pydantic list, string and network errors", () => {
    const dict = apiError({ response: { status: 409, data: { detail: { message: "Dup", problems: ["a"], requires: "acknowledge_qc", duplicate_of: { job_id: "j1" } } } } });
    expect(dict).toMatchObject({ status: 409, message: "Dup", problems: ["a"], requires: "acknowledge_qc", duplicate_of: { job_id: "j1" } });
    expect(apiError({ response: { status: 422, data: { detail: [{ loc: ["body", "points", 0], msg: "bad" }] } } }).problems).toEqual(["points.0: bad"]);
    expect(apiError({ response: { status: 404, data: { detail: "Not found" } } }).message).toBe("Not found");
    expect(apiError(new Error("boom")).message).toMatch(/Network error/);
    expect(errorText({ response: { data: { detail: { message: "Bad", problems: ["x", "y"] } } } })).toBe("Bad x y");
  });

  test("mapping clean-up drops UI fields and unmapped columns; timestamp candidates switch format", () => {
    const m = cleanMapping({
      columns: { timestamp: { column: "Time", confidence: "high" }, depth: { column: "Depth (m)", unit: "m", confidence: "low" }, weight: { column: "" } },
      timestamp: { format: "auto", utc_offset_minutes: "60" }, options: { spike_k: 10 },
    });
    expect(m).toEqual({ columns: { timestamp: { column: "Time" }, depth: { column: "Depth (m)", unit: "m" } }, timestamp: { format: "auto", utc_offset_minutes: 60 }, decimal: ".", options: { spike_k: 10 } });
    expect(applyTimestampCandidate(m, "%d/%m/%Y %H:%M:%S").timestamp).toMatchObject({ format: "strftime", pattern: "%d/%m/%Y %H:%M:%S" });
    expect(applyTimestampCandidate(m, "elapsed_s").timestamp).toMatchObject({ format: "elapsed_s", pattern: undefined });
  });

  test("multipart bodies skip nulls, JSON-encode objects and name uploaded files", async () => {
    const file = new File(["a,b\n1,2\n"], "job.csv", { type: "text/csv" });
    const fd = importForm({ file, mapping: { columns: {} }, reel_id: null, bha_length_ft: 0 });
    expect(fd.get("file").name).toBe("job.csv");
    expect(fd.get("mapping")).toBe('{"columns":{}}');
    expect(fd.has("reel_id")).toBe(false);
    expect(fd.get("bha_length_ft")).toBe("0");

    api.post.mockResolvedValueOnce({ data: { ok: 1 } });
    await expect(ctApi.commit({ file, mapping: {}, reelId: "r 1", jobName: "J", bhaLengthFt: 30, origin: "imported", acknowledgeQc: true })).resolves.toEqual({ ok: 1 });
    const [url, body] = api.post.mock.calls.at(-1);
    expect(url).toBe("/api/ct-fatigue/import/commit");
    expect(body.get("acknowledge_qc")).toBe("true");
    expect(body.has("save_mapping_as")).toBe(false);
    api.get.mockResolvedValueOnce({ data: {} });
    await ctApi.damage("r 1", "job_1");
    expect(api.get).toHaveBeenLastCalledWith("/api/ct-fatigue/reels/r%201/damage", { params: { job_id: "job_1" } });
  });

  test("axis helpers", () => {
    expect(niceCeil(0.37)).toBeCloseTo(0.4, 12);
    expect(niceCeil(0)).toBe(1);
    expect(niceTicks(0, 1000, 5)).toEqual([0, 200, 400, 600, 800, 1000]);
    expect(refPosition(150, "core", [100, 1100])).toBe(50);
    expect(refPosition(150, "downhole", [100, 1100])).toBe(950);
  });
});
