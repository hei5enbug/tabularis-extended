import type { ServiceResponse, UsePluginServiceReturn } from "@tabularis/plugin-api";
import { isFullWorld } from "./geo";
import { countGeometry, LAYER_LIMIT, SpatialUiError, WORLD, pageBytes, parsePage, type Feature, type FeaturePage, type LayerSource, type LayerState } from "./models";
import { call } from "./service";

export interface LayerData { page: FeaturePage; resultId: string | null; featureResultIds: Map<string, string>; bytes: number; coordinates: number; sourceKey: string; loadedSource: LayerSource; worldOnly: boolean; generation: number }

const PAGE_SIZE = 1000;

export function sourceKey(layer: LayerState): string { return JSON.stringify([layer.connection_id, layer.source]); }

function datasetKey(source: LayerSource): string {
  return JSON.stringify(source.kind === "table" ? { ...source, viewport: null } : source);
}

function canReuse(cached: LayerData, source: LayerSource): boolean {
  const { loadedSource, page, worldOnly } = cached;
  if (source.kind !== "table" || loadedSource.kind !== "table" || datasetKey(source) !== datasetKey(loadedSource)) return false;
  if (JSON.stringify(source.viewport) === JSON.stringify(loadedSource.viewport)) return true;
  if (!isFullWorld(loadedSource.viewport)) return false;
  return worldOnly || isFullWorld(source.viewport) || (!page.page.has_more && !page.limits.truncated);
}

function rejectsViewport(error: unknown, source: LayerSource): boolean {
  return source.kind === "table" && !isFullWorld(source.viewport) && error instanceof SpatialUiError && error.code === "UNSUPPORTED_OPERATION";
}

function mergeText(...lists: string[][]): string[] { return [...new Set(lists.flat())]; }

function countCoordinates(features: Feature[]): number {
  return features.reduce((sum, feature) => sum + countGeometry(feature.geometry), 0);
}

function mergePages(previous: FeaturePage, next: FeaturePage): FeaturePage {
  const ids = new Set(previous.features.map(feature => feature.id));
  if (next.features.some(feature => ids.has(feature.id))) throw new SpatialUiError("INVALID_ARGUMENT", "이미 불러온 행이 다시 와서 이어서 표시할 수 없습니다. 지도를 다시 열어 주세요.");
  return {
    ...next, features: [...previous.features, ...next.features], row_references: [...previous.row_references, ...next.row_references],
    warnings: mergeText(previous.warnings, next.warnings), feature_errors: [...previous.feature_errors, ...next.feature_errors],
    limits: { truncated: next.limits.truncated || previous.limits.truncated, reasons: mergeText(previous.limits.reasons, next.limits.reasons) },
  };
}

function capPage(cached: LayerData, next: FeaturePage): LayerData {
  const page: FeaturePage = {
    ...cached.page, features: [...cached.page.features], row_references: [...cached.page.row_references],
    warnings: mergeText(cached.page.warnings, next.warnings), feature_errors: [...cached.page.feature_errors, ...next.feature_errors],
    page: { next_token: null, has_more: false, resume_mode: "none" }, limits: { truncated: true, reasons: mergeText(cached.page.limits.reasons, next.limits.reasons, ["LAYER_LIMIT"]) },
  };
  while (pageBytes(page) > LAYER_LIMIT.bytes && page.features.length) { page.features.pop(); page.row_references.pop(); }
  if (pageBytes(page) > LAYER_LIMIT.bytes) throw new SpatialUiError("RESOURCE_LIMIT", "지도에 표시할 수 있는 크기를 넘었습니다. 조회 범위를 줄여 주세요.");
  return { ...cached, page, coordinates: countCoordinates(page.features) };
}

export class LayerDataStore {
  private values = new Map<string, LayerData>();
  private controllers = new Map<string, AbortController>();
  private current = new Map<string, { generation: number; sourceKey: string }>();
  constructor(private service: UsePluginServiceReturn) {}

  get(layerId: string): LayerData | undefined { return this.values.get(layerId); }

  featuresOf(layer: LayerState): Feature[] | null {
    const data = this.values.get(layer.layer_id);
    return data?.sourceKey === sourceKey(layer) ? data.page.features : null;
  }

  mark(layers: LayerState[]): void {
    const live = new Set(layers.map(layer => layer.layer_id));
    for (const [id, controller] of this.controllers) if (!live.has(id)) { controller.abort(); this.controllers.delete(id); }
    for (const id of this.values.keys()) if (!live.has(id)) this.values.delete(id);
    for (const id of this.current.keys()) if (!live.has(id)) this.current.delete(id);
    for (const layer of layers) {
      const previous = this.current.get(layer.layer_id);
      const key = sourceKey(layer);
      if (previous && (previous.generation !== layer.generation || previous.sourceKey !== key)) this.controllers.get(layer.layer_id)?.abort();
      this.current.set(layer.layer_id, { generation: layer.generation, sourceKey: key });
    }
  }

