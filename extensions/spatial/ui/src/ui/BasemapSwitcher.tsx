import { useId, useState, type ReactNode } from "react";
import { BASEMAPS, type BasemapId } from "../basemaps";
import { useEscapeLayer, useOutsideClose } from "../escape";
import type { BasemapView } from "../hooks/use-basemap";
import { useText } from "../text";
import { TextButton } from "./button";

const THUMBNAILS: Record<BasemapId | "external", ReactNode> = {
  satellite: <><rect width="44" height="28" fill="#35502f" /><path d="M0 18c9-7 14 2 22-3s13-9 22-6v19H0Z" fill="#1d3b52" /><path d="M26 0h18v7c-7-2-11 1-18-7Z" fill="#8b7a52" /><path d="M4 4l9 3-3 6-8-2Z" fill="#5c7a45" /></>,
  streets: <><rect width="44" height="28" fill="#eef0f1" /><path d="M0 21c12-5 18 4 44-5v12H0Z" fill="#c4d3da" /><path d="M0 9l44 5M15 0l5 28M32 0l-3 28" stroke="#ffffff" strokeWidth="3" /><path d="M0 9l44 5" stroke="#d8d8d8" strokeWidth=".6" /></>,
  dark: <><rect width="44" height="28" fill="#15181d" /><path d="M0 21c12-5 18 4 44-5v12H0Z" fill="#232b36" /><path d="M0 9l44 5M15 0l5 28M32 0l-3 28" stroke="#3b424d" strokeWidth="2" /></>,
  offline: <><rect width="44" height="28" fill="var(--spatial-elevated)" /><path d="M5 5l12-2 5 5-6 8-7-1ZM26 6l13-1 2 9-9 8-6-7Z" fill="var(--spatial-border-2)" /><path d="M0 14h44M14.5 0v28M29 0v28" stroke="var(--spatial-muted)" strokeWidth=".6" opacity=".6" /></>,
  external: <><rect width="44" height="28" fill="var(--spatial-surface)" /><circle cx="22" cy="14" r="8" fill="none" stroke="var(--spatial-text-2)" strokeWidth="1.4" /><path d="M14 14h16M22 6c5 5 5 11 0 16-5-5-5-11 0-16Z" fill="none" stroke="var(--spatial-text-2)" strokeWidth="1.2" /></>,
};

function Option({ group, value, label, checked, onSelect }: { group: string; value: keyof typeof THUMBNAILS; label: string; checked: boolean; onSelect(): void }) {
  return <label className="spatial-basemap-option" title={label}>
    <input type="radio" name={group} value={value} checked={checked} onChange={onSelect} onClick={checked ? onSelect : undefined} />
    <svg aria-hidden="true" viewBox="0 0 44 28" preserveAspectRatio="xMidYMid slice">{THUMBNAILS[value]}</svg>
    <span>{label}</span>
  </label>;
}

export function BasemapSwitcher({ view, onRemoveExternal }: { view: BasemapView; onRemoveExternal?(): void }) {
  const text = useText();
  const group = useId();
  const [asking, setAsking] = useState(false);
  const { source, external } = view;
  const close = () => setAsking(false);
  useEscapeLayer(asking, close);
  const element = useOutsideClose(asking, close);
  const externalShown = source.kind === "external";
  return <div ref={element} className="spatial-basemap">
    <fieldset data-map-inset="top" role="radiogroup" aria-label={text("basemap.title", "배경지도")}>
      {BASEMAPS.map(entry => <Option key={entry.id} group={group} value={entry.id} label={text(`basemap.${entry.id}`, entry.label)} checked={source.kind === "builtin" && source.id === entry.id} onSelect={() => { close(); view.choose(entry.id); }} />)}
      {external ? <Option group={group} value="external" label={text("basemap.external", "지정된 지도")} checked={externalShown} onSelect={() => external.approved ? view.allowExternal() : setAsking(true)} /> : null}
    </fieldset>
    {asking && external && !external.approved ? <div role="dialog" aria-label={text("basemap.askTitle", "지정된 배경지도 허용")} className="spatial-popover spatial-basemap-ask">
      <p>{text("basemap.ask", "이 지도에는 다른 서버의 배경지도가 지정되어 있습니다. 표시하면 아래 서버로 지금 보는 위치가 전송됩니다.")}</p>
      <p className="spatial-mono">{new URL(external.basemap.style_url).host}</p>
      <div className="spatial-row">
        <TextButton tone="primary" onClick={() => { close(); view.allowExternal(); }}>{text("basemap.allow", "허용하고 표시")}</TextButton>
        {onRemoveExternal ? <TextButton tone="plain" onClick={() => { close(); onRemoveExternal(); }}>{text("basemap.remove", "지정 해제")}</TextButton> : null}
        <TextButton tone="plain" onClick={close}>{text("common.cancel", "취소")}</TextButton>
      </div>
    </div> : null}
  </div>;
}
