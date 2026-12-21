// The chats the hub starts itself (hub-chat-runner.ts runs them): their rows in hub.db, what the owner allowed in each,
// and the permission card a chat's Claude Code asks through `chat permit`. A hub chat's id is its Claude Code session
// id, so the Chats screen reads it like any other chat (chats-read.ts) from the session's own record.
import type * as sqlite from "node:sqlite";
import { postCard, getCard, markDone } from "./cards.ts";
import { takeAnswer } from "./chats.ts";
import type { HubChatPlace, HubChatSubchats } from "../shared/hub-api.ts";

export interface HubChatRow {
  id: string;
  parent: string | null;
  title: string;
  /** The folder the owner picked. */
  folder: string;
  /** Where the process runs: the folder, or the worktree made from it. */
  cwd: string;
  place: HubChatPlace;
  subchats: HubChatSubchats;
  model: string | null;
  state: "idle" | "working" | "failed";
  /** 1 once the first start began: from then on the process resumes the session. */
  started: number;
  error: string | null;
  created_at: number;
  updated_at: number;
}

export const PLACES: readonly HubChatPlace[] = ["worktree", "folder", "readonly"];
export const SUBCHATS: readonly HubChatSubchats[] = ["agent", "ask"];

export function getHubChat(db: sqlite.DatabaseSync, id: string): HubChatRow | null {
  return (
    (db.prepare("SELECT * FROM hub_chats WHERE id = ?").get(id) as HubChatRow | undefined) ?? null
  );
}

export function hubChatIds(db: sqlite.DatabaseSync): string[] {
  return (db.prepare("SELECT id FROM hub_chats").all() as { id: string }[]).map((r) => r.id);
}

export function addHubChat(
  db: sqlite.DatabaseSync,
  r: Omit<HubChatRow, "state" | "started" | "error" | "created_at" | "updated_at">,
  at = Date.now(),
): void {
  db.prepare(
    `INSERT INTO hub_chats (id, parent, title, folder, cwd, place, subchats, model, state, started, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'idle', 0, ?, ?)`,
  ).run(r.id, r.parent, r.title, r.folder, r.cwd, r.place, r.subchats, r.model, at, at);
}

export type HubChatPatch = Partial<
  Pick<HubChatRow, "state" | "started" | "error" | "subchats" | "title">
>;

