// Cards: what agents need from the owner, one row each in hub.db (`cards`). Agents post them
// (`card post`); a source turns another tool's events into them (firstmate.ts). A card's group and
// attention score are worked out when it is read, never stored, so they cannot go stale.
import crypto from "node:crypto";
import type * as sqlite from "node:sqlite";
import { inTransaction } from "./projects.ts";
import type {
  CardAction,
  CardAnswer,
  CardGroup,
  CardKind,
  CardNote,
  CardState,
  HubCard,
} from "../shared/hub-api.ts";

export type { CardAction, CardAnswer, CardGroup, CardKind, CardState };

/** The groups, in the order the dashboard shows them. */
export const CARD_GROUPS: readonly CardGroup[] = [
  "Stopped on you",
  "Holding up work",
  "Waiting on you",
  "New since you looked",
  "Sent",
  "Quiet",
];

/** A row of `cards`: a card before it is read (no group or score), its body as the worker wrote it (or null), its actions and answer as JSON. */
export interface CardRow extends Omit<
  HubCard,
  "actions" | "group" | "score" | "body" | "body_default" | "answer"
> {
  body: string | null;
  actions: string;
  answer: string | null;
}

/** A card as the list gives it: actions parsed, the body to show, and its group and score. */
export type Card = HubCard;

export const CARDS_SCHEMA = `
CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  source_ref TEXT NOT NULL DEFAULT '',
  project TEXT,
  task_key TEXT,
  kind TEXT NOT NULL,
  raised_by TEXT NOT NULL,
  stopped INTEGER NOT NULL DEFAULT 0,
  holds INTEGER NOT NULL DEFAULT 0,
  priority INTEGER,
  title TEXT NOT NULL,
  body TEXT,
  text TEXT,
  url TEXT,
  actions TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  seen_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS cards_task ON cards(source, source_ref, task_key) WHERE task_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS cards_updated ON cards(updated_at);
CREATE TABLE IF NOT EXISTS card_events (
  source_ref TEXT NOT NULL,
  task_key TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (source_ref, task_key)
);
CREATE TABLE IF NOT EXISTS card_sources (
  home TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  ledger_offset INTEGER NOT NULL DEFAULT 0,
  added_at INTEGER NOT NULL,
  error TEXT
);
`;

/** The kind of a card an agent posts: plan and merge as hinted; else a decision when it has actions, a note when not. Attention is only ever raised by a source. */
export function postedKind(hint: string | undefined, actions: CardAction[]): CardKind {
  if (hint === "plan" || hint === "merge") return hint;
  return actions.length ? "decision" : "note";
}

/** Attention order (the owner's): app attention 40, decision (plan and merge too) 30, app note 25, note 15. */
export function scoreOf(c: Pick<CardRow, "kind" | "raised_by">): number {
  if (c.kind === "attention") return 40;
  if (c.kind === "note") return c.raised_by === "app" ? 25 : 15;
  return 30;
}

/** The first rule that holds places the card. */
export function groupOf(
  c: Pick<CardRow, "kind" | "state" | "stopped" | "holds" | "updated_at" | "seen_at">,
): CardGroup {
  const unseen = c.seen_at == null || c.seen_at < c.updated_at;
  if (c.state === "open" && c.stopped) return "Stopped on you";
  if (c.state === "open" && c.holds > 0 && c.kind !== "note") return "Holding up work";
  if (c.state === "open" && c.kind !== "note") return "Waiting on you";
  if (unseen && (c.state === "open" || c.state === "done")) return "New since you looked";
  if (c.state === "sent") return "Sent";
  return "Quiet";
}

/** Inside a group: score, then priority (unknown last), then the oldest first. */
export function compareCards(a: Card, b: Card): number {
  return (
    b.score - a.score ||
    (a.priority ?? 9) - (b.priority ?? 9) ||
    a.created_at - b.created_at ||
    a.id.localeCompare(b.id)
  );
}

/** The plain body of a card whose worker wrote none. A text that only repeats the title (a one-line status) is left out. */
export function defaultBody(title: string, text: string | null): string {
  const s = (v: string) => JSON.stringify(v);
  const detail = text?.trim();
  return detail && detail !== title.trim()
    ? `root = Stack([heading, detail])\nheading = TextContent(${s(title)}, "large-heavy")\ndetail = TextContent(${s(detail)})\n`
    : `root = Stack([heading])\nheading = TextContent(${s(title)}, "large-heavy")\n`;
}

/**
 * A program to inline in a page's `<script type="text/openui">`: `</` and `<!--` would end the element early, so each is
 * broken with an escape the string around it reads back as the same text (a double-quoted string decodes JSON escapes;
 * a single-quoted one drops a backslash before any character). Every one is broken whatever the quote state, so a
 * quote miscounted (inside a comment) costs a stray backslash, never the element.
 */
