// The focused card's answers, pure: a draft per card (kept in this browser while the owner moves between cards), what
// makes one ready to send, the answer it sends, the form counter, and the focused card's keys.
import type { CardAnswer, CardNote, HubCard } from "../shared/hub-api.ts";
import { isMetaKey, metaKey } from "../shared/card-questions.ts";
import type { CardAnswerQuestion, CardQuestion } from "../shared/card-questions.ts";
import { clip } from "./note-batches.ts";

/** The hub's own "no" on a waiting decision whose author gave none. */
export const DECLINE = "Decline";

/** What the owner has given a card so far. `state` is the body's form state as the frame sent it (put back on return). */
export interface Draft {
  action: string | null;
  reply: string;
  notes: CardNote[];
  state: Record<string, unknown> | null;
  /** The form fields the owner changed (form.name); the rest keep their defaults. */
  picked: string[];
  /** The body's choice questions as its frame last reported them; unset until it has. */
  questions?: CardQuestion[];
  /** A note was added while the card was being written: it stays through the patches that follow. */
  held?: boolean;
  /** The card's `updated_at` when the owner started: an answer to that version only. */
  version: number;
}

export const EMPTY_DRAFT: Draft = {
  action: null,
  reply: "",
  notes: [],
  state: null,
  picked: [],
  version: 0,
};

/**
 * A card's draft, or a new one when there is none or it answers an older version of the card (posted again since).
 * Done given by Run in Terminal is not a new question: a draft begun before it carries over.
 */
export function draftFor(
  drafts: Record<string, Draft>,
  c: Pick<HubCard, "id" | "updated_at"> & { answer?: HubCard["answer"]; draft?: HubCard["draft"] },
): Draft {
  const d = drafts[c.id];
  if (d && d.version === c.updated_at) return d;
  if (d && d.version === c.answer?.ran_on) return { ...d, version: c.updated_at };
  // A sent card shows the form as it was sent, in any browser. Else the owner's picks carry to the new version (the
  // body drops those whose option is gone); the button, the reply and the notes answered the old one, so the new card
  // is not ready by itself.
  const state = c.answer?.form ?? (d ? touchedOnly(d.state) : null);
  const held = d?.held ? { notes: d.notes, ...(c.draft ? { held: true } : {}) } : {};
  return { ...EMPTY_DRAFT, state, ...held, version: c.updated_at };
}

/**
 * The draft with a note added. The frame queues a note being typed when its card starts being written: that one
 * answers no older version, so the next patch must not drop it.
 */
export function withNote(d: Draft, note: CardNote, writing: boolean): Draft {
  return { ...d, notes: [...d.notes, note], ...(writing ? { held: true } : {}) };
}

/**
 * The drafts with each held note stored against its now finished card, so the next ordinary version drops it like any
 * note; null when none is waiting. `draftFor` alone only reads, and the grid shows a card without storing its draft.
 */
export function settleHeld(
  drafts: Record<string, Draft>,
  cards: Pick<HubCard, "id" | "updated_at" | "draft" | "answer">[],
): Record<string, Draft> | null {
  const done = cards.filter((c) => !c.draft && drafts[c.id]?.held);
  if (!done.length) return null;
  const next = { ...drafts };
  for (const c of done) next[c.id] = draftFor(drafts, c);
  return next;
}

type Fields = Record<string, unknown>;
const record = (v: unknown): Fields | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Fields) : null;

/** A form state cut to the questions the owner picked or wrote in, with their marks. */
function touchedOnly(state: Draft["state"]): Draft["state"] {
  const keep = (fields: Fields) => {
    const out: Fields = {};
    for (const [name, mark] of Object.entries(fields)) {
      if (!isMetaKey(name) || record(record(mark)?.value)?.t !== true) continue;
      const field = name.slice(0, -metaKey("").length);
      out[name] = mark;
      if (field in fields) out[field] = fields[field];
    }
    return out;
  };
  const out = keep(state ?? {});
  for (const [form, fields] of Object.entries(state ?? {})) {
    const inner = record(fields);
    if (!inner || "value" in inner) continue;
    const kept = keep(inner);
    if (Object.keys(kept).length) out[form] = kept;
  }
  return Object.keys(out).length ? out : null;
}

