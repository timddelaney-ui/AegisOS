import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { UnitProvider } from "../../context/UnitContext";
import ResultsPanel from "../../components/ResultsPanel";
import CTDrillingCalculator from "../CTDrillingCalculator";
import FatiguePage from "../FatiguePage";
import axios from "axios";

jest.mock("react-router-dom", () => ({ useNavigate: () => jest.fn() }));
jest.mock("../../hooks/useJobPrefill", () => ({ useJobPrefill: () => ({ sources: {} }) }));
jest.mock("axios", () => ({ get: jest.fn() }));
jest.mock("../../context/AuthContext", () => ({ useAuth: () => ({ user: { role: "crew" } }) }));
jest.mock("../../context/ActiveReelContext", () => ({ useCurrentDepth: () => ({ currentDepth: 0, setCurrentDepth: jest.fn() }) }));
let mockReel;
jest.mock("../../context/ActiveJobContext", () => ({ useActiveJobSelection: () => ({ activeReel: mockReel }) }));
jest.mock("../../lib/fieldStore", () => ({ getStateSync: (_, fallback) => fallback, setState: jest.fn(), walAppend: jest.fn() }));
jest.mock("../../components/Phase1Header", () => ({ Phase1PageHeader: () => null }));
jest.mock("../../components/ShareLinksButton", () => () => null);
jest.mock("../../components/ExcelHeader", () => () => null);
jest.mock("../../components/AdvisoryDisclaimer", () => ({ AdvisoryStrip: () => null, EngineeringDisclaimer: () => null }));
jest.mock("../../components/ctd/ScenarioManager", () => () => null);
jest.mock("../../components/AIPanel", () => () => null);

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
const byId = id => host.querySelector(`[data-testid="${id}"]`);
const click = node => act(() => node.click());
const render = child => act(() => root.render(<UnitProvider>{child}</UnitProvider>));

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

test("workbook confirmation is specific to the result, with warnings visible before confirmation", () => {
  const data = { results: [{ label: "Volume", value: "25", unit: "bbl" }],
    warnings: [{ level: "warn", msg: "Check clearance" }] };
  render(<ResultsPanel data={data} />);
  expect(host.textContent).toContain("Check clearance");
  expect(host.querySelector("table")).toBeNull();
  click(host.querySelector("input"));
  expect(host.querySelector("table").textContent).toContain("25");
  render(<ResultsPanel data={{ results: [{ label: "Volume", value: "30" }] }} />);
  expect(host.querySelector("table")).toBeNull();
  expect(host.textContent).not.toContain("Within safe limits");
});

test("changing reels clears the previous estimate; offline and missing ledgers are not zero damage", async () => {
  mockReel = { reel_id: "a", intervals: [] };
  axios.get.mockResolvedValueOnce({ data: { reel_id: "a", has_ledger: true, worst_damage: 0.83, damage: [0.83] } });
  await act(async () => root.render(<UnitProvider><FatiguePage /></UnitProvider>));
  expect(byId("fatigue-worst").textContent).toContain("83.0%");
  mockReel = { reel_id: "b", intervals: [] };
  axios.get.mockRejectedValueOnce(new Error("offline"));
  await act(async () => root.render(<UnitProvider><FatiguePage /></UnitProvider>));
  expect(byId("fatigue-worst")).toBeNull();
  expect(host.textContent).toContain("Ledger unavailable");
  axios.get.mockResolvedValueOnce({ data: { reel_id: "b", has_ledger: false, worst_damage: 0, damage: [0] } });
  await act(async () => host.querySelector('[role="alert"] button').click());
  expect(host.textContent).toContain("Damage is unknown, not zero");
  expect(byId("fatigue-heatmap")).toBeNull();
});

test("drilling unit changes preserve edits and require renewed confirmation before plot and export", () => {
  render(<CTDrillingCalculator />);
  expect(byId("ctd-mode-ubd").disabled).toBe(true);
  const md = byId("ctd-md");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(md, "8000");
    md.dispatchEvent(new Event("input", { bubbles: true }));
  });
  click(host.querySelector('[type="checkbox"]'));
  expect(byId("ctd-share-btn").disabled).toBe(false);
  expect(byId("ctd-depth-plot")).not.toBeNull();
  click(byId("ctd-unit-met"));
  expect(Number(md.value)).toBeCloseTo(2438.4);
  expect(byId("ctd-share-btn").disabled).toBe(true);
  expect(byId("ctd-depth-plot")).toBeNull();
  click(byId("ctd-unit-imp"));
  expect(Number(md.value)).toBeCloseTo(8000);
});
