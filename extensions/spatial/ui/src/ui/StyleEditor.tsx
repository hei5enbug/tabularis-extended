import { useEffect, useId, useRef, useState } from "react";
import type { Style } from "../models";
import { LAYER_COLORS, type ResolvedStyle } from "../palette";
import { useText } from "../text";

const COMMIT_DELAY_MS = 250;
export interface GeometryKinds { point: boolean; line: boolean; polygon: boolean }

interface StyleEditorProps { style: ResolvedStyle; kinds: GeometryKinds; onPreview(style: ResolvedStyle): void; onCommit(style: Style): Promise<unknown> }

export function mainColor(style: ResolvedStyle, kinds: GeometryKinds): string {
  return (kinds.point ? style.point : kinds.line ? style.line : style.polygon).color.slice(0, 7);
}

function useDraftStyle({ style, onPreview, onCommit }: StyleEditorProps) {
  const [draft, setDraft] = useState<ResolvedStyle | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<(() => void) | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); pending.current?.(); }, []);
  const change = (next: ResolvedStyle) => {
    setDraft(next);
    onPreview(next);
    if (timer.current) clearTimeout(timer.current);
    const commit = () => {
      pending.current = null;
      void onCommit(next).finally(() => setDraft(current => current === next ? null : current));
    };
    pending.current = commit;
    timer.current = setTimeout(commit, COMMIT_DELAY_MS);
  };
  return { shown: draft ?? style, change };
}

function Slider({ label, value, min, max, step, unit, onChange }: { label: string; value: number; min: number; max: number; step: number; unit: string; onChange(value: number): void }) {
  const id = useId();
  return <div className="spatial-slider">
    <label htmlFor={id}>{label}</label>
    <input id={id} type="range" min={min} max={max} step={step} value={value} aria-valuetext={`${value}${unit}`} onChange={event => onChange(event.target.valueAsNumber)} />
    <output htmlFor={id}>{value}{unit}</output>
  </div>;
}

export function StyleEditor(props: StyleEditorProps) {
  const text = useText();
  const { shown, change } = useDraftStyle(props);
  const { kinds } = props;
  const { point, line, polygon } = shown;
  const color = mainColor(shown, kinds);
  const opacity = Math.round((kinds.polygon ? polygon.opacity : kinds.point ? point.opacity : line.opacity) * 100);
  const setColor = (value: string) => change({ point: { ...point, color: value }, line: { ...line, color: value }, polygon: { ...polygon, color: value } });
  const setOpacity = (value: number) => change(kinds.polygon
    ? { ...shown, polygon: { ...polygon, opacity: value / 100 } }
    : { ...shown, point: { ...point, opacity: value / 100 }, line: { ...line, opacity: value / 100 } });
  return <div className="spatial-style" role="group" aria-label={text("style.title", "표시 스타일")}>
    <div className="spatial-swatches" role="group" aria-label={text("style.color", "색상")}>
      {LAYER_COLORS.map((value, index) => <button key={value} type="button" aria-label={text("style.colorOption", "색상 {{number}}", { number: index + 1 })} aria-pressed={value === color} style={{ background: value }} onClick={() => setColor(value)} />)}
      <input type="color" value={color} aria-label={text("style.customColor", "직접 고르기")} title={text("style.customColor", "직접 고르기")} onChange={event => setColor(event.target.value)} />
    </div>
    <Slider label={kinds.polygon ? text("style.fillOpacity", "채우기 진하기") : text("style.opacity", "진하기")} value={opacity} min={0} max={100} step={5} unit="%" onChange={setOpacity} />
    {kinds.point ? <Slider label={text("style.radius", "점 크기")} value={point.radius} min={1} max={40} step={1} unit="px" onChange={value => change({ ...shown, point: { ...point, radius: value } })} /> : null}
    {kinds.line ? <Slider label={text("style.width", "선 굵기")} value={line.width} min={1} max={20} step={1} unit="px" onChange={value => change({ ...shown, line: { ...line, width: value } })} /> : null}
  </div>;
}