/** How many cards keep what they showed once nothing on them is left to send (sent, or only looked at). */
const KEPT_DRAFTS = 30;

/**
 * The drafts worth storing: every one with something to send, and the last `KEPT_DRAFTS` others, which only let a
 * card show its picks again. Without the bound they pile up in the browser's storage until a write is refused.
 * The drafts are in the order last changed (oldest first).
 */
export function keptDrafts(drafts: Record<string, Draft>): Record<string, Draft> {
  const resting = Object.keys(drafts).filter((id) => !isReady(drafts[id]));
  const drop = new Set(resting.slice(0, Math.max(0, resting.length - KEPT_DRAFTS)));
  return Object.fromEntries(Object.entries(drafts).filter(([id]) => !drop.has(id)));
}

/** The form fields in a frame's state, as [form.name, value]: `{form: {field: {value}}}`, or a field outside a form. */
export function fieldsOf(state: Record<string, unknown> | null): [string, unknown][] {
  const out: [string, unknown][] = [];
  const isField = (v: unknown): v is { value: unknown } =>
    !!v && typeof v === "object" && !Array.isArray(v) && "value" in v;
  for (const [k, v] of Object.entries(state ?? {})) {
    if (k.startsWith("$") || isMetaKey(k)) continue;
    if (isField(v)) out.push([k, v.value]);
    else if (v && typeof v === "object" && !Array.isArray(v))
      for (const [f, fv] of Object.entries(v))
        if (isField(fv) && !isMetaKey(f)) out.push([`${k}.${f}`, fv.value]);
  }
  return out;
}

export interface FormCount {
  /** Required questions with no answer yet. */
  toAnswer: number;
  total: number;
  picked: number;
  /** Untouched and sending the author's default. */
  defaults: number;
  changed: number;
}

/** Fields (form.name) of choice questions the body no longer shows, such as behind a condition. */
function hiddenQuestions(d: Draft): Set<string> {
  if (!d.questions) return new Set();
  const asked = new Set(d.questions.map((q) => q.key));
  const marked: string[] = [];
  for (const [k, v] of Object.entries(d.state ?? {})) {
    if (isMetaKey(k)) marked.push(k);
    else for (const f of Object.keys(record(v) ?? {})) if (isMetaKey(f)) marked.push(`${k}.${f}`);
  }
  const fields = marked.map((k) => k.slice(0, -metaKey("").length));
  return new Set(fields.filter((k) => !asked.has(k)));
}

/** The worded plan a PlanStrip writes beside its ticks: derived from the owner's picks, sent but never counted. */
function isPlanWords(state: Record<string, unknown> | null, key: string): boolean {
  if (!key.endsWith("_plan")) return false;
  const dot = key.indexOf(".");
  const entry = dot < 0 ? state?.[key] : record(state?.[key.slice(0, dot)])?.[key.slice(dot + 1)];
  return record(entry)?.componentType === "PlanStrip";
}

/** The footer's "1 to answer · 2 of 3 picked · 2 defaults · 1 changed"; null before the body has sent its form. */
export function formCount(d: Draft): FormCount | null {
  const questions = d.questions ?? [];
  const asked = new Set(questions.map((q) => q.key));
  // Fields that are no choice question (a text box, a plan's ticks): untouched, they send what they show.
  const hidden = hiddenQuestions(d);
  const others = fieldsOf(d.state)
    .map(([k]) => k)
    .filter((k) => !asked.has(k) && !hidden.has(k) && !isPlanWords(d.state, k));
  const total = questions.length + others.length;
  if (!total) return null;
  const used = others.filter((k) => d.picked.includes(k)).length;
  return {
    toAnswer: questions.filter((q) => q.required && !q.answered).length,
    total,
    picked: used + questions.filter((q) => q.answered).length,
    defaults: others.length - used + questions.filter((q) => q.defaulted).length,
    // A required question left empty (a bare "Something else") has no answer to call changed.
    changed: questions.filter(
      (q) =>
        q.touched && (q.answered || !q.required) && (q.how === "changed" || q.how === "written"),
    ).length,
  };
}

