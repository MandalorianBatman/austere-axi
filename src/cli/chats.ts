// The agent chat behind a page: its title, the folder it started in and the command that opens it again, read from the
// agent's own transcript file. For the owner only: nothing here may reach a reviewer, `export` or a printed link.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type * as sqlite from "node:sqlite";
import type { ChatSummary } from "../shared/hub-api.ts";
import type { AgentSessionRow } from "./agent-sessions.ts";
import { SESSION_ID } from "./caller.ts";
import type { Caller, CallerHarness } from "./caller.ts";
import { fileByChat } from "./projects.ts";

const AGENTS: Record<CallerHarness, string> = {
  omp: "omp",
  copilot: "Copilot CLI",
  opencode: "OpenCode",
  dsh: "dsh",
  claude: "Claude Code",
  codex: "Codex",
};

const isFile = (file: string): boolean =>
  fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;

/** Where the agent keeps this chat, when it does not say so itself (omp does). Undefined when there is no such file, or for an agent whose files we do not read. */
export function findChatFile(
  { harness, sessionId }: Pick<Caller, "harness" | "sessionId">,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  try {
    if (harness === "claude") {
      const dir = path.join(
        env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"),
        "projects",
      );
      return fs
        .readdirSync(dir)
        .map((d) => path.join(dir, d, `${sessionId}.jsonl`))
        .find(isFile);
    }
    if (harness === "codex") {
      const dir = path.join(env.CODEX_HOME || path.join(os.homedir(), ".codex"), "sessions");
      const name = fs
        .readdirSync(dir, { recursive: true, encoding: "utf8" })
        .find((f) => f.endsWith(`-${sessionId}.jsonl`));
      return name && path.join(dir, name);
    }
  } catch {
    // No such folder: the agent kept nothing here.
  }
  return undefined;
}

/** What a transcript says of its chat. */
interface ChatFile {
  title?: string;
  /** The first message, when it can name a chat without a title: see `asName`. */
  prompt?: string;
  /** When the chat started. */
  started?: number;
  /** The folder the chat started in. */
  cwd?: string;
}

// Transcripts grow to hundreds of MB: only the ends are read. The start holds the folder and the first message; Claude Code
// writes its title again every few messages, so the end holds the newest.
const END_BYTES = 128 * 1024;

function readAt(fd: number, from: number, length: number): string {
  const buf = Buffer.alloc(length);
  return buf.toString("utf8", 0, fs.readSync(fd, buf, 0, length, from));
}

/** Text from a transcript as one short line; undefined when nothing is left. */
function oneLine(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  // oxlint-disable-next-line no-control-regex
  const line = v.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
  return line.length > 100 ? `${line.slice(0, 99).trimEnd()}…` : line || undefined;
}

/** A first message as the chat's name: only when all of it is one short line. A longer one is mostly a program's, the same for every chat. */
function asName(message: string | undefined): string | undefined {
  return message && message.length <= 80 && !/[\r\n]|^<command-/.test(message)
    ? oneLine(message)
    : undefined;
}

type Entry = Record<string, unknown>;
const obj = (v: unknown): Entry => (v && typeof v === "object" ? (v as Entry) : {});

/** The whole JSON lines of a piece of a transcript; the ones cut at its ends do not parse and are left out. */
function entries(text: string): Entry[] {
  return text.split("\n").flatMap((l) => {
    try {
      return l.startsWith("{") ? [obj(JSON.parse(l))] : [];
    } catch {
      return [];
    }
  });
}

/** What the user typed in a message entry of any of the three formats, whole; undefined for anything else. */
function typed(e: Entry): string | undefined {
  const message = obj(e.message);
  if (e.type === "event_msg" && obj(e.payload).type === "user_message")
    return whole([obj(e.payload).message]);
  if (e.isMeta || message.role !== "user") return undefined;
  return whole(
    Array.isArray(message.content) ? message.content.map((c) => obj(c).text) : [message.content],
  );
}

/** What a harness puts before the user's own words. A slash command is the user's, but /clear only starts the chat. */
const TAG =
  "(?:system-reminder|local-command-[a-z]+|bash-[a-z]+|environment_context|user_instructions|ide_[a-z_]+|task-notification)";
