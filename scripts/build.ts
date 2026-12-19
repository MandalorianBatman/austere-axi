// Builds everything the published package needs into dist/:
//   austere.js       runtime (React + OpenUI renderer + curated library + review layer), CSS inlined
//   packs/<id>/      bundled component packs (pack.js + catalog.json), loaded by
//                    pages that call their components
//   pack-kit.mjs     builds third-party packs (`austere-axi components build`)
//   spec.json        library JSON schema for `austere-axi check`
//   prompt.md        component reference for `austere-axi spec`
//   catalog.json     every component (signature, group, tier, examples) for `components`
//   chrome/          review UI and the hub shell, served by the local server
//   cli.mjs          the CLI + server, dependencies bundled
//   sync.mjs         hosted-page sync protocol ("austere-axi/sync"), zod bundled
//   text-roles.mjs   how each component's arguments read as plain text ("austere-axi/text-roles")
//   host-assets.json what a host serves to browsers at /rt/<version>/ (host-assets.mjs: "austere-axi/host-assets")
//   harness/omp.js   the omp / Pi extension that wakes an idle agent session; .js, which omp's extensions/ folder loads
//   harness/copilot/extension.mjs   the same for Copilot CLI; link the folder into ~/.copilot/extensions/
//   harness/opencode.js   the same for OpenCode; link it into ~/.config/opencode/plugins/
import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import {
  IIFE_TSCONFIG,
  ROOT,
  bundledPackSources,
  bundledPacksPlugin,
  chartLabelsPlugin,
  chromeThemePlugin,
  estimateTokens,
  loadLibrary,
  registryPlugin,
  slimHighlighterPlugin,
  tailwindPlugin,
  themePlugin,
  zodLocalesPlugin,
} from "./lib/plugins.ts";
import { guideStubPlugin } from "../src/pack-kit/shim.ts";
import type { HostAsset } from "../types/host-assets.d.ts";

const DIST = path.join(ROOT, "dist");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
  version: string;
};
const only = process.argv.slice(2);
const want = (step: string): boolean => only.length === 0 || only.includes(step);

// A full build starts empty, so output an older build made (a removed pack, a dropped asset) cannot ship in the package.
if (only.length === 0) fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// The files under dist/ a host serves to browsers, by the step that wrote them (paths below dist/).
type HostStep = "runtime" | "packs" | "chrome";
const hostFiles: Partial<Record<HostStep, string[]>> = {};
const hostStep = (dist: string): HostStep =>
  dist.startsWith("chrome/") ? "chrome" : dist.startsWith("packs/") ? "packs" : "runtime";
const distPath = (file: string) =>
  path.relative(DIST, path.resolve(file)).split(path.sep).join("/");
const filesUnder = (dir: string): string[] =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => distPath(path.join(e.parentPath, e.name)));

async function buildRuntime() {
  const result = await esbuild.build({
    entryPoints: [path.join(ROOT, "src/runtime/index.tsx")],
    bundle: true,
    format: "iife",
    minify: true,
    target: "es2020",
    jsx: "automatic",
    legalComments: "none",
    loader: { ".css": "text" },
    tsconfigRaw: IIFE_TSCONFIG,
    define: {
      "process.env.NODE_ENV": '"production"',
      __AUSTERE_VERSION__: JSON.stringify(pkg.version),
    },
    plugins: [
      themePlugin,
      registryPlugin,
      slimHighlighterPlugin,
      chartLabelsPlugin,
      zodLocalesPlugin,
      bundledPacksPlugin(DIST),
      // Usage guides are catalog text (`components show`); the page never reads them.
      guideStubPlugin,
    ],
    // One runtime per page: a second copy (an exported page, which inlines one, opened for
    // review) would render the page twice and open two annotate boxes. The first sets
    // window.__austere; any later copy does nothing.
    banner: { js: "if(!window.__austere){" },
    footer: { js: "}" },
    outfile: path.join(DIST, "austere.js"),
    metafile: true,
    logLevel: "warning",
  });
  hostFiles.runtime = Object.keys(result.metafile.outputs).map(distPath);
  const size = fs.statSync(path.join(DIST, "austere.js")).size;
  console.log(`runtime  dist/austere.js ${(size / 1024 / 1024).toFixed(2)} MB`);
  return result;
}

