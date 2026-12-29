import type { LayerState, Style } from "./models";
import type { TextFunction } from "./text";

export const LAYER_COLORS = ["#ff5a36", "#0ea5e9", "#a855f7", "#16a34a", "#ec4899", "#f59e0b"] as const;
export const SELECTION_COLOR = "#ffe14d";
export const SELECTION_CASING = "#111827";
export const CASING_COLOR = "#ffffff";

export interface ResolvedStyle { point: { color: string; opacity: number; radius: number }; line: { color: string; opacity: number; width: number }; polygon: { color: string; opacity: number } }

function layerColor(index: number): string { return LAYER_COLORS[index % LAYER_COLORS.length]; }

export function layerStyle(index: number): Style {
  const color = layerColor(index);
  return { point: { color, opacity: 0.95, radius: 6 }, line: { color, opacity: 0.95, width: 3 }, polygon: { color, opacity: 0.3 } };
}

export function resolveStyle(layer: Pick<LayerState, "style">, index: number): ResolvedStyle {
  const color = layerColor(index);
  const { point, line, polygon } = layer.style;
  return {
    point: { color: point?.color ?? color, opacity: point?.opacity ?? 0.95, radius: point?.radius ?? 6 },
    line: { color: line?.color ?? color, opacity: line?.opacity ?? 0.95, width: line?.width ?? 3 },
    polygon: { color: polygon?.color ?? color, opacity: polygon?.opacity ?? 0.3 },
  };
}

export function layerNames(layers: readonly LayerState[], text: TextFunction): ReadonlyMap<string, string> {
  const base = layers.map(layer => layer.source.kind === "table" ? layer.source.table.table : text("layer.queryResult", "쿼리 결과"));
  return new Map(layers.map((layer, index) => {
    const order = base.slice(0, index + 1).filter(name => name === base[index]).length;
    return [layer.layer_id, order > 1 ? `${base[index]} ${order}` : base[index]];
  }));
}
