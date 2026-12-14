// The theme for the server's plain pages (door-page.ts, hub-page.ts), which load no bundle and no chrome stylesheet:
// every theme variable (src/theme/tweakcn.css and derived.css) as a custom property, dark and, under
// prefers-color-scheme: light, light. The bundled CLI carries the two files' text (__AUSTERE_THEME__, scripts/build.ts);
// from source they are read beside this module.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pageCss, parseTheme } from "../theme/theme.ts";
import type { Theme } from "../theme/theme.ts";

function themeFiles(): { tweakcn: string; derived: string } {
  if (typeof __AUSTERE_THEME__ !== "undefined" && __AUSTERE_THEME__) return __AUSTERE_THEME__;
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../theme");
  return {
    tweakcn: fs.readFileSync(path.join(dir, "tweakcn.css"), "utf8"),
    derived: fs.readFileSync(path.join(dir, "derived.css"), "utf8"),
  };
}

const files = themeFiles();

/** The theme the plain pages are drawn with (test/page-tokens.test.ts checks its contrast). */
export const PAGE_THEME: Theme = parseTheme(files.tweakcn, files.derived);

/** The custom properties, dark by default and light when the browser prefers light. */
export const PAGE_TOKEN_STYLE: string = pageCss(PAGE_THEME);
