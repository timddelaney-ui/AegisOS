// CT fatigue client helpers: API calls, error parsing, import mapping, QC rows, chart bins
// and String Setup form <-> request conversion. Canonical values are IMPERIAL (ft, in, psi).
import { api } from "../api/client";
import { API } from "../context/AuthContext";

const base = () => `${API}/ct-fatigue`;
const enc = encodeURIComponent;
const data = (r) => r.data;

/** multipart body; null/undefined fields are omitted, everything else is sent as text. */
export function importForm(fields) {
  const fd = new FormData();
  Object.entries(fields).forEach(([k, v]) => {
    if (v === null || v === undefined) return;
    if (typeof Blob !== "undefined" && v instanceof Blob) fd.append(k, v, v.name || "upload.csv");
    else fd.append(k, typeof v === "object" ? JSON.stringify(v) : String(v));
  });
  return fd;
}

export const ctApi = {
  models: () => api.get(`${base()}/models`).then(data),
  reel: (reelId) => api.get(`${base()}/reels/${enc(reelId)}`).then(data),
  saveSetup: (reelId, body) => api.put(`${base()}/reels/${enc(reelId)}/setup`, body).then(data),
  addCut: (reelId, body) => api.post(`${base()}/reels/${enc(reelId)}/cuts`, body).then(data),
  undoCut: (cutId, reason) => api.post(`${base()}/cuts/${enc(cutId)}/undo`, { reason }).then(data),
  mappings: () => api.get(`${base()}/mappings`).then((r) => r.data.mappings || []),
  saveMapping: (name, mapping, header) => api.post(`${base()}/mappings`, { name, mapping, header }).then(data),
  deleteMapping: (mappingId) => api.delete(`${base()}/mappings/${enc(mappingId)}`).then(data),
  inspect: (file) => api.post(`${base()}/import/inspect`, importForm({ file })).then(data),
  preview: ({ file, mapping, reelId, origin, bhaLengthFt }) => api.post(`${base()}/import/preview`, importForm({
    file, mapping, reel_id: reelId || null, origin, bha_length_ft: bhaLengthFt,
  })).then(data),
  commit: ({ file, mapping, reelId, jobName, bhaLengthFt, origin, acknowledgeQc, saveMappingAs }) => api.post(
    `${base()}/import/commit`,
    importForm({
      file, mapping, reel_id: reelId, job_name: jobName, bha_length_ft: bhaLengthFt, origin,
      acknowledge_qc: Boolean(acknowledgeQc), save_mapping_as: saveMappingAs || null,
    }),
  ).then(data),
  manualJob: (reelId, body) => api.post(`${base()}/reels/${enc(reelId)}/manual-job`, body).then(data),
  damage: (reelId, jobId) => api.get(`${base()}/reels/${enc(reelId)}/damage`, { params: jobId ? { job_id: jobId } : {} }).then(data),
  history: (reelId) => api.get(`${base()}/reels/${enc(reelId)}/history`).then(data),
  undoJob: (jobId, reason) => api.post(`${base()}/jobs/${enc(jobId)}/undo`, { reason }).then(data),
  eventsCsv: (jobId) => api.get(`${base()}/jobs/${enc(jobId)}/events.csv`, { responseType: "blob" }).then(data),
};

/** Normalise FastAPI errors: string detail, {message, problems, requires, ...} or pydantic list. */
export function apiError(err) {
  const status = err?.response?.status ?? null;
  const d = err?.response?.data?.detail;
  if (Array.isArray(d)) {
    return {
      status, message: "Some inputs are invalid.",
      problems: d.map((x) => {
        const loc = (x?.loc || []).filter((l) => l !== "body").join(".");
        return loc ? `${loc}: ${x?.msg}` : String(x?.msg || x);
      }),
    };
  }
  if (d && typeof d === "object") {
    return {
      status, message: d.message || "Request failed.", problems: d.problems || [],
      requires: d.requires || null, candidates: d.candidates || null,
      duplicate_of: d.duplicate_of || null, match: d.match || null,
    };
  }
  if (typeof d === "string") return { status, message: d, problems: [] };
  if (!err?.response) return { status, message: "Network error: the server could not be reached.", problems: [] };
  return { status, message: err?.message || "Request failed.", problems: [] };
}

export const errorText = (err) => {
  const e = apiError(err);
  return [e.message, ...e.problems].join(" ");
};

