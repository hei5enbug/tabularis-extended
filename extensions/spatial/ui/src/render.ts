import { setWorkerUrl } from "maplibre-gl";
import type { MapAssets } from "./assets";
import { BasemapController } from "./basemap-controller";
import { MapCanvas, type CanvasEvents, type FeatureRef } from "./canvas";
import type { LayerDataStore } from "./data";
import { extentOf, viewportKey, type Extent } from "./geo";
import type { CanvasColors } from "./layers";
import { WORLD, type Feature, type LayerState, type MapState } from "./models";
import { resolveStyle, type ResolvedStyle } from "./palette";

export class MapEngine {
  readonly basemap: BasemapController;
  private canvas: MapCanvas;
  private disposed = false;
  private placedKey = "";
  private movedKey = "";
  private renderController: AbortController | null = null;
  private state: MapState | null = null;

  constructor(container: HTMLElement, private assets: MapAssets, private data: LayerDataStore, events: CanvasEvents, colors: CanvasColors) {
    setWorkerUrl(assets.workerUrl);
    this.canvas = new MapCanvas(container, colors, { ...events, onMove: viewport => { this.movedKey = viewportKey(viewport); events.onMove?.(viewport); } });
    this.basemap = new BasemapController(this.canvas);
  }

  async apply(state: MapState, signal: AbortSignal): Promise<void> {
    if (this.disposed) throw new DOMException("Unmounted", "AbortError");
    this.renderController?.abort();
    const controller = new AbortController();
    this.renderController = controller;
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    this.data.mark(state.layers);
    try {
      const visible = state.layers.filter(layer => layer.visible);
      const [loads] = await Promise.all([Promise.allSettled(visible.map(layer => this.data.load(layer, controller.signal))), this.canvas.whenStyled(controller.signal)]);
      if (controller.signal.aborted || this.disposed) throw new DOMException("Cancelled", "AbortError");
      this.sync(state);
      this.placeCamera(state);
      await this.canvas.whenPainted(controller.signal);
      const failed = loads.find(load => load.status === "rejected");
      if (failed) throw failed.reason;
    } finally { signal.removeEventListener("abort", abort); }
  }

  async refresh(state: MapState, signal: AbortSignal): Promise<void> {
    this.sync(state);
    await this.canvas.whenPainted(signal);
  }

  highlight(refs: readonly FeatureRef[]): void {
    const byLayer = new Map<string, string[]>();
    for (const ref of refs) byLayer.set(ref.layer_id, [...byLayer.get(ref.layer_id) ?? [], ref.feature_id]);
    this.canvas.setSelection([...byLayer].map(([layerId, ids]) => ({ layerId, features: this.findFeatures(layerId, ids) })));
  }

  previewStyle(layerId: string, style: ResolvedStyle): void { this.canvas.setLayerStyle(layerId, style); }
  recolor(colors: CanvasColors): void { this.canvas.setBackdrop(colors); }
  zoom(direction: 1 | -1, originalEvent: unknown): void { this.canvas.zoom(direction, originalEvent); }

  fitData(animate: boolean): void {
    const extent = this.dataExtent(this.state?.layers.filter(layer => layer.visible) ?? []);
    if (extent) this.canvas.showExtent(extent, animate);
  }

  fitLayer(layerId: string): void {
    const extent = this.dataExtent(this.state?.layers.filter(layer => layer.layer_id === layerId) ?? []);
    if (extent) this.canvas.showExtent(extent, true);
  }

  reveal(ref: FeatureRef): void {
    const extent = extentOf(this.findFeatures(ref.layer_id, [ref.feature_id]));
    if (extent) this.canvas.reveal(extent);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.renderController?.abort();
    this.data.cancel();
    this.basemap.dispose();
    this.canvas.dispose();
    this.data.dispose();
    this.assets.dispose();
  }

  private sync(state: MapState): void {
    this.state = state;
    this.canvas.setLayers(state.layers.map((layer, index) => ({ id: layer.layer_id, features: this.data.featuresOf(layer), visible: layer.visible, style: resolveStyle(layer, index) })));
    this.highlight(state.selected_feature_refs);
  }

  private placeCamera(state: MapState): void {
    const world = state.viewport.world === true;
    const key = world ? `world:${state.layers.map(layer => layer.layer_id).join(",")}` : viewportKey(state.viewport);
    if (this.placedKey === key) return;
    const movedHere = this.movedKey === viewportKey(state.viewport) || (world && !this.placedKey && Boolean(this.movedKey));
    const extent = world && !movedHere ? this.dataExtent(state.layers.filter(layer => layer.visible)) : null;
    if (world && !movedHere && !extent) { this.canvas.showViewport(WORLD); return; }
    this.placedKey = key;
    if (movedHere) return;
    if (extent) this.canvas.showExtent(extent);
    else this.canvas.showViewport(state.viewport);
  }

  private dataExtent(layers: LayerState[]): Extent | null {
    return extentOf(layers.flatMap(layer => this.data.featuresOf(layer) ?? []));
  }

  private findFeatures(layerId: string, ids: string[]): Feature[] {
    const wanted = new Set(ids);
    return this.data.get(layerId)?.page.features.filter(feature => wanted.has(feature.id)) ?? [];
  }
}
