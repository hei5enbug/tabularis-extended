import { useCallback, useEffect, useRef, useState } from "react";
import { BasemapController } from "../basemap-controller";
import { MapCanvas, type FeatureHit, type FeatureRef } from "../canvas";
import { acquireWorker } from "../compat-worker";
import { extentOf } from "../geo";
import type { CanvasColors } from "../layers";
import { describeFailure, type FailureInfo } from "../messages";
import type { Feature } from "../models";
import { resolveStyle } from "../palette";
import { isAborted } from "../service";

export const COMPAT_LAYER = "table";
interface CompatView { canvas: MapCanvas; basemap: BasemapController }
interface CompatCanvasInput { features: Feature[]; selected: string | null; colors: CanvasColors; onPick(ref: FeatureRef | null): void; onHover(hit: FeatureHit | null): void; onBareBackdrop(bare: boolean): void }

export function useCompatCanvas({ features, selected, colors, onPick, onHover, onBareBackdrop }: CompatCanvasInput) {
  const container = useRef<HTMLDivElement>(null);
  const latest = useRef({ colors, onPick, onHover, onBareBackdrop });
  const [view, setView] = useState<CompatView | null>(null);
  const [failure, setFailure] = useState<FailureInfo | null>(null);
  useEffect(() => { latest.current = { colors, onPick, onHover, onBareBackdrop }; });

  useEffect(() => {
    if (!container.current) return;
    const controller = new AbortController();
    const release = acquireWorker();
    let created: CompatView | null = null;
    try {
      const canvas = new MapCanvas(container.current, latest.current.colors, { onPick: ref => latest.current.onPick(ref), onHover: hit => latest.current.onHover(hit), onBareBackdrop: bare => latest.current.onBareBackdrop(bare) });
      created = { canvas, basemap: new BasemapController(canvas) };
      void canvas.whenStyled(controller.signal).then(() => setView(created)).catch(error => { if (!isAborted(error)) setFailure(describeFailure(error)); });
    } catch (error) { queueMicrotask(() => setFailure(describeFailure(error))); }
    return () => {
      controller.abort();
      created?.basemap.dispose();
      try { created?.canvas.dispose(); }
      finally { release(); }
    };
  }, []);

  useEffect(() => { view?.canvas.setBackdrop(colors); }, [view, colors]);
  useEffect(() => {
    if (!view) return;
    view.canvas.setLayers([{ id: COMPAT_LAYER, features, visible: true, style: resolveStyle({ style: {} }, 0) }]);
    const extent = extentOf(features);
    if (extent) view.canvas.showExtent(extent);
  }, [view, features]);
  useEffect(() => { view?.canvas.setSelection([{ layerId: COMPAT_LAYER, features: features.filter(feature => feature.id === selected) }]); }, [view, features, selected]);

  const fit = useCallback(() => {
    const extent = extentOf(features);
    if (extent) view?.canvas.showExtent(extent, true);
  }, [view, features]);
  const reveal = useCallback((featureId: string) => {
    const extent = extentOf(features.filter(feature => feature.id === featureId));
    if (extent) view?.canvas.reveal(extent);
  }, [view, features]);
  const zoom = useCallback((direction: 1 | -1, event: unknown) => view?.canvas.zoom(direction, event), [view]);
  return { container, basemap: view?.basemap ?? null, failure, fit, reveal, zoom };
}
