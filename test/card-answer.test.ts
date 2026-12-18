// The focused card's answers and keys (src/chrome/card-answer.ts): drafts, what is ready, the answer sent, the form
// counter, and the key map.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EMPTY_DRAFT,
  cardKey,
  draftFor,
  fieldsOf,
  formCount,
  frameNote,
  frameQuestions,
  isReady,
  keptDrafts,
  offersDecline,
  toAnswer,
  withNote,
  settleHeld,
  waitingDecision,
  withState,
} from "../src/chrome/card-answer.ts";
import type { CardQuestion } from "../src/shared/card-questions.ts";
import { cleanAnswer } from "../src/cli/cards.ts";

const STATE = {
  plan: {
    sharing: { value: "Everything", componentType: "TradeoffChart" },
    tell: { value: { over: true, every: false }, componentType: "CheckBoxGroup" },
  },
  other: { who: { value: "both" } },
  alone: { value: 3 },
  $binding: { value: 1 },
};

test("fields: each form's fields and a field outside a form; bindings left out", () => {
  assert.deepEqual(fieldsOf(STATE), [
    ["plan.sharing", "Everything"],
    ["plan.tell", { over: true, every: false }],
    ["other.who", "both"],
    ["alone", 3],
  ]);
  assert.deepEqual(fieldsOf(null), []);
});

// Source: review finding on the plan card's derived field: the owner answers only what they can pick.
test("the footer leaves out a plan's derived worded field", () => {
  const state = {
    plan: {
      careful: { value: ["1"], componentType: "PlanStrip" },
      careful_plan: { value: "- part 1: ...", componentType: "PlanStrip" },
      rollout_plan: { value: "Friday", componentType: "TextArea" },
    },
  };
  assert.equal(fieldsOf(state).length, 3);
  // An author's own field that ends in _plan is still a field to answer.
  assert.deepEqual(formCount(withState(EMPTY_DRAFT, state)), {
    toAnswer: 0,
    total: 2,
    picked: 0,
    defaults: 2,
    changed: 0,
  });
});

test("drafts: a form change counts as picked once; the counter; ready; the answer", () => {
  assert.equal(formCount(EMPTY_DRAFT), null, "no form state yet");
  assert.ok(!isReady(EMPTY_DRAFT) && !isReady(undefined));
  let d = withState(EMPTY_DRAFT, STATE, "plan.sharing");
  d = withState(d, STATE, "plan.sharing");
  assert.deepEqual(d.picked, ["plan.sharing"]);
  assert.deepEqual(formCount(d), { toAnswer: 0, total: 4, picked: 1, defaults: 3, changed: 0 });
  assert.ok(isReady(d), "a changed field is an answer");
  // Defaults alone are not: the owner did nothing yet.
  assert.ok(!isReady(withState(EMPTY_DRAFT, STATE)));
  assert.ok(isReady({ ...EMPTY_DRAFT, action: "Merge it" }));
  assert.ok(isReady({ ...EMPTY_DRAFT, reply: " ok " }));
  assert.ok(!isReady({ ...EMPTY_DRAFT, reply: "  " }));
  assert.ok(isReady({ ...EMPTY_DRAFT, notes: [{ note: "why?" }] }));
  assert.deepEqual(toAnswer({ ...d, action: "Approve", reply: "  go  " }), {
    action: "Approve",
    // Every value goes, defaults too, by field name.
    values: { sharing: "Everything", tell: { over: true, every: false }, who: "both", alone: 3 },
    reply: "go",
    notes: [],
  });
  // Two forms with a field of the same name keep the form in the name.
  assert.deepEqual(
    toAnswer(withState(EMPTY_DRAFT, { a: { x: { value: 1 } }, b: { x: { value: 2 } } })).values,
    { "a.x": 1, "b.x": 2 },
  );
  assert.equal(toAnswer(EMPTY_DRAFT).values, null);
});

test("drafts: one for an older version of the card (posted again since) is not used", () => {
  const d = { ...EMPTY_DRAFT, reply: "yes", version: 5 };
  assert.equal(draftFor({ a: d }, { id: "a", updated_at: 5 }), d);
  assert.deepEqual(draftFor({ a: d }, { id: "a", updated_at: 9 }), { ...EMPTY_DRAFT, version: 9 });
  assert.deepEqual(draftFor({}, { id: "b", updated_at: 3 }), { ...EMPTY_DRAFT, version: 3 });
  // Done given by Run in Terminal is no new question: what was begun before it is still there to send.
  const answer = { action: "Done", values: null, reply: null, notes: [], ran_on: 5 };
  assert.deepEqual(draftFor({ a: d }, { id: "a", updated_at: 9, answer }), { ...d, version: 9 });
});