/** Mapping as the backend expects it: drops UI-only fields (confidence) and unmapped columns. */
export function cleanMapping(m) {
  const columns = {};
  Object.entries(m?.columns || {}).forEach(([field, spec]) => {
    if (!spec?.column) return;
    columns[field] = field === "timestamp" ? { column: spec.column } : { column: spec.column, unit: spec.unit || null };
  });
  const ts = m?.timestamp || {};
  const timestamp = { format: ts.format || "auto", utc_offset_minutes: Number(ts.utc_offset_minutes) || 0 };
  if (ts.pattern) timestamp.pattern = ts.pattern;
  if (ts.date_column) timestamp.date_column = ts.date_column;
  if (ts.start_time) timestamp.start_time = ts.start_time;
  const out = { columns, timestamp, decimal: m?.decimal || ".", options: { ...(m?.options || {}) } };
  if (m?.delimiter) out.delimiter = m.delimiter;
  if (Array.isArray(m?.null_values)) out.null_values = m.null_values;
  return out;
}

/** Apply a timestamp-format candidate from a 422 (format name or strftime pattern). */
export function applyTimestampCandidate(mapping, candidate) {
  const isPattern = String(candidate).includes("%");
  return {
    ...mapping,
    timestamp: {
      ...(mapping?.timestamp || {}),
      format: isPattern ? "strftime" : candidate,
      pattern: isPattern ? candidate : undefined,
    },
  };
}

/** QC flag rows; the counts add up to qc.flag_total. */
export function qcFlags(qc, fieldLabels = {}) {
  if (!qc) return [];
  const label = (f) => fieldLabels[f] || f.replace(/_/g, " ");
  const rows = [
    { key: "timestamp_unparseable", label: "Unparseable timestamps (row dropped)", ...pick(qc.timestamp_unparseable) },
    { key: "out_of_order", label: "Out-of-order rows (sorted into place)", ...pick(qc.out_of_order) },
    { key: "duplicates_exact", label: "Exact duplicate rows (first kept)", ...pick(qc.duplicates?.exact) },
    { key: "duplicates_conflicting", label: "Same timestamp, different values (first kept)", ...pick(qc.duplicates?.conflicting) },
    {
      key: "gaps", label: `Time gaps > ${fmtSeconds(qc.gaps?.threshold_s)} (bend counts are a lower bound)`,
      count: qc.gaps?.count || 0,
      lines: (qc.gaps?.items || []).map((g) => g.line_before),
      detail: (qc.gaps?.items || []).slice(0, 5).map((g) => `${fmtSeconds(g.duration_s)} after line ${g.line_before}`).join("; "),
    },
  ];
  Object.entries(qc.missing || {}).forEach(([f, v]) => rows.push({ key: `missing_${f}`, label: `Missing ${label(f)}`, ...pick(v) }));
  Object.entries(qc.invalid || {}).forEach(([f, v]) => rows.push({ key: `invalid_${f}`, label: `Non-numeric ${label(f)}`, ...pick(v) }));
  Object.entries(qc.spikes || {}).forEach(([f, v]) => rows.push({
    key: `spikes_${f}`, label: `Spikes in ${label(f)} (${v.excluded ? "excluded" : "kept"})`, ...pick(v),
  }));
  return rows;
}

const pick = (v) => ({ count: v?.count || 0, lines: v?.lines || [] });

export function fmtSeconds(s) {
  const v = Number(s);
  if (!Number.isFinite(v)) return "—";
  if (v < 120) return `${Number(v.toFixed(1))} s`;
  if (v < 7200) return `${Number((v / 60).toFixed(1))} min`;
  return `${Number((v / 3600).toFixed(1))} h`;
}

export const ORIGIN_STYLE = {
  prior: { label: "Prior fatigue (manual, String Setup)", short: "prior", color: "#7C3AED" },
  imported: { label: "Imported (DAQ CSV)", short: "imported", color: "#0369A1" },
  manual: { label: "Manual entry", short: "manual", color: "#B45309" },
  simulated: { label: "Simulated (sandbox only)", short: "simulated", color: "#BE185D" },
};
export const STACK_ORDER = ["prior", "imported", "manual", "simulated"];

/**
 * Per-section damage reduced to at most maxBins bars. Each bar shows the WORST section in its
 * range (never an average, so peaks are not hidden). Values are damage fractions (1 = 100 % Miner).
 */
export function damageBins({ sectionLengthFt, live = [], stacks = {}, keys = STACK_ORDER, overlay = null, maxBins = 400 }) {
  const L = Number(sectionLengthFt);
  const n = Math.max(0, ...keys.map((k) => (stacks[k] || []).length), live.length);
  if (!(L > 0) || !n) return [];
  const v = (k, i) => {
    const x = Number(stacks[k]?.[i]);
    return Number.isFinite(x) ? x : 0;
  };
  const total = (i) => keys.reduce((s, k) => s + v(k, i), 0);
  const per = Math.max(1, Math.ceil(n / Math.max(1, maxBins)));
  const bins = [];
  for (let i0 = 0; i0 < n; i0 += per) {
    const i1 = Math.min(n, i0 + per) - 1;
    let worst = -1;
    let anyLive = false;
    let ov = null;
    for (let i = i0; i <= i1; i += 1) {
      const isLive = Boolean(live[i]);
      if (isLive && !anyLive) worst = -1; // live sections always win over removed ones
      anyLive = anyLive || isLive;
      if ((isLive || !anyLive) && (worst < 0 || total(i) > total(worst))) worst = i;
      const o = Number(overlay?.[i]);
      if (Number.isFinite(o)) ov = ov === null ? o : Math.max(ov, o);
    }
    const values = Object.fromEntries(keys.map((k) => [k, v(k, worst)]));
    bins.push({
      start_ft: i0 * L, end_ft: (i1 + 1) * L, first: i0, last: i1, section: worst, live: anyLive,
      values, total: total(worst), overlay: ov,
    });
  }
  return bins;
}

