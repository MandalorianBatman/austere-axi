// The focused card's answers, pure: a draft per card (kept in this browser while the owner moves between cards), what
// makes one ready to send, the answer it sends, the form counter, and the focused card's keys.
import type { CardAnswer, CardNote, HubCard } from "../shared/hub-api.ts";

/** What the owner has given a card so far. `state` is the body's form state as the frame sent it (put back on return). */
export interface Draft {
  action: string | null;
  reply: string;
  notes: CardNote[];
  state: Record<string, unknown> | null;
  /** The form fields the owner changed (form.name); the rest keep their defaults. */
  picked: string[];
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
  c: Pick<HubCard, "id" | "updated_at"> & { answer?: HubCard["answer"] },
): Draft {
  const d = drafts[c.id];
  if (d && d.version === c.updated_at) return d;
  if (d && d.version === c.answer?.ran_on) return { ...d, version: c.updated_at };
  return { ...EMPTY_DRAFT, version: c.updated_at };
}

/** The form fields in a frame's state, as [form.name, value]: `{form: {field: {value}}}`, or a field outside a form. */
export function fieldsOf(state: Record<string, unknown> | null): [string, unknown][] {
  const out: [string, unknown][] = [];
  const isField = (v: unknown): v is { value: unknown } =>
    !!v && typeof v === "object" && !Array.isArray(v) && "value" in v;
  for (const [k, v] of Object.entries(state ?? {})) {
    if (k.startsWith("$")) continue;
    if (isField(v)) out.push([k, v.value]);
    else if (v && typeof v === "object" && !Array.isArray(v))
      for (const [f, fv] of Object.entries(v)) if (isField(fv)) out.push([`${k}.${f}`, fv.value]);
  }
  return out;
}

/** "1 of 3 picked · 2 defaults", as numbers; null before the body has sent its form. */
export function formCount(d: Draft): { total: number; picked: number; defaults: number } | null {
  const keys = fieldsOf(d.state).map(([k]) => k);
  if (!keys.length) return null;
  const picked = keys.filter((k) => d.picked.includes(k)).length;
  return { total: keys.length, picked, defaults: keys.length - picked };
}

/** Ready to send: the owner did something (pressed a button, wrote, noted, or changed a form field). */
export function isReady(d: Draft | undefined): boolean {
  return !!d && (!!d.action || !!d.reply.trim() || d.notes.length > 0 || d.picked.length > 0);
}

/** The answer a draft sends: every form value (defaults too, the owner accepted them), each under its field's name. */
export function toAnswer(d: Draft): CardAnswer {
  const fields = fieldsOf(d.state);
  const short = (k: string) => k.slice(k.lastIndexOf(".") + 1);
  const values = Object.fromEntries(
    fields.map(([k, v]) => [
      fields.filter(([o]) => short(o) === short(k)).length > 1 ? k : short(k),
      v,
    ]),
  );
  return {
    action: d.action,
    values: fields.length ? values : null,
    reply: d.reply.trim() || null,
    notes: d.notes,
  };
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
