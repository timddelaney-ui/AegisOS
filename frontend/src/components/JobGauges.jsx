import React, { memo } from "react";
import { AlertOctagon, AlertTriangle } from "lucide-react";
import { useOperatorTelemetry } from "../context/OperatorTelemetryContext";
import { useOperatorUnits } from "./operator/useOperatorUnits";

export const JobGauge = memo(function JobGauge({ title, value, unit, source, testId, state }) {
  return (
    <div className={`job-card job-gauge${state ? ` job-gauge-${state}` : ""}`} data-testid={testId}>
      <h3>{title}</h3><strong>{value ?? "--"} <small>{unit}</small></strong>
      {state && (
        <span className="job-gauge-flag" data-testid={`${testId}-state`}>
          {state === "critical" ? <AlertOctagon size={14} aria-hidden="true" /> : <AlertTriangle size={14} aria-hidden="true" />}
          {state === "critical" ? "CRITICAL" : "WARNING"}
        </span>
      )}
      <p className="job-muted">{source}</p>
    </div>
  );
});

export default memo(function JobGauges() {
  const { telemetry, bitFt, sourceLabel, sourceFor } = useOperatorTelemetry();
  const units = useOperatorUnits();
  return (
    <div className="grid grid-cols-2 gap-2">
      <JobGauge title="Bit depth" value={bitFt === null ? "--" : units.show(bitFt, "depth", 1)} unit={units.label("depth")} source={sourceFor?.("depth") || sourceLabel} testId="job-bit-depth" />
      <JobGauge title="Von Mises" value={telemetry?.vonMises?.toFixed(1)} unit="%SMYS" source={sourceFor?.("vonMises") || sourceLabel} testId="job-von-mises" />
    </div>
  );
});
