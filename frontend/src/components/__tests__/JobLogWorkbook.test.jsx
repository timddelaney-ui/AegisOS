import React, { act } from "react";
import { createRoot } from "react-dom/client";
import JobLogWorkbook from "../JobLogWorkbook";
import { UnitProvider } from "../../context/UnitContext";
import UnitSystemSwitcher from "../cockpit/UnitSystemSwitcher";
import { fromImp } from "../../lib/units";
import axios from "axios";

jest.mock("axios", () => {
  const mocked = {
    post: jest.fn(() => Promise.reject({ response: { status: 404 } })),
    get: jest.fn(() => Promise.resolve({ data: {} })),
    delete: jest.fn(() => Promise.resolve({ data: {} })),
  };
  return { ...mocked, __esModule: true, default: mocked };
});
jest.mock("sonner", () => ({ toast: { info: jest.fn(), success: jest.fn(), error: jest.fn() } }));
jest.mock("../../context/AuthContext", () => ({ API: "/api", useAuth: () => ({ user: { name: "Op" } }) }));
jest.mock("../../utils/offlineQueue", () => ({ enqueue: jest.fn(), removeQueuedById: jest.fn() }));
jest.mock("../../context/ActiveJobContext", () => ({ useActiveJobSelection: () => ({ jobId: "job-test" }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const signals = { depth: 1000, pInt: 500, pWh: 900, weight: -250, pump: 2, direction: "RIH", telemetry: {} };

let root; let host;
beforeEach(async () => {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
  localStorage.clear();
  host = document.createElement("div"); document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<UnitProvider><UnitSystemSwitcher /><JobLogWorkbook signals={signals} /></UnitProvider>); });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const click = async (text) => { const b = [...host.querySelectorAll("button")].find((x) => x.textContent === text); await act(async () => { b.click(); }); };
const cell = (label) => host.querySelector(`[aria-label="${label}"]`);
const setValue = async (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  await act(async () => { setter.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
};
const key = async (el, k) => { await act(async () => { el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); }); };

test("stamp inserts prefilled row with negative diff and weight", async () => {
  await click("Stamp Live Telemetry");
  expect(cell("Diff Press row 1").value).toBe("-400");
  expect(cell("Weight row 1").value).toBe("-250");
});

test("numeric cells reject letters, accept negatives; Enter/Arrow navigate", async () => {
  await click("+ Add Row");
  await click("+ Add Row");
  const w = cell("Weight row 1");
  await setValue(w, "-12.5");
  expect(w.value).toBe("-12.5");
  await setValue(w, "abc");
  expect(w.value).toBe("-12.5");
  await act(async () => w.focus());
  await key(w, "Enter");
  expect(document.activeElement).toBe(cell("Weight row 2"));
  await key(document.activeElement, "ArrowUp");
  expect(document.activeElement).toBe(w);
});

test("metric workbook values convert back to imperial storage and survive unit switches", async () => {
  await click("Stamp Live Telemetry");
  const units = host.querySelector('select[aria-label="Display units"]');
  const switchUnits = async (system) => {
    await act(async () => { units.value = system; units.dispatchEvent(new Event("change", { bubbles: true })); });
  };
  await switchUnits("metric");
  expect(Number(cell("Depth row 1").value)).toBeCloseTo(304.8);
  expect(Number(cell("Diff Press row 1").value)).toBeCloseTo(fromImp(-400, "pressure", "metric"));
  const w = cell("Weight row 1");
  await setValue(w, "-100.5");
  const stored = JSON.parse(localStorage.getItem("aegis_joblog_rows_v1:job-test"))[0];
  expect(Number(stored.weight)).toBeCloseTo(-225.93299, 3);
  await switchUnits("imperial");
  expect(Number(cell("Weight row 1").value)).toBeCloseTo(Number(stored.weight));
  await switchUnits("metric");
  expect(Number(cell("Weight row 1").value)).toBeCloseTo(-100.5);
  expect(host.querySelector("thead").textContent).toContain("Coil Press (MPa)");
});

test("removes a log entry from the active job", async () => {
  await click("+ Add Row");
  const remove = host.querySelector('[aria-label="Remove job-log entry 1"]');
  window.confirm = jest.fn(() => true);
  await act(async () => { remove.click(); });
  expect(host.querySelector('[aria-label="Depth row 1"]')).toBeNull();
  expect(JSON.parse(localStorage.getItem("aegis_joblog_rows_v1:job-test"))).toEqual([]);
});

test("keeps a rejected row unsynced instead of marking it saved", async () => {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  axios.post.mockRejectedValueOnce({ response: { status: 400 } });
  await click("+ Add Row");
  const notes = cell("Activity / Notes row 1");
  await act(async () => { notes.focus(); });
  await setValue(notes, "test entry");
  await act(async () => { notes.blur(); });
  const saved = JSON.parse(localStorage.getItem("aegis_joblog_rows_v1:job-test"))[0];
  expect(saved.notes).toBe("test entry");
  expect(saved.synced).toBe(false);
  expect(host.querySelector("tbody").textContent).toContain("rejected");
});
