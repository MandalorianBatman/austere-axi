// The First mate view's data: the primary agent's conversation (primary-read.ts) with the owner's messages sent from
// the hub (primary-send.ts hands them over; chat_sent keeps them, so the page shows them at once) and the cards
// firstmate raised during each of the First mate's turns.
import type sqlite from "node:sqlite";
import type { ChatResponse, ChatTurn } from "../shared/hub-api.ts";
import {
  CHAT_REF,
  activitySeen,
  chatNotes,
  chatReplies,
  crewmateActivity,
  readyOf,
  recordSent,
} from "./card-thread.ts";
import { mateTold } from "./firstmate-brief.ts";
import { mateState, type InboxRunner } from "./firstmate-inbox.ts";
import { readPrimary } from "./primary-read.ts";
import { sendPrimary } from "./primary-send.ts";

export const CHAT_SCHEMA = `
CREATE TABLE IF NOT EXISTS chat_sent (
  id TEXT PRIMARY KEY,
  home TEXT NOT NULL,
  text TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_sent_home ON chat_sent(home, at);
`;

/** The longest message the owner may send (firstmate's note is a file; a page of words is plenty). */
export const MAX_CHAT_TEXT = 8000;

/** The conversation with the First mate of `home`: its session's turns, the owner's messages sent from the hub, and the cards firstmate raised during each of the First mate's turns. */
export function readChat(
  db: sqlite.DatabaseSync,
  home: string | null,
  now = Date.now(),
): ChatResponse {
  if (!home) return { home: null, turns: [], working: null, mate: "unknown", more: false };
  const { turns, working, more, error } = readPrimary(home, now);
  const from = more && turns.length ? turns[0].at : 0;
  const sent = db
    .prepare("SELECT id, text, at FROM chat_sent WHERE home = ? AND at >= ? ORDER BY at")
    .all(home, from) as { id: string; text: string; at: number }[];
  const notes = chatNotes(db, home);
  const all: ChatTurn[] = [
    ...turns,
    ...sent.map((m) => {
      const note = notes.get(m.id);
      return {
        id: `sent-${m.id}`,
        who: "you" as const,
        at: m.at,
        text: m.text,
        via: "hub" as const,
        ...(note ? { taken_at: note.taken_at, ...(note.announced ? {} : { unwoken: true }) } : {}),
      };
    }),
    // What the First mate published against a hub-sent note (`fm-inbox.sh reply`).
    ...chatReplies(db, home, from).map((m) => ({
      id: `reply-${m.id}`,
      who: "mate" as const,
      at: m.at,
      text: m.text,
      via: "reply" as const,
    })),
  ].sort((a, b) => a.at - b.at);
  // Each card firstmate raised goes with the First mate's turn it came during.
  const cards = db
    .prepare(
      "SELECT id, created_at FROM cards WHERE source = 'firstmate' AND source_ref = ? AND created_at >= ? ORDER BY created_at",
    )
    .all(home, all.find((t) => t.who === "mate")?.at ?? now) as {
    id: string;
    created_at: number;
  }[];
  for (const c of cards) {
    const t = all.findLast((x) => x.who === "mate" && x.at <= c.created_at);
    if (t) (t.cards ??= []).push(c.id);
  }
  const ready = readyOf(db, home);
  return {
    home,
    turns: all,
    // A free session lock means nobody is working: a session file's last line may be older than its end.
    working: ready?.lock.state === "free" ? null : working,
    mate: mateState(ready),
    told: mateTold(db, home),
    more,
    ...(error ? { error } : {}),
  };
}

/** A message's id, as the page makes one: a retry of the same message sends the same id. */
export const CHAT_ID = /^[a-z0-9-]{8,64}$/;

/** Send the owner's words to the First mate, and keep the hub's own record of them so the page shows them at once. */
export async function sendChat(
  db: sqlite.DatabaseSync,
  home: string,
  id: string,
  text: string,
  at = Date.now(),
  run?: InboxRunner,
): Promise<void> {
  // The First mate's next note opens with the crewmate threads' news since the last one.
  const activity = crewmateActivity(db, home, at);
  const sent = await sendPrimary(
    home,
    id,
    activity.head ? `${activity.head}\n\n${text}` : text,
    run,
  );
  if (activity.upTo) activitySeen(db, home, activity.upTo);
  db.prepare("INSERT OR IGNORE INTO chat_sent (id, home, text, at) VALUES (?, ?, ?, ?)").run(
    id,
    home,
    text,
    at,
  );
  recordSent(db, { ref: CHAT_REF, home, text, at, note: sent });
}
