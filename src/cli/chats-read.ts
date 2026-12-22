// What the hub says about each chat (chats.ts), read from Claude Code's own records (primary-read.ts), the cards its
// sessions posted and git. It only reads: nothing here writes hub.db, so a screen can ask as often as it likes.
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type * as sqlite from "node:sqlite";
import { prFacts } from "./card-prs.ts";
import { cardPr, getCard, prUrl } from "./cards.ts";
import { chatSessions, type ChatSessionRow } from "./chats.ts";
import { PR_FRESH_MS } from "./github.ts";
import { getHubChat, hubChatIds } from "./hub-chats.ts";
import { summaryFile } from "./summary-hook.ts";
import { canonicalFile } from "./paths.ts";
import { processAlive } from "./lock.ts";
import { programFile } from "./programs.ts";
import { MAX_RESULT } from "./record-cards.ts";
import {
  configDir,
  parseSession,
  processRecord,
  readTail,
  sessionFacts,
  STALE_MS,
  type ParsedChat,
  type SessionFacts,
} from "./primary-read.ts";
import type {
  ChatAgent,
  ChatAgentResponse,
  ChatDetailResponse,
  ChatPage,
  ChatSummary,
  ChatTurn,
} from "../shared/hub-api.ts";

const exec = promisify(execFile);
const MAX_TITLE = 80;
const GIT_MS = 2000;

interface Card {
  id: string;
  session: string;
  at: number;
  url: string | null;
  waits: number;
}

/** What a session's record said when last read, without its turns: a list holds one of these for every session. */
interface Read {
  stamp: string;
  mtime: number;
  more: boolean;
  /** When the oldest turn read was written. */
  from: number;
  /** The owner's first words read. */
  first: string | null;
  model: string | null;
  /** As of the record's own last write. */
  working: ParsedChat["working"];
  facts: SessionFacts;
}

/** A record is parsed again only when its size or time moves: a list reads every chat's. */
const reads = new Map<string, Read>();

function stat(file: string): fs.Stats | null {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
}

function readRecord(file: string): Read | null {
  const s = stat(file);
  if (!s?.isFile()) return null;
  const stamp = `${s.size}:${s.mtimeMs}`;
  let r = reads.get(file);
  if (r?.stamp !== stamp) {
    try {
      const { text, more } = readTail(file, s.size);
      // Parsed as of its own last write: whether it has gone stale since is asked below.
      const { turns, model, working } = parseSession(text, s.mtimeMs, s.mtimeMs);
      r = {
        stamp,
        mtime: s.mtimeMs,
        more,
        from: turns[0]?.at ?? 0,
        first: turns.find((t) => t.who === "you")?.text ?? null,
        model,
        working,
        facts: sessionFacts(text),
      };
      reads.set(file, r);
    } catch {
      return null;
    }
  }
  return r;
}

function cardsOf(db: sqlite.DatabaseSync, chat: string): Card[] {
  return db
    .prepare(
      `SELECT id, session, session_at AS at, url,
              (state = 'open' AND kind <> 'note' AND draft IS NULL) AS waits
       FROM cards WHERE session IN (SELECT session FROM chat_sessions WHERE chat = ?)
       ORDER BY session_at, id`,
    )
    .all(chat) as unknown as Card[];
}

/** The session of the chat its Claude Code process is in now; null once that process is gone or moved on. */
function liveSession(rows: ChatSessionRow[]): string | null {
  for (const r of [...rows].sort((a, b) => b.seen_at - a.seen_at)) {
    // Asked first: it reads nothing, and most rows are of processes long gone.
    if (!r.pid || !processAlive(r.pid)) continue;
    const rec = processRecord(configDir(r.transcript), r.pid);
    if (
      rec?.session &&
      (!rec.procStart || rec.procStart === r.proc_start) &&
      rows.some((x) => x.session === rec.session)
    )
      return rec.session;
  }
  return null;
}

function agentsDir(transcript: string): string {
  return path.join(transcript.replace(/\.jsonl$/, ""), "subagents");
}

interface FoundAgent {
  agent: ChatAgent;
  record: string | null;
  /** The tool call that started it: the id of the subtask card. */
  tool: string | null;
}

