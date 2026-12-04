const KEY = "aegis_return_to";
const NEVER = ["/login", "/", "/payment/success", "/payment/cancel"];

// Only same-origin app paths are accepted, so the value can never become an open redirect.
export const safeReturnPath = (path) => {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return null;
  const pathname = path.split(/[?#]/)[0];
  return NEVER.includes(pathname) ? null : path;
};

export const rememberReturnTo = (path) => {
  const safe = safeReturnPath(path);
  if (!safe) return;
  try { sessionStorage.setItem(KEY, safe); } catch { /* storage unavailable */ }
};

export const takeReturnTo = (fallback = "/job") => {
  try {
    const stored = safeReturnPath(sessionStorage.getItem(KEY));
    sessionStorage.removeItem(KEY);
    return stored || fallback;
  } catch {
    return fallback;
  }
};
