// Re = rho v D / mu in SI. US gallon = 231 cubic inches (NIST SP 811, App. B).
const ppgToKgM3 = 0.45359237 / (231 * 0.0254 ** 3);
export function reynolds(ppg, feetPerSecond, inches, centipoise) {
  return (ppg * ppgToKgM3 * feetPerSecond * 0.3048 * inches * 0.0254) / (centipoise * 0.001);
}
