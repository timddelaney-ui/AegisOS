import { useEffect, useMemo, useState } from "react";
import { useActiveJobSelection } from "../context/ActiveJobContext";
import { useCurrentDepth } from "../context/ActiveReelContext";
import { useJobPrefill } from "./useJobPrefill";
import { bendOptions, resolvePipe, resolveYoungs } from "../lib/stressInputs";

// One source of inputs for the Von Mises egg and the CT segment workbench.
// Everything is canonical IMPERIAL (ft, in, psi, lbf); panels convert for display.
export function useStressInputs() {
  const { activeReel } = useActiveJobSelection();
  const { currentDepth, setCurrentDepth } = useCurrentDepth();
  const seed = useJobPrefill();
  const [depth, setDepth] = useState(seed.depthFt ?? currentDepth ?? 0);
  const [p_i, setPi] = useState(seed.telemetry?.internalPress ?? 5000);
  const [p_o, setPo] = useState(seed.telemetry?.annulusPress ?? 0);
  const [F_axial, setF] = useState(seed.telemetry?.axial_force_lbf ?? 0);
  const [manual, setManual] = useState({ od_in: null, wt_in: null, grade: "", smys_psi: null });
  const [enteredE, setEnteredE] = useState(null);
  const [bendKey, setBendKey] = useState("straight");
  const [customRadius, setCustomRadius] = useState(null);

  useEffect(() => { setCurrentDepth(depth); }, [depth, setCurrentDepth]);

  const { pipe, problems, notes } = useMemo(
    () => resolvePipe({ reel: activeReel, depthFt: depth, manual }),
    [activeReel, depth, manual],
  );
  const options = useMemo(() => bendOptions(activeReel, pipe), [activeReel, pipe]);
  const youngs = useMemo(() => resolveYoungs(activeReel, enteredE), [activeReel, enteredE]);
  const selected = options.find((o) => o.key === bendKey) || options[0];
  const bendRadiusIn = selected.key === "custom" ? customRadius : selected.radius_in;

  return {
    activeReel, seed,
    depth, setDepth, p_i, setPi, p_o, setPo, F_axial, setF,
    manual, setManual, pipe, problems, notes,
    youngs, setEnteredE,
    bendOptions: options, bendKey: selected.key, setBendKey, customRadius, setCustomRadius, bendRadiusIn,
  };
}
