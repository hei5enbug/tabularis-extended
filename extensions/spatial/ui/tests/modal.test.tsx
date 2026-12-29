import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ServiceRequest, ServiceResponse } from "@tabularis/plugin-api";
import { MapToolbar } from "../src/MapToolbar";
import { HostFixture, loadFixtureCss, openFixture, applyThroughHost } from "./host";
import { FakeMap } from "./fake-map";
import { applyRequest, harness, mapFixture, pageFixture, resetHarness, response } from "./fixtures";
import { validateRequest } from "./schema";
import { WORLD, object, type MapState } from "../src/models";

vi.mock("maplibre-gl", async () => (await import("./fake-map")).mapLibreMock());
vi.mock("@tabularis/plugin-api", async () => (await import("./fixtures")).pluginApi());
beforeEach(() => { resetHarness(); FakeMap.reset(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); document.head.querySelectorAll("link[rel=stylesheet]").forEach(link => link.remove()); });

const exportMetadata = { artifact_id: "fixture-artifact", bytes: 417, count: 1, checksum: "sha256:fixture", truncated: false };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}
function mockExport(reply: (request: ServiceRequest) => ServiceResponse | Promise<ServiceResponse>): void {
  const fallback = vi.mocked(harness.service.call).getMockImplementation()!;
  vi.mocked(harness.service.call).mockImplementation(async request => {
    if (request.operation !== "spatial.export") return fallback(request);
    harness.requests.push(structuredClone(request));
    return reply(request);
  });
}
const LAYER_EXPORT = /GeoJSON 내보내기$/;
const exportButton = () => screen.getByRole<HTMLButtonElement>("button", { name: LAYER_EXPORT });
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
const details = () => screen.getByRole("region", { name: "선택한 항목" });
async function clickExport(): Promise<void> {
  await act(async () => { fireEvent.click(exportButton()); });
}
function withExternalBasemap(style_url: string, attribution = "fixture"): MapState {
  harness.map = { ...structuredClone(mapFixture), basemap: { style_url, attribution } };
  return harness.map;
}
function stubExternalStyle() {
  const style = { version: 8, sources: { roads: { type: "vector", tiles: ["https://tiles.example/{z}/{x}/{y}.pbf"] } }, layers: [{ id: "road", type: "line", source: "roads", "source-layer": "road" }] };
  const request = vi.fn(async () => new Response(JSON.stringify(style)));
  vi.stubGlobal("fetch", request);
  return request;
}
async function unmountBeforeReply(view: ReturnType<typeof render>, reply: () => void): Promise<void> {
  await clickExport();
  view.unmount();
  await act(async () => { reply(); });
}
async function duplicateExportScenario(complete: () => void) {
  const buttons = screen.getAllByRole<HTMLButtonElement>("button", { name: LAYER_EXPORT });
  await act(async () => { fireEvent.click(buttons[0]); fireEvent.click(buttons[1]); fireEvent.click(buttons[0]); });
  const disabledWhileSaving = buttons.map(button => button.disabled);
  const exportsWhileSaving = harness.requests.filter(request => request.operation === "spatial.export").length;
  const savesWhileSaving = vi.mocked(harness.service.saveArtifact).mock.calls.length;
  await act(async () => { complete(); });
  return { disabledWhileSaving, exportsWhileSaving, savesWhileSaving, disabledAfterSaving: buttons.map(button => button.disabled) };
}

