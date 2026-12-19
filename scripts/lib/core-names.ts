// The words of the pinned Infinitary copy say austere-axi. Applied to the extracted copy before it
// is compiled, so a moved pin needs no new word patch.
import fs from "node:fs";
import path from "node:path";

// The product's name as a word of prose. "Infinitary Labs" is the maker's name in notices, and
// lowercase names (infinitary-browser-axi, INFINITARY_*) are commands and settings the crew runs.
const NAME = /\bInfinitary\b(?!,? Labs)/g;

export const renameProduct = (text: string): string => text.replace(NAME, "austere-axi");

const EXTENSIONS = new Set([".ts", ".tsx", ".json", ".md", ".txt", ".html"]);
// What ships or compiles: the core, the words it shares, the two host files and its resources.
const ROOTS = ["src/core", "src/shared", "src/main", "src/renderer/src/plugins", "resources"];

// The frame script is a string the pinned copy runs by a hash written beside it: its bytes stay.
const KEPT = /[\\/]plugins[\\/]frameScript\.ts$/;

/** Renames in place under an extracted copy; returns how many files changed. */
export function renameTree(root: string): number {
  let changed = 0;
  for (const dir of ROOTS) {
    const from = path.join(root, dir);
    if (!fs.existsSync(from)) continue;
    for (const entry of fs.readdirSync(from, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = path.join(entry.parentPath, entry.name);
      if (/\.test\.tsx?$/.test(entry.name) || KEPT.test(file)) continue;
      // The launchers have no extension and speak to the crew too.
      const ext = path.extname(entry.name);
      if (ext && !EXTENSIONS.has(ext) && ext !== ".cmd") continue;
      const text = fs.readFileSync(file, "utf8");
      const next = renameProduct(text);
      if (next === text) continue;
      fs.writeFileSync(file, next);
      changed++;
    }
  }
  return changed;
}
