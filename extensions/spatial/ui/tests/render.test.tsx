import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { MapEngine } from "../src/render";
import { LayerDataStore } from "../src/data";
import { WORLD, type Geometry, type MapState } from "../src/models";
import type { BasemapSource } from "../src/basemaps";
import { pointSizes } from "../src/point-size";
import { FakeMap } from "./fake-map";
import { harness, mapFixture, pageFixture, resetHarness } from "./fixtures";

vi.mock("maplibre-gl", async () => (await import("./fake-map")).mapLibreMock());
beforeEach(() => { resetHarness(); FakeMap.reset(); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const colors = { background: "#101010", land: "#202020", landLine: "#303030", grid: "#404040" };
const DATA = "spatial:fixture-layer";
const external: BasemapSource = { kind: "external", basemap: { style_url: "https://tiles.example/style.json", attribution: "fixture" } };
const externalStyle = { version: 8, sources: { roads: { type: "vector", tiles: ["https://tiles.example/{z}/{x}/{y}.pbf"] } }, layers: [{ id: "road", type: "line", source: "roads", "source-layer": "road" }] };
const signal = () => new AbortController().signal;
type Box = { left: number; top: number; width: number; height: number };
function place<T extends HTMLElement>(element: T, { left, top, width, height }: Box, inset?: string): T {
  element.getBoundingClientRect = () => new DOMRect(left, top, width, height);
  Object.defineProperties(element, { clientWidth: { value: width }, clientHeight: { value: height } });
  if (inset) element.dataset.mapInset = inset;
  return element;
}
function stageWithOverlays(width: number, height: number): HTMLDivElement {
  const stage = document.createElement("div");
  const container = place(document.createElement("div"), { left: 100, top: 50, width, height });
  const overlay = (box: Box, inset: string) => place(document.createElement("div"), { ...box, left: box.left + 100, top: box.top + 50 }, inset);
  stage.append(container, overlay({ left: 8, top: 8, width: 230, height: 54 }, "top"), overlay({ left: width - 40, top: 8, width: 32, height: 80 }, "right"), overlay({ left: 200, top: height - 30, width: width - 200, height: 30 }, "bottom"));
  return container;
}
function engine(container = document.createElement("div")) {
  const dispose = vi.fn(() => FakeMap.lifecycle.push("asset.dispose"));
  const move = vi.fn();
  const select = vi.fn();
  const store = new LayerDataStore(harness.service);
  const engine = new MapEngine(container, { workerUrl: "blob:fixture-worker", dispose }, store, { onMove: move, onPick: select, onHover: vi.fn() }, colors);
  return { engine, dispose, move, select, store, map: FakeMap.instances.at(-1)! };
}

describe("MapLibre 이벤트 ACK fence mock 검증", () => {
  it("데이터_source와_render_전에는_완료하지_않는다", async () => {
    // given
    FakeMap.autoEvents = false;
    const fixture = engine();
    fixture.map.sourcesLoaded = false;
    let complete = false;
    const pending = fixture.engine.apply(mapFixture, signal()).then(() => { complete = true; });
    await waitFor(() => expect(fixture.map.dataSources()).toEqual([DATA]));
    fixture.map.emit("render");
    fixture.map.emit("idle");
    await Promise.resolve();
    const before = complete;
    fixture.map.sourcesLoaded = true;
    // when
    fixture.map.emit("idle");
    // then
    await expect(pending).resolves.toBeUndefined();
    expect(complete).toBe(true);
    expect(before).toBe(false);
    expect(fixture.map.events.get("render")?.size).toBe(0);
    expect(fixture.map.events.get("idle")?.size).toBe(0);
  });

  it("source에는_최소_ID만_넣고_원본_properties는_보존한다", async () => {
    // given
    const fixture = engine();
    // when
    await fixture.engine.apply(mapFixture, signal());
    // then
    expect(fixture.map.sources.get(DATA)?.data).toMatchObject({ type: "FeatureCollection", features: [{ properties: { layer_id: "fixture-layer", feature_id: "original-snapshot:2:19" } }] });
    expect(JSON.stringify([...fixture.map.sources.values()].map(source => source.data))).not.toContain("AQEA-original");
    expect(fixture.store.get("fixture-layer")?.page.features[0].properties.g).toMatchObject({ dimensions: "XYZM", value: "AQEA-original+/==" });
  });

  it("programmatic_camera는_viewport_저장_피드백을_만들지_않는다", async () => {
    // given
    const fixture = engine();
    // when
    await fixture.engine.apply(mapFixture, signal());
    // then
    expect(fixture.map.fitBounds).toHaveBeenCalledTimes(1);
    expect(fixture.move).not.toHaveBeenCalled();
  });

  it("사용자_이동만_dateline_viewport로_전달한다", () => {
    // given
    const fixture = engine();
    fixture.map.bounds = { west: 179, east: 181, south: -10, north: 10 };
    // when
    fixture.map.emit("moveend", { originalEvent: {} });
    // then
    expect(fixture.move).toHaveBeenCalledWith({ west: 179, east: -179, south: -10, north: 10, world: false });
  });

  it("dispose는_map_remove_이후_assets와_모든_listener를_해제한다", async () => {
    // given
    const fixture = engine();
    await fixture.engine.apply(mapFixture, signal());
    // when
    fixture.engine.dispose();
    // then
    expect(FakeMap.lifecycle).toEqual(["map.remove","asset.dispose"]);
    expect(fixture.map.listenerCount()).toBe(0);
    expect(fixture.dispose).toHaveBeenCalledTimes(1);
  });

  it("render_error는_성공_완료로_반환하지_않는다", async () => {
    // given
    FakeMap.autoEvents = false;
    const fixture = engine();
    const pending = fixture.engine.apply(mapFixture, signal());
    await waitFor(() => expect(fixture.map.dataSources()).toEqual([DATA]));
    // when
    fixture.map.emit("error", { error: { message: "WebGL failed fixture" } });
    // then
    await expect(pending).rejects.toThrow("WebGL failed fixture");
    expect(fixture.map.events.get("render")?.size).toBe(0);
  });
});

function withGeometries(geometries: Geometry[]): void {
  harness.page.features = geometries.map((geometry, index) => ({ ...structuredClone(pageFixture.features[0]), id: `original-snapshot:2:${index}`, geometry }));
  harness.page.row_references = harness.page.features.map((feature, index) => ({ feature_id: feature.id, identity: null, snapshot_id: "original-snapshot", row_ordinal: index }));
}
async function firstView(geometries: Geometry[], viewport = WORLD) {
  withGeometries(geometries);
  const fixture = engine();
  await fixture.engine.apply({ ...mapFixture, viewport }, signal());
  return vi.mocked(fixture.map.fitBounds).mock.lastCall as unknown as [[number, number][], { maxZoom?: number }];
}

describe("첫 화면", () => {
  it("저장된 범위가 없으면 데이터 범위에 맞춘다", async () => {
    // given
    const points: Geometry[] = [{ type: "Point", coordinates: [126.9, 37.4] }, { type: "Point", coordinates: [127.1, 37.6] }];
    // when
    const [bounds] = await firstView(points);
    // then
    expect(bounds).toEqual([[126.9, 37.4], [127.1, 37.6]]);
  });

  it("날짜변경선을 사이에 둔 데이터는 짧은 쪽 범위로 맞춘다", async () => {
    // given
    const points: Geometry[] = [{ type: "Point", coordinates: [178, -18] }, { type: "Point", coordinates: [-172, -14] }];
    // when
    const [bounds] = await firstView(points);
    // then
    expect(bounds).toEqual([[178, -18], [188, -14]]);
  });

  it("점 하나는 알맞은 배율로, 저장된 범위는 그대로 연다", async () => {
    // given
    const point: Geometry[] = [{ type: "Point", coordinates: [126.97, 37.55] }];
    // when
    const single = await firstView(point);
    const saved = await firstView(point, { west: 10, east: 20, south: -5, north: 5, world: false });
    // then
    expect(single[1].maxZoom).toBe(14);
    expect(saved[0]).toEqual([[10, -5], [20, 5]]);
  });
});

async function firstPadding(width: number, height: number) {
  const fixture = engine(stageWithOverlays(width, height));
  await fixture.engine.apply(mapFixture, signal());
  const options = (vi.mocked(fixture.map.fitBounds).mock.lastCall as unknown as [unknown, { padding: Record<"top" | "right" | "bottom" | "left", number> }])[1];
  return options.padding;
}

describe("지도 위 버튼과 데이터의 간격", () => {
  it("맞춘 범위가 배경지도 선택, 확대 버튼, 출처에 가려지지 않는다", async () => {
    // given
    const size = [800, 600] as const;
    // when
    const padding = await firstPadding(...size);
    // then
    expect(padding.top).toBeGreaterThan(62);
    expect(padding.right).toBeGreaterThan(40);
    expect(padding.bottom).toBeGreaterThan(30);
    expect(padding.left).toBeGreaterThan(0);
  });

  it("작은 지도에서도 데이터가 들어갈 자리를 남긴다", async () => {
    // given
    const size = [120, 100] as const;
    // when
    const padding = await firstPadding(...size);
    // then
    expect(padding.top + padding.bottom).toBeLessThanOrEqual(60);
    expect(padding.left + padding.right).toBeLessThanOrEqual(72);
  });
});

describe("점 크기", () => {
  it("점이 많으면 멀리서만 작아지고 가까이서는 고른 크기를 지킨다", () => {
    // given
    const radius = 10;
    // when
    const [few, many] = [5, 1000].map(count => pointSizes(radius, count));
    // then
    expect(few.middle).toBe(radius);
    expect(many.middle).toBeLessThan(few.middle);
    expect(many.far).toBeLessThan(many.middle);
    expect([few.near, many.near]).toEqual([radius, radius]);
  });
});

async function applyPresentationChanges(fixture: ReturnType<typeof engine>) {
  const state = structuredClone(mapFixture);
  state.viewport = { west: -10, east: 10, south: -10, north: 10 };
  await fixture.engine.apply(state, signal());
  state.selected_feature_refs = [{ layer_id: state.layers[0].layer_id, feature_id: "original-snapshot:2:19" }];
  await fixture.engine.apply(state, signal());
  state.layers[0].style.line = { width: 7 };
  state.layers[0].visible = false;
  await fixture.engine.apply(state, signal());
}

async function refreshChangedSources(fixture: ReturnType<typeof engine>) {
  harness.page.features[0].id = "original-snapshot:2:20";
  harness.page.row_references[0].feature_id = "original-snapshot:2:20";
  harness.page.row_references[0].row_ordinal = 20;
  harness.page.page = { next_token: null, has_more: false, resume_mode: "none" };
  await fixture.store.load(mapFixture.layers[0], signal(), true);
  const source = fixture.map.sources.get(DATA)!;
  await fixture.engine.refresh(mapFixture, signal());
  const appended = source.data;
  await fixture.engine.apply({ ...mapFixture, layers: [] }, signal());
  const removed = fixture.map.dataSources();
  await fixture.engine.apply(mapFixture, signal());
  return { source, appended, removed, restored: fixture.map.sources.get(DATA)!.data };
}

describe("불변 GeoJSON source 재사용", () => {
  it("viewport와 선택 및 스타일과 표시 변경은 데이터 재전송 없이 적용한다", async () => {
    // given
    const fixture = engine();
    await fixture.engine.apply(mapFixture, signal());
    const source = fixture.map.sources.get(DATA)!;
    // when
    await applyPresentationChanges(fixture);
    // then
    expect(source.setData).not.toHaveBeenCalled();
    expect(fixture.map.fitBounds).toHaveBeenCalledTimes(2);
    expect(fixture.map.setPaintProperty).toHaveBeenCalledWith(`${DATA}:line`, "line-width", 7);
    expect(fixture.map.sources.get("spatial-selection")?.data).toMatchObject({ features: [{ properties: { feature_id: "original-snapshot:2:19" } }] });
    expect(fixture.map.setLayoutProperty).toHaveBeenCalledWith(`${DATA}:point`, "visibility", "none");
    expect(harness.requests.filter(request => request.operation === "spatial.query_result")).toHaveLength(1);
  });

  it("새 데이터와 삭제 뒤 재추가는 source를 다시 게시한다", async () => {
    // given
    harness.page.page = { next_token: "render-next", has_more: true, resume_mode: "materialized" };
    const fixture = engine();
    await fixture.engine.apply(mapFixture, signal());
    // when
    const actual = await refreshChangedSources(fixture);
    // then
    expect(actual.source.setData).not.toHaveBeenCalled();
    expect(actual.source.updateData).toHaveBeenCalledExactlyOnceWith({ add: [{ type: "Feature", id: "original-snapshot:2:20:1", geometry: pageFixture.features[0].geometry, properties: { feature_id: "original-snapshot:2:20", layer_id: "fixture-layer" } }] });
    expect(actual.appended).toMatchObject({ features: [{ properties: { feature_id: "original-snapshot:2:19" } }, { properties: { feature_id: "original-snapshot:2:20" } }] });
    expect(actual.removed).toEqual([]);
    expect(actual.restored).toMatchObject({ features: [{ properties: { feature_id: "original-snapshot:2:20" } }] });
    expect(harness.requests.some(request => request.operation === "query.execute")).toBe(false);
  });
});

describe("배경지도", () => {
  it("배경지도를 바꿔도 데이터 레이어와 카메라를 유지하고 지명은 면 위, 점과 선 아래에 둔다", async () => {
    // given
    const fixture = engine();
    fixture.engine.basemap.show({ kind: "builtin", id: "satellite" });
    await fixture.engine.apply(mapFixture, signal());
    await waitFor(() => expect(fixture.map.basemapSources()).not.toEqual([]));
    const source = fixture.map.sources.get(DATA);
    // when
    fixture.engine.basemap.show({ kind: "builtin", id: "offline" });
    await waitFor(() => expect(fixture.map.basemapSources()).toEqual([]));
    fixture.engine.basemap.show({ kind: "builtin", id: "satellite" });
    await waitFor(() => expect(fixture.map.basemapSources()).not.toEqual([]));
    // then
    const order = [...fixture.map.layers.keys()].filter(id => /^(basemap|spatial):/.test(id));
    const labels = [...fixture.map.layers].filter(([id, layer]) => id.startsWith("basemap:") && layer.type === "symbol").map(([id]) => id);
    expect(fixture.map.sources.get(DATA)).toBe(source);
    expect(source?.setData).not.toHaveBeenCalled();
    expect(fixture.map.setStyle).not.toHaveBeenCalled();
    expect(fixture.map.fitBounds).toHaveBeenCalledTimes(1);
    expect(order.slice(order.indexOf(`${DATA}:polygon`), -5)).toEqual([`${DATA}:polygon`, ...labels]);
    expect(order.slice(-5).every(id => id.startsWith("spatial:"))).toBe(true);
    expect(labels.length).toBeGreaterThan(0);
  });

  it("배경지도 실패는 데이터 표시를 막지 않고 오프라인 배경으로 바꾼다", async () => {
    // given
    const fixture = engine();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fixture.engine.basemap.show({ kind: "builtin", id: "satellite" });
    const pending = fixture.engine.apply(mapFixture, signal());
    await vi.waitFor(() => expect(fixture.map.basemapSources()).not.toEqual([]));
    const source = [...fixture.map.sources].find(([id, entry]) => id.startsWith("basemap:") && entry.spec.type === "raster")![0];
    // when
    fixture.map.emit("error", { error: { message: "Failed to fetch", url: "https://tiles.maps.eox.at/1.jpg" }, sourceId: source });
    await vi.advanceTimersByTimeAsync(2000);
    // then
    await expect(pending).resolves.toBeUndefined();
    expect(fixture.engine.basemap.getStatus().phase).toBe("failed");
    expect(fixture.map.basemapSources()).toEqual([]);
    expect(fixture.map.dataSources()).toEqual([DATA]);
  });

  it("외부 스타일은 표시하라고 할 때만 한 번 요청한다", async () => {
    // given
    const request = vi.fn(async () => new Response(JSON.stringify(externalStyle)));
    vi.stubGlobal("fetch", request);
    const fixture = engine();
    const state: MapState = { ...mapFixture, basemap: external.basemap };
    await fixture.engine.apply(state, signal());
    const before = request.mock.calls.length;
    // when
    fixture.engine.basemap.show(external);
    await waitFor(() => expect(fixture.map.basemapSources()).toHaveLength(1));
    // then
    expect(before).toBe(0);
    expect(request).toHaveBeenCalledExactlyOnceWith("https://tiles.example/style.json", expect.objectContaining({ credentials: "omit", referrerPolicy: "no-referrer" }));
    expect(fixture.map.dataSources()).toEqual([DATA]);
  });
});
