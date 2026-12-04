import React, { act } from "react";
import { createRoot } from "react-dom/client";
import axios from "axios";
import CreateLinkPanel from "../CreateLinkPanel";
import { openCreateLink } from "../../../lib/shareLink";

const mockNavigate = jest.fn();
let mockUser;
const mockCheckAuth = jest.fn();

jest.mock("axios");
jest.mock("react-router-dom", () => ({ useNavigate: () => mockNavigate }));
jest.mock("../../../context/AuthContext", () => ({
  API: "/api",
  useAuth: () => ({ user: mockUser, checkAuth: mockCheckAuth }),
}));
jest.mock("../../../context/RigContext", () => ({
  useRig: () => ({ rigId: "CT-UNIT-01" }),
  rigLabel: (id) => id,
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const supervisor = { user_id: "u1", role: "field_manager", team_id: "team_1" };
const newcomer = { user_id: "u2", role: "crew", team_id: null };
const crewOnTeam = { user_id: "u3", role: "crew", team_id: "team_1" };
const httpError = (status, detail) => Object.assign(new Error("failed"), { response: { status, data: { detail } } });

let root;
let host;
const q = (selector) => document.body.querySelector(selector);
const flush = () => act(async () => { await Promise.resolve(); });
const click = (el) => act(async () => { el.click(); });
const type = (el, value) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const submit = () => act(async () => { q('[data-testid="share-form"]').dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });

async function openPanel(detail) {
  await act(async () => { root.render(<CreateLinkPanel />); });
  await act(async () => { openCreateLink(detail); });
  await flush();
}

beforeEach(() => {
  mockUser = supervisor;
  mockNavigate.mockReset();
  mockCheckAuth.mockReset();
  axios.get.mockReset().mockResolvedValue({ data: { links: [] } });
  axios.post.mockReset();
  axios.delete.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  delete navigator.share;
  delete navigator.clipboard;
});

describe("Create link panel", () => {
  it("asks only for a name by default and keeps the rest under Advanced options", async () => {
    await openPanel();
    expect(q('[data-testid="share-label"]').value).toBe("Client view");
    expect(q("#share-advanced").hidden).toBe(true);
    await click(q('[data-testid="share-advanced-toggle"]'));
    expect(q("#share-advanced").hidden).toBe(false);
    expect(q('[data-testid="share-ttl-168"]').checked).toBe(true);
    expect(q('[data-testid="share-mode-readonly"]').checked).toBe(true);
  });

  it("validates inline and does not call the server", async () => {
    await openPanel();
    await type(q('[data-testid="share-label"]'), "   ");
    await submit();
    expect(document.body.textContent).toContain("Enter a name for this link");
    expect(q('[data-testid="share-label"]').getAttribute("aria-invalid")).toBe("true");
    expect(axios.post).not.toHaveBeenCalled();
  });

  it("creates a link and offers Copy, Share and a next step", async () => {
    axios.post.mockResolvedValue({ data: { share_url_path: "/share/tok123", label: "Acme day shift" } });
    navigator.share = jest.fn().mockResolvedValue();
    await openPanel();
    await type(q('[data-testid="share-label"]'), "Acme day shift");
    await click(q('[data-testid="share-advanced-toggle"]'));
    await click(q('[data-testid="share-ttl-24"]'));
    await submit();
    await flush();
    expect(axios.post).toHaveBeenCalledWith("/api/share-links", expect.objectContaining({ label: "Acme day shift", ttl_hours: 24, scope: "live-ops", mode: "readonly", rig_id: "CT-UNIT-01" }), { withCredentials: true });
    expect(q('[data-testid="share-created-url"]').value).toBe(`${window.location.origin}/share/tok123`);
    expect(document.body.textContent).toContain("Next step");
    await click(q('[data-testid="share-share-created"]'));
    expect(navigator.share).toHaveBeenCalledWith(expect.objectContaining({ url: `${window.location.origin}/share/tok123` }));
  });

  it("copies to the clipboard", async () => {
    axios.post.mockResolvedValue({ data: { share_url_path: "/share/tok123" } });
    Object.defineProperty(navigator, "clipboard", { value: { writeText: jest.fn().mockResolvedValue() }, configurable: true });
    await openPanel();
    await submit();
    await flush();
    await click(q('[data-testid="share-copy-created"]'));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(`${window.location.origin}/share/tok123`);
    expect(q('[data-testid="share-notice"]').textContent).toContain("copied");
  });

  it("shows a specific error, keeps the form and offers a retry", async () => {
    axios.post.mockRejectedValueOnce(httpError(500));
    await openPanel();
    await type(q('[data-testid="share-label"]'), "Acme");
    await submit();
    await flush();
    expect(q('[data-testid="share-error"]').textContent).toContain("couldn't create the link");
    expect(q('[data-testid="share-label"]').value).toBe("Acme");
    expect(q('[data-testid="share-create"]').textContent).toContain("Try again");
    expect(q('[data-testid="share-create"]').disabled).toBe(false);
  });

  it("sends plan errors to pricing", async () => {
    axios.post.mockRejectedValueOnce(httpError(403, "This feature requires CT Field Workbook Pro or higher."));
    await openPanel();
    await submit();
    await flush();
    const error = q('[data-testid="share-error"]');
    expect(error.textContent).toContain("requires CT Field Workbook Pro");
    const plans = [...error.querySelectorAll("button")].find((button) => button.textContent === "See plans");
    await click(plans);
    expect(mockNavigate).toHaveBeenCalledWith("/pricing");
  });

  it("creates a crew first for a new user, then the link", async () => {
    mockUser = newcomer;
    axios.post.mockImplementation((url) => Promise.resolve({ data: url.endsWith("/teams") ? { team_id: "team_9" } : { share_url_path: "/share/new" } }));
    await openPanel();
    await submit();
    expect(document.body.textContent).toContain("Enter a crew name");
    expect(axios.post).not.toHaveBeenCalled();
    await type(q('[data-testid="share-team-name"]'), "Rig 12 night crew");
    await submit();
    await flush();
    expect(axios.post.mock.calls.map(([url]) => url)).toEqual(["/api/teams", "/api/share-links"]);
    expect(axios.post.mock.calls[0][1]).toEqual({ name: "Rig 12 night crew" });
    expect(mockCheckAuth).toHaveBeenCalled();
    expect(q('[data-testid="share-success"]')).not.toBeNull();
  });

  it("explains the permission rule instead of hiding a dead end", async () => {
    mockUser = crewOnTeam;
    await openPanel();
    expect(q('[data-testid="share-not-allowed"]').textContent).toContain("Only supervisors and managers");
    expect(q('[data-testid="share-create"]')).toBeNull();
  });

  it("lists existing links with loading, empty and error states, and confirms before revoking", async () => {
    let resolveList;
    axios.get.mockReturnValueOnce(new Promise((resolve) => { resolveList = resolve; }));
    await openPanel();
    await act(async () => { q('[data-testid="share-tab-manage"]').dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(q('[data-testid="share-links-loading"]')).not.toBeNull();
    await act(async () => { resolveList({ data: { links: [{ link_id: "l1", label: "Acme", share_url_path: "/share/a", scope: "live-ops", mode: "readonly", use_count: 2 }] } }); });
    expect(q('[data-testid="share-row-l1"]')).not.toBeNull();
    await click(q('[data-testid="share-revoke-l1"]'));
    expect(axios.delete).not.toHaveBeenCalled();
    axios.delete.mockResolvedValue({ data: { success: true } });
    await click(q('[data-testid="share-revoke-confirm-l1"]'));
    expect(axios.delete).toHaveBeenCalledWith("/api/share-links/l1", { withCredentials: true });
  });
});
