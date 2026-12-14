// The theme (src/theme/): the parser's reading of tweakcn.css and derived.css, the CSS it writes for each output, the
// frame's names that docs/writing-a-pack.md promises, and the fonts the build inlines (scripts/lib/theme-fonts.ts).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  FRAME_ALIASES,
  FRAME_PREFIX,
  TWEAKCN_REQUIRED,
  chromeCss,
  frameCss,
  pageCss,
  parseTheme,
  resolve,
  siteCss,
  withFontStacks,
} from "../src/theme/theme.ts";
import {
  fontsourceId,
  parseFontStack,
  serializeStack,
  themeFonts,
} from "../scripts/lib/theme-fonts.ts";
import { color, deltaE, hex, toOklab } from "./lib/color.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");
const TWEAKCN = read("src/theme/tweakcn.css");
const DERIVED = read("src/theme/derived.css");
const theme = parseTheme(TWEAKCN, DERIVED);

/** tweakcn.css with one declaration's value replaced in both blocks (or the declaration dropped when `value` is null). */
function editTweakcn(name: string, value: string | null): string {
  const re = new RegExp(`^([ \\t]*)${name}:[^;]*;\\r?$`, "gm");
  assert.match(TWEAKCN, re, `tweakcn.css has no ${name}`);
  return TWEAKCN.replace(re, (_, indent: string) =>
    value === null ? "" : `${indent}${name}: ${value};`,
  );
}

test("the real theme files parse: per-mode names, shared names, defaults", () => {
  for (const name of [
    "--background",
    "--primary",
    "--font-sans",
    "--radius",
    "--page",
    "--soft-alpha",
  ]) {
    assert.ok(theme.light.has(name), `${name} has a light value`);
    assert.ok(theme.dark.has(name), `${name} has a dark value`);
  }
  for (const name of ["--spacing", "--tracking-normal", "--fs", "--border-subtle", "--radius-sm"])
    assert.ok(theme.shared.has(name) && !theme.dark.has(name), `${name} is shared`);
  assert.equal(theme.light.get("--background"), "#f9f9fa");
  assert.equal(theme.dark.get("--background"), "#0b0b0d");
  for (const name of TWEAKCN_REQUIRED)
    assert.ok(theme.light.has(name) || theme.shared.has(name), name);
});

test("only top-level :root and .dark count; tweakcn's ready-made shadows are dropped", () => {
  const extra = `${TWEAKCN}
@theme inline { --color-background: var(--background); --font-sans: var(--font-sans); }
body { letter-spacing: var(--tracking-normal); }
@layer base { :root { --nested: red; } }
:root { --shadow-sm: 0 1px 2px black; --shadow-2xl: 0 9px 9px black; }
.dark { --shadow-sm: 0 1px 2px black; }
`;
  const t = parseTheme(extra, DERIVED);
  for (const name of ["--color-background", "--nested", "--shadow-sm", "--shadow-2xl"])
    assert.ok(!t.shared.has(name) && !t.light.has(name) && !t.dark.has(name), `${name} is ignored`);
  assert.equal(t.dark.get("--font-sans"), theme.dark.get("--font-sans"));
});

test("--spacing and --tracking-normal default when tweakcn leaves them out", () => {
  const without = editTweakcn("--spacing", null).replace(
    /^[ \t]*--tracking-normal:[^;]*;\r?$/m,
    "",
  );
  const t = parseTheme(without, DERIVED);
  assert.equal(t.shared.get("--spacing"), "0.25rem");
  assert.equal(t.shared.get("--tracking-normal"), "0em");
});

test("a missing tweakcn name stops the build, naming the file and the variable", () => {
  assert.throws(
    () => parseTheme(editTweakcn("--primary", null), DERIVED),
    /src\/theme\/tweakcn\.css: --primary/,
  );
  assert.throws(
    () => parseTheme(editTweakcn("--shadow-y", null), DERIVED),
    /src\/theme\/tweakcn\.css: --shadow-y/,
  );
});