const WRAPPED = new RegExp(`^(?:<(${TAG})\\b[^>]*>[^]*?</\\1>\\s*)+`);
const HARNESS = new RegExp(
  `^<${TAG}\\b|^(?:<command-message>[^<]*</command-message>\\s*)?<command-name>/clear<`,
);

/** A message's texts together, without the harness's. */
function whole(texts: unknown[]): string | undefined {
  const own = texts.flatMap((t) => (typeof t === "string" ? [t.trim().replace(WRAPPED, "")] : []));
  return own.filter((t) => t && !HARNESS.test(t)).join("\n") || undefined;
}

const cache = new Map<string, { stamp: string; chat: ChatFile }>();

/** What the transcript says now; null when it is gone. */
function readChatFile(harness: CallerHarness, sessionId: string, file: string): ChatFile | null {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    const stamp = `${st.mtimeMs}:${st.size}`;
    const known = cache.get(file);
    // Codex keeps its titles in a file of their own, which this stamp says nothing about.
    const named = (chat: ChatFile): ChatFile =>
      harness === "codex" ? { ...chat, title: oneLine(codexTitle(file, sessionId)) } : chat;
    if (known?.stamp === stamp) return named(known.chat);
    const fd = fs.openSync(file, "r");
    let head: Entry[];
    let tail: Entry[];
    try {
      head = entries(readAt(fd, 0, Math.min(st.size, END_BYTES)));
      tail = st.size > END_BYTES ? entries(readAt(fd, st.size - END_BYTES, END_BYTES)) : head;
    } finally {
      fs.closeSync(fd);
    }
    const chat: ChatFile = {
      prompt: asName(head.map(typed).find(Boolean)),
      started: head
        .map((e) => Date.parse(String(e.timestamp ?? obj(e.payload).timestamp)))
        .find(Number.isFinite),
      cwd: head
        .map((e) => e.cwd ?? obj(e.payload).cwd)
        .find((v): v is string => typeof v === "string" && path.isAbsolute(v)),
      title: oneLine(
        harness === "claude"
          ? tail.map((e) => e.customTitle || e.aiTitle).findLast(Boolean)
          : head[0]?.title,
      ),
    };
    cache.set(file, { stamp, chat });
    return named(chat);
  } catch {
    return null;
  }
}

/** Codex keeps its titles in one index beside `sessions/`; the last line for a chat is its newest title. */
function codexTitle(file: string, sessionId: string): unknown {
  const at = file.lastIndexOf(`${path.sep}sessions${path.sep}`);
  try {
    const index = fs.readFileSync(path.join(file.slice(0, at), "session_index.jsonl"), "utf8");
    return entries(index).findLast((e) => e.id === sessionId)?.thread_name;
  } catch {
    return undefined;
  }
}

/** Save what the transcript says of a chat, so it keeps its name when the file is gone. A saved title is never emptied. */
export function saveChat(db: sqlite.DatabaseSync, row: AgentSessionRow): void {
  const file =
    row.session_file ?? findChatFile({ harness: row.harness, sessionId: row.session_id });
  const chat = file && readChatFile(row.harness, row.session_id, file);
  if (!chat) return;
  db.prepare(
    `UPDATE agent_sessions SET session_file = ?, start_cwd = COALESCE(?, start_cwd),
       started_at = COALESCE(?, started_at), title = COALESCE(?, title, ?) WHERE id = ?`,
  ).run(
    file,
    chat.cwd ?? null,
    chat.started ?? null,
    chat.title ?? null,
    chat.prompt ?? null,
    row.id,
  );
}

/** Save every chat that wrote a page: those from before titles were saved, and titles changed since. Then the projects of pages from before that was noted. */
export function saveChats(db: sqlite.DatabaseSync): void {
  for (const row of db
    .prepare(
      "SELECT * FROM agent_sessions WHERE id IN (SELECT agent_session_id FROM page_sessions WHERE role <> 'listener')",
    )
    .all() as unknown as AgentSessionRow[])
    saveChat(db, row);
  for (const a of db.prepare("SELECT id FROM artifacts WHERE chat_project_id IS NULL").all())
    fileByChat(db, String(a.id));
}

