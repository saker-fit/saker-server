"use client";
import { useEffect, useRef, type RefObject } from "react";

const dialogs: HTMLElement[] = [];
let originalBodyOverflow = "";

export function useDialogFocus(open: boolean, panel: RefObject<HTMLElement | null>, close: () => void, pending = false) {
  const closeRef = useRef(close);
  const pendingRef = useRef(pending);
  closeRef.current = close;
  pendingRef.current = pending;
  useEffect(() => {
    if (!open || !panel.current) return;
    const container = panel.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialogs.length === 0) originalBodyOverflow = document.body.style.overflow;
    dialogs.push(container);
    document.body.style.overflow = "hidden";
    const visible = (element: HTMLElement) => {
      if (element.closest('[hidden],[inert]')) return false;
      for (let node: HTMLElement | null = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
        if (node === container) break;
      }
      return true;
    };
    const focusable = () => Array.from(container.querySelectorAll<HTMLElement>(
      'button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])',
    )).filter(visible);
    const autofocus = container.querySelector<HTMLElement>("[data-dialog-autofocus]");
    (autofocus && visible(autofocus) ? autofocus : focusable()[0] ?? container).focus();
    const onKey = (event: KeyboardEvent) => {
      if (dialogs.at(-1) !== container) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (!pendingRef.current) closeRef.current();
      } else if (event.key === "Tab") {
        const items = focusable();
        const first = items[0] ?? container;
        const last = items.at(-1) ?? container;
        if (!items.length || !container.contains(document.activeElement)) {
          event.preventDefault(); first.focus();
        } else if (event.shiftKey && document.activeElement === first) {
          event.preventDefault(); last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault(); first.focus();
        }
      }
    };
    const onFocus = (event: FocusEvent) => {
      if (dialogs.at(-1) !== container) return;
      if (event.target instanceof Node && !container.contains(event.target)) (focusable()[0] ?? container).focus();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("focusin", onFocus, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("focusin", onFocus, true);
      const index = dialogs.indexOf(container);
      if (index >= 0) dialogs.splice(index, 1);
      document.body.style.overflow = dialogs.length ? "hidden" : originalBodyOverflow;
      if (previous?.isConnected) previous.focus();
    };
  }, [open, panel]);
}
