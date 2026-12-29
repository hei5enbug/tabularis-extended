import type { Feature, Geometry } from "./models";

export interface PointSizes { far: number; middle: number; near: number }

const FEW_POINTS = 100;
const MANY_POINTS = 2000;
const DENSE_SCALE = 0.42;
const FAR_SCALE = 0.8;
const SMALLEST_RADIUS = 2;
export const POINT_ZOOMS = { far: 3, middle: 9, near: 14 } as const;
export const OUTLINE_WIDTH = 1.5;

function pointScale(count: number): number {
  const crowding = Math.log(Math.max(count, FEW_POINTS) / FEW_POINTS) / Math.log(MANY_POINTS / FEW_POINTS);
  return 1 - (1 - DENSE_SCALE) * Math.min(1, crowding);
}

export function pointSizes(radius: number, count: number): PointSizes {
  const scale = pointScale(count);
  const scaled = (value: number) => Math.max(Math.min(radius, SMALLEST_RADIUS), radius * value);
  return { far: scaled(scale * FAR_SCALE), middle: scaled(scale), near: radius };
}

function pointsIn(geometry: Geometry): number {
  if (geometry.type === "GeometryCollection") return geometry.geometries.reduce((sum, child) => sum + pointsIn(child), 0);
  if (geometry.type === "Point") return 1;
  return geometry.type === "MultiPoint" ? geometry.coordinates.length : 0;
}

export function countPoints(features: readonly Feature[]): number {
  return features.reduce((sum, feature) => feature.geometry ? sum + pointsIn(feature.geometry) : sum, 0);
}
