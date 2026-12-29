import { usePluginAssets, usePluginService } from "@tabularis/plugin-api";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { featureTitle, previewAttributes } from "./attributes";
import type { FeatureRef } from "./canvas";
import { LayerDataStore } from "./data";
import { isFullWorld } from "./geo";
import { useHostTheme } from "./host";
import { useActions, useMutate } from "./hooks/use-actions";
import { useBasemap } from "./hooks/use-basemap";
import { useEngine } from "./hooks/use-engine";
import { useLayerActions } from "./hooks/use-layer-actions";
import { useSavedMaps } from "./hooks/use-saved-maps";
import { useSelectedFeature, useSelection } from "./hooks/use-selection";
import { mapWindows } from "./map-windows";
import { WORLD, type MapState, type Viewport } from "./models";
import { layerNames } from "./palette";
import type { MapSession } from "./session";
import { useText } from "./text";
import { TextButton, IconButton } from "./ui/button";
import { EmptyDetails, FeatureDetails } from "./ui/FeatureDetails";
import { createHoverStore } from "./ui/HoverTooltip";
import { LayerCard } from "./ui/LayerCard";
import { CountSummary, ExportButton, MapHeader, MapName, SavedMapsButton, type RowCounts } from "./ui/MapHeader";
import { MapStage } from "./ui/MapStage";
import { MapWindow, startsWithPanel } from "./ui/MapWindow";
import { FailureMessage, NoticeMessage, StageMessage } from "./ui/notices";

const MOVE_DELAY_MS = 150;

function countRows(map: MapState, data: LayerDataStore): RowCounts | null {
  const pages = map.layers.filter(layer => layer.visible).flatMap(layer => data.get(layer.layer_id)?.page ?? []);
  if (!pages.length) return null;
  return {
    total: pages.reduce((sum, page) => sum + page.features.length + page.feature_errors.length, 0),
    shown: pages.reduce((sum, page) => sum + page.features.filter(feature => feature.geometry !== null).length, 0),
    partial: pages.some(page => page.page.has_more),
  };
}

function EmptyState({ map, counts }: { map: MapState; counts: RowCounts | null }) {
  const text = useText();
  if (!map.layers.length) return <StageMessage title={text("empty.noLayer", "지도에 표시할 데이터가 없습니다.")} hint={text("empty.noLayerHint", "조회 결과 위의 지도 버튼에서 이 지도를 골라 데이터를 추가해 주세요.")} />;
  if (!counts || counts.shown) return null;
  if (counts.total) return <StageMessage title={text("empty.noGeometry", "좌표가 있는 행이 없습니다.")} hint={text("empty.noGeometryHint", "공간 열의 값이 모두 비어 있거나 지도에 표시할 수 없는 값입니다.")} />;
  const limited = map.layers.some(layer => layer.source.kind === "table" && !isFullWorld(layer.source.viewport));
  return limited
    ? <StageMessage title={text("empty.view", "지금 보이는 범위에는 데이터가 없습니다.")} hint={text("empty.viewHint", "지도를 옮기거나 전체 보기를 눌러 주세요.")} />
    : <StageMessage title={text("empty.rows", "조회 결과가 0행입니다.")} hint={text("empty.rowsHint", "조건을 바꿔 다시 조회한 뒤 지도를 열어 주세요.")} />;
}

function LayerCards({ map, data, names, loading, selected, actions }: { map: MapState; data: LayerDataStore; names: ReadonlyMap<string, string>; loading: boolean; selected: FeatureRef | null; actions: ReturnType<typeof useLayerActions> }) {
  return <div className="spatial-layers">{map.layers.map((layer, index) => <LayerCard key={layer.layer_id} layer={layer} index={index} name={names.get(layer.layer_id) ?? ""} data={data.get(layer.layer_id)} loading={loading} expanded={map.layers.length === 1}
    exporting={actions.exporting} loadingMore={actions.loadingMore === layer.layer_id} selectedId={selected?.layer_id === layer.layer_id ? selected.feature_id : null} actions={actions} />)}</div>;
}

export function MapModal({ session, pluginId }: { session: MapSession; pluginId: string }) {
  session.markPresented();
  const { map } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  return <MapWindow pluginId={pluginId} label={map.name}><MapContent session={session} pluginId={pluginId} /></MapWindow>;
}

function useViewportSync(mutate: ReturnType<typeof useMutate>, report: (error: unknown) => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = useCallback(() => { if (timer.current) clearTimeout(timer.current); timer.current = null; }, []);
  useEffect(() => cancel, [cancel]);
  const save = useCallback((viewport: Viewport) => { cancel(); void mutate("map.viewport.set", { viewport }).catch(report); }, [cancel, mutate, report]);
  const move = useCallback((viewport: Viewport) => { cancel(); timer.current = setTimeout(() => save(viewport), MOVE_DELAY_MS); }, [cancel, save]);
  return { move, save, cancel };
}

