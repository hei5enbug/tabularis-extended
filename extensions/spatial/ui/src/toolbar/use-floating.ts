import { useLayoutEffect, useRef, type RefObject } from "react";

const GAP = 6;
const MARGIN = 8;
const MIN_HEIGHT = 120;

function place(element: HTMLElement, anchor: HTMLElement): void {
  element.style.maxHeight = "";
  const origin = element.getBoundingClientRect();
  const offsetX = origin.left - (parseFloat(element.style.left) || 0);
  const offsetY = origin.top - (parseFloat(element.style.top) || 0);
  const target = anchor.getBoundingClientRect();
  const below = window.innerHeight - target.bottom - GAP - MARGIN;
  const above = target.top - GAP - MARGIN;
  const placeBelow = origin.height <= below || below >= above;
  const maxHeight = Math.max(MIN_HEIGHT, placeBelow ? below : above);
  const top = placeBelow ? target.bottom + GAP : target.top - GAP - Math.min(origin.height, maxHeight);
  const left = Math.max(MARGIN, Math.min(target.left, window.innerWidth - origin.width - MARGIN));
  element.style.left = `${left - offsetX}px`;
  element.style.top = `${Math.max(MARGIN, top) - offsetY}px`;
  element.style.maxHeight = `${maxHeight}px`;
}

export function useFloating(anchor: RefObject<HTMLElement | null>, open: boolean): RefObject<HTMLDivElement | null> {
  const floating = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = floating.current;
    if (!open || !element) return;
    if (typeof element.showPopover === "function") { element.popover = "manual"; element.showPopover(); }
    element.style.left = "0px";
    element.style.top = "0px";
    const update = () => { if (anchor.current) place(element, anchor.current); };
    update();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(element);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => { observer?.disconnect(); window.removeEventListener("resize", update); window.removeEventListener("scroll", update, true); };
  }, [open, anchor]);
  return floating;
}
