import React, { act } from "react";
import { createRoot } from "react-dom/client";

jest.mock("../../../api/client", () => ({ api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() } }));
jest.mock("../../../context/AuthContext", () => ({ API: "/api" }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { toast } from "sonner";
import { api } from "../../../api/client";
import { UnitProvider } from "../../../context/UnitContext";
import StringSetupForm from "../StringSetupForm";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MODELS = {
  grades: { "QT-900": 90000, "CT-110": 110000 },
  setup_fields: {
    section_length_ft: { min: 1, max: 500, unit: "ft", description: "Tracking section length", required: true },
    reel_core_diameter_in: { min: 12, max: 400, unit: "in", description: "Reel core (drum) diameter", required: true },
  },
  models: [{
    model_id: "coffin_manson_plastic", title: "Coffin-Manson (plastic strain)", equation: "Δε_p/2 = ε_f' (2N_f)^c",
    citations: ["Coffin 1954", "Manson 1953"],
    parameters: [
      { name: "fatigue_ductility_coefficient", unit: "-", required: true, description: "ε_f'" },
      { name: "fatigue_ductility_exponent", unit: "-", required: true, description: "c" },
      { name: "coefficient_source", unit: "text", required: true, description: "Coefficient source" },
    ],
  }],
};

const STATE = {
  reel: { reel_id: "r1", name: "Reel 1", total_length_ft: 15000, intervals: [{ start_md_ft: 0, end_md_ft: 15000, od_in: 2, wt_in: 0.175, grade: "QT-900" }] },
  setup: {
    section_length_ft: 10, reel_core_diameter_in: 96,
    fatigue_model: { model_id: "coffin_manson_plastic", params: { fatigue_ductility_coefficient: 0.5, fatigue_ductility_exponent: -0.6, coefficient_source: "Supplier report 42" } },
  },
  problems: [], locks: {},
};

let host;
let root;
const $ = (id) => host.querySelector(`[data-testid="${id}"]`);
const render = (props) => act(() => root.render(
  <UnitProvider><StringSetupForm reelId="r1" state={STATE} models={MODELS} canEdit onSaved={jest.fn()} {...props} /></UnitProvider>,
));
const click = (el) => act(async () => { el.click(); });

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

test("the taper must be confirmed before the first save; nothing is sent until it is", async () => {
  render();
  expect($("setup-taper-confirm").closest("label").textContent).toMatch(/required: not yet confirmed/);
  await click($("setup-save"));
  expect($("setup-errors").textContent).toMatch(/Tick the taper confirmation/);
  expect(api.put).not.toHaveBeenCalled();

  api.put.mockResolvedValueOnce({ data: { setup: { revision: 1 } } });
  await click($("setup-taper-confirm"));
  await click($("setup-save"));
  expect(api.put).toHaveBeenCalledTimes(1);
  const [url, body] = api.put.mock.calls[0];
  expect(url).toBe("/api/ct-fatigue/reels/r1/setup");
  expect(body.taper).toEqual({ total_length_ft: 15000, intervals: [{ start_md_ft: 0, end_md_ft: 15000, od_in: 2, wt_in: 0.175, grade: "QT-900" }] });
  expect(body).toMatchObject({ section_length_ft: 10, reel_core_diameter_in: 96, reevaluate_history: false });
  expect(toast.success).toHaveBeenCalledWith("String setup saved (revision 1).");
});

test("changing a setup that affects applied jobs asks first, then resends with reevaluate_history", async () => {
  const onSaved = jest.fn();
  const confirmedState = { ...STATE, setup: { ...STATE.setup, taper_hash: "h1" }, applied_jobs: 2 };
  render({ state: confirmedState, onSaved });
  expect($("setup-taper-confirm").closest("label").textContent).toMatch(/re-confirm to save the taper again/);

  api.put
    .mockRejectedValueOnce({ response: { status: 409, data: { detail: { message: "2 applied jobs would be re-evaluated.", problems: [], requires: "reevaluate_history" } } } })
    .mockResolvedValueOnce({ data: { setup: { revision: 4 } } });
  await click($("setup-save"));
  expect(api.put.mock.calls[0][1]).not.toHaveProperty("taper");
  expect($("setup-reevaluate").textContent).toContain("2 applied jobs would be re-evaluated.");
  expect(onSaved).not.toHaveBeenCalled();

  await click($("setup-reevaluate-confirm"));
  expect(api.put).toHaveBeenCalledTimes(2);
  expect(api.put.mock.calls[1][1].reevaluate_history).toBe(true);
  expect(onSaved).toHaveBeenCalledWith({ setup: { revision: 4 } });
  expect($("setup-reevaluate")).toBeNull();
});

test("server problems are listed and read-only users cannot edit", async () => {
  render({ state: { ...STATE, setup: { ...STATE.setup, taper_hash: "h1" } } });
  api.put.mockRejectedValueOnce({ response: { status: 422, data: { detail: { message: "Setup is invalid.", problems: ["Interval 1: unknown grade; enter SMYS"] } } } });
  await click($("setup-save"));
  expect($("setup-errors").textContent).toBe("Setup is invalid.Interval 1: unknown grade; enter SMYS");

  act(() => root.render(<UnitProvider><StringSetupForm reelId="r1" state={STATE} models={MODELS} canEdit={false} /></UnitProvider>));
  expect($("setup-readonly")).not.toBeNull();
  expect(host.querySelector("fieldset").disabled).toBe(true);
});
