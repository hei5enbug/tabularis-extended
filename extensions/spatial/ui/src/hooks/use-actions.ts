import type { ServiceRequest, ServiceResponse, UsePluginServiceReturn } from "@tabularis/plugin-api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { describeFailure, type FailureInfo } from "../messages";
import { SpatialUiError } from "../models";
import { call, isAborted, mapResponse, type Operation } from "../service";
import type { MapSession } from "../session";

export type Mutate = <O extends Operation>(operation: O, input: ServiceRequest<O>["input"], signal?: AbortSignal) => Promise<ServiceResponse>;
export interface Actions {
  run(action: (signal: AbortSignal) => Promise<void>): void;
  report(error: unknown): void;
  notify(text: string): void;
  clearFailure(): void;
  clearNotice(): void;
  failure: FailureInfo | null;
  notice: string;
}

export function useActions(): Actions {
  const [failure, setFailure] = useState<FailureInfo | null>(null);
  const [notice, setNotice] = useState("");
  const controllers = useRef(new Set<AbortController>());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    const active = controllers.current;
    return () => { alive.current = false; for (const controller of active) controller.abort(); active.clear(); };
  }, []);
  const report = useCallback((error: unknown) => {
    if (alive.current && !isAborted(error)) { setNotice(""); setFailure(describeFailure(error)); }
  }, []);
  const run = useCallback((action: (signal: AbortSignal) => Promise<void>) => {
    const controller = new AbortController();
    controllers.current.add(controller);
    setFailure(null);
    void action(controller.signal).catch(report).finally(() => controllers.current.delete(controller));
  }, [report]);
  const notify = useCallback((text: string) => { if (alive.current) { setFailure(null); setNotice(text); } }, []);
  const clearFailure = useCallback(() => setFailure(null), []);
  const clearNotice = useCallback(() => setNotice(""), []);
  return useMemo(() => ({ run, report, notify, clearFailure, clearNotice, failure, notice }), [run, report, notify, clearFailure, clearNotice, failure, notice]);
}

export function useMutate(service: UsePluginServiceReturn, session: MapSession): Mutate {
  const tail = useRef<Promise<unknown>>(Promise.resolve());
  return useCallback<Mutate>((operation, input, signal) => {
    const task = async () => {
      const map = session.getSnapshot().map;
      try {
        const response = await call(service, operation, input, { map_id: map.map_id, expected_version: map.version }, signal);
        session.updateLocal(mapResponse(response));
        return response;
      } catch (error) {
        if (error instanceof SpatialUiError && error.code === "VERSION_CONFLICT") session.updateLocal(mapResponse(await call(service, "map.get", {}, { map_id: map.map_id }, signal)));
        throw error;
      }
    };
    const result = tail.current.then(task);
    tail.current = result.catch(() => undefined);
    return result;
  }, [service, session]);
}
