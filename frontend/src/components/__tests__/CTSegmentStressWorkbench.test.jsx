import React, { act } from "react";
import { createRoot } from "react-dom/client";

jest.mock("@react-three/fiber", () => ({ Canvas: () => null }));
jest.mock("@react-three/drei", () => ({ OrbitControls: () => null, Line: () => null }));
jest.mock("../StressStateDiagram", () => ({ StressElement: () => null }));
jest.mock("../../lib/stressState", () => ({ getStressArrowData: jest.fn(() => []) }));

import { getStressArrowData } from "../../lib/stressState";
import { UnitProvider } from "../../context/UnitContext";
import CTSegmentStressWorkbench from "../CTSegmentStressWorkbench";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const BENDS = [
  { key: "straight", label: "Straight (no bend)", radius_in: null },
  { key: "reel_core", label: "Reel, innermost wrap", radius_in: 49 },
  { key: "gooseneck", label: "Gooseneck", radius_in: 72 },
  { key: "custom", label: "Custom radius", radius_in: null },
];

// Shape of hooks/useStressInputs(): canonical imperial values shared with the Von Mises egg.
const makeInputs = (over = {}) => ({
  pipe: { od_in: 2, wt_in: 0.175, smys_psi: 90000, grade: "QT-900", label: "Reel 7 @ 1200 ft", source: "reel", confirmed: true },
  youngs: { value: 30e6, source: "reel String Setup" },
  setEnteredE: jest.fn(),
  p_i: 5000, setPi: jest.fn(), p_o: 0, F_axial: 0, setF: jest.fn(),
  bendOptions: BENDS, bendKey: "straight", setBendKey: jest.fn(),
  customRadius: null, setCustomRadius: jest.fn(), bendRadiusIn: null,
  ...over,
});

let host;
let root;
const $ = (id) => host.querySelector(`[data-testid="${id}"]`);
const render = (inputs) => act(() => root.render(<UnitProvider><CTSegmentStressWorkbench inputs={inputs} /></UnitProvider>));
const setValue = (el, value, proto, event) => act(() => {
  Object.getOwnPropertyDescriptor(proto.prototype, "value").set.call(el, value);
  el.dispatchEvent(new Event(event, { bubbles: true }));
});

beforeEach(() => {
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

test("no pipe: says so and assumes no default pipe", () => {
  render(makeInputs({ pipe: null }));
  expect($("ct-segment-no-pipe").textContent).toMatch(/no default pipe is assumed/);
  expect($("ct-segment-kpis")).toBeNull();
  expect($("slider-pressure")).toBeNull();
});

test("no Young's modulus: asks for it; the typical-steel button sets it explicitly", () => {
  const inputs = makeInputs({ youngs: { value: null, source: null } });
  render(inputs);
  expect($("ct-segment-need-e")).not.toBeNull();
  expect($("ct-segment-kpis")).toBeNull();
  act(() => $("ct-segment-e-typical").click());
  expect(inputs.setEnteredE).toHaveBeenCalledWith(30e6);
});

test("reel bend from String Setup is reported as plastic strain, not an elastic stress", () => {
  const inputs = makeInputs({ bendKey: "reel_core", bendRadiusIn: 49 });
  render(inputs);
  expect($("ct-segment-plastic").textContent).toMatch(/PLASTIC BEND: strain 2\.041 % is 6\.8× the yield strain 0\.300 %/);
  const kpis = $("ct-segment-kpis").textContent;
  expect(kpis).toContain("n/a (plastic)");
  expect(kpis).toContain("> 100 % (plastic)");
  expect($("ct-segment-breakdown").textContent).toContain("plastic: elastic ±E·r/R not valid");
  expect($("bend-select").textContent).toContain("Reel, innermost wrap · R 49.0 in");
  setValue($("bend-select"), "gooseneck", HTMLSelectElement, "change");
  expect(inputs.setBendKey).toHaveBeenCalledWith("gooseneck");
});

test("metric display of the same canonical inputs; the slider spans past yield and writes psi", () => {
  localStorage.setItem("coilaegis_unit_system_v1", "metric");
  const inputs = makeInputs();
  render(inputs);
  expect($("ct-segment-pipe").textContent).toContain("OD 50.8 mm");
  // 2" x 0.175" at 90 ksi yields at ~15,446 psi (106.5 MPa); the slider tops out at 20,000 psi.
  expect($("slider-pressure-range").textContent).toBe("0 – 137.9 MPa · inner-wall yield ≈ 106.5 MPa");
  expect($("ct-segment-plastic")).toBeNull();
  expect($("ct-segment-kpis").textContent).toMatch(/% SMYS\d+\.\d %/);
  expect(getStressArrowData.mock.calls.at(-1)[0].sigma_r).toBe(0);
  setValue($("slider-pressure"), "10000", HTMLInputElement, "input");
  expect(inputs.setPi).toHaveBeenLastCalledWith(10000);
});

test("custom radius is typed in the user's unit and stored in inches", () => {
  localStorage.setItem("coilaegis_unit_system_v1", "metric");
  const inputs = makeInputs({ bendKey: "custom" });
  render(inputs);
  setValue($("bend-custom"), "1.5", HTMLInputElement, "input");
  expect(inputs.setCustomRadius).toHaveBeenLastCalledWith(expect.closeTo(1500 / 25.4, 9));
});
