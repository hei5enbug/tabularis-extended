import type { UsePluginServiceReturn } from "@tabularis/plugin-api";
import { useEffect, useState } from "react";
import { newestFirst } from "../map-names";
import { SpatialUiError, object, parseMap, type MapState } from "../models";
import { presentMap } from "../present-map";
import { call, mapResponse } from "../service";
import type { Actions } from "./use-actions";

export async function listMaps(service: UsePluginServiceReturn, signal: AbortSignal): Promise<MapState[]> {
  const { maps } = object((await call(service, "map.list", {}, {}, signal)).data);
  if (!Array.isArray(maps)) throw new SpatialUiError("INVALID_ARGUMENT", "저장된 지도 목록을 읽지 못했습니다.");
  return newestFirst(maps.map(parseMap));
}

export function useSavedMaps(service: UsePluginServiceReturn, map: MapState, actions: Actions) {
  const [maps, setMaps] = useState<MapState[] | null>(null);
  const [guiInstanceId, setGuiInstanceId] = useState<string | null>(null);
  const connectionId = map.layers[0]?.connection_id;
  useEffect(() => {
    if (!connectionId) return;
    let active = true;
    void service.capabilities(connectionId).then(value => { if (active) setGuiInstanceId(value.gui_instance_id ?? null); }).catch(() => { if (active) setGuiInstanceId(null); });
    return () => { active = false; };
  }, [service, connectionId]);
  const load = () => { setMaps(null); actions.run(async signal => setMaps(await listMaps(service, signal))); };
  const open = (mapId: string) => actions.run(async signal => {
    if (!guiInstanceId) throw new SpatialUiError("GUI_UNAVAILABLE", "지도를 표시할 앱 창을 찾지 못했습니다.");
    const next = mapResponse(await call(service, "map.get", {}, { map_id: mapId }, signal));
    await presentMap(service, guiInstanceId, next.map_id);
  });
  return { maps, load, open };
}
