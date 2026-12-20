import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import { API } from "../context/AuthContext";
import { SEED_TELEMETRY, simTick, fromDaqSample } from "../lib/operatorConfig";

const SIM_TICK_MS = 500;
const LIVE_POLL_MS = 2000;
const LIVE_RECONNECT_MS = 5000;
const MAX_HISTORY_SAMPLES = 180;
const isFresh = (sample) => {
  const timestamp = sample?.source === "mqtt" ? sample.ts : sample?.created_at;
  if (typeof timestamp !== "string" || !timestamp) return false;
  const parsed = Date.parse(/Z|[+-]\d\d:??\d\d$/.test(timestamp) ? timestamp : `${timestamp}Z`);
  const age = Date.now() - parsed;
  return age >= 0 && age < 5000;
};

export function useOperatorFeed({ rigId, feedMode, minFt, maxFt, enabled = true }) {
  const [telemetry, setTelemetry] = useState(SEED_TELEMETRY);
  const [liveStale, setLiveStale] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [isSimRunning, setIsSimRunning] = useState(true);
  const [lastLiveSample, setLastLiveSample] = useState(null);
  const historyRef = useRef([]);
  // Observe raw frames before React batches updates or the cockpit fills missing channels.
  const observers = useRef(new Set());
  const observeSnapshots = useCallback((fn) => {
    const listeners = observers.current;
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, []);
  const push = (next) => { historyRef.current = [...historyRef.current.slice(-(MAX_HISTORY_SAMPLES - 1)), next]; return next; };

  useEffect(() => {
    if (!enabled || feedMode === "STANDBY" || !isSimRunning) return;
    if (feedMode === "LIVE" && !liveStale) return;
    const id = setInterval(() => {
      setLastLiveSample(null);
      setTelemetry((prev) => push(simTick(prev, playbackSpeed, minFt, maxFt)));
    }, SIM_TICK_MS);
    return () => clearInterval(id);
  }, [enabled, isSimRunning, feedMode, playbackSpeed, liveStale, minFt, maxFt]);

  useEffect(() => {
    if (!enabled) return;
    if (feedMode !== "LIVE") { setLiveStale(false); return; }
    let cancelled = false;
    let socket = null;
    let pollTimer = null;
    let reconnectTimer = null;
    let staleTimer = null;
    let lastReceivedAt = 0;
    let lastAcceptedTimestampMs = -Infinity;
    const interrupt = () => observers.current.forEach(fn => fn(null));
    const acceptSample = (sample) => {
      if (cancelled) return;
      if (sample?.source === "mqtt" && (sample.kind !== "telemetry_snapshots" ||
          sample.rig_id !== rigId || sample.is_historical_sync !== 0)) return;
      if (sample && isFresh(sample)) {
        const timestampMs = Date.parse(sample.event_at ?? sample.ts ?? sample.created_at ?? "");
        if (Number.isFinite(timestampMs) && timestampMs < lastAcceptedTimestampMs) return;
        if (Number.isFinite(timestampMs)) lastAcceptedTimestampMs = timestampMs;
        lastReceivedAt = Date.now();
        setLiveStale(false);
        setLastLiveSample(sample);
        setTelemetry((prev) => push(fromDaqSample(prev, sample)));
      } else {
        setLiveStale(true);
      }
    };
    const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;
    const poll = async () => {
      if (isOffline()) { setLiveStale(true); return; }
      try {
        const response = await axios.get(`${API}/liveops/stream`, { params: { limit: 1, rig_id: rigId }, withCredentials: true });
        acceptSample(response.data?.samples?.[0]);
      } catch (error) {
        if (!cancelled) setLiveStale(true);
        console.debug("[Operator] live poll failed", error?.response?.status || error?.message);
      }
    };
    const startPolling = () => {
      if (pollTimer !== null || cancelled || isOffline()) return;
      poll();
      pollTimer = setInterval(poll, LIVE_POLL_MS);
    };
    const connect = () => {
      if (cancelled) return;
      if (isOffline()) { reconnectTimer = setTimeout(connect, LIVE_RECONNECT_MS); return; }
      const wsUrl = new URL(`${API}/liveops/ws`, window.location.href);
      wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
      if (rigId) wsUrl.searchParams.set("rig_id", rigId);
      try {
        socket = new WebSocket(wsUrl.toString());
      } catch (error) {
        console.debug("[Operator] live WebSocket unavailable", error?.message);
        startPolling();
        reconnectTimer = setTimeout(connect, LIVE_RECONNECT_MS);
        return;
      }
      socket.onopen = () => {
        if (pollTimer !== null) { clearInterval(pollTimer); pollTimer = null; }
      };
      socket.onmessage = (event) => {
        if (cancelled || event.target !== socket) return;
        let message;
        try { message = JSON.parse(event.data); }
        catch (error) { console.debug("[Operator] invalid live WebSocket message", error?.message); return; }
        if (message.type === "telemetry") {
          const sample = message.sample;
          if (sample?.source === "mqtt" && sample.kind === "telemetry_snapshots") {
            observers.current.forEach(fn => fn(sample));
          }
          acceptSample(sample);
        }
        if (message.type === "resync_required") { interrupt(); setLiveStale(true); socket?.close(); }
      };
      socket.onerror = () => socket?.close();
      socket.onclose = () => {
        if (cancelled) return;
        interrupt();
        startPolling();
        reconnectTimer = setTimeout(connect, LIVE_RECONNECT_MS);
      };
    };
    // Transient drops only pause the feed; auth state is never touched here.
    const onOffline = () => {
      interrupt();
      if (pollTimer !== null) { clearInterval(pollTimer); pollTimer = null; }
      setLiveStale(true);
    };
    const onOnline = () => {
      if (cancelled) return;
      clearTimeout(reconnectTimer);
      startPolling();
      if (!socket || socket.readyState > 1) connect();
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    startPolling();
    connect();
    staleTimer = setInterval(() => {
      if (lastReceivedAt && Date.now() - lastReceivedAt > 5000) setLiveStale(true);
    }, LIVE_POLL_MS);
    return () => {
      cancelled = true;
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      if (pollTimer !== null) clearInterval(pollTimer);
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      if (staleTimer !== null) clearInterval(staleTimer);
      socket?.close();
    };
  }, [enabled, feedMode, rigId]);
  return useMemo(() => ({ telemetry, setTelemetry, liveStale, playbackSpeed, setPlaybackSpeed, isSimRunning, setIsSimRunning, historyRef, lastLiveSample, observeSnapshots }),
    [telemetry, liveStale, playbackSpeed, isSimRunning, lastLiveSample, observeSnapshots]);
}
