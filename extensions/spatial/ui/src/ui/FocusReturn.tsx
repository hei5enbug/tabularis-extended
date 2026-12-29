import { useLayoutEffect, useRef, type RefObject } from "react";

export function FocusReturn({ to }: { to: RefObject<HTMLElement | null> }) {
  const marker = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const layer = marker.current?.parentElement;
    return () => { if (layer?.contains(document.activeElement)) to.current?.focus(); };
  }, [to]);
  return <span ref={marker} hidden />;
}
