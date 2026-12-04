import { useEffect, useState } from "react";
import breakpoints from "../config/breakpoints.json";

// One source of truth for screen sizes: mobile < 640, tablet 640-1023, desktop 1024+.
// tailwind.config.js reads the same JSON, so `sm:` is tablet and `lg:` is desktop in class names.
export const BREAKPOINTS = breakpoints;
export const MEDIA = {
  tablet: `(min-width: ${breakpoints.tablet}px)`,
  desktop: `(min-width: ${breakpoints.desktop}px)`,
};

export const breakpointFor = (width) => (width >= breakpoints.desktop ? "desktop" : width >= breakpoints.tablet ? "tablet" : "mobile");

const matches = (query) => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches;

export function useMediaQuery(query) {
  const [value, setValue] = useState(() => matches(query));
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const list = window.matchMedia(query);
    const update = () => setValue(list.matches);
    update();
    list.addEventListener?.("change", update);
    return () => list.removeEventListener?.("change", update);
  }, [query]);
  return value;
}

/** "mobile" | "tablet" | "desktop". Use CSS (`sm:` / `lg:`) for styling; use this only when behaviour differs, e.g. modal vs full-screen sheet. */
export function useBreakpoint() {
  const desktop = useMediaQuery(MEDIA.desktop);
  const tablet = useMediaQuery(MEDIA.tablet);
  return desktop ? "desktop" : tablet ? "tablet" : "mobile";
}
