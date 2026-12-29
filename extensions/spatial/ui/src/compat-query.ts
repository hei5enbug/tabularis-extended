import { PAGE_LIMIT, SpatialUiError, countGeometry, type Feature, type Geometry, type Json } from "./models";

export interface CompatSpatialColumn {
  name: string;
  type: "geometry" | "geography";
  srid: number | null;
  dimensions: number | null;
}

export interface CompatTableQuery {
  schema: string;
  table: string;
  column: string;
  extensionSchema: string;
  sourceSrid?: number;
}

export interface CompatFeaturePage {
  features: Feature[];
  srids: number[];
  coordinates: number;
  bytes: number;
  truncated: boolean;
}

export function sqlLiteral(value: string): string {
  if (value.includes("\0")) throw new SpatialUiError("INVALID_ARGUMENT", "테이블이나 스키마 이름에 사용할 수 없는 문자가 있습니다.");
  return `'${value.replaceAll("'", "''")}'`;
}

export function sqlIdentifier(value: string): string {
  if (!value || value.includes("\0")) throw new SpatialUiError("INVALID_ARGUMENT", "테이블이나 스키마 이름이 올바르지 않습니다.");
  return `"${value.replaceAll('"', '""')}"`;
}

export function buildPostgisSchemaQuery(): string {
  return "SELECT n.nspname AS extension_schema FROM pg_catalog.pg_extension AS e JOIN pg_catalog.pg_namespace AS n ON n.oid = e.extnamespace WHERE e.extname = 'postgis'";
}

export function parsePostgisSchema(rows: unknown[][]): string {
  if (rows.length === 0) throw new SpatialUiError("INVALID_ARGUMENT", "현재 데이터베이스에 PostGIS 확장이 설치되어 있지 않습니다.");
  const row = rows[0];
  if (rows.length !== 1 || !Array.isArray(row) || row.length !== 1 || typeof row[0] !== "string" || !row[0] || row[0].includes("\0")) {
    throw new SpatialUiError("INVALID_ARGUMENT", "PostGIS 확장의 스키마를 확인할 수 없습니다. 유효한 스키마 하나가 필요합니다.");
  }
  return row[0];
}

export function buildSpatialColumnsQuery(schema: string, table: string, extensionSchema: string): string {
  const schemaValue = sqlLiteral(schema);
  const tableValue = sqlLiteral(table);
  const namespace = sqlIdentifier(extensionSchema);
  return `SELECT f_geometry_column AS column_name, 'geometry' AS spatial_type, srid, coord_dimension FROM ${namespace}.geometry_columns WHERE f_table_schema = ${schemaValue} AND f_table_name = ${tableValue} UNION ALL SELECT f_geography_column AS column_name, 'geography' AS spatial_type, srid, coord_dimension FROM ${namespace}.geography_columns WHERE f_table_schema = ${schemaValue} AND f_table_name = ${tableValue}`;
}

export function parseSpatialColumns(rows: unknown[][]): CompatSpatialColumn[] {
  const columns: CompatSpatialColumn[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 4 || typeof row[0] !== "string" || !row[0] || (row[1] !== "geometry" && row[1] !== "geography")) continue;
    const sridValue = row[2] == null ? null : Number(row[2]);
    const dimensionsValue = row[3] == null ? null : Number(row[3]);
    columns.push({
      name: row[0],
      type: row[1],
      srid: sridValue !== null && Number.isSafeInteger(sridValue) && sridValue >= 0 ? sridValue : null,
      dimensions: dimensionsValue !== null && Number.isSafeInteger(dimensionsValue) && dimensionsValue > 0 ? dimensionsValue : null,
    });
  }
  return columns;
}

