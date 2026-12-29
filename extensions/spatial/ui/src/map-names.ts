import type { MapState } from "./models";

const NAME_TIME = /(\d{1,2})\. (\d{1,2})\. (\d{2}):(\d{2})(?::(\d{2}))?$/;
const CLOCK_SLACK_MS = 60_000;

const two = (value: number) => String(value).padStart(2, "0");

export function automaticMapName(tableName: string | null | undefined, now: Date): string {
  const time = `${now.getMonth() + 1}. ${now.getDate()}. ${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())}`;
  return `${tableName ?? "쿼리 결과"} 지도 ${time}`;
}

function nameTime(name: string, now: Date): number | null {
  const parts = NAME_TIME.exec(name);
  if (!parts) return null;
  const [month, day, hour, minute, second] = parts.slice(1).map(value => Number(value ?? 0));
  const inYear = (year: number) => new Date(year, month - 1, day, hour, minute, second).getTime();
  const thisYear = inYear(now.getFullYear());
  return thisYear > now.getTime() + CLOCK_SLACK_MS ? inYear(now.getFullYear() - 1) : thisYear;
}

export function newestFirst(maps: readonly MapState[], now = new Date()): MapState[] {
  return maps.map(map => ({ map, time: nameTime(map.name, now) ?? -Infinity })).sort((a, b) => a.time === b.time ? 0 : b.time - a.time).map(({ map }) => map);
}
