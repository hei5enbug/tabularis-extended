import type { UsePluginServiceReturn } from "@tabularis/plugin-api";
import { useCallback, useEffect, useMemo, useState } from "react";
import { attributesOf, rowAttributes, type Attribute } from "../attributes";
import type { FeatureRef } from "../canvas";
import type { LayerDataStore } from "../data";
import { SpatialUiError, type Feature, type LayerState, type MapState } from "../models";
import { call, isAborted } from "../service";
import type { Actions, Mutate } from "./use-actions";

interface LoadedRow { key: string; attributes: Attribute[]; latest: boolean }
export interface SelectedFeature { ref: FeatureRef; layer: LayerState; feature: Feature; attributes: Attribute[]; latest: boolean; loadLatest: (() => void) | null }

function refKey(ref: FeatureRef | null): string { return ref ? JSON.stringify([ref.layer_id, ref.feature_id]) : ""; }

export function useSelection(map: MapState, mutate: Mutate, actions: Actions) {
  const [draft, setDraft] = useState<{ ref: FeatureRef | null } | null>(null);
  const stored = map.selected_feature_refs[0] ?? null;
  const selected = draft ? draft.ref : stored;
  const selectedKey = refKey(selected);
  const { report } = actions;
  const select = useCallback((ref: FeatureRef | null) => {
    if (refKey(ref) === selectedKey) return;
    const next = { ref };
    setDraft(next);
    void mutate("map.selection.set", { feature_refs: ref ? [ref] : [] }).catch(report).finally(() => setDraft(current => current === next ? null : current));
  }, [mutate, report, selectedKey]);
  return { selected, selectedKey, select };
}

export function useSelectedFeature(service: UsePluginServiceReturn, map: MapState, data: LayerDataStore, ref: FeatureRef | null, actions: Actions): SelectedFeature | null {
  const [loaded, setLoaded] = useState<LoadedRow | null>(null);
  const key = refKey(ref);
  const layer = map.layers.find(value => value.layer_id === ref?.layer_id) ?? null;
  const values = ref ? data.get(ref.layer_id) : undefined;
  const feature = useMemo(() => values?.page.features.find(value => value.id === ref?.feature_id) ?? null, [values, ref?.feature_id]);
  const resultId = feature ? values?.featureResultIds.get(feature.id) : undefined;
  const connectionId = layer?.connection_id;
  const featureId = feature?.id;
  useEffect(() => {
    if (!resultId || !connectionId || !featureId) return;
    const controller = new AbortController();
    void call(service, "spatial.feature", { result_id: resultId, feature_id: featureId }, { connection_id: connectionId }, controller.signal).then(response => {
      const attributes = rowAttributes(response.data);
      if (attributes) setLoaded({ key, attributes, latest: false });
    }).catch(error => { if (!isAborted(error)) console.error("[spatial] the stored row was not available", error); });
    return () => controller.abort();
  }, [service, key, resultId, connectionId, featureId]);
  if (!ref || !layer || !feature) return null;
  const row = loaded?.key === key ? loaded : null;
  const identity = values?.page.row_references.find(value => value.feature_id === feature.id)?.identity;
  const table = layer.source.kind === "table" ? layer.source.table : null;
  const loadLatest = table && identity ? () => actions.run(async signal => {
    const response = await call(service, "spatial.feature", { table, identity }, { connection_id: layer.connection_id }, signal);
    const attributes = rowAttributes(response.data);
    if (!attributes) throw new SpatialUiError("DOCUMENT_NOT_FOUND", "이 행을 찾을 수 없습니다. 그 사이에 삭제되었을 수 있습니다.");
    setLoaded({ key, attributes, latest: true });
  }) : null;
  return { ref, layer, feature, attributes: row?.attributes ?? attributesOf(feature.properties), latest: row?.latest ?? false, loadLatest };
}
