import {
  FEATURE_SPECS,
  TIER_FLEET,
  TIER_FREE,
  TIER_PRO,
  accessTier,
  canAccess,
  hasProAccess,
  isPaidWhileTesting,
  tierHasAccess,
  tierHidesCompletely,
  tierShowsLockedTeaser,
} from "../tiers";

const FLEET_FEATURES = Object.keys(FEATURE_SPECS).filter((id) => FEATURE_SPECS[id].minTier === TIER_FLEET);
const PRO_FEATURES = Object.keys(FEATURE_SPECS).filter((id) => FEATURE_SPECS[id].minTier === TIER_PRO);
const PILOT_FEATURES = Object.keys(FEATURE_SPECS).filter((id) => FEATURE_SPECS[id].minTier === "field_pilot");

const freeUser = { effective_plan: "free" };
const proUser = { effective_plan: "workbook_pro" };
const fleetUser = { effective_plan: "aegis_fleet" };

describe("tier gating with FREE_TESTING off", () => {
  it("keeps plan-based access", () => {
    expect(canAccess("workbooks", freeUser, false)).toBe(true);
    PRO_FEATURES.forEach((id) => expect(canAccess(id, freeUser, false)).toBe(false));
    PILOT_FEATURES.forEach((id) => expect(canAccess(id, proUser, false)).toBe(false));
    FLEET_FEATURES.forEach((id) => expect(canAccess(id, fleetUser, false)).toBe(true));
  });

  it("does not treat free users as Pro", () => {
    expect(hasProAccess(freeUser, false)).toBe(false);
    expect(hasProAccess(proUser, false)).toBe(true);
    expect(accessTier(TIER_FREE, false)).toBe(TIER_FREE);
  });

  it("still shows teasers and hides pilot features", () => {
    expect(tierShowsLockedTeaser(TIER_FREE, "timecards", false)).toBe(true);
    expect(tierHidesCompletely(TIER_FREE, "live_ops", false)).toBe(true);
  });
});

describe("tier gating with FREE_TESTING on", () => {
  it("opens Free, Pro and Field Pilot features to every plan", () => {
    [...PRO_FEATURES, ...PILOT_FEATURES].forEach((id) => {
      expect(canAccess(id, freeUser, true)).toBe(true);
      expect(canAccess(id, proUser, true)).toBe(true);
    });
    expect(hasProAccess(freeUser, true)).toBe(true);
  });

  it("keeps Fleet and Enterprise features gated for non-Fleet plans", () => {
    expect(FLEET_FEATURES.length).toBeGreaterThan(0);
    FLEET_FEATURES.forEach((id) => {
      expect(canAccess(id, freeUser, true)).toBe(false);
      expect(canAccess(id, proUser, true)).toBe(false);
      expect(canAccess(id, { effective_plan: "field_pilot" }, true)).toBe(false);
      expect(canAccess(id, fleetUser, true)).toBe(true);
    });
  });

  it("never raises the access tier to Fleet", () => {
    [TIER_FREE, TIER_PRO, "field_pilot"].forEach((tier) => expect(accessTier(tier, true)).not.toBe(TIER_FLEET));
    expect(tierHasAccess(TIER_PRO, "rbac_admin", true)).toBe(false);
  });

  it("leaves no locked teasers for Pro or Pilot features, but Fleet ones stay hidden", () => {
    expect(tierShowsLockedTeaser(TIER_FREE, "timecards", true)).toBe(false);
    expect(tierHidesCompletely(TIER_FREE, "live_ops", true)).toBe(false);
    expect(tierHidesCompletely(TIER_FREE, "rbac_admin", true)).toBe(true);
  });

  it("flags Fleet as the only paid tier", () => {
    expect(isPaidWhileTesting(TIER_FLEET)).toBe(true);
    expect(isPaidWhileTesting(TIER_PRO)).toBe(false);
    expect(isPaidWhileTesting("field_pilot")).toBe(false);
  });
});

describe("server-reported flag", () => {
  it("overrides the build constant per user", () => {
    expect(canAccess("timecards", { effective_plan: "free", free_testing: true })).toBe(true);
    expect(canAccess("timecards", { effective_plan: "free", free_testing: false })).toBe(false);
  });
});
