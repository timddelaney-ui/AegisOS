import React, { useMemo, useState } from "react";
import { toast } from "sonner";
import FileDropzone from "../FileDropzone";
import UnitNumberInput from "../UnitNumberInput";
import DamageChart from "./DamageChart";
import { useUnits } from "../../context/UnitContext";
import {
  apiError, applyTimestampCandidate, cleanMapping, ctApi, fmtSeconds, ORIGIN_STYLE, qcFlags,
} from "../../lib/ctFatigue";

const box = "border rounded px-1.5 py-0.5 bg-white disabled:bg-[#F3F4F6]";
const pct = (d, digits = 2) => (Number.isFinite(Number(d)) ? `${(Number(d) * 100).toFixed(digits)} %` : "—");
const PREVIEW_KEYS = ["before", "job"];
const TIME_FORMAT_LABEL = {
  auto: "Auto-detect", iso: "ISO 8601 date-time", epoch_s: "Unix epoch (s)", epoch_ms: "Unix epoch (ms)",
  elapsed_s: "Elapsed seconds", excel_days: "Excel serial days", strftime: "Custom pattern (strftime)",
};

function Notice({ tone, testId, title, items }) {
  if (!items?.length) return null;
  const cls = {
    error: "bg-[#F8D7DA] border-[#F5C2C7] text-[#842029]",
    warn: "bg-[#FFF3CD] border-[#FFE69C] text-[#856404]",
    info: "bg-[#E7F1FF] border-[#B6D4FE] text-[#084298]",
  }[tone];
  return (
    <div className={`rounded border px-3 py-1.5 text-[11px] ${cls}`} data-testid={testId}>
      {title && <p className="font-bold">{title}</p>}
      <ul className="list-disc pl-5">{items.map((p) => <li key={p}>{p}</li>)}</ul>
    </div>
  );
}

function DepthSparkline({ series }) {
  const u = useUnits();
  const ts = series?.ts || [];
  const d = series?.depth_ft || [];
  const pts = ts.map((t, i) => [t, d[i]]).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (pts.length < 2) return null;
  const W = 600, H = 110, P = 6;
  const t0 = pts[0][0], t1 = pts[pts.length - 1][0];
  const dMax = Math.max(1, ...pts.map((p) => p[1]));
  const dMin = Math.min(0, ...pts.map((p) => p[1]));
  const x = (t) => P + ((t - t0) / (t1 - t0 || 1)) * (W - 2 * P);
  const y = (v) => P + ((v - dMin) / (dMax - dMin || 1)) * (H - 2 * P);
  return (
    <figure className="rounded border border-[#E5E5E5] bg-white p-1" data-testid="import-depth-trace">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img"
        aria-label={`Depth trace, deepest ${u.fmt(dMax, "depth", { digits: 0 })}`}>
        <polyline fill="none" stroke="#0369A1" strokeWidth="1.2" points={pts.map(([t, v]) => `${x(t).toFixed(1)},${y(v).toFixed(1)}`).join(" ")} />
      </svg>
      <figcaption className="flex justify-between text-[10px] text-[#595959]">
        <span>Depth vs time (down = deeper)</span>
        <span>max {u.fmt(dMax, "depth", { digits: 0 })} · {fmtSeconds(t1 - t0)}</span>
      </figcaption>
    </figure>
  );
}

