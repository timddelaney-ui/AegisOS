import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { SourceTextModule } from "node:vm";

async function load(path) {
  const source = await readFile(new URL(`../../frontend/src/${path}.js`, import.meta.url), "utf8");
  const mod = new SourceTextModule(source);
  await mod.link((name) => {
    if (name === "./reynolds") return flow;
    assert.equal(name, "./inputSafety");
    return safety;
  });
  await mod.evaluate();
  return mod;
}
const safety = await load("lib/inputSafety");
const flow = await load("lib/reynolds");
const { workbookData } = (await load("mock/workbookData")).namespace;
const { computeResults } = (await load("lib/formulas")).namespace;
const { computeCTDrilling } = (await load("lib/ctdCalculator")).namespace;
const { fromImp, toImp } = (await load("lib/units")).namespace;

function sheet(key, values, unit = "imp") {
  const params = workbookData[key][unit];
  const { clean, errors } = safety.namespace.validateSheetValues(params, values);
  assert.deepEqual(errors, {});
  const { results } = computeResults(key, clean, params, unit);
  return Object.fromEntries(results.map(({ label, value }) => [label, value]));
}
const close = (actual, expected, tolerance) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} vs ${expected} ± ${tolerance}`);
const base = {
  mode: "balanced", tvd: 1000, md: 2000, pore_grad: 0.5, frac_grad: 0.8,
  q_bpm: 1, ct_od: 2, ct_wall: 0.125, casing_id: 4, rho_ppg: 10, mu_cp: 2.5,
  choke_psi: 0, q_N2_scfm: 0, target_UB_psi: 100, rop: 60,
};
function solve(opts = {}) {
  const { summary, detail } = computeCTDrilling({ ...base, ...opts });
  return Object.fromEntries([...summary, ...detail].map(r => [r.label, r.textVal ?? r.val]));
}

const inch = 0.0254, gallon = 231 * inch ** 3, psi = 0.45359237 * 9.80665 / inch ** 2;
const density = 10 * 0.45359237 / gallon;
const area = (D, d) => Math.PI / 4 * inch ** 2 * (D ** 2 - d ** 2);
const speed = (D, d) => 42 * gallon / 60 / area(D, d);

test("cement volume implies a bore length, not compliance", () => {
  const rows = sheet("Well_Abandonment", [3000, 2000, 10, 15, 5]);
  close(+rows["Calculated length in uniform bore"], 10 * 42 * gallon / area(5, 0) / 0.3048, 0.5);
  assert.equal(rows.Compliance, undefined);
});

test("SI hydrostatic head, flow conversion and two-section circulation", () => {
  close(solve()["Hydrostatic (static)"], density * 9.80665 * 304.8 / psi, 0.6);
  close(solve()["Annular velocity"], speed(4, 2) * 60 / 0.3048, 0.002);
  close(fromImp(1, "flow_bpm", "metric"), 42 * gallon * 1000, 1e-9);
  close(toImp(psi / 1e6, "pressure", "metric"), 1, 1e-9);
  const cleanout = sheet("Sand_Cleanout", [1, 5, 4, 300, 2, 1, 1000, 1]);
  const volume = (area(5, 2) * 300 + area(4, 2) * 700) * 0.3048;
  close(+cleanout["Bottoms-up circulation time"], volume / (42 * gallon), 0.051);
});

test("smooth-pipe and hydraulic-diameter losses agree with SI within rounded field factors", () => {
  for (const [D, d, label] of [[1.75, 0, "CT"], [4, 2, "Annular"]]) {
    const v = speed(D, d), diameter = (D - d) * inch;
    const re = density * v * diameter / 0.0025;
    assert.ok(re > 4000 && re < 100000);
    const dp = 0.3164 * re ** -0.25 * 609.6 / diameter * density * v ** 2 / 2 / psi;
    const actual = solve()[`${label} friction pressure`];
    close(actual / dp, 1, 0.003);
    if (!d) {
      const milling = sheet("CT_Milling", { 0: 2000, 1: 2, 2: 0.125, 11: 4, 14: 1, 15: 2.5, 16: 10 });
      close(+milling["CT friction pressure (net)"], actual, 0.5);
    }
  }
});

test("unvalidated gas scenarios cannot supply advice or a pressure verdict", () => {
  for (const q_N2_scfm of [0, 900]) {
    const result = computeCTDrilling({ ...base, mode: "underbalanced", q_N2_scfm });
    assert.deepEqual(result.summary, []);
    assert.deepEqual(result.detail, []);
    assert.match(result.warnings[0].msg, /withheld/);
  }
});

test("invalid inputs never give a pressure verdict; fracture estimate takes precedence", () => {
  for (const opts of [{ q_bpm: null }, { mu_cp: 0 }, { md: 900 }, { ct_od: 4 }, { tvd: NaN },
    { q_bpm: Infinity }, { rho_ppg: -1 }, { frac_grad: 0.3 }, { q_bpm: 1e300 }, { q_bpm: 1e-300 }]) {
    assert.deepEqual(solve(opts), {});
  }
  assert.match(solve({ frac_grad: 0.51 })["Operating envelope"], /FRACTURE/);
});

test("metric gradient and cement yield normalize and survive unit changes", () => {
  const kickoff = sheet("Nitrogen_Kickoff", [1000, 10, 10, 200], "met");
  close(+kickoff["Lift pressure required"], 8, 0.001);
  const cement = sheet("Cement_Plug", [1800, 1, 150, 0.04, 1000], "met");
  close(+cement["Cement sacks"], 25, 0.001);
  for (const key of ["Nitrogen_Kickoff", "Cement_Plug"]) {
    const { imp, met } = workbookData[key];
    for (const [i, label] of imp.entries()) {
      const metric = safety.namespace.convertSheetValue(label, met[i], 1, true);
      assert.ok(Number.isFinite(metric));
      close(safety.namespace.convertSheetValue(label, met[i], metric, false), 1, 1e-10);
    }
  }
});
