import React, { act } from "react";
import { createRoot } from "react-dom/client";
import ResultsPanel from "../ResultsPanel";
import { UnitProvider, useUnits } from "../../context/UnitContext";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function Harness() {
  const units = useUnits();
  return (
    <>
      <button type="button" onClick={units.toggle}>Toggle units</button>
      <ResultsPanel data={{ formula: "P = F / A", reference: "API RP 5C7" }} />
    </>
  );
}

test("formula and reference labels follow the active API/SI unit system", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  localStorage.clear();
  await act(async () => root.render(<UnitProvider><Harness /></UnitProvider>));
  expect(host.textContent).toContain("Formula (API)");
  expect(host.textContent).toContain("Reference (API display)");
  await act(async () => host.querySelector("button").click());
  expect(host.textContent).toContain("Formula (SI)");
  expect(host.textContent).toContain("Reference (SI display)");
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
});
