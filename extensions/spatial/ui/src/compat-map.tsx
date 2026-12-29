import { useMemo, useState } from "react";
import mapLibreCss from "maplibre-gl/dist/maplibre-gl.css?inline";
import { attributesOf, featureTitle, previewAttributes } from "./attributes";
import type { FeatureRef } from "./canvas";
import { sridName } from "./geo";
import { useHostTheme } from "./host";
import { NO_REQUEST, useBasemap } from "./hooks/use-basemap";
import { COMPAT_LAYER, useCompatCanvas } from "./hooks/use-compat-canvas";
import { useCompatTable, type CompatTarget } from "./hooks/use-compat-table";
import type { Feature } from "./models";
import { formatCount, useText } from "./text";
import { Choice, ChoiceGroup } from "./ui/choice";
import { IconButton, TextButton } from "./ui/button";
import { EmptyDetails, FeatureDetails } from "./ui/FeatureDetails";
import { FeatureList } from "./ui/FeatureList";
import { createHoverStore } from "./ui/HoverTooltip";
import { CountSummary, MapHeader } from "./ui/MapHeader";
import { MapStage } from "./ui/MapStage";
import { MapWindow, startsWithPanel } from "./ui/MapWindow";
import { FailureMessage, StageMessage } from "./ui/notices";
import { SridField } from "./ui/SridField";

const NO_REFERENCES: never[] = [];

function saveGeoJson(features: Feature[], table: string): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify({ type: "FeatureCollection", features }, null, 2)], { type: "application/geo+json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${table.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, "_").slice(0, 100) || "spatial-table"}.geojson`;
  link.click();
  URL.revokeObjectURL(url);
}

export function CompatMapModal({ pluginId = "spatial", ...target }: CompatTarget & { pluginId?: string }) {
  return <MapWindow pluginId={pluginId} label={`${target.table} 지도`}><style>{mapLibreCss}</style><CompatMap key={JSON.stringify([target.connectionId, target.schema, target.table])} pluginId={pluginId} {...target} /></MapWindow>;
}

function TableOptions({ table, onReset }: { table: ReturnType<typeof useCompatTable>; onReset(): void }) {
  const text = useText();
  const { columns, column, needsSrid } = table;
  const srid = <><SridField value={table.sridDraft} required={needsSrid} focus={needsSrid} onChange={table.setSridDraft} /><TextButton tone={needsSrid ? "primary" : "soft"} disabled={!column || table.loading} onClick={() => { onReset(); table.run(); }}>{needsSrid ? text("compat.show", "지도에 표시") : text("compat.run", "다시 조회")}</TextButton></>;
  return <section className="spatial-layer" aria-label={text("compat.options", "테이블 조회 옵션")}>
    {columns.length > 1 ? <ChoiceGroup label={text("open.column", "공간 열")}>{columns.map(value => <Choice key={value.name} name="spatial-compat-column" checked={value.name === column?.name} disabled={table.loading} onSelect={() => { onReset(); table.selectColumn(value.name); }}>{value.name}<small>{value.type === "geography" && !value.srid ? "경위도" : sridName(value.srid)}</small></Choice>)}</ChoiceGroup> : null}
    {needsSrid ? srid : <details className="spatial-advanced"><summary>{text("compat.srid", "좌표계 다시 지정")}</summary>{srid}</details>}
    <p className="spatial-hint">{text("compat.limits", "테이블을 새로 조회해 최대 1,000행까지 표시합니다. 원본 데이터는 바꾸지 않습니다.")}</p>
  </section>;
}

