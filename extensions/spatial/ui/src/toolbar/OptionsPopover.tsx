import { useId } from "react";
import type { FailureInfo } from "../messages";
import type { MapState } from "../models";
import { sridName } from "../geo";
import { useText } from "../text";
import { IconButton, TextButton } from "../ui/button";
import { Choice, ChoiceGroup } from "../ui/choice";
import { SridField } from "../ui/SridField";
import { needsSrid, type ColumnChoice, type OpenOptions, type SourceMode } from "./source";

export interface OptionsPopoverProps {
  mode: SourceMode;
  tableName: string | null;
  columns: ColumnChoice[] | null;
  column: ColumnChoice | null;
  options: OpenOptions;
  maps: MapState[] | null;
  busy: boolean;
  failure: FailureInfo | null;
  askSrid: boolean;
  onMode(mode: SourceMode): void;
  onColumn(index: number): void;
  onOptions(options: Partial<OpenOptions>): void;
  onOpen(): void;
  onClose(): void;
}

function AdvancedOptions({ mode, required, options, onOptions }: { mode: SourceMode; required: boolean; options: OpenOptions; onOptions(options: Partial<OpenOptions>): void }) {
  const text = useText();
  const id = useId();
  return <details className="spatial-advanced">
    <summary>{text("open.advanced", "고급")}</summary>
    {required ? null : <SridField value={options.sourceSrid} required={false} focus={false} onChange={sourceSrid => onOptions({ sourceSrid })} />}
    {mode === "table" ? <div className="spatial-field">
      <label htmlFor={id}>{text("open.sridFilter", "표시할 행의 SRID")}</label>
      <input id={id} inputMode="numeric" autoComplete="off" value={options.sridFilter} aria-describedby={`${id}-hint`} onChange={event => onOptions({ sridFilter: event.target.value })} />
      <p className="spatial-hint" id={`${id}-hint`}>{text("open.sridFilterHint", "여러 좌표계가 섞인 테이블에서 한 좌표계의 행만 표시합니다. 0은 좌표계가 없는 행입니다.")}</p>
    </div> : null}
    <label className="spatial-choice"><input type="checkbox" checked={options.longitudeMode === "shortest"} onChange={event => onOptions({ longitudeMode: event.target.checked ? "shortest" : "preserve" })} /><span>{text("open.dateline", "날짜변경선을 넘는 선과 면을 짧은 쪽으로 잇기")}</span></label>
    <label className="spatial-choice"><input type="checkbox" checked={options.skipInvalid} onChange={event => onOptions({ skipInvalid: event.target.checked })} /><span>{text("open.skipInvalid", "표시할 수 없는 행 건너뛰기")}</span></label>
  </details>;
}

export function OptionsPopover(props: OptionsPopoverProps) {
  const text = useText();
  const group = useId();
  const { mode, tableName, columns, column, options, maps, busy, failure, askSrid, onMode, onColumn, onOptions, onOpen, onClose } = props;
  const required = Boolean(column && needsSrid(mode, column));
  return <div className="spatial-options">
    <div className="spatial-options-head"><h3>{text("open.title", "지도 열기 옵션")}</h3><IconButton icon="close" label={text("common.close", "닫기")} onClick={onClose} /></div>
    {tableName ? <ChoiceGroup label={text("open.data", "데이터")}>
      <Choice name={`${group}-mode`} checked={mode === "query_result"} disabled={busy} onSelect={() => onMode("query_result")}>{text("open.result", "결과")}<small>{text("open.resultHint", "지금 보이는 조회 결과")}</small></Choice>
      <Choice name={`${group}-mode`} checked={mode === "table"} disabled={busy} onSelect={() => onMode("table")}>{text("open.table", "테이블")}<small>{text("open.tableHint", "{{table}}에서 새로 조회", { table: tableName })}</small></Choice>
    </ChoiceGroup> : null}
    {columns && columns.length > 1 ? <ChoiceGroup label={text("open.column", "공간 열")}>
      {columns.map(value => <Choice key={value.column_index} name={`${group}-column`} checked={column?.column_index === value.column_index} disabled={busy} onSelect={() => onColumn(value.column_index)}>{value.name}<small>{text("open.columnHint", "{{index}}번째 열, {{srid}}", { index: value.column_index + 1, srid: value.srid || value.sampleSrid ? sridName(value.srid ?? value.sampleSrid) : value.native_type === "geography" ? "경위도" : "좌표계 정보 없음" })}</small></Choice>)}
    </ChoiceGroup> : null}
    {columns?.length === 0 ? <p className="spatial-hint" role="status">{text("open.noColumn", "지도에 표시할 수 있는 공간 열이 없습니다.")}</p> : null}
    {required ? <SridField value={options.sourceSrid} required focus={askSrid} onChange={sourceSrid => onOptions({ sourceSrid })} /> : null}
    <ChoiceGroup label={text("open.target", "지도 추가 위치")}>
      <Choice name={`${group}-target`} checked={!options.targetMap} disabled={busy} onSelect={() => onOptions({ targetMap: "" })}>{text("open.newMap", "새 지도")}</Choice>
      {maps?.map(map => <Choice key={map.map_id} name={`${group}-target`} checked={options.targetMap === map.map_id} disabled={busy} onSelect={() => onOptions({ targetMap: map.map_id })}>{map.name}<small>{text("saved.layers", "레이어 {{count}}개", { count: map.layers.length })}</small></Choice>)}
    </ChoiceGroup>
    <AdvancedOptions mode={mode} required={required} options={options} onOptions={onOptions} />
    {failure ? <p className="spatial-inline-error" role="alert" title={failure.code ?? undefined}>{failure.text}</p> : null}
    <div className="spatial-row"><TextButton tone="primary" disabled={busy || !column} onClick={onOpen}>{busy ? text("open.busy", "여는 중") : text("open.submit", "지도 열기")}</TextButton></div>
  </div>;
}
