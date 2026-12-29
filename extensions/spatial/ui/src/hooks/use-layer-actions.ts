import type { UsePluginServiceReturn } from "@tabularis/plugin-api";
import { useRef, useState } from "react";
import type { FeatureRef } from "../canvas";
import type { LayerDataStore } from "../data";
import { limitText } from "../messages";
import { SpatialUiError, object, type LayerState } from "../models";
import type { MapEngine } from "../render";
import { call } from "../service";
import type { MapSession } from "../session";
import type { LayerActions } from "../ui/LayerCard";
import type { Actions, Mutate } from "./use-actions";

interface LayerActionsInput { service: UsePluginServiceReturn; session: MapSession; data: LayerDataStore; engine: MapEngine | null; mutate: Mutate; actions: Actions; refresh(signal: AbortSignal): Promise<void>; select(ref: FeatureRef): void }

const MAX_ARTIFACT_ID = 128;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

function artifactIdOf(metadata: Record<string, unknown>): string {
  const id = metadata.artifact_id;
  if (typeof id !== "string" || !id || id.length > MAX_ARTIFACT_ID || CONTROL_CHARACTERS.test(id)) throw new SpatialUiError("INVALID_ARGUMENT", "내보낸 파일의 저장 정보를 확인할 수 없습니다.");
  return id;
}

function exportFilename(layer: LayerState): string {
  const name = layer.source.kind === "table" ? layer.source.table.table : "query-result";
  return `${name.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, "_").slice(0, 100) || "spatial-layer"}.geojson`;
}

export function useLayerActions({ service, session, data, engine, mutate, actions, refresh, select }: LayerActionsInput): LayerActions & { exporting: boolean; loadingMore: string | null } {
  const [exporting, setExporting] = useState(false);
  const [loadingMore, setLoadingMore] = useState<string | null>(null);
  const busy = useRef(false);

  const save = async (layer: LayerState, signal: AbortSignal) => {
    const source = data.get(layer.layer_id)?.loadedSource ?? layer.source;
    const response = await call(service, "spatial.export", { source, format: "geojson", filename: exportFilename(layer) }, { connection_id: layer.connection_id }, signal);
    const metadata = object(response.data);
    const saved = await service.saveArtifact(artifactIdOf(metadata));
    if (signal.aborted) return;
    const reasons = response.limits.reasons.map(limitText).join(" ");
    const partial = response.limits.truncated || metadata.truncated === true ? ` 일부 데이터만 들어 있습니다. ${reasons}`.trimEnd() : "";
    actions.notify(saved ? `GeoJSON 파일을 저장했습니다.${partial}` : "파일 저장을 취소했습니다.");
  };

  const exportLayer = (layer: LayerState) => {
    if (busy.current) return;
    busy.current = true;
    setExporting(true);
    actions.run(async signal => { try { await save(layer, signal); } finally { busy.current = false; setExporting(false); } });
  };
  const loadMore = (layer: LayerState) => {
    setLoadingMore(layer.layer_id);
    actions.run(async signal => {
      try {
        await data.load(layer, signal, true);
        const current = session.getSnapshot().map.layers.find(value => value.layer_id === layer.layer_id);
        if (current?.generation === layer.generation) await refresh(signal);
      } finally { setLoadingMore(null); }
    });
  };
  return {
    exporting, loadingMore, exportLayer, loadMore,
    setVisible: (layer, visible) => actions.run(async () => { await mutate("map.layer.update", { layer_id: layer.layer_id, visible }); }),
    setStyle: (layer, style) => mutate("map.layer.update", { layer_id: layer.layer_id, style }).catch(actions.report),
    previewStyle: (layer, style) => engine?.previewStyle(layer.layer_id, style),
    zoomTo: layer => engine?.fitLayer(layer.layer_id),
    remove: layer => actions.run(async () => { await mutate("map.layer.remove", { layer_id: layer.layer_id }); }),
    select: (layer, featureId) => { const ref = { layer_id: layer.layer_id, feature_id: featureId }; engine?.reveal(ref); select(ref); },
  };
}
