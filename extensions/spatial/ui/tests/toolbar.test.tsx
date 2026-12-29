import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MapToolbar } from "../src/MapToolbar";
import { capabilities, harness, resetHarness, response } from "./fixtures";
import { validateRequest } from "./schema";

vi.mock("@tabularis/plugin-api", async () => (await import("./fixtures")).pluginApi());
beforeEach(resetHarness);
afterEach(cleanup);
const context = { connectionId: "toolbar-connection", tableName: "roads", schema: "public", driver: "postgresql-plus", resultId: "query-snapshot", resultSetIndex: 2, resultGeneration: 7 };
const mapButton = () => screen.findByRole("button", { name: "공간 지도" });
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
const operations = () => harness.requests.map(request => request.operation);
async function openOptions() {
  render(<MapToolbar pluginId="fixture" context={context} />);
  await mapButton();
  await click("지도 열기 옵션");
}
function replyColumns(columns: unknown[], rows: unknown[][]) {
  const fallback = vi.mocked(harness.service.call).getMockImplementation()!;
  vi.mocked(harness.service.call).mockImplementation(async request => {
    if (request.operation !== "result.get") return fallback(request);
    harness.requests.push(structuredClone(request));
    return response(request, { kind: "tabular", columns, rows });
  });
}

function rejectOpen() {
  const fallback = vi.mocked(harness.service.call).getMockImplementation()!;
  vi.mocked(harness.service.call).mockImplementation(async request => request.operation === "map.open"
    ? { ...response(request, null), status: "failed", error: { code: "APPLY_TIMEOUT", message: "fixture", retryable: true, outcome: "applied", details: null } }
    : fallback(request));
}

