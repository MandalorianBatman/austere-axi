// A shadcn `*-foreground` is text on its own surface (.agents/design-system/README.md, "The theme"). The one the hub
// once read as a page text level is --secondary-foreground: with the shipped theme it looks the same, but a tweakcn
// theme whose --secondary is light in dark mode turns that text dark on dark. So it appears only in a rule that also
// puts --secondary under it, and never in a class string outside the shadcn components (src/chrome/ui/).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const SCOPES: { dir: string; ext: RegExp }[] = [
  { dir: "src/chrome", ext: /\.(css|ts|tsx)$/ },
  { dir: "src/runtime", ext: /\.(css|ts|tsx)$/ },
  { dir: "packs/diagrams/src", ext: /\.(css|js|jsx|ts|tsx)$/ },
  { dir: "packs/shadcn/src", ext: /\.(css|js|jsx|ts|tsx)$/ },
];
/** shadcn's own components, and the Tailwind names for the theme's colours. */
const SKIP = /^src\/chrome\/(ui\/|tailwind\.css$)/;
const USE = /--(?:austere-theme-)?secondary-foreground\b|\btext-secondary-foreground\b/;

function files(dir: string, ext: RegExp): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...files(rel, ext));
    else if (ext.test(entry.name)) out.push(rel);
  }
  return out;
}

test("--secondary-foreground is text on --secondary only", () => {
  const bad: string[] = [];
  for (const { dir, ext } of SCOPES)
    for (const file of files(dir, ext)) {
      if (SKIP.test(file)) continue;
      const src = fs.readFileSync(path.join(ROOT, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      if (!USE.test(src)) continue;
      if (!file.endsWith(".css")) {
        bad.push(`${file}: a class string or style reads --secondary-foreground`);
        continue;
      }
      for (const rule of src.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
        const body = rule[2];
        if (!USE.test(body)) continue;
        if (/(^|[;\s])background(-color)?\s*:\s*var\(--(austere-theme-)?secondary\)/.test(body))
          continue;
        bad.push(`${file}: ${rule[1].trim().split("\n").pop()?.trim()}`);
      }
    }
  assert.deepEqual(bad, [], "use --subtle-foreground for page text, or put --secondary under it");
});
