import { useMemo, useState } from "react";
import { missingGeometry, type MissingGeometry } from "../attributes";
import type { LayerData } from "../data";
import { isFullWorld } from "../geo";
import { limitText } from "../messages";
import type { Feature, Geometry, LayerState, Style } from "../models";
import { resolveStyle, type ResolvedStyle } from "../palette";
import { formatCount, useText } from "../text";
import { IconButton, TextButton } from "./button";
import { FeatureList } from "./FeatureList";
import { LayerProblems } from "./LayerProblems";
import { mainColor, StyleEditor, type GeometryKinds } from "./StyleEditor";

export interface LayerActions {
  setVisible(layer: LayerState, visible: boolean): void;
  setStyle(layer: LayerState, style: Style): Promise<unknown>;
  previewStyle(layer: LayerState, style: ResolvedStyle): void;
  zoomTo(layer: LayerState): void;
  exportLayer(layer: LayerState): void;
  remove(layer: LayerState): void;
  loadMore(layer: LayerState): void;
  select(layer: LayerState, featureId: string): void;
}
interface LayerCardProps { layer: LayerState; index: number; name: string; data: LayerData | undefined; loading: boolean; expanded: boolean; exporting: boolean; loadingMore: boolean; selectedId: string | null; actions: LayerActions }

const MISSING_LABELS: Record<MissingGeometry, string> = { null: "값 없음", empty: "빈 도형", unknown: "좌표 없음" };
const NO_KINDS: GeometryKinds = { point: false, line: false, polygon: false };

function addKind(kinds: GeometryKinds, geometry: Geometry): GeometryKinds {
  if (geometry.type === "GeometryCollection") return geometry.geometries.reduce(addKind, kinds);
  if (geometry.type.endsWith("Point")) return kinds.point ? kinds : { ...kinds, point: true };
  if (geometry.type.endsWith("LineString")) return kinds.line ? kinds : { ...kinds, line: true };
  return kinds.polygon ? kinds : { ...kinds, polygon: true };
}

function geometryKinds(features: readonly Feature[]): GeometryKinds {
  const kinds = features.reduce((found, feature) => feature.geometry ? addKind(found, feature.geometry) : found, NO_KINDS);
  return kinds.point || kinds.line || kinds.polygon ? kinds : { point: true, line: true, polygon: true };
}

function listKey(source: LayerState["source"]): string {
  return JSON.stringify(source.kind === "table" ? { ...source, viewport: null } : source);
}

function PartialNotice({ data, busy, onMore }: { data: LayerData; busy: boolean; onMore(): void }) {
  const text = useText();
  const { page, loadedSource } = data;
  const count = formatCount(page.features.length + page.feature_errors.length);
  if (page.page.has_more) {
    const inView = loadedSource.kind === "table" && !isFullWorld(loadedSource.viewport);
    return <div className="spatial-partial">
      <p>{inView ? text("layer.partialView", "지금 보이는 범위에서 처음 {{count}}행만 표시하고 있습니다.", { count }) : text("layer.partial", "처음 {{count}}행만 표시하고 있습니다.", { count })}</p>
      <TextButton disabled={busy} onClick={onMore}>{text("layer.more", "더 보기")}</TextButton>
    </div>;
  }
  const reasons = page.limits.reasons.filter(reason => reason !== "SKIPPED_FEATURES");
  if (!page.limits.truncated || !reasons.length) return null;
  return <p className="spatial-partial" title={reasons.join(", ")}>{limitText(reasons.includes("LAYER_LIMIT") ? "LAYER_LIMIT" : reasons[0])}</p>;
}

export function LayerCard({ layer, index, name, data, loading, expanded, exporting, loadingMore, selectedId, actions }: LayerCardProps) {
  const text = useText();
  const [listOpen, setListOpen] = useState(expanded);
  const [styleOpen, setStyleOpen] = useState(false);
  const features = data?.page.features;
  const kinds = useMemo(() => geometryKinds(features ?? []), [features]);
  const style = resolveStyle(layer, index);
  const shown = features?.filter(feature => feature.geometry !== null).length ?? 0;
  const missing = !layer.visible ? text("layer.hidden", "숨김") : loading ? text("map.loading", "불러오는 중") : text("layer.failed", "불러오지 못했습니다.");
  const label = (action: string) => `${name} ${action}`;
  return <section className="spatial-layer" aria-label={text("layer.title", "레이어 {{name}}", { name })} data-hidden={!layer.visible || undefined}>
    <div className="spatial-layer-head">
      <span className="spatial-swatch" style={{ background: mainColor(style, kinds) }} aria-hidden="true" />
      <div className="spatial-layer-name"><h3 title={name}>{name}</h3><p>{data && layer.visible ? text("layer.count", "{{count}}개 표시", { count: formatCount(shown) }) : missing}</p></div>
      <IconButton icon={layer.visible ? "eye" : "eyeOff"} label={label(text("layer.visible", "지도에 표시"))} aria-pressed={layer.visible} onClick={() => actions.setVisible(layer, !layer.visible)} />
    </div>
    <div className="spatial-layer-actions">
      <IconButton icon="list" label={label(text("layer.list", "행 목록"))} aria-expanded={listOpen} onClick={() => setListOpen(value => !value)} />
      <IconButton icon="style" label={label(text("layer.style", "스타일"))} aria-expanded={styleOpen} onClick={() => setStyleOpen(value => !value)} />
      <IconButton icon="locate" label={label(text("layer.zoom", "위치로 이동"))} disabled={!shown} onClick={() => actions.zoomTo(layer)} />
      <IconButton icon="download" label={label(text("layer.export", "GeoJSON 내보내기"))} disabled={exporting} onClick={() => actions.exportLayer(layer)} />
      <IconButton icon="trash" label={label(text("layer.remove", "지도에서 빼기"))} onClick={() => actions.remove(layer)} />
    </div>
    {data ? <PartialNotice data={data} busy={loadingMore} onMore={() => actions.loadMore(layer)} /> : null}
    {data ? <LayerProblems page={data.page} source={layer.source} /> : null}
    {styleOpen ? <StyleEditor style={style} kinds={kinds} onPreview={next => actions.previewStyle(layer, next)} onCommit={next => actions.setStyle(layer, next)} /> : null}
    {listOpen && data?.page.features.length ? <FeatureList key={listKey(layer.source)} features={data.page.features} references={data.page.row_references} selectedId={selectedId} label={label(text("layer.list", "행 목록"))} missingLabel={feature => { const kind = missingGeometry(feature, layer.source); return text(`list.${kind}`, MISSING_LABELS[kind]); }} onSelect={featureId => actions.select(layer, featureId)} /> : null}
  </section>;
}
