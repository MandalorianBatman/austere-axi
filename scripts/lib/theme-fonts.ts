// The theme's fonts, for the build and the maintainer scripts (Node). src/theme/tweakcn.css names a font stack per
// role; the first family of the sans and mono stacks is inlined from an installed Fontsource package (the server
// fetches nothing from the network), and the emitted stack puts the inlined face's name first. A system family
// (tweakcn's default stacks) needs no package and inlines nothing. The serif stack passes through: nothing uses it.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseTheme, withFontStacks } from "../../src/theme/theme.ts";
import type { Theme } from "../../src/theme/theme.ts";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const THEME_DIR = path.join(ROOT, "src/theme");
export const TWEAKCN_CSS = path.join(THEME_DIR, "tweakcn.css");
export const DERIVED_CSS = path.join(THEME_DIR, "derived.css");

export type FontRole = "sans" | "mono" | "serif";

/** One family of a font stack, and whether the stack quoted it. */
export interface StackEntry {
  name: string;
  quoted: boolean;
}

/** One inlined font: the @font-face family name, its files by weight range, and the latin unicode-range. */
export interface ThemeFace {
  role: FontRole;
  /** The theme's family ("Inter"). */
  family: string;
  /** The @font-face name ("Inter Variable" for a variable build, else the family). */
  face: string;
  files: { file: string; weight: string }[];
  unicodeRange: string;
}

export interface ThemeFonts {
  /** The stacks to emit: the inlined face name first where it differs from the family. */
  stacks: Record<FontRole, string>;
  faces: Partial<Record<"sans" | "mono", ThemeFace>>;
}

const GENERIC = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "math",
  "emoji",
  "fangsong",
]);

const SYSTEM = new Set(
  [
    ...GENERIC,
    "-apple-system",
    "BlinkMacSystemFont",
    "Segoe UI",
    "Roboto",
    "Helvetica Neue",
    "Helvetica",
    "Arial",
    "Noto Sans",
    "Menlo",
    "Monaco",
    "Consolas",
    "SF Mono",
    "SFMono-Regular",
    "Liberation Mono",
    "Courier New",
    "Georgia",
    "Cambria",
    "Times New Roman",
    "Times",
    "Apple Color Emoji",
    "Segoe UI Emoji",
    "Segoe UI Symbol",
    "Noto Color Emoji",
  ].map((n) => n.toLowerCase()),
);

/** A family the browser has without a download (a CSS generic, or a font every system ships). */
export function isSystemFamily(name: string): boolean {
  return SYSTEM.has(name.toLowerCase());
}

