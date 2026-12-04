import { useCallback } from "react";
import { useNavigate } from "react-router-dom";

// "Back" that returns to where the user actually came from, and falls back to a
// sensible screen when the page was opened directly (deep link, new tab, reload).
export function useGoBack(fallback = "/job") {
  const navigate = useNavigate();
  return useCallback(() => {
    const idx = window.history.state && typeof window.history.state.idx === "number" ? window.history.state.idx : 0;
    if (idx > 0) navigate(-1);
    else navigate(fallback, { replace: true });
  }, [navigate, fallback]);
}
