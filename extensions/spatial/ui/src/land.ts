import type { Position } from "./models";
import { LAND_RINGS } from "./land-data";

interface LineCollection { type: "FeatureCollection"; features: { type: "Feature"; geometry: { type: "MultiLineString"; coordinates: Position[][] }; properties: Record<string, never> }[] }
export interface VisibleArea { west: number; east: number; south: number; north: number }

const GRID_STEPS = [30, 10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002, 0.001];
const LINES_PER_VIEW = 5;
const MAX_LINES = 60;
const POLE = 85;
const CLOSE_VIEW_DEGREES = 8;
const WORLD_COPIES = [-360, 0, 360];

function decodeRing(encoded: string): Position[] {
  const steps = encoded.split(" ").map(Number);
  const ring: Position[] = [];
  let x = 0;
  let y = 0;
  for (let index = 0; index < steps.length; index += 2) {
    x += steps[index];
    y += steps[index + 1];
    ring.push([(x - 1800) / 10, (900 - y) / 10]);
  }
  return [...ring, ring[0]];
}

let decoded: Position[][][] | null = null;

function landPolygons(): Position[][][] {
  decoded ??= LAND_RINGS.split("|").map(polygon => polygon.split("/").map(decodeRing));
  return decoded;
}

function crosses([x1, y1]: Position, [x2, y2]: Position, area: VisibleArea, shift: number): boolean {
  const dx = x2 - x1;
  const dy = y2 - y1;
  let enter = 0;
  let leave = 1;
  for (const [step, room] of [[-dx, x1 + shift - area.west], [dx, area.east - x1 - shift], [-dy, y1 - area.south], [dy, area.north - y1]]) {
    if (step === 0) { if (room < 0) return false; continue; }
    if (step < 0) enter = Math.max(enter, room / step);
    else leave = Math.min(leave, room / step);
  }
  return enter <= leave;
}

export function isBareBackdrop(area: VisibleArea): boolean {
  if (area.east - area.west > CLOSE_VIEW_DEGREES) return false;
  const rings = landPolygons().flat();
  return !WORLD_COPIES.some(shift => rings.some(ring => ring.some((position, index) => index > 0 && crosses(ring[index - 1], position, area, shift))));
}

export function landFeature() {
  const coordinates = landPolygons();
  return { type: "Feature" as const, geometry: { type: "MultiPolygon" as const, coordinates }, properties: {} };
}

function steps(from: number, to: number, step: number): number[] {
  const first = Math.ceil(from / step);
  const count = Math.min(MAX_LINES, Math.max(0, Math.floor(to / step) - first + 1));
  return Array.from({ length: count }, (_, index) => Number(((first + index) * step).toFixed(6)));
}

export function graticule(area: VisibleArea): LineCollection {
  const south = Math.max(-POLE, area.south);
  const north = Math.min(POLE, area.north);
  const span = Math.min(area.east - area.west, 360);
  const step = GRID_STEPS.find(value => span / value >= LINES_PER_VIEW) ?? GRID_STEPS[GRID_STEPS.length - 1];
  const meridians = steps(area.west, area.east, step).map(longitude => [[longitude, south], [longitude, north]] as Position[]);
  const parallels = steps(south, north, step).map(latitude => [[area.west, latitude], [area.east, latitude]] as Position[]);
  return { type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "MultiLineString", coordinates: [...meridians, ...parallels] }, properties: {} }] };
}
