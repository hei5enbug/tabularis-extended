import type { ServiceRequest, ServiceResponse, UsePluginServiceReturn } from "@tabularis/plugin-api";
import { serviceFailure } from "./messages";
import { SpatialUiError, object, parseMap, type MapState } from "./models";

export type Operation = ServiceRequest["operation"];
export type Scope = Pick<ServiceRequest, "connection_id" | "map_id" | "expected_version">;
export async function call<O extends Operation>(service: UsePluginServiceReturn, operation: O, input: ServiceRequest<O>["input"], scope: Scope = {}, signal?: AbortSignal): Promise<ServiceResponse> {
  const response = await service.call({ protocol_version: 1, operation, request_id: crypto.randomUUID(), deadline_ms: 30000, ...scope, input }, { signal });
  if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
  if (response.error) throw serviceFailure(response.error.code, response.error.message);
  if (response.status !== "succeeded") throw new SpatialUiError("OUTCOME_UNKNOWN", "작업이 끝났는지 확인하지 못했습니다. 다시 시도해 주세요.");
  return response;
}
export function mapResponse(response: ServiceResponse): MapState { return parseMap(object(response.data).map); }
export function isAborted(error: unknown): boolean { return error instanceof DOMException && error.name === "AbortError"; }
