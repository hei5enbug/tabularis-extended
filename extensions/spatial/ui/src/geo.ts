import { CAMERA_LATITUDE, countGeometry, type Feature, type Geometry, type Viewport } from "./models";

export interface Extent { west: number; east: number; south: number; north: number }

const GEOMETRY_NAMES: Record<Geometry["type"], string> = {
  Point: "점", LineString: "선", Polygon: "면", MultiPoint: "여러 점", MultiLineString: "여러 선", MultiPolygon: "여러 면", GeometryCollection: "여러 도형 묶음",
};
const SRID_NAMES: Record<number, string> = {
  4326: "WGS84 경위도", 3857: "웹 메르카토르", 4019: "GRS80 경위도", 4737: "한국 2000 경위도", 5174: "한국 중부(보정)", 5178: "한국 UTM-K(구)", 5179: "한국 UTM-K", 5181: "한국 중부(카카오)", 5185: "한국 서부", 5186: "한국 중부", 5187: "한국 동부", 5188: "한국 동해",
};

function visitPositions(geometry: Geometry, visit: (longitude: number, latitude: number) => void): void {
  if (geometry.type === "GeometryCollection") {
    for (const child of geometry.geometries) visitPositions(child, visit);
    return;
  }
  const walk = (value: unknown[]): void => {
    if (typeof value[0] === "number") visit(value[0], value[1] as number);
    else for (const child of value) walk(child as unknown[]);
  };
  walk(geometry.coordinates);
}

export function extentOf(features: readonly Pick<Feature, "geometry">[]): Extent | null {
  let west = Infinity, east = -Infinity, shiftedWest = Infinity, shiftedEast = -Infinity, south = Infinity, north = -Infinity;
  const include = (longitude: number, latitude: number) => {
    const shifted = longitude < 0 ? longitude + 360 : longitude;
    west = Math.min(west, longitude);
    east = Math.max(east, longitude);
    shiftedWest = Math.min(shiftedWest, shifted);
    shiftedEast = Math.max(shiftedEast, shifted);
    south = Math.min(south, latitude);
    north = Math.max(north, latitude);
  };
  for (const feature of features) if (feature.geometry) visitPositions(feature.geometry, include);
  if (west === Infinity) return null;
  return shiftedEast - shiftedWest < east - west ? { west: shiftedWest, east: shiftedEast, south, north } : { west, east, south, north };
}

export function extentBounds(extent: Extent): [[number, number], [number, number]] {
  const clamp = (latitude: number) => Math.max(-CAMERA_LATITUDE, Math.min(CAMERA_LATITUDE, latitude));
  return [[extent.west, clamp(extent.south)], [extent.east, clamp(extent.north)]];
}

export function isSinglePlace(extent: Extent): boolean {
  return extent.east - extent.west < 1e-9 && extent.north - extent.south < 1e-9;
}

export function viewportFromCamera(west: number, east: number, south: number, north: number): Viewport {
  const longitude = (value: number) => ((value + 180) % 360 + 360) % 360 - 180;
  const world = east - west >= 360;
  return { west: world ? -180 : longitude(west), east: world ? 180 : longitude(east), south: Math.max(-90, south), north: Math.min(90, north), world };
}

export function viewportKey(viewport: Viewport): string {
  return JSON.stringify([viewport.west, viewport.east, viewport.south, viewport.north, viewport.world === true]);
}

export function isFullWorld(viewport: Viewport): boolean {
  return viewport.world === true && viewport.south === -90 && viewport.north === 90;
}

export function geometryName(geometry: Geometry | null): string {
  return geometry ? GEOMETRY_NAMES[geometry.type] : "좌표 없음";
}

export function sridName(srid: number | null | undefined): string {
  if (!srid) return "좌표계 정보 없음";
  const name = SRID_NAMES[srid];
  return name ? `${name} (SRID ${srid})` : `SRID ${srid}`;
}

function angle(value: number, positive: string, negative: string): string {
  return `${value < 0 ? negative : positive} ${Number(Math.abs(value).toFixed(6))}°`;
}

function placeText(longitude: number, latitude: number): string {
  return `${angle(latitude, "북위", "남위")}, ${angle(longitude > 180 ? longitude - 360 : longitude, "동경", "서경")}`;
}

export function geometrySummary(geometry: Geometry | null): string {
  if (!geometry) return "표시할 좌표가 없습니다.";
  if (geometry.type === "Point") return placeText(...geometry.coordinates);
  const extent = extentOf([{ geometry }]);
  if (!extent) return "표시할 좌표가 없습니다.";
  return `좌표 ${countGeometry(geometry).toLocaleString("ko-KR")}개, 중심 ${placeText((extent.west + extent.east) / 2, (extent.south + extent.north) / 2)}`;
}
