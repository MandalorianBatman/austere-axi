// No literal colour outside src/theme/: the chrome, the artifact page and the bundled packs take every colour from a
// theme variable (src/theme/README.md), so a tweakcn paste retheme them all. A literal here is a hex colour or a
// colour function (rgb(), hsl(), oklch() …); comments are skipped. Named colours (white, black) are not checked.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Where literals are not allowed: a directory, the file extensions checked in it, recursively. */
const SCOPES: { dir: string; ext: RegExp }[] = [
  { dir: "src/chrome", ext: /\.(css|ts|tsx)$/ },
  { dir: "src/runtime", ext: /(^|[\\/])austere\.css$|\.tsx$/ },
  { dir: "packs/diagrams/src", ext: /\.(css|js|jsx|ts|tsx)$/ },
  { dir: "packs/shadcn/src", ext: /\.(css|js|jsx|ts|tsx)$/ },
  { dir: "site", ext: /\.css$/ },
];

/** The literals that are not theme colours. Each needs a reason; keep this list tiny. */
const ALLOWED: {
  file: RegExp;
  literal: RegExp;
  /** Matched against the literal's declaration, its rule (selector included) or its line. */
  in: keyof Context;
  context: RegExp;
}[] = [
  {
    // A mask's stops (and the custom properties that hold them) are alpha only: black is "fully shown".
    file: /./,
    literal: /^#000(000)?$/i,
    in: "declaration",
    context: /(^|[\s{;])(-webkit-)?mask(-image|Image)?\s*:|--[\w-]*(fade|mask)[\w-]*\s*:/,
  },
  {
    // A heatmap cell's ink is black or white by its fill's lightness (a relative colour of the theme-mixed fill):
    // the contrast rule, which no theme colour can express.
    file: /^packs\/diagrams\/src\/diagrams\.css$/,
    literal: /^lab\(\)$/,
    in: "line",
    context: /^\s*color: lab\(from var\(--dg-hm-fill\) /,
  },
  {
    // The Drawing stress example feeds the sanitizer a fill it must strip; it is agent input, not a style.
    file: /^src\/runtime\/components\/Drawing\.tsx$/,
    literal: /^#ff0000$/i,
    in: "line",
    context: /fill="#ff0000" style="fill:red"/,
  },
];

/**
 * A hex colour (not an id, anchor, entity or private field), or a colour function with a colour inside it: numbers,
 * a template hole, var() or calc() (so a TS helper named `rgb(c)` is not one).
 */
const LITERAL =
  /(?<![\w&.$-])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\((?=\s*(?:[\d.+-]|\$\{|var\(|calc\(|from\s|none\b))/gi;

function files(dir: string, ext: RegExp): string[] {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  return fs
    .readdirSync(abs, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && ext.test(e.name))
    .map((e) => path.relative(ROOT, path.join(e.parentPath, e.name)).split(path.sep).join("/"))
    .filter((f) => !/\.test\.[jt]sx?$/.test(f))
    .sort();
}

/** The source with comments blanked out (same length, so offsets and line numbers hold). */
function withoutComments(src: string, css: boolean): string {
  const blank = (m: string) => m.replace(/[^\n]/g, " ");
  let out = src.replace(/\/\*[\s\S]*?\*\//g, blank);
  // A line comment in TS: `//` not after a `:` (a URL) and not inside a quote on that line before it.
  if (!css)
    out = out.replace(
      /^([^"'`\n]*?)(?<!:)(\/\/.*)$/gm,
      (_, pre: string, c: string) => pre + blank(c),
    );
  return out;
}

interface Context {
  declaration: string;
  rule: string;
  line: string;
}

/** What a literal at `at` sits in: its declaration and its rule (each from its start to the literal), its line. */
function contextOf(src: string, at: number): Context {
  const from = (chars: string) =>
    Math.max(...[...chars].map((c) => src.lastIndexOf(c, at - 1))) + 1;
  const end = src.indexOf("\n", at);
  return {
    declaration: src.slice(from(";{}"), at),
    rule: src.slice(from("}"), at),
    line: src.slice(from("\n"), end < 0 ? undefined : end),
  };
}

test("no literal colours outside src/theme/", () => {
  const found: string[] = [];
  const used = new Set<(typeof ALLOWED)[number]>();
  let checked = 0;
  for (const scope of SCOPES)
    for (const file of files(scope.dir, scope.ext)) {
      checked++;
      const raw = fs.readFileSync(path.join(ROOT, file), "utf8");
      const src = withoutComments(raw, file.endsWith(".css"));
      for (const m of src.matchAll(LITERAL)) {
        const literal = m[0].replace(/\($/, "()");
        const at = m.index;
        const context = contextOf(src, at);
        const ok = ALLOWED.find(
          (a) => a.file.test(file) && a.literal.test(literal) && a.context.test(context[a.in]),
        );
        if (ok) {
          used.add(ok);
          continue;
        }
        const line = src.slice(0, at).split("\n").length;
        const text = raw.split(/\r?\n/)[line - 1].trim().slice(0, 100);
        found.push(`${file}:${line}: ${literal}  ${text}`);
      }
    }
  assert.ok(checked > 50, `checked ${checked} files`);
  // An exception that matches nothing would quietly let a new literal in: drop it.
  assert.deepEqual(
    ALLOWED.filter((a) => !used.has(a)).map((a) => `${a.file} ${a.literal} ${a.context}`),
    [],
    "allowlist entries that match nothing",
  );
  assert.deepEqual(
    found,
    [],
    `use a theme variable (src/theme/), or color-mix() of one, instead of:\n${found.join("\n")}`,
  );
});

test("the literal matcher finds colours and skips ids, anchors and entities", () => {
  const hits = (s: string) => [...s.matchAll(LITERAL)].map((m) => m[0]);
  assert.deepEqual(hits("color: #fff; background: #1b1b1fcc; border: #abcd"), [
    "#fff",
    "#1b1b1fcc",
    "#abcd",
  ]);
  assert.deepEqual(hits("rgba(0, 0, 0, 0.5) hsl(1 2% 3%) oklch(0.5 0 0)"), [
    "rgba(",
    "hsl(",
    "oklch(",
  ]);
  assert.deepEqual(hits("`rgb(${r}, 0, 0)` rgba(var(--x), 0.5)"), ["rgb(", "rgba("]);
  assert.deepEqual(
    hits('href="#settings" #root &#39; this.#cache #add-x color-mix(in oklab, a, b) rgb(c)'),
    [],
  );
});
