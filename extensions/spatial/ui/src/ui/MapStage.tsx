import { useCallback, useState, type ReactNode, type RefObject } from "react";
import type { BasemapSource } from "../basemaps";
import type { FeatureRef } from "../canvas";
import type { BasemapView } from "../hooks/use-basemap";
import { useText } from "../text";
import { Attribution } from "./Attribution";
import { BasemapSwitcher } from "./BasemapSwitcher";
import { IconButton } from "./button";
import { HoverTooltip, type FeaturePreview, type HoverStore } from "./HoverTooltip";
import { BasemapNotice } from "./notices";

export interface StageControls { zoom(direction: 1 | -1, originalEvent: unknown): void; fit(): void; canFit: boolean }

interface MapStageProps {
  container: RefObject<HTMLDivElement | null>;
  basemap: BasemapView;
  bareBackdrop: boolean;
  controls: StageControls;
  hover: HoverStore;
  describe(ref: FeatureRef): FeaturePreview | null;
  onRemoveExternal?(): void;
  children?: ReactNode;
}

export function MapStage({ container, basemap, bareBackdrop, controls, hover, describe, onRemoveExternal, children }: MapStageProps) {
  const text = useText();
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const keepStage = useCallback((element: HTMLDivElement | null) => setStage(element), []);
  const shown: BasemapSource = basemap.phase === "failed" ? { kind: "builtin", id: "offline" } : basemap.source;
  const offline = shown.kind === "builtin" && shown.id === "offline";
  return <div ref={keepStage} className="spatial-stage">
    <div ref={container} className="spatial-map-canvas" role="region" aria-label={text("map.canvas", "지도")} />
    <BasemapSwitcher view={basemap} onRemoveExternal={onRemoveExternal} />
    <div className="spatial-controls" data-map-inset="right" role="group" aria-label={text("map.controls", "지도 확대와 이동")}>
      <IconButton icon="plus" label={text("map.zoomIn", "확대")} onClick={event => controls.zoom(1, event.nativeEvent)} />
      <IconButton icon="minus" label={text("map.zoomOut", "축소")} onClick={event => controls.zoom(-1, event.nativeEvent)} />
      <IconButton icon="fit" label={text("map.fit", "전체 보기")} disabled={!controls.canFit} onClick={controls.fit} />
    </div>
    <Attribution source={shown} hint={offline && bareBackdrop ? text("basemap.offlineHint", "오프라인 배경은 해안선만 표시합니다.") : null} />
    <HoverTooltip store={hover} stage={stage} describe={describe} />
    <div className="spatial-messages">
      <BasemapNotice key={basemap.phase} view={basemap} />
      {children}
    </div>
  </div>;
}
