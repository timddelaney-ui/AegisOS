import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { SEARCH_INPUT_ID } from "./GlobalSearch";

// Letter after "g" -> screen. "g l" is Live, "g t" is the treatment Log.
const GO_KEYS = { j: "/job", l: "/live", t: "/log", c: "/calc", m: "/more", s: "/sop" };
const LABELS = { "/job": "Job", "/live": "Live", "/log": "Log", "/calc": "Calc", "/more": "More", "/sop": "Emergency SOPs" };

export const SHORTCUTS = [
  { keys: "/", label: "Search tools" },
  { keys: "n", label: "New link" },
  ...Object.entries(GO_KEYS).map(([key, route]) => ({ keys: `g then ${key}`, label: `Go to ${LABELS[route]}`, route })),
  { keys: "?", label: "Show this list" },
];

const isTyping = (el) => !!el && (["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || el.isContentEditable);

// Keyboard shortcuts for the shell. Never fires while typing, with modifier keys, or while a dialog is open.
export function useShellShortcuts({ routes, onHelp, onCreateLink }) {
  const navigate = useNavigate();
  const pending = useRef(null);
  useEffect(() => {
    const clear = () => { clearTimeout(pending.current); pending.current = null; };
    const onKeyDown = (event) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      if (pending.current) {
        const route = GO_KEYS[event.key.toLowerCase()];
        clear();
        if (route && routes.includes(route)) { event.preventDefault(); navigate(route); }
        return;
      }
      if (event.key === "/") {
        event.preventDefault();
        const input = document.getElementById(SEARCH_INPUT_ID);
        // The search box is hidden on phones; "More" has its own search field.
        if (input && input.offsetParent !== null) input.focus(); else navigate("/more");
      } else if (event.key === "?") { event.preventDefault(); onHelp?.(); }
      else if (event.key.toLowerCase() === "n" && onCreateLink) { event.preventDefault(); onCreateLink(); }
      else if (event.key.toLowerCase() === "g") pending.current = setTimeout(clear, 1200);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => { document.removeEventListener("keydown", onKeyDown); clear(); };
  }, [navigate, onHelp, onCreateLink, routes]);
}
