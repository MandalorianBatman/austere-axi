// How a Table's rows are ordered and filtered, from the text of their cells. No JSX and no DOM:
// test/table-data.test.ts runs it in Node.

/** What a column is sorted by, one per row: a number, the cell's text, or undefined for a cell with nothing to compare. */
export type SortKey = number | string | undefined;

/** A written number with what follows it: "$1,200" is 1200 with no unit, "-3.5%" is -3.5 "%", "40 ms" is 40 "ms". */
const NUMBER = /^([+\-−])?\s*[$€£¥₹]?\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(.*)$/;

/** Units that scale a figure: a column that mixes them ("900", "1.2k", "3M") is still one scale. */
const SCALE: Record<string, number> = {
  "": 1,
  k: 1e3,
  K: 1e3,
  m: 1e6,
  M: 1e6,
  b: 1e9,
  B: 1e9,
  bn: 1e9,
};

function numberOf(text: string): { n: number; unit: string } | null {
  const m = NUMBER.exec(text.trim());
  if (!m) return null;
  const n = Number(m[2].replace(/,/g, "") + (m[3] ?? ""));
  return { n: m[1] && m[1] !== "+" ? -n : n, unit: m[4].trim() };
}

/**
 * The keys one column sorts by. Figures sort as numbers when every cell that holds a digit is one figure and they
 * share a unit (or differ only by k, M, B); cells with no digit ("n/a", "—", empty) have no key and sort last.
 * Anything else ("2 days" beside "1 week", "20 → 30", names) sorts as text, where a run of digits counts as a number.
 */
export function sortKeys(texts: string[]): SortKey[] {
  const cells = texts.map((t) => t.trim());
  const figures = cells.map((t) => (/\d/.test(t) ? numberOf(t) : null));
  const held = figures.filter((f) => f !== null);
  const digits = cells.filter((t) => /\d/.test(t)).length;
  if (held.length && held.length === digits) {
    const units = new Set(held.map((f) => f.unit));
    if (units.size === 1) return figures.map((f) => f?.n);
    if ([...units].every((u) => u in SCALE))
      return figures.map((f) => (f ? f.n * SCALE[f.unit] : undefined));
  }
  return cells.map((t) => t || undefined);
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Ascending order of two keys of one column; a column's keys are all numbers or all text. */
export function compareKeys(a: number | string, b: number | string): number {
  return typeof a === "number" && typeof b === "number"
    ? a - b
    : collator.compare(String(a), String(b));
}

/** A row's cells as one lower-case line, which `rowMatches` searches. */
export function searchLine(cells: string[]): string {
  return cells.join("\n").toLowerCase();
}

/** Whether a row holds every word of the filter, in any cell and any order; case does not count. */
export function rowMatches(line: string, filter: string): boolean {
  return filter
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => line.includes(word));
}
