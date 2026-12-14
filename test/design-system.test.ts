// .agents/design-system/README.md names every theme variable (src/theme/) in two tables, tweakcn's and the derived
// ones, in file order. The tables copy no values; this keeps their names, their "Modes" column and the Tailwind names
// they claim in step with the files.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { TWEAKCN_COLOURS, TWEAKCN_DEFAULTS, parseTheme } from "../src/theme/theme.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string) =>
  fs.readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
const TWEAKCN = read("src/theme/tweakcn.css");
const DERIVED = read("src/theme/derived.css");
const README = read(".agents/design-system/README.md");
const TAILWIND = read("src/chrome/tailwind.css");
const theme = parseTheme(TWEAKCN, DERIVED);

/** tweakcn's ready-made shadow strings, which the parser drops. */
const DROPPED = /^--shadow(-(2xs|xs|sm|md|lg|xl|2xl))?$/;
/** The fixed palettes, named as groups under the tables rather than row by row. */
const PALETTE = /^--(drawing|hue)-/;

/** Names a theme file defines in its top-level `:root` and `.dark` rules, in file order. */
function fileNames(css: string): string[] {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = new Set<string>();
  for (const rule of body.matchAll(/^(?::root|\.dark)\s*\{([^}]*)\}/gm))
    for (const m of rule[1].matchAll(/(--[\w-]+)\s*:/g)) out.add(m[1]);
  return [...out];
}

/** The rows of the table under a `### <heading>` line: name → the other cells. */
function table(heading: string): Map<string, string[]> {
  const at = README.indexOf(`\n### ${heading}`);
  assert.ok(at >= 0, `the README has a "### ${heading}" section`);
  const end = README.indexOf("\n#", at + 1);
  const section = README.slice(at, end < 0 ? undefined : end);
  const rows = new Map<string, string[]>();
  for (const m of section.matchAll(/^\| `(--[\w-]+)` \|(.*)\|$/gm)) {
    assert.ok(!rows.has(m[1]), `${m[1]} is listed twice under "${heading}"`);
    rows.set(
      m[1],
      m[2].split("|").map((c) => c.trim()),
    );
  }
  return rows;
}

const tweakcnRows = table("tweakcn's names");
const derivedRows = table("Derived names");

test("the tweakcn table lists every tweakcn.css name, in file order", () => {
  const names = fileNames(TWEAKCN).filter((n) => !DROPPED.test(n));
  for (const name of Object.keys(TWEAKCN_DEFAULTS)) if (!names.includes(name)) names.push(name);
  assert.deepEqual([...tweakcnRows.keys()], names);
});

test("the derived table lists every derived.css name but the fixed palettes, in file order", () => {
  const names = fileNames(DERIVED).filter((n) => !PALETTE.test(n));
  assert.deepEqual([...derivedRows.keys()], names);
});

test('a derived name says "each" in Modes exactly when it has a .dark value', () => {
  for (const [name, cells] of derivedRows) {
    const modes = cells[1];
    assert.equal(modes, theme.light.has(name) ? "each" : "", `${name}: Modes`);
  }
});

test("every tweakcn colour is a Tailwind colour of the same name", () => {
  for (const name of TWEAKCN_COLOURS) {
    const bare = name.slice(2);
    assert.match(
      TAILWIND,
      new RegExp(`--color-${bare}:\\s*var\\(${name}\\);`),
      `tailwind.css maps --color-${bare} to var(${name})`,
    );
  }
});

test("each type step's row names the Tailwind sizes that read it", () => {
  const sizes = [...TAILWIND.matchAll(/--text-([\w-]+):\s*var\((--fs[\w-]*)\);/g)];
  assert.ok(sizes.length > 0, "tailwind.css maps its text-* sizes to the type steps");
  for (const [, size, step] of sizes) {
    const use = derivedRows.get(step)?.at(-1) ?? "";
    assert.ok(use.includes(`\`text-${size}\``), `${step}'s Use names text-${size}`);
  }
});
