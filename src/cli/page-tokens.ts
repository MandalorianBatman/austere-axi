// The chrome's colours for the server's plain pages (door-page.ts, hub-page.ts), which load no bundle and no
// tokens.css: the tokens they use, written out as custom properties, dark and, under prefers-color-scheme: light,
// light. The values are tokens.css's (test/page-tokens.test.ts holds them to it); change them with the tokens.

const DARK: Record<string, string> = {
  bg: "#0b0b0d",
  "bg-2": "#101013",
  "bg-3": "#0d0d10",
  surface: "#17171b",
  "surface-2": "#1f1f25",
  "surface-3": "#24242a",
  line: "#24242a",
  "line-3": "#32323a",
  text: "#ececef",
  "text-2": "#c9c9d1",
  "text-3": "#b4b4be",
  muted: "#a6a6b0",
  faint: "#878791",
  accent: "#8fb0ff",
  "accent-hover": "#b3c9ff",
  "accent-ink": "#0d1220",
  green: "#74d3a0",
  amber: "#f2c46d",
  "amber-soft": "rgba(242, 196, 109, 0.12)",
  red: "#f08a8a",
  "red-soft": "rgba(240, 138, 138, 0.12)",
  "line-input": "#6b6b75",
};

const LIGHT: Record<string, string> = {
  bg: "#f9f9fa",
  "bg-2": "#f3f3f5",
  "bg-3": "#fcfcfd",
  surface: "#eeeef1",
  "surface-2": "#e7e7eb",
  "surface-3": "#e0e0e6",
  line: "#e0e0e6",
  "line-3": "#cacad2",
  text: "#16161a",
  "text-2": "#34343c",
  "text-3": "#43434b",
  muted: "#51515a",
  faint: "#62626b",
  accent: "#2a56c6",
  "accent-hover": "#1f45a6",
  "accent-ink": "#ffffff",
  green: "#14703f",
  amber: "#875700",
  "amber-soft": "rgba(135, 87, 0, 0.1)",
  red: "#b83232",
  "red-soft": "rgba(184, 50, 50, 0.1)",
  "line-input": "#7d7d87",
};

/** The tokens a plain page uses, by theme: what test/page-tokens.test.ts compares with tokens.css. */
export const PAGE_TOKENS = { dark: DARK, light: LIGHT };

const decls = (t: Record<string, string>): string =>
  Object.entries(t)
    .map(([k, v]) => `--${k}:${v}`)
    .join(";");

/** The custom properties, dark by default and light when the browser prefers light. */
export const PAGE_TOKEN_STYLE = `:root{color-scheme:dark;${decls(DARK)}}
@media (prefers-color-scheme:light){:root{color-scheme:light;${decls(LIGHT)}}}
`;
