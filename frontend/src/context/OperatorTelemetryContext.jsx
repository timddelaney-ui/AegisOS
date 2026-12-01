import React, { createContext, useCallback, useContext, useMemo, useRef } from "react";
import { useActiveJobSelection, useJobActions, useJobMode } from "./ActiveJobContext";
import { useTier } from "./TierContext";
import { useCachedApi } from "../hooks/useCachedApi";
import { useOperatorFeed } from "../hooks/useOperatorFeed";
import { useDepthCorrelation } from "../components/operator/useOperatorSync";
import { isValidSurvey, surveyTD } from "../lib/surveyInterp";
import { DEPTH_MIN_FT, DEPTH_MAX_FT } from "../lib/operatorConfig";
import { operatorValueSource } from "../lib/operatorSources";

export const OperatorTelemetryContext = createContext({
  telemetry: null, sourceLabel: "no current feed", history: [], bitFt: null,
});
export const useOperatorTelemetry = () => useContext(OperatorTelemetryContext);
const SnapshotReaderContext = createContext(() => null);
export const useOperatorSnapshotReader = () => useContext(SnapshotReaderContext);

function ScopedFeed({ job, surveys, loadLiveFeed, children }) {
  const feedMode = useJobMode();
  const { updateJob } = useJobActions();
  const survey = surveys.find((item) => item.survey_id === job.well.surveyId && isValidSurvey(item)) || null;
  const minFt = survey ? survey.stations[0].md_ft : DEPTH_MIN_FT;
  const maxFt = survey ? surveyTD(survey) : DEPTH_MAX_FT;
  const corr = useDepthCorrelation(job.well.surveyId);
  const feed = useOperatorFeed({ rigId: job.rig, feedMode, minFt, maxFt, enabled: loadLiveFeed });
  const live = feedMode === "LIVE" && !feed.liveStale && !!feed.lastLiveSample;
  const sourceLabel = live ? "live DAQ (missing channels held)" : operatorValueSource({ feedMode, ...feed }, "depth");
  const sourceFor = useCallback((key) => operatorValueSource({ feedMode, liveStale: feed.liveStale, lastLiveSample: feed.lastLiveSample }, key),
    [feedMode, feed.liveStale, feed.lastLiveSample]);
  const setFeedMode = useCallback((mode) => updateJob({ mode }), [updateJob]);
  const value = useMemo(() => ({
    ...feed, feedMode, sourceLabel, sourceFor, live, minFt, maxFt, corr, survey, surveys,
    surveyId: job.well.surveyId,
    setSurveyId: (id) => updateJob({ well: { name: surveys.find((item) => item.survey_id === id)?.well_name || job.well.name, surveyId: id } }),
    setFeedMode,
    bitFt: corr.moveTarget === "ct_string" ? feed.telemetry.depth + corr.offsetFt : feed.telemetry.depth,
  }), [feed, feedMode, sourceLabel, sourceFor, live, minFt, maxFt, corr, survey, surveys, job.well, updateJob, setFeedMode]);
  const latest = useRef(value);
  latest.current = value;
  const readSnapshot = useCallback(() => latest.current, []);
  return <SnapshotReaderContext.Provider value={readSnapshot}><OperatorTelemetryContext.Provider value={value}>{children}</OperatorTelemetryContext.Provider></SnapshotReaderContext.Provider>;
}

export function OperatorTelemetryProvider({
  children,
  rigIdOverride = null,
  surveyIdOverride = null,
  loadLiveFeed = true,
  loadSurveys = true,
}) {
  const job = useActiveJobSelection();
  const { canAccess } = useTier();
  const available = canAccess("live_ops");
  const surveys = useCachedApi("/surveys", {}, available && loadSurveys);
  const rigId = rigIdOverride || job.rig;
  const surveyId = surveyIdOverride || job.well.surveyId;
  const scopedJob = useMemo(() => ({
    ...job,
    rig: rigId,
    well: { ...job.well, surveyId },
  }), [job, rigId, surveyId]);
  if (!available) return children;
  return <ScopedFeed key={`${job.jobId}:${job.runNumber}:${rigId}:${surveyId}`} job={scopedJob} surveys={surveys.data?.surveys || EMPTY_SURVEYS} loadLiveFeed={loadLiveFeed}>{children}</ScopedFeed>;
}
const EMPTY_SURVEYS = [];