// The owner's ask: a card's choice questions are answered as Infinitary's were (required ones
// unpicked, each answer worded, the default button waiting). What a frame reports for one:
const question = (name: string, over: Partial<CardQuestion> = {}): CardQuestion => ({
  key: `plan.${name}`,
  name,
  required: true,
  answered: false,
  touched: false,
  defaulted: false,
  how: null,
  values: [],
  labels: [],
  ...over,
});
const picked = (value: string, label: string): Partial<CardQuestion> => ({
  answered: true,
  touched: true,
  how: "changed",
  values: [value],
  labels: [label],
});
const skipped: Partial<CardQuestion> = {
  required: false,
  defaulted: true,
  how: "skipped",
  values: ["teal"],
  labels: ["Teal"],
};
const CARD = { actions: [{ label: "Build it" }, { label: "Critique" }] };
const asked = (questions: CardQuestion[], value: string) => ({
  ...EMPTY_DRAFT,
  state: {
    plan: {
      invite: { value },
      "invite~card": { value: { t: !!value, on: false, text: "" } },
      colour: { value: "teal" },
    },
  },
  questions,
});

test("card questions: the counter; the default button alone waits for required answers", () => {
  const open = asked([question("invite"), question("colour", skipped)], "");
  assert.deepEqual(formCount(open), {
    toAnswer: 1,
    total: 2,
    picked: 0,
    defaults: 1,
    changed: 0,
  });
  // "Something else" picked with nothing typed yet is no answer, so nothing has changed.
  const emptyElse = question("invite", { touched: true, how: "changed" });
  assert.equal(formCount(asked([emptyElse], ""))?.changed, 0);
  assert.ok(!isReady({ ...open, action: "Build it" }, CARD));
  assert.ok(isReady({ ...open, action: "Critique" }, CARD));
  assert.ok(isReady({ ...open, reply: "ask me tomorrow" }, CARD));
  // A card with --no and no --action: saying no needs no answers.
  assert.ok(
    isReady(
      { ...open, action: "Not now" },
      { actions: [{ label: "Not now", declines: true as const }] },
    ),
  );
  const done = asked(
    [question("invite", picked("link", "Anyone with the link")), question("colour", skipped)],
    "link",
  );
  assert.deepEqual(formCount(done), {
    toAnswer: 0,
    total: 2,
    picked: 1,
    defaults: 1,
    changed: 1,
  });
  assert.ok(isReady({ ...done, action: "Build it" }, CARD));
});

test("card questions: the answer words each question, a skip with its default, an empty one not at all", () => {
  const d = asked([question("invite"), question("colour", skipped)], "");
  assert.deepEqual(toAnswer({ ...d, reply: "which is safer?" }, CARD), {
    action: null,
    values: { colour: "teal" },
    reply: "which is safer?",
    notes: [],
    questions: [{ name: "colour", values: ["teal"], labels: ["Teal"], how: "skipped" }],
  });
});

test("card questions: a new version of the card keeps the owner's picks and nothing that would send", () => {
  const d = {
    ...asked([question("invite", picked("link", "Anyone with the link"))], "link"),
    action: "Build it",
    reply: "go",
    notes: [{ note: "why?" }],
    picked: ["plan.invite"],
    version: 5,
  };
  const next = draftFor({ a: d }, { id: "a", updated_at: 9 });
  assert.deepEqual(next, {
    ...EMPTY_DRAFT,
    version: 9,
    // The untouched default (colour) comes from the new card, not the old draft.
    state: {
      plan: {
        invite: { value: "link" },
        "invite~card": { value: { t: true, on: false, text: "" } },
      },
    },
  });
  assert.ok(!isReady(next, CARD));
});

// Source: the pull request's review of card drafts: a note half typed when the card began to be written was lost.
test("a note queued as a card begins to be written stays until the owner has the finished card", () => {
  const writing = { pending: ["plan"], at: 1 };
  const d = withNote({ ...EMPTY_DRAFT, version: 5 }, { note: "shorter" }, true);
  const patched = draftFor({ a: d }, { id: "a", updated_at: 9, draft: writing });
  assert.deepEqual(patched.notes, [{ note: "shorter" }]);
  const finished = draftFor({ a: patched }, { id: "a", updated_at: 12 });
  assert.deepEqual(finished.notes, [{ note: "shorter" }]);
  // Seen on the finished card, it answers that version like any note.
  assert.deepEqual(draftFor({ a: finished }, { id: "a", updated_at: 20 }).notes, []);
  // Finished while its dialog was closed: the carried note is stored once, then ages like any other.
  assert.equal(
    settleHeld({ a: d }, [{ id: "a", updated_at: 9, draft: writing, answer: null }]),
    null,
  );
  const settled = settleHeld({ a: d }, [{ id: "a", updated_at: 12, answer: null }])!;
  assert.deepEqual(settled.a.notes, [{ note: "shorter" }]);
  assert.deepEqual(draftFor(settled, { id: "a", updated_at: 20 }).notes, []);
});

