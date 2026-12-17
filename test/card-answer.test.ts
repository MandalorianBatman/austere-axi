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
  isReady,
  toAnswer,
  withState,
} from "../src/chrome/card-answer.ts";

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

test("drafts: a form change counts as picked once; the counter; ready; the answer", () => {
  assert.equal(formCount(EMPTY_DRAFT), null, "no form state yet");
  assert.ok(!isReady(EMPTY_DRAFT) && !isReady(undefined));
  let d = withState(EMPTY_DRAFT, STATE, "plan.sharing");
  d = withState(d, STATE, "plan.sharing");
  assert.deepEqual(d.picked, ["plan.sharing"]);
  assert.deepEqual(formCount(d), { total: 4, picked: 1, defaults: 3 });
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
