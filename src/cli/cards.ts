// Cards: what agents need from the owner, one row each in hub.db (`cards`). Agents post them
// (`card post`); a source turns another tool's events into them (firstmate.ts). A card's group and
// attention score are worked out when it is read, never stored, so they cannot go stale.
import crypto from "node:crypto";
import type * as sqlite from "node:sqlite";
import {
  CARD_FILES_SCHEMA,
  dropFiles,
  filesOf,
  setFiles,
  type AttachedFile,
} from "./card-files.ts";
import {
  CARD_PICTURES_SCHEMA,
  dropPictures,
  picturesOf,
  setPictures,
  type Picture,
} from "./card-pictures.ts";
import {
  CARD_REVISIONS_SCHEMA,
  changedSince,
  keepRevision,
  revisionLines,
} from "./card-revisions.ts";
import { CARD_PRS_SCHEMA, prFacts } from "./card-prs.ts";
import { answersNext, readyOf, threadsOf, unreadReply } from "./card-thread.ts";
import { mateState, type MateState } from "./firstmate-inbox.ts";
import { inTransaction } from "./projects.ts";
import { needsYou } from "../shared/card-groups.ts";
import type {
  CardAction,
  CardAnswer,
  CardFile,
  CardGroup,
  CardKind,
  CardNote,
  CardRevision,
  CardState,
  HubCard,
  PrFacts,
} from "../shared/hub-api.ts";
import { REPLY_SETTINGS_HEAD, questionLines } from "../shared/card-questions.ts";
import type { CardAnswerQuestion } from "../shared/card-questions.ts";
import { chatOf, setCardSession } from "./chats.ts";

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
  | "actions"
  | "group"
  | "score"
  | "body"
  | "body_default"
  | "draft"
  | "files"
  | "revisions"
  | "since_changed"
  | "pictures"
  | "answer"
  | "thread"
  | "pr"
  | "answers_next"
  | "answer_read"
  | "mate"
  | "unanswerable"
  | "unread_reply"
  | "chat"
> {
  body: string | null;
  actions: string;
  answer: string | null;
  /** The ledger's key of the decision this card asks (what `fm-send --resolve-key` closes); null when it has none. */
  decision_key: string | null;
  /** While the card is being written: JSON of a `Draft`, else null. */
  draft: string | null;
  /** The agent session that posted it, and since when (chats.ts); unset when no agent session did. */
  session?: string | null;
  session_at?: number | null;
  /** When that session's chat was given the answer; null while it is owed. */
  answer_taken?: number | null;
}

