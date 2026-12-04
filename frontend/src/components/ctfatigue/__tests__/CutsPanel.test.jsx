import React, { act } from "react";
import { createRoot } from "react-dom/client";

jest.mock("../../../api/client", () => ({ api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() } }));
jest.mock("../../../context/AuthContext", () => ({ API: "/api" }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { api } from "../../../api/client";
import { UnitProvider } from "../../../context/UnitContext";
import CutsPanel from "../CutsPanel";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const STATE = { reel: { reel_id: "r1", total_length_ft: 15000 }, string: { length_ft: 14900 }, setup_complete: true };
const cut = (id, status, extra = {}) => ({
  cut_id: id, status, end: "downhole", length_ft: 50, length_before_ft: 15000, length_after_ft: 14950,
  removed_sections: 5, removed_damage_max: 0.1, reason: "kink", created_at: "2024-03-01T08:00:00", ...extra,
});
// Newest first, as returned by the API.
const CUTS = [cut("c3", "applied"), cut("c2", "applied"), cut("c1", "undone", { undo_reason: "typo" })];

let host;
let root;
const $ = (id) => host.querySelector(`[data-testid="${id}"]`);
const type = (el, value) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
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

test("only the latest applied cut can be undone", () => {
  act(() => root.render(<UnitProvider><CutsPanel reelState={STATE} cuts={CUTS} canEdit /></UnitProvider>));
  expect($("cut-undo-c3")).not.toBeNull();
  expect($("cut-undo-c2")).toBeNull();
  expect($("cut-undo-c1")).toBeNull();
  expect($("cut-c1").textContent).toContain("UNDONE");
});

test("a metric cut is sent in feet and cannot exceed the live string", async () => {
  localStorage.setItem("coilaegis_unit_system_v1", "metric");
  api.post.mockResolvedValue({ data: { ok: true } });
  const onChanged = jest.fn();
  act(() => root.render(<UnitProvider><CutsPanel reelState={STATE} cuts={[]} canEdit onChanged={onChanged} /></UnitProvider>));

  type($("cut-reason"), "kink at the BHA");
  type($("cut-length"), "5000");
  expect($("cut-record").disabled).toBe(true);
  type($("cut-length"), "30");
  expect($("cut-preview").textContent).toContain("4,542 m → 4,512 m");
  expect($("cut-record").disabled).toBe(false);
  await act(async () => { $("cut-record").click(); });

  const [url, body] = api.post.mock.calls[0];
  expect(url).toBe("/api/ct-fatigue/reels/r1/cuts");
  expect(body.end).toBe("downhole");
  expect(body.length_ft).toBeCloseTo(30 / 0.3048, 6);
  expect(body.reason).toBe("kink at the BHA");
  expect(onChanged).toHaveBeenCalledWith({ ok: true });
});
