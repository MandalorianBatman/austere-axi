// Hosted: how a Send's notes are packed into `addNote` mutations, every note whole. Pure (no DOM), so the tests run it in Node.
import { LIMITS } from "../shared/sync.ts";
import type { NoteItem } from "../shared/sync.ts";

/** `text` cut to at most `max` characters plus an ellipsis, never through a surrogate pair: for naming a note, not for sending one. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return `${text.slice(0, end).trimEnd()}…`;
}

const utf8 = (text: string): number => new TextEncoder().encode(text).length;

export type NoteBatches = {
  /** The items each mutation takes, in queue order: each one's JSON is at most `limit` bytes. */
  batches: NoteItem[][];
  /** Queue positions (from 0) of items whose JSON is over `limit` on its own, with that size. */
  tooBig: { index: number; bytes: number }[];
};

/**
 * Packs the items, in order, into as few batches as fit: a batch's `JSON.stringify(items)` stays within `limit` UTF-8
 * bytes, as the service measures it (`parseClientFrame`). An item that does not fit even alone is left out and named.
 */
export function packNotes(items: NoteItem[], limit: number = LIMITS.noteItemsBytes): NoteBatches {
  const batches: NoteItem[][] = [];
  const tooBig: NoteBatches["tooBig"] = [];
  let batch: NoteItem[] = [];
  // `[` and `]`, plus each item and the comma before every item after the first.
  let bytes = 2;
  for (const [index, item] of items.entries()) {
    const size = utf8(JSON.stringify(item));
    if (size + 2 > limit) {
      tooBig.push({ index, bytes: size + 2 });
      continue;
    }
    if (batch.length && bytes + 1 + size > limit) {
      batches.push(batch);
      batch = [];
      bytes = 2;
    }
    bytes += size + (batch.length ? 1 : 0);
    batch.push(item);
  }
  if (batch.length) batches.push(batch);
  return { batches, tooBig };
}