/** What `cards.draft` holds: `group` is where the card was when it started, and stays until it is written. */
interface Draft {
  pending: string[];
  at: number;
  group: CardGroup;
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
  seen_at INTEGER,
  decision_key TEXT,
  draft TEXT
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
${CARD_PICTURES_SCHEMA}${CARD_PRS_SCHEMA}${CARD_FILES_SCHEMA}${CARD_REVISIONS_SCHEMA}`;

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

export function parsed<T>(json: string | null, fallback: T): T {
  try {
    return json ? (JSON.parse(json) as T) : fallback;
  } catch {
    // a hand-edited row
    return fallback;
  }
}

export function cardPr(url: string | null, facts: Map<string, PrFacts>): HubCard["pr"] {
  const pr = prUrl(url);
  if (!pr) return null;
  return { url: pr, number: Number(pr.split("/").pop()), facts: facts.get(pr) ?? null };
}

/** What a read of the hub needs to say what changed: every card's later versions, and the database to compare against. */
interface Revisions {
  db: sqlite.DatabaseSync;
  lines: Map<string, CardRevision[]>;
}

function toCard(
  r: CardRow,
  facts: Map<string, PrFacts>,
  thread: HubCard["thread"] = [],
  mate: MateState = "unknown",
  files?: CardFile[],
  rv?: Revisions,
  pictures?: string,
): Card {
  const body = r.body ?? defaultBody(r.title, r.text);
  const draft = parsed<Draft | null>(r.draft, null);
  const revisions = rv?.lines.get(r.id);
  // Only a card the owner has not caught up with can differ from what they saw.
  const sinceChanged =
    rv && r.seen_at != null && r.seen_at < r.updated_at
      ? changedSince(rv.db, r.id, r.seen_at, versionOf(r))
      : [];
  let actions = parsed<CardAction[]>(r.actions, []);
  if (!actions.length && r.source === "firstmate")
    actions = (FIRSTMATE_ACTIONS[r.kind] ?? []).map((label) => ({ label }));
  // The chat the card was posted from (its id is its first session's), so the Inbox can filter by chat and open it.
  const chat = r.session && rv ? chatOf(rv.db, r.session) : null;
  const {
    draft: _stored,
    decision_key: _key,
    // Which agent session posted it stays on this machine.
    session: _session,
    session_at: _posted,
    answer_taken: _taken,
    ...row
  } = r;
  return {
    ...row,
    ...(draft ? { draft: { pending: draft.pending, at: draft.at } } : {}),
    pr: cardPr(r.url, facts),
    actions,
    answer: parsed<CardAnswer | null>(r.answer, null),
    // Put away and still being written: each patch is a new version, which is not news until the card is whole.
    group: draft ? (r.state === "done" ? "Quiet" : draft.group) : groupOf(r),
    score: scoreOf(r),
    body,
    body_default: r.body == null,
    ...(chat ? { chat } : {}),
    ...(files ? { files } : {}),
    ...(revisions?.length ? { revisions } : {}),
    ...(sinceChanged.length ? { since_changed: sinceChanged } : {}),
    ...(pictures ? { pictures } : {}),
    thread,
    mate,
    answers_next: answersNext(thread, r.state),
    // Posting the card again clears the answer but keeps when the last one was taken.
    answer_read: r.answer != null && r.answer_taken != null,
    unread_reply: unreadReply(thread, r.seen_at),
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

/** A GitHub pull request's URL in one spelling (`https://github.com/<owner>/<repo>/pull/<n>`), or null for any other link. */
export function prUrl(url: string | null | undefined): string | null {
  const m =
    /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(
      (url ?? "").trim(),
    );
  return m ? `https://github.com/${m[1].toLowerCase()}/${m[2].toLowerCase()}/pull/${m[3]}` : null;
}

const KIND_RANK: Record<CardKind, number> = {
  attention: 0,
  decision: 1,
  plan: 1,
  merge: 2,
  note: 3,
};

/** Which of two cards on the same pull request shows: firstmate's (its ledger keeps its tasks), then GitHub's merged or closed, then one not put away, then the most urgent kind, then GitHub's (it is live). */
function prRank(c: Card): number[] {
  return [
    c.source === "firstmate" ? 0 : 1,
    // A PR GitHub says ended (its own titles), not a card merely put away.
    c.source === "github" && /^(Merged|Closed): /.test(c.title) ? 0 : 1,
    c.state === "done" ? 1 : 0,
    KIND_RANK[c.kind] ?? 3,
    c.source === "github" ? 0 : 1,
  ];
}

const bodyFrom = new WeakMap<Card, string>();
const filesFrom = new WeakMap<Card, string>();

/** The id of the card whose body `c` shows, and so whose pictures it draws: its own, unless `onePerPr` lent it another's. */
export function bodyCardId(c: Card): string {
  return bodyFrom.get(c) ?? c.id;
}

/** The id of the card whose files `c` lists, lent like a body. */
export function filesCardId(c: Card): string {
  return filesFrom.get(c) ?? c.id;
}

/**
 * One card per pull request: of the cards whose link is the same PR (firstmate's, no-mistakes', GitHub's), the one
 * `prRank` puts first shows; when its own body is the plain default, it shows the next one's body (its checks) instead.
 */
export function onePerPr(cards: Card[]): Card[] {
  const byPr = new Map<string, Card[]>();
  for (const c of cards) {
    const k = prUrl(c.url);
    if (k) byPr.set(k, [...(byPr.get(k) ?? []), c]);
  }
  const hidden = new Set<Card>();
  const shown = new Map<Card, Card>();
  for (const same of byPr.values()) {
    if (same.length < 2) continue;
    const ranked = [...same].sort((a, b) => {
      const x = prRank(a);
      const y = prRank(b);
      const i = x.findIndex((v, j) => v !== y[j]);
      return i < 0 ? b.updated_at - a.updated_at : x[i] - y[i];
    });
    for (const c of ranked.slice(1)) hidden.add(c);
    // A GitHub body with no detail line (`text`) only names its head commit: not worth lending.
    // A body still being written is not lent: the card showing it would not say so, or refuse an answer.
    const body = ranked.find(
      (c) => !c.body_default && !c.draft && (c.source !== "github" || c.text),
    );
    const lender = ranked[0].body_default ? body : undefined;
    // A card with files may have no body of its own, so they are lent apart from the body, by the first card that
    // has any. As with bodies, one card's files are listed, never two cards' merged.
    const filed = ranked[0].files ? undefined : ranked.find((c) => c.files);
    if (lender || filed) {
      // A card on its default body has no pictures of its own to override the lender's.
      const lent = {
        ...ranked[0],
        ...(lender
          ? {
              body: lender.body,
              body_default: false,
              ...(lender.pictures ? { pictures: lender.pictures } : {}),
            }
          : {}),
        ...(filed ? { files: filed.files } : {}),
      };
      if (lender) bodyFrom.set(lent, lender.id);
      if (filed) filesFrom.set(lent, filed.id);
      shown.set(ranked[0], lent);
    }
  }
  return cards.filter((c) => !hidden.has(c)).map((c) => shown.get(c) ?? c);
}

/** Every card that passes `f`, in group order, sorted inside each group; one per pull request (`onePerPr`). */
export function listCards(db: sqlite.DatabaseSync, f: CardFilter = {}): Card[] {
  const q = f.q?.toLowerCase();
  const by =
    f.sort === "newest"
      ? (a: Card, b: Card) => b.updated_at - a.updated_at || a.id.localeCompare(b.id)
      : f.sort === "oldest"
        ? (a: Card, b: Card) => a.updated_at - b.updated_at || a.id.localeCompare(b.id)
        : compareCards;
  // Filtered after the cards on one PR are made one, so a filter never shows the one put behind another.
  const threads = threadsOf(db);
  const mates = mateReader(db);
  const facts = prFacts(db);
  const files = filesOf(db);
  const rv = { db, lines: revisionLines(db) };
  const pictures = picturesOf(db);
  return onePerPr(
    (db.prepare("SELECT * FROM cards").all() as unknown as CardRow[]).map((r) =>
      toCard(r, facts, threads.get(r.id), mates(r), files.get(r.id), rv, pictures.get(r.id)),
    ),
  )
    .filter(
      (c) =>
        (!f.kind || c.kind === f.kind) &&
        (!f.project || c.project === f.project) &&
        (!f.source || c.source === f.source) &&
        (!q || c.title.toLowerCase().includes(q) || !!c.text?.toLowerCase().includes(q)) &&
        (!f.group || c.group === f.group),
    )
    .sort((a, b) => CARD_GROUPS.indexOf(a.group) - CARD_GROUPS.indexOf(b.group) || by(a, b));
}

/** How many cards wait on the owner, as the Inbox's grid counts them (the sidebar's `cards_need`). */
export function cardsNeedYou(db: sqlite.DatabaseSync): number {
  return listCards(db).filter(needsYou).length;
}

/** The Mothership of a firstmate card's home, as `ready` last read it; read once per home. */
function mateReader(db: sqlite.DatabaseSync): (r: CardRow) => MateState {
  const seen = new Map<string, MateState>();
  return (r) => {
    if (r.source !== "firstmate") return "unknown";
    let m = seen.get(r.source_ref);
    if (!m) seen.set(r.source_ref, (m = mateState(readyOf(db, r.source_ref))));
    return m;
  };
}

/** A card as the list shows it: on a PR, with the body `onePerPr` gives it. */
export function getCard(db: sqlite.DatabaseSync, id: string): Card | null {
  const r = db.prepare("SELECT * FROM cards WHERE id = ?").get(id) as CardRow | undefined;
  if (!r) return null;
  const pr = prUrl(r.url);
  const mates = mateReader(db);
  const facts = prFacts(db);
  if (!pr)
    return toCard(
      r,
      facts,
      threadsOf(db, [id]).get(id),
      mates(r),
      filesOf(db, [id]).get(id),
      { db, lines: revisionLines(db, [id]) },
      picturesOf(db, [id]).get(id),
    );
  const rows = (
    db.prepare("SELECT * FROM cards WHERE url IS NOT NULL").all() as unknown as CardRow[]
  ).filter((x) => prUrl(x.url) === pr);
  const threads = threadsOf(
    db,
    rows.map((x) => x.id),
  );
  const files = filesOf(
    db,
    rows.map((x) => x.id),
  );
  const rv = {
    db,
    lines: revisionLines(
      db,
      rows.map((x) => x.id),
    ),
  };
  const pictures = picturesOf(
    db,
    rows.map((x) => x.id),
  );
  return (
    onePerPr(
      rows.map((x) =>
        toCard(x, facts, threads.get(x.id), mates(x), files.get(x.id), rv, pictures.get(x.id)),
      ),
    ).find((c) => c.id === id) ??
    toCard(r, facts, threads.get(id), mates(r), files.get(id), rv, pictures.get(id))
  );
}

/** A reply of the thread came after the card was last seen. */
const UNREAD_REPLY =
  "EXISTS (SELECT 1 FROM card_messages m WHERE m.ref = cards.id AND m.who IN ('firstmate', 'crewmate') AND m.at > cards.seen_at)";

/** Mark cards seen (every card when `ids` is null); returns how many changed. */
export function markSeen(db: sqlite.DatabaseSync, ids: string[] | null, at = Date.now()): number {
  if (ids === null)
    return Number(
      db
        .prepare(
          `UPDATE cards SET seen_at = ? WHERE seen_at IS NULL OR seen_at < updated_at OR ${UNREAD_REPLY}`,
        )
        .run(at).changes,
    );
  let n = 0;
  const st = db.prepare(
    `UPDATE cards SET seen_at = ? WHERE id = ? AND (seen_at IS NULL OR seen_at < updated_at OR ${UNREAD_REPLY})`,
  );
  inTransaction(db, () => {
    for (const id of ids) n += Number(st.run(at, id).changes);
  });
  return n;
}

/** Put a card away: nothing left to do. Seen with it, so it goes quiet; so do the cards behind it on the same PR. */
export function markDone(db: sqlite.DatabaseSync, id: string, at = Date.now()): boolean {
  const card = getCard(db, id);
  if (!card) return false;
  const pr = prUrl(card.url);
  const ids = pr
    ? (
        db.prepare("SELECT id, url FROM cards WHERE url IS NOT NULL").all() as {
          id: string;
          url: string;
        }[]
      )
        .filter((r) => prUrl(r.url) === pr)
        .map((r) => r.id)
    : [id];
  const st = db.prepare(
    // `draft` stays: a half-written card that was put away still takes no answer.
    "UPDATE cards SET state = 'done', updated_at = ?, seen_at = ? WHERE id = ?",
  );
  inTransaction(db, () => {
    for (const x of ids) st.run(at, at, x);
  });
  return true;
}

/** What a card's version is: the parts a thread line can say changed. A card with no body of its own is the plain one made from its title and text. */
function versionOf(r: Pick<CardRow, "title" | "body" | "text" | "actions">): {
  title: string;
  body: string;
  actions: string;
} {
  return { title: r.title, body: r.body ?? defaultBody(r.title, r.text), actions: r.actions };
}

/**
 * Keep the earlier version of a card that shows a post (its own body or buttons) and has no kept version: one posted
 * before versions were kept. Call it before the card is rewritten.
 */
export function seedRevision(db: sqlite.DatabaseSync, id: string, before: CardRow): void {
  // A half-written body is not a version.
  if (before.draft) return;
  if (db.prepare("SELECT 1 FROM card_revisions WHERE card_id = ?").get(id)) return;
  if (before.body == null && before.actions === "[]") return;
  keepRevision(db, id, versionOf(before), before.updated_at);
}

/**
 * Keep the card's present version when it differs from the newest kept post. Only a post makes a version: a source's
 * own rewrites (a status line, a retitle) are not kept, so the thread says only what a post changed.
 */
export function keepPost(db: sqlite.DatabaseSync, id: string): void {
  const now = db.prepare("SELECT * FROM cards WHERE id = ?").get(id) as unknown as
    | CardRow
    | undefined;
  // A card being written makes one version, when it is finished.
  if (now && !now.draft) keepRevision(db, id, versionOf(now), now.updated_at);
}

/** What a source writes to its card: any column but the card's identity. */
export type CardPatch = Partial<
  Omit<CardRow, "id" | "source" | "source_ref" | "task_key" | "created_at">
>;

/** The card a source keeps under (ref, key). */
export function sourceCard(
  db: sqlite.DatabaseSync,
  source: string,
  ref: string,
  key: string,
): CardRow | undefined {
  return db
    .prepare("SELECT * FROM cards WHERE source = ? AND source_ref = ? AND task_key = ?")
    .get(source, ref, key) as CardRow | undefined;
}

/**
 * Write `patch` to a source's card, making it (a working note until the patch says otherwise) when there is none.
 * Only what changes is written, so a pass that finds nothing new writes nothing.
 */
export function writeSourceCard(
  db: sqlite.DatabaseSync,
  source: string,
  ref: string,
  key: string,
  patch: CardPatch,
  at: number,
  old = sourceCard(db, source, ref, key),
): void {
  if (!old) {
    const row = {
      kind: "note",
      raised_by: "agent",
      state: "working",
      title: key,
      stopped: 0,
      holds: 0,
      ...patch,
    };
    const id = crypto.randomBytes(6).toString("hex");
    db.prepare(
      `INSERT INTO cards (id, source, source_ref, project, task_key, kind, raised_by, stopped, holds, priority, title, body, text, url, actions, state, created_at, updated_at, decision_key, draft)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      source,
      ref,
      row.project ?? null,
      key,
      row.kind,
      row.raised_by,
      row.stopped,
      row.holds,
      row.priority ?? null,
      row.title,
      row.body ?? null,
      row.text ?? null,
      row.url ?? null,
      row.actions ?? "[]",
      row.state,
      at,
      at,
      row.decision_key ?? null,
      row.draft ?? null,
    );
    return;
  }
  const changed = (Object.keys(patch) as (keyof CardPatch)[]).filter((k) => patch[k] !== old[k]);
  if (!changed.length) return;
  // Another body, or none, is not the one being written.
  if (old.draft && changed.includes("body") && !changed.includes("draft")) changed.push("draft");
  // Pictures and files belong to one body: any other body, or none, leaves without them.
  if (changed.includes("body")) {
    dropPictures(db, old.id);
    dropFiles(db, old.id);
  }
  // Holds, priority and project are bookkeeping: they move the card in its group or filter, not to New.
  const news = changed.some((k) => k !== "holds" && k !== "priority" && k !== "project");
  db.prepare(
    `UPDATE cards SET ${changed.map((k) => `${k} = ?`).join(", ")}${news ? ", updated_at = MAX(updated_at, ?)" : ""} WHERE id = ?`,
  ).run(...changed.map((k) => patch[k] ?? null), ...(news ? [at] : []), old.id);
}

/** What `card_events` keeps of a source's view: its stamp, then the view's digest. */
function patchHash(patch: CardPatch, stamp: string, unshown?: string[]): string {
  // The view alone when nothing is unshown: another digest would make every card a source wrote before new again.
  const view = JSON.stringify(unshown ? [patch, unshown] : patch);
  return `${stamp}:${crypto.createHash("sha256").update(view).digest("hex")}`;
}

/** The view a source writes to put its card away, when what the card was about no longer makes one. */
export const PUT_AWAY: CardPatch = { state: "done", stopped: 0 };

/**
 * Write a source's view of a card only when it differs from the view it wrote last (kept in `card_events` as
 * `<stamp>:<hash>`): a card the owner answered or put away stays so until the source has news. `stamp` is a fact the
 * source reads back later (GitHub's head commit). `unshown` is what is news though the card's columns do not show
 * it (GitHub's checks and review, which the status line draws). Returns whether it wrote.
 */
export function writeIfNew(
  db: sqlite.DatabaseSync,
  source: string,
  ref: string,
  key: string,
  patch: CardPatch,
  at: number,
  stamp = "",
  unshown?: string[],
): boolean {
  const hash = patchHash(patch, stamp, unshown);
  const last = db
    .prepare("SELECT hash FROM card_events WHERE source_ref = ? AND task_key = ?")
    .get(ref, key) as { hash: string } | undefined;
  const old = sourceCard(db, source, ref, key);
  if (last?.hash === hash && old) return false;
  db.prepare(
    "INSERT INTO card_events (source_ref, task_key, hash) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET hash = excluded.hash",
  ).run(ref, key, hash);
  // News that asks again clears the answer: it was to the question before.
  const ask = old?.answer != null && patch.state === "open";
  // News is a new version of the card, even from a pass that started before the last write: an answer to the
  // version before (a merge at an older head) is then refused.
  const next = old ? Math.max(at, old.updated_at + 1) : at;
  writeSourceCard(db, source, ref, key, ask ? { ...patch, answer: null } : patch, next, old);
  // News only in `unshown` changes no column: the card is a new version all the same.
  if (old && unshown)
    db.prepare("UPDATE cards SET updated_at = MAX(updated_at, ?) WHERE id = ?").run(next, old.id);
  return true;
}

/**
 * Rewrite a source card's body and detail line in place when only their format changed (same `stamp`, kind and
 * title as last written): no news, so it keeps its state, answer and version. False when it is news after all, as
 * it is for a card the source itself put away: its kind and title are then older than what was last written.
 */
export function adoptFormat(
  db: sqlite.DatabaseSync,
  old: CardRow,
  patch: CardPatch,
  stamp: string,
  unshown?: string[],
): boolean {
  const ref = [old.source_ref, old.task_key];
  const last = db
    .prepare("SELECT hash FROM card_events WHERE source_ref = ? AND task_key = ?")
    .get(...ref) as { hash: string } | undefined;
  if (!last?.hash.startsWith(`${stamp}:`)) return false;
  if (patch.kind !== old.kind || patch.title !== old.title) return false;
  if (last.hash === patchHash({ project: patch.project, ...PUT_AWAY }, stamp)) return false;
  db.prepare("UPDATE cards SET body = ?, text = ? WHERE id = ?").run(
    patch.body ?? null,
    patch.text ?? null,
    old.id,
  );
  db.prepare("UPDATE card_events SET hash = ? WHERE source_ref = ? AND task_key = ?").run(
    patchHash(patch, stamp, unshown),
    ...ref,
  );
  return true;
}

/** A source's card body: its detail line (what failed, who asked), then CheckedFacts. The title is the card's own. */
export function factsBody(
  detail: string | null | undefined,
  facts: string[],
  how: string,
  notDone: string[],
): string {
  const s = JSON.stringify;
  const checks = `checks = CheckedFacts(${s(facts)}, ${s(how)}, ${s(notDone)})\n`;
  return detail
    ? `root = Stack([detail, checks])\ndetail = TextContent(${s(detail)})\n${checks}`
    : `root = Stack([checks])\n${checks}`;
}

/** A card's OpenUI Lang body, at most: a card shows one thing, and the grid draws every card's body. */
export const MAX_CARD_BODY = 64 * 1024;

export interface PostInput {
  /** The Claude Code session posting, or null for any other caller; left as it was when undefined. */
  session?: string | null;
  title: string;
  kind?: string;
  project?: string | null;
  task?: string | null;
  /** Checked OpenUI Lang, or null. */
  body?: string | null;
  /** The pictures the body names. */
  pictures?: Picture[];
  files?: AttachedFile[];
  text?: string | null;
  url?: string | null;
  actions?: CardAction[];
  priority?: number | null;
  /** The names the body does not define yet (`card post --draft`): any makes the card a draft. */
  pending?: string[];
}

/** The `draft` column of a card about to be written with `pending` names; `old` is the card as it was, if any. */
export function draftColumn(
  old: CardRow | null | undefined,
  pending: string[] | undefined,
  at: number,
): string | null {
  if (!pending?.length) return null;
  const group = old ? (parsed<Draft | null>(old.draft, null)?.group ?? groupOf(old)) : "Quiet";
  return JSON.stringify({ pending, at, group } satisfies Draft);
}

/**
 * Write a patched body to a card (`card patch`). While names are pending it is being written; the patch that writes the
 * last one lands it as a post: unseen, its answer cleared, one version kept. A firstmate card's kind and state stay
 * the ledger's. `pictures`: all the card has from now on. Call it inside the transaction that read `old`.
 */
export function writePatch(
  db: sqlite.DatabaseSync,
  old: CardRow,
  p: { body: string; pending: string[]; pictures?: Picture[] },
  at = Date.now(),
): void {
  seedRevision(db, old.id, old);
  // Each patch is a new version of the card: a frame and an answer go by `updated_at`.
  const next = Math.max(at, old.updated_at + 1);
  db.prepare(
    `UPDATE cards SET body = ?, draft = ?, answer = NULL, state = ?, updated_at = ? WHERE id = ?`,
  ).run(
    p.body,
    draftColumn(old, p.pending, next),
    // Done holds until the last name is written: only a finished card comes back.
    old.source === "agent" && !(old.state === "done" && p.pending.length) ? "open" : old.state,
    next,
    old.id,
  );
  if (p.pictures) setPictures(db, old.id, p.pictures);
  keepPost(db, old.id);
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
    const old = p.task ? sourceCard(db, "agent", ref, p.task) : undefined;
    const id = old?.id ?? crypto.randomBytes(6).toString("hex");
    // A card made before versions were kept has its earlier one saved now, before it is replaced.
    if (old) seedRevision(db, id, old);
    const next = old ? Math.max(at, old.updated_at + 1) : at;
    db.prepare(
      `INSERT INTO cards (id, source, source_ref, project, task_key, kind, raised_by, priority, title, body, text, url, actions, state, created_at, updated_at, draft)
       VALUES (?, 'agent', ?, ?, ?, ?, 'agent', ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, priority = excluded.priority, title = excluded.title,
         body = excluded.body, text = excluded.text, url = excluded.url, actions = excluded.actions,
         state = 'open', answer = NULL, updated_at = excluded.updated_at, draft = excluded.draft`,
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
      next,
      draftColumn(old, p.pending, next),
    );
    setPictures(db, id, p.pictures ?? []);
    setFiles(db, id, p.files ?? []);
    keepPost(db, id);
    // With the post itself: two sessions posting one task's card must not swap whose chat it is in.
    if (p.session !== undefined) setCardSession(db, id, p.session, at);
    return { id, replaced: !!old };
  });
}

const MAX_TEXT = 8000;
const MAX_NOTES = 50;
/** Characters of a sent form's JSON: its values (at most MAX_TEXT) with the runtime's marks beside them. */
const MAX_FORM = 2 * MAX_TEXT;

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
  // Decline says no to the whole card, so no pick goes with it.
  if (a.declined === true) return { action: null, values: null, reply, notes, declined: true };
  const questions = cleanQuestions(a.questions);
  if (typeof questions === "string") return questions;
  if (!action && !reply && !values && !notes.length && !questions.length)
    return "the answer is empty";
  // The form only draws the sent card again: one too large to keep is left out, never a reason to refuse the answer.
  const form =
    a.form &&
    typeof a.form === "object" &&
    !Array.isArray(a.form) &&
    JSON.stringify(a.form).length <= MAX_FORM
      ? (a.form as Record<string, unknown>)
      : null;
  return {
    action,
    values,
    reply,
    notes,
    ...(questions.length ? { questions } : {}),
    ...(form ? { form } : {}),
  };
}

const HOWS: readonly unknown[] = ["changed", "proposed", "skipped", "written"];

function cleanQuestions(raw: unknown): CardAnswerQuestion[] | string {
  if (raw == null) return [];
  if (!Array.isArray(raw)) return "questions must be an array";
  if (JSON.stringify(raw).length > 2 * MAX_TEXT) return "questions are too large";
  const words = (v: unknown): v is string[] =>
    Array.isArray(v) && v.every((x) => typeof x === "string");
  const out: CardAnswerQuestion[] = [];
  for (const q of raw as unknown[]) {
    const o = (q && typeof q === "object" ? q : {}) as Record<string, unknown>;
    if (typeof o.name !== "string" || !words(o.values) || !words(o.labels) || !HOWS.includes(o.how))
      return "a question needs name, values, labels and how";
    out.push({
      name: o.name,
      values: o.values,
      labels: o.labels,
      how: o.how as CardAnswerQuestion["how"],
      ...(typeof o.written === "string" && o.written ? { written: o.written } : {}),
    });
  }
  return out;
}

/** An answer as plain words: what firstmate is handed, and what `card answer` prints for a person. */
export function answerText(a: CardAnswer): string {
  const lines: string[] = [];
  if (a.declined) lines.push("Decline: none of these");
  if (a.action) lines.push(a.action);
  if (a.reply) lines.push(a.reply);
  const questions = a.questions ?? [];
  if (questions.length) {
    // Picks sent with words alone inform them; they approve nothing.
    if (a.reply && !a.action) lines.push(REPLY_SETTINGS_HEAD);
    lines.push(...questionLines(questions));
  }
  const worded = new Set(questions.map((q) => q.name));
  for (const [k, v] of Object.entries(a.values ?? {}))
    if (!worded.has(k)) lines.push(`${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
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
          "UPDATE cards SET answer = ?, answer_taken = NULL, state = 'sent', updated_at = ?, seen_at = ? WHERE id = ? AND draft IS NULL",
        )
        .run(JSON.stringify({ ...answer, sent_at: at }), at, at, id).changes,
    ) > 0
  );
}
