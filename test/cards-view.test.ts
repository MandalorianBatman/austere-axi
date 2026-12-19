// The hub's Cards view, its order (src/chrome/cards-order.ts): sections, sorts, the manual order, and the rule that a
// card being looked at never moves.
import assert from "node:assert/strict";
import test from "node:test";
import { arrange, hold, join, moveCard, needsYou } from "../src/chrome/cards-order.ts";
import type { CardSection } from "../src/chrome/cards-order.ts";
import type { CardGroup, CardKind, CardsResponse, HubCard } from "../src/shared/hub-api.ts";

const GROUPS: CardGroup[] = [
  "Stopped on you",
  "Holding up work",
  "Waiting on you",
  "New since you looked",
  "Sent",
  "Quiet",
];

function card(id: string, group: CardGroup, kind: CardKind, project: string | null): HubCard {
  return {
    id,
    source: "agent",
    source_ref: "",
    project,
    task_key: null,
    kind,
    raised_by: "agent",
    stopped: 0,
    holds: 0,
    priority: null,
    title: id,
    text: null,
    url: null,
    pr: null,
    actions: [],
    state: "open",
    created_at: 1,
    updated_at: 1,
    seen_at: null,
    group,
    score: 30,
    body: "",
    body_default: true,
    answer: null,
    thread: [],
    answers_next: null,
    mate: "unknown",
    unread_reply: false,
  };
}

/** The server's answer: every group in order, the cards in attention order inside each. */
function response(cards: HubCard[]): CardsResponse {
  return {
    groups: GROUPS.map((group) => ({ group, cards: cards.filter((c) => c.group === group) })),
  };
}

const CARDS = [
  card("a", "Stopped on you", "decision", "shop"),
  card("b", "Waiting on you", "merge", "blog"),
  card("c", "Waiting on you", "attention", "shop"),
  card("d", "New since you looked", "note", "blog"),
  card("e", "Quiet", "plan", null),
];
const DATA = response(CARDS);
const ALL = { project: "", kind: "" } as const;
const ids = (s: CardSection[]) =>
  s.map((x) => `${x.title ?? "-"}: ${x.cards.map((c) => c.id).join("")}`);

test("attention: the groups in order with their cards, an empty group hidden", () => {
  assert.deepEqual(ids(arrange(DATA, ALL, "attention", [])), [
    "Stopped on you: a",
    "Waiting on you: bc",
    "New since you looked: d",
    "Quiet: e",
  ]);
  // A filter that empties a group hides it too.
  assert.deepEqual(ids(arrange(DATA, { project: "shop", kind: "" }, "attention", [])), [
    "Stopped on you: a",
    "Waiting on you: c",
  ]);
  assert.deepEqual(ids(arrange(DATA, { project: "", kind: "note" }, "attention", [])), [
    "New since you looked: d",
  ]);
  assert.deepEqual(arrange(response([]), ALL, "attention", []), []);
});

test("needs you: the first four groups (an unread note too); Sent and Quiet do not", () => {
  assert.deepEqual(
    GROUPS.map((g) => needsYou({ group: g })),
    [true, true, true, true, false, false],
  );
});

test("project and type sorts: one run, attention order breaking ties; no project last", () => {
  assert.deepEqual(ids(arrange(DATA, ALL, "project", [])), ["-: bdace"]);
  assert.deepEqual(ids(arrange(DATA, ALL, "type", [])), ["-: caebd"]);
});

test("manual: the saved order, cards it does not hold first; a move saves the order on screen", () => {
  assert.deepEqual(ids(arrange(DATA, ALL, "manual", ["e", "d", "c", "b", "a"])), ["-: edcba"]);
  // c and a are new to the saved order: first, in attention order.
  assert.deepEqual(ids(arrange(DATA, ALL, "manual", ["e", "d", "b"])), ["-: acedb"]);
  const shown = ["a", "c", "e", "d", "b"];
  assert.deepEqual(moveCard(["e", "d", "b"], shown, "b", "a", false), ["b", "a", "c", "e", "d"]);
  assert.deepEqual(moveCard(["e", "d", "b"], shown, "a", "e", true), ["c", "e", "a", "d", "b"]);
  // A card dropped on itself, or on one that is not there, changes nothing.
  assert.deepEqual(moveCard(shown, shown, "a", "a", false), shown);
  assert.deepEqual(moveCard(shown, shown, "a", "zz", false), shown);
});

test("hold: while the owner looks, nothing moves and new cards wait; looking away shows the newest", () => {
  const before = arrange(DATA, ALL, "attention", []);
  const seenD = { ...CARDS[3], seen_at: 2, group: "Quiet" as const };
  const fresh = card("f", "Stopped on you", "attention", "shop");
  const after = arrange(
    response([fresh, CARDS[0], CARDS[1], CARDS[2], seenD, CARDS[4]]),
    ALL,
    "attention",
    [],
  );
  assert.deepEqual(ids(after), ["Stopped on you: fa", "Waiting on you: bc", "Quiet: de"]);

  const held = hold(before, after, true);
  assert.deepEqual(ids(held.sections), ids(before), "every card stays where it was");
  assert.equal(held.held, 1, "the new card waits");
  assert.equal(
    held.sections[2].cards[0].seen_at,
    2,
    "a card on screen shows its newest data in place",
  );

  // A card that went away stays until the owner looks away.
  const gone = arrange(response(CARDS.slice(1)), ALL, "attention", []);
  assert.deepEqual(ids(hold(before, gone, true).sections), ids(before));

  assert.deepEqual(hold(before, after, false), { sections: after, held: 0 });
});

// Intent (the plan for the First mate's views): its cards join the same groups and pass the same
// project, kind and search filters as the hub's own.
test("a First mate card joins its group under one header and passes the same filters", () => {
  const sections = arrange(response(CARDS), { project: "", kind: "" }, "attention", []);
  const extra = [
    {
      id: "fm",
      group: "Waiting on you" as const,
      kind: "merge" as const,
      project: "shop",
      words: "Add the Shakedown note METE-2",
    },
  ];
  const all = join(sections, extra, { project: "", kind: "", q: "" }, "attention");
  assert.deepEqual(
    all.filter((s) => s.title === "Waiting on you").map((s) => s.extra.map((c) => c.id)),
    [["fm"]],
  );
  const shown = (filter: { project: string; kind: CardKind | ""; q: string }) =>
    join([], extra, filter, "attention").flatMap((s) => s.extra.map((c) => c.id));
  assert.deepEqual(shown({ project: "shop", kind: "merge", q: "shakedown" }), ["fm"]);
  assert.deepEqual(shown({ project: "blog", kind: "", q: "" }), []);
  assert.deepEqual(shown({ project: "", kind: "plan", q: "" }), []);
  assert.deepEqual(shown({ project: "", kind: "", q: "absent" }), []);
});
