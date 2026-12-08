import type { CSSProperties } from "react";
import type { Accent } from "./appearance";
export type Surface = "background" | "navigation" | "sidebar";
export type ColorMode = "light" | "dark";
export type SurfaceColors = Record<ColorMode, Partial<Record<Surface, string>>>;
export const defaultSurfaces: Record<ColorMode, Record<Surface, string>> = {
  light: { background: "#ffffff", navigation: "#f0f0f2", sidebar: "#f7f7f8" },
  dark: { background: "#111111", navigation: "#171719", sidebar: "#232326" },
};
export const surfaces: { id: Surface; label: string }[] = [
  { id: "background", label: "内容与对话背景" },
  { id: "navigation", label: "图标导航栏背景" },
  { id: "sidebar", label: "侧边栏背景" },
];
export const validColor = (value: unknown): value is string =>
  typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
export function readSurfaceColors(): SurfaceColors {
  const result: SurfaceColors = { light: {}, dark: {} };
  try {
    const raw = JSON.parse(localStorage.getItem("oiagent-surfaces") || "null");
    for (const mode of ["light", "dark"] as const)
      for (const { id } of surfaces)
        if (validColor(raw?.[mode]?.[id])) result[mode][id] = raw[mode][id];
  } catch {
    /* Use theme defaults if preferences cannot be read. */
  }
  return result;
}
export function textForBackground(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const value = parseInt(hex.slice(i, i + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  // Choose the higher-contrast black/white text, including mid-tone custom colors.
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000000" : "#ffffff";
}
export function surfaceTokens(
  color?: string,
  accent: Accent = "neutral",
): CSSProperties {
  if (!validColor(color)) return {};
  const text = textForBackground(color);
  const dark = text === "#ffffff";
  const muted = `color-mix(in srgb, ${text} 60%, ${color})`;
  const hover = `color-mix(in srgb, ${text} ${dark ? 7 : 4}%, ${color})`;
  const active = `color-mix(in srgb, ${text} ${dark ? 12 : 8}%, ${color})`;
  const border = `color-mix(in srgb, ${text} ${dark ? 12 : 8}%, ${color})`;
  // A surface owns its background/contrast, not the user's accent palette.
  // Keep neutral selections legible on custom backgrounds; colored selections
  // resolve the shared theme tokens so light/dark changes propagate as well.
  const accented = accent !== "neutral";
  return {
    "--background": color,
    "--foreground": text,
    "--card": color,
    "--card-foreground": text,
    "--popover": hover,
    "--popover-foreground": text,
    "--sidebar": color,
    "--sidebar-foreground": text,
    "--sidebar-icon": `color-mix(in srgb, ${text} ${dark ? 60 : 52}%, ${color})`,
    "--sidebar-border": border,
    "--sidebar-accent": accented
      ? `color-mix(in srgb, var(--primary) 12%, ${color})`
      : active,
    "--sidebar-accent-foreground": text,
    "--sidebar-primary": accented ? "var(--primary)" : text,
    "--sidebar-primary-foreground": accented
      ? "var(--primary-foreground)"
      : color,
    "--muted": hover,
    "--muted-foreground": muted,
    "--accent": active,
    "--accent-foreground": text,
    "--secondary": hover,
    "--secondary-foreground": text,
    "--border": border,
    "--input": `color-mix(in srgb, ${text} ${dark ? 18 : 12}%, ${color})`,
  } as CSSProperties;
}
export const editorThemes = [
  { value: "auto", label: "跟随应用" },
  { value: "vs", label: "Visual Studio 浅色" },
  { value: "vs-dark", label: "Visual Studio 深色" },
  { value: "hc-black", label: "高对比度深色" },
  { value: "hc-light", label: "高对比度浅色" },
] as const;
export type EditorTheme = (typeof editorThemes)[number]["value"];
export function resolvedEditorTheme(theme: EditorTheme, mode?: string) {
  return theme === "auto" ? (mode === "dark" ? "vs-dark" : "vs") : theme;
}
