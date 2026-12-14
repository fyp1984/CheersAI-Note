import { useLayoutEffect } from "react";

const panels = ".modal > .modal-box, .palette > .palette-box, .settings-overlay > .settings";
const controls = "button,input,select,textarea,a[href],[tabindex],[contenteditable=true]";

function tabbable(panel: HTMLElement) {
  return Array.from(panel.querySelectorAll<HTMLElement>(controls)).filter(el =>
    el.tabIndex >= 0 && !el.matches(":disabled") && !el.closest("[inert]") &&
    el.getClientRects().length && getComputedStyle(el).visibility === "visible"
  );
}

function describe(panel: HTMLElement) {
  if (!panel.hasAttribute("role")) panel.role = "dialog";
  panel.setAttribute("aria-modal", "true");
  if (!panel.hasAttribute("tabindex")) panel.tabIndex = -1;
  const title = panel.querySelector(".settings-title") ?? panel.querySelector("h2");
  const input = panel.querySelector("input");
  const name = title?.textContent?.trim() || input?.placeholder;
  if (name && !panel.hasAttribute("aria-label") && !panel.hasAttribute("aria-labelledby")) {
    panel.setAttribute("aria-label", name);
  }
  if (name && input && panel.matches(".prompt-box,.palette-box") &&
      !input.hasAttribute("aria-label") && !input.hasAttribute("aria-labelledby")) {
    input.setAttribute("aria-label", name);
  }
  const close = panel.querySelector(".modal-head button,.settings-head button");
  if (close && !close.hasAttribute("aria-label")) {
    close.setAttribute("aria-label", document.documentElement.lang.startsWith("en") ? "Close" : "关闭");
  }
}

export function useDialogFocus() {
  useLayoutEffect(() => {
    const root = document.getElementById("root");
    if (!root) return;
    let current: HTMLElement | undefined;
    let opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const last = new WeakMap<HTMLElement, HTMLElement>();

    function focusInside(panel: HTMLElement) {
      const previous = last.get(panel);
      if (previous && panel.contains(previous)) previous.focus({ preventScroll: true });
      if (!panel.contains(document.activeElement)) {
        (tabbable(panel)[0] ?? panel).focus({ preventScroll: true });
      }
    }

    function sync() {
      // Settings sits above the other overlays. Equal layers follow DOM paint order.
      const dialogs = root!.querySelectorAll<HTMLElement>(panels);
      const next = root!.querySelector<HTMLElement>(".settings-overlay > .settings") ??
        dialogs[dialogs.length - 1];
      if (next === current) return;
      current = next;
      if (next) {
        describe(next);
        if (!next.contains(document.activeElement)) focusInside(next);
      } else if (opener?.isConnected) {
        opener.focus({ preventScroll: true });
      }
    }

    function onFocus(event: FocusEvent) {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      // React autoFocus can run before the mutation observer sees a new panel.
      if (target.closest(panels) !== (current ?? null)) sync();
      if (!current) opener = target;
      else if (current.contains(target)) last.set(current, target);
      else focusInside(current);
    }

    function onKey(event: KeyboardEvent) {
      if (!current || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape") {
        // Prompt and palette inputs already handle Escape in React.
        if (event.target instanceof Element && event.target.matches(".prompt-box input,.palette-box input")) return;
        event.preventDefault();
        if (event.repeat) return;
        const cancel = current.querySelector<HTMLElement>("[data-confirm-recording]")?.previousElementSibling;
        if (cancel instanceof HTMLButtonElement) cancel.click();
        else current.parentElement?.click();
      } else if (event.key === "Tab") {
        const items = tabbable(current);
        const index = items.indexOf(document.activeElement as HTMLElement);
        if (index < 0 || index === (event.shiftKey ? 0 : items.length - 1)) {
          event.preventDefault();
          (items[event.shiftKey ? items.length - 1 : 0] ?? current).focus();
        }
      }
    }

    const observer = new MutationObserver(sync);
    observer.observe(root, { childList: true, subtree: true });
    document.addEventListener("focusin", onFocus);
    document.addEventListener("keydown", onKey);
    sync();
    return () => {
      observer.disconnect();
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
}
