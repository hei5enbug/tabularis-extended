import { useDeferredValue, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { featureHint, featureTitle, searchText } from "../attributes";
import type { Feature, RowReference } from "../models";
import { formatCount, useText } from "../text";
import { Icon } from "./icons";

const ROW_HEIGHT = 30;
const VISIBLE_ROWS = 8;
const OVERSCAN = 4;

interface FeatureListProps { features: Feature[]; references: RowReference[]; selectedId: string | null; label: string; missingLabel(feature: Feature): string; onSelect(featureId: string): void }

function useMatches(features: Feature[], query: string): number[] {
  const wanted = useDeferredValue(query.trim().toLowerCase());
  const index = useMemo(() => wanted ? features.map(searchText) : null, [features, Boolean(wanted)]);
  return useMemo(() => features.map((_, position) => position).filter(position => !index || index[position].includes(wanted)), [features, index, wanted]);
}

function targetIndex(key: string, active: number, count: number): number | null {
  const last = count - 1;
  const steps: Record<string, number> = { ArrowDown: active + 1, ArrowUp: active - 1, PageDown: active + VISIBLE_ROWS, PageUp: active - VISIBLE_ROWS, Home: 0, End: last };
  return key in steps ? Math.max(0, Math.min(last, steps[key])) : null;
}

export function FeatureList({ features, references, selectedId, label, missingLabel, onSelect }: FeatureListProps) {
  const text = useText();
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [scrollTop, setScrollTop] = useState(0);
  const [active, setActive] = useState(-1);
  const matches = useMatches(features, query);
  const height = Math.min(matches.length, VISIBLE_ROWS) * ROW_HEIGHT;
  const offset = Math.min(scrollTop, Math.max(0, matches.length * ROW_HEIGHT - height));
  const first = Math.max(0, Math.floor(offset / ROW_HEIGHT) - OVERSCAN);
  const rows = matches.slice(first, first + VISIBLE_ROWS + OVERSCAN * 2);
  const scrollTo = (top: number) => { if (list.current) list.current.scrollTop = top; setScrollTop(top); };
  const search = (value: string) => { setQuery(value); setActive(-1); scrollTo(0); };
  const keydown = (event: KeyboardEvent) => {
    if ((event.key === "Enter" || event.key === " ") && matches[active] !== undefined) { event.preventDefault(); onSelect(features[matches[active]].id); return; }
    const next = matches.length ? targetIndex(event.key, active, matches.length) : null;
    if (next === null) return;
    event.preventDefault();
    setActive(next);
    const top = next * ROW_HEIGHT;
    if (top < offset) scrollTo(top);
    else if (top + ROW_HEIGHT > offset + height) scrollTo(top + ROW_HEIGHT - height);
  };
  return <div className="spatial-feature-list">
    <div className="spatial-search">
      <Icon name="search" size={13} />
      <input type="search" value={query} onChange={event => search(event.target.value)} aria-label={text("list.search", "속성 값으로 찾기")} placeholder={text("list.search", "속성 값으로 찾기")} autoComplete="off" spellCheck={false} />
    </div>
    <p className="spatial-hint" role="status">{query.trim()
      ? text("list.found", "{{total}}행 중 {{count}}행을 찾았습니다.", { total: formatCount(features.length), count: formatCount(matches.length) })
      : text("list.total", "{{total}}행", { total: formatCount(features.length) })}</p>
    <div ref={list} role="listbox" tabIndex={0} aria-label={label} aria-activedescendant={active >= first && active < first + rows.length ? `${id}-${active}` : undefined}
      className="spatial-listbox" style={{ height }} onKeyDown={keydown} onScroll={event => setScrollTop(event.currentTarget.scrollTop)}>
      <div role="presentation" style={{ height: matches.length * ROW_HEIGHT }}>
        {rows.map((position, order) => {
          const row = first + order;
          const feature = features[position];
          return <div key={feature.id} id={`${id}-${row}`} role="option" tabIndex={-1} aria-selected={feature.id === selectedId} aria-setsize={matches.length} aria-posinset={row + 1}
            className="spatial-list-row" data-active={row === active || undefined} data-feature-id={feature.id} style={{ top: row * ROW_HEIGHT, height: ROW_HEIGHT }} onClick={() => { setActive(row); onSelect(feature.id); }}>
            <span>{featureTitle(feature, references[position], position)}</span>
            <small>{feature.geometry === null ? missingLabel(feature) : featureHint(feature)}</small>
          </div>;
        })}
      </div>
    </div>
  </div>;
}