describe("MapToolbar common service", () => {
  it("버튼 한 번으로 첫 공간 열의 결과를 새 지도로 연다", async () => {
    // given
    render(<MapToolbar pluginId="fixture" context={context} />);
    await mapButton();
    // when
    await click("공간 지도");
    // then
    expect(operations()).toEqual(["result.get","map.create","map.layer.add","map.open"]);
    expect(harness.requests[2].input).toMatchObject({ source: { kind: "query_result", result_id: "query-snapshot", result_set_index: 2, column_index: 4, skip_invalid: true } });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("공간 열이 없는 결과에는 버튼을 표시하지 않는다", async () => {
    // given
    replyColumns([{ name: "id", column_index: 0, native_type: null }], [[1]]);
    // when
    const { container } = render(<MapToolbar pluginId="fixture" context={context} />);
    await waitFor(() => expect(operations()).toEqual(["result.get"]));
    await act(async () => {});
    // then
    expect(container.childElementCount).toBe(0);
  });

  it("snapshot_set와_duplicate_column_index로_지도를_만든다", async () => {
    // given
    await openOptions();
    fireEvent.click(screen.getByRole("radio", { name: /6번째 열/ }));
    // when
    await click("지도 열기");
    // then
    expect(operations()).toEqual(["result.get","map.list","map.create","map.layer.add","map.open"]);
    expect(harness.requests[0].input).toMatchObject({ result_id: "query-snapshot", result_set_index: 2, offset: 0, limit: 1 });
    expect(harness.requests[3].input).toMatchObject({ source: { kind: "query_result", result_id: "query-snapshot", result_set_index: 2, column_index: 5, skip_invalid: true } });
    expect(harness.requests.every(request => validateRequest(request).valid)).toBe(true);
    expect(harness.requests.some(request => ["query.execute", "connection.update", "connection.create"].includes(request.operation))).toBe(false);
    expect(harness.openModal).not.toHaveBeenCalled();
  });

  it("all_NULL_공간_열도_metadata로_선택할_수_있다", async () => {
    // given
    await openOptions();
    const column = screen.getByRole<HTMLInputElement>("radio", { name: /6번째 열, 경위도/ });
    // when
    fireEvent.click(column);
    // then
    expect(column.checked).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "지도 열기" }).disabled).toBe(false);
  });

  it("지도를 지원하지 않는 연결에는 버튼도 요청도 없다", async () => {
    // given
    vi.mocked(harness.service.capabilities).mockResolvedValue({ ...capabilities, spatial_v1: false });
    // when
    const { container } = render(<MapToolbar pluginId="fixture" context={context} />);
    await act(async () => {});
    // then
    expect(harness.service.capabilities).toHaveBeenCalledTimes(1);
    expect(container.childElementCount).toBe(0);
    expect(harness.requests).toHaveLength(0);
  });

  it("GUI_instance가_없으면_modal_우회나_map_create를_하지_않는다", async () => {
    // given
    vi.mocked(harness.service.capabilities).mockResolvedValue({ ...capabilities, gui_instance_id: undefined });
    render(<MapToolbar pluginId="fixture" context={context} />);
    await mapButton();
    // when
    await click("공간 지도");
    // then
    expect(screen.getByRole("alert").getAttribute("title")).toBe("GUI_UNAVAILABLE");
    expect(screen.getByRole("alert").textContent).toContain("앱 창을 찾지 못했습니다");
    expect(operations()).toEqual(["result.get"]);
    expect(harness.openModal).not.toHaveBeenCalled();
  });

  it("mixed_table은_source_srid와_filter를_명시해야_한다", async () => {
    // given
    await openOptions();
    await act(async () => { fireEvent.click(screen.getByRole("radio", { name: /roads에서 새로 조회/ })); });
    // when
    await click("지도 열기");
    // then
    expect(screen.getByRole("alert").getAttribute("title")).toBe("SRID_REQUIRED");
    expect(operations()).not.toContain("map.create");
  });

  it("명시_table_source는_원본_filter와_world_viewport를_보낸다", async () => {
    // given
    await openOptions();
    await act(async () => { fireEvent.click(screen.getByRole("radio", { name: /roads에서 새로 조회/ })); });
    fireEvent.change(screen.getByLabelText("좌표계(SRID)"), { target: { value: "4326" } });
    fireEvent.change(screen.getByLabelText("표시할 행의 SRID"), { target: { value: "0" } });
    // when
    await click("지도 열기");
    // then
    expect(harness.requests.find(request => request.operation === "map.layer.add")?.input).toMatchObject({ source: { kind: "table", source_srid: 4326, srid_filter: 0, viewport: { world: true, south: -90, north: 90 } } });
    expect(operations()).not.toContain("query.execute");
  });

  it("알려진_srid와_충돌하는_override는_생성하지_않는다", async () => {
    // given
    await openOptions();
    fireEvent.change(screen.getByLabelText("좌표계(SRID)"), { target: { value: "3857" } });
    // when
    await click("지도 열기");
    // then
    expect(screen.getByRole("alert").textContent).toContain("이미 SRID 4326");
    expect(operations()).not.toContain("map.create");
  });

  it.each(["적용 거부 응답", "시간 초과 오류"])("창이 열리지 않으면 실패를 알린다: %s", async reason => {
    // given
    harness.openGuiApplied = false;
    if (reason === "시간 초과 오류") rejectOpen();
    render(<MapToolbar pluginId="fixture" context={context} />);
    await mapButton();
    // when
    await click("공간 지도");
    // then
    expect(screen.getByRole("alert").getAttribute("title")).toContain("APPLY_TIMEOUT");
    expect(harness.openModal).not.toHaveBeenCalled();
  });

  it("기존_지도에_추가할_때는_새_map_create를_하지_않는다", async () => {
    // given
    await openOptions();
    fireEvent.click(screen.getByRole("radio", { name: /시험 지도/ }));
    // when
    await click("지도 열기");
    // then
    expect(operations()).toEqual(["result.get","map.list","map.get","map.layer.add","map.open"]);
    expect(harness.requests[3]).toMatchObject({ connection_id: "toolbar-connection", map_id: "fixture-map", expected_version: 1 });
    expect(harness.map.layers).toHaveLength(2);
    expect(harness.requests.every(request => validateRequest(request).valid)).toBe(true);
  });

  it.each([
    ["snapshot_index_누락", { ...context, resultSetIndex: undefined }],
    ["결과가 없는 테이블 도구 모음", { ...context, resultId: undefined, resultSetIndex: undefined }],
  ])("%s은_table로_자동_대체하지_않는다", async (_label, missing) => {
    // given
    // when
    const { container } = render(<MapToolbar pluginId="fixture" context={missing} />);
    await act(async () => {});
    // then
    expect(container.childElementCount).toBe(0);
    expect(harness.requests).toHaveLength(0);
    expect(harness.service.capabilities).not.toHaveBeenCalled();
  });
});
