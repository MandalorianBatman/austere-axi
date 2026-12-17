// A card's thread: the owner's answers sent to the first mate, whether it took them, and what the first mate or the
// card's crewmate said back. One table, `card_messages`; the first mate's side is read from firstmate's inbox
// (firstmate-inbox.ts) in the card pass, and writes only when something changed, so a quiet pass leaves the hub's
// pulse still. A message never changes a card's `updated_at`, so it never moves the card between groups.
import type * as sqlite from "node:sqlite";
import type { CardMessage } from "../shared/hub-api.ts";
import {
  announceNote,
  readReady,
  readReceipts,
  runInbox,
  type InboxRunner,
  type Receipts,
  type Ready,
} from "./firstmate-inbox.ts";
import { inTransaction } from "./projects.ts";

export const CARD_THREAD_SCHEMA = `
CREATE TABLE IF NOT EXISTS card_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT NOT NULL,
  home TEXT NOT NULL,
  note_id TEXT,
  request_id TEXT,
  who TEXT NOT NULL,
  text TEXT NOT NULL,
  at INTEGER NOT NULL,
  announced INTEGER NOT NULL DEFAULT 1,
  taken_at INTEGER
);
CREATE INDEX IF NOT EXISTS card_messages_ref ON card_messages(ref, at);
CREATE UNIQUE INDEX IF NOT EXISTS card_messages_note ON card_messages(home, note_id, who) WHERE note_id IS NOT NULL;
`;

/** The thread id of the First mate view's messages (a card's is its own id). */
export const CHAT_REF = "chat";

/** The request id a card answer or a chat message is sent with: the read side matches a reply to its card by this prefix. */
export function requestPrefix(ref: string): string {
  return `austere-${ref}-`;
}

interface MessageRow {
  id: number;
  ref: string;
  who: CardMessage["who"];
  text: string;
  at: number;
  note_id: string | null;
  announced: number;
  taken_at: number | null;
}

function toMessage(r: MessageRow): CardMessage {
  return {
    id: r.id,
    who: r.who,
    text: r.text,
    at: r.at,
    ...(r.who === "you" && r.note_id ? { announced: r.announced === 1, taken_at: r.taken_at } : {}),
  };
}

/** Record what the owner sent: the words, and the note the first mate holds for them (null: not a note, such as a captain hold). */
export function recordSent(
  db: sqlite.DatabaseSync,
  m: {
    ref: string;
    home: string;
    text: string;
    at: number;
    note?: { id: string; requestId: string; announced: boolean; acknowledged: boolean } | null;
  },
): void {
  db.prepare(
    "INSERT OR IGNORE INTO card_messages (ref, home, note_id, request_id, who, text, at, announced, taken_at) VALUES (?, ?, ?, ?, 'you', ?, ?, ?, ?)",
  ).run(
    m.ref,
    m.home,
    m.note?.id ?? null,
    m.note?.requestId ?? null,
    m.text,
    m.at,
    m.note ? (m.note.announced || m.note.acknowledged ? 1 : 0) : 1,
    m.note?.acknowledged ? m.at : null,
  );
}

/** The longest reply a crewmate puts in a thread (the same bound as an owner's reply). */
export const MAX_REPLY_TEXT = 8000;

/** What the crewmate that wrote a card says in its thread. */
export function recordCrewmate(
  db: sqlite.DatabaseSync,
  ref: string,
  home: string,
  text: string,
  at = Date.now(),
): void {
  db.prepare(
    "INSERT INTO card_messages (ref, home, who, text, at) VALUES (?, ?, 'crewmate', ?, ?)",
  ).run(ref, home, text, at);
}

/** What a step run in the owner's terminal brought back. */
export function recordTerminal(
  db: sqlite.DatabaseSync,
  ref: string,
  home: string,
  text: string,
  at = Date.now(),
): void {
  db.prepare(
    "INSERT INTO card_messages (ref, home, who, text, at) VALUES (?, ?, 'terminal', ?, ?)",
  ).run(ref, home, text, at);
}