describe("host modal과 common operations mock 검증", () => {
  it("active_connection없이_global_subscribe가_지도를_연다", async () => {
    // given
    const input = structuredClone(mapFixture);
    // when
    const actual = await openFixture(input);
    // then
    expect(actual.ack).toMatchObject({ gui_applied: true, rendered_version: input.version, state_version: input.version });
    expect(screen.getByRole("dialog", { name: "공간 지도" })).not.toBeNull();
    expect(harness.requests[0].connection_id).toBe("inactive-connection");
    expect(harness.service.subscribeMap).toHaveBeenCalledTimes(1);
    expect(FakeMap.instances).toHaveLength(1);
  });

  it("unmount는_subscribe와_map과_CSS_worker를_정리한다", async () => {
    // given
    const { view } = await openFixture();
    const map = FakeMap.instances[0];
    // when
    view.unmount();
    // then
    expect(harness.unsubscribe).toHaveBeenCalledTimes(1);
    expect(map.removed).toBe(true);
    expect(map.listenerCount()).toBe(0);
    expect(document.head.querySelector("link[rel=stylesheet]")).toBeNull();
  });

  it("명시_close는_resource_해제_후_true_ACK를_반환한다", async () => {
    // given
    await openFixture();
    // when
    const ack = await applyThroughHost(applyRequest("close", mapFixture, 2));
    // then
    expect(ack).toMatchObject({ gui_applied: true, rendered_version: mapFixture.version });
    expect(FakeMap.instances[0].removed).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.head.querySelector("link[rel=stylesheet]")).toBeNull();
  });

  it("열리지_않은_map의_명시_close도_자원없음을_확인한다", async () => {
    // given
    render(<HostFixture />);
    await waitFor(() => expect(harness.handler).not.toBeNull());
    // when
    const actual = await harness.handler!(applyRequest("close"));
    // then
    expect(actual.gui_applied).toBe(true);
    expect(harness.openModal).not.toHaveBeenCalled();
    expect(FakeMap.instances).toHaveLength(0);
  });

  it("저장은_expected_version을_보낸다", async () => {
    // given
    await openFixture();
    // when
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "저장" })); });
    // then
    expect(harness.requests.find(request => request.operation === "map.save")).toMatchObject({ map_id: mapFixture.map_id, expected_version: 1, input: {} });
    expect(screen.getAllByRole("status").some(status => status.textContent?.includes("저장했습니다"))).toBe(true);
  });

  it("불러오기는_map_get과_common_map_open만_사용한다", async () => {
    // given
    await openFixture();
    const fallback = vi.mocked(harness.service.call).getMockImplementation()!;
    vi.mocked(harness.service.call).mockImplementation(async request => request.operation === "map.list" ? response(request, { maps: [harness.map, { ...harness.map, map_id: "other-map", name: "다른 지도 시험" }] }) : fallback(request));
    await click("다른 지도");
    // when
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^다른 지도 시험/ })); });
    // then
    expect(harness.requests.filter(request => ["map.get","map.open"].includes(request.operation)).map(request => request.operation)).toEqual(["map.get","map.open"]);
    expect(harness.requests.find(request => request.operation === "map.get")?.map_id).toBe("other-map");
    expect(harness.requests.find(request => request.operation === "map.open")?.input).toEqual({ gui_instance_id: "fixture-gui" });
  });

  it("visibility는_공개_layer_update를_통해_변경한다", async () => {
    // given
    await openFixture();
    // when
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "쿼리 결과 지도에 표시" })); });
    // then
    expect(harness.requests.find(request => request.operation === "map.layer.update")?.input).toMatchObject({ layer_id: "fixture-layer", visible: false });
    expect(harness.map.layers[0].generation).toBe(1);
    expect(harness.requests.filter(request => request.operation === "spatial.query_result")).toHaveLength(1);
  });

  it("점_선_면_style은_범위값을_common_layer_update로_보낸다", async () => {
    // given
    await openFixture();
    await click("쿼리 결과 스타일");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.change(screen.getByLabelText("점 크기"), { target: { value: "39" } });
    fireEvent.change(screen.getByLabelText("점 크기"), { target: { value: "40" } });
    // when
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    // then
    expect(harness.requests.find(request => request.operation === "map.layer.update")?.input).toMatchObject({ style: { point: { radius: 40 }, line: { width: 3 }, polygon: { color: "#ff5a36" } } });
    expect(harness.requests.filter(request => request.operation === "map.layer.update")).toHaveLength(1);
    expect(harness.requests.every(request => validateRequest(request).valid)).toBe(true);
  });

  it("속성_selection은_returned_detail_cache를_사용하고_XSS를_실행하지_않는다", async () => {
    // given
    await openFixture();
    // when
    await act(async () => { fireEvent.click(screen.getByRole("option")); });
    // then
    expect(harness.requests.find(request => request.operation === "spatial.feature")?.input).toEqual({ result_id: "display-cache", feature_id: pageFixture.features[0].id });
    expect(harness.requests.find(request => request.operation === "map.selection.set")?.input).toEqual({ feature_refs: [{ layer_id: "fixture-layer", feature_id: pageFixture.features[0].id }] });
    expect(document.querySelector("img")).toBeNull();
    expect(details().textContent).toContain("<img src=x onerror=alert(1)>");
    expect(details().textContent).toContain("AQEA-original+/==");
  });

  it("GeoJSON 내보내기는 명시한 연결의 artifact를 저장한다", async () => {
    // given
    await openFixture();
    // when
    await clickExport();
    // then
    expect(harness.requests.find(request => request.operation === "spatial.export")?.input).toMatchObject({ format: "geojson", filename: "query-result.geojson", source: mapFixture.layers[0].source });
    expect(harness.requests.find(request => request.operation === "spatial.export")).toMatchObject({ connection_id: "inactive-connection", deadline_ms: 30000 });
    expect(harness.service.saveArtifact).toHaveBeenCalledExactlyOnceWith("fixture-artifact");
    expect(screen.getByText("GeoJSON 파일을 저장했습니다.")).not.toBeNull();
    expect(document.querySelector("a[download]")).toBeNull();
  });

  it("일부 데이터만 내보낸 파일은 저장 완료와 제한 사유를 함께 알린다", async () => {
    // given
    await openFixture();
    mockExport(request => ({ ...response(request, { ...exportMetadata, truncated: true }), limits: { truncated: true, reasons: ["EXPORT_BYTE_LIMIT", "EXPORT_FEATURE_LIMIT"] } }));
    // when
    await clickExport();
    // then
    expect(harness.service.saveArtifact).toHaveBeenCalledExactlyOnceWith("fixture-artifact");
    expect(screen.getByText("GeoJSON 파일을 저장했습니다. 일부 데이터만 들어 있습니다. 내보낼 수 있는 파일 크기를 넘었습니다. 내보낼 수 있는 행 수를 넘었습니다.")).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("저장 대화상자 취소는 오류 없이 안내하고 내보내기를 반복하지 않는다", async () => {
    // given
    await openFixture();
    vi.mocked(harness.service.saveArtifact).mockResolvedValue(false);
    // when
    await clickExport();
    // then
    expect(screen.getByText("파일 저장을 취소했습니다.")).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(harness.toast.showError).not.toHaveBeenCalled();
    expect(harness.requests.filter(request => request.operation === "spatial.export")).toHaveLength(1);
    expect(harness.service.saveArtifact).toHaveBeenCalledTimes(1);
    expect(exportButton().disabled).toBe(false);
    expect(harness.requests.some(request => request.operation === "result.release" || request.operation === "result.get")).toBe(false);
  });

  it.each([
    ["객체가 아닌 응답", null],
    ["배열 응답", [exportMetadata]],
    ["식별자 누락", {}],
    ["숫자 식별자", { artifact_id: 17 }],
    ["빈 식별자", { artifact_id: "" }],
    ["상한을 넘은 식별자", { artifact_id: "a".repeat(129) }],
    ["NUL을 포함한 식별자", { artifact_id: "artifact\u0000id" }],
    ["제어 문자를 포함한 식별자", { artifact_id: "artifact\nid" }],
    ["DEL을 포함한 식별자", { artifact_id: "artifact\u007fid" }],
    ["C1 제어 문자를 포함한 식별자", { artifact_id: "artifact\u0085id" }],
  ])("저장 정보가 잘못되면 대화상자를 열지 않는다: %s", async (_label, metadata) => {
    // given
    await openFixture();
    mockExport(request => response(request, metadata));
    // when
    await clickExport();
    // then
    expect(harness.service.saveArtifact).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").getAttribute("title")).toBe("INVALID_ARGUMENT");
    expect(harness.requests.filter(request => request.operation === "spatial.export")).toHaveLength(1);
    expect(exportButton().disabled).toBe(false);
    expect(document.querySelector("a[download]")).toBeNull();
  });

  it("artifact 식별자는 허용된 최대 길이까지 그대로 전달한다", async () => {
    // given
    await openFixture();
    const artifactId = "a".repeat(128);
    mockExport(request => response(request, { ...exportMetadata, artifact_id: artifactId }));
    // when
    await clickExport();
    // then
    expect(harness.service.saveArtifact).toHaveBeenCalledExactlyOnceWith(artifactId);
    expect(screen.getByText("GeoJSON 파일을 저장했습니다.")).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("native 저장 오류는 기존 오류 경로에 전달하고 자동 재시도하지 않는다", async () => {
    // given
    await openFixture();
    vi.mocked(harness.service.saveArtifact).mockRejectedValue(new Error("저장 fixture 오류"));
    // when
    await clickExport();
    // then
    expect(screen.getByRole("alert").textContent).toBe("저장 fixture 오류");
    expect(harness.requests.filter(request => request.operation === "spatial.export")).toHaveLength(1);
    expect(harness.service.saveArtifact).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("GeoJSON 파일을 저장했습니다.")).toBeNull();
    expect(exportButton().disabled).toBe(false);
  });

  it("내보내기 서비스 오류는 저장 대화상자나 재내보내기를 실행하지 않는다", async () => {
    // given
    await openFixture();
    harness.failNext = "CAPABILITY_UNAVAILABLE";
    // when
    await clickExport();
    // then
    expect(harness.service.saveArtifact).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").getAttribute("title")).toContain("CAPABILITY_UNAVAILABLE");
    expect(harness.requests.filter(request => request.operation === "spatial.export")).toHaveLength(1);
    expect(exportButton().disabled).toBe(false);
  });

  it("모달을 닫은 뒤 내보내기 응답이 도착해도 저장 대화상자를 열지 않는다", async () => {
    // given
    const { view } = await openFixture();
    const pending = deferred<ServiceResponse>();
    let request!: ServiceRequest;
    mockExport(value => { request = value; return pending.promise; });
    // when
    await unmountBeforeReply(view, () => pending.resolve(response(request, exportMetadata)));
    // then
    expect(harness.requests.filter(value => value.operation === "spatial.export")).toHaveLength(1);
    expect(harness.service.saveArtifact).not.toHaveBeenCalled();
    expect(harness.toast.showError).not.toHaveBeenCalled();
    expect(view.container.childElementCount).toBe(0);
    expect(screen.queryByText("GeoJSON 파일을 저장했습니다.")).toBeNull();
  });

  it.each([["저장 완료", true], ["저장 취소", false]] as const)("모달을 닫은 뒤 native 응답이 도착해도 알림을 표시하지 않는다: %s", async (_label, saved) => {
    // given
    const { view } = await openFixture();
    const pending = deferred<boolean>();
    vi.mocked(harness.service.saveArtifact).mockReturnValue(pending.promise);
    // when
    await unmountBeforeReply(view, () => pending.resolve(saved));
    // then
    expect(harness.service.saveArtifact).toHaveBeenCalledExactlyOnceWith("fixture-artifact");
    expect(harness.requests.filter(request => request.operation === "spatial.export")).toHaveLength(1);
    expect(harness.toast.showError).not.toHaveBeenCalled();
    expect(view.container.childElementCount).toBe(0);
    expect(screen.queryByText("GeoJSON 파일을 저장했습니다.")).toBeNull();
    expect(screen.queryByText("파일 저장을 취소했습니다.")).toBeNull();
  });

  it("한 모달의 중복 클릭은 내보내기와 저장을 한 번만 실행하고 모든 버튼을 잠근다", async () => {
    // given
    const map = structuredClone(mapFixture);
    map.layers.push({ ...structuredClone(map.layers[0]), layer_id: "second-layer", connection_id: "other-explicit-connection" });
    harness.map = map;
    await openFixture(map);
    const pending = deferred<boolean>();
    vi.mocked(harness.service.saveArtifact).mockReturnValue(pending.promise);
    // when
    const actual = await duplicateExportScenario(() => pending.resolve(true));
    // then
    expect(actual.disabledWhileSaving).toEqual([true, true]);
    expect(actual.disabledAfterSaving).toEqual([false, false]);
    expect(actual.exportsWhileSaving).toBe(1);
    expect(actual.savesWhileSaving).toBe(1);
    expect(harness.requests.filter(request => request.operation === "spatial.export")).toHaveLength(1);
    expect(harness.service.saveArtifact).toHaveBeenCalledExactlyOnceWith("fixture-artifact");
    expect(screen.getByText("GeoJSON 파일을 저장했습니다.")).not.toBeNull();
  });

  it("저장된 외부 배경지도는 창에서 동의하기 전까지 요청하지 않는다", async () => {
    // given
    const request = stubExternalStyle();
    const input = withExternalBasemap("https://tiles.example/style.json");
    // when
    const actual = await openFixture(input);
    // then
    expect(actual.ack).toMatchObject({ gui_applied: false, rendered_version: null });
    expect(request).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "지정된 지도" }).checked).toBe(false);
  });

  it("외부 배경지도는 서버 주소를 확인하고 허용한 뒤에만 표시하며 출처는 글자로만 보인다", async () => {
    // given
    const request = stubExternalStyle();
    await openFixture(withExternalBasemap("https://tiles.example/style.json", "<b>제공자</b>"));
    fireEvent.click(screen.getByRole("radio", { name: "지정된 지도" }));
    const asked = screen.getByRole("dialog", { name: "지정된 배경지도 허용" }).textContent;
    const before = request.mock.calls.length;
    // when
    await click("허용하고 표시");
    // then
    expect(asked).toContain("tiles.example");
    expect(before).toBe(0);
    await waitFor(() => expect(FakeMap.instances[0].basemapSources()).toHaveLength(1));
    expect(request).toHaveBeenCalledExactlyOnceWith("https://tiles.example/style.json", expect.anything());
    expect(screen.getByText("<b>제공자</b>")).not.toBeNull();
    expect(document.querySelector(".spatial-attribution b")).toBeNull();
    expect(harness.requests.some(value => value.operation === "map.update")).toBe(false);
  });

  it("외부 요청이 배경지도 URL을 바꾸면 기존 동의를 재사용하지 않는다", async () => {
    // given
    const request = stubExternalStyle();
    await openFixture(withExternalBasemap("https://tiles.example/style.json"));
    fireEvent.click(screen.getByRole("radio", { name: "지정된 지도" }));
    await click("허용하고 표시");
    await waitFor(() => expect(FakeMap.instances[0].basemapSources()).toHaveLength(1));
    const changed = { ...structuredClone(harness.map), version: harness.map.version + 1, basemap: { style_url: "https://other.example/style.json", attribution: "other" } };
    // when
    const actual = await applyThroughHost(applyRequest("update", changed, 20));
    // then
    expect(actual).toMatchObject({ gui_applied: false, rendered_version: null });
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "지정된 지도" }).checked).toBe(false);
  });

  it("배경지도 서버가 실패해도 지도 표시 응답은 성공이고 오프라인 배경을 알린다", async () => {
    // given
    harness.settings = { basemap: "streets" };
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    // when
    const actual = await openFixture();
    // then
    expect(actual.ack).toMatchObject({ gui_applied: true, rendered_version: 1 });
    await waitFor(() => expect(screen.getByText(/일반 배경을 불러오지 못해 오프라인 배경으로 표시합니다/)).not.toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(FakeMap.instances[0].dataSources()).toEqual(["spatial:fixture-layer"]);
  });

  it("고른 배경지도를 기억해 다음 창에서도 쓴다", async () => {
    // given
    const { view } = await openFixture();
    const first = screen.getByRole<HTMLInputElement>("radio", { name: "위성" }).checked;
    await act(async () => { fireEvent.click(screen.getByRole("radio", { name: "오프라인" })); });
    view.unmount();
    // when
    await openFixture();
    // then
    expect(first).toBe(true);
    expect(harness.settings).toEqual({ basemap: "offline" });
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "오프라인" }).checked).toBe(true);
    expect(FakeMap.instances[1].basemapSources()).toEqual([]);
  });

  it("version_conflict는_reload후_사용자_재시도를_요청한다", async () => {
    // given
    await openFixture();
    harness.failNext = "VERSION_CONFLICT";
    fireEvent.click(screen.getByRole("button", { name: "시험 지도" }));
    fireEvent.change(screen.getByLabelText("지도 이름"), { target: { value: "변경" } });
    // when
    await click("확인");
    // then
    expect(harness.requests.slice(-2).map(request => request.operation)).toEqual(["map.update","map.get"]);
    expect(harness.requests.filter(request => request.operation === "map.update")).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toContain("다시 시도");
  });

  it("user_move는_150ms_debounce하며_query_SQL은_재실행하지_않는다", async () => {
    // given
    await openFixture();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const map = FakeMap.instances[0];
    map.bounds = { west: 10, east: 20, south: -10, north: 10 };
    map.emit("moveend", { originalEvent: {} });
    map.bounds = { west: 20, east: 30, south: -5, north: 5 };
    map.emit("moveend", { originalEvent: {} });
    // when
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    // then
    expect(harness.requests.filter(request => request.operation === "map.viewport.set")).toHaveLength(1);
    expect(harness.requests.find(request => request.operation === "map.viewport.set")?.input).toEqual({ viewport: { west: 20, east: 30, south: -5, north: 5, world: false } });
    expect(harness.requests.filter(request => request.operation === "spatial.query_result")).toHaveLength(1);
    expect(harness.requests.some(request => request.operation === "query.execute")).toBe(false);
  });

  it("table_viewport_변경만_새_범위를_조회한다", async () => {
    // given
    const map = structuredClone(mapFixture);
    map.layers[0].source = { kind: "table", table: { database: null, schema: "public", table: "roads" }, column: "g", viewport: { ...WORLD }, source_srid: 4326, srid_filter: 0 };
    harness.map = map;
    harness.page.page = { next_token: "more", has_more: true, resume_mode: "native" };
    await openFixture(map);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    FakeMap.instances[0].bounds = { west: 10, east: 20, south: -5, north: 5 };
    FakeMap.instances[0].emit("moveend", { originalEvent: {} });
    // when
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    // then
    expect(harness.requests.filter(request => request.operation === "spatial.table_query")).toHaveLength(2);
    expect(harness.requests.filter(request => request.operation === "spatial.table_query")[1].input).toMatchObject({ viewport: { west: 10, east: 20, south: -5, north: 5, world: false } });
    expect(harness.map.layers[0].generation).toBe(1);
  });

  it("접근성_label과_host_dialog를_유지한다", async () => {
    // given
    await openFixture();
    // when
    const actual = screen.getByRole("dialog", { name: "공간 지도" });
    // then
    expect(actual.getAttribute("aria-modal")).toBe("true");
    expect(screen.getByRole("region", { name: "지도" })).not.toBeNull();
    expect(screen.getByRole("radiogroup", { name: "배경지도" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: /닫기/ })).toBeNull();
    expect(FakeMap.instances[0].canvas.getAttribute("aria-label")).toContain("방향키");
  });

  it("최신_테이블_행은_사용자의_명시_action과_typed_복합_PK로만_조회한다", async () => {
    // given
    const map = structuredClone(mapFixture);
    map.layers[0].source = { kind: "table", table: { database: null, schema: "public", table: "roads" }, column: "g", viewport: { ...WORLD }, source_srid: 4326, srid_filter: 0 };
    harness.map = map;
    harness.page.row_references[0].identity = { columns: ["tenant","id"], values: ["001",7] };
    await openFixture(map);
    await act(async () => { fireEvent.click(screen.getByRole("option")); });
    // when
    await click("최신 행 조회");
    // then
    expect(harness.requests.filter(request => request.operation === "spatial.feature").map(request => request.input)).toEqual([{ result_id: "display-cache", feature_id: pageFixture.features[0].id }, { table: map.layers[0].source.table, identity: { columns: ["tenant","id"], values: ["001",7] } }]);
    expect(screen.getAllByRole("status").some(status => status.textContent?.includes("처음 불러온 데이터를 그대로"))).toBe(true);
    expect(harness.page.features[0].properties.g).toEqual(pageFixture.features[0].properties.g);
  });

  it("worker_asset_누락은_false_ACK와_명확한_오류를_반환한다", async () => {
    // given
    harness.assets.resolve.mockRejectedValue(new Error("missing asset fixture"));
    render(<HostFixture />);
    await waitFor(() => expect(harness.handler).not.toBeNull());
    // when
    const actual = await applyThroughHost(applyRequest("open"));
    // then
    expect(actual).toMatchObject({ gui_applied: false, rendered_version: null });
    expect(FakeMap.instances).toHaveLength(0);
    expect(screen.getByRole("alert").textContent).toContain("지도에 필요한 파일을 불러오지 못했습니다");
  });

  it("Escape는_host_modal에_전달하고_map_자원을_해제한다", async () => {
    // given
    await openFixture();
    fireEvent.click(screen.getByRole("button", { name: "시험 지도" }));
    fireEvent.keyDown(screen.getByLabelText("지도 이름"), { key: "Escape" });
    const afterEditing = [screen.queryByLabelText("지도 이름"), harness.closeModal.mock.calls.length];
    // when
    fireEvent.keyDown(screen.getByRole("button", { name: "시험 지도" }), { key: "Escape" });
    // then
    expect(afterEditing).toEqual([null, 0]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.closeModal).toHaveBeenCalledTimes(1);
    expect(FakeMap.instances[0].removed).toBe(true);
  });
});

