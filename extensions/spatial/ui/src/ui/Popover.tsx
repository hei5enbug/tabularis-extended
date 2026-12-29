import { useRef, useState, type ReactNode } from "react";
import { useEscapeLayer, useOutsideClose } from "../escape";
import { FocusReturn } from "./FocusReturn";
import { Icon, type IconName } from "./icons";

interface PopoverButtonProps { icon: IconName; label: string; title: string; disabled?: boolean; onOpen?(): void; children(close: () => void): ReactNode }

export function PopoverButton({ icon, label, title, disabled, onOpen, children }: PopoverButtonProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);
  useEscapeLayer(open, close);
  const element = useOutsideClose(open, close);
  const toggle = () => { if (!open) onOpen?.(); setOpen(value => !value); };
  return <div ref={element} className="spatial-popover-anchor">
    <button ref={button} type="button" className="spatial-button spatial-button-soft" title={label} disabled={disabled} aria-expanded={open} aria-haspopup="dialog" onClick={toggle}><Icon name={icon} /><span>{label}</span></button>
    {open ? <div role="dialog" aria-label={title} className="spatial-popover spatial-popover-end"><FocusReturn to={button} />{children(close)}</div> : null}
  </div>;
}
