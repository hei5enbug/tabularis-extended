import { basemapKey, loadBasemapStyle, type BasemapSource, type BasemapStyle } from "./basemaps";

export type BasemapPhase = "loading" | "ready" | "failed";
export interface BasemapStatus { source: BasemapSource | null; phase: BasemapPhase }
export type BasemapEvent = { kind: "tile" | "error"; source: string | null };
export interface BasemapSurface {
  whenStyled(signal: AbortSignal): Promise<void>;
  mountBasemap(style: BasemapStyle | null): void;
  watchBasemap(listener: (event: BasemapEvent) => void): () => void;
}

const FIRST_TILE_TIMEOUT_MS = 15_000;
const ERROR_GRACE_MS = 1_500;

export class BasemapController {
  private listeners = new Set<() => void>();
  private status: BasemapStatus = { source: null, phase: "loading" };
  private current: AbortController | null = null;

  constructor(private surface: BasemapSurface) {}

  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  getStatus = (): BasemapStatus => this.status;

  show(source: BasemapSource): void {
    const { source: shown, phase } = this.status;
    if (shown && basemapKey(shown) === basemapKey(source) && phase !== "failed") return;
    void this.start(source);
  }

  retry(): void { if (this.status.source) void this.start(this.status.source); }

  dispose(): void { this.current?.abort(); this.current = null; this.listeners.clear(); }

  private async start(source: BasemapSource): Promise<void> {
    this.current?.abort();
    const controller = new AbortController();
    this.current = controller;
    this.update({ source, phase: "loading" });
    try {
      const style = await loadBasemapStyle(source, controller.signal);
      await this.surface.whenStyled(controller.signal);
      if (controller.signal.aborted) return;
      this.surface.mountBasemap(style);
      if (style) this.watch(source, style, controller.signal);
      else this.update({ source, phase: "ready" });
    } catch { if (!controller.signal.aborted) this.fail(source); }
  }

  private watch(source: BasemapSource, style: BasemapStyle, signal: AbortSignal): void {
    let grace: ReturnType<typeof setTimeout> | null = null;
    const stop = () => { unwatch(); clearTimeout(deadline); if (grace) clearTimeout(grace); signal.removeEventListener("abort", stop); };
    const fail = () => { stop(); this.fail(source); };
    const deadline = setTimeout(fail, FIRST_TILE_TIMEOUT_MS);
    const unwatch = this.surface.watchBasemap(event => {
      if (event.source && !style.requiredSources.includes(event.source)) return;
      if (event.kind === "tile" && event.source) { stop(); this.update({ source, phase: "ready" }); }
      else if (event.kind === "error" && event.source && !grace) grace = setTimeout(fail, ERROR_GRACE_MS);
    });
    signal.addEventListener("abort", stop, { once: true });
  }

  private fail(source: BasemapSource): void {
    this.surface.mountBasemap(null);
    this.update({ source, phase: "failed" });
  }

  private update(status: BasemapStatus): void { this.status = status; for (const listener of this.listeners) listener(); }
}
