import React, { act } from "react";
import { createRoot } from "react-dom/client";

jest.mock("react-router-dom", () => ({ Link: ({ to, children, ...props }) => <a href={to} {...props}>{children}</a> }));
jest.mock("../../api/client", () => ({ api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() } }));
jest.mock("../../context/AuthContext", () => ({ API: "/api", useAuth: () => ({ user: { role: "supervisor" } }) }));
jest.mock("../../context/ActiveReelContext", () => ({ useReelMetadata: jest.fn() }));
jest.mock("../../components/Phase1Header", () => ({ Phase1PageHeader: ({ title }) => <h1>{title}</h1> }));
jest.mock("../../components/AdvisoryDisclaimer", () => ({ EngineeringDisclaimer: () => null }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { api } from "../../api/client";
import { useReelMetadata } from "../../context/ActiveReelContext";
import { UnitProvider } from "../../context/UnitContext";
import CTFatiguePage from "../CTFatiguePage";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const NOTE = "UNVALIDATED engineering estimate; coefficients are user-supplied.";
const MODELS = { models: [], grades: {}, setup_fields: {}, import: { fields: {} }, validation_note: NOTE };
const damageDoc = (sandbox) => ({
  setup_complete: true, sandbox, n_sections: 3, section_length_ft: 10, live: [true, true, true], live_range_ft: [0, 30],
  prior: [0.1, 0, 0], by_origin: { imported: [0.2, 0.1, 0], manual: [0, 0, 0.05], simulated: [0, sandbox ? 0.3 : 0, 0] },
  summary: { damage_max_live: 0.3, worst_section: { section: 0, from_core_end_ft: 0, from_downhole_end_ft: 25 }, applied_jobs: 2, events: 40 },
  per_job: [{ job_id: "j1", name: "Day 1", origin: "imported", damage_max: 0.2 }],
  warnings: sandbox ? ["SANDBOX reel: includes simulated data; not a real pipe history."] : [],
  model: { title: "Coffin-Manson (plastic strain)", equation: "Δε_p/2 = ε_f' (2N_f)^c", coefficient_source: "Supplier report 42", pressure_derating: null },
  overlay: null,
});
const reelState = (sandbox, setupComplete = true) => ({
  reel: { reel_id: "r1", name: "Reel 1", sandbox, intervals: [] }, setup: {}, setup_complete: setupComplete,
  problems: setupComplete ? [] : ["Reel core diameter is required."], locks: {},
});

let host;
let root;
const $ = (id) => host.querySelector(`[data-testid="${id}"]`);
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
function serve({ sandbox = false, setupComplete = true } = {}) {
  api.get.mockImplementation((url) => {
    if (url.endsWith("/models")) return Promise.resolve({ data: MODELS });
    if (url.endsWith("/history")) return Promise.resolve({ data: { jobs: [], cuts: [], setup_revisions: [] } });
    if (url.endsWith("/damage")) {
      return Promise.resolve({ data: setupComplete ? damageDoc(sandbox) : { setup_complete: false, problems: ["Reel core diameter is required."] } });
    }
    if (url.endsWith("/reels/r1")) return Promise.resolve({ data: reelState(sandbox, setupComplete) });
    return Promise.reject(new Error(`unexpected ${url}`));
  });
  useReelMetadata.mockReturnValue({ reels: [{ reel_id: "r1", name: "Reel 1", sandbox }], activeReel: null });
}
async function renderPage() {
  await act(async () => root.render(<UnitProvider><CTFatiguePage /></UnitProvider>));
  await flush();
}

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

test("a real reel shows UNVALIDATED results and never stacks simulated data", async () => {
  serve();
  await renderPage();
  expect($("ct-unvalidated-banner").textContent).toContain(NOTE);
  expect($("ct-unvalidated-banner").textContent).toContain("never controls equipment");
  expect($("ct-reel-kind").textContent).toMatch(/REAL reel/);
  expect($("damage-max").textContent).toContain("30.00 %");
  expect($("ct-chart-unvalidated")).not.toBeNull();
  const legend = $("ct-chart-legend").textContent;
  expect(legend).toContain("Imported (DAQ CSV)");
  expect(legend).toContain("Manual entry");
  expect(legend).not.toContain("Simulated");
  expect($("damage-model").textContent).toContain("Coefficient source: Supplier report 42");
  expect($("damage-model").textContent).toContain("Pressure effect: NOT modeled");
  expect(api.get).toHaveBeenCalledWith("/api/ct-fatigue/reels/r1/damage", { params: {} });
});

test("a sandbox reel is labelled and may show simulated damage", async () => {
  serve({ sandbox: true });
  await renderPage();
  expect($("ct-reel-kind").textContent).toMatch(/SANDBOX/);
  expect($("damage-warnings").textContent).toMatch(/SANDBOX reel/);
  expect($("ct-chart-legend").textContent).toContain("Simulated (sandbox only)");
});

test("an incomplete String Setup means no damage numbers, with a link to the setup", async () => {
  serve({ setupComplete: false });
  await renderPage();
  expect($("damage-setup-needed").textContent).toContain("Reel core diameter is required.");
  expect($("ct-damage-chart")).toBeNull();
  await act(async () => { host.querySelector("[data-testid=damage-setup-needed] button").click(); });
  expect($("ct-setup-form")).not.toBeNull();
});

test("no reels: points to the Reels page and loads nothing per reel", async () => {
  api.get.mockResolvedValue({ data: MODELS });
  useReelMetadata.mockReturnValue({ reels: [], activeReel: null });
  await renderPage();
  expect($("ct-no-reels").querySelector("a").getAttribute("href")).toBe("/reels");
  expect(api.get).toHaveBeenCalledTimes(1);
});
