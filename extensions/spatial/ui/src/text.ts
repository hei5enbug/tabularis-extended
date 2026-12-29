import { createContext, useContext } from "react";

export type TextValues = Record<string, string | number>;
export type TextFunction = (key: string, defaultValue: string, values?: TextValues) => string;

export function fillText(template: string, values: TextValues = {}): string {
  return template.replace(/\{\{(\w+)\}\}/g, (match, name: string) => name in values ? String(values[name]) : match);
}

export const TextContext = createContext<TextFunction>((_key, defaultValue, values) => fillText(defaultValue, values));
export function useText(): TextFunction { return useContext(TextContext); }

export function formatCount(value: number): string { return value.toLocaleString("ko-KR"); }
