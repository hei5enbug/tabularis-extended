import { useSyncExternalStore } from "react";
import { shortText, type Attribute } from "../attributes";
import type { FeatureHit, FeatureRef } from "../canvas";

export interface HoverStore { set(hit: FeatureHit | null): void; get(): FeatureHit | null; subscribe(listener: () => void): () => void }
export interface FeaturePreview { title: string; attributes: Attribute[] }

export function createHoverStore(): HoverStore {
  let current: FeatureHit | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: hit => { if (hit === current) return; current = hit; for (const listener of listeners) listener(); },
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
  };
}

const EDGE = 240;

export function HoverTooltip({ store, stage, describe }: { store: HoverStore; stage: HTMLElement | null; describe(ref: FeatureRef): FeaturePreview | null }) {
  const hit = useSyncExternalStore(store.subscribe, store.get);
  const preview = hit ? describe(hit.ref) : null;
  if (!hit || !preview) return null;
  const left = Boolean(stage && hit.x > stage.clientWidth - EDGE);
  const above = Boolean(stage && hit.y > stage.clientHeight - EDGE / 2);
  return <div className="spatial-tooltip" role="tooltip" style={{ left: hit.x, top: hit.y, transform: `translate(${left ? "calc(-100% - 14px)" : "14px"}, ${above ? "calc(-100% - 10px)" : "14px"})` }}>
    <strong>{preview.title}</strong>
    {preview.attributes.length ? <dl>{preview.attributes.map((attribute, index) => <div key={index}><dt>{attribute.name}</dt><dd>{shortText(attribute.value, 60)}</dd></div>)}</dl> : null}
  </div>;
}
