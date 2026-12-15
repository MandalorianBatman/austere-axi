// Cards: what agents need from the owner, one row each in hub.db (`cards`). Agents post them
// (`card post`); a source turns another tool's events into them (firstmate.ts). A card's group and
// attention score are worked out when it is read, never stored, so they cannot go stale.
import crypto from "node:crypto";
import type * as sqlite from "node:sqlite";
import { inTransaction } from "./projects.ts";

export const CARD_KINDS = ["attention", "decision", "plan", "merge", "note"] as const;
export type CardKind = (typeof CARD_KINDS)[number];

/** open: waits on the owner (a note: until seen); working: an agent is on it; sent: the owner answered, the agent has not taken it; done: nothing left. */
export const CARD_STATES = ["open", "working", "sent", "done"] as const;
export type CardState = (typeof CARD_STATES)[number];

/** The groups, in the order the dashboard shows them; a card is in exactly one. */
export const CARD_GROUPS = [
  "Stopped on you",
  "Holding up work",
  "Waiting on you",
  "New since you looked",
  "Sent",
  "Quiet",
] as const;
export type CardGroup = (typeof CARD_GROUPS)[number];

export interface CardAction {
  label: string;
}

/** A row of `cards`. Times are ms since the epoch. */
export interface CardRow {
  id: string;
  /** `agent` (card post) or the tool it came from (`firstmate`). */
  source: string;
  /** Which instance of the source: a firstmate home; for `agent`, the project. */
  source_ref: string;
  project: string | null;
  task_key: string | null;
  kind: CardKind;
  /** `app`: the source itself raised it (a failed task, a merge); `agent`: a worker wrote it. */
  raised_by: "app" | "agent";
  /** 1: the worker is stopped until the owner answers. */
  stopped: number;
  /** How many tasks wait on this card's task. */
  holds: number;
  /** 0 urgent .. 3 low; null unknown. */
  priority: number | null;
  title: string;
  /** OpenUI Lang the worker wrote, or null (the card then shows `text`). */
  body: string | null;
  /** Plain text: a status line, a hold reason. */
  text: string | null;
  url: string | null;
  /** JSON CardAction[]. */
  actions: string;
  state: CardState;
  created_at: number;
  updated_at: number;
  seen_at: number | null;
}

/** A card as the list gives it: actions parsed, the body to show, and its group and score. */
export interface Card extends Omit<CardRow, "actions"> {
  actions: CardAction[];
  group: CardGroup;
  score: number;
  /** The body to render: the worker's, or a plain one made from the title and text. */
  body: string;
  body_default: boolean;
}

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

/** The plain body of a card whose worker wrote none. */
export function defaultBody(title: string, text: string | null): string {
  const s = (v: string) => JSON.stringify(v);
  return text?.trim()
    ? `root = Stack([heading, detail])\nheading = TextContent(${s(title)}, "large-heavy")\ndetail = TextContent(${s(text.trim())})\n`
    : `root = Stack([heading])\nheading = TextContent(${s(title)}, "large-heavy")\n`;
}

function toCard(r: CardRow): Card {
  let actions: CardAction[] = [];
  try {
    actions = JSON.parse(r.actions) as CardAction[];
  } catch {
    // a hand-edited row; no actions
  }
  return {
    ...r,
    actions,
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
         state = 'open', updated_at = excluded.updated_at`,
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
