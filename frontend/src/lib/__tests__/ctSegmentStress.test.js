import { segmentStress, yieldLoadLbf, yieldPressurePsi } from "../ctSegmentStress";

// 2.000" x 0.175" QT-900 (SMYS 90 ksi), E = 30e6 psi: the pipe the old panels assumed silently.
const PIPE = { od_in: 2, wt_in: 0.175, smys_psi: 90000, youngs_psi: 30e6 };

describe("yield references", () => {
  test("inner-wall Lamé yield pressure is about 15,446 psi (106.5 MPa), below the old 133 MPa slider top", () => {
    const p = yieldPressurePsi(PIPE);
    expect(p).toBeGreaterThan(15400);
    expect(p).toBeLessThan(15500);
    expect(p / 145.037737797).toBeLessThan(133);
  });

  test("yield load is SMYS times the steel area", () => {
    const area = Math.PI * (1 - 0.825 ** 2);
    expect(yieldLoadLbf(PIPE)).toBeCloseTo(90000 * area, 6);
  });

  test("invalid geometry or SMYS gives null, never a default pipe", () => {
    expect(yieldPressurePsi({ od_in: 2, wt_in: 1, smys_psi: 90000 })).toBeNull();
    expect(yieldPressurePsi({ od_in: 2, wt_in: 0.175 })).toBeNull();
    expect(yieldLoadLbf({})).toBeNull();
  });
});

describe("segmentStress", () => {
  test("a reel bend is plastic: strain r_o/R is checked against SMYS/E and no elastic stress is reported", () => {
    const s = segmentStress({ ...PIPE, p_i_psi: 5000, bend_radius_in: 48 });
    expect(s.bending_strain).toBeCloseTo(1 / 48, 10);
    expect(s.yield_strain).toBeCloseTo(0.003, 10);
    expect(s.strain_ratio).toBeCloseTo((1 / 48) / 0.003, 6);
    expect(s.plastic).toBe(true);
    expect(s.bending).toBeNull();
    expect(s.von_mises).toBeNull();
    expect(s.yield_pct).toBeNull();
    expect(s.hoop).toBeGreaterThan(0);
  });

  test("a large radius stays elastic and reports the governing fibre", () => {
    const R = 10000;
    const s = segmentStress({ ...PIPE, p_i_psi: 5000, bend_radius_in: R });
    const ri2 = 0.825 ** 2;
    const hoop = (2 * 5000 * ri2) / (1 - ri2);
    const bending = 30e6 * (1 / R);
    expect(s.plastic).toBe(false);
    expect(s.hoop).toBeCloseTo(hoop, 6);
    expect(s.bending).toBeCloseTo(bending, 6);
    // With tensile hoop stress the compressive fibre governs: VM^2 = h^2 + h*b + b^2.
    expect(s.governing_axial).toBeCloseTo(-bending, 6);
    expect(s.von_mises).toBeCloseTo(Math.sqrt(hoop ** 2 + hoop * bending + bending ** 2), 6);
    expect(s.yield_pct).toBeCloseTo((s.von_mises / 90000) * 100, 6);
  });

  test("straight pipe: no bend strain; axial is F/A and external pressure sets the radial stress", () => {
    const s = segmentStress({ ...PIPE, p_o_psi: 1000, axial_lbf: 10000 });
    expect(s.bent).toBe(false);
    expect(s.bending_strain).toBe(0);
    expect(s.bending).toBe(0);
    expect(s.radial).toBe(-1000);
    expect(s.axial).toBeCloseTo(10000 / s.area_in2, 6);
  });

  test("returns null without E, SMYS or valid geometry", () => {
    expect(segmentStress({ od_in: 2, wt_in: 0.175, smys_psi: 90000 })).toBeNull();
    expect(segmentStress({ ...PIPE, smys_psi: null })).toBeNull();
    expect(segmentStress({ ...PIPE, wt_in: 1.2 })).toBeNull();
    expect(segmentStress()).toBeNull();
  });

  test("garbage loads never produce NaN or Infinity", () => {
    const cases = [
      { p_i_psi: "abc", p_o_psi: null, axial_lbf: Infinity, bend_radius_in: undefined },
      { p_i_psi: -50, p_o_psi: NaN, axial_lbf: "12", bend_radius_in: -3 },
      { p_i_psi: 1e6, bend_radius_in: 0 },
    ];
    cases.forEach((c) => {
      const s = segmentStress({ ...PIPE, ...c });
      Object.entries(s).forEach(([k, v]) => {
        if (typeof v === "number") expect([k, Number.isFinite(v)]).toEqual([k, true]);
      });
    });
  });
});