/** The thread of each card, oldest first. */
export function threadsOf(db: sqlite.DatabaseSync, refs?: string[]): Map<string, CardMessage[]> {
  const rows = refs
    ? (db
        .prepare(
          `SELECT * FROM card_messages WHERE ref IN (${refs.map(() => "?").join(",") || "NULL"}) ORDER BY at, id`,
        )
        .all(...refs) as unknown as MessageRow[])
    : (db
        .prepare("SELECT * FROM card_messages WHERE ref != 'chat' ORDER BY at, id")
        .all() as unknown as MessageRow[]);
  const out = new Map<string, CardMessage[]>();
  for (const r of rows) out.set(r.ref, [...(out.get(r.ref) ?? []), toMessage(r)]);
  return out;
}

/**
 * Who a card waits on next: the first mate, while the card is sent and the owner's last word, a note the first mate
 * holds, has no answer yet. A captain hold has no note and nothing to wait for.
 */
export function answersNext(thread: CardMessage[], state: string): "firstmate" | null {
  const last = thread.findLast((m) => m.who !== "terminal");
  return state === "sent" && last?.who === "you" && last.announced !== undefined
    ? "firstmate"
    : null;
}

/** Whether a reply arrived after the owner last saw the card. */
export function unreadReply(thread: CardMessage[], seenAt: number | null): boolean {
  return thread.some(
    (m) => (m.who === "firstmate" || m.who === "crewmate") && m.at > (seenAt ?? 0),
  );
}

/** The first mate's messages sent from the hub, by request id: whether it took each. */
export function chatNotes(
  db: sqlite.DatabaseSync,
  home: string,
): Map<string, { announced: boolean; taken_at: number | null }> {
  const rows = db
    .prepare(
      "SELECT request_id, announced, taken_at FROM card_messages WHERE ref = ? AND home = ? AND who = 'you'",
    )
    .all(CHAT_REF, home) as {
    request_id: string | null;
    announced: number;
    taken_at: number | null;
  }[];
  const out = new Map<string, { announced: boolean; taken_at: number | null }>();
  for (const r of rows)
    if (r.request_id)
      out.set(r.request_id.slice(requestPrefix(CHAT_REF).length), {
        announced: r.announced === 1,
        taken_at: r.taken_at,
      });
  return out;
}

/** The first mate's replies to hub chat messages, as the First mate view shows them. */
export function chatReplies(
  db: sqlite.DatabaseSync,
  home: string,
  from: number,
): { id: number; text: string; at: number }[] {
  return db
    .prepare(
      "SELECT id, text, at FROM card_messages WHERE ref = ? AND home = ? AND who = 'firstmate' AND at >= ? ORDER BY at, id",
    )
    .all(CHAT_REF, home, from) as { id: number; text: string; at: number }[];
}

/** What `ready` last said of a home's first mate, stored by the card pass; null when it was never read. */
export function readyOf(db: sqlite.DatabaseSync, home: string): Ready | null {
  const r = db.prepare("SELECT ready FROM card_sources WHERE home = ?").get(home) as
    | { ready: string | null }
    | undefined;
  try {
    return r?.ready ? (JSON.parse(r.ready) as Ready) : null;
  } catch {
    return null;
  }
}

/** The ref a reply belongs to: the note's own record first, else the request id it was sent with. */
function refOf(
  db: sqlite.DatabaseSync,
  home: string,
  noteId: string,
  requestId: string | null,
): string | null {
  const known = db
    .prepare("SELECT ref FROM card_messages WHERE home = ? AND note_id = ? AND who = 'you'")
    .get(home, noteId) as { ref: string } | undefined;
  if (known) return known.ref;
  const m = /^austere-([a-f0-9]{12}|chat|mate)-/.exec(requestId ?? "");
  return m ? m[1] : null;
}

export interface InboxPass {
  /** Messages written or changed: zero on a quiet pass. */
  changed: number;
}

/**
 * One pass over a home's inbox: wake the notes that were saved without it, take what `receipts` says (a note in
 * handled, or gone from the pending list, was taken; a reply becomes the first mate's message) and keep `ready`.
 * Writes only what changed.
 */
