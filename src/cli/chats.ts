// Which Claude Code sessions are chats, in hub.db: the plugin's hooks (chat-hook.ts) write it, and cards name the
// session that posted them. A chat's id is its first session's id; a `/clear` continues it in a new session of the
// same process. What a chat said is read from Claude Code's own records (chats-read.ts). Session ids stay on this
// machine.
import fs from "node:fs";
import type * as sqlite from "node:sqlite";
import { inTransaction } from "./projects.ts";

export const CHATS_SCHEMA = `
CREATE TABLE IF NOT EXISTS chat_sessions (
  session TEXT PRIMARY KEY,
  chat TEXT NOT NULL,
  transcript TEXT NOT NULL,
  cwd TEXT,
  pid INTEGER,
  proc_start TEXT,
  started_at INTEGER NOT NULL,
  seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_sessions_chat ON chat_sessions(chat);
-- The chats the hub started itself (hub-chats.ts); id is the Claude Code session id it runs under.
CREATE TABLE IF NOT EXISTS hub_chats (
  id TEXT PRIMARY KEY,
  parent TEXT,
  title TEXT NOT NULL,
  folder TEXT NOT NULL,
  cwd TEXT NOT NULL,
  place TEXT NOT NULL,
  subchats TEXT NOT NULL,
  model TEXT,
  state TEXT NOT NULL,
  started INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS hub_chats_parent ON hub_chats(parent);
-- What the owner allowed "in this chat": one row per tool (a Bash command by its first word).
CREATE TABLE IF NOT EXISTS hub_chat_allow (
  chat TEXT NOT NULL,
  tool TEXT NOT NULL,
  PRIMARY KEY (chat, tool)
);
-- The owner's words sent to a chat that its turn has not yet finished: if the server stops first, the next one sends
-- them again unless Claude Code's record already holds them.
CREATE TABLE IF NOT EXISTS hub_chat_words (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  chat TEXT NOT NULL,
  text TEXT NOT NULL,
  -- The size of the chat's record when the words were sent: only what Claude Code wrote after it can hold them.
  at INTEGER NOT NULL DEFAULT 0
);
`;

export interface ChatSessionRow {
  session: string;
  chat: string;
  /** The session's record file, as Claude Code named it. */
  transcript: string;
  cwd: string | null;
  /** Its Claude Code process: the pid and the start time Claude Code keeps for it. */
  pid: number | null;
  proc_start: string | null;
  started_at: number;
  seen_at: number;
}

/** A session or chat id as it may be kept and asked for: never a path. */
export function chatId(v: unknown): string | null {
  return typeof v === "string" && /^[\w-][\w.-]{0,127}$/.test(v) ? v : null;
}

export interface SessionReport {
  session: string;
  transcript: string;
  cwd: string | null;
  pid: number | null;
  procStart: string | null;
  /** SessionStart's `source`; absent when another hook reports the session. */
  source?: string;
}

/**
 * Keep a session, and say which chat it is in: the one it was already in, else, after a `/clear`, the chat of the
 * session its process was in, else its own. Writes only what changed, or a session that (re)started.
 */
