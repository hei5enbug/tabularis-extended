import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { BasemapController, BasemapPhase, BasemapStatus } from "../basemap-controller";
import type { BasemapId, BasemapSource } from "../basemaps";
import { useBasemapSetting } from "../host";
import type { Basemap } from "../models";

export interface ExternalBasemap { basemap: Basemap; approved: boolean }
export interface BasemapView {
  source: BasemapSource;
  phase: BasemapPhase;
  external: ExternalBasemap | null;
  choose(id: BasemapId): void;
  allowExternal(): void;
  retry(): void;
}

const IDLE: BasemapStatus = { source: null, phase: "loading" };
const noSubscription = () => () => {};

export interface BasemapRequest { basemap: Basemap | null; approvedUrl: string | null; approve(url: string): void }
export const NO_REQUEST: BasemapRequest = { basemap: null, approvedUrl: null, approve: () => {} };

export function useBasemap(controller: BasemapController | null, pluginId: string, { basemap: requested, approvedUrl, approve }: BasemapRequest): BasemapView {
  const [preferred, remember] = useBasemapSetting(pluginId);
  const [showExternal, setShowExternal] = useState(false);
  const requestedUrl = requested?.style_url ?? null;
  const attribution = requested?.attribution ?? "";
  const approved = requestedUrl !== null && requestedUrl === approvedUrl;
  const source = useMemo<BasemapSource>(
    () => approved && showExternal ? { kind: "external", basemap: { style_url: requestedUrl, attribution } } : { kind: "builtin", id: preferred },
    [approved, showExternal, requestedUrl, attribution, preferred],
  );
  const status = useSyncExternalStore(controller?.subscribe ?? noSubscription, () => controller?.getStatus() ?? IDLE);
  useEffect(() => { controller?.show(source); }, [controller, source]);
  const retry = () => controller?.retry();
  const choose = (id: BasemapId) => {
    if (source.kind === "builtin" && source.id === id) { if (status.phase === "failed") retry(); return; }
    setShowExternal(false);
    remember(id);
  };
  const allowExternal = () => {
    if (source.kind === "external") { if (status.phase === "failed") retry(); return; }
    if (requestedUrl) approve(requestedUrl);
    setShowExternal(true);
  };
  return { source, phase: status.phase, external: requested ? { basemap: requested, approved } : null, choose, allowExternal, retry };
}
