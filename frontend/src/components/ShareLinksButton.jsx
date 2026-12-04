import React from "react";
import CreateLinkButton from "./links/CreateLinkButton";

/**
 * Per-tool share button. It opens the single Create link panel (components/links/CreateLinkPanel.jsx),
 * pre-filled with this tool's scope and ids, so there is one link flow everywhere.
 * Props:
 *   scope         'live-ops' | 'stress' | 'fatigue' | 'wellbore' | 'reels' | 'treatment' | 'job' | 'all'
 *   targetId      optional scope-specific id
 *   rigId         rig whose live telemetry is shared
 *   reelId        reel whose fatigue state is shared
 *   surveyId      wellbore survey to share
 *   compact       render as icon-only when true
 */
export default function ShareLinksButton({ scope = "live-ops", targetId = null, rigId = null, reelId = null, surveyId = null, compact = false }) {
  return (
    <CreateLinkButton
      variant={compact ? "compact" : "inline"} label={compact ? "Create link" : "Client link"} testId="share-links-open-btn"
      title="Share this view with your client" context={{ scope, targetId, rigId, reelId, surveyId }}
    />
  );
}
