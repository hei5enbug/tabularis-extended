import type { ReactNode } from "react";

export function Choice({ name, checked, disabled, onSelect, children }: { name: string; checked: boolean; disabled?: boolean; onSelect(): void; children: ReactNode }) {
  return <label className="spatial-choice"><input type="radio" name={name} checked={checked} disabled={disabled} onChange={onSelect} /><span>{children}</span></label>;
}

export function ChoiceGroup({ label, children }: { label: string; children: ReactNode }) {
  return <fieldset role="radiogroup" className="spatial-choice-group" aria-label={label}><legend>{label}</legend><div>{children}</div></fieldset>;
}
