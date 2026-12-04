import { contrastRatio, ensureContrast } from "../colorContrast";

describe("colorContrast", () => {
  test("matches known WCAG ratios", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 0);
    expect(contrastRatio("#FF6B1A", "#ffffff")).toBeLessThan(3);
  });

  test("ensureContrast lifts a dim accent on a dark card and keeps a passing one", () => {
    expect(contrastRatio("#C44A08", "#111B2E")).toBeLessThan(4.5);
    expect(contrastRatio(ensureContrast("#C44A08", "#111B2E"), "#111B2E")).toBeGreaterThanOrEqual(4.5);
    expect(ensureContrast("#F8FAFC", "#111B2E")).toBe("#F8FAFC");
  });

  test("darkens on light backgrounds and ignores non-hex values", () => {
    expect(contrastRatio(ensureContrast("#FF6B1A", "#ffffff"), "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(ensureContrast("var(--accent)", "#111B2E")).toBe("var(--accent)");
  });
});
