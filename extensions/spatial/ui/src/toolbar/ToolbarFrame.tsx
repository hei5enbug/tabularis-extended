import { useRef, type CSSProperties, type ReactNode } from "react";
import sharedCss from "../shared.css?inline";
import toolbarCss from "../toolbar.css?inline";
import { useEscapeLayer, useOutsideClose } from "../escape";
import type { FailureInfo } from "../messages";
import { useText } from "../text";
import { IconButton } from "../ui/button";
import { FocusReturn } from "../ui/FocusReturn";
import { Icon } from "../ui/icons";
import { useFloating } from "./use-floating";

interface ToolbarFrameProps {
  variables: CSSProperties;
  label: string;
  title?: string;
  busy?: boolean;
  disabled?: boolean;
  failure: FailureInfo | null;
  options?: { open: boolean; onToggle(): void; content: ReactNode };
  onStart(): void;
  onDismiss(): void;
}

export function ToolbarFrame({ variables, label, title, busy = false, disabled = false, failure, options, onStart, onDismiss }: ToolbarFrameProps) {
  const text = useText();
  const open = options?.open === true;
  const shown = open || failure !== null;
  const dismiss = () => open ? options.onToggle() : onDismiss();
  const anchor = useOutsideClose(shown, dismiss);
  useEscapeLayer(shown, dismiss);
  const floating = useFloating(anchor, shown);
  const caret = useRef<HTMLButtonElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  return <div ref={anchor} className="spatial-toolbar" style={variables}>
    <style>{sharedCss + toolbarCss}</style>
    <div className="spatial-toolbar-buttons">
      <button ref={main} type="button" disabled={disabled || busy} aria-busy={busy || undefined} title={title} onClick={onStart}>{busy ? <span className="spatial-spinner" aria-hidden="true" /> : <Icon name="pin" size={12} />}<span>{label}</span></button>
      {options ? <button ref={caret} type="button" className="spatial-toolbar-caret" aria-label={text("open.title", "지도 열기 옵션")} title={text("open.title", "지도 열기 옵션")} aria-haspopup="dialog" aria-expanded={open} onClick={options.onToggle}><Icon name="chevron" size={12} /></button> : null}
    </div>
    {shown ? <div ref={floating} className="spatial-floating" role={open ? "dialog" : undefined} aria-label={open ? text("open.title", "지도 열기 옵션") : undefined}>
      <FocusReturn to={options ? caret : main} />
      {open ? options.content : <div className="spatial-floating-error"><p role="alert" title={failure?.code ?? undefined}>{failure?.text}</p><IconButton icon="close" label={text("common.dismiss", "알림 닫기")} onClick={onDismiss} /></div>}
    </div> : null}
  </div>;
}
