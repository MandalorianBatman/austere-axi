// The theme: src/theme/tweakcn.css (tweakcn's export, pasted as is) and src/theme/derived.css (everything shadcn has
// no name for, written with var() of tweakcn's names). This module reads the two files and writes the CSS each output
// needs: the chrome, the artifact frame, the server's plain pages and the website. Strings in, strings out, no Node
// APIs: the build, the CLI, the tests and the scripts all import it.
//
// Selectors follow tweakcn: `:root` holds the light values and the settings both modes share, `.dark` the dark
// values. A name in `:root` and `.dark` is per mode; a name only in `:root` is shared.

/** An ordered map of custom property name (with its `--`) to its raw value. */
export type Vars = Map<string, string>;

export type Mode = "dark" | "light";

export interface Theme {
  /** In `:root` only: the same in both modes. */
  shared: Vars;
  /** In `:root` and in `.dark`: the `:root` (light) value. */
  light: Vars;
  /** The `.dark` values. */
  dark: Vars;
}

/** tweakcn's colour names: the parser requires every one. */
export const TWEAKCN_COLOURS = [
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--popover",
  "--popover-foreground",
  "--primary",
  "--primary-foreground",
  "--secondary",
  "--secondary-foreground",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--accent-foreground",
  "--destructive",
  "--destructive-foreground",
  "--border",
  "--input",
  "--ring",
  "--chart-1",
  "--chart-2",
  "--chart-3",
  "--chart-4",
  "--chart-5",
  "--sidebar",
  "--sidebar-foreground",
  "--sidebar-primary",
  "--sidebar-primary-foreground",
  "--sidebar-accent",
  "--sidebar-accent-foreground",
  "--sidebar-border",
  "--sidebar-ring",
] as const;

/** Every name tweakcn.css must define. */
export const TWEAKCN_REQUIRED: readonly string[] = [
  ...TWEAKCN_COLOURS,
  "--font-sans",
  "--font-serif",
  "--font-mono",
  "--radius",
  "--shadow-color",
  "--shadow-opacity",
  "--shadow-blur",
  "--shadow-spread",
  "--shadow-x",
  "--shadow-y",
];

/** tweakcn names it may leave out, and the value they then take (shared). */
export const TWEAKCN_DEFAULTS: Readonly<Record<string, string>> = {
  "--tracking-normal": "0em",
  "--spacing": "0.25rem",
};

/** tweakcn's ready-made shadow strings: the theme builds its own from the shadow settings, so these are dropped. */
const DROPPED = new Set([
  "--shadow-2xs",
  "--shadow-xs",
  "--shadow-sm",
  "--shadow",
  "--shadow-md",
  "--shadow-lg",
  "--shadow-xl",
  "--shadow-2xl",
]);

/** Where the frame's copy of every theme variable lives: `--background` is `--austere-theme-background` there. */
export const FRAME_PREFIX = "--austere-theme-";

/**
 * The frame's older names (`--austere-*`, which packs and src/runtime/austere.css read; docs/writing-a-pack.md
 * promises some of them), each the resolved value of a theme variable.
 */
