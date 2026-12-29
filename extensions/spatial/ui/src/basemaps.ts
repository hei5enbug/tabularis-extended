import type { LayerSpecification, SourceSpecification, StyleSpecification } from "maplibre-gl";
import { SpatialUiError, object, validateBasemap, type Basemap } from "./models";
import { builtinLook } from "./basemap-looks";
import { satelliteStyle } from "./satellite";

export type BasemapId = "satellite" | "streets" | "dark" | "offline";
export type BasemapSource = { kind: "builtin"; id: BasemapId } | { kind: "external"; basemap: Basemap };
export interface CreditPart { text: string; url?: string }
export interface BasemapStyle {
  glyphs?: string;
  sprite?: StyleSpecification["sprite"];
  sources: Record<string, SourceSpecification>;
  layers: LayerSpecification[];
  requiredSources: string[];
}
interface BasemapEntry { id: BasemapId; label: string; styleUrl: string | null; credits: CreditPart[][] }

const STYLE_TIMEOUT_MS = 10_000;
const STYLE_MAX_BYTES = 4 * 1024 * 1024;
const MAX_SOURCES = 32;
const MAX_LAYERS = 1000;
const OPENFREEMAP: CreditPart[] = [
  { text: "OpenFreeMap", url: "https://openfreemap.org" }, { text: " " },
  { text: "© OpenMapTiles", url: "https://www.openmaptiles.org/" }, { text: " Data from " },
  { text: "OpenStreetMap", url: "https://www.openstreetmap.org/copyright" },
];
const EOX: CreditPart[] = [
  { text: "EOxCloudless https://cloudless.eox.at", url: "https://cloudless.eox.at" }, { text: " by " },
  { text: "EOX IT Services GmbH", url: "https://eox.at" }, { text: " (Contains modified Copernicus Sentinel data 2016 & 2017)" },
];
const NATURAL_EARTH: CreditPart[] = [{ text: "Natural Earth", url: "https://www.naturalearthdata.com" }];

export const DEFAULT_BASEMAP: BasemapId = "satellite";
export const BASEMAPS: readonly BasemapEntry[] = [
  { id: "satellite", label: "위성", styleUrl: null, credits: [EOX, OPENFREEMAP] },
  { id: "streets", label: "일반", styleUrl: "https://tiles.openfreemap.org/styles/positron", credits: [OPENFREEMAP] },
  { id: "dark", label: "어두운 지도", styleUrl: "https://tiles.openfreemap.org/styles/dark", credits: [OPENFREEMAP] },
  { id: "offline", label: "오프라인", styleUrl: null, credits: [NATURAL_EARTH] },
];

export function parseBasemapId(value: unknown): BasemapId {
  return BASEMAPS.find(entry => entry.id === value)?.id ?? DEFAULT_BASEMAP;
}

export function basemapKey(source: BasemapSource): string {
  return source.kind === "builtin" ? source.id : `external:${source.basemap.style_url}`;
}

export function basemapCredits(source: BasemapSource): CreditPart[][] {
  if (source.kind === "external") return source.basemap.attribution ? [[{ text: source.basemap.attribution }]] : [];
  return BASEMAPS.find(entry => entry.id === source.id)?.credits ?? [];
}

function invalidStyle(): SpatialUiError {
  return new SpatialUiError("INVALID_ARGUMENT", "배경지도 정보를 읽을 수 없습니다.");
}

function requireHttps(value: unknown): void {
  if (typeof value !== "string") throw invalidStyle();
  validateBasemap({ style_url: value.replace(/[{}]/g, ""), attribution: "" });
}

function validateSourceUrls(source: Record<string, unknown>): void {
  if (source.url !== undefined) requireHttps(source.url);
  if (typeof source.data === "string") requireHttps(source.data);
  for (const list of [source.tiles, source.urls]) {
    if (list === undefined) continue;
    if (!Array.isArray(list)) throw invalidStyle();
    list.forEach(requireHttps);
  }
}

function validateSprite(sprite: unknown): void {
  if (Array.isArray(sprite)) sprite.forEach(entry => requireHttps(object(entry).url));
  else requireHttps(sprite);
}

function parseBasemapStyle(value: unknown): BasemapStyle {
  const style = object(value);
  const sources = object(style.sources) as Record<string, SourceSpecification>;
  const names = Object.keys(sources);
  if (style.version !== 8 || !Array.isArray(style.layers) || !style.layers.length || style.layers.length > MAX_LAYERS || names.length > MAX_SOURCES) throw invalidStyle();
  for (const name of names) validateSourceUrls(object(sources[name]));
  if (style.glyphs != null) requireHttps(style.glyphs);
  if (style.sprite != null) validateSprite(style.sprite);
  const layers = style.layers.map(layer => {
    const entry = object(layer);
    if (typeof entry.id !== "string" || typeof entry.type !== "string" || (entry.source !== undefined && !(String(entry.source) in sources))) throw invalidStyle();
    return entry as unknown as LayerSpecification;
  });
  const vectors = names.filter(name => sources[name].type === "vector");
  return {
    ...(style.glyphs == null ? {} : { glyphs: style.glyphs as string }),
    ...(style.sprite == null ? {} : { sprite: style.sprite as StyleSpecification["sprite"] }),
    sources, layers, requiredSources: vectors.length ? vectors : names,
  };
}

async function fetchStyle(url: string, signal: AbortSignal): Promise<BasemapStyle> {
  requireHttps(url);
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timeout = setTimeout(abort, STYLE_TIMEOUT_MS);
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  try {
    const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", signal: controller.signal });
    if (!response.ok) throw new SpatialUiError("CAPABILITY_UNAVAILABLE", "배경지도 서버가 응답하지 않습니다.", `HTTP ${response.status}`);
    const text = await response.text();
    if (text.length > STYLE_MAX_BYTES) throw invalidStyle();
    return parseBasemapStyle(JSON.parse(text));
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
}

export async function loadBasemapStyle(source: BasemapSource, signal: AbortSignal): Promise<BasemapStyle | null> {
  if (source.kind === "external") return fetchStyle(source.basemap.style_url, signal);
  if (source.id === "satellite") return satelliteStyle();
  const url = BASEMAPS.find(entry => entry.id === source.id)?.styleUrl;
  return url ? builtinLook(await fetchStyle(url, signal), source.id === "dark") : null;
}
