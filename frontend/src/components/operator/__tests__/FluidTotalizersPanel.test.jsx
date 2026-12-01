import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { FluidTotalizersPanel } from "../FluidTotalizersPanel";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

test("plots selected fluid channels as incoming DAQ rates change", async () => {
  localStorage.clear();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const render = (telemetry) => root.render(<FluidTotalizersPanel telemetry={telemetry} />);
  try {
    await act(async () => render({ acid_rate: 2, acid_volume: 10 }));
    await act(async () => render({ acid_rate: 4, acid_volume: 12 }));
    const chart = host.querySelector('[data-testid="fluid-acid-chart"]');
    expect(chart).toBeTruthy();
    expect(chart.getAttribute("aria-label")).toContain("last 2 samples");
    expect(chart.querySelector("polyline").getAttribute("points").split(" ")).toHaveLength(2);
    expect(host.querySelector('[data-testid="fluid-frSlug-chart"]')).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
  }
});
