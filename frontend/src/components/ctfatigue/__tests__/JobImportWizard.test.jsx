import React, { act } from "react";
import { createRoot } from "react-dom/client";

jest.mock("../../../api/client", () => ({ api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() } }));
jest.mock("../../../context/AuthContext", () => ({ API: "/api" }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { toast } from "sonner";
import { api } from "../../../api/client";
import { UnitProvider } from "../../../context/UnitContext";
import JobImportWizard from "../JobImportWizard";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MODELS = {
  import: {
    fields: {
      timestamp: { label: "Timestamp", required: true, units: [] },
      depth: { label: "Depth", required: true, units: ["ft", "m"] },
      circulating_pressure: { label: "Circulating pressure", required: false, units: ["psi", "kpa", "mpa", "bar"] },
    },
    time_formats: ["auto", "iso", "epoch_s", "elapsed_s", "strftime"],
    max_bytes: 50e6, max_rows: 500000,
  },
};
const REEL = { reel: { reel_id: "r1", name: "Reel 1", sandbox: false }, setup_complete: true, problems: [], string: { live_range_ft: [0, 20] } };

const inspection = (over = {}) => ({
  filename: "job.csv", origin_forced: null, already_imported: null, saved_mappings: [],
  sniff: {
    encoding: "utf-8", delimiter: ",", decimal: ".", approx_data_rows: 4, units_row: false, comment_lines: [],
    header: ["Time", "Depth (m)", "Circ (kPa)"],
    columns: [{ name: "Time", samples: ["2024-01-01T00:00:00Z"] }, { name: "Depth (m)", unit_hint: "m", samples: ["0", "5"] }, { name: "Circ (kPa)", unit_hint: "kpa", samples: ["100"] }],
  },
  suggested: { columns: { timestamp: { column: "Time", confidence: "high" }, depth: { column: "Depth (m)", unit: "m", confidence: "high" } }, timestamp: { format: "auto" }, decimal: ".", options: {} },
  ...over,
});
const PREVIEW = {
  origin: "imported",
  qc: {
    rows_read: 4, rows_used: 3, duration_s: 30, sampling: { median_dt_s: 10 }, depth_range_ft: [0, 16.4], timestamp: { format: "iso" },
    flag_total: 2, duplicates: { exact: { count: 1, lines: [3] } }, missing: { depth: { count: 1, lines: [4] } },
  },
  series: { ts: [0, 10, 20], depth_ft: [0, 10, 16.4] },
  time_range_iso: ["2024-01-01T00:00:00Z", "2024-01-01T00:00:30Z"],
  blocking: [], warnings: [], setup_problems: [],
  dry_run: {
    events: 2, counts: { reel_bend: 1, reel_straighten: 1, gooseneck_bend: 0, gooseneck_straighten: 0 }, runs: { rih: 1, pooh: 0, short_runs: 0 },
    stats: { max_strain_range: 0.02 }, worst_section: { section: 1, from_downhole_end_ft: 5 }, job_damage_max: 0.0001, cumulative_after_max_live: 0.0101,
    section_damage: [0.0001, 0], cumulative_before: [0.01, 0], section_length_ft: 10, live: [true, true], warnings: [], notes: [],
  },
  can_commit: true,
};

let host;
let root;
const $ = (id) => host.querySelector(`[data-testid="${id}"]`);
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const render = (props = {}) => act(() => root.render(
  <UnitProvider><JobImportWizard reelState={REEL} models={MODELS} canImport canManageMappings onCommitted={jest.fn()} {...props} /></UnitProvider>,
));
const setValue = (el, value, proto, event) => act(() => {
  Object.getOwnPropertyDescriptor(proto.prototype, "value").set.call(el, value);
  el.dispatchEvent(new Event(event, { bubbles: true }));
});
async function chooseFile(name = "job.csv") {
  const input = $("import-file");
  Object.defineProperty(input, "files", { value: [new File(["Time,Depth (m)\n"], name, { type: "text/csv", lastModified: 1 })], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await flush();
}
const click = async (el) => { await act(async () => { el.click(); }); await flush(); };
const route = (handlers) => api.post.mockImplementation((url, body) => {
  const key = url.split("/").pop();
  return handlers[key] ? handlers[key](body) : Promise.reject(new Error(`unexpected ${url}`));
});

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

test("inspect, map, preview, acknowledge QC flags and commit", async () => {
  const onCommitted = jest.fn();
  route({
    inspect: () => Promise.resolve({ data: inspection() }),
    preview: () => Promise.resolve({ data: PREVIEW }),
    commit: () => Promise.resolve({ data: { job: { name: "job", event_count: 2 } } }),
  });
  render({ onCommitted });
  await chooseFile();
  expect($("import-mapping-source").textContent).toMatch(/Auto-detected/);
  expect($("import-job-name").value).toBe("job");
  expect($("import-mapping-problems")).toBeNull();

  // Choosing a column takes the unit from the header hint; no unit is ever assumed.
  await setValue($("import-col-circulating_pressure"), "Circ (kPa)", HTMLSelectElement, "change");
  expect($("import-unit-circulating_pressure").value).toBe("kpa");

  await setValue($("import-bha"), "0", HTMLInputElement, "input");
  await click($("import-preview"));
  const sent = JSON.parse(api.post.mock.calls[1][1].get("mapping"));
  expect(sent.columns.circulating_pressure).toEqual({ column: "Circ (kPa)", unit: "kpa" });
  expect($("import-flag-total").textContent).toBe("Data-quality flags: 2");
  expect($("qc-duplicates_exact").textContent).toContain("line 3");
  expect($("import-dry-chart")).not.toBeNull();
  expect($("import-commit").disabled).toBe(true);

  await click($("import-ack"));
  expect($("import-commit").disabled).toBe(false);
  await click($("import-commit"));
  const body = api.post.mock.calls[2][1];
  expect([body.get("reel_id"), body.get("origin"), body.get("acknowledge_qc"), body.get("bha_length_ft"), body.get("job_name")])
    .toEqual(["r1", "imported", "true", "0", "job"]);
  expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("UNVALIDATED"));
  expect(onCommitted).toHaveBeenCalled();
  expect($("import-review")).toBeNull();
});

test("changing inputs after the check marks the preview stale and blocks commit", async () => {
  route({ inspect: () => Promise.resolve({ data: inspection() }), preview: () => Promise.resolve({ data: { ...PREVIEW, qc: { ...PREVIEW.qc, flag_total: 0 } } }) });
  render();
  await chooseFile();
  await setValue($("import-bha"), "0", HTMLInputElement, "input");
  await click($("import-preview"));
  expect($("import-commit").disabled).toBe(false);
  await setValue($("import-bha"), "30", HTMLInputElement, "input");
  expect($("import-stale")).not.toBeNull();
  expect($("import-commit").disabled).toBe(true);
});

test("a SYNTHETIC file is forced to simulated and blocked on a real reel", async () => {
  route({ inspect: () => Promise.resolve({ data: inspection({ origin_forced: "simulated" }) }) });
  render();
  await chooseFile("synthetic_ct_job.csv");
  expect($("import-synthetic")).not.toBeNull();
  expect($("import-origin").value).toBe("simulated");
  expect($("import-origin").disabled).toBe(true);
  expect($("import-simulated-blocked").textContent).toMatch(/cannot be added to a real reel/);
});

test("a re-import is refused with the original job named", async () => {
  route({
    inspect: () => Promise.resolve({ data: inspection({ already_imported: { job_id: "job_1", name: "Day 1", reel_id: "r1" } }) }),
    preview: () => Promise.reject({ response: { status: 409, data: { detail: { message: "This file was already imported.", problems: [], duplicate_of: { job_id: "job_1", name: "Day 1", reel_id: "r1" } } } } }),
  });
  render();
  await chooseFile();
  expect($("import-already").textContent).toContain("Undo that job before re-importing");
  await setValue($("import-bha"), "0", HTMLInputElement, "input");
  await click($("import-preview"));
  expect($("import-duplicate").textContent).toContain("Already imported as “Day 1” (job_1)");
  expect($("import-review")).toBeNull();
});

test("unreadable timestamps offer the server's format candidates", async () => {
  route({
    inspect: () => Promise.resolve({ data: inspection() }),
    preview: () => Promise.reject({ response: { status: 422, data: { detail: { message: "Timestamps could not be parsed.", problems: [], candidates: ["%d/%m/%Y %H:%M:%S"] } } } }),
  });
  render();
  await chooseFile();
  await click($("import-preview"));
  await click($("import-ts-candidates").querySelector("button"));
  expect($("import-ts-format").value).toBe("strftime");
  expect($("import-ts-pattern").value).toBe("%d/%m/%Y %H:%M:%S");
  expect($("import-error")).toBeNull();
});

test("without crew access nothing can be uploaded", () => {
  render({ canImport: false });
  expect($("import-no-access")).not.toBeNull();
  expect($("import-file")).toBeNull();
});
