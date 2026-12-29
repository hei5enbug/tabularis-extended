import { useEffect, useId, useRef } from "react";
import { useText } from "../text";

const SRID_CHOICES = [
  { srid: 4326, name: "WGS84 경위도" }, { srid: 3857, name: "웹 메르카토르" }, { srid: 5179, name: "한국 UTM-K" }, { srid: 5186, name: "한국 중부" },
] as const;

export function SridField({ value, required, focus, onChange }: { value: string; required: boolean; focus: boolean; onChange(value: string): void }) {
  const text = useText();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (focus) input.current?.focus(); }, [focus]);
  return <div className="spatial-field">
    <label htmlFor={id}>{text("open.srid", "좌표계(SRID)")}</label>
    {required ? <p className="spatial-hint" id={`${id}-hint`}>{text("open.sridHint", "이 데이터에는 좌표계가 지정되어 있지 않습니다. 좌표를 만들 때 쓴 좌표계를 골라 주세요.")}</p> : null}
    <div className="spatial-chips">{SRID_CHOICES.map(choice => <button key={choice.srid} type="button" aria-pressed={value === String(choice.srid)} onClick={() => onChange(String(choice.srid))}>{choice.name}<small>{choice.srid}</small></button>)}</div>
    <input ref={input} id={id} inputMode="numeric" autoComplete="off" value={value} aria-describedby={required ? `${id}-hint` : undefined} placeholder={text("open.sridPlaceholder", "SRID 번호 직접 입력")} onChange={event => onChange(event.target.value)} />
  </div>;
}
