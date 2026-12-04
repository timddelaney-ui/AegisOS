import React, { createContext, useContext, useEffect, useMemo, useState, useCallback } from "react";
import axios from "axios";
import { useAuth, API } from "./AuthContext";
import {
  TIER_PERSONAL,
  normalizeTier,
  FREE_TESTING,
  accessTier,
  canAccess as canAccessFeature,
  tierShowsLockedTeaser,
  tierHidesCompletely,
  minTierFor,
  FEATURE_SPECS,
} from "../lib/tiers";
import { getStateSync, setState } from "../lib/fieldStore";

const TierContext = createContext(null);

export const useTier = () => {
  const ctx = useContext(TierContext);
  if (!ctx) throw new Error("useTier must be used within TierProvider");
  return ctx;
};

/** Safe outside a TierProvider (public pages, isolated tests): falls back to the build-time flag. */
export const useFreeTesting = () => {
  const ctx = useContext(TierContext);
  return ctx ? ctx.freeTesting : FREE_TESTING;
};

export const TierProvider = ({ children }) => {
  const { user, loading: authLoading } = useAuth();
  const [tier, setTier] = useState(TIER_PERSONAL);
  const [betaUnlock, setBetaUnlock] = useState(false);
  // Server-reported FREE_TESTING wins over the build constant so the UI matches what the API enforces.
  const [freeTesting, setFreeTesting] = useState(FREE_TESTING);
  const [loaded, setLoaded] = useState(false);
  const [upgradeFor, setUpgradeFor] = useState(null);

  const refresh = useCallback(async () => {
    if (!user) {
      setTier(TIER_PERSONAL);
      setBetaUnlock(false);
      setFreeTesting(FREE_TESTING);
      setLoaded(true);
      return;
    }

    try {
      const { data } = await axios.get(`${API}/me/tier`, { withCredentials: true });
      const nextTier = normalizeTier(data?.tier || data?.effective_plan);
      setTier(nextTier);
      setBetaUnlock(Boolean(data?.beta_unlock));
      const nextFreeTesting = typeof data?.free_testing === "boolean" ? data.free_testing : FREE_TESTING;
      setFreeTesting(nextFreeTesting);
      setState(`offline_tier:${user.user_id}`, { tier: nextTier, betaUnlock: Boolean(data?.beta_unlock), freeTesting: nextFreeTesting });
    } catch (e) {
      const saved = !e.response ? getStateSync(`offline_tier:${user.user_id}`, null) : null;
      setTier(saved ? normalizeTier(saved.tier) : TIER_PERSONAL);
      setBetaUnlock(!!saved?.betaUnlock);
      setFreeTesting(typeof saved?.freeTesting === "boolean" ? saved.freeTesting : FREE_TESTING);
    } finally {
      setLoaded(true);
    }
  }, [user]);

  useEffect(() => {
    if (authLoading) return;
    refresh();
  }, [authLoading, refresh]);

  const canAccess = useCallback(
    (featureId) => canAccessFeature(featureId, { tier }, freeTesting),
    [tier, freeTesting],
  );

  const showsLockedTeaser = useCallback(
    (featureId) => tierShowsLockedTeaser(tier, featureId, freeTesting),
    [tier, freeTesting],
  );

  const hidesCompletely = useCallback(
    (featureId) => tierHidesCompletely(tier, featureId, freeTesting),
    [tier, freeTesting],
  );

  const promptUpgrade = useCallback((featureId) => setUpgradeFor(featureId), []);
  const dismissUpgrade = useCallback(() => setUpgradeFor(null), []);

  const value = useMemo(
    () => ({
      tier,
      freeTesting,
      accessTier: accessTier(tier, freeTesting),
      betaUnlock,
      loaded,
      refresh,
      canAccess,
      showsLockedTeaser,
      hidesCompletely,
      minTierFor,
      featureLabel: (featureId) => FEATURE_SPECS[featureId]?.label || featureId,
      upgradeFor,
      promptUpgrade,
      dismissUpgrade,
    }),
    [tier, freeTesting, betaUnlock, loaded, refresh, canAccess, showsLockedTeaser, hidesCompletely, upgradeFor, promptUpgrade, dismissUpgrade],
  );

  return <TierContext.Provider value={value}>{children}</TierContext.Provider>;
};
