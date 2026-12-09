// How a Table's rows are ordered and filtered (src/runtime/overrides/_table-data.ts): the page sorts by these keys.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareKeys,
  rowMatches,
  searchLine,
  sortKeys,
} from "../src/runtime/overrides/_table-data.ts";
import type { SortKey } from "../src/runtime/overrides/_table-data.ts";

/** The cells in ascending order, as the page sorts them: a cell with no key stays last. */
function ascending(cells: string[]): string[] {
  const keys = sortKeys(cells);
  const order = cells.map((_, i) => i);
  const last = (k: SortKey) => (k === undefined ? 1 : 0);
  order.sort((a, b) => {
    const [x, y] = [keys[a], keys[b]];
    return x === undefined || y === undefined ? last(x) - last(y) : compareKeys(x, y);
  });
  return order.map((i) => cells[i]);
}

test("figures sort as numbers: signs, thousands, decimals, currency and a shared unit", () => {
  assert.deepEqual(ascending(["10", "9", "100"]), ["9", "10", "100"]);
  assert.deepEqual(ascending(["$1,200", "$900", "$12,000.50"]), ["$900", "$1,200", "$12,000.50"]);
  assert.deepEqual(ascending(["+25.9", "-3.1", "+2.10", "−40"]), ["−40", "-3.1", "+2.10", "+25.9"]);
  assert.deepEqual(ascending(["120 ms", "27 ms", "9 ms"]), ["9 ms", "27 ms", "120 ms"]);
  assert.deepEqual(ascending(["12%", "7.5%", "100%"]), ["7.5%", "12%", "100%"]);
  assert.deepEqual(sortKeys(["1.5", "1.10"]), [1.5, 1.1], "a decimal is one number, not two");
});

test("k, M and B scale a figure, so a column that mixes them is in order", () => {
  assert.deepEqual(ascending(["1.2k", "900", "3M", "45k"]), ["900", "1.2k", "45k", "3M"]);
  assert.deepEqual(ascending(["$2bn", "$300M", "$40k"]), ["$40k", "$300M", "$2bn"]);
  // One unit throughout is not a scale: "m" here is minutes.
  assert.deepEqual(sortKeys(["5m", "30m"]), [5, 30]);
});

test("a cell with no digit has no key and sorts last; an empty column has none", () => {
  assert.deepEqual(sortKeys(["12 ms", "n/a", "", "—", "7 ms"]), [
    12,
    undefined,
    undefined,
    undefined,
    7,
  ]);
  assert.deepEqual(ascending(["n/a", "12 ms", "", "7 ms"]), ["7 ms", "12 ms", "n/a", ""]);
  assert.deepEqual(sortKeys(["", " "]), [undefined, undefined]);
});

test("anything that is not one figure with one unit sorts as text, digits by their value", () => {
  // Units that differ, ranges, versions, dates and names: text, where "10" comes after "2".
  assert.deepEqual(ascending(["10 days", "2 days", "1 week"]), ["1 week", "2 days", "10 days"]);
  assert.deepEqual(ascending(["20 → 30", "170 → 180", "100 → 110"]), [
    "20 → 30",
    "100 → 110",
    "170 → 180",
  ]);
  assert.deepEqual(ascending(["v1.10.0", "v1.9.2", "v1.2.0"]), ["v1.2.0", "v1.9.2", "v1.10.0"]);
  assert.deepEqual(ascending(["2026-11-04", "2025-12-31", "2026-02-01"]), [
    "2025-12-31",
    "2026-02-01",
    "2026-11-04",
  ]);
  assert.deepEqual(ascending(["svc-10", "Svc-2", "api"]), ["api", "Svc-2", "svc-10"]);
  assert.deepEqual(sortKeys(["high", "", "low"]), ["high", undefined, "low"]);
});

test("a filter finds rows that hold every word, in any cell, whatever the case", () => {
  const line = searchLine(["svc-Billing-12", "Payments", "27 ms", "down"]);
  assert.equal(rowMatches(line, "billing"), true);
  assert.equal(rowMatches(line, "  DOWN   billing "), true, "words in any order, spaces ignored");
  assert.equal(rowMatches(line, "billing ok"), false, "every word must be there");
  assert.equal(rowMatches(line, ""), true, "no filter keeps every row");
  assert.equal(
    rowMatches(searchLine(["ab", "cd"]), "bc"),
    false,
    "a word does not run across two cells",
  );
});