/** The first required question still empty: the default button waits for it. */
export const firstEmpty = (d: Draft): CardQuestion | undefined =>
  d.questions?.find((q) => q.required && !q.answered);

/** A decision the owner has not answered: it ends with an answer, so it has no Done. */
export const waitingDecision = (
  c: Pick<HubCard, "kind" | "state" | "source" | "unanswerable" | "draft">,
): boolean =>
  !c.draft &&
  !c.unanswerable &&
  c.kind === "decision" &&
  c.state === "open" &&
  (c.source === "agent" || c.source === "firstmate");

/** Whether the hub adds its own Decline to the card's buttons. */
export const offersDecline = (
  c: Pick<HubCard, "kind" | "state" | "source" | "unanswerable" | "actions" | "draft">,
): boolean => waitingDecision(c) && !c.actions.some((a) => a.declines || a.label === DECLINE);

/** The button that waits for required answers: the first one, unless it is the card's "no" (given without any choice). */
export const defaultAction = (c: Pick<HubCard, "actions">) =>
  c.actions[0]?.declines ? undefined : c.actions[0];

/** Ready to send: the owner did something, and a pick of the card's default button has its required answers. */
export function isReady(d: Draft | undefined, c?: Pick<HubCard, "actions" | "draft">): boolean {
  // A card being written takes no answer.
  if (!d || c?.draft) return false;
  if (c && d.action && d.action === defaultAction(c)?.label && firstEmpty(d)) return false;
  return !!d.action || !!d.reply.trim() || d.notes.length > 0 || d.picked.length > 0;
}

/**
 * The answer a draft sends: every form value under its field's name, untouched defaults too (the owner accepted them);
 * a required question left empty sends nothing.
 */
export function toAnswer(d: Draft, c?: Pick<HubCard, "actions">): CardAnswer {
  const reply = d.reply.trim() || null;
  // The hub's own Decline, not a button the author named so.
  if (c && d.action === DECLINE && !c.actions.some((a) => a.label === DECLINE))
    return { action: null, values: null, reply, notes: d.notes, declined: true };
  const questions = d.questions ?? [];
  const empty = new Set(questions.filter((q) => q.required && !q.answered).map((q) => q.key));
  const hidden = hiddenQuestions(d);
  const fields = fieldsOf(d.state).filter(([k]) => !empty.has(k) && !hidden.has(k));
  const short = (k: string) => k.slice(k.lastIndexOf(".") + 1);
  const all = [...new Set([...fields.map(([k]) => k), ...questions.map((q) => q.key)])];
  const named = (k: string) => (all.filter((o) => short(o) === short(k)).length > 1 ? k : short(k));
  const values = Object.fromEntries(fields.map(([k, v]) => [named(k), v]));
  const answered: CardAnswerQuestion[] = questions.flatMap((q) =>
    // An untouched required question has nothing to say, nor has one left empty.
    q.how === null || empty.has(q.key)
      ? []
      : [
          {
            name: named(q.key),
            values: q.values,
            labels: q.labels,
            how: q.how,
            ...(q.written ? { written: q.written } : {}),
          },
        ],
  );
  return {
    action: d.action,
    values: fields.length ? values : null,
    reply,
    notes: d.notes,
    ...(answered.length ? { questions: answered } : {}),
  };
}

