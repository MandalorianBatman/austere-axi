// The chrome's two themes (src/chrome/tokens.css): the light block overrides colours only, both themes keep the
// contrast rules of .agents/design-system/README.md, and the server's plain pages (src/cli/page-tokens.ts) write out
// the same values.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PAGE_TOKENS } from "../src/cli/page-tokens.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = fs
  .readFileSync(path.join(ROOT, "src/chrome/tokens.css"), "utf8")
  .replace(/\r\n/g, "\n");

function block(selector: string): Map<string, string> {
  const at = SRC.indexOf(`\n${selector} {`);
  assert.ok(at >= 0, `tokens.css has no ${selector} rule`);
  const start = SRC.indexOf("{", at) + 1;
  const body = SRC.slice(start, SRC.indexOf("\n}", start)).replace(/\/\*[\s\S]*?\*\//g, "");
  const out = new Map<string, string>();
  for (const m of body.matchAll(/--([-\w]+)\s*:\s*([^;]+);/g))
    out.set(m[1], m[2].trim().replace(/\s+/g, " "));
  return out;
}

const dark = block(":root");
const light = new Map([...dark, ...block(':root[data-theme="light"]')]);

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const GROUNDS = ["bg", "bg-page", "bg-2", "bg-3", "surface", "surface-2"];
const TEXT = ["text", "text-2", "text-3", "muted", "faint"];

test("the light theme overrides existing colour tokens only", () => {
  for (const name of block(':root[data-theme="light"]').keys()) {
    assert.ok(dark.has(name), `--${name} is not a dark token`);
    assert.ok(
      !/^(fs|font|radius|pill|control|touch|dialog|ease|dur)/.test(name),
      `--${name} is not a colour`,
    );
  }
});

for (const [theme, t] of [
  ["dark", dark],
  ["light", light],
] as const) {
  test(`${theme}: every text token passes 4.5:1 on --bg through --surface-2`, () => {
    for (const text of TEXT)
      for (const ground of GROUNDS) {
        const ratio = contrast(t.get(text)!, t.get(ground)!);
        assert.ok(ratio >= 4.5, `--${text} on --${ground}: ${ratio.toFixed(2)}:1`);
      }
  });
  test(`${theme}: --line-input passes 3:1 and --accent-ink 4.5:1 on --accent`, () => {
    for (const ground of GROUNDS) {
      const ratio = contrast(t.get("line-input")!, t.get(ground)!);
      assert.ok(ratio >= 3, `--line-input on --${ground}: ${ratio.toFixed(2)}:1`);
    }
    assert.ok(contrast(t.get("accent-ink")!, t.get("accent")!) >= 4.5);
    assert.ok(contrast(t.get("red-ink")!, t.get("red")!) >= 4.5);
  });
  test(`${theme}: the plain pages' colours are tokens.css's`, () => {
    for (const [name, value] of Object.entries(PAGE_TOKENS[theme]))
      assert.equal(value, t.get(name), `--${name}`);
  });
}

test("the design-system table lists each token's light value", () => {
  const readme = fs.readFileSync(path.join(ROOT, ".agents/design-system/README.md"), "utf8");
  const lightOwn = block(':root[data-theme="light"]');
  const rows = new Map<string, string[]>();
  for (const m of readme.matchAll(/^\| `--([-\w]+)` \|(.*)\|$/gm))
    rows.set(
      m[1],
      m[2].split("|").map((c) => c.trim().replace(/^`|`$/g, "")),
    );
  assert.deepEqual([...rows.keys()], [...dark.keys()], "the table's tokens, in file order");
  for (const [name, cells] of rows) {
    assert.equal(cells[0], dark.get(name), `--${name} (dark)`);
    assert.equal(cells[1], lightOwn.get(name) ?? "", `--${name} (light)`);
  }
});