export function inlineProgram(program: string): string {
  let out = "";
  let quote = "";
  for (let i = 0; i < program.length; i++) {
    const ch = program[i];
    // An escaped character is copied with its backslash, unless it is a `<` that the next turn must look at.
    if (quote && ch === "\\" && program[i + 1] !== "<") {
      out += ch + (program[++i] ?? "");
      continue;
    }
    if (ch === "<" && program[i + 1] === "/") out += "<\\";
    else if (ch === "<" && program.startsWith("!--", i + 1))
      out += quote === '"' ? "\\u003c" : "<\\";
    else {
      out += ch;
      if (quote ? ch === quote : ch === '"' || ch === "'") quote = quote ? "" : ch;
    }
  }
  return out;
}

/** The buttons a firstmate card offers: firstmate sends none, so they follow its kind (each answer goes back as words). */
const FIRSTMATE_ACTIONS: Partial<Record<CardKind, string[]>> = {
  merge: ["Merge it", "Hold off"],
  attention: ["Nudge it", "Back to the backlog", "Drop it"],
};

function parsed<T>(json: string | null, fallback: T): T {
  try {
    return json ? (JSON.parse(json) as T) : fallback;
  } catch {
    // a hand-edited row
    return fallback;
  }
}

function toCard(r: CardRow): Card {
  let actions = parsed<CardAction[]>(r.actions, []);
  if (!actions.length && r.source === "firstmate")
    actions = (FIRSTMATE_ACTIONS[r.kind] ?? []).map((label) => ({ label }));
  return {
    ...r,
    actions,
    answer: parsed<CardAnswer | null>(r.answer, null),
    group: groupOf(r),
    score: scoreOf(r),
    body: r.body ?? defaultBody(r.title, r.text),
    body_default: r.body == null,
  };
}

export interface CardFilter {
  group?: string;
  kind?: string;
  project?: string;
  source?: string;
  /** Words in the title or text. */
  q?: string;
  /** `attention` (default: score, priority, oldest), `newest` or `oldest` (by last change). */
  sort?: "attention" | "newest" | "oldest";
}

