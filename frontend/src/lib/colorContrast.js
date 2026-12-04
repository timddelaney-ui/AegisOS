// WCAG 2.1 contrast helpers for colours computed at runtime (e.g. per-status accents).

const toRgb = (hex) => {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? value.replace(/./g, "$&$&") : value.slice(0, 6);
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
};
const toHex = (rgb) => `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;

export function luminance(hex) {
  const [r, g, b] = toRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Lightens (dark backgrounds) or darkens (light backgrounds) `fg` until it reaches `min` against `bg`. */
export function ensureContrast(fg, bg, min = 4.5) {
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})/i.test(fg) || !/^#([0-9a-f]{3}|[0-9a-f]{6})/i.test(bg)) return fg;
  if (contrastRatio(fg, bg) >= min) return fg;
  const target = luminance(bg) < 0.5 ? 255 : 0;
  const base = toRgb(fg);
  for (let step = 1; step <= 20; step += 1) {
    const mixed = toHex(base.map((c) => c + (target - c) * (step / 20)));
    if (contrastRatio(mixed, bg) >= min) return mixed;
  }
  return target === 255 ? "#ffffff" : "#000000";
}
