import { usePluginConnection, usePluginModal, type SlotComponentProps } from "@tabularis/plugin-api";
import { useId, useState, type FormEvent } from "react";
import { CompatMapModal } from "./compat-map";
import { EscapeContext, useEscapeRoot } from "./escape";
import { useHostText, useHostTheme } from "./host";
import { TextContext, useText } from "./text";
import { ToolbarFrame } from "./toolbar/ToolbarFrame";
import { MapWindow } from "./ui/MapWindow";

export { CompatMapModal };

const CONNECTION_CHANGED = "활성 연결이 바뀌어 지도 조회를 시작할 수 없습니다. 테이블을 열 연결을 다시 선택해 주세요.";

function tableSchema(contextSchema: string | null | undefined, activeSchema: string | null): string {
  return contextSchema || activeSchema || "public";
}

export function CompatToolbar(props: SlotComponentProps) {
  const active = usePluginConnection();
  const modal = usePluginModal();
  const text = useHostText(props.pluginId);
  const { variables } = useHostTheme();
  const register = useEscapeRoot();
  const driver = props.context.driver ?? active.driver;
  const connectionId = props.context.connectionId ?? active.connectionId;
  if (typeof driver !== "string" || !["postgres", "postgresql"].includes(driver.toLowerCase()) || !connectionId) return null;
  const activeForSlot = active.connectionId === connectionId;
  const contextTable = typeof props.context.tableName === "string" ? props.context.tableName : "";
  const inactive = text("compat.inactive", "테이블 연결을 활성화하면 지도를 열 수 있습니다.");
  const open = () => modal.openModal({
    title: text("map.title", "공간 지도"),
    size: "xl",
    content: contextTable
      ? <CompatMapModal pluginId={props.pluginId} schema={tableSchema(props.context.schema, active.schema)} table={contextTable} connectionId={connectionId} />
      : <CompatTablePicker pluginId={props.pluginId} initialSchema={tableSchema(undefined, active.schema)} connectionId={connectionId} />,
  });
  return <TextContext.Provider value={text}><EscapeContext.Provider value={register}>
    <ToolbarFrame variables={variables} label={text("map.button", "지도")} title={activeForSlot ? undefined : inactive} disabled={!activeForSlot} failure={null} onStart={open} onDismiss={() => {}} />
    {activeForSlot ? null : <span role="status" className="spatial-sr-only">{inactive}</span>}
  </EscapeContext.Provider></TextContext.Provider>;
}

interface PickerProps { pluginId: string; initialSchema: string; connectionId: string }

function CompatTablePicker(props: PickerProps) {
  const [target, setTarget] = useState<{ schema: string; table: string } | null>(null);
  if (target) return <CompatMapModal pluginId={props.pluginId} {...target} connectionId={props.connectionId} />;
  return <MapWindow pluginId={props.pluginId} label="지도 테이블 선택"><TableForm {...props} onPick={setTarget} /></MapWindow>;
}

function TableForm({ initialSchema, connectionId, onPick }: PickerProps & { onPick(target: { schema: string; table: string }): void }) {
  const text = useText();
  const active = usePluginConnection();
  const id = useId();
  const [schema, setSchema] = useState(initialSchema);
  const [table, setTable] = useState("");
  const changed = active.connectionId !== connectionId;
  const ready = !changed && Boolean(schema.trim()) && Boolean(table.trim());
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (ready) onPick({ schema: schema.trim(), table: table.trim() });
  };
  return <form className="spatial-table-form" aria-label={text("picker.form", "지도 테이블")} onSubmit={submit}>
    <h2>{text("picker.title", "지도로 볼 테이블을 골라 주세요")}</h2>
    <p className="spatial-hint">{text("picker.hint", "PostGIS 공간 열이 있는 테이블 이름을 입력하면 바로 지도에 표시합니다.")}</p>
    <div className="spatial-field"><label htmlFor={`${id}-schema`}>{text("picker.schema", "스키마")}</label><input id={`${id}-schema`} value={schema} autoComplete="off" spellCheck={false} onChange={event => setSchema(event.target.value)} required /></div>
    <div className="spatial-field"><label htmlFor={`${id}-table`}>{text("picker.table", "테이블")}</label><input id={`${id}-table`} value={table} autoComplete="off" spellCheck={false} autoFocus onChange={event => setTable(event.target.value)} required /></div>
    {changed ? <p role="alert" className="spatial-inline-error">{CONNECTION_CHANGED}</p> : null}
    <div className="spatial-row"><button type="submit" className="spatial-button spatial-button-primary" disabled={!ready}>{text("open.submit", "지도 열기")}</button></div>
  </form>;
}
