import { openTrial, readSnapshot } from "../shadow/trial";

const now = Date.parse("2026-01-01T10:00:00Z");
const scope = { user: "tester", team: "bench", job: "job", run: 1, rig: "fixture", revision: "map1" };
const sample = {
  source: "mqtt", kind: "telemetry_snapshots", is_historical_sync: 0, rig_id: scope.rig,
  id: "frame1", ts: new Date(now).toISOString(),
  channels: { encoder_1_depth_ft: 98, encoder_2_depth_ft: 100, unrelated: "private" },
};
beforeEach(() => sessionStorage.clear());

test("same-frame differences, missing and zero references, recovery and separation", () => {
  const trial = openTrial(scope, "bench1", 1000);
  expect(trial.capture(sample, now)).toMatchObject({ difference: -2, percent: -2 });
  const restored = openTrial(scope, "bench1", 1000);
  expect(restored.capture(sample, now).error).toMatch(/Duplicate/);
  expect(restored.capture({ ...sample, id: "older", ts: new Date(now - 1).toISOString() }, now).error).toMatch(/order/);
  expect(restored.capture({ ...sample, id: "partial", channels: { encoder_1_depth_ft: 11 } }, now))
    .toMatchObject({ difference: null, percent: null });
  expect(restored.capture({ ...sample, id: "zero", channels: { ...sample.channels, encoder_2_depth_ft: 0 } }, now))
    .toMatchObject({ difference: 98, percent: null });
  expect(restored.csv()).toContain("UNVERIFIED");
  expect(restored.csv()).not.toMatch(/private|tester|fixture/);
  expect(openTrial(scope, "bench2", 1000).records).toHaveLength(0);
  for (const key of Object.keys(scope)) {
    expect(openTrial({ ...scope, [key]: "different" }, "bench1", 1000).records).toHaveLength(0);
  }
  expect(() => openTrial(scope, "bench1", 2000)).toThrow(/original age/);
});

test.each([{ rig_id: "another" }, { kind: "encoder_consensus" }, { source: "sim" },
  { is_historical_sync: 1 }, { id: "" }, { ts: "bad" }, { ts: new Date(now + 1).toISOString() },
  { ts: new Date(now - 1001).toISOString() }, { channels: { encoder_1_depth_ft: NaN } },
  { channels: { encoder_1_depth_ft: false } }, { channels: {} }])("exclude invalid frame %j", patch => {
  expect(readSnapshot({ ...sample, ...patch }, scope.rig, 1000, now).error).toBeTruthy();
});

test("failed storage never counts a row as retained", () => {
  const storage = { getItem: () => null, setItem: jest.fn().mockImplementationOnce(() => {}).mockImplementation(() => { throw new Error("quota"); }) };
  const trial = openTrial(scope, "bench", 1000, storage);
  expect(() => trial.capture(sample, now)).toThrow("quota");
  expect(trial.records).toHaveLength(0);
});
