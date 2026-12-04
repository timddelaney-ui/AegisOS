import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import SidebarNav from "../SidebarNav";
import ShellTab from "../ShellTab";
import Breadcrumbs from "../Breadcrumbs";
import { useShellShortcuts } from "../useShellShortcuts";
import { PRIMARY_NAV, quickLinks } from "../../../config/toolRegistry";
import { breakpointFor } from "../../../lib/breakpoints";

// The real router needs TextEncoder, which this jsdom lacks; other suites mock react-router-dom the same way.
jest.mock("react-router-dom", () => {
  const React = require("react");
  const Ctx = React.createContext({ path: "/", go: () => {} });
  return {
    MemoryRouter: ({ children, initialEntries }) => { const [path, go] = React.useState(initialEntries[0]); return <Ctx.Provider value={{ path, go }}>{children}</Ctx.Provider>; },
    useLocation: () => ({ pathname: React.useContext(Ctx).path }),
    useNavigate: () => React.useContext(Ctx).go,
    Link: ({ to, children, ...props }) => <a href={to} {...props}>{children}</a>,
  };
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const user = { role: "ops_manager", effective_plan: "aegis_fleet", team_id: "t1" };
const access = { user, canAccess: () => true, hidesCompletely: () => false };
const tabs = PRIMARY_NAV.map(({ id, label, route, icon }) => ({ id, label, route, icon }));

function Probe({ onHelp }) {
  const { pathname } = useLocation();
  useShellShortcuts({ routes: [...tabs.map((tab) => tab.route), "/sop"], onHelp });
  return <output data-testid="path">{pathname}</output>;
}

async function mount(ui, path = "/job") {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(<MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>); });
  return { host, unmount: () => act(async () => { root.unmount(); host.remove(); }) };
}

const press = (key, init = {}) => act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init })); });

test("shared breakpoints match the documented mobile / tablet / desktop split", () => {
  expect([375, 639].map(breakpointFor)).toEqual(["mobile", "mobile"]);
  expect([640, 768, 1023].map(breakpointFor)).toEqual(["tablet", "tablet", "tablet"]);
  expect([1024, 1280, 1920].map(breakpointFor)).toEqual(["desktop", "desktop", "desktop"]);
});

test("sidebar marks the current tab, exposes landmarks and a collapse toggle", async () => {
  const onToggle = jest.fn();
  const { host, unmount } = await mount(<SidebarNav tabs={tabs} quick={quickLinks(access)} pathname="/log/notes" section="log" collapsed={false} onToggle={onToggle} />, "/log/notes");
  expect(host.querySelector("aside")).not.toBeNull();
  expect(host.querySelectorAll("nav")).toHaveLength(2);
  expect(host.querySelector("a[aria-current]").textContent).toContain("Log");
  expect(host.querySelectorAll("a[aria-current]")).toHaveLength(1);
  const toggle = host.querySelector("button");
  expect(toggle.getAttribute("aria-label")).toBe("Collapse sidebar");
  await act(async () => toggle.click());
  expect(onToggle).toHaveBeenCalled();
  await unmount();
});

test("an exact route match is aria-current=page and a section match is aria-current=true", async () => {
  const { host, unmount } = await mount(<><ShellTab {...tabs[0]} pathname="/job" section="job" className="x" /><ShellTab {...tabs[2]} pathname="/log/notes" section="log" className="x" /></>);
  const links = host.querySelectorAll("a");
  expect(links[0].getAttribute("aria-current")).toBe("page");
  expect(links[1].getAttribute("aria-current")).toBe("true");
  await unmount();
});

test("breadcrumbs always end at the current page", async () => {
  const { host, unmount } = await mount(<Breadcrumbs pathname="/job" />);
  expect(host.querySelector('[aria-current="page"]')).not.toBeNull();
  await unmount();
});

test("keyboard: g then l goes to Live, ? opens help, shortcuts ignore typing and modifiers", async () => {
  const onHelp = jest.fn();
  const { host, unmount } = await mount(<><Probe onHelp={onHelp} /><input data-testid="field" /></>);
  const path = () => host.querySelector('[data-testid="path"]').textContent;
  await press("g"); await press("l");
  expect(path()).toBe("/live");
  await press("?");
  expect(onHelp).toHaveBeenCalledTimes(1);
  await press("g", { ctrlKey: true }); await press("t");
  expect(path()).toBe("/live");
  const field = host.querySelector("input");
  await act(async () => { field.focus(); field.dispatchEvent(new KeyboardEvent("keydown", { key: "g", bubbles: true })); });
  await press("m");
  expect(path()).toBe("/live");
  await unmount();
});

test("keyboard shortcuts stand down while a dialog is open", async () => {
  const { host, unmount } = await mount(<><Probe /><div role="dialog" /></>);
  await press("g"); await press("m");
  expect(host.querySelector('[data-testid="path"]').textContent).toBe("/job");
  await unmount();
});