/** Upload a DAQ CSV, map columns and units, review QC and a dry run, then commit to the reel. */
export default function JobImportWizard({ reelState, models, canImport, canManageMappings, onCommitted }) {
  const u = useUnits();
  const reel = reelState?.reel || {};
  const imp = models?.import || {};
  const fieldSpecs = useMemo(() => imp.fields || {}, [imp.fields]);
  const fieldLabels = useMemo(
    () => Object.fromEntries(Object.entries(fieldSpecs).map(([k, s]) => [k, s.label])),
    [fieldSpecs],
  );

  const [file, setFile] = useState(null);
  const [inspection, setInspection] = useState(null);
  const [mapping, setMapping] = useState(null);
  const [mappingSource, setMappingSource] = useState("");
  const [savedMappings, setSavedMappings] = useState([]);
  const [saveAs, setSaveAs] = useState("");
  const [jobName, setJobName] = useState("");
  const [bhaFt, setBhaFt] = useState(null);
  const [origin, setOrigin] = useState("imported");
  const [preview, setPreview] = useState(null);
  const [previewKey, setPreviewKey] = useState("");
  const [ack, setAck] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState("");
  const [reference, setReference] = useState("downhole");

  const forced = inspection?.origin_forced || null;
  const effOrigin = forced || origin;
  const header = useMemo(() => inspection?.sniff?.header || [], [inspection]);
  const columnsByName = useMemo(
    () => Object.fromEntries((inspection?.sniff?.columns || []).map((c) => [c.name, c])),
    [inspection],
  );
  const currentKey = JSON.stringify({
    f: file ? [file.name, file.size, file.lastModified] : null, m: mapping ? cleanMapping(mapping) : null,
    r: reel.reel_id, o: effOrigin, b: bhaFt,
  });
  const stale = Boolean(preview) && previewKey !== currentKey;

  if (!canImport) {
    return <p className="text-xs text-[#595959]" data-testid="import-no-access">Crew role or higher is needed to import job data.</p>;
  }

  const reset = () => {
    setFile(null); setInspection(null); setMapping(null); setMappingSource(""); setPreview(null);
    setPreviewKey(""); setAck(false); setError(null); setJobName(""); setSaveAs("");
  };

  async function onFile(f) {
    if (!f) return;
    reset();
    if (imp.max_bytes && f.size > imp.max_bytes) {
      setError({ message: `File is ${(f.size / 1e6).toFixed(1)} MB; the limit is ${(imp.max_bytes / 1e6).toFixed(0)} MB.`, problems: [] });
      return;
    }
    setFile(f);
    setBusy("inspect");
    try {
      const res = await ctApi.inspect(f);
      setInspection(res);
      setSavedMappings(res.saved_mappings || []);
      const match = (res.saved_mappings || []).find((m) => m.matches_header);
      if (match) {
        setMapping(match.mapping);
        setMappingSource(`Saved mapping "${match.name}" (header matches)`);
      } else {
        setMapping(res.suggested);
        setMappingSource("Auto-detected from the header: check every column and unit");
      }
      setOrigin(res.origin_forced || "imported");
      setJobName(String(f.name || "").replace(/\.[^.]+$/, "").slice(0, 120));
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy("");
    }
  }

  const setCol = (field, column) => setMapping((m) => {
    const spec = fieldSpecs[field] || {};
    const hint = columnsByName[column]?.unit_hint;
    const next = { column };
    if (field !== "timestamp") {
      const prev = m.columns?.[field];
      next.unit = (spec.units || []).includes(hint) ? hint : (prev?.column === column ? prev.unit : null);
    }
    const columns = { ...m.columns };
    if (column) columns[field] = next;
    else delete columns[field];
    return { ...m, columns };
  });
  const setUnit = (field, unit) => setMapping((m) => ({
    ...m, columns: { ...m.columns, [field]: { ...m.columns[field], unit: unit || null, confidence: undefined } },
  }));
  const setTs = (k, v) => setMapping((m) => ({ ...m, timestamp: { ...m.timestamp, [k]: v } }));
  const setOpt = (k, v) => setMapping((m) => ({ ...m, options: { ...m.options, [k]: v } }));

  const mappingProblems = [];
  if (mapping) {
    Object.entries(fieldSpecs).forEach(([f, s]) => {
      const c = mapping.columns?.[f];
      if (s.required && !c?.column) mappingProblems.push(`${s.label}: choose a column.`);
      if (c?.column && f !== "timestamp" && !c.unit) mappingProblems.push(`${s.label}: choose the unit (none is assumed).`);
    });
    if (mapping.timestamp?.format === "strftime" && !String(mapping.timestamp?.pattern || "").includes("%")) {
      mappingProblems.push("Timestamp: enter a strftime pattern, e.g. %d/%m/%Y %H:%M:%S.");
    }
  }
  const simulatedOnReal = effOrigin === "simulated" && !reel.sandbox;

  async function runPreview() {
    setBusy("preview");
    setError(null);
    try {
      const res = await ctApi.preview({ file, mapping: cleanMapping(mapping), reelId: reel.reel_id, origin: effOrigin, bhaLengthFt: bhaFt });
      setPreview(res);
      setPreviewKey(currentKey);
      setAck(false);
    } catch (err) {
      setPreview(null);
      setError(apiError(err));
    } finally {
      setBusy("");
    }
  }

  async function commit() {
    setBusy("commit");
    setError(null);
    try {
      const res = await ctApi.commit({
        file, mapping: cleanMapping(mapping), reelId: reel.reel_id, jobName: jobName.trim(), bhaLengthFt: bhaFt,
        origin: effOrigin, acknowledgeQc: ack,
      });
      toast.success(`Imported "${res?.job?.name || jobName}" (${res?.job?.event_count ?? 0} bend events). Results are UNVALIDATED.`);
      reset();
      onCommitted?.(res);
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy("");
    }
  }

  async function saveMapping() {
    setBusy("save-mapping");
    try {
      const doc = await ctApi.saveMapping(saveAs.trim(), cleanMapping(mapping), header);
      setSavedMappings((list) => [{ ...doc, matches_header: true }, ...list.filter((m) => m.mapping_id !== doc.mapping_id)]);
      setMappingSource(`Saved mapping "${doc.name}"`);
      setSaveAs("");
      toast.success(`Mapping "${doc.name}" saved.`);
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy("");
    }
  }

  async function deleteMapping(m) {
    if (!window.confirm(`Delete saved mapping "${m.name}"?`)) return;
    try {
      await ctApi.deleteMapping(m.mapping_id);
      setSavedMappings((list) => list.filter((x) => x.mapping_id !== m.mapping_id));
    } catch (err) {
      setError(apiError(err));
    }
  }

  const qc = preview?.qc;
  const flags = qcFlags(qc, fieldLabels);
  const flagTotal = qc?.flag_total || 0;
  const dry = preview?.dry_run;
  const canCommit = preview && !stale && preview.can_commit && jobName.trim() && (!flagTotal || ack) && !busy;
  const chartSeries = {
    before: { label: "Cumulative before this job", short: "before", color: "#94A3B8" },
    job: { label: `This job (${ORIGIN_STYLE[effOrigin]?.short || effOrigin})`, short: "job", color: ORIGIN_STYLE[effOrigin]?.color || "#0369A1" },
  };

  return (
    <div className="space-y-3" data-testid="ct-import-wizard">
      <section className="rounded border border-[#D4D4D4] bg-white p-2 space-y-2" aria-labelledby="imp-file-h">
        <h3 id="imp-file-h" className="text-xs font-bold uppercase">1 · DAQ export file</h3>
        <FileDropzone onFiles={(fs) => onFile(fs?.[0])} className="rounded border-2 border-dashed border-[#D4D4D4] p-3 text-center text-[11px]">
          <p>Drop a CSV / TXT export here, or</p>
          <input type="file" accept=".csv,.txt,.tsv,text/csv,text/plain" data-testid="import-file"
            onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }} className="text-[11px] mt-1" />
          <p className="text-[10px] text-[#595959] mt-1">
            Read-only import. Max {imp.max_bytes ? `${(imp.max_bytes / 1e6).toFixed(0)} MB` : "—"} / {imp.max_rows?.toLocaleString?.() || "—"} rows.
            Try <code>docs/samples/synthetic_ct_job.csv</code> on a sandbox reel.
          </p>
        </FileDropzone>
        {busy === "inspect" && <p className="text-[11px]">Reading file…</p>}
        {inspection && (
          <div className="text-[11px] space-y-1" data-testid="import-sniff">
            <p>
              <b>{inspection.filename}</b> · {inspection.sniff.encoding} · delimiter “{inspection.sniff.delimiter === "\t" ? "tab" : inspection.sniff.delimiter}”
              · decimal “{inspection.sniff.decimal}” · ~{inspection.sniff.approx_data_rows} data rows
              {inspection.sniff.units_row ? " · units row detected" : ""}
            </p>
            {forced && (
              <p className="rounded bg-[#FCE7F3] text-[#9D174D] px-2 py-1 font-bold" data-testid="import-synthetic">
                File header says SYNTHETIC: it will be imported as SIMULATED data (sandbox reels only).
              </p>
            )}
            {inspection.already_imported && (
              <p className="rounded bg-[#F8D7DA] text-[#842029] px-2 py-1" data-testid="import-already">
                This exact file was already imported as “{inspection.already_imported.name}” ({inspection.already_imported.job_id}) on reel
                {" "}{inspection.already_imported.reel_id}. Undo that job before re-importing.
              </p>
            )}
            {inspection.sniff.comment_lines?.length > 0 && (
              <details><summary>Header comments ({inspection.sniff.comment_lines.length})</summary>
                <pre className="whitespace-pre-wrap text-[10px] bg-[#F3F4F6] p-1 rounded">{inspection.sniff.comment_lines.join("\n")}</pre>
              </details>
            )}
          </div>
        )}
      </section>

      {mapping && (
        <section className="rounded border border-[#D4D4D4] bg-white p-2 space-y-2" aria-labelledby="imp-map-h">
          <h3 id="imp-map-h" className="text-xs font-bold uppercase">2 · Map columns and units</h3>
          <p className="text-[10px] text-[#595959]" data-testid="import-mapping-source">{mappingSource}</p>
          {savedMappings.length > 0 && (
            <div className="flex flex-wrap gap-1 text-[11px]" data-testid="import-saved-mappings">
              {savedMappings.map((m) => (
                <span key={m.mapping_id} className={`inline-flex items-center gap-1 rounded border px-1.5 ${m.matches_header ? "border-[#198754]" : "border-[#D4D4D4] text-[#8B8B8B]"}`}>
                  <button type="button" disabled={!m.matches_header} title={m.matches_header ? "Apply" : "Columns not in this file"}
                    onClick={() => { setMapping(m.mapping); setMappingSource(`Saved mapping "${m.name}"`); }}>
                    {m.matches_header ? "✓ " : ""}{m.name}
                  </button>
                  {canManageMappings && <button type="button" aria-label={`Delete mapping ${m.name}`} className="text-[#C00000]" onClick={() => deleteMapping(m)}>×</button>}
                </span>
              ))}
              <button type="button" className="underline text-[#0056B3]" onClick={() => { setMapping(inspection.suggested); setMappingSource("Auto-detected from the header"); }}>
                Auto-detect
              </button>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="min-w-full text-[11px]" data-testid="import-mapping-table">
              <thead><tr className="text-left text-[#595959]"><th className="pr-2">Field</th><th className="pr-2">Column</th><th className="pr-2">Unit</th><th>Samples</th></tr></thead>
              <tbody>
                {Object.entries(fieldSpecs).map(([f, s]) => {
                  const c = mapping.columns?.[f] || {};
                  const samples = columnsByName[c.column]?.samples || [];
                  return (
                    <tr key={f} className="align-top" data-testid={`import-map-${f}`}>
                      <td className="pr-2 py-0.5 font-bold">{s.label}{s.required ? " *" : ""}</td>
                      <td className="pr-2 py-0.5">
                        <select value={c.column || ""} onChange={(e) => setCol(f, e.target.value)} className={box} aria-label={`${s.label} column`} data-testid={`import-col-${f}`}>
                          <option value="">— not mapped —</option>
                          {header.map((h) => <option key={h} value={h}>{h}</option>)}
                        </select>
                        {c.confidence === "low" && <span className="ml-1 rounded bg-[#FFF3CD] px-1 text-[10px] text-[#856404]">check</span>}
                      </td>
                      <td className="pr-2 py-0.5">
                        {f === "timestamp" ? (
                          <select value={mapping.timestamp?.format || "auto"} onChange={(e) => setTs("format", e.target.value)} className={box}
                            aria-label="Timestamp format" data-testid="import-ts-format">
                            {(imp.time_formats || ["auto"]).map((t) => <option key={t} value={t}>{TIME_FORMAT_LABEL[t] || t}</option>)}
                          </select>
                        ) : c.column ? (
                          <select value={c.unit || ""} onChange={(e) => setUnit(f, e.target.value)} className={`${box} ${c.unit ? "" : "border-[#C00000]"}`}
                            aria-label={`${s.label} unit`} data-testid={`import-unit-${f}`}>
                            <option value="">Choose unit…</option>
                            {(s.units || []).map((x) => <option key={x} value={x}>{x}</option>)}
                          </select>
                        ) : null}
                      </td>
                      <td className="py-0.5 font-mono text-[10px] text-[#595959]">{samples.slice(0, 3).join(" · ")}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <details className="text-[11px]" open={mapping.timestamp?.format === "strftime" || Boolean(mapping.timestamp?.date_column)}>
            <summary className="cursor-pointer">Timestamp, decimal and QC options</summary>
            <div className="grid gap-2 sm:grid-cols-3 mt-1">
              {mapping.timestamp?.format === "strftime" && (
                <label className="flex flex-col">strftime pattern
                  <input value={mapping.timestamp?.pattern || ""} onChange={(e) => setTs("pattern", e.target.value)} className={box} placeholder="%d/%m/%Y %H:%M:%S" data-testid="import-ts-pattern" />
                </label>
              )}
              <label className="flex flex-col">Separate date column
                <select value={mapping.timestamp?.date_column || ""} onChange={(e) => setTs("date_column", e.target.value || null)} className={box}>
                  <option value="">— none —</option>
                  {header.map((h) => <option key={h} value={h}>{h}</option>)}
                </select>
              </label>
              <label className="flex flex-col">UTC offset of the logger clock (minutes)
                <input type="number" step="15" min="-840" max="840" value={mapping.timestamp?.utc_offset_minutes ?? 0}
                  onChange={(e) => setTs("utc_offset_minutes", e.target.value === "" ? 0 : Number(e.target.value))} className={box} />
              </label>
              {mapping.timestamp?.format === "elapsed_s" && (
                <label className="flex flex-col">Start time (ISO, optional)
                  <input value={mapping.timestamp?.start_time || ""} onChange={(e) => setTs("start_time", e.target.value)} className={box} placeholder="2024-03-01T06:00:00Z" />
                </label>
              )}
              <label className="flex flex-col">Decimal separator
                <select value={mapping.decimal || "."} onChange={(e) => setMapping((m) => ({ ...m, decimal: e.target.value }))} className={box}>
                  <option value=".">. (point)</option><option value=",">, (comma)</option>
                </select>
              </label>
              <label className="flex flex-col">Gap = median interval ×
                <input type="number" step="0.5" min="1.5" max="1000" value={mapping.options?.gap_factor ?? ""} onChange={(e) => setOpt("gap_factor", e.target.value === "" ? null : Number(e.target.value))} className={box} />
              </label>
              <label className="flex flex-col">Minimum gap (s)
                <input type="number" step="1" min="0" max="86400" value={mapping.options?.min_gap_s ?? ""} onChange={(e) => setOpt("min_gap_s", e.target.value === "" ? null : Number(e.target.value))} className={box} />
              </label>
              <label className="flex flex-col">Spike = jump &gt; k × robust step (k)
                <input type="number" step="1" min="3" max="1000" value={mapping.options?.spike_k ?? ""} onChange={(e) => setOpt("spike_k", e.target.value === "" ? null : Number(e.target.value))} className={box} />
              </label>
              <label className="flex flex-col">Spikes
                <select value={mapping.options?.spike_policy || "exclude"} onChange={(e) => setOpt("spike_policy", e.target.value)} className={box} data-testid="import-spike-policy">
                  <option value="exclude">Exclude spike samples</option><option value="keep">Keep (flag only)</option>
                </select>
              </label>
            </div>
          </details>
          <div className="flex flex-wrap items-end gap-2 text-[11px]">
            <label className="flex flex-col">Save this mapping as
              <input value={saveAs} onChange={(e) => setSaveAs(e.target.value)} maxLength={80} className={box} data-testid="import-save-as" placeholder="e.g. Unit 7 DAQ v3" />
            </label>
            <button type="button" disabled={!saveAs.trim() || mappingProblems.length > 0 || Boolean(busy)} onClick={saveMapping}
              className="rounded border border-[#262626] px-2 py-0.5 disabled:opacity-40" data-testid="import-save-mapping">Save mapping</button>
          </div>
          <Notice tone="warn" testId="import-mapping-problems" items={mappingProblems} />
        </section>
      )}

      {mapping && (
        <section className="rounded border border-[#D4D4D4] bg-white p-2 space-y-2" aria-labelledby="imp-job-h">
          <h3 id="imp-job-h" className="text-xs font-bold uppercase">3 · Job details</h3>
          <div className="grid gap-2 sm:grid-cols-3 text-[11px]">
            <label className="flex flex-col"><span className="font-bold">Job name *</span>
              <input value={jobName} onChange={(e) => setJobName(e.target.value)} maxLength={120} className={box} data-testid="import-job-name" />
            </label>
            <label className="flex flex-col"><span className="font-bold">BHA / tool length below the depth reference ({u.label("depth")}) *</span>
              <UnitNumberInput dim="depth" value={bhaFt} onChange={setBhaFt} className={box} data-testid="import-bha" aria-label="BHA length" />
              <span className="text-[10px] text-[#595959]">CT end = logged depth − BHA. Enter 0 if the depth is the CT end.</span>
            </label>
            <label className="flex flex-col"><span className="font-bold">Data origin</span>
              <select value={effOrigin} disabled={Boolean(forced)} onChange={(e) => setOrigin(e.target.value)} className={box} data-testid="import-origin">
                <option value="imported">{ORIGIN_STYLE.imported.label}</option>
                <option value="simulated">{ORIGIN_STYLE.simulated.label}</option>
              </select>
              <span className="text-[10px] text-[#595959]">Reel: {reel.name || reel.reel_id}{reel.sandbox ? " (SANDBOX)" : " (real reel)"}</span>
            </label>
          </div>
          {simulatedOnReal && (
            <Notice tone="error" testId="import-simulated-blocked" items={["Simulated data cannot be added to a real reel's history. Choose a sandbox reel."]} />
          )}
          <Notice tone="warn" testId="import-setup-problems" title="String Setup is incomplete: QC preview only, no bend counting until it is saved."
            items={reelState?.setup_complete ? [] : reelState?.problems} />
          <button type="button" onClick={runPreview} disabled={!file || mappingProblems.length > 0 || Boolean(busy)}
            className="rounded bg-[#0056B3] text-white px-3 py-1 text-xs font-bold disabled:opacity-40" data-testid="import-preview">
            {busy === "preview" ? "Checking…" : preview ? "Re-run QC and dry run" : "Check data (QC + dry run)"}
          </button>
        </section>
      )}

      {error && (
        <div className="rounded border border-[#F5C2C7] bg-[#F8D7DA] px-3 py-1.5 text-[11px] text-[#842029] space-y-1" data-testid="import-error">
          <p className="font-bold">{error.message}</p>
          {error.problems?.length > 0 && <ul className="list-disc pl-5">{error.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          {error.duplicate_of && (
            <p data-testid="import-duplicate">Already imported as “{error.duplicate_of.name}” ({error.duplicate_of.job_id}) on reel {error.duplicate_of.reel_id}. Undo that job in History to re-import.</p>
          )}
          {error.candidates?.length > 0 && (
            <div className="flex flex-wrap gap-1 items-center" data-testid="import-ts-candidates">
              <span>Try timestamp format:</span>
              {error.candidates.map((c) => (
                <button key={c} type="button" className="rounded border border-[#842029] px-1.5 font-mono bg-white"
                  onClick={() => { setMapping((m) => applyTimestampCandidate(m, c)); setError(null); }}>{TIME_FORMAT_LABEL[c] || c}</button>
              ))}
            </div>
          )}
        </div>
      )}

      {preview && (
        <section className={`rounded border bg-white p-2 space-y-2 ${stale ? "border-[#FFC107] opacity-70" : "border-[#D4D4D4]"}`} aria-labelledby="imp-rev-h" data-testid="import-review">
          <h3 id="imp-rev-h" className="text-xs font-bold uppercase">4 · Review and commit</h3>
          {stale && <p className="rounded bg-[#FFF3CD] px-2 py-1 text-[11px] font-bold text-[#856404]" data-testid="import-stale">Inputs changed: re-run the check before committing.</p>}
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-0.5 text-[11px]" data-testid="import-summary">
            <dt className="text-[#595959]">Rows used / read</dt><dd>{qc.rows_used} / {qc.rows_read}</dd>
            <dt className="text-[#595959]">Time</dt><dd>{preview.time_range_iso?.[0] || "—"} → {preview.time_range_iso?.[1] || "—"}</dd>
            <dt className="text-[#595959]">Duration · median step</dt><dd>{fmtSeconds(qc.duration_s)} · {fmtSeconds(qc.sampling?.median_dt_s)}</dd>
            <dt className="text-[#595959]">Depth range</dt><dd>{u.fmt(qc.depth_range_ft?.[0], "depth", { digits: 0 })} – {u.fmt(qc.depth_range_ft?.[1], "depth", { digits: 0 })}</dd>
            <dt className="text-[#595959]">Timestamp format</dt><dd>{qc.timestamp?.format}{qc.timestamp?.pattern ? ` (${qc.timestamp.pattern})` : ""}</dd>
            <dt className="text-[#595959]">Origin</dt><dd style={{ color: ORIGIN_STYLE[preview.origin]?.color }} className="font-bold uppercase">{preview.origin}</dd>
          </dl>
          <DepthSparkline series={preview.series} />
          <div>
            <p className="text-[11px] font-bold" data-testid="import-flag-total">Data-quality flags: {flagTotal}</p>
            <table className="min-w-full text-[11px]" data-testid="import-qc-table">
              <tbody>
                {flags.map((r) => (
                  <tr key={r.key} className={r.count ? "text-[#856404]" : "text-[#8B8B8B]"} data-testid={`qc-${r.key}`}>
                    <td className="pr-2">{r.label}</td>
                    <td className="pr-2 tabular-nums text-right font-bold">{r.count}</td>
                    <td className="text-[10px]">
                      {r.detail || (r.lines.length ? `line ${r.lines.slice(0, 8).join(", ")}${r.lines.length > 8 ? " …" : ""}` : "")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {qc.gaps?.note && qc.gaps.count > 0 && <p className="text-[10px] text-[#856404]">{qc.gaps.note}</p>}
          </div>
          <Notice tone="error" testId="import-blocking" title="Cannot commit" items={preview.blocking} />
          <Notice tone="warn" testId="import-warnings" items={[...(preview.warnings || []), ...(dry?.warnings || []), ...(dry?.notes || [])]} />
          <Notice tone="warn" testId="import-preview-setup" title="Dry run not possible" items={preview.setup_problems} />
          {dry && (
            <div className="space-y-2" data-testid="import-dry-run">
              <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-0.5 text-[11px]">
                <dt className="text-[#595959]">Bend events</dt><dd className="font-bold">{dry.events}</dd>
                <dt className="text-[#595959]">Reel bend / straighten</dt><dd>{dry.counts?.reel_bend} / {dry.counts?.reel_straighten}</dd>
                <dt className="text-[#595959]">Gooseneck bend / straighten</dt><dd>{dry.counts?.gooseneck_bend} / {dry.counts?.gooseneck_straighten}</dd>
                <dt className="text-[#595959]">Trips (RIH / POOH, short)</dt><dd>{dry.runs?.rih} / {dry.runs?.pooh}, {dry.runs?.short_runs} short</dd>
                <dt className="text-[#595959]">Max strain range</dt><dd>{dry.stats?.max_strain_range != null ? `${(dry.stats.max_strain_range * 100).toFixed(2)} %` : "—"}</dd>
                <dt className="text-[#595959]">Worst section (this job)</dt>
                <dd>{dry.worst_section ? `#${dry.worst_section.section}, ${u.fmt(dry.worst_section.from_downhole_end_ft, "depth", { digits: 0 })} from downhole end` : "—"}</dd>
                <dt className="text-[#595959]">Job damage (max section)</dt><dd className="font-bold">{pct(dry.job_damage_max, 3)}</dd>
                <dt className="text-[#595959]">Cumulative after (max live)</dt><dd className="font-bold">{pct(dry.cumulative_after_max_live, 2)}</dd>
              </dl>
              <DamageChart
                title="Dry run: damage vs length" testId="import-dry-chart" sectionLengthFt={dry.section_length_ft} live={dry.live}
                stacks={{ before: dry.cumulative_before, job: dry.section_damage }} keys={PREVIEW_KEYS} series={chartSeries}
                liveRange={reelState?.string?.live_range_ft} reference={reference} onReference={setReference}
              />
            </div>
          )}
          {flagTotal > 0 && (
            <label className="flex items-start gap-2 text-[11px] rounded bg-[#FFF3CD] px-2 py-1">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} data-testid="import-ack" className="mt-0.5" />
              <span>I have reviewed the {flagTotal} data-quality flag{flagTotal === 1 ? "" : "s"} above and accept how they are handled.</span>
            </label>
          )}
          <button type="button" onClick={commit} disabled={!canCommit} data-testid="import-commit"
            className="rounded bg-[#262626] text-white px-3 py-1 text-xs font-bold disabled:opacity-40">
            {busy === "commit" ? "Committing…" : `Commit job to ${reel.name || "reel"}`}
          </button>
        </section>
      )}
    </div>
  );
}