export const FRAME_ALIASES: Readonly<Record<string, string>> = {
  "--austere-bg": "--page",
  "--austere-fill": "--card",
  "--austere-line": "--border-subtle",
  "--austere-text": "--foreground",
  "--austere-muted": "--muted-foreground",
  "--austere-accent": "--primary",
  "--austere-accent-bg": "--primary-soft",
  "--austere-changed": "--warning",
  "--austere-queued": "--success",
  "--austere-add-strong": "--success",
  "--austere-del-strong": "--destructive",
  "--austere-add": "--success-soft",
  "--austere-del": "--destructive-soft",
  "--austere-radius": "--radius-sm",
  // Page text levels: never a *-foreground of another surface (--secondary-foreground is text on --secondary).
  "--austere-text-2": "--subtle-foreground",
  "--austere-text-3": "--muted-foreground",
  "--austere-faint": "--faint-foreground",
  "--austere-ground-2": "--card",
  "--austere-ground-3": "--sunken",
  "--austere-pop": "--popover",
  "--austere-raised": "--muted",
  "--austere-line-2": "--border",
  "--austere-line-3": "--border-strong",
  "--austere-line-input": "--input",
  "--austere-accent-ink": "--primary-foreground",
  "--austere-accent-line": "--primary-line",
  "--austere-shadow-pop": "--shadow-pop",
  "--austere-surface": "--surface-raised",
  "--austere-surface-2": "--surface-raised-2",
  "--austere-font-sans": "--font-sans",
  "--austere-font-mono": "--font-mono",
  // Undocumented, but the frame defined them before src/theme/ and `pack new` pointed authors at the page's
  // --austere-* names: kept so an installed pack that reads them still draws. (The old --austere-overlay, an RGB
  // triplet, has no colour to alias.)
  "--austere-ink": "--ink",
  "--austere-ink-2": "--ink-2",
  "--austere-ink-3": "--ink-3",
  "--austere-ink-dim": "--ink-dim",
  "--austere-ink-faint": "--ink-faint",
  "--austere-icon": "--icon",
  "--austere-frame": "--frame",
  "--austere-node": "--node",
  "--austere-node-deep": "--node-deep",
  "--austere-node-behind": "--node-behind",
  "--austere-node-strong": "--node-strong",
  "--austere-node-info": "--node-info",
  "--austere-node-success": "--node-success",
  "--austere-node-warning": "--node-warning",
  "--austere-node-danger": "--node-danger",
  "--austere-accent-strong": "--primary-strong",
  "--austere-shadow-soft": "--shadow-soft",
};

const TWEAKCN_FILE = "src/theme/tweakcn.css";
const DERIVED_FILE = "src/theme/derived.css";

interface Blocks {
  root: Vars;
  dark: Vars;
}

/** The custom properties of a file's top-level `:root { … }` and `.dark { … }` rules, comments dropped. */
function blocks(css: string, file: string): Blocks {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Blocks = { root: new Map(), dark: new Map() };
  let i = 0;
  let prelude = "";
  while (i < src.length) {
    const ch = src[i];
    if (ch === ";") {
      // A top-level statement (`@import …;`) has no body.
      prelude = "";
      i++;
    } else if (ch === "{") {
      const end = closing(src, i, "{", "}");
      if (end < 0) throw new Error(`${file}: a "{" is never closed`);
      const selector = prelude.trim();
      const target = selector === ":root" ? out.root : selector === ".dark" ? out.dark : undefined;
      if (target)
        for (const [name, value] of declarations(src.slice(i + 1, end))) target.set(name, value);
      prelude = "";
      i = end + 1;
    } else if (ch === '"' || ch === "'") {
      const end = src.indexOf(ch, i + 1);
      prelude += src.slice(i, end < 0 ? src.length : end + 1);
      i = end < 0 ? src.length : end + 1;
    } else {
      prelude += ch;
      i++;
    }
  }
  return out;
}

/** The index of the bracket that closes the one at `open`, or -1. Skips quoted strings. */
function closing(src: string, open: number, o: string, c: string): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"' || ch === "'") {
      const end = src.indexOf(ch, i + 1);
      if (end < 0) return -1;
      i = end;
    } else if (ch === o) depth++;
    else if (ch === c && --depth === 0) return i;
  }
  return -1;
}

/** The `--name: value;` declarations of a rule body (whitespace in values collapsed), in order. */
function declarations(body: string): Vars {
  const out: Vars = new Map();
  let start = 0;
  let depth = 0;
  let quote = "";
  const take = (text: string) => {
    const colon = text.indexOf(":");
    if (colon < 0) return;
    const name = text.slice(0, colon).trim();
    if (!name.startsWith("--")) return;
    out.set(
      name,
      text
        .slice(colon + 1)
        .trim()
        .replace(/\s+/g, " "),
    );
  };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === ";" && depth === 0) {
      take(body.slice(start, i));
      start = i + 1;
    }
  }
  take(body.slice(start));
  return out;
}

/** The theme names a value reads with var(), in order. */
export function references(value: string): string[] {
  return [...value.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]);
}