export function buildTableQuery(input: CompatTableQuery): string {
  if (input.sourceSrid !== undefined && (!Number.isSafeInteger(input.sourceSrid) || input.sourceSrid < 1 || input.sourceSrid > 999_999)) {
    throw new SpatialUiError("INVALID_ARGUMENT", "SRID는 1부터 999999 사이의 정수여야 합니다.");
  }
  const table = `${sqlIdentifier(input.schema)}.${sqlIdentifier(input.table)}`;
  const namespace = sqlIdentifier(input.extensionSchema);
  const column = `"t".${sqlIdentifier(input.column)}::${namespace}.geometry`;
  const sourceGeometry = input.sourceSrid === undefined
    ? column
    : `(CASE WHEN ${namespace}.st_srid(${column}) = 0 THEN ${namespace}.st_setsrid(${column}, ${input.sourceSrid}) ELSE ${column} END)`;
  const emptyGeometry = `${namespace}.st_force2d(${sourceGeometry})`;
  const noSourceSridZero = input.sourceSrid === undefined ? `WHEN ${namespace}.st_srid(${column}) = 0 THEN NULL ` : "";
  return `SELECT CASE ${noSourceSridZero}WHEN ${namespace}.st_isempty(${emptyGeometry}) THEN NULL ELSE ${namespace}.st_asgeojson(${namespace}.st_transform(${emptyGeometry}, 4326), 9, 0) END AS "__geojson", ${namespace}.st_srid(${column}) AS "__source_srid", to_jsonb("t") - ${sqlLiteral(input.column)} AS "__properties" FROM ${table} AS "t" WHERE "t".${sqlIdentifier(input.column)} IS NOT NULL LIMIT ${PAGE_LIMIT.features + 1}`;
}

function parseGeometry(value: unknown): Geometry | null {
  if (value == null) return null;
  let parsed: unknown = value;
  if (typeof value === "string") {
    try { parsed = JSON.parse(value); }
    catch { throw new SpatialUiError("INVALID_GEOMETRY", "데이터베이스에서 받은 도형을 읽지 못했습니다."); }
  }
  countGeometry(parsed);
  return parsed as Geometry;
}

function parseProperties(value: unknown): Record<string, Json> {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try { parsed = JSON.parse(value); }
    catch { throw new SpatialUiError("INVALID_ARGUMENT", "데이터베이스에서 받은 속성을 읽지 못했습니다."); }
  }
  if (parsed == null) return {};
  if (typeof parsed !== "object" || Array.isArray(parsed)) throw new SpatialUiError("INVALID_ARGUMENT", "데이터베이스에서 받은 속성 형식이 올바르지 않습니다.");
  return parsed as Record<string, Json>;
}

export function parseTableRows(rows: unknown[][], sourceSrid?: number): CompatFeaturePage {
  if (sourceSrid !== undefined && (!Number.isSafeInteger(sourceSrid) || sourceSrid < 1 || sourceSrid > 999_999)) {
    throw new SpatialUiError("INVALID_ARGUMENT", "SRID는 1부터 999999 사이의 정수여야 합니다.");
  }
  const features: Feature[] = [];
  const srids: number[] = [];
  let coordinates = 0;
  let truncated = rows.length > PAGE_LIMIT.features;
  const encoder = new TextEncoder();
  const collectionPrefix = encoder.encode('{"type":"FeatureCollection","features":[').byteLength;
  const collectionSuffix = encoder.encode("]}").byteLength;
  let bytes = collectionPrefix;
  for (const [index, row] of rows.slice(0, PAGE_LIMIT.features).entries()) {
    if (!Array.isArray(row) || row.length < 3) throw new SpatialUiError("INVALID_ARGUMENT", "데이터베이스에서 받은 행을 읽지 못했습니다.");
    const rowSrid = Number(row[1]);
    if (!Number.isSafeInteger(rowSrid) || rowSrid < 0) throw new SpatialUiError("INVALID_ARGUMENT", "행의 좌표계(SRID)를 확인할 수 없습니다.");
    if (rowSrid === 0 && sourceSrid === undefined) throw new SpatialUiError("SRID_REQUIRED", "좌표계(SRID)가 없는 행이 있습니다. 좌표계를 선택한 뒤 다시 조회해 주세요.");
    const geometry = parseGeometry(row[0]);
    const properties = parseProperties(row[2]);
    const feature: Feature = { type: "Feature", id: `compat:${index + 1}`, geometry, properties };
    const featureCoordinates = geometry ? countGeometry(geometry) : 0;
    const nextCoordinates = coordinates + featureCoordinates;
    const nextBytes = bytes + (features.length ? 1 : 0) + encoder.encode(JSON.stringify(feature)).byteLength;
    if (nextCoordinates > PAGE_LIMIT.coordinates || nextBytes + collectionSuffix > PAGE_LIMIT.bytes) {
      truncated = true;
      break;
    }
    coordinates = nextCoordinates;
    bytes = nextBytes;
    features.push(feature);
    srids.push(rowSrid || sourceSrid || 0);
  }
  bytes += collectionSuffix;
  return { features, srids, coordinates, bytes, truncated };
}
