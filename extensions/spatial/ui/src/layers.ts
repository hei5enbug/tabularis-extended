import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import { landFeature } from "./land";
import { OUTLINE_WIDTH, POINT_ZOOMS, pointSizes, type PointSizes } from "./point-size";
import { CASING_COLOR, SELECTION_CASING, SELECTION_COLOR, type ResolvedStyle } from "./palette";

export interface CanvasColors { background: string; land: string; landLine: string; grid: string }
export type LayerGroup = (typeof ANCHORS)[number];
interface LayerDefinition { suffix: (typeof DATA_LAYER_SUFFIXES)[number]; group: LayerGroup; pickable: boolean; spec: Pick<LayerSpecification, "type"> & { filter: unknown; paint: Record<string, unknown>; layout?: Record<string, unknown> } }

const ANCHORS = ["base", "fill", "label", "line", "point"] as const;
export const LAND_SOURCE = "backdrop:land";
export const GRID_SOURCE = "backdrop:grid";
export const SELECTION_SOURCE = "spatial-selection";
const EMPTY = { type: "FeatureCollection" as const, features: [] };
const ROUND = { "line-cap": "round", "line-join": "round" };
const only = (type: "Point" | "LineString" | "Polygon") => ["==", ["geometry-type"], type];

export const DATA_LAYER_SUFFIXES = ["polygon", "edge-casing", "edge", "line-casing", "line", "point"] as const;

export function anchorId(group: LayerGroup): string { return `anchor:${group}`; }

function byZoom({ far, middle, near }: PointSizes) {
  return ["interpolate", ["linear"], ["zoom"], POINT_ZOOMS.far, far, POINT_ZOOMS.middle, middle, POINT_ZOOMS.near, near];
}

export function dataLayerDefinitions(style: ResolvedStyle, pointCount: number): LayerDefinition[] {
  const { point, line, polygon } = style;
  const radius = byZoom(pointSizes(point.radius, pointCount));
  const outline = byZoom(pointSizes(OUTLINE_WIDTH, pointCount));
  return [
    { suffix: "polygon", group: "fill", pickable: true, spec: { type: "fill", filter: only("Polygon"), paint: { "fill-color": polygon.color, "fill-opacity": polygon.opacity } } },
    { suffix: "edge-casing", group: "line", pickable: false, spec: { type: "line", filter: only("Polygon"), layout: ROUND, paint: { "line-color": CASING_COLOR, "line-opacity": 0.55, "line-width": 3 } } },
    { suffix: "edge", group: "line", pickable: false, spec: { type: "line", filter: only("Polygon"), layout: ROUND, paint: { "line-color": polygon.color, "line-opacity": 0.95, "line-width": 1.5 } } },
    { suffix: "line-casing", group: "line", pickable: false, spec: { type: "line", filter: only("LineString"), layout: ROUND, paint: { "line-color": CASING_COLOR, "line-opacity": 0.8 * line.opacity, "line-width": line.width + 3 } } },
    { suffix: "line", group: "line", pickable: true, spec: { type: "line", filter: only("LineString"), layout: ROUND, paint: { "line-color": line.color, "line-opacity": line.opacity, "line-width": line.width } } },
    { suffix: "point", group: "point", pickable: true, spec: { type: "circle", filter: only("Point"), paint: { "circle-color": point.color, "circle-opacity": point.opacity, "circle-radius": radius, "circle-stroke-color": CASING_COLOR, "circle-stroke-opacity": point.opacity, "circle-stroke-width": outline } } },
  ];
}

function selectionLayers(): LayerSpecification[] {
  const line = (id: string, type: "LineString" | "Polygon", color: string, width: number) => ({ id, type: "line", source: SELECTION_SOURCE, filter: only(type), layout: ROUND, paint: { "line-color": color, "line-width": width } });
  return [
    { id: "selection:fill", type: "fill", source: SELECTION_SOURCE, filter: only("Polygon"), paint: { "fill-color": SELECTION_COLOR, "fill-opacity": 0.35 } },
    line("selection:edge-casing", "Polygon", SELECTION_CASING, 6), line("selection:edge", "Polygon", SELECTION_COLOR, 3),
    line("selection:line-casing", "LineString", SELECTION_CASING, 9), line("selection:line", "LineString", SELECTION_COLOR, 5),
    { id: "selection:halo", type: "circle", source: SELECTION_SOURCE, filter: only("Point"), paint: { "circle-color": SELECTION_COLOR, "circle-opacity": 0.35, "circle-radius": 17 } },
    { id: "selection:point", type: "circle", source: SELECTION_SOURCE, filter: only("Point"), paint: { "circle-color": SELECTION_COLOR, "circle-radius": 8, "circle-stroke-color": SELECTION_CASING, "circle-stroke-width": 2.5 } },
  ] as LayerSpecification[];
}

export function backdropPaint(colors: CanvasColors): [layer: string, property: string, value: string][] {
  return [
    ["backdrop:background", "background-color", colors.background], ["backdrop:land", "fill-color", colors.land],
    ["backdrop:coast", "line-color", colors.landLine], ["backdrop:grid", "line-color", colors.grid],
  ];
}

export function baseStyle(colors: CanvasColors): StyleSpecification {
  const anchors = ANCHORS.map(group => ({ id: anchorId(group), type: "background" as const, layout: { visibility: "none" as const } }));
  return {
    version: 8,
    sources: {
      [LAND_SOURCE]: { type: "geojson", data: landFeature() },
      [GRID_SOURCE]: { type: "geojson", data: EMPTY },
      [SELECTION_SOURCE]: { type: "geojson", data: EMPTY },
    },
    layers: [
      { id: "backdrop:background", type: "background", paint: { "background-color": colors.background } },
      { id: "backdrop:land", type: "fill", source: LAND_SOURCE, paint: { "fill-color": colors.land } },
      { id: "backdrop:grid", type: "line", source: GRID_SOURCE, paint: { "line-color": colors.grid, "line-width": 0.75, "line-opacity": 0.6 } },
      { id: "backdrop:coast", type: "line", source: LAND_SOURCE, paint: { "line-color": colors.landLine, "line-width": 1 } },
      ...anchors, ...selectionLayers(),
    ],
  };
}
