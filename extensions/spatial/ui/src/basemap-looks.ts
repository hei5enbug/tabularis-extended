import type { ExpressionSpecification, LayerSpecification } from "maplibre-gl";
import type { BasemapStyle } from "./basemaps";

type Paint = Record<string, unknown>;

export const LOCAL_NAME: ExpressionSpecification = ["coalesce", ["get", "name:ko"], ["get", "name"], ["get", "name:latin"]];
const DARK_HALO = { "text-halo-color": "rgba(9, 11, 15, 0.92)", "text-halo-width": 1.4, "text-halo-blur": 0.4 };
const DARK_TEXT: Record<string, Paint> = {
  place: { "text-color": "#d3dae4", ...DARK_HALO },
  water_name: { "text-color": "#8fb0d0", ...DARK_HALO },
  transportation_name: { "text-color": "#a3adba", ...DARK_HALO },
};
const DARK_LAYERS: Record<string, Paint> = {
  water: { "fill-color": "#182636" },
  waterway: { "line-color": "#182636" },
  highway_path: { "line-color": "#24272c" },
  highway_minor: { "line-color": "#24272c" },
  highway_major_subtle: { "line-color": "#3a3f47" },
  highway_major_casing: { "line-color": "#17191d" },
  highway_major_inner: { "line-color": "#343940" },
  highway_motorway_subtle: { "line-color": "#3a3f47" },
  highway_motorway_casing: { "line-color": "#17191d" },
  highway_motorway_inner: { "line-color": "#474d57" },
  boundary_state: { "line-color": "#4a515c" },
};

function withLocalName(layer: LayerSpecification): LayerSpecification {
  if (layer.type !== "symbol" || !JSON.stringify(layer.layout?.["text-field"] ?? null).includes('"name')) return layer;
  return { ...layer, layout: { ...layer.layout, "text-field": LOCAL_NAME } };
}

function withDarkPaint(layer: LayerSpecification): LayerSpecification {
  const change = layer.type === "symbol" ? DARK_TEXT[layer["source-layer"] ?? ""] : DARK_LAYERS[layer.id];
  return change ? { ...layer, paint: { ...layer.paint, ...change } } as LayerSpecification : layer;
}

export function builtinLook(style: BasemapStyle, dark: boolean): BasemapStyle {
  return { ...style, layers: style.layers.map(withLocalName).map(layer => dark ? withDarkPaint(layer) : layer) };
}
