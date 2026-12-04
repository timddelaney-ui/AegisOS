import React, { useEffect, useState } from "react";
import { useUnits } from "../context/UnitContext";

const show = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "" : String(Number(Number(v).toPrecision(7))));
const parse = (text) => {
  const t = String(text ?? "").trim().replace(/\s/g, "");
  if (!t) return null;
  const n = Number(t.replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
};

/**
 * Number input that shows a canonical IMPERIAL value in the user's unit system.
 * `dim` is a lib/units.js dimension (omit for unitless numbers). onChange receives the
 * canonical value, or null when the field is cleared. Typing is never reformatted mid-edit.
 */
export default function UnitNumberInput({ value, dim, onChange, className = "", ...props }) {
  const u = useUnits();
  const toDisplay = (v) => (dim && v !== null && v !== undefined ? u.from(Number(v), dim) : v);
  const [text, setText] = useState(() => show(toDisplay(value)));

  useEffect(() => {
    const typed = parse(text);
    const typedCanonical = typed === null || Number.isNaN(typed) ? typed : (dim ? u.to(typed, dim) : typed);
    const same = (typedCanonical === null && (value === null || value === undefined || value === ""))
      || (Number.isFinite(typedCanonical) && Number.isFinite(Number(value))
        && Math.abs(typedCanonical - Number(value)) <= 1e-9 * Math.max(1, Math.abs(Number(value))));
    if (!same && !Number.isNaN(typedCanonical)) setText(show(toDisplay(value)));
    // Re-sync only when the canonical value or unit system changes from outside.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, u.system, dim]);

  const invalid = Number.isNaN(parse(text));
  return (
    <input
      type="text"
      inputMode="decimal"
      value={text}
      aria-invalid={invalid || undefined}
      className={`${className} ${invalid ? "border-[#C00000]" : ""}`}
      onChange={(e) => {
        setText(e.target.value);
        const n = parse(e.target.value);
        if (n === null) onChange(null);
        else if (!Number.isNaN(n)) onChange(dim ? u.to(n, dim) : n);
      }}
      {...props}
    />
  );
}