export async function syncInbox(
  db: sqlite.DatabaseSync,
  home: string,
  run: InboxRunner = runInbox,
  now = Date.now(),
): Promise<InboxPass> {
  let changed = 0;
  const unannounced = db
    .prepare(
      "SELECT id, note_id FROM card_messages WHERE home = ? AND who = 'you' AND announced = 0 AND note_id IS NOT NULL",
    )
    .all(home) as { id: number; note_id: string }[];
  for (const m of unannounced) {
    if (await announceNote(home, m.note_id, run).catch(() => false))
      changed += Number(
        db
          .prepare("UPDATE card_messages SET announced = 1 WHERE id = ? AND announced = 0")
          .run(m.id).changes,
      );
  }
  const cursor = (
    db.prepare("SELECT reply_cursor FROM card_sources WHERE home = ?").get(home) as
      | { reply_cursor: string | null }
      | undefined
  )?.reply_cursor;
  // A note recorded while `receipts` runs cannot be in its answer; only notes that existed before the read may be judged gone.
  const upTo = (
    db.prepare("SELECT COALESCE(MAX(id), 0) AS n FROM card_messages").get() as { n: number }
  ).n;
  try {
    const rec = await readReceipts(home, cursor ?? null, run);
    changed += takeReceipts(db, home, rec, now, upTo);
  } catch {
    // The home has no readable inbox right now; the next pass asks again.
  }
  try {
    const ready = JSON.stringify(trimReady(await readReady(home, run)));
    changed += Number(
      db
        .prepare("UPDATE card_sources SET ready = ? WHERE home = ? AND ready IS NOT ?")
        .run(ready, home, ready).changes,
    );
  } catch {
    // as above
  }
  return { changed };
}

/** `ready` without what moves on every read (its observation time), so an unchanged first mate writes nothing. */
function trimReady(r: Ready): Ready {
  return {
    lock: { state: r.lock?.state },
    wake_consumer: { state: r.wake_consumer?.state },
    posture: { state: r.posture?.state },
    can_receive: r.can_receive,
  };
}

function takeReceipts(
  db: sqlite.DatabaseSync,
  home: string,
  rec: Receipts,
  now: number,
  upTo = Number.MAX_SAFE_INTEGER,
): number {
  let changed = 0;
  inTransaction(db, () => {
    const pending = new Map(rec.pending.map((n) => [n.id, n]));
    const handled = new Map(rec.handled.map((n) => [n.id, n]));
    // Pending is read whole (--all-pending); an omitted pending list would make every note look taken.
    const pendingWhole = !rec.omitted.some((o) => o.surface.startsWith("pending"));
    const open = db
      .prepare(
        "SELECT id, note_id FROM card_messages WHERE home = ? AND who = 'you' AND note_id IS NOT NULL AND taken_at IS NULL AND id <= ?",
      )
      .all(home, upTo) as { id: number; note_id: string }[];
    for (const m of open) {
      const taken = handled.has(m.note_id) || (pendingWhole && !pending.has(m.note_id));
      if (taken)
        changed += Number(
          db
            .prepare("UPDATE card_messages SET taken_at = ? WHERE id = ? AND taken_at IS NULL")
            .run(now, m.id).changes,
        );
    }
    const requestIds = new Map<string, string | null>();
    for (const n of [...rec.pending, ...rec.handled]) requestIds.set(n.id, n.request_id);
    for (const r of rec.replies) {
      const ref = refOf(db, home, r.id, requestIds.get(r.id) ?? null);
      if (!ref) continue;
      const at = Date.parse(r.at) || now;
      const wrote = Number(
        db
          .prepare(
            "INSERT OR IGNORE INTO card_messages (ref, home, note_id, who, text, at) VALUES (?, ?, ?, 'firstmate', ?, ?)",
          )
          .run(ref, home, r.id, r.body.slice(0, MAX_REPLY_TEXT * 2), at).changes,
      );
      changed += wrote;
      // A reply is proof the note was read.
      changed += Number(
        db
          .prepare(
            "UPDATE card_messages SET taken_at = ? WHERE home = ? AND note_id = ? AND who = 'you' AND taken_at IS NULL",
          )
          .run(at, home, r.id).changes,
      );
    }
    if (rec.reply_cursor)
      changed += Number(
        db
          .prepare(
            "UPDATE card_sources SET reply_cursor = ? WHERE home = ? AND reply_cursor IS NOT ?",
          )
          .run(rec.reply_cursor, home, rec.reply_cursor).changes,
      );
  });
  return changed;
}
