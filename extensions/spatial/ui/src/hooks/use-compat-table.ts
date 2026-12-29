import { usePluginConnection, usePluginQuery } from "@tabularis/plugin-api";
import { useEffect, useRef, useState } from "react";
import { buildPostgisSchemaQuery, buildSpatialColumnsQuery, buildTableQuery, parsePostgisSchema, parseSpatialColumns, parseTableRows, type CompatSpatialColumn } from "../compat-query";
import { describeFailure, type FailureInfo } from "../messages";
import { SpatialUiError, type Feature } from "../models";

export interface CompatTarget { schema: string; table: string; connectionId: string }
interface Catalog extends CompatTarget { extensionSchema: string }
type GuardedQuery = (sql: string, id: number) => Promise<{ rows: unknown[][]; truncated: boolean }>;

const MAX_SRID = 999_999;
const NO_FEATURES: Feature[] = [];
const WRONG_CONNECTION: FailureInfo = { text: "이 테이블을 연 연결이 현재 활성 연결과 다릅니다. 테이블을 연 연결을 활성화해 주세요.", code: null };

function lacksSrid(column: CompatSpatialColumn): boolean { return column.srid === null || column.srid === 0; }

function useGuardedQuery({ schema, table, connectionId }: CompatTarget) {
  const query = usePluginQuery();
  const active = usePluginConnection();
  const requestId = useRef(0);
  const alive = useRef(false);
  const latest = useRef({ activeId: active.connectionId, connectionId, schema, table, execute: query.executeQuery });
  latest.current = { activeId: active.connectionId, connectionId, schema, table, execute: query.executeQuery };
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; requestId.current++; };
  }, []);
  const current = (id: number): boolean => alive.current && requestId.current === id && latest.current.activeId === connectionId
    && latest.current.connectionId === connectionId && latest.current.schema === schema && latest.current.table === table;
  const guardedQuery: GuardedQuery = async (sql, id) => {
    if (!current(id)) throw new DOMException("The active connection changed.", "AbortError");
    const result = await latest.current.execute(sql) as { rows: unknown[][]; truncated?: boolean; pagination?: { has_more?: boolean } };
    if (!current(id)) throw new DOMException("The active connection changed.", "AbortError");
    if (!result || !Array.isArray(result.rows)) throw new SpatialUiError("INVALID_ARGUMENT", "PostgreSQL 조회 결과를 읽지 못했습니다.");
    return { rows: result.rows, truncated: result.truncated === true || result.pagination?.has_more === true };
  };
  const invalidate = (id: number) => { if (requestId.current === id) requestId.current++; };
  return { activeId: active.connectionId, begin: () => ++requestId.current, current, guardedQuery, invalidate };
}

export function useCompatTable(target: CompatTarget) {
  const { schema, table, connectionId } = target;
  const { activeId, begin, current, guardedQuery, invalidate } = useGuardedQuery(target);
  const [columns, setColumns] = useState<CompatSpatialColumn[]>([]);
  const [selectedName, setSelectedName] = useState("");
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [sridDraft, setSridDraft] = useState("");
  const [appliedSrid, setAppliedSrid] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const [features, setFeatures] = useState<Feature[]>(NO_FEATURES);
  const [srids, setSrids] = useState<number[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [failure, setFailure] = useState<FailureInfo | null>(null);
  const clearRows = () => { setFeatures(NO_FEATURES); setLoaded(false); setTruncated(false); setLoading(false); setFailure(null); };

  useEffect(() => {
    const id = begin();
    clearRows();
    setColumns([]);
    setSelectedName("");
    setCatalog(null);
    setSridDraft("");
    setAppliedSrid(null);
    setRevision(0);
    if (activeId !== connectionId) { setFailure(WRONG_CONNECTION); return () => invalidate(id); }
    setLoading(true);
    void (async () => {
      const extensionSchema = parsePostgisSchema((await guardedQuery(buildPostgisSchemaQuery(), id)).rows);
      const { rows } = await guardedQuery(buildSpatialColumnsQuery(schema, table, extensionSchema), id);
      const found = parseSpatialColumns(rows);
      setColumns(found);
      setSelectedName(found[0]?.name ?? "");
      setCatalog({ connectionId, schema, table, extensionSchema });
      if (!found.length) setFailure({ text: "선택한 테이블에 지도에 표시할 수 있는 공간 열이 없습니다.", code: null });
    })().catch(error => { if (current(id)) setFailure(describeFailure(error)); }).finally(() => { if (current(id)) setLoading(false); });
    return () => invalidate(id);
  }, [activeId, connectionId, schema, table]);

  const ownsCatalog = catalog?.connectionId === connectionId && catalog.schema === schema && catalog.table === table && activeId === connectionId;
  const column = ownsCatalog ? columns.find(value => value.name === selectedName) ?? null : null;
  const needsSrid = Boolean(column && lacksSrid(column) && appliedSrid === null);

  useEffect(() => {
    if (!column || !catalog) return;
    const id = begin();
    clearRows();
    if (lacksSrid(column) && appliedSrid === null) return () => invalidate(id);
    setLoading(true);
    const sql = buildTableQuery({ schema, table, column: column.name, extensionSchema: catalog.extensionSchema, ...(appliedSrid === null ? {} : { sourceSrid: appliedSrid }) });
    void guardedQuery(sql, id).then(({ rows, truncated: hostTruncated }) => {
      const page = parseTableRows(rows, appliedSrid ?? undefined);
      setFeatures(page.features);
      setSrids(page.srids);
      setTruncated(page.truncated || hostTruncated);
      setLoaded(true);
    }).catch(error => { if (current(id)) setFailure(describeFailure(error)); }).finally(() => { if (current(id)) setLoading(false); });
    return () => invalidate(id);
  }, [appliedSrid, catalog, connectionId, revision, schema, column, table]);

  const run = () => {
    if (!column) return;
    const input = sridDraft.trim();
    const srid = input ? Number(input) : null;
    if (srid !== null && (!Number.isSafeInteger(srid) || srid < 1 || srid > MAX_SRID)) { setFailure({ text: `SRID는 1부터 ${MAX_SRID} 사이의 정수로 입력해 주세요.`, code: null }); return; }
    if (lacksSrid(column) && srid === null) { setFailure({ text: "좌표계(SRID)를 먼저 선택해 주세요.", code: null }); return; }
    setFailure(null);
    setAppliedSrid(srid);
    setRevision(value => value + 1);
  };
  const selectColumn = (name: string) => { setSelectedName(name); setSridDraft(""); setAppliedSrid(null); setRevision(0); };
  return { columns: ownsCatalog ? columns : [], column, needsSrid, sridDraft, setSridDraft, features, srids, loaded, loading, truncated, failure, run, selectColumn };
}
