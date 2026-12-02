// Pin-order saves (src/chrome/page-actions.ts): one at a time, the newer order after the one in flight, and a read of
// the sidebar that began before the last save landed shows the owner's order, never the older one it was answered with.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pinMark, pinsAfterRead, savePinOrder } from "../src/chrome/page-actions.ts";
import type { PageIO } from "../src/chrome/page-actions.ts";

const rows = (...ids: string[]) => ids.map((id) => ({ id }));
const ids = (list: readonly { id: string }[]) => list.map((r) => r.id);

test("pin order: saves run one at a time; a read that began before the last save keeps the owner's order", async () => {
  const sent: string[][] = [];
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_route: string | URL | Request, init?: RequestInit) => {
    sent.push((JSON.parse(String(init?.body)) as { ids: string[] }).ids);
    if (sent.length === 1) await held;
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  let reloads = 0;
  const fails: string[] = [];
  const io: PageIO = {
    say: () => 0,
    fail: (text) => fails.push(text),
    clear: () => {},
    reload: () => void reloads++,
    copy: () => {},
  };
  try {
    const server = rows("a", "b", "c");
    const early = pinMark();
    assert.deepEqual(
      ids(pinsAfterRead(early, [], server)),
      ["a", "b", "c"],
      "no save: the server's",
    );

    // Two quick moves: the first save is held, the second waits for it.
    const first = savePinOrder(["c", "a", "b"], io);
    void savePinOrder(["c", "b", "a"], io);
    const local = rows("c", "b", "a");
    // The read that began before them comes back with the old order: the owner's stands, for the pages still pinned
    // (b was unpinned elsewhere meanwhile; d was pinned elsewhere and comes last).
    assert.deepEqual(ids(pinsAfterRead(early, local, rows("a", "c", "d"))), ["c", "a", "d"]);
    assert.deepEqual(ids(pinsAfterRead(early, local, undefined)), ["c", "b", "a"], "a failed read");

    release();
    await first;
    assert.deepEqual(
      sent,
      [
        ["c", "a", "b"],
        ["c", "b", "a"],
      ],
      "one at a time, the newer after",
    );
    assert.equal(reloads, 1, "the lists are read once, after the last save");
    assert.deepEqual(fails, []);

    // Landed: a read that began before still cannot bring the old order back; one that begins now shows the server's.
    assert.deepEqual(ids(pinsAfterRead(early, local, server)), ["c", "b", "a"]);
    assert.deepEqual(ids(pinsAfterRead(pinMark(), local, server)), ["a", "b", "c"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});
