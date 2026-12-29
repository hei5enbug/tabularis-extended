import { Map as LibreMap, ScaleControl, type GeoJSONSource, type LayerSpecification, type MapMouseEvent, type PointLike, type SourceSpecification } from "maplibre-gl";
import type { BasemapEvent, BasemapSurface } from "./basemap-controller";
import type { BasemapStyle } from "./basemaps";
import { extentBounds, isSinglePlace, viewportFromCamera, type Extent } from "./geo";
import { fitPadding, overlayInsets } from "./insets";
import { graticule, isBareBackdrop } from "./land";
import { anchorId, backdropPaint, baseStyle, DATA_LAYER_SUFFIXES, dataLayerDefinitions, GRID_SOURCE, SELECTION_SOURCE, type CanvasColors } from "./layers";
import { cameraBounds, countGeometry, SpatialUiError, type Feature, type Geometry, type Viewport } from "./models";
import type { ResolvedStyle } from "./palette";
import { countPoints } from "./point-size";

export interface FeatureRef { layer_id: string; feature_id: string }
export interface FeatureHit { ref: FeatureRef; x: number; y: number }
export interface CanvasLayer { id: string; features: Feature[] | null; visible: boolean; style: ResolvedStyle }
export interface CanvasEvents {
  onMove?(viewport: Viewport): void;
  onPick(ref: FeatureRef | null): void;
  onHover(hit: FeatureHit | null): void;
  onBareBackdrop?(bare: boolean): void;
}
type MapErrorEvent = { error?: { message?: string; url?: string }; sourceId?: string };
interface AppliedLayer { features: Feature[] | null; displayCount: number; pointCount: number }
interface MountedBasemap { prefix: string; layers: string[]; sources: string[] }

const READY_TIMEOUT_MS = 15_000;
const PICK_TOLERANCE = 4;
const PLACE_ZOOM = 14;
const DATA_MAX_ZOOM = 16;
const FIT_DURATION_MS = 450;

export function displayFeatures(features: Feature[], layerId: string, offset = 0) {
  const output: { type: "Feature"; id: string; geometry: Exclude<Geometry, { type: "GeometryCollection" }>; properties: { feature_id: string; layer_id: string } }[] = [];
  const visit = (geometry: Geometry, featureId: string) => {
    if (geometry.type === "GeometryCollection") { for (const child of geometry.geometries) visit(child, featureId); }
    else if (countGeometry(geometry) > 0) output.push({ type: "Feature", id: `${featureId}:${offset + output.length}`, geometry, properties: { feature_id: featureId, layer_id: layerId } });
  };
  for (const feature of features) if (feature.geometry) visit(feature.geometry, feature.id);
  return output;
}

function aborted(): DOMException { return new DOMException("Cancelled", "AbortError"); }

export class MapCanvas implements BasemapSurface {
  private map: LibreMap;
  private disposed = false;
  private applied = new Map<string, AppliedLayer>();
  private pickable: string[] = [];
  private failures = new Set<(error: Error) => void>();
  private basemapListeners = new Set<(event: BasemapEvent) => void>();
  private mounted: MountedBasemap | null = null;
  private mounting = false;
  private basemapCount = 0;
  private glyphs = "";
  private sprite = "";
  private hoverFrame = 0;
  private handlers: [string, (event: never) => void][];

  constructor(private container: HTMLElement, colors: CanvasColors, private events: CanvasEvents) {
    this.map = new LibreMap({ container, style: baseStyle(colors), attributionControl: false, center: [0, 20], zoom: 1 });
    this.map.getCanvas().setAttribute("aria-label", "공간 지도. 방향키로 이동하고 + 또는 - 키로 확대하거나 축소합니다.");
    this.map.addControl(new ScaleControl({ maxWidth: 96, unit: "metric" }), "bottom-left");
    this.handlers = [["moveend", this.moved], ["movestart", this.leave], ["click", this.click], ["mousemove", this.hover], ["mouseout", this.leave], ["error", this.failed], ["sourcedata", this.sourceData]] as typeof this.handlers;
    for (const [name, handler] of this.handlers) this.map.on(name as "click", handler as never);
  }