/**
 * Read tweakcn.css and derived.css. Throws, naming the file and the variable, on a missing tweakcn name, a derived
 * name that redefines a tweakcn one, a var() of a name neither file defines, a name only in `.dark`, or a cycle.
 */
export function parseTheme(tweakcnCss: string, derivedCss: string): Theme {
  const files = [
    { file: TWEAKCN_FILE, ...blocks(tweakcnCss, TWEAKCN_FILE) },
    { file: DERIVED_FILE, ...blocks(derivedCss, DERIVED_FILE) },
  ];
  for (const f of files) {
    for (const name of DROPPED) {
      f.root.delete(name);
      f.dark.delete(name);
    }
  }
  const tw = files[0];
  for (const name of TWEAKCN_REQUIRED)
    if (!tw.root.has(name)) throw new Error(`${TWEAKCN_FILE}: ${name} is missing from :root`);
  for (const [name, value] of Object.entries(TWEAKCN_DEFAULTS))
    if (!tw.root.has(name) && !tw.dark.has(name)) tw.root.set(name, value);

  const theme: Theme = { shared: new Map(), light: new Map(), dark: new Map() };
  const owner = new Map<string, string>();
  for (const f of files) {
    for (const name of new Set([...f.root.keys(), ...f.dark.keys()])) {
      const first = owner.get(name);
      if (first)
        throw new Error(
          f.file === DERIVED_FILE && first === TWEAKCN_FILE
            ? `${DERIVED_FILE}: ${name} is a tweakcn name (${TWEAKCN_FILE}); derived.css may not redefine it`
            : `${f.file}: ${name} is defined twice`,
        );
      owner.set(name, f.file);
    }
    for (const [name, value] of f.root) {
      const dark = f.dark.get(name);
      if (dark === undefined) theme.shared.set(name, value);
      else {
        theme.light.set(name, value);
        theme.dark.set(name, dark);
      }
    }
    for (const name of f.dark.keys())
      if (!f.root.has(name))
        throw new Error(
          `${f.file}: ${name} is in .dark but not in :root (give it a light value too)`,
        );
  }

  for (const [name, file] of owner) {
    for (const vars of [theme.shared, theme.light, theme.dark]) {
      const value = vars.get(name);
      if (value === undefined) continue;
      for (const ref of references(value))
        if (!owner.has(ref))
          throw new Error(`${file}: ${name} reads var(${ref}), which no theme file defines`);
    }
  }
  for (const mode of ["dark", "light"] as const) {
    try {
      resolve(theme, mode);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // The name the cycle comes back to is the last one in the message: name the file that defines it.
      const name = /(--[\w-]+)$/.exec(message)?.[1];
      throw new Error(`${(name && owner.get(name)) ?? DERIVED_FILE}: ${message}`, { cause: err });
    }
  }
  return theme;
}

/** Every theme name, in file order. */
export function names(theme: Theme): string[] {
  const out = new Set<string>();
  for (const name of theme.shared.keys()) out.add(name);
  for (const name of theme.light.keys()) out.add(name);
  return [...out];
}

/** The raw values of one mode: the shared ones and that mode's own, in file order. */
export function rawValues(theme: Theme, mode: Mode): Vars {
  const own = mode === "dark" ? theme.dark : theme.light;
  const out: Vars = new Map();
  for (const name of names(theme)) out.set(name, theme.shared.get(name) ?? own.get(name) ?? "");
  return out;
}

/**
 * Every theme variable of one mode with each var() of a theme name replaced by that name's resolved value (other
 * var()s stay). No colour maths: `color-mix(in oklab, #2a2a31 77%, #0b0b0d)` stays as it is. Throws on a cycle.
 */
export function resolve(theme: Theme, mode: Mode): Vars {
  const raw = rawValues(theme, mode);
  const done: Vars = new Map();
  const visiting: string[] = [];
  const value = (name: string): string => {
    const known = done.get(name);
    if (known !== undefined) return known;
    if (visiting.includes(name))
      throw new Error(
        `the theme's ${mode} values have a cycle: ${[...visiting, name].join(" → ")}`,
      );
    visiting.push(name);
    const out = substitute(raw.get(name) ?? "", (ref) => (raw.has(ref) ? value(ref) : undefined));
    visiting.pop();
    done.set(name, out);
    return out;
  };
  for (const name of raw.keys()) value(name);
  return done;
}

