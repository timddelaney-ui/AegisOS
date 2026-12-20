import React, { act } from "react";
import { createRoot } from "react-dom/client";
import LiveTrial from "./LiveTrial";

let mockReceive;
const mockObserve = jest.fn();
jest.mock("../../context/OperatorTelemetryContext", () => ({
  useOperatorTelemetry: () => ({ feedMode: "LIVE", observeSnapshots: mockObserve }),
}));

test("observation requires confirmation, disarms on gap, expiry and scope change", () => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  jest.useFakeTimers();
  mockObserve.mockImplementation(fn => {
    mockReceive = fn;
    return () => { mockReceive = null; };
  });
  sessionStorage.clear();
  const confirm = jest.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  const scope = { user: "demo", team: "team", job: "example", rig: "bench", run: 1, revision: "r1" };
  const host = document.createElement("div");
  const root = createRoot(host);
  const click = text => act(() => [...host.querySelectorAll("button")].find(b => b.textContent.includes(text)).click());
  try {
    act(() => root.render(<LiveTrial scope={scope} trialId="one" />));
    const age = host.querySelector("input");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(age, "1");
      age.dispatchEvent(new Event("input", { bubbles: true }));
    });
    click("Open local");
    click("Start observation");
    expect(mockObserve).not.toHaveBeenCalled();
    click("Start observation");
    act(() => mockReceive({ id: "sample", source: "mqtt", kind: "telemetry_snapshots", rig_id: scope.rig,
      is_historical_sync: 0, ts: new Date().toISOString(), channels: { encoder_1_depth_ft: 10, encoder_2_depth_ft: 12 } }));
    expect(host.textContent).toContain("-2.000 ft");
    act(() => mockReceive(null));
    expect(mockReceive).toBeNull();
    expect(host.textContent).not.toContain("-2.000 ft");
    click("Start observation");
    act(() => jest.advanceTimersByTime(1500));
    expect(mockReceive).toBeNull();
    expect(host.textContent).toContain("Capture stopped");
    click("Start observation");
    act(() => root.render(<LiveTrial scope={scope} trialId="two" />));
    expect(mockReceive).toBeNull();
    expect(host.textContent).toContain("Open local trial");
  } finally {
    act(() => root.unmount());
    confirm.mockRestore();
    jest.useRealTimers();
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
