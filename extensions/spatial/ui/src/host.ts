import * as api from "@tabularis/plugin-api";
import type { UsePluginThemeReturn } from "@tabularis/plugin-api";
import { useCallback, useMemo, useState, type CSSProperties } from "react";
import { DEFAULT_BASEMAP, parseBasemapId, type BasemapId } from "./basemaps";
import type { CanvasColors } from "./layers";
import { fillText, type TextFunction } from "./text";

type Colors = NonNullable<UsePluginThemeReturn["colors"]>;
type Token = [variable: string, group: keyof Colors, name: string, hostVariable: string, fallback: string];

const BASEMAP_SETTING = "basemap";
const PARSEABLE_COLOR = /^(#[0-9a-f]{3,8}|(rgb|hsl)a?\([\d\s.,%/-]+\))$/i;
const NO_THEME: UsePluginThemeReturn = { themeId: null, themeName: null, isDark: true, colors: null };
const TOKENS: Token[] = [
  ["base", "bg", "base", "bg-base", "#0f172a"], ["elevated", "bg", "elevated", "bg-elevated", "#1e293b"], ["input", "bg", "input", "bg-input", "#0f172a"],
  ["surface", "surface", "secondary", "surface-secondary", "#334155"], ["hover", "surface", "hover", "surface-hover", "#334155"],
  ["text", "text", "primary", "text-primary", "#f8fafc"], ["text-2", "text", "secondary", "text-secondary", "#cbd5e1"], ["muted", "text", "muted", "text-muted", "#a2acbf"],
  ["accent-text", "text", "accent", "text-accent", "#7dacf9"], ["inverse", "text", "inverse", "text-inverse", "#020617"],
  ["accent", "accent", "primary", "accent-primary", "#3b82f6"], ["error", "accent", "error", "accent-error", "#ef4444"], ["warning", "accent", "warning", "accent-warning", "#f59e0b"],
  ["border", "border", "default", "border-default", "#334155"], ["border-2", "border", "strong", "border-strong", "#5b6b82"], ["focus", "border", "focus", "border-focus", "#3b82f6"],
  ["null", "semantic", "null", "semantic-null", "#94a3b8"],
];

function token(colors: Colors | null, group: keyof Colors, name: string): string | undefined {
  return (colors?.[group] as Record<string, string> | undefined)?.[name];
}

function themeVariables(colors: Colors | null): CSSProperties {
  return Object.fromEntries(TOKENS.map(([variable, group, name, hostVariable, fallback]) => [`--spatial-${variable}`, token(colors, group, name) ?? `var(--${hostVariable}, ${fallback})`])) as CSSProperties;
}

function canvasColors({ colors, isDark }: UsePluginThemeReturn): CanvasColors {
  const pick = (value: string | undefined, dark: string, light: string) => value && PARSEABLE_COLOR.test(value) ? value : isDark ? dark : light;
  return {
    background: pick(token(colors, "bg", "elevated"), "#1e293b", "#e2e8f0"), land: pick(token(colors, "surface", "tertiary"), "#475569", "#f8fafc"),
    landLine: pick(token(colors, "border", "strong"), "#64748b", "#94a3b8"), grid: pick(token(colors, "border", "strong"), "#64748b", "#94a3b8"),
  };
}

export function useHostTheme(): { variables: CSSProperties; canvas: CanvasColors } {
  const theme = typeof api.usePluginTheme === "function" ? api.usePluginTheme() : NO_THEME;
  const { colors, isDark } = theme;
  return useMemo(() => ({ variables: themeVariables(colors), canvas: canvasColors({ ...NO_THEME, colors, isDark }) }), [colors, isDark]);
}

export function useHostText(pluginId: string): TextFunction {
  const translate = typeof api.usePluginTranslation === "function" ? api.usePluginTranslation(pluginId) : null;
  return useCallback((key, defaultValue, values) => {
    const filled = fillText(defaultValue, values);
    return translate ? translate(key, { ...values, defaultValue: filled }) : filled;
  }, [translate]);
}

export function useBasemapSetting(pluginId: string): [BasemapId, (id: BasemapId) => void] {
  const setting = typeof api.usePluginSetting === "function" ? api.usePluginSetting(pluginId) : null;
  const [picked, setPicked] = useState<BasemapId | null>(null);
  const remember = (id: BasemapId) => {
    setPicked(id);
    void Promise.resolve(setting?.setSetting(BASEMAP_SETTING, id)).catch(error => console.error("[spatial] basemap setting was not saved", error));
  };
  return [picked ?? parseBasemapId(setting?.getSetting<unknown>(BASEMAP_SETTING, DEFAULT_BASEMAP)), remember];
}

export async function copyToClipboard(text: string): Promise<void> {
  if (typeof api.copyText === "function") await api.copyText(text);
  else await navigator.clipboard.writeText(text);
}

export function openLink(url: string): void {
  if (typeof api.openUrl === "function") void api.openUrl(url).catch(error => console.error("[spatial] link was not opened", error));
}
