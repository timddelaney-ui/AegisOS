import {
  PRIMARY_NAV, TOOL_REGISTRY, breadcrumbsForPath, filterTools, getTool, searchRegistry, sectionForPath,
  quickLinks, toolForPath, visiblePrimaryNav,
} from "../toolRegistry";

test("phase filtering keeps safety pinned and narrows operational tools", () => {
  const plan = filterTools({ phase: "plan", user: { role: "crew" } }).map((tool) => tool.id);
  expect(plan).toContain("emergency");
  expect(plan).not.toContain("live-ops");
  const run = filterTools({ phase: "run", user: { role: "crew", effective_plan: "aegis_fleet" } }).map((tool) => tool.id);
  expect(run).toContain("live-ops");
  expect(run).not.toContain("certs");
});
test("search trims whitespace and cannot reveal role-hidden or tier-hidden tools", () => {
  expect(filterTools({ query: "  WELLBORE  " })).toEqual([getTool("wellbore")]);
  expect(filterTools({ query: "manager", user: { role: "crew" } })).not.toContain(getTool("manager"));
  expect(filterTools({ query: "manager", user: { role: "field_manager", effective_plan: "aegis_fleet" } })).toContain(getTool("manager"));
  expect(filterTools({ query: "wellbore", canAccess: () => false, hidesCompletely: () => true })).toEqual([]);
  expect(filterTools({ query: "wellbore", canAccess: () => false, hidesCompletely: () => false })).toHaveLength(1);
  expect(filterTools({ query: "nothing matches" })).toEqual([]);
});
test("hidden preferences cannot remove emergency access; supported legacy routes resolve", () => {
  expect(filterTools({ hidden: ["emergency", "wellbore"] }).map((tool) => tool.id)).toContain("emergency");
  expect(filterTools({ hidden: ["wellbore"] }).map((tool) => tool.id)).not.toContain("wellbore");
  expect(toolForPath("/erp-template/saved")).toBe(getTool("erp-template"));
  expect(getTool("team-hub").route).toBe("/team");
});

test("primary nav has at most five items and hides gated tabs instead of bouncing to /job", () => {
  expect(PRIMARY_NAV.map((item) => item.label)).toEqual(["Job", "Live", "Log", "Calc", "More"]);
  const locked = { user: { role: "crew" }, canAccess: () => false, hidesCompletely: () => true };
  expect(visiblePrimaryNav(locked).map((item) => item.id)).toEqual(["job", "calc", "more"]);
  const open = { user: { role: "crew" }, canAccess: () => true, hidesCompletely: () => false };
  expect(visiblePrimaryNav(open).map((item) => item.id)).toEqual(["job", "live", "log", "calc", "more"]);
});
test("every screen maps to a primary section and a breadcrumb trail ending at itself", () => {
  expect(sectionForPath("/stress")).toBe("calc");
  expect(sectionForPath("/treatment")).toBe("log");
  expect(sectionForPath("/cockpit")).toBe("live");
  expect(sectionForPath("/timecards")).toBe("more");
  expect(sectionForPath("/nowhere")).toBeNull();
  expect(breadcrumbsForPath("/stress").map((crumb) => crumb.label)).toEqual(["Job", "Calc", "Triaxial / Von Mises Egg"]);
  expect(breadcrumbsForPath("/job")).toEqual([{ label: "Job", current: true }]);
  expect(breadcrumbsForPath("/more").at(-1)).toMatchObject({ current: true });
});
test("search and quick links come from the registry and respect role and plan", () => {
  expect(searchRegistry({ query: "  " })).toEqual([]);
  expect(searchRegistry({ query: "wellbore" }).map((item) => item.route)).toContain("/wellbore");
  expect(searchRegistry({ query: "manager", user: { role: "crew" } }).map((item) => item.id)).not.toContain("manager");
  const crew = { user: { role: "crew" } };
  expect(quickLinks(crew).map((link) => link.to)).toEqual(expect.arrayContaining(["/wellbore", "/tasks", "/timecards"]));
  expect(quickLinks(crew).map((link) => link.to)).not.toContain("/crew-admin");
  expect(quickLinks({ ...crew, canAccess: () => false, hidesCompletely: () => true })).toEqual([]);
  expect(TOOL_REGISTRY.filter((item) => item.group === "support").map((item) => item.id)).toEqual(["security", "training", "redeem", "feedback"]);
  expect(filterTools({ group: "support" }).every((item) => item.group === "support")).toBe(true);
});
