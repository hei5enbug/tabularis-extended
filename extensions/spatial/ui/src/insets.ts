export interface Insets { top: number; right: number; bottom: number; left: number }
interface Size { width: number; height: number }

const DATA_MARGIN = 28;
const MAX_PADDED_SHARE = 0.6;
const OVERLAYS = "[data-map-inset]";
const SCALE = ".maplibregl-ctrl-scale";

export function overlayInsets(container: HTMLElement): Insets {
  const area = container.getBoundingClientRect();
  const insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  const cover = (element: Element, side: string | undefined) => {
    const box = element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0 || box.right <= area.left || box.left >= area.right || box.bottom <= area.top || box.top >= area.bottom) return;
    if (side === "top") insets.top = Math.max(insets.top, box.bottom - area.top);
    else if (side === "right") insets.right = Math.max(insets.right, area.right - box.left);
    else if (side === "bottom") insets.bottom = Math.max(insets.bottom, area.bottom - box.top);
  };
  const root = container.closest(".spatial-body") ?? container.parentElement;
  root?.querySelectorAll<HTMLElement>(OVERLAYS).forEach(element => cover(element, element.dataset.mapInset));
  container.querySelectorAll(SCALE).forEach(element => cover(element, "bottom"));
  return insets;
}

function shrink(start: number, end: number, size: number): [number, number] {
  const scale = Math.min(1, size * MAX_PADDED_SHARE / (start + end));
  return [Math.floor(start * scale), Math.floor(end * scale)];
}

export function fitPadding({ width, height }: Size, insets: Insets): Insets {
  const [top, bottom] = shrink(insets.top + DATA_MARGIN, insets.bottom + DATA_MARGIN, height);
  const [left, right] = shrink(insets.left + DATA_MARGIN, insets.right + DATA_MARGIN, width);
  return { top, right, bottom, left };
}