/**
 * The command that opens a chat again from any folder, as one line for the user's shell; undefined when it cannot be
 * built safely (an id or path no agent makes) or the agent has none we know. Without `cwd`, its starting folder, Claude
 * Code has none: it finds a chat only from there.
 */
export function resumeCommand(
  {
    harness,
    sessionId,
    file,
    cwd,
  }: { harness: CallerHarness; sessionId: string; file: string; cwd?: string },
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const paths = platform === "win32" ? path.win32 : path.posix;
  // oxlint-disable-next-line no-control-regex
  const plain = (p: string): boolean => paths.isAbsolute(p) && !/[\u0000-\u001f\u007f]/.test(p);
  if (!SESSION_ID.test(sessionId) || !plain(file) || (cwd !== undefined && !plain(cwd)))
    return undefined;
  // Single quotes, with what still means something inside them taken care of: a quote; a backslash in fish; in PowerShell
  // the curly quotes, which it reads as straight ones.
  const q = (s: string): string =>
    platform === "win32"
      ? `'${s.replace(/['\u2018-\u201b]/g, "$&$&")}'`
      : `'${s.replace(/['\\]/g, "'\\$&'")}'`;
  const run =
    harness === "claude"
      ? `claude --resume ${sessionId}`
      : harness === "codex"
        ? `codex resume ${sessionId}`
        : harness === "omp"
          ? `omp --resume=${q(file)}`
          : undefined;
  if (cwd === undefined) return harness === "claude" ? undefined : run;
  if (!run) return undefined;
  return platform === "win32"
    ? `Set-Location -LiteralPath ${q(cwd)}; ${run}`
    : `cd ${q(cwd)} && ${run}`;
}

/** A chat as the owner sees it. The command is there only while the chat's file is. */
export function describeChat(row: AgentSessionRow): ChatSummary {
  const live = row.session_file
    ? readChatFile(row.harness, row.session_id, row.session_file)
    : null;
  const start = live?.cwd ?? row.start_cwd ?? undefined;
  const folder = start ?? row.cwd;
  return {
    id: row.id,
    agent: AGENTS[row.harness] ?? row.harness,
    title: live?.title ?? row.title ?? live?.prompt ?? null,
    // Without its file: when it first worked on a page.
    started_at: live?.started ?? row.started_at ?? row.first_seen,
    folder: folder ? path.basename(folder) || folder : null,
    resume:
      live && row.session_file
        ? resumeCommand({
            harness: row.harness,
            sessionId: row.session_id,
            file: row.session_file,
            cwd: start && fs.existsSync(start) ? start : undefined,
          })
        : undefined,
  };
}

/**
 * SQL: the `agent_sessions.id` of the chat that last wrote artifact `a`: who signed its newest signed version, else who last
 * opened or patched it. A chat that only ran `check` on it (0.46.0 and older let that sign) did not write it.
 */
export const LAST_CHAT = `COALESCE(
  (SELECT r.agent_session_id FROM revisions r JOIN page_sessions w
     ON w.artifact_id = r.artifact_id AND w.agent_session_id = r.agent_session_id AND w.role <> 'listener'
   WHERE r.artifact_id = a.id ORDER BY r.rev DESC LIMIT 1),
  (SELECT agent_session_id FROM page_sessions WHERE artifact_id = a.id AND role <> 'listener' ORDER BY at DESC LIMIT 1))`;

/** SQL: the `agent_sessions.id` of the chat that made artifact `a`. */
export const FIRST_CHAT =
  "(SELECT agent_session_id FROM page_sessions WHERE artifact_id = a.id AND role = 'author' ORDER BY at LIMIT 1)";

/** The chat that last wrote a page, and the one that made it when that was another. */
export function pageChats(
  db: sqlite.DatabaseSync,
  artifactId: string,
): { chat: ChatSummary | null; madeBy?: ChatSummary } {
  const get = (id: string): AgentSessionRow | undefined =>
    db
      .prepare(`SELECT s.* FROM artifacts a JOIN agent_sessions s ON s.id = ${id} WHERE a.id = ?`)
      .get(artifactId) as unknown as AgentSessionRow | undefined;
  const last = get(LAST_CHAT);
  const first = get(FIRST_CHAT);
  return {
    chat: last ? describeChat(last) : null,
    madeBy: first && first.id !== last?.id ? describeChat(first) : undefined,
  };
}
