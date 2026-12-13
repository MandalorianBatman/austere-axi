// Hosted Send: the queue is packed into addNote mutations the service takes, every note whole.
import assert from "node:assert/strict";
import test from "node:test";
import { clip, packNotes } from "../src/chrome/note-batches.ts";
import { LIMITS, mutation, parseClientFrame } from "../src/shared/sync.ts";
import type { NoteItem } from "../src/shared/sync.ts";

const key = { clientId: "AAAAAAAAAAAAAAAAAAAAAA", n: 1 };
const bytes = (items: NoteItem[]) => new TextEncoder().encode(JSON.stringify(items)).length;
const note = (i: number, size: number): NoteItem => ({
  kind: "annotation",
  target: `s${i}`,
  note: `${i}:${"é".repeat(size)}`,
});

test("a batch within the limit goes as one mutation", () => {
  const items = [note(1, 10), note(2, 10), { kind: "message" as const, text: "thanks" }];
  assert.deepEqual(packNotes(items), { batches: [items], tooBig: [] });
});

test("a batch over the limit is split in order, every part within it and accepted by the service", () => {
  // 40 notes of about 2 KB each: some 80 KB in all, far over one mutation.
  const items = Array.from({ length: 40 }, (_, i) => note(i, 1000));
  const { batches, tooBig } = packNotes(items);
  assert.deepEqual(tooBig, []);
  assert.ok(batches.length > 1);
  assert.deepEqual(batches.flat(), items, "every note once, in queue order");
  for (const [n, batch] of batches.entries()) {
    assert.ok(bytes(batch) <= LIMITS.noteItemsBytes);
    const frame = mutation("addNote", { items: batch }, { ...key, n: n + 1 });
    assert.equal(parseClientFrame(JSON.stringify(frame)).ok, true);
  }
  // Packed tight: no two neighbouring batches would have fit together.
  for (let i = 1; i < batches.length; i++)
    assert.ok(bytes([...batches[i - 1], batches[i][0]]) > LIMITS.noteItemsBytes);
});

test("a batch filled to exactly the limit is one mutation, one byte more is two", () => {
  const limit = 100;
  const fill = (n: number): NoteItem => ({ kind: "message", text: "x".repeat(n) });
  // Each `{"kind":"message","text":""}` is 28 bytes; two of them with `[`, `,` and `]` are 59.
  const exact = [fill(0), fill(limit - 59)];
  assert.equal(bytes(exact), limit);
  assert.equal(packNotes(exact, limit).batches.length, 1);
  assert.deepEqual(packNotes([fill(0), fill(limit - 58)], limit).batches.length, 2);
});

test("only a note too big on its own is refused, and named by its place; the rest still go", () => {
  const huge = note(2, LIMITS.noteItemsBytes / 2);
  const items = [note(1, 10), huge, note(3, 10)];
  const { batches, tooBig } = packNotes(items);
  assert.deepEqual(batches, [[items[0], items[2]]]);
  assert.deepEqual(tooBig, [{ index: 1, bytes: bytes([huge]) }]);
  assert.ok(tooBig[0].bytes > LIMITS.noteItemsBytes);
  // The service would refuse it too.
  const frame = JSON.stringify(mutation("addNote", { items: [huge] }, key));
  const parsed = parseClientFrame(frame);
  assert.equal(parsed.ok ? "" : parsed.error.code, "too_large");
});

test("a note too long to send is named by the start of its words, never through a surrogate pair", () => {
  assert.equal(clip("short", 40), "short");
  assert.equal(clip("word ".repeat(20), 10), "word word…");
  // A 😀 is two UTF-16 units: the 40th unit is the first half of one, so it goes whole.
  assert.equal(clip(`${"a".repeat(39)}😀b`, 40), `${"a".repeat(39)}…`);
});
