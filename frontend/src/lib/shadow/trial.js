import { row } from "./shadowReport";
import { pctDelta } from "./variance";
export const LOG_MAX = 5000;

export const CHANNELS = [
  "encoder_1_depth_ft", "encoder_2_depth_ft", "encoder_3_depth_ft",
  "wellhead_pressure_psi", "circulating_pressure_psi", "pipe_weight_lbs", "injector_speed_ft_per_min",
];

export function readSnapshot(sample, rig, maxAgeMs, now) {
  if (!rig || sample?.rig_id !== rig || sample.source !== "mqtt" ||
      sample.kind !== "telemetry_snapshots" || sample.is_historical_sync !== 0) {
    return { error: "Not a live snapshot for this rig" };
  }
  if (typeof sample.id !== "string" || !sample.id.trim() || sample.id.length > 128 ||
      typeof sample.ts !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(sample.ts)) {
    return { error: "Missing ID or timestamp with zone" };
  }
  const time = Date.parse(sample.ts);
  if (!Number.isFinite(time) || time > now || !Number.isFinite(maxAgeMs) || maxAgeMs <= 0 || now - time > maxAgeMs) {
    return { error: "Stale or invalid time; check clocks and connection" };
  }
  const values = CHANNELS.map(key => sample.channels?.[key] ?? null);
  if (!values.some(Number.isFinite) || values.some(v => v !== null && !Number.isFinite(v))) {
    return { error: "No usable review channels" };
  }
  const [first, second] = values;
  const difference = first != null && second != null ? first - second : null;
  if (difference !== null && !Number.isFinite(difference)) return { error: "Depth difference overflow" };
  return { id: sample.id, ts: sample.ts, time, received: new Date(now).toISOString(), values,
    difference, percent: pctDelta(first, second) };
}

// One append per snapshot. The trial is local to this tab and never auto-resumes.
export function openTrial(scope, trialId, maxAgeMs, storage = window.sessionStorage) {
  if (![scope.user, scope.team, scope.job, scope.run, scope.rig, scope.revision, trialId].every(Boolean) ||
      !Number.isFinite(maxAgeMs) || maxAgeMs <= 0) throw new Error("Incomplete scope or invalid age limit.");
  const prefix = `shadow:v1:${JSON.stringify([scope, trialId])}:`;
  const saved = storage.getItem(prefix + "age");
  if (saved !== null && Number(saved) !== maxAgeMs) throw new Error("Use the original age limit or a new trial ID.");
  storage.setItem(prefix + "age", String(maxAgeMs));
  const records = [];
  const ids = new Set();
  let latestTime = -Infinity;
  const append = (record) => {
    records.push(record);
    if (record.id) {
      ids.add(record.id);
      latestTime = record.time;
    }
  };
  while (records.length < LOG_MAX) {
    const raw = storage.getItem(prefix + records.length);
    if (raw === null) break;
    append(JSON.parse(raw));
  }
  const write = (record) => {
    if (records.length >= LOG_MAX) throw new Error("Trial full. Export and start a new trial ID.");
    storage.setItem(prefix + records.length, JSON.stringify(record));
    append(record);
  };
  return {
    records,
    mark(message, now) { write({ received: new Date(now).toISOString(), error: message }); },
    capture(sample, now) {
      let record = readSnapshot(sample, scope.rig, maxAgeMs, now);
      if (!record.error && record.time < latestTime) record = { error: "Out-of-order snapshot" };
      if (!record.error && ids.has(record.id)) record = { error: "Duplicate snapshot" };
      if (record.error) {
        record.received = new Date(now).toISOString();
        if (sample?.rig_id === scope.rig && typeof sample.id === "string") record.excludedId = sample.id.slice(0, 128);
      }
      write(record);
      return record;
    },
    csv() {
      return [
        row(["UNVERIFIED - decision support only - qualified engineer review required"]),
        row(["trial", trialId, "map_revision", scope.revision, "max_age_ms", maxAgeMs, "source", "MQTT snapshots; edge time, not instrument time"]),
        row(["Capture continuity", records[records.length - 1]?.error === "Stopped by observer" ? "Observer stopped; inspect gaps" : "Incomplete or active"]),
        row(["browser_utc", "edge_time", "snapshot_id", "event", ...CHANNELS, "encoder_1_minus_2_ft", "delta_vs_2_pct"]),
        ...records.map(r => row([r.received, r.ts, r.id || r.excludedId, r.error || (r.difference == null ? "No depth pair" : "Paired depths"),
          ...(r.values || CHANNELS.map(() => null)), r.difference, r.percent])),
      ].join("\n");
    },
  };
}
