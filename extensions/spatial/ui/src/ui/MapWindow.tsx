import type { ReactNode } from "react";
import sharedCss from "../shared.css?inline";
import windowCss from "../styles.css?inline";
import { EscapeContext, useEscapeRoot } from "../escape";
import { useHostText, useHostTheme } from "../host";
import { TextContext } from "../text";

const WIDE_ENOUGH = 820;

export function startsWithPanel(): boolean { return window.innerWidth >= WIDE_ENOUGH; }

export function MapWindow({ pluginId, label, children }: { pluginId: string; label: string; children: ReactNode }) {
  const { variables } = useHostTheme();
  const text = useHostText(pluginId);
  const register = useEscapeRoot();
  return <TextContext.Provider value={text}><EscapeContext.Provider value={register}>
    <style>{sharedCss + windowCss}</style>
    <section className="spatial-map-modal" style={variables} aria-label={label}>{children}</section>
  </EscapeContext.Provider></TextContext.Provider>;
}