  async load(layer: LayerState, signal: AbortSignal, more = false): Promise<LayerData> {
    const key = sourceKey(layer);
    const cached = this.values.get(layer.layer_id);
    if (more && (cached?.sourceKey !== key || !cached.page.page.has_more)) throw new SpatialUiError("INVALID_PAGE_TOKEN", "더 불러올 행이 없습니다.");
    if (!more && cached && (cached.sourceKey === key || canReuse(cached, layer.source))) return this.store(layer, { ...cached, sourceKey: key, generation: layer.generation });
    this.controllers.get(layer.layer_id)?.abort();
    const controller = new AbortController();
    this.controllers.set(layer.layer_id, controller);
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    try {
      return more ? await this.append(layer, cached!, controller.signal) : await this.replace(layer, cached, controller.signal);
    } finally {
      signal.removeEventListener("abort", abort);
      if (this.controllers.get(layer.layer_id) === controller) this.controllers.delete(layer.layer_id);
    }
  }

  cancel(): void { for (const controller of this.controllers.values()) controller.abort(); this.controllers.clear(); }
  dispose(): void { this.cancel(); this.values.clear(); this.current.clear(); }

  private store(layer: LayerState, data: LayerData): LayerData { this.values.set(layer.layer_id, data); return data; }

  private async replace(layer: LayerState, cached: LayerData | undefined, signal: AbortSignal): Promise<LayerData> {
    try { return this.store(layer, await this.firstPage(layer, layer.source, signal)); }
    catch (error) {
      if (!rejectsViewport(error, layer.source) || layer.source.kind !== "table") throw error;
      const source = { ...layer.source, viewport: { ...WORLD } };
      const world = cached && canReuse({ ...cached, worldOnly: true }, layer.source) ? cached : await this.firstPage(layer, source, signal);
      return this.store(layer, { ...world, worldOnly: true, sourceKey: sourceKey(layer), generation: layer.generation });
    }
  }

  private async firstPage(layer: LayerState, source: LayerSource, signal: AbortSignal): Promise<LayerData> {
    const { response, page } = await this.query(layer, source, null, signal);
    const coordinates = countCoordinates(page.features);
    return { page, resultId: response.result_id, featureResultIds: this.resultIds(page, response), bytes: pageBytes(page), coordinates, sourceKey: sourceKey(layer), loadedSource: source, worldOnly: false, generation: layer.generation };
  }

  private async append(layer: LayerState, cached: LayerData, signal: AbortSignal): Promise<LayerData> {
    const { response, page } = await this.query(layer, cached.loadedSource, cached.page.page.next_token, signal);
    const bytes = cached.bytes + pageBytes(page);
    const coordinates = cached.coordinates + countCoordinates(page.features);
    if (bytes > LAYER_LIMIT.bytes || coordinates > LAYER_LIMIT.coordinates || cached.page.features.length + page.features.length > LAYER_LIMIT.features) return this.store(layer, capPage(cached, page));
    const featureResultIds = new Map([...cached.featureResultIds, ...this.resultIds(page, response)]);
    return this.store(layer, { ...cached, page: mergePages(cached.page, page), resultId: response.result_id, featureResultIds, bytes, coordinates, generation: layer.generation });
  }

  private resultIds(page: FeaturePage, response: ServiceResponse): Map<string, string> {
    return new Map(response.result_id ? page.features.map(feature => [feature.id, response.result_id!]) : []);
  }

  private async query(layer: LayerState, source: LayerSource, token: string | null, signal: AbortSignal): Promise<{ response: ServiceResponse; page: FeaturePage }> {
    const { kind: _kind, ...input } = source;
    const scope = { connection_id: layer.connection_id };
    const paging = { page_size: PAGE_SIZE, next_token: token };
    const response = source.kind === "query_result"
      ? await call(this.service, "spatial.query_result", { ...input as Omit<Extract<LayerSource, { kind: "query_result" }>, "kind">, ...paging }, scope, signal)
      : await call(this.service, "spatial.table_query", { ...input as Omit<Extract<LayerSource, { kind: "table" }>, "kind">, ...paging }, scope, signal);
    const current = this.current.get(layer.layer_id);
    if (signal.aborted || current?.generation !== layer.generation || current.sourceKey !== sourceKey(layer)) throw new DOMException("Stale layer", "AbortError");
    return { response, page: parsePage(response.data) };
  }
}
