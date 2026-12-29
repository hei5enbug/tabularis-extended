import { useEffect, useState, type ReactNode } from "react";
import { BASEMAPS } from "../basemaps";
import type { BasemapView } from "../hooks/use-basemap";
import type { FailureInfo } from "../messages";
import { useText } from "../text";
import { IconButton, TextButton } from "./button";

const NOTICE_MS = 5000;

export function FailureMessage({ failure, onRetry, onDismiss }: { failure: FailureInfo; onRetry?(): void; onDismiss?(): void }) {
  const text = useText();
  return <div className="spatial-message spatial-message-error">
    <p role="alert" title={failure.code ?? undefined}>{failure.text}</p>
    {onRetry ? <TextButton icon="refresh" onClick={onRetry}>{text("common.retry", "다시 시도")}</TextButton> : null}
    {onDismiss ? <IconButton icon="close" label={text("common.dismiss", "알림 닫기")} onClick={onDismiss} /> : null}
  </div>;
}

export function NoticeMessage({ children, onDismiss }: { children: ReactNode; onDismiss(): void }) {
  const text = useText();
  useEffect(() => {
    const timer = setTimeout(onDismiss, NOTICE_MS);
    return () => clearTimeout(timer);
  }, [children, onDismiss]);
  return <div className="spatial-message">
    <p role="status">{children}</p>
    <IconButton icon="close" label={text("common.dismiss", "알림 닫기")} onClick={onDismiss} />
  </div>;
}

export function BasemapNotice({ view }: { view: BasemapView }) {
  const text = useText();
  const [dismissed, setDismissed] = useState(false);
  if (view.phase !== "failed" || dismissed) return null;
  const { source } = view;
  const name = source.kind === "external" ? "지정된 지도" : BASEMAPS.find(entry => entry.id === source.id)?.label ?? "";
  return <div className="spatial-message">
    <p role="status">{text("basemap.failed", "{{name}} 배경을 불러오지 못해 오프라인 배경으로 표시합니다.", { name })}</p>
    <TextButton icon="refresh" onClick={view.retry}>{text("common.retry", "다시 시도")}</TextButton>
    <IconButton icon="close" label={text("common.dismiss", "알림 닫기")} onClick={() => setDismissed(true)} />
  </div>;
}

export function StageMessage({ title, hint, busy = false }: { title: string; hint?: string; busy?: boolean }) {
  return <div className="spatial-stage-message" role="status">
    {busy ? <span className="spatial-spinner" aria-hidden="true" /> : null}
    <strong>{title}</strong>
    {hint ? <p>{hint}</p> : null}
  </div>;
}