test("derived.css may not redefine a tweakcn name", () => {
  assert.throws(
    () => parseTheme(TWEAKCN, `${DERIVED}\n:root { --primary: red; }\n`),
    /src\/theme\/derived\.css: --primary is a tweakcn name/,
  );
});

test("a var() of a name no theme file defines stops the build", () => {
  assert.throws(
    () =>
      parseTheme(
        TWEAKCN,
        `${DERIVED}\n:root { --x: color-mix(in srgb, var(--nope) 50%, white); }\n`,
      ),
    /src\/theme\/derived\.css: --x reads var\(--nope\)/,
  );
});

test("a cycle and a .dark-only name stop the build", () => {
  assert.throws(
    () => parseTheme(TWEAKCN, `${DERIVED}\n:root { --a: var(--b); --b: var(--a); }\n`),
    /src\/theme\/derived\.css: .*cycle: .*--a → --b → --a$/,
  );
  // A cycle inside tweakcn.css names tweakcn.css (derived.css is only the fallback).
  const looped = TWEAKCN.replace("--ring: #8fb0ff;", "--ring: var(--sidebar-ring);").replace(
    "--sidebar-ring: #8fb0ff;",
    "--sidebar-ring: var(--ring);",
  );
  assert.notEqual(looped, TWEAKCN);
  assert.throws(
    () => parseTheme(looped, DERIVED),
    /src\/theme\/tweakcn\.css: the theme's dark values have a cycle: .*--ring/,
  );
  assert.throws(
    () => parseTheme(TWEAKCN, `${DERIVED}\n.dark { --only-dark: red; }\n`),
    /src\/theme\/derived\.css: --only-dark is in \.dark but not in :root/,
  );
});

test("resolve substitutes theme names, per mode", () => {
  const dark = resolve(theme, "dark");
  const light = resolve(theme, "light");
  assert.equal(dark.get("--page"), "color-mix(in srgb, #0b0b0d 89%, black)");
  assert.equal(light.get("--page"), "color-mix(in oklab, #f9f9fa 20%, white)");
  assert.equal(dark.get("--success"), "#74d3a0");
  assert.equal(dark.get("--radius-md"), "0.5rem");
  for (const [name, value] of [...dark, ...light])
    assert.ok(!/var\(/.test(value), `${name} still reads ${value}`);
  const t = parseTheme(TWEAKCN, `${DERIVED}\n:root { --x: var(--primary, red); }\n`);
  assert.equal(resolve(t, "dark").get("--x"), "#8fb0ff", "a fallback goes with its var()");
});

test("derived.css writes colours as formulas, except its fixed palettes", () => {
  const fixed = /^--(chart-6|drawing-[\w-]+|hue-[\w-]+)$/;
  const tweakcnOnly = parseTheme(TWEAKCN, "");
  const tweakcnNames = new Set([...tweakcnOnly.light.keys(), ...tweakcnOnly.shared.keys()]);
  for (const vars of [theme.shared, theme.light, theme.dark])
    for (const [name, value] of vars) {
      if (tweakcnNames.has(name) || fixed.test(name)) continue;
      assert.ok(
        !/#[0-9a-f]{3,8}\b|\b(rgba?|hsla?|oklch|oklab|lab|lch)\(/i.test(value),
        `${name}: ${value} is a literal colour; write it with var() of tweakcn names`,
      );
      assert.ok(!/in oklch/.test(value), `${name}: mix in oklab or srgb, not oklch`);
    }
});

test("chromeCss: dark on :root, light for data-theme=light and for system under the media query", () => {
  const css = chromeCss(theme);
  const [root, light, media] = css.trim().split("\n");
  assert.match(root, /^:root\{--.*color-scheme:dark\}$/);
  assert.ok(root.includes("--background:#0b0b0d;") && root.includes("--fs:13px;"));
  assert.ok(
    root.includes("--page:color-mix(in srgb, var(--background) 89%, black);"),
    "raw values",
  );
  assert.match(light, /^:root\[data-theme="light"\]\{--.*color-scheme:light\}$/);
  assert.ok(light.includes("--background:#f9f9fa;") && !light.includes("--fs:"));
  assert.ok(media.startsWith('@media (prefers-color-scheme: light){:root[data-theme="system"]{'));
  assert.ok(media.includes(light.slice(light.indexOf("{"))));
});

/** The custom properties declared in a piece of CSS, as a map (the last one wins). */
function decls(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of body.matchAll(/(--[\w-]+):([^;]*);/g)) out.set(m[1], m[2]);
  return out;
}