test("a waiting decision ends with an answer: Decline unless the card says no itself", () => {
  const card = {
    kind: "decision",
    state: "open",
    source: "agent",
    actions: [{ label: "Build it" }],
  } as const;
  const withNo = {
    ...card,
    actions: [...card.actions, { label: "Not now", declines: true as const }],
  };
  assert.ok(waitingDecision(card) && offersDecline({ ...card, actions: [...card.actions] }));
  assert.ok(!offersDecline({ ...withNo }));
  for (const other of [
    { ...card, kind: "note" },
    { ...card, state: "sent" },
    { ...card, unanswerable: true },
    { ...card, source: "github" },
  ] as const)
    assert.ok(!waitingDecision(other), JSON.stringify(other));
  assert.deepEqual(
    toAnswer(
      { ...asked([question("invite", picked("link", "Link"))], "link"), action: "Decline" },
      CARD,
    ),
    { action: null, values: null, reply: null, notes: [], declined: true },
  );
  // A button the author named Decline is theirs.
  assert.equal(
    toAnswer({ ...EMPTY_DRAFT, action: "Decline" }, { actions: [{ label: "Decline" }] }).action,
    "Decline",
  );
});

test("card questions: a frame's report is read as data; an entry that is not a question is dropped", () => {
  assert.deepEqual(frameQuestions("nope"), []);
  assert.deepEqual(
    frameQuestions([null, { key: 1 }, { key: "plan.x", name: "x", how: "evil", values: [1, "a"] }]),
    [
      {
        key: "plan.x",
        name: "x",
        required: false,
        answered: false,
        touched: false,
        defaulted: false,
        how: null,
        values: ["a"],
        labels: [],
      },
    ],
  );
});

test("card notes: a part named by the author's long words is cut, so the answer is not refused", () => {
  // Review finding: a WordingChange names a clicked deletion by its whole text, and an answer refuses a part
  // past 8000 characters, so one note on a long deletion stopped the whole answer.
  const deleted =
    "Before you merge, run the full test suite on every supported platform and paste the summary into the pull request. ".repeat(
      70,
    );
  const note = frameNote({
    kind: "annotation",
    target: "help",
    component: "WordingChange",
    path: ["root", "help"],
    note: "Keep this paragraph",
    excerpt: deleted.slice(0, 199),
    detail: { part: `removed: ${deleted.trim()}` },
  });
  const part = note?.part ?? "";
  assert.ok(
    part.startsWith("removed: Before you merge, run the full test suite"),
    part.slice(0, 60),
  );
  assert.ok(part.length <= 201, `a part of ${part.length} characters`);
  const answer = cleanAnswer({ notes: [note] });
  assert.notEqual(typeof answer, "string", String(answer));
});

test("drafts: what is left to send is all kept; of the rest only the 30 last changed", () => {
  // Review finding f2: sent and merely opened cards piled up in localStorage.
  const rest = Object.fromEntries(
    Array.from({ length: 31 }, (_, i) => [`sent-${i + 1}`, { ...EMPTY_DRAFT, version: 1 }]),
  );
  const kept = keptDrafts({ unsent: { ...EMPTY_DRAFT, reply: "later", version: 1 }, ...rest });
  assert.equal(Object.keys(kept).length, 31);
  assert.ok(kept.unsent && kept["sent-31"] && kept["sent-2"]);
  assert.ok(!kept["sent-1"]);
});

test("keys: J K and arrows move, Ctrl/Cmd or Alt+1-4 press, Ctrl/Cmd+Enter sends, R replies, Esc closes or leaves a field", () => {
  const k = (key: string, mod = false, typing = false, extra = {}) =>
    cardKey({ key, mod, ...extra }, typing);
  assert.deepEqual(k("j"), { kind: "next" });
  assert.deepEqual(k("ArrowRight"), { kind: "next" });
  assert.deepEqual(k("K"), { kind: "prev" });
  assert.deepEqual(k("ArrowLeft"), { kind: "prev" });
  assert.deepEqual(k("r"), { kind: "reply" });
  assert.deepEqual(k("Escape"), { kind: "close" });
  for (const n of [1, 2, 3, 4])
    assert.deepEqual(k(String(n), true), { kind: "press", index: n - 1 });
  assert.equal(k("5", true), null);
  assert.deepEqual(k("Enter", true), { kind: "send" });
  assert.deepEqual(k("i", true), { kind: "annotate" });
  // While typing: letters and arrows are the field's; the modified keys still work; Esc leaves the field.
  assert.equal(k("j", false, true), null);
  assert.equal(k("ArrowLeft", false, true), null);
  assert.equal(k("r", false, true), null);
  assert.deepEqual(k("2", true, true), { kind: "press", index: 1 });
  assert.deepEqual(k("Enter", true, true), { kind: "send" });
  assert.deepEqual(k("Escape", false, true), { kind: "blur" });
  // Alt/Option+1-4 press too, by the key's code (Option+1 types "¡" on a Mac), also while typing.
  assert.deepEqual(k("¡", false, false, { alt: true, code: "Digit1" }), {
    kind: "press",
    index: 0,
  });
  assert.deepEqual(k("4", false, true, { alt: true, code: "Digit4" }), { kind: "press", index: 3 });
  assert.equal(k("5", false, false, { alt: true, code: "Digit5" }), null);
  assert.equal(k("1", true, false, { alt: true, code: "Digit1" }), null);
  // Other Alt keys and Shift are the browser's and the grid's.
  assert.equal(k("j", false, false, { alt: true }), null);
  assert.equal(k("1", true, false, { shift: true }), null);
  assert.equal(k("J", false, false, { shift: true }), null);
  assert.equal(k("Enter"), null);
});
