import { useState, type FormEvent, type ReactNode } from "react";
import { useEscapeLayer } from "../escape";
import type { LayerState, MapState } from "../models";
import { formatCount, useText } from "../text";
import { IconButton, TextButton } from "./button";
import { PopoverButton } from "./Popover";

export interface RowCounts { total: number; shown: number; partial: boolean }

export function CountSummary({ counts, loading }: { counts: RowCounts | null; loading: boolean }) {
  const text = useText();
  const values = counts ? { total: formatCount(counts.total), shown: formatCount(counts.shown) } : undefined;
  return <p className="spatial-count" role="status" aria-label={text("map.count", "표시한 행 수")} data-loading={loading || undefined}>
    {loading ? <><span className="spatial-spinner" aria-hidden="true" /><span>{text("map.loading", "불러오는 중")}</span></> : null}
    {values ? <span>{counts!.partial ? text("map.countPartial", "처음 {{total}}행 중 {{shown}}개 표시", values) : text("map.countAll", "{{total}}행 중 {{shown}}개 표시", values)}</span> : null}
  </p>;
}

export function MapName({ name, onRename }: { name: string; onRename(name: string): void }) {
  const text = useText();
  const [draft, setDraft] = useState<string | null>(null);
  const cancel = () => setDraft(null);
  useEscapeLayer(draft !== null, cancel);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next = draft?.trim();
    if (next && next !== name) onRename(next);
    cancel();
  };
  if (draft === null) return <h2 className="spatial-map-name"><button type="button" title={text("map.rename", "클릭하여 이름 바꾸기")} onClick={() => setDraft(name)}>{name}</button></h2>;
  return <form className="spatial-map-name" onSubmit={submit}>
    <input autoFocus value={draft} maxLength={256} aria-label={text("map.name", "지도 이름")} onChange={event => setDraft(event.target.value)} onFocus={event => event.target.select()} />
    <TextButton tone="primary" onClick={submit}>{text("common.apply", "확인")}</TextButton>
    <IconButton icon="close" label={text("common.cancel", "취소")} onClick={cancel} />
  </form>;
}

export function SavedMapsButton({ maps, currentId, onLoad, onOpen }: { maps: MapState[] | null; currentId: string; onLoad(): void; onOpen(mapId: string): void }) {
  const text = useText();
  const title = text("saved.title", "저장된 지도");
  const others = maps?.filter(map => map.map_id !== currentId);
  return <PopoverButton icon="folder" label={text("saved.open", "다른 지도")} title={title} onOpen={onLoad}>{close => <>
    <h3>{title}</h3>
    {!others ? <p className="spatial-hint" role="status">{text("saved.loading", "목록을 불러오는 중입니다.")}</p> : null}
    {others?.length === 0 ? <p className="spatial-hint">{text("saved.empty", "저장된 다른 지도가 없습니다.")}</p> : null}
    {others?.length ? <ul className="spatial-menu">{others.map(map => <li key={map.map_id}><button type="button" onClick={() => { close(); onOpen(map.map_id); }}><span>{map.name}</span><small>{text("saved.layers", "레이어 {{count}}개", { count: map.layers.length })}</small></button></li>)}</ul> : null}
  </>}</PopoverButton>;
}

export function ExportButton({ layers, nameOf, busy, onExport }: { layers: LayerState[]; nameOf(layer: LayerState): string; busy: boolean; onExport(layer: LayerState): void }) {
  const text = useText();
  const label = text("export.button", "내보내기");
  if (layers.length < 2) return <TextButton icon="download" title={label} disabled={busy || !layers.length} onClick={() => onExport(layers[0])}>{label}</TextButton>;
  const title = text("export.title", "GeoJSON으로 내보낼 레이어");
  return <PopoverButton icon="download" label={label} title={title} disabled={busy}>{close => <>
    <h3>{title}</h3>
    <ul className="spatial-menu">{layers.map(layer => <li key={layer.layer_id}><button type="button" onClick={() => { close(); onExport(layer); }}><span>{nameOf(layer)}</span></button></li>)}</ul>
  </>}</PopoverButton>;
}

export function MapHeader({ children }: { children: ReactNode }) { return <header className="spatial-header">{children}</header>; }
