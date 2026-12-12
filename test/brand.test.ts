// The mark is drawn from one source (src/shared/brand.ts): the favicon file the site and the server serve is that
// text, and the chrome's tile and the server pages' tile use the same path.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FAVICON_INLINE_LINK, FAVICON_SVG, MARK_PATH, markTile } from "../src/shared/brand.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("site/favicon.svg is the favicon brand.ts draws", () => {
  const file = fs
    .readFileSync(path.join(ROOT, "site/favicon.svg"), "utf8")
    .replace(/\r\n/g, "\n")
    .trim();
  assert.equal(file, FAVICON_SVG, "rewrite site/favicon.svg from FAVICON_SVG");
});

test("the inline favicon and the tile carry the mark", () => {
  assert.ok(decodeURIComponent(FAVICON_INLINE_LINK).includes(MARK_PATH));
  assert.ok(markTile(18).includes(`d="${MARK_PATH}"`));
  assert.match(markTile(18), /aria-hidden="true"/);
});
