// The theme's two modes (src/theme/): the settings that are not colours are the same in both, both modes keep the
// contrast rules of .agents/design-system/README.md (checked on the resolved colours), and the server's plain pages
// (src/cli/page-tokens.ts) write out the theme files' values.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PAGE_THEME, PAGE_TOKEN_STYLE } from "../src/cli/page-tokens.ts";
import { pageCss, parseTheme, resolve } from "../src/theme/theme.ts";
import { color, contrast } from "./lib/color.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");
const theme = parseTheme(read("src/theme/tweakcn.css"), read("src/theme/derived.css"));

const GROUNDS = ["background", "page", "card", "sunken", "popover", "secondary"];
const TEXT = [
  "foreground",
  "subtle-foreground",
  "secondary-foreground",
  "sidebar-foreground",
  "muted-foreground",
  "faint-foreground",
];

test("settings that are not colours are the same in both modes", () => {
  for (const name of theme.light.keys())
    if (/^--(font|radius|spacing|tracking)/.test(name))
      assert.equal(theme.light.get(name), theme.dark.get(name), `${name} differs by mode`);
  for (const name of theme.light.keys())
    assert.ok(
      !/^--(fs|pill|control|touch|dialog|ease|dur|radius-)/.test(name),
      `${name} is a setting: define it once, in :root`,
    );
});

for (const mode of ["dark", "light"] as const) {
  const values = resolve(theme, mode);
  const get = (name: string) => {
    const value = values.get(`--${name}`);
    assert.ok(value !== undefined, `--${name} is defined`);
    return color(value);
  };
  test(`${mode}: every text colour passes 4.5:1 on --background through --secondary`, () => {
    for (const text of TEXT)
      for (const ground of GROUNDS) {
        const ratio = contrast(get(text), get(ground));
        assert.ok(ratio >= 4.5, `--${text} on --${ground}: ${ratio.toFixed(2)}:1`);
      }
  });
  test(`${mode}: --input passes 3:1, and each -foreground 4.5:1 on its fill`, () => {
    for (const ground of GROUNDS) {
      const ratio = contrast(get("input"), get(ground));
      assert.ok(ratio >= 3, `--input on --${ground}: ${ratio.toFixed(2)}:1`);
    }
    for (const fill of ["primary", "destructive", "success"]) {
      const ratio = contrast(get(`${fill}-foreground`), get(fill));
      assert.ok(ratio >= 4.5, `--${fill}-foreground on --${fill}: ${ratio.toFixed(2)}:1`);
    }
  });
}

test("the plain pages write out the theme files", () => {
  assert.equal(PAGE_TOKEN_STYLE, pageCss(theme));
  assert.deepEqual([...PAGE_THEME.dark], [...theme.dark]);
  assert.ok(PAGE_TOKEN_STYLE.includes("--background:#0b0b0d;"));
});