/** Smallest "nice" number (1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8 × 10^k) >= v. */
export function niceCeil(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((m) => m * p).find((m) => m >= v * (1 - 1e-12));
}

/** About `count` round ticks covering [lo, hi]. */
export function niceTicks(lo, hi, count = 6) {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / count;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= raw);
  const out = [];
  for (let i = Math.ceil(lo / step); i * step <= hi + 1e-9 * step; i += 1) out.push(Number((i * step).toPrecision(12)));
  return out;
}

/** Axis position of a material coordinate: distance from the current downhole or core end. */
export function refPosition(materialFt, reference, liveRange) {
  const [cLo, cHi] = liveRange || [0, 0];
  return reference === "core" ? materialFt - cLo : cHi - materialFt;
}

// Comma / semicolon / tab separate fields without collapsing ("1000,,200" leaves circ blank);
// lines without any of them split on spaces. "-", "nan" and "n/a" are explicit blanks.
const BLANK = new Set(["", "-", "nan", "na", "n/a"]);
const splitLine = (line) => (/[,;\t]/.test(line) ? line.split(/[,;\t]/) : line.split(/\s+/)).map((x) => x.trim());
const cellValue = (x) => {
  if (BLANK.has(x.toLowerCase())) return undefined;
  const n = Number(x);
  return Number.isFinite(n) ? n : NaN;
};

/**
 * Manual depth trace, one point per line: depth[, circ_pressure[, whp[, time_s]]] in the user's
 * units ('#' starts a comment). Converters map display units to canonical ft / psi.
 */
export function parseManualPoints(text, { toDepthFt = (x) => x, toPsi = (x) => x } = {}) {
  const points = [];
  const errors = [];
  String(text || "").split(/\r?\n/).forEach((raw, idx) => {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) return;
    const parts = splitLine(line);
    if (parts.length > 4) { errors.push(`line ${idx + 1}: at most 4 values (depth, circ, whp, time)`); return; }
    const vals = parts.map(cellValue);
    if (vals.some((x) => Number.isNaN(x))) { errors.push(`line ${idx + 1}: values must be numbers`); return; }
    const [d, c, w, t] = vals;
    if (d === undefined) { errors.push(`line ${idx + 1}: depth is required`); return; }
    const p = { depth_ft: toDepthFt(d) };
    if (c !== undefined) p.circulating_pressure_psi = toPsi(c);
    if (w !== undefined) p.wellhead_pressure_psi = toPsi(w);
    if (t !== undefined) p.ts = t;
    points.push(p);
  });
  const withTs = points.filter((p) => p.ts !== undefined).length;
  if (withTs && withTs !== points.length) errors.push("Give a time for every point or for none (then points are 60 s apart).");
  if (points.length < 2 && !errors.length) errors.push("Enter at least 2 points.");
  return { points, errors };
}

/** "x, y" per line -> [[x, y], ...] (tabulated fatigue curve, derating table). */
export function parsePairs(text) {
  const pairs = [];
  const errors = [];
  String(text || "").split(/\r?\n/).forEach((raw, idx) => {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) return;
    const parts = splitLine(line).map(cellValue);
    if (parts.length !== 2 || parts.some((x) => x === undefined || Number.isNaN(x))) errors.push(`line ${idx + 1}: expected two numbers`);
    else pairs.push(parts);
  });
  return { pairs, errors };
}

export const pairsText = (pairs) => (pairs || []).map((p) => `${p[0]}, ${p[1]}`).join("\n");

const NUM_KEYS = [
  "section_length_ft", "reel_core_diameter_in", "wraps_per_layer", "gooseneck_radius_in", "gooseneck_arc_deg",
  "ref_to_gooseneck_ft", "gooseneck_to_reel_ft", "youngs_modulus_psi", "reversal_deadband_ft",
];
export const SETUP_NUMBER_KEYS = NUM_KEYS;

let rowSeq = 0;
/** Stable React key for editable table rows (never sent to the API). */
export const rowKey = () => { rowSeq += 1; return `row${rowSeq}`; };

