import type { ExpressionSpecification, FilterSpecification, LayerSpecification } from "maplibre-gl";
import { LOCAL_NAME } from "./basemap-looks";
import type { BasemapStyle } from "./basemaps";

const IMAGERY_TILES = "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg";
const PLANET = "https://tiles.openfreemap.org/planet";
const GLYPHS = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";
const LABEL_PAINT = { "text-color": "#ffffff", "text-halo-color": "rgba(10,16,28,0.85)", "text-halo-width": 1.4, "text-halo-blur": 0.3 };

function zoomed(...stops: number[]): ExpressionSpecification {
  return ["interpolate", ["linear"], ["zoom"], ...stops] as unknown as ExpressionSpecification;
}

function road(id: string, classes: string[], minzoom: number, color: string, width: ExpressionSpecification, opacity: number): LayerSpecification {
  const filter: FilterSpecification = ["match", ["get", "class"], classes, true, false];
  return { id, type: "line", source: "openmaptiles", "source-layer": "transportation", minzoom, filter, layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": color, "line-opacity": opacity, "line-width": width } };
}

function border(id: string, level: number, minzoom: number, width: ExpressionSpecification, opacity: number): LayerSpecification {
  const filter: FilterSpecification = ["all", ["==", ["get", "admin_level"], level], ["!=", ["get", "maritime"], 1]];
  return { id, type: "line", source: "openmaptiles", "source-layer": "boundary", minzoom, filter, paint: { "line-color": "#ffffff", "line-opacity": opacity, "line-width": width, "line-dasharray": level > 2 ? [3, 2] : [1, 0] } };
}

function place(id: string, classes: string[], minzoom: number, maxzoom: number, font: string, size: ExpressionSpecification): LayerSpecification {
  const filter: FilterSpecification = ["match", ["get", "class"], classes, true, false];
  return { id, type: "symbol", source: "openmaptiles", "source-layer": "place", minzoom, maxzoom, filter,
    layout: { "text-field": LOCAL_NAME, "text-font": [font], "text-size": size, "text-max-width": 8, "symbol-sort-key": ["coalesce", ["get", "rank"], 99] }, paint: LABEL_PAINT };
}

export function satelliteStyle(): BasemapStyle {
  return {
    glyphs: GLYPHS,
    sources: {
      imagery: { type: "raster", tiles: [IMAGERY_TILES], tileSize: 256, maxzoom: 14 },
      openmaptiles: { type: "vector", url: PLANET },
    },
    requiredSources: ["imagery"],
    layers: [
      { id: "imagery", type: "raster", source: "imagery", paint: { "raster-fade-duration": 200 } },
      border("border-region", 4, 5, zoomed(5, 0.5, 12, 1.2), 0.45),
      border("border-country", 2, 0, zoomed(0, 0.6, 10, 2), 0.75),
      road("road-minor", ["secondary", "tertiary"], 11, "#ffffff", zoomed(11, 0.4, 16, 3), 0.35),
      road("road-major", ["primary", "trunk"], 8, "#ffe9b8", zoomed(8, 0.5, 16, 4.5), 0.55),
      road("road-motorway", ["motorway"], 6, "#ffd27a", zoomed(6, 0.6, 16, 5.5), 0.7),
      { id: "road-name", type: "symbol", source: "openmaptiles", "source-layer": "transportation_name", minzoom: 13, filter: ["match", ["get", "class"], ["motorway", "trunk", "primary", "secondary"], true, false],
        layout: { "symbol-placement": "line", "text-field": LOCAL_NAME, "text-font": ["Noto Sans Regular"], "text-size": 11 }, paint: LABEL_PAINT },
      place("place-small", ["village", "suburb", "neighbourhood", "quarter"], 11, 16, "Noto Sans Regular", zoomed(11, 10.5, 15, 13)),
      place("place-town", ["town", "borough"], 8, 15, "Noto Sans Regular", zoomed(8, 11, 14, 15)),
      place("place-state", ["state", "province"], 5, 8, "Noto Sans Regular", zoomed(5, 10.5, 8, 13)),
      place("place-city", ["city"], 4, 14, "Noto Sans Bold", zoomed(4, 11, 12, 18)),
      place("place-country", ["country"], 1, 8, "Noto Sans Bold", zoomed(1, 10.5, 7, 17)),
    ],
  };
}
