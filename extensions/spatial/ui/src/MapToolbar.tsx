import { usePluginService, type ServiceCapabilities, type SlotComponentProps } from "@tabularis/plugin-api";
import { useCallback, useEffect, useRef, useState } from "react";
import { EscapeContext, useEscapeRoot } from "./escape";
import { useHostText, useHostTheme } from "./host";
import { listMaps } from "./hooks/use-saved-maps";
import { mapWindows } from "./map-windows";
import { describeFailure, type FailureInfo } from "./messages";
import { SpatialUiError, safeInteger, type MapState } from "./models";
import { isAborted } from "./service";
import { TextContext } from "./text";
import { OptionsPopover } from "./toolbar/OptionsPopover";
import { buildSource, DEFAULT_OPTIONS, loadColumns, needsSrid, openMap, type ColumnChoice, type OpenOptions, type SourceMode } from "./toolbar/source";
import { ToolbarFrame } from "./toolbar/ToolbarFrame";

export function MapToolbar(props: SlotComponentProps) {
  const { connectionId, resultId, resultSetIndex, resultGeneration } = props.context;
  if (!connectionId || !resultId || !safeInteger(resultSetIndex)) return null;
  return <ResultMapButton key={JSON.stringify([connectionId, resultId, resultSetIndex, resultGeneration])} {...props} />;
}

type ColumnsByMode = Partial<Record<SourceMode, ColumnChoice[]>>;

function useResultColumns(service: ReturnType<typeof usePluginService>, context: SlotComponentProps["context"]) {
  const [capabilities, setCapabilities] = useState<ServiceCapabilities | null>(null);
  const [columns, setColumns] = useState<ColumnsByMode>({});
  const latest = useRef(context);
  useEffect(() => { latest.current = context; });
  useEffect(() => {
    const controller = new AbortController();
    const detect = async () => {
      const value = await service.capabilities(latest.current.connectionId ?? "");
      if (controller.signal.aborted || value.spatial_v1 !== true || !value.operations.includes("map.open")) return;
      const found = await loadColumns(service, latest.current, "query_result", controller.signal);
      setCapabilities(value);
      setColumns(previous => ({ ...previous, query_result: found }));
    };
    void detect().catch(error => { if (!isAborted(error)) console.error("[spatial] the result was not checked for spatial columns", error); });
    return () => controller.abort();
  }, [service]);
  return { capabilities, columns, setColumns };
}

function useTasks() {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<FailureInfo | null>(null);
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  const run = useCallback((task: (signal: AbortSignal) => Promise<void>) => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setFailure(null);
    void task(controller.signal)
      .catch(error => { if (!controller.signal.aborted && !isAborted(error)) setFailure(describeFailure(error)); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
  }, []);
  const cancel = useCallback(() => { current.current?.abort(); setBusy(false); }, []);
  return { busy, failure, setFailure, run, cancel };
}

function ResultMapButton({ context, pluginId }: SlotComponentProps) {
  const service = usePluginService();
  const text = useHostText(pluginId);
  const { variables } = useHostTheme();
  const register = useEscapeRoot();
  const { capabilities, columns, setColumns } = useResultColumns(service, context);
  const { busy, failure, setFailure, run, cancel } = useTasks();
  const mapList = useTasks();
  const [open, setOpen] = useState(false);
  const [askSrid, setAskSrid] = useState(false);
  const [mode, setMode] = useState<SourceMode>("query_result");
  const [picked, setPicked] = useState<Partial<Record<SourceMode, number>>>({});
  const [options, setOptions] = useState<OpenOptions>(DEFAULT_OPTIONS);
  const [maps, setMaps] = useState<MapState[] | null>(null);
  const target = useRef<string | null>(null);
  const { cancel: stopList } = mapList;
  useEffect(() => mapWindows.subscribe(() => {
    if (!target.current || !mapWindows.isOpen(target.current)) return;
    stopList();
    setOpen(false);
    setAskSrid(false);
    setFailure(null);
  }), [stopList, setFailure]);
  const close = () => { cancel(); mapList.cancel(); setOpen(false); setAskSrid(false); setFailure(null); };

  if (!capabilities || !columns.query_result?.length) return null;
  const available = columns[mode] ?? null;
  const column = available?.find(value => value.column_index === picked[mode]) ?? available?.[0] ?? null;
  const change = (next: Partial<OpenOptions>) => setOptions(previous => ({ ...previous, ...next }));
  const showOptions = () => {
    setOpen(true);
    setFailure(null);
    mapList.run(async signal => setMaps(await listMaps(service, signal)));
  };
  const start = () => {
    if (!column) return;
    if (!open && needsSrid(mode, column) && !options.sourceSrid.trim()) { showOptions(); setAskSrid(true); return; }
    run(async signal => {
      if (!capabilities.gui_instance_id) throw new SpatialUiError("GUI_UNAVAILABLE", "지도를 표시할 앱 창을 찾지 못했습니다.");
      await openMap(service, context, capabilities.gui_instance_id, buildSource(mode, context, column, options), options.targetMap, signal, mapId => { target.current = mapId; });
      if (!signal.aborted) { setOpen(false); setAskSrid(false); }
    });
  };
  const changeMode = (next: SourceMode) => {
    setMode(next);
    if (columns[next]) return;
    run(async signal => {
      const found = await loadColumns(service, context, next, signal);
      setColumns(previous => ({ ...previous, [next]: found }));
      if (found[0] && needsSrid(next, found[0])) setOptions(previous => ({ ...previous, sridFilter: previous.sridFilter || "0" }));
    });
  };

  return <TextContext.Provider value={text}><EscapeContext.Provider value={register}>
    <ToolbarFrame variables={variables} label={text("map.openButton", "공간 지도")} busy={busy} failure={open ? null : failure} onStart={start} onDismiss={() => setFailure(null)}
      options={{ open, onToggle: () => open ? close() : showOptions(), content: <OptionsPopover mode={mode} tableName={context.tableName ?? null} columns={available} column={column} options={options} maps={maps} busy={busy} failure={failure ?? mapList.failure} askSrid={askSrid}
        onMode={changeMode} onColumn={index => setPicked(previous => ({ ...previous, [mode]: index }))} onOptions={change} onOpen={start} onClose={close} /> }} />
  </EscapeContext.Provider></TextContext.Provider>;
}
