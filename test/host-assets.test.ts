// "austere-axi/host-assets" (dist/host-assets.json, written by scripts/build.ts): every file the
// runtime, pack and chrome builds wrote, and nothing else. Reads dist/, so it needs `npm run build`.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import type { HostAsset } from "../types/host-assets.d.ts";

const DIST = "dist";
const LIST = path.join(DIST, "host-assets.json");
// `npm test` builds only spec, sync and roles; this list comes from the runtime, packs and chrome.
const assets: HostAsset[] = fs.existsSync(LIST) ? JSON.parse(fs.readFileSync(LIST, "utf8")) : [];

test("dist/host-assets.json is built", () => {
  assert.ok(fs.existsSync(LIST), "dist/host-assets.json is missing: run npm run build");
});

const filesUnder = (dir: string): string[] =>
  fs
    .readdirSync(path.join(DIST, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(DIST, path.join(e.parentPath, e.name)).split(path.sep).join("/"));

test("every listed file exists, under one path each", () => {
  for (const a of assets)
    assert.ok(fs.statSync(path.join(DIST, a.dist)).isFile(), `dist/${a.dist}`);
  assert.equal(new Set(assets.map((a) => a.path)).size, assets.length, "a path is listed twice");
  assert.deepEqual(
    assets.map((a) => a.dist),
    assets.map((a) => a.dist).sort(),
    "sorted by dist",
  );
});

test("the runtime, every chrome file and every pack bundle is listed", () => {
  const listed = new Map(assets.map((a) => [a.dist, a]));
  const packs = fs.readdirSync(path.join(DIST, "packs")).map((id) => `packs/${id}/pack.js`);
  assert.ok(packs.length >= 2, "the bundled packs are built");
  const chrome = filesUnder("chrome");
  assert.ok(
    chrome.includes("chrome/shell.js") && chrome.some((f) => f.startsWith("chrome/icons/")),
  );
  for (const f of ["austere.js", ...chrome, ...packs])
    assert.ok(listed.has(f), `dist/${f} is not listed`);
  for (const f of packs) assert.equal(listed.get(f)?.path, f.replace(/\/pack\.js$/, ".js"));
});

test("nothing for the CLI, the server or a harness is listed", () => {
  for (const a of assets) {
    assert.match(a.dist, /^(austere\.js|chrome\/.+|packs\/[a-z0-9-]+\/pack\.js)$/, a.dist);
    assert.doesNotMatch(a.path, /(^|\/)\.\.?(\/|$)|^\//, a.path);
  }
});

test("each file's content type comes from its extension", () => {
  const types: Record<string, RegExp> = {
    ".js": /^text\/javascript; charset=utf-8$/,
    ".css": /^text\/css; charset=utf-8$/,
    ".png": /^image\/png$/,
  };
  for (const a of assets) {
    const want = types[path.extname(a.dist)];
    if (want) assert.match(a.contentType, want, a.dist);
    else assert.ok(a.contentType, a.dist);
  }
});

test("the published module (austere-axi/host-assets) holds the same list", async () => {
  const pub = await import("austere-axi/host-assets");
  assert.deepEqual(pub.HOST_ASSETS, assets);
});