/** A chat's subagents, each with its record file when it has one. */
function agentsOf(rows: ChatSessionRow[]): FoundAgent[] {
  const found = new Map<string, FoundAgent>();
  for (const row of rows) {
    const dir = agentsDir(row.transcript);
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const id = /^agent-([\w-]+)\.meta\.json$/.exec(name)?.[1];
      if (!id) continue;
      let meta: {
        agentType?: unknown;
        description?: unknown;
        finished?: unknown;
        toolUseId?: unknown;
      };
      try {
        meta = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as typeof meta;
      } catch {
        continue;
      }
      const record = path.join(dir, `agent-${id}.jsonl`);
      const s = stat(record);
      // After a `/clear` the new session may hold only a copy of the meta: the one with the record is the agent's.
      if (found.get(id)?.record && !s) continue;
      found.set(id, {
        agent: {
          id,
          type: typeof meta.agentType === "string" ? meta.agentType : "agent",
          description: typeof meta.description === "string" ? meta.description : "",
          finished: !!meta.finished,
          updated_at: Math.round((s ?? stat(path.join(dir, name)))?.mtimeMs ?? 0),
        },
        record: s ? record : null,
        tool: typeof meta.toolUseId === "string" ? meta.toolUseId : null,
      });
    }
  }
  return [...found.values()].sort((a, b) => a.agent.updated_at - b.agent.updated_at);
}

