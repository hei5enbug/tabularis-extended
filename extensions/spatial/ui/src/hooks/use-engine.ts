import type { UsePluginAssetsReturn } from "@tabularis/plugin-api";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { loadAssets } from "../assets";
import type { CanvasEvents } from "../canvas";
import type { LayerDataStore } from "../data";
import type { CanvasColors } from "../layers";
import { describeFailure, type FailureInfo } from "../messages";
import { MapEngine } from "../render";
import { isAborted } from "../service";
import type { MapSession, RenderState } from "../session";

interface EngineInput { session: MapSession; state: RenderState; assets: UsePluginAssetsReturn; data: LayerDataStore; events: CanvasEvents; colors: CanvasColors; rendersFully: boolean }
interface Settled { key: string; failure: FailureInfo | null }
export interface EngineView { container: RefObject<HTMLDivElement | null>; engine: MapEngine | null; loading: boolean; failure: FailureInfo | null; retry(): void; refresh(signal: AbortSignal): Promise<void> }

export function useEngine({ session, state, assets, data, events, colors, rendersFully }: EngineInput): EngineView {
  const container = useRef<HTMLDivElement>(null);
  const latest = useRef({ events, colors });
  const [engine, setEngine] = useState<MapEngine | null>(null);
  const [startFailure, setStartFailure] = useState<FailureInfo | null>(null);
  const [settled, setSettled] = useState<Settled | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [, setRevision] = useState(0);
  useEffect(() => { latest.current = { events, colors }; });

  useEffect(() => {
    if (session.isClosed()) { session.unmounted(); return () => session.unmounted(); }
    session.markMounted();
    const controller = new AbortController();
    let created: MapEngine | null = null;
    const forward: CanvasEvents = { onMove: viewport => latest.current.events.onMove?.(viewport), onPick: ref => latest.current.events.onPick(ref), onHover: hit => latest.current.events.onHover(hit), onBareBackdrop: bare => latest.current.events.onBareBackdrop?.(bare) };
    void loadAssets(assets, controller.signal).then(resources => {
      if (controller.signal.aborted || !container.current) { resources.dispose(); return; }
      try { created = new MapEngine(container.current, resources, data, forward, latest.current.colors); }
      catch (error) { resources.dispose(); throw error; }
      setStartFailure(null);
      setEngine(created);
    }).catch(error => {
      if (controller.signal.aborted) return;
      setStartFailure(describeFailure(error));
      session.rendered(session.getSnapshot().serial, false);
    });
    return () => { controller.abort(); created?.dispose(); data.dispose(); session.unmounted(); };
  }, [assets, data, session]);

  useEffect(() => { engine?.recolor(colors); }, [engine, colors]);

  const key = `${state.serial}:${attempt}`;
  useEffect(() => {
    if (!engine) return;
    const controller = new AbortController();
    void engine.apply(state.map, controller.signal).then(() => {
      if (controller.signal.aborted) return;
      session.rendered(state.serial, rendersFully);
      setSettled({ key, failure: null });
    }).catch(error => {
      if (controller.signal.aborted || session.getSnapshot().serial !== state.serial) return;
      session.rendered(state.serial, false);
      setSettled({ key, failure: isAborted(error) ? null : describeFailure(error) });
    });
    return () => controller.abort();
  }, [engine, state, session, rendersFully, key]);

  const retry = useCallback(() => setAttempt(value => value + 1), []);
  const refresh = useCallback(async (signal: AbortSignal) => {
    await engine?.refresh(session.getSnapshot().map, signal);
    setRevision(value => value + 1);
  }, [engine, session]);
  return { container, engine, loading: !startFailure && settled?.key !== key, failure: startFailure ?? (settled?.key === key ? settled.failure : null), retry, refresh };
}
