import { bendOptions, gradeSmys, resolvePipe, resolveYoungs } from "../stressInputs";

const reel = (extra = {}) => ({
  reel_id: "r1", name: "Reel 1",
  intervals: [{ start_md_ft: 0, end_md_ft: 10000, od_in: 2, wt_in: 0.175, grade: "QT-900" }],
  ...extra,
});

describe("resolvePipe", () => {
  test("no reel and no manual entry: no pipe and no silent 2\" QT-900 default", () => {
    const r = resolvePipe({ reel: null, depthFt: 0, manual: {} });
    expect(r.pipe).toBeNull();
    expect(r.problems.join(" ")).toMatch(/OD/);
    expect(r.problems.join(" ")).toMatch(/grade or enter SMYS/);
  });

  test("manual entry needs OD, wall and a grade or SMYS; unknown grades need SMYS", () => {
    expect(resolvePipe({ manual: { od_in: 2.375, wt_in: 0.19, grade: "Other" } }).pipe).toBeNull();
    const ok = resolvePipe({ manual: { od_in: 2.375, wt_in: 0.19, grade: "Other", smys_psi: 110000 } });
    expect(ok.pipe).toMatchObject({ od_in: 2.375, wt_in: 0.19, smys_psi: 110000, source: "manual", confirmed: false });
    expect(resolvePipe({ manual: { od_in: 2, wt_in: 1, grade: "CT-90" } }).problems.join(" ")).toMatch(/half the OD/);
  });

  test("reel pipe comes from the interval at depth and is flagged until confirmed in String Setup", () => {
    const r = resolvePipe({ reel: reel(), depthFt: 500 });
    expect(r.pipe).toMatchObject({ od_in: 2, wt_in: 0.175, smys_psi: 90000, source: "reel", confirmed: false });
    expect(r.notes.join(" ")).toMatch(/not confirmed/);
    const confirmed = resolvePipe({ reel: reel({ ct_setup: { taper_hash: "abc" } }), depthFt: 500 });
    expect(confirmed.pipe.confirmed).toBe(true);
    expect(confirmed.notes).toEqual([]);
  });

  test("reel intervals without SMYS for an unknown grade, or with no intervals, give problems", () => {
    const unknown = reel({ intervals: [{ start_md_ft: 0, end_md_ft: 100, od_in: 2, wt_in: 0.175, grade: "X-1" }] });
    expect(resolvePipe({ reel: unknown, depthFt: 10 }).pipe).toBeNull();
    expect(resolvePipe({ reel: reel({ intervals: [] }) }).problems[0]).toMatch(/no OD \/ wall intervals/);
  });
});

test("bend options come only from the saved String Setup", () => {
  const pipe = { od_in: 2 };
  expect(bendOptions(reel(), pipe).map((o) => o.key)).toEqual(["straight", "custom"]);
  const opts = bendOptions(reel({ ct_setup: { reel_core_diameter_in: 96, gooseneck_radius_in: 72 } }), pipe);
  expect(opts.map((o) => o.key)).toEqual(["straight", "reel_core", "gooseneck", "custom"]);
  expect(opts.find((o) => o.key === "reel_core").radius_in).toBe(49);
  expect(opts.find((o) => o.key === "gooseneck").radius_in).toBe(72);
});

test("Young's modulus: entered value wins, then the reel's String Setup, never a hidden default", () => {
  expect(resolveYoungs(reel(), null)).toEqual({ value: null, source: null });
  expect(resolveYoungs(reel({ ct_setup: { youngs_modulus_psi: 29e6 } }), null)).toEqual({ value: 29e6, source: "reel String Setup" });
  expect(resolveYoungs(reel({ ct_setup: { youngs_modulus_psi: 29e6 } }), 30e6)).toEqual({ value: 30e6, source: "entered" });
  expect(gradeSmys(" ct-110 ")).toBe(110000);
  expect(gradeSmys("nope")).toBeNull();
});
