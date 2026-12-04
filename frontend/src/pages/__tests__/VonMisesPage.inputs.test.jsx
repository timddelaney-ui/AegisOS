import React, { act } from "react";
import { createRoot } from "react-dom/client";

// Item 6: the Von Mises egg and the CT segment workbench read ONE input state (hooks/useStressInputs).
let mockActiveReel = null;
const mockSetDepth = jest.fn();
const mockSeed = { depthFt: null, telemetry: null, sources: { depth: "manual/default", internalPress: "manual/default", annulusPress: "manual/default", axial_force_lbf: "manual/default" } };

jest.mock("../../context/ActiveJobContext", () => ({ useActiveJobSelection: () => ({ activeReel: mockActiveReel }) }));
jest.mock("../../context/ActiveReelContext", () => ({ useCurrentDepth: () => ({ currentDepth: 0, setCurrentDepth: mockSetDepth }) }));
jest.mock("../../hooks/useJobPrefill", () => ({ useJobPrefill: () => mockSeed }));
jest.mock("../../components/Phase1Header", () => ({ Phase1PageHeader: ({ title, right }) => <div><h1>{title}</h1>{right}</div> }));
jest.mock("../../components/ShareLinksButton", () => ({ __esModule: true, default: () => null }));
jest.mock("../../components/AdvisoryDisclaimer", () => ({ EngineeringDisclaimer: () => null }));
jest.mock("../../components/StressStateDiagram", () => ({ __esModule: true, default: () => null, StressElement: () => null }));
jest.mock("../../lib/stressState", () => ({ getStressArrowData: () => [] }));
jest.mock("@react-three/fiber", () => ({ Canvas: () => null }));
jest.mock("@react-three/drei", () => ({ OrbitControls: () => null, Line: () => null }));

import { UnitProvider } from "../../context/UnitContext";
import VonMisesPage from "../VonMisesPage";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host;
let root;
const $ = (id) => host.querySelector(`[data-testid="${id}"]`);
const setValue = (el, value, proto = HTMLInputElement, event = "input") => act(() => {
  Object.getOwnPropertyDescriptor(proto.prototype, "value").set.call(el, value);
  el.dispatchEvent(new Event(event, { bubbles: true }));
});
const render = () => act(() => root.render(<UnitProvider><VonMisesPage /></UnitProvider>));
const workbenchPressure = () => $("slider-pressure").closest("label").querySelector("b").textContent;
function enterPipe(od, wt, grade) {
  setValue($("vm-manual-od"), od);
  setValue($("vm-manual-wt"), wt);
  setValue($("vm-manual-grade"), grade, HTMLSelectElement, "change");
}

beforeEach(() => {
  mockActiveReel = null;
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

test("without a reel no pipe is assumed; an entered pipe drives both panels", () => {
  render();
  expect($("vm-pipe").textContent).toBe("not set");
  expect($("vm-egg-empty")).not.toBeNull();
  expect($("ct-segment-no-pipe")).not.toBeNull();
  expect($("vm-pipe-problems").textContent).toContain("Enter the pipe OD.");

  enterPipe("2", "0.175", "QT-900");
  const pipe = "OD 2.000 in · WT 0.175 in · QT-900 · SMYS 90,000 psi";
  expect($("vm-pipe").textContent).toBe(pipe);
  expect($("ct-segment-pipe").textContent).toBe(`${pipe} · manual entry`);
  expect($("vm-egg-svg")).not.toBeNull();
  expect($("vm-value").textContent).not.toBe("—");
});

test("internal pressure is one shared value, shown in the user's units in both panels", () => {
  localStorage.setItem("coilaegis_unit_system_v1", "metric");
  render();
  enterPipe("50.8", "4.445", "QT-900");
  expect($("vm-pi").value).toBe("34.5");
  expect(workbenchPressure()).toBe("34.5 MPa");

  setValue($("vm-pi"), "60");
  expect(workbenchPressure()).toBe("60.0 MPa");

  setValue($("slider-pressure"), "3000");
  expect($("vm-pi").value).toBe("20.7");
  expect(workbenchPressure()).toBe("20.7 MPa");
});

test("an active reel supplies the pipe and the String Setup bend radii, flagged until confirmed", () => {
  mockActiveReel = {
    reel_id: "r1", name: "Reel 1",
    intervals: [{ start_md_ft: 0, end_md_ft: 10000, od_in: 2, wt_in: 0.175, grade: "QT-900" }],
    ct_setup: { reel_core_diameter_in: 96, gooseneck_radius_in: 72, youngs_modulus_psi: 30e6 },
  };
  render();
  expect($("vm-manual-pipe")).toBeNull();
  expect($("vm-pipe-note").textContent).toMatch(/not confirmed in CT Fatigue/);
  expect($("ct-segment-e").value).toBe("30000000");
  setValue($("bend-select"), "reel_core", HTMLSelectElement, "change");
  expect($("ct-segment-plastic")).not.toBeNull();
  setValue($("bend-select"), "straight", HTMLSelectElement, "change");
  expect($("ct-segment-plastic")).toBeNull();
});