/** The longest part name a note keeps: as long as the runtime's excerpt of a clicked part. */
const PART_MAX = 200;

/** A note the frame queued, read as data (strings only); null without the owner's words. */
export function frameNote(raw: unknown): CardNote | null {
  const it = record(raw) ?? {};
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const note = str(it.note);
  if (!note) return null;
  const quote = str(it.selection) ?? str(it.excerpt);
  // The piece clicked inside the statement ("step 1", "fact 2", "Blast radius") is the name the card's components
  // promise the agent; the statement's own name only when the note is on the whole of it. A piece can be named by
  // the author's own words (a WordingChange deletion), so it is cut: a part past the answer's limit refuses the answer.
  const part = str(record(it.detail)?.part) ?? str(it.target);
  return { note, ...(quote ? { quote } : {}), ...(part ? { part: clip(part, PART_MAX) } : {}) };
}

/** The questions a frame reports. The frame runs the card's program: only well-formed entries count. */
export function frameQuestions(raw: unknown): CardQuestion[] {
  if (!Array.isArray(raw)) return [];
  const words = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  const hows: readonly unknown[] = ["changed", "proposed", "skipped", "written"];
  return raw.flatMap((entry) => {
    const q = record(entry);
    if (!q || typeof q.key !== "string" || typeof q.name !== "string") return [];
    return [
      {
        key: q.key,
        name: q.name,
        required: q.required === true,
        answered: q.answered === true,
        touched: q.touched === true,
        defaulted: q.defaulted === true,
        how: hows.includes(q.how) ? (q.how as CardQuestion["how"]) : null,
        values: words(q.values),
        labels: words(q.labels),
        ...(typeof q.written === "string" ? { written: q.written } : {}),
      },
    ];
  });
}

/** A new form state from the frame: `field` is the one the owner just used. */
export function withState(d: Draft, state: Record<string, unknown>, field?: string): Draft {
  return {
    ...d,
    state,
    picked: field && !d.picked.includes(field) ? [...d.picked, field] : d.picked,
  };
}

export type CardCommand =
  | { kind: "next" }
  | { kind: "prev" }
  | { kind: "press"; index: number }
  | { kind: "send" }
  | { kind: "reply" }
  | { kind: "annotate" }
  | { kind: "close" }
  | { kind: "blur" };

/**
 * The focused card's keys. J or → the next card, K or ← the previous; Ctrl/Cmd+1-4 or Alt/Option+1-4 press the footer's buttons and
 * Ctrl/Cmd+Enter sends this card now (both also while typing); R the reply field; Ctrl/Cmd+I the Annotate tool; Esc
 * back to the grid, or out of the field being typed in.
 */
export function cardKey(
  e: { key: string; mod: boolean; alt?: boolean; shift?: boolean; code?: string },
  typing: boolean,
): CardCommand | null {
  // Alt/Option+1-4 too: a browser tab keeps Ctrl/Cmd+1-4 for its tabs. By `code`, since Option+1 types "¡" on a Mac.
  if (e.alt && !e.mod && !e.shift && /^Digit[1-4]$/.test(e.code ?? ""))
    return { kind: "press", index: Number(e.code!.slice(5)) - 1 };
  if (e.alt) return null;
  if (e.mod && !e.shift) {
    if (/^[1-4]$/.test(e.key)) return { kind: "press", index: Number(e.key) - 1 };
    if (e.key === "Enter") return { kind: "send" };
    if (e.key === "i" || e.key === "I") return { kind: "annotate" };
    return null;
  }
  if (e.key === "Escape") return { kind: typing ? "blur" : "close" };
  if (typing || e.mod || e.shift) return null;
  switch (e.key) {
    case "j":
    case "J":
    case "ArrowRight":
      return { kind: "next" };
    case "k":
    case "K":
    case "ArrowLeft":
      return { kind: "prev" };
    case "r":
    case "R":
      return { kind: "reply" };
    default:
      return null;
  }
}
