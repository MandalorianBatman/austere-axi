import assert from "node:assert/strict";
import test from "node:test";
import { outlinePads } from "../src/runtime/annotate.ts";

const box = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  width,
  height,
});

test("a lone part's outline stands 4px out on every side", () => {
  assert.deepEqual(outlinePads([box(0, 0, 100, 20)]), [{ left: 4, top: 4, right: 4, bottom: 4 }]);
});

test("two parts 4px apart share the gap and keep their outlines apart", () => {
  const [a, b] = outlinePads([box(0, 0, 100, 20), box(0, 24, 100, 20)]);
  assert.equal(a.bottom, 1);
  assert.equal(b.top, 1);
  // 20 + 1 (a's pad) < 24 - 1 (b's pad): 2px clear between them.
  assert.equal(24 - b.top - (20 + a.bottom), 2);
  assert.deepEqual([a.left, a.right, a.top], [4, 4, 4]);
});

test("side by side, touching parts get flush outlines", () => {
  const [a, b] = outlinePads([box(0, 0, 50, 20), box(50, 0, 50, 20)]);
  assert.equal(a.right, 0);
  assert.equal(b.left, 0);
});

test("a part nested in another keeps its full pad", () => {
  assert.deepEqual(outlinePads([box(0, 0, 200, 200), box(20, 20, 50, 20)])[1], {
    left: 4,
    top: 4,
    right: 4,
    bottom: 4,
  });
});
