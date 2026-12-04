// Gives every hand-rolled full-screen overlay (fixed + inset-0) dialog behaviour:
// role/aria-modal/label, focus moved in, Tab trapped, Escape to close, focus restored.
// Radix dialogs already do this themselves and are skipped (they carry data-state).

const OVERLAY_SELECTOR = ".fixed.inset-0";
const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
  "[contenteditable='true']",
].join(",");
const CLOSE_NAME = /^(close|cancel|dismiss|×|✕|x)$/i;
const CLOSE_TESTID = /(close|cancel|dismiss)$/i;

let seq = 0;

export function isOverlay(el) {
  if (!el || el.nodeType !== 1 || !el.matches(OVERLAY_SELECTOR)) return false;
  if (el.hasAttribute("data-state") || el.hasAttribute("data-modal-a11y")) return false;
  if (el.getAttribute("aria-hidden") === "true") return false;
  if (el.classList.contains("pointer-events-none")) return false;
  return Boolean(el.textContent.trim() || el.querySelector(FOCUSABLE));
}

export function focusableIn(root) {
  return Array.from(root.querySelectorAll(FOCUSABLE)).filter(
    (el) => el.tabIndex >= 0 && !el.closest("[hidden],[inert]") && el.getAttribute("aria-hidden") !== "true",
  );
}

function accessibleName(el) {
  return (el.getAttribute("aria-label") || el.textContent || "").trim();
}

function closeControl(overlay) {
  return Array.from(overlay.querySelectorAll("button,[role='button']")).find(
    (el) => CLOSE_NAME.test(accessibleName(el)) || CLOSE_TESTID.test(el.getAttribute("data-testid") || ""),
  );
}

function label(overlay) {
  if (overlay.hasAttribute("aria-label") || overlay.hasAttribute("aria-labelledby")) return;
  const heading = overlay.querySelector("h1,h2,h3,[data-dialog-title]");
  if (heading) {
    if (!heading.id) heading.id = `modal-title-${++seq}`;
    overlay.setAttribute("aria-labelledby", heading.id);
  } else {
    overlay.setAttribute("aria-label", "Dialog");
  }
}

export function installModalA11y(doc = document) {
  const stack = [];

  const attach = (overlay) => {
    if (stack.some((entry) => entry.overlay === overlay)) return;
    const opener = doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null;
    stack.push({ overlay, opener });
    if (!overlay.hasAttribute("role")) overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    label(overlay);
    if (!overlay.contains(doc.activeElement)) {
      const first = overlay.querySelector("[autofocus]") || focusableIn(overlay)[0];
      if (first) first.focus();
      else {
        overlay.tabIndex = -1;
        overlay.focus();
      }
    }
  };

  const release = () => {
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      const { overlay, opener } = stack[i];
      if (overlay.isConnected) continue;
      stack.splice(i, 1);
      const lost = !doc.activeElement || doc.activeElement === doc.body;
      if (lost && opener && opener.isConnected) opener.focus();
    }
  };

  const observer = new MutationObserver((records) => {
    if (stack.length) release();
    for (const record of records) {
      record.addedNodes.forEach((node) => {
        if (node.nodeType !== 1) return;
        if (isOverlay(node)) attach(node);
        node.querySelectorAll?.(OVERLAY_SELECTOR).forEach((el) => isOverlay(el) && attach(el));
      });
    }
  });
  observer.observe(doc.body, { childList: true, subtree: true });
  doc.querySelectorAll(OVERLAY_SELECTOR).forEach((el) => isOverlay(el) && attach(el));

  const onKeyDown = (event) => {
    const top = stack[stack.length - 1]?.overlay;
    if (!top || !top.isConnected || event.defaultPrevented) return;
    if (event.key === "Escape") {
      if (top.hasAttribute("data-modal-persistent")) return;
      // Prefer the dialog's own close control; otherwise a backdrop click, which most overlays handle.
      const control = closeControl(top);
      event.stopPropagation();
      if (control) control.click();
      else top.click();
      return;
    }
    if (event.key !== "Tab") return;
    const items = focusableIn(top);
    if (!items.length) {
      event.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = doc.activeElement;
    if (!top.contains(active)) {
      event.preventDefault();
      first.focus();
    } else if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };
  doc.addEventListener("keydown", onKeyDown, true);

  return () => {
    observer.disconnect();
    doc.removeEventListener("keydown", onKeyDown, true);
  };
}