async function buildPacks() {
  const { buildPack } = await import("../src/pack-kit/index.ts");
  process.env.OPENUI_TELEMETRY_DISABLED = "1";
  // A pack removed from packs/ must not linger in dist/, where the CLI and runtime would still find it.
  fs.rmSync(path.join(DIST, "packs"), { recursive: true, force: true });
  const served: string[] = (hostFiles.packs = []);
  for (const p of bundledPackSources()) {
    const outDir = path.join(DIST, "packs", p.id);
    const { catalog, warnings } = await buildPack({
      dir: p.dir,
      esbuild,
      outDir,
      version: pkg.version,
    });
    for (const w of warnings) console.warn(`pack     ${p.id}: ${w}`);
    // catalog.json is for the CLI; the page loads pack.js.
    served.push(`packs/${p.id}/pack.js`);
    console.log(
      `pack     dist/packs/${p.id}/pack.js ${(catalog.size / 1024).toFixed(1)} KB (${catalog.components.map((c) => c.name).join(", ")})`,
    );
  }
}

const packsBuilt = () =>
  bundledPackSources().every((p) => fs.existsSync(path.join(DIST, "packs", p.id, "catalog.json")));

async function buildPackKit() {
  const out = path.join(DIST, "pack-kit.mjs");
  await esbuild.build({
    entryPoints: [path.join(ROOT, "src/pack-kit/index.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    minify: true,
    legalComments: "none",
    banner: {
      js: "import { createRequire as __austereRequire } from 'node:module'; const require = __austereRequire(import.meta.url);",
    },
    define: { "process.env.NODE_ENV": '"production"' },
    outfile: out,
    logLevel: "warning",
  });
  console.log(`packkit  dist/pack-kit.mjs ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
}

// "austere-axi/sync" for austere-cloud and the CLI: platform-neutral ESM (Workers, browsers, Node), zod inside.
async function buildSync() {
  const out = path.join(DIST, "sync.mjs");
  await esbuild.build({
    entryPoints: [path.join(ROOT, "src/shared/sync.ts")],
    bundle: true,
    platform: "neutral",
    format: "esm",
    target: "es2022",
    minify: true,
    legalComments: "none",
    plugins: [zodLocalesPlugin],
    outfile: out,
    logLevel: "warning",
  });
  console.log(`sync     dist/sync.mjs ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
}

async function buildSpec() {
  const lib = await loadLibrary();
  const prompt = lib.prompt();
  // The parser validates against the library's JSON schema, not the prompt spec.
  fs.writeFileSync(path.join(DIST, "spec.json"), JSON.stringify(lib.schema()));
  fs.writeFileSync(path.join(DIST, "prompt.md"), prompt);
  fs.writeFileSync(path.join(DIST, "catalog.json"), JSON.stringify(lib.catalog(pkg.version)));
  const names = Object.keys(lib.austereLibrary.components);
  console.log(
    `spec     ${names.length} components, prompt ${prompt.length} chars (~${estimateTokens(prompt)} tokens)`,
  );
}

// "austere-axi/text-roles" for hosts that read a page without running it: plain data, no imports.
async function buildTextRoles() {
  const out = path.join(DIST, "text-roles.mjs");
  await esbuild.build({
    entryPoints: [path.join(ROOT, "src/shared/text-roles.ts")],
    bundle: true,
    platform: "neutral",
    format: "esm",
    target: "es2022",
    minify: true,
    legalComments: "none",
    outfile: out,
    logLevel: "warning",
  });
  console.log(`roles    dist/text-roles.mjs ${(fs.statSync(out).size / 1024).toFixed(1)} KB`);
}

async function buildChrome() {
  const outDir = path.join(DIST, "chrome");
  // Everything in dist/chrome is served to browsers, so nothing an older build wrote may stay.
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  await esbuild.build({
    entryPoints: ["chrome.ts", "chrome.css", "shell.tsx", "shell.css"].map((f) =>
      path.join(ROOT, "src/chrome", f),
    ),
    bundle: true,
    minify: true,
    format: "iife",
    target: "es2020",
    jsx: "automatic",
    tsconfigRaw: IIFE_TSCONFIG,
    alias: { "@": path.join(ROOT, "src") },
    define: { "process.env.NODE_ENV": '"production"' },
    outdir: outDir,
    // The hosted page socket reads frames with the sync module, which bundles zod.
    plugins: [themePlugin, chromeThemePlugin, tailwindPlugin, zodLocalesPlugin],
    logLevel: "warning",
  });
  // The hub's app icons (the web-app manifest, a notification's art): committed PNGs, re-rendered by `npm run icons`.
  // Only the PNGs: an OS file beside them (.DS_Store, Thumbs.db) would be listed as a host asset.
  fs.cpSync(path.join(ROOT, "src/chrome/icons"), path.join(outDir, "icons"), {
    recursive: true,
    filter: (src) => fs.statSync(src).isDirectory() || src.endsWith(".png"),
  });
  hostFiles.chrome = filesUnder(outDir);
  console.log("chrome   dist/chrome/");
}

async function buildCli() {
  const out = path.join(DIST, "cli.mjs");
  await esbuild.build({
    entryPoints: [path.join(ROOT, "src/cli/main.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    banner: {
      js: "#!/usr/bin/env node\nimport { createRequire as __austereRequire } from 'node:module'; const require = __austereRequire(import.meta.url);",
    },
    define: {
      __AUSTERE_VERSION__: JSON.stringify(pkg.version),
      __AUSTERE_BUNDLED__: "true",
      // The theme files as text, for the plain pages (src/cli/page-tokens.ts), which run without src/ beside them.
      __AUSTERE_THEME__: JSON.stringify({
        tweakcn: fs.readFileSync(path.join(ROOT, "src/theme/tweakcn.css"), "utf8"),
        derived: fs.readFileSync(path.join(ROOT, "src/theme/derived.css"), "utf8"),
      }),
    },
    outfile: out,
    logLevel: "warning",
  });
  fs.chmodSync(out, 0o755);
  console.log(`cli      dist/cli.mjs ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
}

// The harness extensions that wake an idle agent session: loaded by the harness, node builtins only.
// omp / Pi (Bun) loads a .js file; Copilot CLI loads `<name>/extension.mjs` and provides its SDK;
// OpenCode (Bun) loads `*.js` and `*.ts` from its plugins/ folders.
async function buildHarness() {
  const builds = [
    { entry: "src/harness/omp.ts", out: "harness/omp.js" },
    { entry: "src/harness/copilot-extension.ts", out: "harness/copilot/extension.mjs" },
    { entry: "src/harness/opencode-plugin.ts", out: "harness/opencode.js" },
  ];
  for (const b of builds) {
    const out = path.join(DIST, b.out);
    await esbuild.build({
      entryPoints: [path.join(ROOT, b.entry)],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node20",
      external: ["@github/copilot-sdk", "@github/copilot-sdk/*"],
      outfile: out,
      logLevel: "warning",
    });
    console.log(`harness  dist/${b.out} ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
  }
}

const CONTENT_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

// dist/host-assets.json and host-assets.mjs ("austere-axi/host-assets"): what the runtime, pack and
// chrome steps wrote. A partial build keeps the entries of the steps it did not run.
function writeHostAssets() {
  if (!Object.keys(hostFiles).length) return;
  const file = path.join(DIST, "host-assets.json");
  const before = fs.existsSync(file)
    ? (JSON.parse(fs.readFileSync(file, "utf8")) as HostAsset[])
    : [];
  const files = [
    ...before.map((a) => a.dist).filter((d) => !hostFiles[hostStep(d)]),
    ...Object.values(hostFiles).flat(),
  ].sort();
  const assets = files.map((dist): HostAsset => {
    const contentType = CONTENT_TYPES[path.extname(dist)];
    if (!contentType) throw new Error(`dist/${dist}: no content type for a host to serve it with`);
    // A bundled pack is served as packs/<id>.js.
    const pack = /^packs\/([^/]+)\/pack\.js$/.exec(dist);
    return { path: pack ? `packs/${pack[1]}.js` : dist, dist, contentType };
  });
  fs.writeFileSync(file, JSON.stringify(assets, null, 1) + "\n");
  fs.writeFileSync(
    path.join(DIST, "host-assets.mjs"),
    `export const HOST_ASSETS = ${JSON.stringify(assets)};\n`,
  );
  console.log(`host     dist/host-assets.json ${assets.length} files`);
}

if (want("packs") || (want("runtime") && !packsBuilt())) await buildPacks();
if (want("packkit")) await buildPackKit();
if (want("sync")) await buildSync();
if (want("roles")) await buildTextRoles();
if (want("runtime")) await buildRuntime();
if (want("spec")) await buildSpec();
if (want("chrome") && fs.existsSync(path.join(ROOT, "src/chrome/chrome.ts"))) await buildChrome();
if (want("cli") && fs.existsSync(path.join(ROOT, "src/cli/main.ts"))) await buildCli();
if (want("harness")) await buildHarness();
// The First mate's pinned core needs Node 24, as running it does. Without it the server says it is unavailable.
if (want("core") && !process.env.AUSTERE_AXI_NO_CORE) {
  if (Number(process.versions.node.split(".")[0]) >= 24)
    await (await import("./build-core.ts")).buildCore(DIST);
  else
    console.log(`core     skipped: the First mate needs Node 24, this is ${process.versions.node}`);
}
writeHostAssets();