  whenStyled(signal: AbortSignal): Promise<void> {
    return this.map.getLayer(anchorId("point")) ? this.settled(signal) : this.waitFor(signal, ["style.load", "styledata"], () => Boolean(this.map.getLayer(anchorId("point"))));
  }

  whenPainted(signal: AbortSignal): Promise<void> {
    let rendered = false;
    const ready = (event: string) => {
      rendered ||= event === "render";
      return rendered && [...this.applied.keys()].every(id => this.map.isSourceLoaded(id));
    };
    const painted = this.waitFor(signal, ["render", "idle"], ready);
    if (!signal.aborted) this.map.triggerRepaint();
    return painted;
  }

  setLayers(layers: CanvasLayer[]): void {
    const live = new Set(layers.map(layer => `spatial:${layer.id}`));
    for (const id of [...this.applied.keys()]) if (!live.has(id)) this.removeLayer(id);
    this.pickable = [];
    for (const layer of layers) {
      const id = `spatial:${layer.id}`;
      this.syncSource(id, layer);
      this.syncPaint(id, layer);
    }
  }

  setLayerStyle(layerId: string, style: ResolvedStyle): void {
    const id = `spatial:${layerId}`;
    if (this.applied.has(id)) this.syncPaint(id, { id: layerId, features: null, visible: true, style }, false);
  }

  setSelection(selected: { layerId: string; features: Feature[] }[]): void {
    const source = this.map.getSource(SELECTION_SOURCE) as GeoJSONSource | undefined;
    source?.setData({ type: "FeatureCollection", features: selected.flatMap(entry => displayFeatures(entry.features, entry.layerId)) });
  }

  setBackdrop(colors: CanvasColors): void {
    for (const [layer, property, value] of backdropPaint(colors)) if (this.map.getLayer(layer)) this.map.setPaintProperty(layer, property as "line-color", value);
  }

  showViewport(viewport: Viewport): void { this.map.fitBounds(cameraBounds(viewport), { duration: 0, padding: 0 }); }

  showExtent(extent: Extent, animate = false): void {
    this.map.fitBounds(extentBounds(extent), { duration: animate ? FIT_DURATION_MS : 0, padding: this.clearPadding(), maxZoom: isSinglePlace(extent) ? PLACE_ZOOM : DATA_MAX_ZOOM });
  }

  reveal(extent: Extent): void {
    const bounds = this.map.getBounds();
    const { top, right, bottom, left } = this.clearPadding();
    const { clientWidth, clientHeight } = this.container;
    const width = (bounds.getEast() - bounds.getWest()) * (1 - (left + right) / Math.max(1, clientWidth));
    const height = (bounds.getNorth() - bounds.getSouth()) * (1 - (top + bottom) / Math.max(1, clientHeight));
    if (extent.east - extent.west > width || extent.north - extent.south > height) this.showExtent(extent, true);
    else this.map.easeTo({ center: [(extent.west + extent.east) / 2, (extent.south + extent.north) / 2], offset: [(left - right) / 2, (top - bottom) / 2], duration: FIT_DURATION_MS });
  }

  zoom(direction: 1 | -1, originalEvent: unknown): void {
    if (direction > 0) this.map.zoomIn({}, { originalEvent });
    else this.map.zoomOut({}, { originalEvent });
  }

  watchBasemap(listener: (event: BasemapEvent) => void): () => void {
    this.basemapListeners.add(listener);
    return () => this.basemapListeners.delete(listener);
  }

