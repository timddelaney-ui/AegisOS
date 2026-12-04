import React, { act } from "react";
import { createRoot } from "react-dom/client";

jest.mock("../../../api/client", () => ({ api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() } }));
jest.mock("../../../context/AuthContext", () => ({ API: "/api" }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { api } from "../../../api/client";
import { UnitProvider } from "../../../context/UnitContext";
import ManualJobForm from "../ManualJobForm";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host;
let root;
const $ = (id) => host.querySelector(`[data-testid="${id}"]`);
const setValue = (el, value) => act(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, value);
  el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
});
const render = (reel) => act(() => root.render(
  <UnitProvider><ManualJobForm reelState={{ reel, setup_complete: true }} canEdit onCommitted={jest.fn()} /></UnitProvider>,
));
function fill() {
  setValue($("manual-name"), "Tally job");
  setValue($("manual-bha"), "10");
  setValue($("manual-points"), "0, 0, 0\n600, 24, 3.5\n570, 24, 3.5\n0, -, -");
}

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  localStorage.setItem("coilaegis_unit_system_v1", "metric");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

test("a real reel only accepts manual data, posted in imperial units", async () => {
  api.post.mockResolvedValue({ data: { job: { name: "Tally job", event_count: 6 } } });
  render({ reel_id: "r1", sandbox: false });
  expect($("manual-origin").querySelector('option[value="simulated"]').disabled).toBe(true);

  fill();
  expect($("manual-count").textContent).toBe("4 points parsed.");
  expect($("manual-problems")).toBeNull();
  await act(async () => { $("manual-submit").click(); });

  const [url, body] = api.post.mock.calls[0];
  expect(url).toBe("/api/ct-fatigue/reels/r1/manual-job");
  expect(body.origin).toBe("manual");
  expect(body.bha_length_ft).toBeCloseTo(10 / 0.3048, 6);
  expect(body.points[1].depth_ft).toBeCloseTo(600 / 0.3048, 6);
  expect(body.points[1].circulating_pressure_psi).toBeCloseTo(24 / 0.00689476, 0);
  expect(body.points[3]).toEqual({ depth_ft: 0 });
});

test("simulated data is offered only on a sandbox reel", async () => {
  api.post.mockResolvedValue({ data: { job: { name: "Tally job", event_count: 6 } } });
  render({ reel_id: "sb", sandbox: true });
  fill();
  setValue($("manual-origin"), "simulated");
  expect($("manual-submit").textContent).toBe("Record simulated job");
  await act(async () => { $("manual-submit").click(); });
  expect(api.post.mock.calls[0][1].origin).toBe("simulated");
});
