import { SpatialUiError } from "./models";

const FALLBACK = "작업을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.";
const FAILURES: Record<string, string> = {
  INVALID_ARGUMENT: "요청한 지도 설정을 처리할 수 없습니다. 공간 열과 좌표계를 확인해 주세요.",
  PROTOCOL_MISMATCH: "앱과 지도 확장의 버전이 맞지 않습니다. 둘 다 최신 버전으로 업데이트해 주세요.",
  CONNECTION_NOT_FOUND: "저장된 데이터베이스 연결을 찾을 수 없습니다.",
  PERMISSION_DENIED: "이 데이터를 볼 권한이 없습니다.",
  CAPABILITY_UNAVAILABLE: "지금은 지도 기능을 사용할 수 없습니다. 연결 상태를 확인해 주세요.",
  UNSUPPORTED_TYPE: "지도에 표시할 수 없는 공간 형식입니다.",
  UNSUPPORTED_OPERATION: "이 연결이나 데이터에서는 지원하지 않는 작업입니다.",
  AUTH_REQUIRED: "데이터베이스에 다시 로그인해 주세요.",
  AUTH_EXPIRED: "로그인이 만료되었습니다. 데이터베이스에 다시 로그인해 주세요.",
  INTERACTION_REQUIRED: "데이터베이스 로그인을 완료해 주세요.",
  TLS_VALIDATION_FAILED: "데이터베이스 서버의 보안 인증서를 확인하지 못했습니다.",
  SRID_REQUIRED: "좌표계(SRID)가 지정되지 않은 데이터입니다. 지도 버튼 옆 옵션에서 좌표계를 선택해 주세요.",
  INVALID_GEOMETRY: "좌표가 올바르지 않은 도형이 있습니다. 옵션에서 표시할 수 없는 행 건너뛰기를 켜 주세요.",
  FEATURE_TOO_LARGE: "지도에 표시하기에 너무 큰 도형이 있습니다. 옵션에서 표시할 수 없는 행 건너뛰기를 켜 주세요.",
  VERSION_CONFLICT: "다른 요청이 지도를 변경했습니다. 현재 상태를 불러왔으니 다시 시도해 주세요.",
  RESOURCE_LIMIT: "지도에서 처리할 수 있는 한도를 넘었습니다. 조회 범위를 줄여 주세요.",
  INVALID_PAGE_TOKEN: "이어서 불러올 수 없습니다. 지도를 다시 열어 주세요.",
  CURSOR_EXPIRED: "이어서 불러올 수 있는 시간이 지났습니다. 지도를 다시 열어 주세요.",
  RESULT_EXPIRED: "조회 결과가 만료되었습니다. 쿼리를 다시 실행한 뒤 지도를 열어 주세요.",
  RATE_LIMITED: "요청이 많아 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.",
  DEADLINE_EXCEEDED: "응답이 늦어 중단했습니다. 다시 시도해 주세요.",
  CANCELLED: "작업이 취소되었습니다.",
  GUI_UNAVAILABLE: "지도를 표시할 앱 창을 찾지 못했습니다.",
  APPLY_TIMEOUT: "지도를 화면에 표시하지 못했습니다. 다시 시도해 주세요.",
  DRIVER_EXITED: "데이터베이스 드라이버가 종료되었습니다. 다시 연결해 주세요.",
  DATABASE_ERROR: "데이터베이스에서 오류가 발생했습니다.",
};
const LIMITS: Record<string, string> = {
  LAYER_LIMIT: "지도에 한 번에 표시할 수 있는 최대치에 도달했습니다.",
  SKIPPED_FEATURES: "표시할 수 없는 행은 건너뛰었습니다.",
  EXPORT_FEATURE_LIMIT: "내보낼 수 있는 행 수를 넘었습니다.",
  EXPORT_COORDINATE_LIMIT: "내보낼 수 있는 좌표 수를 넘었습니다.",
  EXPORT_BYTE_LIMIT: "내보낼 수 있는 파일 크기를 넘었습니다.",
};
const WARNINGS: Record<string, string> = {
  DIMENSIONS_REDUCED_TO_XY: "높이(Z)와 측정값(M)은 지도에 표시하지 않습니다. 원본 값은 바뀌지 않습니다.",
  QUERY_RESULT_REFERENCE_EXPIRED: "조회 결과가 만료되었습니다.",
  PRIMARY_KEYLESS_EXPORT_USES_DISPLAY_LIMITS: "기본 키가 없는 테이블이라 화면에 표시할 수 있는 만큼만 가져옵니다.",
};
const ROW_PROBLEMS: Record<string, string> = {
  UNSUPPORTED_TYPE: "지원하지 않는 공간 형식",
  INVALID_GEOMETRY: "올바르지 않은 좌표",
  FEATURE_TOO_LARGE: "너무 큰 도형",
};

export interface FailureInfo { text: string; code: string | null }

export function serviceFailure(code: string, serverMessage: string): SpatialUiError {
  const text = FAILURES[code] ?? FALLBACK;
  return new SpatialUiError(code, code === "DATABASE_ERROR" && serverMessage ? `${text} ${serverMessage}` : text, serverMessage);
}

export function describeFailure(error: unknown): FailureInfo {
  if (error instanceof SpatialUiError) return { text: error.message, code: error.detail ? `${error.code}: ${error.detail}` : error.code };
  return { text: error instanceof Error && error.message ? error.message : FALLBACK, code: null };
}

export function limitText(reason: string): string { return LIMITS[reason] ?? "일부 데이터만 가져왔습니다."; }
export function warningText(code: string): string { return WARNINGS[code] ?? "데이터를 가져오는 중에 참고할 사항이 있습니다."; }
export function rowProblemText(code: string): string { return ROW_PROBLEMS[code] ?? "표시할 수 없는 값"; }