test("frameCss: only --austere-* names, resolved, dark and what differs in light", () => {
  const css = frameCss(theme);
  const m =
    /^:root,body\{(.*)\}:root\[data-austere-theme="light"\],:root\[data-austere-theme="light"\] body\{(.*)\}$/.exec(
      css,
    );
  assert.ok(m, "two rules");
  const dark = decls(m[1]);
  const light = decls(m[2]);
  assert.ok(!css.includes("var("), "every value is resolved");
  for (const name of [...dark.keys(), ...light.keys()])
    assert.ok(name.startsWith("--austere-"), name);
  assert.equal(dark.get(`${FRAME_PREFIX}background`), "#0b0b0d");
  assert.equal(light.get(`${FRAME_PREFIX}background`), "#f9f9fa");
  assert.ok(dark.has(`${FRAME_PREFIX}fs`) && !light.has(`${FRAME_PREFIX}fs`), "shared values once");
  assert.equal(dark.get("--austere-bg"), dark.get(`${FRAME_PREFIX}page`));
  assert.equal(dark.get("--austere-accent"), "#8fb0ff");
  assert.equal(light.get("--austere-accent"), "#2a56c6");
  assert.equal(dark.get("--austere-radius"), "calc(0.5rem * 0.75)");
  assert.ok(!css.includes("color-scheme"), "src/runtime/theme.ts sets it");
});

test("every --austere-* name docs/writing-a-pack.md promises is in the frame", () => {
  const promised = new Set(read("docs/writing-a-pack.md").match(/--austere-[\w-]+/g) ?? []);
  assert.ok(promised.size >= 13, "the doc lists the names");
  const frame = decls(frameCss(theme));
  for (const name of promised) {
    // `--austere-theme-<name>` is the doc's placeholder; a named one is a theme variable, not an alias.
    if (name === FRAME_PREFIX) continue;
    if (!name.startsWith(FRAME_PREFIX))
      assert.ok(name in FRAME_ALIASES, `${name} is a frame alias`);
    assert.ok(frame.has(name), `${name} is written`);
  }
  assert.ok(
    [...promised].some((name) => name.startsWith(FRAME_PREFIX) && name !== FRAME_PREFIX),
    "names some",
  );
});

test("pageCss and siteCss", () => {
  assert.match(
    pageCss(theme),
    /^:root\{--.*color-scheme:dark\}\n@media \(prefers-color-scheme: light\)\{:root\{--.*color-scheme:light\}\}\n$/,
  );
  const site = siteCss(theme);
  assert.match(site, /^:root\{--.*\}\n$/);
  assert.ok(site.includes("--background:#0b0b0d;") && !site.includes("#f9f9fa"));
});

test("withFontStacks replaces the font names in every mode", () => {
  const t = withFontStacks(theme, { sans: "X, sans-serif" });
  assert.equal(t.light.get("--font-sans"), "X, sans-serif");
  assert.equal(t.dark.get("--font-sans"), "X, sans-serif");
  assert.equal(t.dark.get("--font-mono"), theme.dark.get("--font-mono"));
});