  mountBasemap(style: BasemapStyle | null): void {
    if (this.disposed) return;
    const previous = this.mounted;
    this.mounting = true;
    try { this.mounted = style ? this.addBasemap(style) : null; }
    finally { this.mounting = false; }
    if (previous) this.removeBasemap(previous);
    this.drawGrid();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.hoverFrame);
    for (const [name, handler] of this.handlers) this.map.off(name as "click", handler as never);
    this.map.remove();
    this.applied.clear();
    this.failures.clear();
    this.basemapListeners.clear();
  }

  private clearPadding() {
    return fitPadding({ width: this.container.clientWidth, height: this.container.clientHeight }, overlayInsets(this.container));
  }

  private moved = (event: { originalEvent?: unknown }) => {
    if (this.disposed) return;
    this.drawGrid();
    const bounds = this.map.getBounds();
    this.events.onBareBackdrop?.(isBareBackdrop({ west: bounds.getWest(), east: bounds.getEast(), south: bounds.getSouth(), north: bounds.getNorth() }));
    if (!event.originalEvent) return;
    this.events.onMove?.(viewportFromCamera(bounds.getWest(), bounds.getEast(), bounds.getSouth(), bounds.getNorth()));
  };

  private click = (event: MapMouseEvent) => this.events.onPick(this.featureAt(event.point));

  private hover = (event: MapMouseEvent) => {
    cancelAnimationFrame(this.hoverFrame);
    this.hoverFrame = requestAnimationFrame(() => {
      if (this.disposed) return;
      const ref = this.featureAt(event.point);
      this.map.getCanvas().style.cursor = ref ? "pointer" : "";
      this.events.onHover(ref ? { ref, x: event.point.x, y: event.point.y } : null);
    });
  };

  private leave = () => {
    cancelAnimationFrame(this.hoverFrame);
    this.events.onHover(null);
  };

  private failed = (event: MapErrorEvent) => {
    const prefix = this.mounted?.prefix;
    if (this.mounting || event.error?.url || event.sourceId?.startsWith("basemap:")) {
      const source = prefix && event.sourceId?.startsWith(prefix) ? event.sourceId.slice(prefix.length) : null;
      for (const listener of [...this.basemapListeners]) listener({ kind: "error", source });
      return;
    }
    const failure = new Error(event.error?.message || "지도를 그리지 못했습니다.");
    if (!this.failures.size) console.error("[spatial] map rendering failed", failure);
    for (const listener of [...this.failures]) listener(failure);
  };

  private sourceData = (event: { sourceId?: string; tile?: unknown }) => {
    const prefix = this.mounted?.prefix;
    if (!event.tile || !prefix || !event.sourceId?.startsWith(prefix)) return;
    for (const listener of [...this.basemapListeners]) listener({ kind: "tile", source: event.sourceId.slice(prefix.length) });
  };

  private featureAt(point: { x: number; y: number }): FeatureRef | null {
    const layers = this.pickable.filter(id => this.map.getLayer(id));
    if (!layers.length) return null;
    const box: [PointLike, PointLike] = [[point.x - PICK_TOLERANCE, point.y - PICK_TOLERANCE], [point.x + PICK_TOLERANCE, point.y + PICK_TOLERANCE]];
    const properties = this.map.queryRenderedFeatures(box, { layers })[0]?.properties;
    return typeof properties?.layer_id === "string" && typeof properties.feature_id === "string" ? { layer_id: properties.layer_id, feature_id: properties.feature_id } : null;
  }

  private syncSource(id: string, layer: CanvasLayer): void {
    const source = this.map.getSource(id) as GeoJSONSource | undefined;
    const applied = this.applied.get(id);
    const { features } = layer;
    if (source && applied?.features === features) return;
    const known = applied?.features;
    const append = Boolean(source && features && known && features.length > known.length && known.every((feature, index) => feature === features[index]));
    const display = displayFeatures(append ? features!.slice(known!.length) : features ?? [], layer.id, append ? applied!.displayCount : 0);
    if (append) void source!.updateData({ add: display });
    else if (source) void source.setData({ type: "FeatureCollection", features: display });
    else this.map.addSource(id, { type: "geojson", data: { type: "FeatureCollection", features: display } });
    this.applied.set(id, {
      features,
      displayCount: (append ? applied!.displayCount : 0) + display.length,
      pointCount: append ? applied!.pointCount + countPoints(features!.slice(known!.length)) : countPoints(features ?? []),
    });
  }

  private syncPaint(id: string, layer: CanvasLayer, visibility = true): void {
    for (const { suffix, group, pickable, spec } of dataLayerDefinitions(layer.style, this.applied.get(id)?.pointCount ?? 0)) {
      const layerId = `${id}:${suffix}`;
      if (!this.map.getLayer(layerId)) this.map.addLayer({ id: layerId, source: id, ...spec } as LayerSpecification, anchorId(group));
      else for (const [name, value] of Object.entries(spec.paint)) this.map.setPaintProperty(layerId, name as "line-color", value as string);
      if (!visibility) continue;
      this.map.setLayoutProperty(layerId, "visibility", layer.visible ? "visible" : "none");
      if (pickable && layer.visible) this.pickable.push(layerId);
    }
  }

  private removeLayer(id: string): void {
    for (const suffix of DATA_LAYER_SUFFIXES) if (this.map.getLayer(`${id}:${suffix}`)) this.map.removeLayer(`${id}:${suffix}`);
    if (this.map.getSource(id)) this.map.removeSource(id);
    this.applied.delete(id);
  }

  private addBasemap(style: BasemapStyle): MountedBasemap {
    const mounted: MountedBasemap = { prefix: `basemap:${++this.basemapCount}:`, layers: [], sources: [] };
    const sprite = style.sprite ? JSON.stringify(style.sprite) : "";
    if (style.glyphs && style.glyphs !== this.glyphs) { this.map.setGlyphs(style.glyphs); this.glyphs = style.glyphs; }
    if (sprite && sprite !== this.sprite) { this.map.setSprite(style.sprite as string); this.sprite = sprite; }
    for (const [name, source] of Object.entries(style.sources)) {
      const id = `${mounted.prefix}${name}`;
      this.map.addSource(id, source as SourceSpecification);
      if (this.map.getSource(id)) mounted.sources.push(id);
    }
    for (const layer of style.layers) {
      const id = `${mounted.prefix}${layer.id}`;
      const source = "source" in layer && layer.source ? `${mounted.prefix}${layer.source}` : null;
      if (source && !mounted.sources.includes(source)) continue;
      this.map.addLayer({ ...layer, id, ...(source ? { source } : {}) } as LayerSpecification, anchorId(layer.type === "symbol" ? "label" : "base"));
      if (this.map.getLayer(id)) mounted.layers.push(id);
    }
    return mounted;
  }

  private removeBasemap(basemap: MountedBasemap): void {
    for (const id of basemap.layers) if (this.map.getLayer(id)) this.map.removeLayer(id);
    for (const id of basemap.sources) if (this.map.getSource(id)) this.map.removeSource(id);
  }

  private drawGrid(): void {
    if (this.mounted) return;
    const bounds = this.map.getBounds();
    const source = this.map.getSource(GRID_SOURCE) as GeoJSONSource | undefined;
    void source?.setData(graticule({ west: bounds.getWest(), east: bounds.getEast(), south: bounds.getSouth(), north: bounds.getNorth() }));
  }

  private settled(signal: AbortSignal): Promise<void> { return signal.aborted ? Promise.reject(aborted()) : Promise.resolve(); }

  private waitFor(signal: AbortSignal, names: string[], ready: (event: string) => boolean): Promise<void> {
    if (signal.aborted || this.disposed) return Promise.reject(aborted());
    return new Promise((resolve, reject) => {
      const checks = names.map(name => [name, () => { if (ready(name)) settle(); }] as const);
      const abort = () => settle(aborted());
      const fail = (error: Error) => settle(error);
      const timeout = setTimeout(() => settle(new SpatialUiError("APPLY_TIMEOUT", "지도를 화면에 그리는 데 시간이 너무 오래 걸립니다. 다시 시도해 주세요.")), READY_TIMEOUT_MS);
      const settle = (failure?: Error) => {
        clearTimeout(timeout);
        for (const [name, check] of checks) this.map.off(name as "idle", check);
        this.failures.delete(fail);
        signal.removeEventListener("abort", abort);
        if (failure) reject(failure); else resolve();
      };
      for (const [name, check] of checks) this.map.on(name as "idle", check);
      this.failures.add(fail);
      signal.addEventListener("abort", abort, { once: true });
    });
  }
}
