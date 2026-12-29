import type { SlotComponentProps, UsePluginServiceReturn } from "@tabularis/plugin-api";
import { isSpatialValue } from "../attributes";
import { SpatialUiError, WORLD, object, safeInteger, type LayerSource, type SpatialColumn } from "../models";
import { layerStyle } from "../palette";
import { automaticMapName } from "../map-names";
import { presentMap } from "../present-map";
import { call, mapResponse } from "../service";

export type SourceMode = "query_result" | "table";
export type SourceContext = SlotComponentProps["context"];
export interface ColumnChoice extends SpatialColumn { sampleSrid: number | null }
export interface OpenOptions { sourceSrid: string; sridFilter: string; longitudeMode: "preserve" | "shortest"; skipInvalid: boolean; targetMap: string }

const MAX_SRID = 999_999;
export const DEFAULT_OPTIONS: OpenOptions = { sourceSrid: "", sridFilter: "", longitudeMode: "preserve", skipInvalid: true, targetMap: "" };

function isSpatialColumn(value: unknown): value is SpatialColumn {
  const column = value as SpatialColumn | null;
  return Boolean(column && typeof column === "object" && column.name && safeInteger(column.column_index) && ["geometry", "geography"].includes(column.native_type ?? ""));
}

function sampleSrid(rows: unknown, columnIndex: number): number | null {
  const row = Array.isArray(rows) ? rows[0] : null;
  const value: unknown = Array.isArray(row) ? row[columnIndex] : null;
  return isSpatialValue(value) ? value.srid ?? 0 : null;
}

function tableRef(context: SourceContext) {
  if (!context.tableName) throw new SpatialUiError("INVALID_ARGUMENT", "지도에 표시할 테이블을 확인할 수 없습니다.");
  return { database: null, schema: context.schema ?? null, table: context.tableName };
}

export async function loadColumns(service: UsePluginServiceReturn, context: SourceContext, mode: SourceMode, signal: AbortSignal): Promise<ColumnChoice[]> {
  const scope = { connection_id: context.connectionId ?? "" };
  const response = mode === "table"
    ? await call(service, "spatial.columns", { table: tableRef(context) }, scope, signal)
    : await call(service, "result.get", { result_id: context.resultId!, result_set_index: context.resultSetIndex!, offset: 0, limit: 1 }, scope, signal);
  const { columns, rows } = object(response.data);
  if (!Array.isArray(columns)) throw new SpatialUiError("INVALID_ARGUMENT", "공간 열 정보를 읽지 못했습니다.");
  return columns.filter(isSpatialColumn).map(column => ({ ...column, sampleSrid: sampleSrid(rows, column.column_index) }));
}

export function needsSrid(mode: SourceMode, column: ColumnChoice): boolean {
  if (mode === "table") return column.srid_status !== "known";
  return column.srid == null && column.native_type === "geometry" && column.sampleSrid === 0;
}

function parseSrid(value: string, minimum: 0 | 1): number | undefined {
  if (!value.trim()) return undefined;
  const srid = Number(value);
  if (!safeInteger(srid) || srid < minimum || srid > MAX_SRID) throw new SpatialUiError("INVALID_ARGUMENT", `SRID는 ${minimum}부터 ${MAX_SRID} 사이의 정수로 입력해 주세요.`);
  return srid;
}

export function buildSource(mode: SourceMode, context: SourceContext, column: ColumnChoice, options: OpenOptions): LayerSource {
  const source_srid = parseSrid(options.sourceSrid, 1);
  const srid_filter = mode === "table" ? parseSrid(options.sridFilter, 0) : undefined;
  if (column.srid != null && source_srid != null && source_srid !== column.srid) throw new SpatialUiError("INVALID_ARGUMENT", `이 열의 좌표계는 이미 SRID ${column.srid}입니다. 입력한 좌표계를 지워 주세요.`);
  if (column.srid != null && srid_filter != null && srid_filter !== column.srid) throw new SpatialUiError("INVALID_ARGUMENT", `이 열의 좌표계는 이미 SRID ${column.srid}입니다. 표시할 행의 SRID를 지워 주세요.`);
  if (mode === "table" && column.srid_status !== "known" && (source_srid == null || srid_filter == null)) throw new SpatialUiError("SRID_REQUIRED", "좌표계(SRID)를 선택해 주세요. 이 테이블에는 좌표계가 지정되어 있지 않습니다.");
  if (needsSrid(mode, column) && source_srid == null) throw new SpatialUiError("SRID_REQUIRED", "좌표계(SRID)를 선택해 주세요. 이 결과에는 좌표계가 지정되어 있지 않습니다.");
  const display = { ...(source_srid == null ? {} : { source_srid }), longitude_mode: options.longitudeMode, skip_invalid: options.skipInvalid };
  return mode === "query_result"
    ? { kind: "query_result", result_id: context.resultId!, result_set_index: context.resultSetIndex!, column_index: column.column_index, ...display }
    : { kind: "table", table: tableRef(context), column: column.name, viewport: { ...WORLD }, ...(srid_filter == null ? {} : { srid_filter }), ...display };
}

export async function openMap(service: UsePluginServiceReturn, context: SourceContext, guiInstanceId: string, source: LayerSource, targetMap: string, signal: AbortSignal, onTarget: (mapId: string) => void): Promise<void> {
  const target = targetMap
    ? mapResponse(await call(service, "map.get", {}, { map_id: targetMap }, signal))
    : mapResponse(await call(service, "map.create", { name: automaticMapName(context.tableName, new Date()) }, {}, signal));
  const added = mapResponse(await call(service, "map.layer.add", { source, style: layerStyle(target.layers.length) }, { connection_id: context.connectionId ?? "", map_id: target.map_id, expected_version: target.version }, signal));
  onTarget(added.map_id);
  await presentMap(service, guiInstanceId, added.map_id);
}
