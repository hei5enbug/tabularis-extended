import { useState } from "react";
import { attributesAsText, isSpatialValue, plainAttributes, valueText, type Attribute, type SpatialValue } from "../attributes";
import { geometryName, geometrySummary, sridName } from "../geo";
import { copyToClipboard } from "../host";
import type { Geometry } from "../models";
import { useText } from "../text";
import { IconButton, TextButton } from "./button";

interface FeatureDetailsProps { title: string; geometry: Geometry | null; attributes: Attribute[]; srid?: number | null; latest?: boolean; onLatest?: (() => void) | null; onClose(): void; onError(error: unknown): void }

const COPIED_MS = 2000;

function CopyButton({ attributes, onError }: { attributes: Attribute[]; onError(error: unknown): void }) {
  const text = useText();
  const [copied, setCopied] = useState(false);
  const copy = () => void copyToClipboard(attributesAsText(attributes)).then(() => { setCopied(true); setTimeout(() => setCopied(false), COPIED_MS); }).catch(onError);
  return <TextButton icon="copy" onClick={copy}>{copied ? text("details.copied", "복사했습니다") : text("details.copy", "속성 복사")}</TextButton>;
}

function AttributeValue({ value }: { value: Attribute["value"] }) {
  if (value === null) return <span className="spatial-null">NULL</span>;
  return <>{valueText(value)}</>;
}

function RawValues({ values }: { values: { name: string; value: SpatialValue }[] }) {
  const text = useText();
  if (!values.length) return null;
  return <details className="spatial-raw">
    <summary>{text("details.raw", "원본 좌표 값(EWKB)")}</summary>
    {values.map(({ name, value }) => <div key={name}><p>{name}{value.dimensions ? ` (${value.dimensions})` : ""}</p><pre>{value.value}</pre></div>)}
  </details>;
}

export function FeatureDetails({ title, geometry, attributes, srid, latest = false, onLatest, onClose, onError }: FeatureDetailsProps) {
  const text = useText();
  const spatial = attributes.flatMap(({ name, value }) => isSpatialValue(value) ? [{ name, value }] : []);
  const originalSrid = srid ?? spatial.find(({ value }) => value.srid)?.value.srid;
  return <section className="spatial-details" aria-label={text("details.title", "선택한 항목")}>
    <div className="spatial-details-head"><h3 title={title}>{title}</h3><IconButton icon="close" label={text("details.clear", "선택 해제")} onClick={onClose} /></div>
    <dl className="spatial-geometry">
      <div><dt>{text("details.shape", "도형")}</dt><dd>{geometryName(geometry)}</dd></div>
      <div><dt>{text("details.place", "위치")}</dt><dd>{geometrySummary(geometry)}</dd></div>
      <div><dt>{text("details.srid", "원본 좌표계")}</dt><dd>{sridName(originalSrid)}</dd></div>
    </dl>
    {latest ? <p className="spatial-hint" role="status">{text("details.latestNote", "방금 다시 조회한 값입니다. 지도와 목록은 처음 불러온 데이터를 그대로 보여 줍니다.")}</p> : null}
    <div className="spatial-table-scroll"><table><tbody>{plainAttributes(attributes).map(({ name, value }, index) => <tr key={index}><th scope="row">{name}</th><td><AttributeValue value={value} /></td></tr>)}</tbody></table></div>
    <div className="spatial-row">
      <CopyButton attributes={attributes} onError={onError} />
      {onLatest ? <TextButton icon="refresh" onClick={onLatest}>{text("details.latest", "최신 행 조회")}</TextButton> : null}
    </div>
    <RawValues values={spatial} />
  </section>;
}

export function EmptyDetails() {
  const text = useText();
  return <p className="spatial-hint spatial-details-empty">{text("details.empty", "지도나 목록에서 항목을 선택하면 속성이 표시됩니다.")}</p>;
}
