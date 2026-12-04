import React, { act } from "react";
import { createRoot } from "react-dom/client";

jest.mock("../../../api/client", () => ({ api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() } }));
jest.mock("../../../context/AuthContext", () => ({ API: "/api" }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { api } from "../../../api/client";
import { UnitProvider } from "../../../context/UnitContext";
import JobHistoryPanel from "../JobHistoryPanel";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const JOBS = [
  { job_id: "j2", name: "Job B", status: "applied", origin: "imported", event_count: 12, source: { kind: "csv", filename: "b.csv" }, summary: { job_damage_max: 0.012 } },
  { job_id: "j1", name: "Job A", status: "undone", origin: "manual", event_count: 4, source: { kind: "manual_entry", job_date: "2024-03-01" },
    undone_at: "2024-03-02T10:00:00", undone_by: "sup@example.com", undo_reason: "wrong reel" },
];

let host;
let root;
const $ = (id) => host.querySelector(`[data-testid="${id}"]`);
const render = (props) => act(() => root.render(<UnitProvider><JobHistoryPanel jobs={JOBS} {...props} /></UnitProvider>));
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

test("undo needs a reason, is sent with it, and clears the job's chart overlay", async () => {
  api.post.mockResolvedValue({ data: { ok: true } });
  const onOverlay = jest.fn();
  const onChanged = jest.fn();
  render({ canUndo: true, overlayJobId: "j2", onOverlay, onChanged });

  expect($("origin-imported")).not.toBeNull();
  expect($("origin-manual")).not.toBeNull();
  expect($("history-j1").textContent).toContain("UNDONE");
  expect($("history-undo-j1")).toBeNull();

  act(() => $("history-undo-j2").click());
  const confirm = $("history-undo-confirm-j2");
  const button = [...confirm.querySelectorAll("button")].find((b) => b.textContent === "Undo job");
  type(confirm.querySelector("input"), "ab");
  expect(button.disabled).toBe(true);
  type(confirm.querySelector("input"), "  bad depth channel ");
  expect(button.disabled).toBe(false);
  await act(async () => { button.click(); });

  expect(api.post).toHaveBeenCalledWith("/api/ct-fatigue/jobs/j2/undo", { reason: "bad depth channel" });
  expect(onOverlay).toHaveBeenCalledWith(null);
  expect(onChanged).toHaveBeenCalled();
  expect($("history-undo-confirm-j2")).toBeNull();
});

test("without supervisor rights no undo is offered", () => {
  render({ canUndo: false });
  expect($("history-undo-j2")).toBeNull();
  expect($("history-csv-j2")).not.toBeNull();
});