export function registerChatSession(
  db: sqlite.DatabaseSync,
  r: SessionReport,
  at = Date.now(),
): string {
  return inTransaction(db, () => {
    const old = db.prepare("SELECT * FROM chat_sessions WHERE session = ?").get(r.session) as
      | ChatSessionRow
      | undefined;
    if (old) {
      const cwd = r.cwd ?? old.cwd;
      const pid = r.pid ?? old.pid;
      const start = r.pid ? r.procStart : old.proc_start;
      if (
        r.source !== undefined ||
        cwd !== old.cwd ||
        pid !== old.pid ||
        start !== old.proc_start ||
        r.transcript !== old.transcript
      )
        db.prepare(
          "UPDATE chat_sessions SET transcript = ?, cwd = ?, pid = ?, proc_start = ?, seen_at = ? WHERE session = ?",
        ).run(r.transcript, cwd, pid, start, at, r.session);
      return old.chat;
    }
    // The start time too: a pid alone is handed to another process later.
    const before =
      r.source === "clear" && r.pid && r.procStart
        ? (db
            .prepare(
              "SELECT chat FROM chat_sessions WHERE pid = ? AND proc_start = ? ORDER BY seen_at DESC, rowid DESC LIMIT 1",
            )
            .get(r.pid, r.procStart) as { chat: string } | undefined)
        : undefined;
    const chat = before?.chat ?? r.session;
    db.prepare(
      "INSERT INTO chat_sessions (session, chat, transcript, cwd, pid, proc_start, started_at, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(r.session, chat, r.transcript, r.cwd, r.pid, r.procStart, at, at);
    return chat;
  });
}

/** Claude Code writes a session's record only once something is said in it. */
const UNSAID_MS = 24 * 60 * 60_000;

/**
 * Forget the sessions with no record to read: never said anything, or cleaned up by Claude Code. One that posted a
 * card stays, as the card's chat.
 */
export function pruneChatSessions(db: sqlite.DatabaseSync, now = Date.now()): void {
  const rows = db
    .prepare(
      `SELECT session, transcript FROM chat_sessions WHERE seen_at < ?
       AND session NOT IN (SELECT session FROM cards WHERE session IS NOT NULL)`,
    )
    .all(now - UNSAID_MS) as { session: string; transcript: string }[];
  const forget = db.prepare("DELETE FROM chat_sessions WHERE session = ?");
  for (const r of rows) if (!fs.existsSync(r.transcript)) forget.run(r.session);
}

/** The chat a session is in, or null for a session that is none's. */
export function chatOf(db: sqlite.DatabaseSync, session: string): string | null {
  const row = db.prepare("SELECT chat FROM chat_sessions WHERE session = ?").get(session) as
    | { chat: string }
    | undefined;
  return row?.chat ?? null;
}

/** A chat's sessions, oldest first. */
export function chatSessions(db: sqlite.DatabaseSync, chat: string): ChatSessionRow[] {
  return db
    .prepare("SELECT * FROM chat_sessions WHERE chat = ? ORDER BY started_at, rowid")
    .all(chat) as unknown as ChatSessionRow[];
}

/** Keep which session posted a card. A later post by the same session keeps when it was first posted. */
export function setCardSession(
  db: sqlite.DatabaseSync,
  card: string,
  session: string | null,
  at = Date.now(),
): void {
  db.prepare("UPDATE cards SET session = ?, session_at = ? WHERE id = ? AND session IS NOT ?").run(
    session,
    session && at,
    card,
    session,
  );
}

export interface OwedAnswer {
  id: string;
  title: string;
  answer: string;
}

const OF_CHAT = "session IN (SELECT session FROM chat_sessions WHERE chat = ?)";

/** The chat's own cards the owner answered and no session of it has been given. */
export function untakenAnswers(db: sqlite.DatabaseSync, chat: string): OwedAnswer[] {
  return db
    .prepare(
      `SELECT id, title, answer FROM cards
       WHERE source = 'agent' AND answer IS NOT NULL AND answer_taken IS NULL AND ${OF_CHAT}
       ORDER BY updated_at, id`,
    )
    .all(chat) as unknown as OwedAnswer[];
}

/** The chat has the answer: the hooks do not hand it over again. A new answer is owed again (`saveAnswer`). */
export function takeAnswer(
  db: sqlite.DatabaseSync,
  card: string,
  /** The `sent_at` of the answer handed over: one the owner saved since then is still owed. */
  sentAt: number | undefined,
  at = Date.now(),
): void {
  db.prepare(
    "UPDATE cards SET answer_taken = ? WHERE id = ? AND answer IS NOT NULL AND json_extract(answer, '$.sent_at') IS ? AND answer_taken IS NULL",
  ).run(at, card, sentAt ?? null);
}

/** The files of the pages a chat's sessions opened or read that have notes no agent has been given. */
export function pagesWithUnreadNotes(db: sqlite.DatabaseSync, chat: string): string[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT a.file FROM page_sessions p
       JOIN agent_sessions s ON s.id = p.agent_session_id
       JOIN artifacts a ON a.id = p.artifact_id
       WHERE s.harness = 'claude' AND s.session_id IN (SELECT session FROM chat_sessions WHERE chat = ?)
         AND a.archived_at IS NULL
         AND EXISTS (SELECT 1 FROM notes n WHERE n.artifact_id = a.id AND n.seq > a.acked_seq)`,
    )
    .all(chat) as { file: string }[];
  return rows.map((r) => r.file);
}
