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
import { postToTask } from "../src/cli/firstmate.ts";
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
  postCard(
    d,
    {
      title: "Release plan",
      task: "T-1",
      project: "p",
      body: TEXT.replace('"Monday"', '"Tuesday"'),
    },
    2000,
  );
  assert.equal(
    getCard(d, id)!.revisions?.[0].summary,
    "Changed the title, the text and the choices",
  );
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

test("a source's own rewrites are not versions, so a status line adds no thread line", async () => {
  const d = await db();
  const patch = (body: string, title = "Plan"): CardPatch => ({
    kind: "decision",
    state: "open",
    title,
    body,
  });
  writeIfNew(d, "firstmate", "/home", "AUA-1", patch(V1), 1000);
  const id = sourceCard(d, "firstmate", "/home", "AUA-1")!.id;
  writeIfNew(d, "firstmate", "/home", "AUA-1", patch(TEXT, "Plan: now waiting"), 2000);
  assert.equal(getCard(d, id)!.revisions, undefined);
  assert.equal(d.prepare("SELECT COUNT(*) AS n FROM card_revisions").get()?.n, 0);
  d.close();
});

test("a worker's posts on a task are versions; the first is version 1 and a status line between adds none", async () => {
  const d = await db();
  const worker = (body: string) => ({
    title: "Postgres or SQLite?",
    text: null,
    url: null,
    body,
    actions: [{ label: "Go" }],
    plan: false,
  });
  writeIfNew(
    d,
    "firstmate",
    "/home",
    "pick-db",
    { kind: "note", state: "working", title: "pick-db" },
    500,
  );
  const id = postToTask(d, "/home", "pick-db", worker(V1), 1000);
  assert.equal(getCard(d, id)!.revisions, undefined, "a first post is not a change");
  markSeen(d, [id], 1500);
  writeIfNew(d, "firstmate", "/home", "pick-db", { title: "pick-db: still working" }, 1700);
  postToTask(d, "/home", "pick-db", worker(TEXT), 2000);
  const c = getCard(d, id)!;
  assert.deepEqual(
    c.revisions?.map((r) => [r.rev, r.summary]),
    [[2, "Changed the text"]],
  );
  assert.deepEqual(c.since_changed, ["intro"]);
  d.close();
});

test("a change to an option or a wrapped choice reads as the choices, not the text", async () => {
  const d = await db();
  const options = (label: string) =>
    `root = Stack([intro, pick])\nintro = TextContent("Where?")\npick = RadioGroup("where", [a, b])\na = RadioItem("${label}", "a")\nb = RadioItem("Mars", "b")\n`;
  const wrapped = (n: number) =>
    `root = Stack([intro, pick])\nintro = TextContent("Where?")\npick = FormControl("Where?",\n  OptionCards("where", [${n === 1 ? '"x"' : '"x", "y"'}]))\n`;
  const first = post(d, options("Moon"), 1000).id;
  post(d, options("Earth"), 2000);
  assert.equal(getCard(d, first)!.revisions?.[0].summary, "Changed the choices");
  const second = postCard(
    d,
    { title: "Wrapped", task: "T-2", project: "p", body: wrapped(1) },
    3000,
  ).id;
  postCard(d, { title: "Wrapped", task: "T-2", project: "p", body: wrapped(2) }, 4000);
  assert.equal(getCard(d, second)!.revisions?.[0].summary, "Changed the choices");
  d.close();
});

test("a card the ledger has cleared back to its plain form outlines nothing", async () => {
  const d = await db();
  const { id } = post(d, V1, 1000);
  markSeen(d, [id], 1500);
  post(d, TEXT, 2000);
  assert.deepEqual(getCard(d, id)!.since_changed, ["intro"]);
  // firstmate ends the question: the post goes and the card is the plain one made from its title.
  d.prepare("UPDATE cards SET body = NULL, actions = '[]' WHERE id = ?").run(id);
  assert.equal(getCard(d, id)!.since_changed, undefined);
  d.close();
});

test("a status line that retitles the card after a re-post keeps the outline", async () => {
  const d = await db();
  const { id } = post(d, V1, 1000);
  markSeen(d, [id], 1500);
  post(d, TEXT, 2000);
  d.prepare("UPDATE cards SET title = ? WHERE id = ?").run("Waiting on you: Release", id);
  assert.deepEqual(getCard(d, id)!.since_changed, ["intro"]);
  d.close();
});