export function patchHubChat(
  db: sqlite.DatabaseSync,
  id: string,
  p: HubChatPatch,
  at = Date.now(),
): void {
  const sets: string[] = ["updated_at = ?"];
  const vals: (string | number | null)[] = [at];
  for (const [k, v] of Object.entries(p)) {
    sets.push(`${k} = ?`);
    vals.push(v as string | number | null);
  }
  db.prepare(`UPDATE hub_chats SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
}

/** The subchats of a chat, oldest first. */
export function subchatsOf(db: sqlite.DatabaseSync, id: string): HubChatRow[] {
  return db
    .prepare("SELECT * FROM hub_chats WHERE parent = ? ORDER BY created_at, id")
    .all(id) as unknown as HubChatRow[];
}

/**
 * What a shell command's text can run: false when it holds anything that starts a second command or reads another
 * file or program's output (a separator, a pipe, a redirect, a substitution, a line break), outside single quotes.
 */
function isSimpleCommand(command: string): boolean {
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      continue;
    }
    if (c === "\\") return false;
    if (c === "$" || c === "`" || c === "\n" || c === "\r") return false;
    if (quote === '"') {
      if (c === '"') quote = null;
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    // An unquoted # starts a comment up to the line break, so an apostrophe in it would hide a later command.
    else if (c === "#" && (i === 0 || /\s/.test(command[i - 1]))) return false;
    else if (";&|<>(){}".includes(c)) return false;
  }
  return quote === null;
}

/**
 * What "Allow in this chat" covers: a tool by its name, and a simple Bash command by its first word, so allowing `git`
 * does not allow `curl`. A command that is more than one command, and any PowerShell, has no key: each is asked again.
 */
export function permitKey(tool: string, input: unknown): string | null {
  if (tool === "PowerShell") return null;
  if (tool !== "Bash") return tool;
  const command = (input as { command?: unknown } | null)?.command;
  if (typeof command !== "string" || !isSimpleCommand(command)) return null;
  const first = command.trim().split(/\s+/)[0];
  // `CI=1 npm test` runs npm with a changed environment; the word to remember is not the first one.
  if (first?.includes("=")) return null;
  return first ? `Bash:${first}` : null;
}

/** Keep words sent to a chat until its turn ends: a server stop before then sends them again. */
export function keepWords(db: sqlite.DatabaseSync, chat: string, text: string, at: number): void {
  db.prepare("INSERT INTO hub_chat_words (chat, text, at) VALUES (?, ?, ?)").run(chat, text, at);
}

export interface KeptWords {
  text: string;
  at: number;
}

export function keptWords(db: sqlite.DatabaseSync, chat: string): KeptWords[] {
  return db
    .prepare("SELECT text, at FROM hub_chat_words WHERE chat = ? ORDER BY seq")
    .all(chat) as unknown as KeptWords[];
}

/**
 * Whether Claude Code's record holds these words as a message the owner sent. Only the rows written after the words
 * were sent count, and only rows of the owner's own: the record also holds system prompts and skill lists, which
 * contain short words such as "ok" that nobody sent. The words must make a whole line of the row.
 */
export function savedInRecord(record: Buffer, words: KeptWords): boolean {
  for (const line of record.subarray(words.at).toString("utf8").split("\n")) {
    let row: { type?: string; isMeta?: boolean; message?: { content?: unknown } };
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (row.type !== "user" || row.isMeta) continue;
    const c = row.message?.content;
    // Messages sent close together may be saved as one row of several blocks, or as lines of one text.
    const text = Array.isArray(c)
      ? c
          .map((b: { type?: string; text?: string }) => (b.type === "text" ? (b.text ?? "") : ""))
          .join("\n")
      : typeof c === "string"
        ? c
        : "";
    if (`\n${text}\n`.includes(`\n${words.text}\n`)) return true;
    // A slash command is saved as its tags, not as the words typed. Plain text compare: the words may hold
    // characters a pattern would read as syntax ("/c++ build").
    const m = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(words.text);
    if (m) {
      const named =
        text.includes(`<command-name>/${m[1]}</command-name>`) ||
        text.includes(`<command-name>${m[1]}</command-name>`);
      if (named && (!m[2] || text.includes(`<command-args>${m[2]}</command-args>`))) return true;
    }
  }
  return false;
}

export function dropWords(db: sqlite.DatabaseSync, chat: string): void {
  db.prepare("DELETE FROM hub_chat_words WHERE chat = ?").run(chat);
}

export function isAllowedIn(db: sqlite.DatabaseSync, chat: string, key: string): boolean {
  return !!db.prepare("SELECT 1 FROM hub_chat_allow WHERE chat = ? AND tool = ?").get(chat, key);
}

export function allowIn(db: sqlite.DatabaseSync, chat: string, key: string): void {
  db.prepare("INSERT OR IGNORE INTO hub_chat_allow (chat, tool) VALUES (?, ?)").run(chat, key);
}

export const ALLOW_ONCE = "Allow once";
export const ALLOW_CHAT = "Allow in this chat";
export const DENY = "Deny";

/** What a permission-prompt tool answers Claude Code with. */
export type Verdict =
  | { behavior: "allow"; updatedInput: Record<string, unknown> }
  | { behavior: "deny"; message: string };

export interface PermitAsk {
  tool_name: string;
  input: Record<string, unknown>;
  tool_use_id?: string;
}

const MAX_SHOWN = 20_000;

/** The call as the card shows it: a command whole, otherwise every argument, with a note when the end is cut. */
function shown(input: Record<string, unknown>): string {
  const text = typeof input.command === "string" ? input.command : JSON.stringify(input, null, 2);
  return text.length > MAX_SHOWN
    ? `${text.slice(0, MAX_SHOWN)}\n… ${text.length - MAX_SHOWN} more characters are not shown`
    : text;
}

/** Close the chat's permission cards: the call each one asks about is over, so nothing it decides is left. */
export function closePermits(db: sqlite.DatabaseSync, chat: string): void {
  db.prepare(
    "UPDATE cards SET state = 'done' WHERE source = 'agent' AND state = 'open' AND session = ? AND task_key LIKE 'permit-%'",
  ).run(chat);
}

/** How long a card waits for the owner before the call is refused (never allowed). */
export const PERMIT_WAIT_MS = 60 * 60_000;

/**
 * Ask the owner whether the chat's Claude Code may make this call, as a card in that chat, and wait for the answer.
 * A call already allowed in the chat goes through with no card; no answer in time, a decline or words alone refuse it.
 */
export async function permit(
  db: sqlite.DatabaseSync,
  chat: string,
  ask: PermitAsk,
  o: { waitMs?: number; pollMs?: number; now?: () => number } = {},
): Promise<Verdict> {
  const key = permitKey(ask.tool_name, ask.input);
  if (key && isAllowedIn(db, chat, key)) return { behavior: "allow", updatedInput: ask.input };
  const where = !key
    ? ""
    : key.includes(":")
      ? `every ${key.split(":")[1]} command`
      : `every ${key} call`;
  const { id } = postCard(db, {
    session: chat,
    title: `Claude wants to use ${ask.tool_name}`,
    kind: "decision",
    task: `permit-${ask.tool_use_id ?? Date.now()}`,
    text: `${shown(ask.input)}\n\nAllow once lets this call run. ${key ? `${ALLOW_CHAT} lets ${where} run for the rest of this chat. ` : "This call is asked again each time. "}${DENY} tells Claude no.`,
    actions: key
      ? [{ label: ALLOW_ONCE }, { label: ALLOW_CHAT }, { label: DENY }]
      : [{ label: ALLOW_ONCE }, { label: DENY }],
    priority: 1,
  });
  const now = o.now ?? Date.now;
  const until = now() + (o.waitMs ?? PERMIT_WAIT_MS);
  for (;;) {
    const c = getCard(db, id);
    if (!c) return { behavior: "deny", message: "The card was removed." };
    const a = c.answer;
    if (a) {
      takeAnswer(db, id, a.sent_at);
      markDone(db, id);
      if (a.declined || a.action === DENY || !a.action)
        return {
          behavior: "deny",
          message: a.reply ? `The owner said no: ${a.reply}` : "The owner did not allow this call.",
        };
      if (a.action === ALLOW_CHAT && key) allowIn(db, chat, key);
      if (a.action === ALLOW_ONCE || a.action === ALLOW_CHAT)
        return { behavior: "allow", updatedInput: ask.input };
      return { behavior: "deny", message: "The owner did not allow this call." };
    }
    if (now() >= until) {
      markDone(db, id);
      return { behavior: "deny", message: "The owner did not answer in time." };
    }
    await new Promise((r) => setTimeout(r, o.pollMs ?? 500));
  }
}