function MapContent({ session, pluginId }: { session: MapSession; pluginId: string }) {
  const text = useText();
  const service = usePluginService();
  const assets = usePluginAssets(pluginId);
  const { canvas: colors } = useHostTheme();
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const { map } = state;
  const data = useMemo(() => new LayerDataStore(service), [service]);
  const hover = useMemo(createHoverStore, []);
  const [panelOpen, setPanelOpen] = useState(startsWithPanel);
  const [approvedUrl, approve] = useState<string | null>(null);
  const [bareBackdrop, setBareBackdrop] = useState(false);
  const actions = useActions();
  const mutate = useMutate(service, session);
  const viewport = useViewportSync(mutate, actions.report);
  const { selected, selectedKey, select } = useSelection(map, mutate, actions);
  const view = useEngine({ session, state, assets, data, colors, rendersFully: !map.basemap || approvedUrl === map.basemap.style_url, events: { onMove: viewport.move, onPick: select, onHover: hover.set, onBareBackdrop: setBareBackdrop } });
  const { engine } = view;
  const basemap = useBasemap(engine?.basemap ?? null, pluginId, { basemap: map.basemap, approvedUrl, approve });
  const layers = useLayerActions({ service, session, data, engine, mutate, actions, refresh: view.refresh, select });
  const saved = useSavedMaps(service, map, actions);
  const detail = useSelectedFeature(service, map, data, selected, actions);
  const names = layerNames(map.layers, text);

  useEffect(() => mapWindows.register(map.map_id), [map.map_id]);
  useEffect(() => { engine?.highlight(selected ? [selected] : []); }, [engine, selected]);

  const describe = (ref: FeatureRef) => {
    const page = data.get(ref.layer_id)?.page;
    const position = page?.features.findIndex(feature => feature.id === ref.feature_id) ?? -1;
    return page && position >= 0 ? { title: featureTitle(page.features[position], page.row_references[position], position), attributes: previewAttributes(page.features[position]) } : null;
  };
  const fit = () => {
    viewport.cancel();
    engine?.fitData(true);
    if (!map.viewport.world) viewport.save({ ...WORLD });
  };
  const counts = countRows(map, data);
  const settled = !view.loading && !view.failure;

  return <>
    <MapHeader>
      <MapName name={map.name} onRename={name => actions.run(async () => { await mutate("map.update", { name }); })} />
      <CountSummary counts={counts} loading={view.loading} />
      <div className="spatial-header-actions">
        <ExportButton layers={map.layers} nameOf={layer => names.get(layer.layer_id) ?? ""} busy={layers.exporting} onExport={layers.exportLayer} />
        <SavedMapsButton maps={saved.maps} currentId={map.map_id} onLoad={saved.load} onOpen={saved.open} />
        <TextButton icon="save" title={text("map.save", "저장")} onClick={() => actions.run(async () => { await mutate("map.save", {}); actions.notify(text("map.saved", "지도를 저장했습니다.")); })}>{text("map.save", "저장")}</TextButton>
        <IconButton icon="panel" label={panelOpen ? text("panel.close", "옆 패널 접기") : text("panel.open", "옆 패널 펼치기")} aria-expanded={panelOpen} onClick={() => setPanelOpen(value => !value)} />
      </div>
    </MapHeader>
    <div className="spatial-body">
      <MapStage container={view.container} hover={hover} describe={describe} basemap={basemap} bareBackdrop={bareBackdrop} onRemoveExternal={() => actions.run(async () => { await mutate("map.update", { basemap: null }); })}
        controls={{ zoom: (direction, event) => engine?.zoom(direction, event), fit, canFit: Boolean(counts?.shown) || !map.viewport.world }}>
        {view.failure ? <FailureMessage failure={view.failure} onRetry={engine ? view.retry : undefined} /> : null}
        {actions.failure ? <FailureMessage failure={actions.failure} onDismiss={actions.clearFailure} /> : null}
        {actions.notice ? <NoticeMessage onDismiss={actions.clearNotice}>{actions.notice}</NoticeMessage> : null}
        {view.loading && !counts ? <StageMessage busy title={text("map.loadingData", "지도에 표시할 데이터를 불러오는 중입니다.")} /> : null}
        {settled ? <EmptyState map={map} counts={counts} /> : null}
      </MapStage>
      {panelOpen ? <aside className="spatial-panel" data-map-inset="right" aria-label={text("panel.title", "레이어와 속성")}>
        <LayerCards map={map} data={data} names={names} loading={view.loading} selected={selected} actions={layers} />
        {detail ? <FeatureDetails key={selectedKey} title={describe(detail.ref)?.title ?? ""} geometry={detail.feature.geometry} attributes={detail.attributes} latest={detail.latest} onLatest={detail.loadLatest} onClose={() => select(null)} onError={actions.report} /> : <EmptyDetails />}
      </aside> : null}
    </div>
  </>;
}