/** Display dimension (lib/units.js) for a backend unit string. */
export const dimForUnit = (unit) => ({ ft: "depth", in: "bend_radius", psi: "stress" }[unit] || null);

/** Editable form state from GET /ct-fatigue/reels/{id}. Nothing is defaulted. */
export function setupFormFromState(state) {
  const setup = state?.setup || {};
  const reel = state?.reel || {};
  const fm = setup.fatigue_model || {};
  const params = { ...(fm.params || {}) };
  const der = setup.pressure_derating;
  return {
    total_length_ft: reel.total_length_ft ?? null,
    intervals: (reel.intervals || []).map((iv) => ({
      _k: rowKey(), start_md_ft: iv.start_md_ft ?? null, end_md_ft: iv.end_md_ft ?? null, od_in: iv.od_in ?? null,
      wt_in: iv.wt_in ?? null, grade: iv.grade || "", smys_psi: iv.smys_psi ?? null,
    })),
    ...Object.fromEntries(NUM_KEYS.map((k) => [k, setup[k] ?? null])),
    model_id: fm.model_id || "",
    params,
    points_text: pairsText(params.points),
    derating_enabled: Boolean(der),
    derating_basis: der?.basis || "",
    derating_points_text: pairsText(der?.points),
    derating_source: der?.source || "",
    welds: (setup.welds || []).map((w) => ({ _k: rowKey(), position_ft: w.position_ft, life_factor: w.life_factor, label: w.label || "" })),
    prior_fatigue: (setup.prior_fatigue || []).map((p) => ({ _k: rowKey(), start_ft: p.start_ft, end_ft: p.end_ft, damage: p.damage })),
  };
}

/** PUT body from the form. Returns { body, errors }; errors block saving client-side. */
export function setupBodyFromForm(form, { includeTaper, models = [], reason, reevaluate = false } = {}) {
  const errors = [];
  const body = {};
  NUM_KEYS.forEach((k) => { body[k] = form[k] === "" || form[k] === undefined ? null : form[k]; });

  const spec = models.find((m) => m.model_id === form.model_id);
  if (!spec) errors.push("Choose a fatigue model.");
  const params = {};
  (spec?.parameters || []).forEach((p) => {
    if (p.name === "points") {
      const { pairs, errors: e } = parsePairs(form.points_text);
      e.forEach((x) => errors.push(`Fatigue curve ${x}`));
      if (pairs.length) params.points = pairs;
      return;
    }
    const v = form.params?.[p.name];
    if (p.unit === "text") {
      if (String(v || "").trim()) params[p.name] = String(v).trim();
    } else if (v !== null && v !== undefined && v !== "") params[p.name] = Number(v);
    if (p.required && params[p.name] === undefined) errors.push(`Fatigue model: ${p.description || p.name} is required.`);
  });
  body.fatigue_model = spec ? { model_id: spec.model_id, params } : null;

  if (form.derating_enabled) {
    const { pairs, errors: e } = parsePairs(form.derating_points_text);
    e.forEach((x) => errors.push(`Pressure derating ${x}`));
    if (!form.derating_basis) errors.push("Pressure derating: choose the basis.");
    body.pressure_derating = { basis: form.derating_basis, points: pairs, source: String(form.derating_source || "").trim() };
  } else {
    body.pressure_derating = null;
  }

  body.welds = (form.welds || []).map((w) => ({ position_ft: w.position_ft, life_factor: w.life_factor, label: w.label || "" }));
  body.prior_fatigue = (form.prior_fatigue || []).map((p) => ({ start_ft: p.start_ft, end_ft: p.end_ft, damage: p.damage }));

  if (includeTaper) {
    const intervals = (form.intervals || []).map((iv) => {
      const out = { start_md_ft: iv.start_md_ft, end_md_ft: iv.end_md_ft, od_in: iv.od_in, wt_in: iv.wt_in, grade: String(iv.grade || "").trim() };
      if (iv.smys_psi) out.smys_psi = iv.smys_psi;
      return out;
    });
    intervals.forEach((iv, i) => {
      if (!iv.grade) errors.push(`Taper interval ${i + 1}: grade is required.`);
      if ([iv.start_md_ft, iv.end_md_ft, iv.od_in, iv.wt_in].some((x) => x === null || x === undefined || x === "")) {
        errors.push(`Taper interval ${i + 1}: start, end, OD and wall are required.`);
      }
    });
    if (!intervals.length) errors.push("Add at least one taper interval.");
    if (!(Number(form.total_length_ft) > 0)) errors.push("String length is required.");
    body.taper = { total_length_ft: form.total_length_ft, intervals };
  }
  body.reevaluate_history = Boolean(reevaluate);
  if (reason) body.reason = reason;
  return { body, errors };
}

/** Save a Blob as a file (events CSV download through the authenticated client). */
export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
