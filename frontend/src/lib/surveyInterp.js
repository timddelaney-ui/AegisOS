// Linear interpolation of survey station properties at a measured depth (ft)
const isFiniteStation = (station) => station && typeof station === "object"
  && Number.isFinite(station.md_ft);

export function isValidSurvey(survey) {
  const stations = survey?.stations;
  if (!Array.isArray(stations) || stations.length < 2) return false;
  return stations.every((station, index) => (
    isFiniteStation(station)
    && station.md_ft >= 0
    && Number.isFinite(station.inc_deg)
    && Number.isFinite(station.azi_deg)
    && Number.isFinite(station.tvd_ft)
    && Number.isFinite(station.north_ft)
    && Number.isFinite(station.east_ft)
    && (index === 0 || station.md_ft > stations[index - 1].md_ft)
  ));
}

export function stationAt(stations, md) {
  if (!Array.isArray(stations) || stations.length === 0
      || !stations.every((station, index) => isFiniteStation(station)
        && (index === 0 || station.md_ft > stations[index - 1].md_ft))) return null;
  const n = stations.length;
  if (md <= stations[0].md_ft) return { ...stations[0], i: 0, t: 0 };
  if (md >= stations[n - 1].md_ft) return { ...stations[n - 1], i: n - 2, t: 1 };
  let i = 0;
  while (i < n - 2 && stations[i + 1].md_ft < md) i++;
  const a = stations[i], b = stations[i + 1];
  const t = (md - a.md_ft) / Math.max(1e-6, b.md_ft - a.md_ft);
  const lerp = (k) => (a[k] || 0) + ((b[k] || 0) - (a[k] || 0)) * t;
  return {
    i, t, md_ft: md,
    tvd_ft: lerp("tvd_ft"), north_ft: lerp("north_ft"), east_ft: lerp("east_ft"),
    inc_deg: lerp("inc_deg"), azi_deg: lerp("azi_deg"),
    dls_deg_per_100ft: b.dls_deg_per_100ft ?? 0,
  };
}

export const surveyTD = (survey) => {
  const md = survey?.stations?.[survey.stations.length - 1]?.md_ft;
  return Number.isFinite(md) ? md : 0;
};

// DLS bands in °/100ft (matches MiniWellbore / API RP 7G convention used app-wide)
export const DLS_WARN = 3;
export const DLS_CRIT = 6;
export const dlsColor = (dls) => (dls < DLS_WARN ? "#10B981" : dls < DLS_CRIT ? "#F59E0B" : "#EF4444");