const resultContext = { connectionId: "toolbar-connection", tableName: null, driver: "postgresql-plus", resultId: "query-snapshot", resultSetIndex: 2, resultGeneration: 7 };
function openSlowly() {
  const late = deferred<void>();
  const fallback = vi.mocked(harness.service.call).getMockImplementation()!;
  vi.mocked(harness.service.call).mockImplementation(async request => {
    if (request.operation !== "map.open") return fallback(request);
    void harness.handler!(applyRequest("open", harness.map, 20));
    await late.promise;
    return { ...response(request, null), status: "failed", error: { code: "APPLY_TIMEOUT", message: "fixture", retryable: true, outcome: "applied", details: null } };
  });
  return late;
}

describe("지도 창이 열린 뒤의 도구 모음", () => {
  it("창이 열리면 옵션을 닫고 늦은 시간 초과를 알리지 않는다", async () => {
    // given
    const late = openSlowly();
    render(<><HostFixture /><MapToolbar pluginId="fixture" context={resultContext} /></>);
    await screen.findByRole("button", { name: "공간 지도" });
    await click("지도 열기 옵션");
    await click("지도 열기");
    const whileLoading = [screen.queryByRole("dialog", { name: "지도 열기 옵션" }), screen.queryByRole("dialog", { name: "공간 지도" })?.getAttribute("aria-modal")];
    // when
    await act(async () => { late.resolve(); });
    await loadFixtureCss();
    // then
    expect(whileLoading).toEqual([null, "true"]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "공간 지도" }).disabled).toBe(false);
  });
});

