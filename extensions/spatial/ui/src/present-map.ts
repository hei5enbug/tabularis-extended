import type { UsePluginServiceReturn } from "@tabularis/plugin-api";
import { waitForWindow } from "./map-windows";
import { SpatialUiError, object } from "./models";
import { call } from "./service";

async function requestWindow(service: UsePluginServiceReturn, guiInstanceId: string, mapId: string): Promise<void> {
  const response = await call(service, "map.open", { gui_instance_id: guiInstanceId }, { map_id: mapId });
  if (object(response.data).gui_applied !== true) throw new SpatialUiError("APPLY_TIMEOUT", "지도는 저장했지만 화면에 표시하지 못했습니다. 지도를 다시 열어 주세요.");
}

export async function presentMap(service: UsePluginServiceReturn, guiInstanceId: string, mapId: string): Promise<void> {
  const { opened, stop } = waitForWindow(mapId);
  try { await Promise.race([opened, requestWindow(service, guiInstanceId, mapId)]); }
  finally { stop(); }
}