/** `src` with each `var(--x[, fallback])` whose `--x` has a value from `lookup` replaced by that value. */
function substitute(src: string, lookup: (name: string) => string | undefined): string {
  let out = "";
  let i = 0;
  for (;;) {
    const at = src.indexOf("var(", i);
    if (at < 0) return out + src.slice(i);
    const end = closing(src, at + 3, "(", ")");
    if (end < 0) return out + src.slice(i);
    const inner = src.slice(at + 4, end);
    const name = /^\s*(--[\w-]+)/.exec(inner)?.[1];
    const found = name === undefined ? undefined : lookup(name);
    out += src.slice(i, at) + (found ?? `var(${substitute(inner, lookup)})`);
    i = end + 1;
  }
}

/** The theme with `--font-sans`, `--font-mono` and `--font-serif` replaced where `stacks` gives one. */
export function withFontStacks(
  theme: Theme,
  stacks: { sans?: string; mono?: string; serif?: string },
): Theme {
  const replace = (vars: Vars): Vars =>
    new Map(
      [...vars].map(([name, value]) => {
        const role = /^--font-(sans|mono|serif)$/.exec(name)?.[1] as
          | keyof typeof stacks
          | undefined;
        return [name, (role && stacks[role]) ?? value];
      }),
    );
  return { shared: replace(theme.shared), light: replace(theme.light), dark: replace(theme.dark) };
}

const decls = (vars: Iterable<[string, string]>): string =>
  [...vars].map(([name, value]) => `${name}:${value};`).join("");

/**
 * For the chrome (the owner's app, the review page): raw values under their own names. Dark on `:root`, light under
 * `:root[data-theme="light"]`, and light for `data-theme="system"` when the browser prefers it, so the first paint
 * is right before any script runs.
 */
export function chromeCss(theme: Theme): string {
  const light = `${decls(theme.light)}color-scheme:light`;
  return (
    `:root{${decls(theme.shared)}${decls(theme.dark)}color-scheme:dark}\n` +
    `:root[data-theme="light"]{${light}}\n` +
    `@media (prefers-color-scheme: light){:root[data-theme="system"]{${light}}}\n`
  );
}

/**
 * For the artifact frame: every theme variable as `--austere-theme-<name>`, plus FRAME_ALIASES, all resolved (a
 * page or pack that sets `--primary` on its own subtree cannot shift them). Dark on `:root,body`; what differs in
 * light under `:root[data-austere-theme="light"]` (src/runtime/theme.ts sets it, and color-scheme).
 */
export function frameCss(theme: Theme): string {
  const frame = (mode: Mode): Vars => {
    const resolved = resolve(theme, mode);
    const out: Vars = new Map();
    for (const [name, value] of resolved) out.set(FRAME_PREFIX + name.slice(2), value);
    for (const [alias, name] of Object.entries(FRAME_ALIASES)) {
      const value = resolved.get(name);
      if (value === undefined)
        throw new Error(`the frame alias ${alias} names ${name}, which the theme lacks`);
      out.set(alias, value);
    }
    return out;
  };
  const dark = frame("dark");
  const light = [...frame("light")].filter(([name, value]) => dark.get(name) !== value);
  return (
    `:root,body{${decls(dark)}}` +
    `:root[data-austere-theme="light"],:root[data-austere-theme="light"] body{${decls(light)}}`
  );
}

/** For the server's plain pages (door pages, the hub's missing-file page): dark, light when the browser prefers it. */
export function pageCss(theme: Theme): string {
  return (
    `:root{${decls(theme.shared)}${decls(theme.dark)}color-scheme:dark}\n` +
    `@media (prefers-color-scheme: light){:root{${decls(theme.light)}color-scheme:light}}\n`
  );
}

/** For the website, which is dark only. */
export function siteCss(theme: Theme): string {
  return `:root{${decls(theme.shared)}${decls(theme.dark)}}\n`;
}
