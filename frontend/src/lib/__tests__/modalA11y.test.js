import { act } from "react";
import { installModalA11y } from "../modalA11y";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const flush = () => act(async () => { await Promise.resolve(); });
const press = (key, init = {}) => document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));

function mountOverlay(html, { onBackdrop } = {}) {
  const el = document.createElement("div");
  el.className = "fixed inset-0 z-50";
  el.innerHTML = html;
  if (onBackdrop) el.addEventListener("click", (event) => event.target === el && onBackdrop());
  document.body.appendChild(el);
  return el;
}

describe("installModalA11y", () => {
  let opener;
  let uninstall;

  beforeEach(() => {
    opener = document.createElement("button");
    opener.textContent = "Open";
    document.body.appendChild(opener);
    opener.focus();
    uninstall = installModalA11y(document);
  });

  afterEach(() => {
    uninstall();
    document.body.innerHTML = "";
  });

  test("labels the overlay as a modal dialog and moves focus inside", async () => {
    const el = mountOverlay('<div><h2>Share link</h2><button id="a">One</button><button id="b">Two</button></div>');
    await flush();
    expect(el.getAttribute("role")).toBe("dialog");
    expect(el.getAttribute("aria-modal")).toBe("true");
    expect(el.getAttribute("aria-labelledby")).toBe(el.querySelector("h2").id);
    expect(document.activeElement.id).toBe("a");
  });

  test("traps Tab and Shift+Tab inside the dialog", async () => {
    const el = mountOverlay('<button id="a">One</button><button id="b">Two</button>');
    await flush();
    el.querySelector("#b").focus();
    press("Tab");
    expect(document.activeElement.id).toBe("a");
    press("Tab", { shiftKey: true });
    expect(document.activeElement.id).toBe("b");
  });

  test("Escape uses the close control, else the backdrop, and restores focus afterwards", async () => {
    const onClose = jest.fn(() => document.querySelector(".fixed").remove());
    const el = mountOverlay('<button aria-label="Close">x</button><button>Save</button>');
    el.querySelector("[aria-label='Close']").addEventListener("click", onClose);
    await flush();
    press("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
    await flush();
    expect(document.activeElement).toBe(opener);

    const onBackdrop = jest.fn(() => document.querySelector(".fixed").remove());
    mountOverlay("<div>No close button here</div>", { onBackdrop });
    await flush();
    press("Escape");
    expect(onBackdrop).toHaveBeenCalledTimes(1);
  });

  test("persistent overlays ignore Escape and Radix overlays are left alone", async () => {
    const onBackdrop = jest.fn();
    const el = mountOverlay("<button>Acknowledge</button>", { onBackdrop });
    el.setAttribute("data-modal-persistent", "");
    await flush();
    press("Escape");
    expect(onBackdrop).not.toHaveBeenCalled();

    const radix = mountOverlay("<button>Inside</button>");
    radix.setAttribute("data-state", "open");
    await flush();
    expect(radix.hasAttribute("aria-modal")).toBe(false);
  });
});
