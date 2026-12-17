// A card posted again keeps every version, says what changed, and tells the owner which statements differ from the
// version they last saw (the same statement comparison the review page uses). Reading the hub writes nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openDatabase } from "../src/cli/hub.ts";
import {
  getCard,
  listCards,
  markSeen,
  postCard,
  sourceCard,
  writeIfNew,
} from "../src/cli/cards.ts";
import type { CardPatch } from "../src/cli/cards.ts";

async function db() {
  return openDatabase(":memory:");
}

const V1 =
  'root = Stack([intro, pick])\nintro = TextContent("Ship it on Friday?")\npick = RadioGroup("when", ["Friday", "Monday"])\n';
const TEXT = V1.replace("Ship it on Friday?", "Ship it on Thursday?");
const CHOICES = TEXT.replace('["Friday", "Monday"]', '["Friday", "Monday", "Never"]');

const post = (
  d: Awaited<ReturnType<typeof db>>,
  body: string,
  at: number,
  actions = [{ label: "Go" }],
) => postCard(d, { title: "Release", task: "T-1", project: "p", body, actions }, at);

test("a card posted again keeps each version and names what changed", async () => {
  const d = await db();
  const { id } = post(d, V1, 1000);
  post(d, TEXT, 2000);
  post(d, CHOICES, 3000, [{ label: "Go" }, { label: "Wait" }]);
  const c = getCard(d, id)!;
  assert.deepEqual(
    c.revisions?.map((r) => [r.rev, r.summary, r.changed]),
    [
      [2, "Changed the text", ["intro"]],
      [3, "Changed the choices", ["pick"]],
    ],
  );
  const kept = d.prepare("SELECT rev, body FROM card_revisions ORDER BY rev").all();
  assert.equal(kept.length, 3);
  assert.equal(kept[0].body, V1);
  d.close();
});

test("a title, text and choices changed together read as one line", async () => {
  const d = await db();
  const { id } = post(d, V1, 1000);
  post(d, TEXT.replace('"Monday"', '"Tuesday"'), 2000, []);
  assert.equal(getCard(d, id)!.revisions?.[0].summary, "Changed the text and the choices");
  d.close();
});

test("a post that changes nothing adds no version", async () => {
  const d = await db();
  const { id } = post(d, V1, 1000);
  post(d, V1, 2000);
  assert.equal(getCard(d, id)!.revisions, undefined);
  d.close();
});

test("the statements changed since the owner last saw the card are the ones that differ", async () => {
  const d = await db();
  const { id } = post(d, V1, 1000);
  markSeen(d, [id], 1500);
  post(d, TEXT, 2000);
  post(d, CHOICES, 3000);
  assert.deepEqual(getCard(d, id)!.since_changed, ["intro", "pick"]);
  markSeen(d, [id], 3500);
  assert.equal(getCard(d, id)!.since_changed, undefined);
  d.close();
});

test("a card never seen has nothing to compare with", async () => {
  const d = await db();
  const { id } = post(d, V1, 1000);
  post(d, TEXT, 2000);
  assert.equal(getCard(d, id)!.since_changed, undefined);
  d.close();
});

test("a card made before versions were kept saves its earlier version when it is posted again", async () => {
  const d = await db();
  const { id } = post(d, V1, 1000);
  d.exec("DELETE FROM card_revisions");
  markSeen(d, [id], 1500);
  post(d, TEXT, 2000);
  const c = getCard(d, id)!;
  assert.deepEqual(c.since_changed, ["intro"]);
  assert.equal(c.revisions?.length, 1);
  d.close();
});

test("reading cards writes nothing", async () => {
  const d = await db();
  const { id } = post(d, V1, 1000);
  markSeen(d, [id], 1500);
  post(d, TEXT, 2000);
  const before = Number(d.prepare("SELECT total_changes() AS n").get()?.n);
  listCards(d);
  getCard(d, id);
  assert.equal(Number(d.prepare("SELECT total_changes() AS n").get()?.n), before);
  d.close();
});

test("a source that rewrites its card keeps each version too", async () => {
  const d = await db();
  const patch = (body: string): CardPatch => ({
    kind: "decision",
    state: "open",
    title: "Plan",
    body,
  });
  writeIfNew(d, "firstmate", "/home", "AUA-1", patch(V1), 1000);
  const id = sourceCard(d, "firstmate", "/home", "AUA-1")!.id;
  markSeen(d, [id], 1500);
  writeIfNew(d, "firstmate", "/home", "AUA-1", patch(TEXT), 2000);
  const c = getCard(d, id)!;
  assert.deepEqual(
    c.revisions?.map((r) => r.summary),
    ["Changed the text"],
  );
  assert.deepEqual(c.since_changed, ["intro"]);
  d.close();
});
