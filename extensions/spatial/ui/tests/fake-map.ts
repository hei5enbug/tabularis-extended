import { vi } from "vitest";

type FakeSource = { spec: Record<string, unknown>; data: unknown; setData: ReturnType<typeof vi.fn>; updateData: ReturnType<typeof vi.fn> };

export class FakeScaleControl {}
export const mapLibreMock = () => ({ Map: FakeMap, ScaleControl: FakeScaleControl, setWorkerUrl: vi.fn() });

export class FakeMap {
  static instances: FakeMap[] = [];
  static autoEvents = true;
  static lifecycle: string[] = [];
  events = new Map<string, Set<(event: Record<string, unknown>) => void>>();
  sources = new Map<string, FakeSource>();
  layers = new Map<string, Record<string, unknown>>();
  canvas = document.createElement("canvas");
  styleLoaded = true;
  tilesLoaded = true;
  sourcesLoaded = true;
  clickFeature: unknown = null;
  bounds = { west: -180, east: 180, south: -85, north: 85 };
  removed = false;
  setPaintProperty = vi.fn();
  setLayoutProperty = vi.fn();
  fitBounds = vi.fn(() => this.emit("moveend", {}));
  easeTo = vi.fn(() => this.emit("moveend", {}));
  zoomIn = vi.fn((_options: unknown, event: Record<string, unknown>) => this.emit("moveend", event));
  zoomOut = vi.fn((_options: unknown, event: Record<string, unknown>) => this.emit("moveend", event));
  setStyle = vi.fn(() => { this.sources.clear(); this.layers.clear(); });
  addControl = vi.fn();
  setGlyphs = vi.fn();
  setSprite = vi.fn();
  constructor(public options: Record<string, unknown>) {
    const style = options.style as { sources: Record<string, { data: unknown }>; layers: Record<string, unknown>[] };
    for (const [id, source] of Object.entries(style.sources)) this.addSource(id, source);
    for (const layer of style.layers) this.addLayer(layer);
    FakeMap.instances.push(this);
  }
  on(name: string, handler: (event: Record<string, unknown>) => void) { if (!this.events.has(name)) this.events.set(name, new Set()); this.events.get(name)!.add(handler); return this; }
  off(name: string, handler: (event: Record<string, unknown>) => void) { this.events.get(name)?.delete(handler); return this; }
  emit(name: string, event: Record<string, unknown> = {}) { for (const handler of [...this.events.get(name) ?? []]) handler(event); }
  triggerRepaint() { if (FakeMap.autoEvents) queueMicrotask(() => { if (!this.removed) { this.emit("render"); this.emit("idle"); } }); }
  getCanvas() { return this.canvas; }
  isStyleLoaded() { return this.styleLoaded; }
  areTilesLoaded() { return this.tilesLoaded; }
  isSourceLoaded() { return this.sourcesLoaded; }
  getSource(id: string) { return this.sources.get(id); }
  addSource(id: string, source: { data?: unknown }) {
    const entry: FakeSource = { spec: source as Record<string, unknown>, data: source.data, setData: vi.fn((data: unknown) => { entry.data = data; }),
      updateData: vi.fn((diff: { add: unknown[] }) => { const data = entry.data as { features: unknown[] }; entry.data = { ...data, features: [...data.features, ...diff.add] }; }) };
    this.sources.set(id, entry);
  }
  removeSource(id: string) { this.sources.delete(id); }
  getLayer(id: string) { return this.layers.get(id); }
  addLayer(layer: Record<string, unknown>, before?: string) {
    const entries = [...this.layers];
    const index = before ? entries.findIndex(([id]) => id === before) : -1;
    if (before && index < 0) throw new Error(`Layer ${before} does not exist.`);
    entries.splice(index < 0 ? entries.length : index, 0, [String(layer.id), layer]);
    this.layers = new Map(entries);
  }
  removeLayer(id: string) { this.layers.delete(id); }
  basemapSources() { return [...this.sources.keys()].filter(id => id.startsWith("basemap:")); }
  dataSources() { return [...this.sources.keys()].filter(id => id.startsWith("spatial:")); }
  queryRenderedFeatures() { return this.clickFeature ? [this.clickFeature] : []; }
  getBounds() { return { getWest: () => this.bounds.west, getEast: () => this.bounds.east, getSouth: () => this.bounds.south, getNorth: () => this.bounds.north }; }
  remove() { this.removed = true; FakeMap.lifecycle.push("map.remove"); }
  listenerCount() { return [...this.events.values()].reduce((count, handlers) => count + handlers.size, 0); }
  static reset() { FakeMap.instances = []; FakeMap.autoEvents = true; FakeMap.lifecycle = []; }
}