test("theme fonts: today's stacks and faces from the seeded tweakcn.css", () => {
  const fonts = themeFonts(theme);
  assert.equal(
    fonts.stacks.sans,
    '"Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  );
  assert.equal(
    fonts.stacks.mono,
    '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace',
  );
  assert.equal(fonts.faces.sans?.face, "Inter Variable");
  assert.equal(fonts.faces.sans?.files[0].weight, "100 900");
  assert.match(fonts.faces.sans?.files[0].file ?? "", /inter-latin-wght-normal\.woff2$/);
  assert.equal(fonts.faces.mono?.face, "JetBrains Mono Variable");
  assert.match(fonts.faces.mono?.unicodeRange ?? "", /^U\+0000-00FF,/);
});

test("theme fonts: a font that is not installed says what to install", () => {
  const t = parseTheme(
    editTweakcn("--font-sans", '"Definitely Not Installed", sans-serif'),
    DERIVED,
  );
  assert.throws(
    () => themeFonts(t),
    /--font-sans names "Definitely Not Installed", which is not installed\. Add it: npm install -D @fontsource-variable\/definitely-not-installed/,
  );
});

test("theme fonts: a system-only stack inlines nothing", () => {
  const t = parseTheme(editTweakcn("--font-sans", "ui-sans-serif, system-ui, sans-serif"), DERIVED);
  const fonts = themeFonts(t);
  assert.equal(fonts.faces.sans, undefined);
  assert.equal(fonts.stacks.sans, "ui-sans-serif, system-ui, sans-serif");
  assert.ok(fonts.faces.mono, "mono still inlined");
});

test("theme fonts: one stack for both modes", () => {
  const twoFonts = TWEAKCN.replace(/(\.dark \{[\s\S]*?--font-sans: )"Inter"/, '$1"Roboto"');
  assert.notEqual(twoFonts, TWEAKCN);
  assert.throws(
    () => themeFonts(parseTheme(twoFonts, DERIVED)),
    /--font-sans differs between :root and \.dark/,
  );
});

test("font stacks: parse, quote and name packages as tweakcn writes them", () => {
  assert.deepEqual(parseFontStack('"Inter", ui-sans-serif, Source Serif 4'), [
    { name: "Inter", quoted: true },
    { name: "ui-sans-serif", quoted: false },
    { name: "Source Serif 4", quoted: false },
  ]);
  assert.equal(
    serializeStack(parseFontStack("Source Serif 4, -apple-system, serif")),
    '"Source Serif 4", -apple-system, serif',
  );
  assert.equal(fontsourceId("JetBrains Mono"), "jetbrains-mono");
  assert.equal(fontsourceId("Source Serif 4"), "source-serif-4");
});

test("the test evaluator reads oklch() and hsl() as CSS does", () => {
  // Fixed values, independent of the evaluator's own conversions.
  assert.equal(hex(color("oklch(62.8% 0.2577 29.23)")), "#ff0000");
  assert.equal(hex(color("oklch(0.145 0 0)")), "#0a0a0a");
  assert.equal(hex(color("oklch(1 0 none)")), "#ffffff");
  assert.equal(hex(color("hsl(210 50% 40%)")), "#336699");
  assert.equal(hex(color("hsl(-120 100% 50%)")), "#0000ff");
  assert.equal(hex(color("hsl(0.5turn 100% 50%)")), "#00ffff");
  assert.equal(hex(color("hsl(120, 100%, 25%)")), "#008000");
});

test("an export in oklch (tweakcn's default) evaluates like the same colours in hex", () => {
  const oklch = TWEAKCN.replace(/#[0-9a-f]{6}\b/gi, (h) => {
    const { L, A, B } = toOklab(color(h));
    const C = Math.hypot(A, B);
    const hue = ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
    return `oklch(${L.toFixed(5)} ${C.toFixed(5)} ${hue.toFixed(3)})`;
  });
  assert.notEqual(oklch, TWEAKCN);
  const fromOklch = parseTheme(oklch, DERIVED);
  let compared = 0;
  for (const mode of ["dark", "light"] as const) {
    const want = resolve(theme, mode);
    const got = resolve(fromOklch, mode);
    for (const [name, value] of want) {
      let expected: ReturnType<typeof color>;
      try {
        expected = color(value);
      } catch {
        continue; // not a colour (a size, a font, a shadow)
      }
      compared++;
      assert.ok(deltaE(color(got.get(name) ?? ""), expected) < 0.05, `${mode} ${name}`);
    }
  }
  assert.ok(compared > 100, `compared ${compared} colours`);
});