function CompatMap({ pluginId, ...target }: CompatTarget & { pluginId: string }) {
  const text = useText();
  const { canvas: colors } = useHostTheme();
  const table = useCompatTable(target);
  const { features, loaded, loading } = table;
  const [picked, setPicked] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(startsWithPanel);
  const [bareBackdrop, setBareBackdrop] = useState(false);
  const [copyFailure, setCopyFailure] = useState(false);
  const hover = useMemo(createHoverStore, []);
  const position = picked ? features.findIndex(feature => feature.id === picked) : -1;
  const selected = features[position] ?? null;
  const view = useCompatCanvas({ features, selected: selected?.id ?? null, colors, onPick: ref => setPicked(ref?.feature_id ?? null), onHover: hover.set, onBareBackdrop: setBareBackdrop });
  const basemap = useBasemap(view.basemap, pluginId, NO_REQUEST);
  const describe = (ref: FeatureRef) => {
    const index = features.findIndex(feature => ref.layer_id === COMPAT_LAYER && feature.id === ref.feature_id);
    return index < 0 ? null : { title: featureTitle(features[index], undefined, index), attributes: previewAttributes(features[index]) };
  };
  const shown = features.filter(feature => feature.geometry !== null).length;
  const failure = table.failure ?? view.failure;
  const pick = (featureId: string) => { setPicked(featureId); view.reveal(featureId); };
  const listLabel = text("layer.list", "행 목록");

  return <>
    <MapHeader>
      <h2 className="spatial-map-name spatial-map-title">{target.table}</h2>
      <CountSummary counts={loaded ? { total: features.length, shown, partial: table.truncated } : null} loading={loading} />
      <div className="spatial-header-actions">
        <TextButton icon="download" disabled={!features.length} onClick={() => saveGeoJson(features, target.table)}>{text("export.button", "내보내기")}</TextButton>
        <IconButton icon="panel" label={panelOpen ? text("panel.close", "옆 패널 접기") : text("panel.open", "옆 패널 펼치기")} aria-expanded={panelOpen} onClick={() => setPanelOpen(value => !value)} />
      </div>
    </MapHeader>
    <div className="spatial-body">
      <MapStage container={view.container} hover={hover} describe={describe} basemap={basemap} bareBackdrop={bareBackdrop} controls={{ zoom: view.zoom, fit: view.fit, canFit: shown > 0 }}>
        {failure ? <FailureMessage failure={failure} onRetry={table.column && !table.needsSrid ? table.run : undefined} /> : null}
        {copyFailure ? <FailureMessage failure={{ text: text("details.copyFailed", "클립보드에 복사하지 못했습니다."), code: null }} onDismiss={() => setCopyFailure(false)} /> : null}
        {loading && !loaded ? <StageMessage busy title={text("map.loadingData", "지도에 표시할 데이터를 불러오는 중입니다.")} /> : null}
        {table.needsSrid && !failure ? <StageMessage title={text("compat.needsSrid", "좌표계(SRID)를 선택해 주세요.")} hint={text("compat.needsSridHint", "옆 패널에서 좌표계를 고른 뒤 지도에 표시를 눌러 주세요.")} /> : null}
        {loaded && !features.length ? <StageMessage title={text("compat.empty", "좌표가 있는 행이 없습니다.")} /> : null}
      </MapStage>
      {panelOpen ? <aside className="spatial-panel" data-map-inset="right" aria-label={text("panel.title", "레이어와 속성")}>
        <div className="spatial-layers">
          <TableOptions table={table} onReset={() => setPicked(null)} />
          {table.truncated ? <p className="spatial-partial">{text("layer.partial", "처음 {{count}}행만 표시하고 있습니다.", { count: formatCount(features.length) })}</p> : null}
          {features.length ? <FeatureList features={features} references={NO_REFERENCES} selectedId={selected?.id ?? null} label={listLabel} missingLabel={() => text("list.empty", "빈 도형")} onSelect={pick} /> : null}
        </div>
        {selected ? <FeatureDetails key={selected.id} title={featureTitle(selected, undefined, position)} geometry={selected.geometry} attributes={attributesOf(selected.properties)} srid={table.srids[position]} onClose={() => setPicked(null)} onError={() => setCopyFailure(true)} /> : <EmptyDetails />}
      </aside> : null}
    </div>
  </>;
}
