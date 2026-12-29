import { createContext, useCallback, useContext, useEffect, useRef } from "react";

type Register = (close: () => void) => () => void;
export const EscapeContext = createContext<Register>(() => () => {});

export function useEscapeRoot(): Register {
  const layers = useRef<(() => void)[]>([]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const close = layers.current[layers.current.length - 1];
      if (event.key !== "Escape" || event.isComposing || !close) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, []);
  return useCallback(close => {
    layers.current = [...layers.current, close];
    return () => { layers.current = layers.current.filter(value => value !== close); };
  }, []);
}

export function useEscapeLayer(open: boolean, close: () => void): void {
  const register = useContext(EscapeContext);
  const latest = useRef(close);
  useEffect(() => { latest.current = close; });
  useEffect(() => open ? register(() => latest.current()) : undefined, [open, register]);
}

export function useOutsideClose(open: boolean, close: () => void) {
  const element = useRef<HTMLDivElement>(null);
  const latest = useRef(close);
  useEffect(() => { latest.current = close; });
  useEffect(() => {
    if (!open) return;
    const pointer = (event: PointerEvent) => { if (!element.current?.contains(event.target as Node)) latest.current(); };
    window.addEventListener("pointerdown", pointer, true);
    return () => window.removeEventListener("pointerdown", pointer, true);
  }, [open]);
  return element;
}