/** Split a font-family value on the commas outside quotes. */
export function parseFontStack(value: string): StackEntry[] {
  const out: StackEntry[] = [];
  for (const raw of value.match(/"[^"]*"|'[^']*'|[^,]+/g) ?? []) {
    const part = raw.trim();
    if (!part) continue;
    const q = /^(["'])(.*)\1$/.exec(part);
    out.push(q ? { name: q[2], quoted: true } : { name: part.replace(/\s+/g, " "), quoted: false });
  }
  return out;
}

/**
 * A font-family value: quoted names stay quoted, generics and the bare system keywords stay bare, and a bare name of
 * several words is quoted (an unquoted word that starts with a digit, as in Source Serif 4, breaks the whole value).
 */
export function serializeStack(entries: StackEntry[]): string {
  return entries
    .map(({ name, quoted }) =>
      quoted || (/\s/.test(name) && !GENERIC.has(name)) ? `"${name}"` : name,
    )
    .join(", ");
}

/** Fontsource's package id for a family: "JetBrains Mono" is jetbrains-mono, "Source Serif 4" source-serif-4. */
export function fontsourceId(family: string): string {
  return family
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "");
}

interface FontsourceMeta {
  family: string;
  subsets: string[];
  weights: number[];
  variable?: { wght?: { min: string; max: string } } | false;
}

function tryResolve(spec: string): string | undefined {
  try {
    return require.resolve(spec);
  } catch {
    return undefined;
  }
}

/** The installed Fontsource package for a theme family, or an error that says what to install. */
export function resolveThemeFont(role: FontRole, family: string): ThemeFace {
  const id = fontsourceId(family);
  const latin = (pkg: string): string => {
    const unicode = JSON.parse(
      fs.readFileSync(require.resolve(`${pkg}/unicode.json`), "utf8"),
    ) as Record<string, string>;
    const range = unicode.latin;
    if (!range) throw new Error(`${pkg} has no latin subset`);
    return range;
  };
  const check = (pkg: string, meta: FontsourceMeta) => {
    if (meta.family.toLowerCase() !== family.toLowerCase())
      throw new Error(`${pkg} is "${meta.family}", not "${family}"`);
    if (!meta.subsets.includes("latin")) throw new Error(`${pkg} has no latin subset`);
  };

  const variable = `@fontsource-variable/${id}`;
  const variableMeta = tryResolve(`${variable}/metadata.json`);
  if (variableMeta) {
    const meta = JSON.parse(fs.readFileSync(variableMeta, "utf8")) as FontsourceMeta;
    check(variable, meta);
    const wght = meta.variable ? meta.variable.wght : undefined;
    if (!wght) throw new Error(`${variable} has no wght axis`);
    return {
      role,
      family: meta.family,
      face: `${meta.family} Variable`,
      files: [
        {
          file: require.resolve(`${variable}/files/${id}-latin-wght-normal.woff2`),
          weight: `${wght.min} ${wght.max}`,
        },
      ],
      unicodeRange: latin(variable),
    };
  }

  const fixed = `@fontsource/${id}`;
  const fixedMeta = tryResolve(`${fixed}/metadata.json`);
  if (fixedMeta) {
    const meta = JSON.parse(fs.readFileSync(fixedMeta, "utf8")) as FontsourceMeta;
    check(fixed, meta);
    // The UI uses 400, 500, 600 (560 rounds to it) and 700.
    const weights = [400, 500, 600, 700].filter((w) => meta.weights.includes(w));
    if (!weights.length) throw new Error(`${fixed} has none of the weights 400, 500, 600, 700`);
    return {
      role,
      family: meta.family,
      face: meta.family,
      files: weights.map((w) => ({
        file: require.resolve(`${fixed}/files/${id}-latin-${w}-normal.woff2`),
        weight: String(w),
      })),
      unicodeRange: latin(fixed),
    };
  }

  throw new Error(
    `src/theme/tweakcn.css: --font-${role} names "${family}", which is not installed. Add it: npm install -D ` +
      `${variable} (or ${fixed} if it has no variable build). The server fetches nothing from the network, so ` +
      `theme fonts are inlined from node_modules at build time.`,
  );
}

/** The theme as the two files on disk say. */
export function readTheme(): Theme {
  return parseTheme(fs.readFileSync(TWEAKCN_CSS, "utf8"), fs.readFileSync(DERIVED_CSS, "utf8"));
}

/** A role's stack: one value for both modes (fonts are not themed by mode). */
function stackOf(theme: Theme, role: FontRole): string {
  const name = `--font-${role}`;
  const shared = theme.shared.get(name);
  if (shared !== undefined) return shared;
  const light = theme.light.get(name);
  const dark = theme.dark.get(name);
  if (light === undefined || dark === undefined)
    throw new Error(`src/theme/tweakcn.css has no ${name}`);
  if (light !== dark)
    throw new Error(
      `src/theme/tweakcn.css: ${name} differs between :root and .dark; fonts are not themed`,
    );
  return light;
}

/** The fonts to inline and the stacks to emit for a theme. */
export function themeFonts(theme: Theme = readTheme()): ThemeFonts {
  const stacks = {} as Record<FontRole, string>;
  const faces: ThemeFonts["faces"] = {};
  for (const role of ["sans", "mono", "serif"] as const) {
    const entries = parseFontStack(stackOf(theme, role));
    const first = entries[0];
    if (role === "serif" || !first || isSystemFamily(first.name)) {
      stacks[role] = serializeStack(entries);
      continue;
    }
    const face = resolveThemeFont(role, first.name);
    faces[role] = face;
    stacks[role] = serializeStack(
      face.face === first.name ? entries : [{ name: face.face, quoted: true }, ...entries],
    );
  }
  return { stacks, faces };
}

/** The theme with the emitted font stacks in place of tweakcn's. */
export function themeWithFonts(theme: Theme = readTheme()): { theme: Theme; fonts: ThemeFonts } {
  const fonts = themeFonts(theme);
  return { theme: withFontStacks(theme, fonts.stacks), fonts };
}

export interface FaceCssOptions {
  /** Where the browser gets a file: a data URL by default (inlined). */
  src?: (file: string) => string;
  /** font-display; "swap" by default. */
  display?: string;
  /** Emit the latin unicode-range (default true). */
  unicodeRange?: boolean;
}

/** The face as a data URL (the file inlined). */
export function dataUrl(file: string): string {
  return `data:font/woff2;base64,${fs.readFileSync(file).toString("base64")}`;
}

/** The @font-face rules of one face. */
export function faceCss(face: ThemeFace, options: FaceCssOptions = {}): string {
  const src = options.src ?? dataUrl;
  const display = options.display ?? "swap";
  const range = options.unicodeRange === false ? "" : `unicode-range:${face.unicodeRange};`;
  return face.files
    .map(
      ({ file, weight }) =>
        `@font-face{font-family:"${face.face}";font-style:normal;font-display:${display};font-weight:${weight};src:url(${src(file)}) format("woff2");${range}}`,
    )
    .join("");
}

/** The @font-face rules of every inlined face of a theme (sans, then mono). */
export function fontFacesCss(fonts: ThemeFonts, options: FaceCssOptions = {}): string {
  return [fonts.faces.sans, fonts.faces.mono]
    .flatMap((face) => (face ? [faceCss(face, options)] : []))
    .join("");
}