function optionPage(offset: number, count: number, more: boolean) {
  const page = structuredClone(pageFixture);
  page.features = Array.from({ length: count }, (_, index) => ({ ...structuredClone(pageFixture.features[0]), id: `original-snapshot:2:${offset + index}` }));
  page.row_references = page.features.map((feature, index) => ({ feature_id: feature.id, identity: null, snapshot_id: "original-snapshot", row_ordinal: offset + index }));
  page.page = { next_token: more ? "options-next" : null, has_more: more, resume_mode: more ? "materialized" : "none" };
  return page;
}
function mockOptionPages() {
  const pages = [optionPage(0, 500, true), optionPage(500, 500, false)];
  const fallback = vi.mocked(harness.service.call).getMockImplementation()!;
  vi.mocked(harness.service.call).mockImplementation(async request => {
    if (request.operation !== "spatial.query_result") return fallback(request);
    harness.requests.push(structuredClone(request));
    const page = pages[object(request.input).next_token ? 1 : 0];
    return { ...response(request, structuredClone(page), "display-cache"), page: page.page };
  });
}
const optionIds = () => screen.getAllByRole("option").map(option => option.getAttribute("data-feature-id"));
const list = () => screen.getByRole("listbox", { name: "쿼리 결과 행 목록" });

describe("행 목록", () => {
  it("일부 행만 그리면서 키보드로 마지막 원본 식별자까지 선택한다", async () => {
    // given
    mockOptionPages();
    await openFixture();
    const first = optionIds();
    fireEvent.keyDown(list(), { key: "End" });
    // when
    await act(async () => { fireEvent.keyDown(list(), { key: "Enter" }); });
    // then
    expect(first[0]).toBe("original-snapshot:2:0");
    expect(first.length).toBeLessThan(40);
    expect(optionIds().at(-1)).toBe("original-snapshot:2:499");
    expect(optionIds().length).toBeLessThan(40);
    expect(screen.getAllByRole("option").at(-1)?.getAttribute("aria-setsize")).toBe("500");
    expect(harness.requests.find(request => request.operation === "map.selection.set")?.input).toEqual({ feature_refs: [{ layer_id: "fixture-layer", feature_id: "original-snapshot:2:499" }] });
    expect(harness.requests.filter(request => request.operation === "spatial.query_result")).toHaveLength(1);
    expect(FakeMap.instances[0].sources.get("spatial:fixture-layer")?.data).toMatchObject({ features: expect.arrayContaining([{ type: "Feature", id: "original-snapshot:2:499:499", geometry: pageFixture.features[0].geometry, properties: { feature_id: "original-snapshot:2:499", layer_id: "fixture-layer" } }]) });
  });

  it("더 보기는 보던 위치를 유지하고 source 변경은 처음으로 돌아간다", async () => {
    // given
    mockOptionPages();
    await openFixture();
    fireEvent.keyDown(list(), { key: "End" });
    const before = optionIds();
    await click("더 보기");
    const retained = optionIds();
    const total = screen.getAllByRole("option")[0].getAttribute("aria-setsize");
    const changed = structuredClone(harness.map);
    changed.version++;
    changed.layers[0].source = { kind: "query_result", result_id: "original-snapshot", result_set_index: 2, column_index: 5, skip_invalid: false, longitude_mode: "preserve" };
    // when
    await applyThroughHost(applyRequest("update", changed, 20));
    // then
    expect(retained).toEqual(expect.arrayContaining(before));
    expect(total).toBe("1000");
    expect(optionIds()[0]).toBe("original-snapshot:2:0");
    expect(harness.requests.filter(request => request.operation === "spatial.query_result")).toHaveLength(3);
    expect(harness.requests.some(request => request.operation === "query.execute")).toBe(false);
  });
});