/** Every card that passes `f`, in group order, sorted inside each group. */
export function listCards(db: sqlite.DatabaseSync, f: CardFilter = {}): Card[] {
  const like = f.q ? `%${f.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : "";
  const rows = db
    .prepare(
      `SELECT * FROM cards WHERE (? = '' OR kind = ?) AND (? = '' OR project = ?) AND (? = '' OR source = ?)
       AND (? = '' OR title LIKE ? ESCAPE '\\' OR text LIKE ? ESCAPE '\\')`,
    )
    .all(
      f.kind ?? "",
      f.kind ?? "",
      f.project ?? "",
      f.project ?? "",
      f.source ?? "",
      f.source ?? "",
      like,
      like,
      like,
    ) as unknown as CardRow[];
  const by =
    f.sort === "newest"
      ? (a: Card, b: Card) => b.updated_at - a.updated_at || a.id.localeCompare(b.id)
      : f.sort === "oldest"
        ? (a: Card, b: Card) => a.updated_at - b.updated_at || a.id.localeCompare(b.id)
        : compareCards;
  return rows
    .map(toCard)
    .filter((c) => !f.group || c.group === f.group)
    .sort((a, b) => CARD_GROUPS.indexOf(a.group) - CARD_GROUPS.indexOf(b.group) || by(a, b));
}

export function getCard(db: sqlite.DatabaseSync, id: string): Card | null {
  const r = db.prepare("SELECT * FROM cards WHERE id = ?").get(id) as CardRow | undefined;
  return r ? toCard(r) : null;
}

/** Mark cards seen (every card when `ids` is null); returns how many changed. */
export function markSeen(db: sqlite.DatabaseSync, ids: string[] | null, at = Date.now()): number {
  if (ids === null)
    return Number(
      db
        .prepare("UPDATE cards SET seen_at = ? WHERE seen_at IS NULL OR seen_at < updated_at")
        .run(at).changes,
    );
  let n = 0;
  const st = db.prepare(
    "UPDATE cards SET seen_at = ? WHERE id = ? AND (seen_at IS NULL OR seen_at < updated_at)",
  );
  inTransaction(db, () => {
    for (const id of ids) n += Number(st.run(at, id).changes);
  });
  return n;
}

/** Put a card away: nothing left to do. Seen with it, so it goes quiet. */
export function markDone(db: sqlite.DatabaseSync, id: string, at = Date.now()): boolean {
  return (
    Number(
      db
        .prepare("UPDATE cards SET state = 'done', updated_at = ?, seen_at = ? WHERE id = ?")
        .run(at, at, id).changes,
    ) > 0
  );
}

/** A card's OpenUI Lang body, at most: a card shows one thing, and the grid draws every card's body. */
export const MAX_CARD_BODY = 64 * 1024;

export interface PostInput {
  title: string;
  kind?: string;
  project?: string | null;
  task?: string | null;
  /** Checked OpenUI Lang, or null. */
  body?: string | null;
  text?: string | null;
  url?: string | null;
  actions?: CardAction[];
  priority?: number | null;
}

/** An agent's card. With a task it replaces the card the same project's task posted before (unseen again). */
export function postCard(
  db: sqlite.DatabaseSync,
  p: PostInput,
  at = Date.now(),
): { id: string; replaced: boolean } {
  const actions = p.actions ?? [];
  const kind = postedKind(p.kind, actions);
  const ref = p.project ?? "";
  return inTransaction(db, () => {
    const old = p.task
      ? (db
          .prepare(
            "SELECT id FROM cards WHERE source = 'agent' AND source_ref = ? AND task_key = ?",
          )
          .get(ref, p.task) as { id: string } | undefined)
      : undefined;
    const id = old?.id ?? crypto.randomBytes(6).toString("hex");
    db.prepare(
      `INSERT INTO cards (id, source, source_ref, project, task_key, kind, raised_by, priority, title, body, text, url, actions, state, created_at, updated_at)
       VALUES (?, 'agent', ?, ?, ?, ?, 'agent', ?, ?, ?, ?, ?, ?, 'open', ?, ?)
       ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, priority = excluded.priority, title = excluded.title,
         body = excluded.body, text = excluded.text, url = excluded.url, actions = excluded.actions,
         state = 'open', answer = NULL, updated_at = excluded.updated_at`,
    ).run(
      id,
      ref,
      p.project ?? null,
      p.task ?? null,
      kind,
      p.priority ?? null,
      p.title,
      p.body ?? null,
      p.text ?? null,
      p.url ?? null,
      JSON.stringify(actions),
      at,
      at,
    );
    return { id, replaced: !!old };
  });
}

const MAX_TEXT = 8000;
const MAX_NOTES = 50;

/** An answer from the hub, checked and trimmed; a string says what is wrong. */
export function cleanAnswer(raw: unknown): CardAnswer | string {
  if (!raw || typeof raw !== "object") return "answer must be an object";
  const a = raw as Record<string, unknown>;
  const text = (v: unknown, name: string): string | null | Error => {
    if (v == null || v === "") return null;
    if (typeof v !== "string") return new Error(`${name} must be a string`);
    const t = v.trim();
    return t.length > MAX_TEXT
      ? new Error(`${name} is longer than ${MAX_TEXT} characters`)
      : t || null;
  };
  const action = text(a.action, "action");
  const reply = text(a.reply, "reply");
  if (action instanceof Error) return action.message;
  if (reply instanceof Error) return reply.message;
  let values: Record<string, unknown> | null = null;
  if (a.values != null) {
    if (typeof a.values !== "object" || Array.isArray(a.values)) return "values must be an object";
    if (JSON.stringify(a.values).length > MAX_TEXT) return "values are too large";
    values = Object.keys(a.values).length ? (a.values as Record<string, unknown>) : null;
  }
  if (a.notes != null && !Array.isArray(a.notes)) return "notes must be an array";
  const notes: CardNote[] = [];
  for (const n of (a.notes as unknown[] | undefined) ?? []) {
    const o = (n && typeof n === "object" ? n : {}) as Record<string, unknown>;
    const note = text(o.note, "a note");
    const quote = text(o.quote, "a note's quote");
    const part = text(o.part, "a note's part");
    if (note instanceof Error) return note.message;
    if (quote instanceof Error) return quote.message;
    if (part instanceof Error) return part.message;
    if (note) notes.push({ note, ...(quote ? { quote } : {}), ...(part ? { part } : {}) });
  }
  if (notes.length > MAX_NOTES) return `at most ${MAX_NOTES} notes`;
  if (!action && !reply && !values && !notes.length) return "the answer is empty";
  return { action, values, reply, notes };
}

/** An answer as plain words: what firstmate is handed, and what `card answer` prints for a person. */
export function answerText(a: CardAnswer): string {
  const lines: string[] = [];
  if (a.action) lines.push(a.action);
  if (a.reply) lines.push(a.reply);
  for (const [k, v] of Object.entries(a.values ?? {}))
    lines.push(`${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
  for (const n of a.notes) lines.push(`Note${n.quote ? ` on "${n.quote}"` : ""}: ${n.note}`);
  return lines.join("\n");
}

/** Keep the owner's answer and move the card to Sent (seen: the owner has just read it). */
export function saveAnswer(
  db: sqlite.DatabaseSync,
  id: string,
  answer: CardAnswer,
  at = Date.now(),
): boolean {
  return (
    Number(
      db
        .prepare(
          "UPDATE cards SET answer = ?, state = 'sent', updated_at = ?, seen_at = ? WHERE id = ?",
        )
        .run(JSON.stringify({ ...answer, sent_at: at }), at, at, id).changes,
    ) > 0
  );
}
