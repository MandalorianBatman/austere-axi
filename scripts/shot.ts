// npm run shot -- <file.html|url> [--out shot.png] [--width 1280] [--height 900] [--full] [--parts] [--figure] [--scale 2]
//
// Renders an artifact headlessly with the freshly built runtime (requests for
// austere.js / bundled packs, including the CDN tag, are served from dist/,
// and installed packs from AUSTERE_AXI_STATE_DIR)
// and saves a screenshot. --figure crops to the first card that holds a diagram or chart (the first card
// when it has none); --scale sets the device pixel ratio. Prints page errors, render errors, and with --parts
// every data-austere-part a reviewer could click, grouped by statement.
//
// Browser: CHROME_PATH if set, otherwise an installed Chrome (channel "chrome").
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { launchBrowser } from "./lib/browser.ts";
import { ROOT } from "./lib/plugins.ts";
import { installedPackFile } from "../src/cli/packs.ts";

const args = process.argv.slice(2);
const flag = <T>(name: string, fallback: T): T | string | true => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = args[i + 1];
  return v && !v.startsWith("--") ? v : true;
};
const target = args.find(
  (a, i) =>
    !a.startsWith("--") &&
    !(i > 0 && args[i - 1].startsWith("--") && !["--full", "--parts"].includes(args[i - 1])),
);
if (!target) {
  console.error(
    "usage: npm run shot -- <file.html|url> [--out shot.png] [--width 1280] [--height 900] [--full] [--parts] [--figure] [--scale 2]",
  );
  process.exit(2);
}
const url = /^https?:|^file:/.test(target) ? target : pathToFileURL(path.resolve(target)).href;
const width = Number(flag("width", 1280));
const height = Number(flag("height", 900));
// A bare --out (no value) yields true, as before; it fails at mkdirSync.
const out = flag("out", path.join(ROOT, ".dev", `shot-${width}.png`)) as string;

const { browser, reason } = await launchBrowser();
if (!browser) {
  console.error(`Could not start a browser: ${reason}`);
  process.exit(2);
}
const page = await browser.newPage({
  viewport: { width, height },
  deviceScaleFactor: Number(flag("scale", 1)),
});
const problems: string[] = [];
page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
page.on("console", (m) => {
  if (m.type() === "error" || (m.type() === "warning" && m.text().startsWith("[austere]")))
    problems.push(`console: ${m.text()}`);
});
// Packs the page loads from the CDN come from this machine's installed packs
// (AUSTERE_AXI_STATE_DIR), so a page with a pack renders offline too.
await page.route(/^https:\/\/cdn\.jsdelivr\.net\/npm\/(.+)@(\d[^/]*)\/dist\/pack\.js$/, (route) => {
  const [, name, version] =
    /^https:\/\/cdn\.jsdelivr\.net\/npm\/(.+)@(\d[^/]*)\/dist\/pack\.js$/.exec(
      route.request().url(),
    )!;
  const file = installedPackFile(name, version);
  if (!file) return route.continue();
  route.fulfill({
    path: file,
    contentType: "text/javascript",
    headers: { "access-control-allow-origin": "*" },
  });
});
// The runtime and bundled packs come from dist/, wherever the page points.
await page.route(/\/(austere\.js|packs\/[\w-]+\/pack\.js)(\?.*)?$/, (route) => {
  const name = /\/(austere\.js|packs\/[\w-]+\/pack\.js)(\?.*)?$/.exec(route.request().url())![1];
  route.fulfill({ path: path.join(ROOT, "dist", name), contentType: "text/javascript" });
});
await page.goto(url, { waitUntil: "load" });
await page.waitForTimeout(1500);
const info = await page.evaluate(() => {
  const parts: Record<string, (string | null)[]> = {};
  for (const el of document.querySelectorAll("[data-austere-part]")) {
    const id = el.closest("[data-oui-id]")?.getAttribute("data-oui-id") || "(none)";
    (parts[id] ||= []).push(el.getAttribute("data-austere-part"));
  }
  return {
    statements: new Set(
      Array.from(document.querySelectorAll("[data-oui-id]"), (el) =>
        el.getAttribute("data-oui-id"),
      ),
    ).size,
    renderErrors: Array.from(document.querySelectorAll(".austere-render-error")).map((e) =>
      e.textContent.trim(),
    ),
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    parts,
  };
});
fs.mkdirSync(path.dirname(out), { recursive: true });
// The first card around a drawing at least 300 x 150 px: the picture a gallery thumbnail shows.
// Cards have no border since the page restyle, so they are found by class. A drawing is a diagram
// frame (an HTML one such as Heatmap too) or a chart's svg; a diagram outside any card crops to its frame.
const figure = flag("figure", false)
  ? await page.evaluateHandle(() => {
      const CARD = ".openui-card-card, .openui-card-sunk, .openui-card-clear";
      for (const el of document.querySelectorAll("figure.austere-diagram, svg")) {
        const r = el.getBoundingClientRect();
        if (r.width < 300 || r.height < 150) continue;
        return el.closest(CARD) || el.closest("figure.austere-diagram") || el;
      }
      // No drawing (a form or a list): the first card, the section that opens the page.
      for (const el of document.querySelectorAll(CARD)) {
        const r = el.getBoundingClientRect();
        if (r.width >= 300 && r.height >= 100) return el;
      }
      return null;
    })
  : null;
const card = figure?.asElement();
if (card) await card.screenshot({ path: out });
else await page.screenshot({ path: out, fullPage: !!flag("full", false) });
await browser.close();

console.log(`screenshot: ${out}`);
console.log(
  `statements on screen: ${info.statements} (value-only components like Col/Series and hidden tab panels are not counted)`,
);
if (info.overflowX) console.log(`WARNING: page scrolls horizontally at ${width}px`);
for (const e of info.renderErrors) console.log(`render error: ${e}`);
for (const p of problems) console.log(p);
if (flag("parts", false)) {
  for (const [id, list] of Object.entries(info.parts)) {
    console.log(
      `parts in ${id}: ${list.slice(0, 12).join(" | ")}${list.length > 12 ? ` (+${list.length - 12})` : ""}`,
    );
  }
  if (!Object.keys(info.parts).length) console.log("parts: none");
}
if (info.renderErrors.length || problems.some((p) => p.startsWith("pageerror")))
  process.exitCode = 1;