function titleOf(read: (Read | null)[]): string {
  const named = read.findLast((r) => r?.facts.title)?.facts.title;
  const first = read.find((r) => r?.first)?.first;
  const line = (named ?? first ?? "").replace(/\s+/g, " ").trim() || "New chat";
  return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1)}…` : line;
}

interface Chat {
  summary: ChatSummary;
  rows: ChatSessionRow[];
  read: (Read | null)[];
  cards: Card[];
  /** The session whose turn `working` is, if any. */
  live: string | null;
  working: ParsedChat["working"];
}

/** Null for a chat with no record and no card yet: a session nothing was said in. */
function chatState(db: sqlite.DatabaseSync, id: string, now: number): Chat | null {
  const rows = chatSessions(db, id);
  const read = rows.map((r) => readRecord(r.transcript));
  const cards = cardsOf(db, id);
  // A chat the hub started is its own: it is there from its first words, and "ended" only after a failed start or
  // turn, which the next words resume.
  const own = getHubChat(db, id);
  if (!own && !read.some(Boolean) && !cards.length) return null;
  const live = own ? (own.state === "failed" ? null : id) : liveSession(rows);
  const current = live ? read[rows.findIndex((r) => r.session === live)] : null;
  const working = own
    ? own.state === "working"
      ? { since: own.updated_at, doing: current?.working?.doing ?? null }
      : null
    : current && now - current.mtime < STALE_MS
      ? current.working
      : null;
  const waiting = cards.filter((c) => c.waits).length;
  const last = read.findLast(Boolean);
  const row = rows.at(-1);
  return {
    rows,
    read,
    cards,
    live,
    working,
    summary: {
      id,
      title: own && !read.some((r) => r?.facts.title) ? own.title : titleOf(read),
      // A hub chat blocked on a card of its own waits on the owner, though its turn is still running.
      status: !live
        ? "ended"
        : own && waiting
          ? "waiting"
          : working
            ? "working"
            : waiting
              ? "waiting"
              : "idle",
      cwd: last?.facts.cwd ?? row?.cwd ?? own?.cwd ?? null,
      branch: last?.facts.branch ?? null,
      updated_at: Math.round(
        Math.max(
          ...read.map((r) => r?.mtime ?? 0),
          ...cards.map((c) => c.at),
          own?.created_at ?? 0,
        ),
      ),
      waiting,
      subagents: agentsOf(rows).map((a) => a.agent),
      ...(own
        ? {
            hub: {
              parent: own.parent,
              folder: own.folder,
              place: own.place,
              subchats: own.subchats,
              model: own.model,
              running: runningHubChats.has(id),
              turn: own.state === "working",
              error: own.error,
            },
          }
        : {}),
    },
  };
}

function chatIds(db: sqlite.DatabaseSync): string[] {
  const ids = (
    db.prepare("SELECT DISTINCT chat FROM chat_sessions").all() as { chat: string }[]
  ).map((r) => r.chat);
  return [...new Set([...ids, ...hubChatIds(db)])];
}

/** The hub chats whose Claude Code process runs now; the server keeps it (it is memory, not hub.db). */
export const runningHubChats = new Set<string>();

export function listChats(db: sqlite.DatabaseSync, now = Date.now()): ChatSummary[] {
  return chatIds(db)
    .map((id) => chatState(db, id, now)?.summary)
    .filter((c) => !!c)
    .sort((a, b) => b.updated_at - a.updated_at || a.id.localeCompare(b.id));
}

async function git(cwd: string, args: string[]): Promise<string | null> {
  const program = programFile("git");
  if (!program) return null;
  try {
    const r = await exec(program, ["-C", cwd, ...args], { timeout: GIT_MS, windowsHide: true });
    return r.stdout.trim();
  } catch {
    return null;
  }
}

/** Whether the folder is a linked worktree, and how many commits its branch is ahead of the default one. */
async function gitFacts(
  cwd: string | null,
  branch: string | null,
): Promise<{ worktree: boolean; ahead: number | null }> {
  const none = { worktree: false, ahead: null };
  if (!cwd || !stat(cwd)?.isDirectory()) return none;
  const dirs = await git(cwd, ["rev-parse", "--absolute-git-dir", "--git-common-dir"]);
  if (dirs === null) return none;
  const [own, common] = dirs.split(/\r?\n/);
  // The record's folder may be another name for the real one (a link, a Windows 8.3 short name): git answers with the
  // real path for one of the two and relative to the folder for the other.
  const real = (dir: string) => {
    const full = path.resolve(cwd, dir);
    try {
      return fs.realpathSync.native(full);
    } catch {
      return full;
    }
  };
  const worktree = real(own) !== real(common);
  // A branch name never starts with "-": one that does would read as an option.
  if (!branch || branch.startsWith("-")) return { worktree, ahead: null };
  for (const base of ["origin/HEAD", "origin/main", "origin/master", "main", "master"]) {
    const n = await git(cwd, ["rev-list", "--count", `${base}..refs/heads/${branch}`, "--"]);
    if (n !== null) return { worktree, ahead: Number(n) };
  }
  return { worktree, ahead: null };
}

/** The chat's summary page first, then the pages its sessions wrote, newest first. Reads only. */
function chatPages(db: sqlite.DatabaseSync, id: string): ChatPage[] {
  // Page files are stored by real path (canonicalFile): a state folder reached through a link names the same file.
  const summary = canonicalFile(summaryFile(id));
  const rows = db
    .prepare(
      `SELECT a.id, a.file, a.title,
              (SELECT COUNT(*) FROM items i WHERE i.artifact_id = a.id AND i.status IN ('open', 'received', 'held')) AS notes
       FROM artifacts a
       WHERE a.archived_at IS NULL AND (
         a.file = ? OR a.id IN (
           SELECT p.artifact_id FROM page_sessions p
           JOIN agent_sessions s ON s.id = p.agent_session_id
           WHERE p.role = 'author' AND s.harness = 'claude'
             AND s.session_id IN (SELECT session FROM chat_sessions WHERE chat = ?)))
       ORDER BY a.updated_at DESC, a.id`,
    )
    .all(summary, id) as {
    id: string;
    file: string;
    title: string | null;
    notes: number;
  }[];
  const pages = rows.map((r) => ({
    id: r.id,
    title: r.title,
    file: path.basename(r.file),
    summary: path.resolve(r.file) === summary,
    notes: r.notes,
  }));
  return [...pages.filter((p) => p.summary), ...pages.filter((p) => !p.summary)];
}

const said = new Map<string, { stamp: string; words: string | null }>();

/** The subagent's last words, from its own record: kept per file until the file grows. */
function lastWords(record: string): string | null {
  const s = stat(record);
  if (!s) return null;
  const stamp = `${s.size}:${s.mtimeMs}`;
  const kept = said.get(record);
  if (kept?.stamp === stamp) return kept.words;
  const { text } = readTail(record, s.size);
  const turns = parseSession(text, s.mtimeMs, s.mtimeMs, { sidechain: true }).turns;
  const words =
    turns
      .findLast((t) => t.who === "mate" && t.text)
      ?.text.trim()
      .slice(0, MAX_RESULT) ?? null;
  said.set(record, { stamp, words });
  return words;
}

/**
 * A subagent card says `running` from its call alone: the agent's files settle it. The card is matched to its agent
 * by the tool call that started it, so a foreground agent has its link while it runs, and a call whose result never
 * named the agent still finds it. Only its link is set on a card that already has its words.
 */
function settleSubtasks(turns: ChatTurn[], agents: FoundAgent[], now: number): void {
  for (const t of turns)
    for (const c of t.records ?? []) {
      if (c.kind !== "subtask") continue;
      const found = agents.find((a) => a.tool === c.id || (!!c.agent && a.agent.id === c.agent));
      if (!found) continue;
      c.agent = found.agent.id;
      // A foreground agent started by a subagent is done by its result but has no words there: its own record has them.
      if (c.state === "done" && c.result === null && found.record)
        c.result = lastWords(found.record);
      if (c.state !== "running") continue;
      if (found.agent.finished) {
        c.state = "done";
        c.result = found.record ? lastWords(found.record) : null;
      } else if (now - found.agent.updated_at > STALE_MS) c.state = "ended";
    }
}

export async function readChatDetail(
  db: sqlite.DatabaseSync,
  id: string,
  now = Date.now(),
): Promise<ChatDetailResponse | null> {
  const chat = chatState(db, id, now);
  if (!chat) return null;
  const { rows, read, cards } = chat;
  const turns: ChatTurn[] = [];
  let more = false;
  rows.forEach((row, i) => {
    let own = cards.filter((c) => c.session === row.session);
    let text = "";
    const s = read[i] && stat(row.transcript);
    if (s) ({ text } = readTail(row.transcript, s.size));
    if (read[i]?.more) {
      more = true;
      // A card older than what was read belongs to a turn that was left out.
      const { from } = read[i];
      own = own.filter((c) => c.at >= from);
    }
    // The chat's own state says whether its turn runs: a hub chat waiting on a card writes nothing to its record.
    const running = row.session === chat.live && chat.working !== null;
    turns.push(...parseSession(text, read[i]?.mtime ?? 0, now, { cards: own, running }).turns);
  });
  settleSubtasks(turns, agentsOf(rows), now);
  const facts = prFacts(db);
  const urls = new Set(
    [...read.flatMap((r) => r?.facts.prs ?? []), ...cards.map((c) => c.url)]
      .map((u) => prUrl(u))
      .filter((u) => u !== null),
  );
  const costs = read.map((r) => r?.facts.cost).filter((c) => !!c);
  return {
    ...chat.summary,
    ...(await gitFacts(chat.summary.cwd, chat.summary.branch)),
    turns,
    working: chat.working,
    more,
    sessions: rows.map((r) => r.session),
    prs: [...urls].map((u) => cardPr(u, facts)).filter((p) => p !== null),
    pages: chatPages(db, id),
    // As the card itself is read, not as the list shows it: `onePerPr` hides a card another one on its pull request outranks.
    cards: cards.flatMap((c) => getCard(db, c.id) ?? []),
    model: read.findLast((r) => r?.model)?.model ?? null,
    spent: costs.length
      ? costs.reduce((a, c) => ({ usd: a.usd + c.usd, ms: a.ms + c.ms }), { usd: 0, ms: 0 })
      : null,
  };
}

export function readChatAgent(
  db: sqlite.DatabaseSync,
  id: string,
  agent: string,
): ChatAgentResponse | null {
  // Looked up among the chat's own agents: the id asked for never names a path.
  const found = agentsOf(chatSessions(db, id)).find((a) => a.agent.id === agent);
  if (!found) return null;
  const s = found.record ? stat(found.record) : null;
  if (!found.record || !s) return { agent: found.agent, turns: [], more: false };
  const { text, more } = readTail(found.record, s.size);
  const now = Date.now();
  const turns = parseSession(text, s.mtimeMs, now, { sidechain: true }).turns;
  settleSubtasks(turns, agentsOf(chatSessions(db, id)), now);
  return { agent: found.agent, turns, more };
}

/** Pull requests Claude Code saw a chat's sessions work on: the hub reads their state along with the cards'. */
export function chatPrUrls(db: sqlite.DatabaseSync, now = Date.now()): string[] {
  const rows = db.prepare("SELECT transcript FROM chat_sessions ORDER BY seen_at DESC").all() as {
    transcript: string;
  }[];
  return rows.flatMap((r) =>
    (stat(r.transcript)?.mtimeMs ?? 0) > now - PR_FRESH_MS
      ? (readRecord(r.transcript)?.facts.prs ?? [])
      : [],
  );
}

/**
 * Moves when a chat's record or a subagent's grows, or its process ends. What hub.db holds moves the pulse's tick.
 * Asked several times a second, so the files of a chat that has ended are not looked at: only a session that starts
 * again, which its hooks write to hub.db, can change them.
 */
export function chatStamp(db: sqlite.DatabaseSync, now = Date.now()): string {
  const hash = crypto.createHash("sha256");
  const size = (file: string) => {
    const s = stat(file);
    return s ? `${s.size}:${s.mtimeMs}` : "";
  };
  for (const id of chatIds(db)) {
    const rows = chatSessions(db, id);
    const live = liveSession(rows);
    hash.update(`${id} ${live ?? ""}\n`);
    // Just registered, its process may not be found yet.
    if (!live && !rows.some((r) => now - r.seen_at < STALE_MS)) continue;
    for (const row of rows) {
      const s = stat(row.transcript);
      // A session that stops writing mid-work changes state with no file changing (chatState's `working`).
      const fresh = !!s && now - s.mtimeMs < STALE_MS;
      hash.update(`${size(row.transcript)} ${fresh}\n`);
      const dir = agentsDir(row.transcript);
      let names: string[] = [];
      try {
        names = fs.readdirSync(dir).sort();
      } catch {
        // no subagents
      }
      // Whether a subagent's record is still fresh too: its card says stopped once it is not.
      for (const name of names) {
        const file = path.join(dir, name);
        const t = stat(file)?.mtimeMs ?? 0;
        hash.update(`${name} ${size(file)} ${now - t < STALE_MS}\n`);
      }
    }
  }
  return hash.digest("hex").slice(0, 16);
}
