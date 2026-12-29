import type { Feature, Json, LayerSource, RowReference } from "./models";

export interface Attribute { name: string; value: Json }
export interface SpatialValue { kind: "spatial"; native_type: string; srid: number | null; dimensions: string | null; encoding: string; value: string; is_empty?: boolean }

const NAME_LIKE = /(^|[_\s])(name|title|label)([_\s]|$)|name$|이름|명칭|제목/i;
const KEY_LIKE = /^(id|gid|fid|pk|key|code|uuid)$/i;
const TEXT_LIMIT = 300;

function record(value: unknown): Record<string, Json> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, Json> : null;
}

export function isSpatialValue(value: unknown): value is SpatialValue {
  const input = record(value);
  return input?.kind === "spatial" && typeof input.value === "string" && typeof input.encoding === "string";
}

export type MissingGeometry = "null" | "empty" | "unknown";

export function missingGeometry(feature: Feature, source: LayerSource): MissingGeometry {
  const { columns } = feature.properties;
  const column = source.kind === "query_result" && Array.isArray(columns) ? columns.map(record).find(value => value?.index === source.column_index) : undefined;
  const attributes = attributesOf(feature.properties);
  const value = column ? column.value : source.kind === "table" ? attributes.find(attribute => attribute.name === source.column)?.value : undefined;
  if (value === null) return "null";
  return isSpatialValue(value) || attributes.some(attribute => isSpatialValue(attribute.value) && attribute.value.is_empty) ? "empty" : "unknown";
}

function namedColumns(value: Json | undefined): Attribute[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const columns = value.map(record);
  if (!columns.every(column => column && typeof column.name === "string" && typeof column.index === "number" && "value" in column)) return null;
  return columns.map(column => ({ name: column!.name as string, value: column!.value }));
}

export function attributesOf(properties: unknown): Attribute[] {
  const input = record(properties);
  if (!input) return [];
  const names = Object.keys(input);
  return (names.length === 1 && namedColumns(input.columns)) || names.map(name => ({ name, value: input[name] }));
}

export function rowAttributes(data: unknown): Attribute[] | null {
  const input = record(data);
  const row = record(input?.row) ?? record(input?.original_row);
  return row ? attributesOf(row) : null;
}

export function plainAttributes(attributes: readonly Attribute[]): Attribute[] {
  return attributes.filter(attribute => !isSpatialValue(attribute.value));
}

export function valueText(value: Json): string {
  if (value === null) return "NULL";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

export function shortText(value: Json, limit = TEXT_LIMIT): string {
  const text = valueText(value);
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function isLabel(attribute: Attribute): boolean {
  return attribute.value !== null && typeof attribute.value !== "object" && String(attribute.value).trim() !== "";
}

function titleAttribute(attributes: readonly Attribute[]): Attribute | undefined {
  return attributes.find(attribute => NAME_LIKE.test(attribute.name) && isLabel(attribute));
}

export function featureTitle(feature: Feature, reference: RowReference | undefined, position: number): string {
  const attributes = plainAttributes(attributesOf(feature.properties));
  const title = titleAttribute(attributes);
  if (title) return shortText(title.value, 80);
  const identity = reference?.identity;
  if (identity?.columns.length) return identity.columns.map((column, index) => `${column} ${shortText(identity.values[index], 40)}`).join(", ");
  const key = attributes.find(attribute => KEY_LIKE.test(attribute.name) && isLabel(attribute));
  return key ? `${key.name} ${shortText(key.value, 40)}` : `${(reference?.row_ordinal ?? position) + 1}번째 행`;
}

export function featureHint(feature: Feature): string | null {
  const attributes = plainAttributes(attributesOf(feature.properties));
  if (titleAttribute(attributes)) return null;
  const hint = attributes.find(attribute => typeof attribute.value === "string" && isLabel(attribute) && !KEY_LIKE.test(attribute.name));
  return hint ? shortText(hint.value, 60) : null;
}

export function previewAttributes(feature: Feature, count = 3): Attribute[] {
  const attributes = plainAttributes(attributesOf(feature.properties));
  const title = titleAttribute(attributes);
  return attributes.filter(attribute => attribute !== title && isLabel(attribute)).slice(0, count);
}

export function searchText(feature: Feature): string {
  return plainAttributes(attributesOf(feature.properties)).map(attribute => valueText(attribute.value)).join("\n").toLowerCase();
}

export function attributesAsText(attributes: readonly Attribute[]): string {
  return attributes.map(attribute => `${attribute.name}\t${isSpatialValue(attribute.value) ? attribute.value.value : valueText(attribute.value)}`).join("\n");
}
