// The Claude Code plugin's Stop hook (`chat hook stop`) and the server's side of it. A chat is a top-level Claude
// Code session and those a `/clear` continued it in; its summary page lives in <state dir>/chats/<chat id>/, the first
// session's id. The hook asks the running server whether
// the chat changed since its last stop, and only then holds the turn once so the agent patches the page.
// What it remembers is files beside the page, never hub.db, so a stop moves no hub pulse.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type * as sqlite from "node:sqlite";
import { CDN_RUNTIME_URL } from "./artifact.ts";
import { chatOf } from "./chats.ts";
import { request, serverIfRunning } from "./client.ts";
import { stateDir } from "./paths.ts";
import { programFile } from "./programs.ts";

/** The whole hook's time, from its start: past it the turn ends. */
const HOOK_MS = 2000;

/** git's share of it, which leaves the server the rest. */
const GIT_MS = 1200;

/** A Claude Code session id, and so a folder name: no separators and no leading dot. */
const CHAT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export const isChatId = (v: unknown): v is string => typeof v === "string" && CHAT_ID.test(v);

const chatDir = (chat: string) => path.join(stateDir(), "chats", chat);
export const summaryFile = (chat: string) => path.join(chatDir(chat), "summary.html");
/** The ids of the cards the chat posted or patched, one a line. */
const cardsFile = (chat: string) => path.join(chatDir(chat), ".cards");
// Both are dot files: the artifact routes never serve one as the page's sibling.
const markerFile = (chat: string) => path.join(chatDir(chat), ".stop.json");

function readText(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** Remember that the Claude Code session running this command wrote card `id`. */
export function noteChatCard(
  db: sqlite.DatabaseSync,
  id: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const session = env.CLAUDE_CODE_SESSION_ID;
  // An attached run is no chat of the owner's.
  if (!isChatId(session) || env.AUSTERE_AXI_RUN_ID) return;
  try {
    const chat = chatOf(db, session) ?? session;
    fs.mkdirSync(chatDir(chat), { recursive: true, mode: 0o700 });
    fs.appendFileSync(cardsFile(chat), `${id}\n`, { mode: 0o600 });
  } catch (err) {
    // The card is already posted: failing the command now would make the agent post it again.
    process.stderr.write(`card ${id} not counted for the chat summary: ${String(err)}\n`);
  }
}

// ── the folder's git state ──

/** Run git in `cwd`, feeding its output to `sink`; its exit code. Rejects when git cannot run or `signal` fires. */
function git(
  cwd: string,
  args: string[],
  signal: AbortSignal,
  sink: (chunk: Buffer) => void,
): Promise<number | null> {
  const file = programFile("git");
  if (!file) return Promise.reject(new Error("git is not on PATH"));
  return new Promise((resolve, reject) => {
    // fsmonitor and external diff drivers are commands a repository's config names: a hook runs none of them. Optional
    // locks would make this read collide with the agent's own git commands.
    const child = spawn(file, ["-c", "core.fsmonitor=false", "--no-optional-locks", ...args], {
      cwd,
      signal,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    child.stdout.on("data", sink);
    child.on("error", reject);
    child.on("close", resolve);
  });
}

async function gitText(cwd: string, args: string[], signal: AbortSignal) {
  const chunks: Buffer[] = [];
  const code = await git(cwd, args, signal, (c) => chunks.push(c));
  return { code, text: Buffer.concat(chunks).toString("utf8") };
}

/**
 * The pathspec that leaves the state dir out of the repository at `root`, when it is inside it. The server writes
 * there on every stop, so counted as the folder's own it would make every turn a changed one.
 */
function withoutStateDir(root: string): string[] {
  // Real paths: git names the repository by one, and a temp or home folder is often reached by a link or a short name.
  const rel = path.relative(fs.realpathSync.native(root), fs.realpathSync.native(stateDir()));
  if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return [];
  return ["--", `:(top,exclude,literal)${rel.split(path.sep).join("/")}`];
}

/**
 * A digest of HEAD, the status and the diff of the repository holding `cwd`; null when no repository does, and
 * undefined when git could not say (missing, or too slow): that is no news, not a change. An untracked file is in
 * neither the status's text nor the diff once listed, so its size and time are read too.
 */
export async function gitFingerprint(
  cwd: string,
  signal: AbortSignal,
): Promise<string | null | undefined> {
  try {
    const top = await gitText(cwd, ["rev-parse", "--show-toplevel"], signal);
    if (top.code !== 0) return null;
    const root = top.text.trim();
    const head = await gitText(root, ["rev-parse", "--verify", "-q", "HEAD"], signal);
    const paths = withoutStateDir(root);
    const diff = ["diff", "--no-ext-diff", "--no-textconv"];
    // Before the first commit there is no HEAD to diff against: the index and the working tree apart.
    const diffs = head.code === 0 ? [[...diff, "HEAD"]] : [[...diff, "--cached"], diff];
    // Together: the hook's time is short, and each git is a process to start.
    const [status, ...changes] = await Promise.all([
      gitText(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all", ...paths], signal),
      ...diffs.map(async (args) => {
        const hash = crypto.createHash("sha256");
        const code = await git(root, [...args, ...paths], signal, (c) => hash.update(c));
        return { code, digest: hash.digest("hex") };
      }),
    ]);
    if (status.code !== 0 || changes.some((c) => c.code !== 0)) return undefined;
    const hash = crypto.createHash("sha256").update(`${root}\0${head.text}\0${status.text}\0`);
    for (const c of changes) hash.update(c.digest);
    for (const entry of status.text.split("\0")) {
      if (!entry.startsWith("?? ")) continue;
      signal.throwIfAborted();
      const st = fs.statSync(path.join(root, entry.slice(3)), { throwIfNoEntry: false });
      hash.update(`${entry}\0${st?.size}\0${st?.mtimeMs}\0`);
    }
    return hash.digest("hex");
  } catch {
    return undefined;
  }
}

// ── the server's side ──

interface Marker {
  git?: string | null;
  cards: string;
}

/** What the chat's cards say: a post, a patch or an answer changes it; being seen or marked done does not. */
function cardsDigest(db: sqlite.DatabaseSync, chat: string): string {
  const noted = readText(cardsFile(chat)).split("\n").filter(Boolean);
  const ids = [...new Set(noted)].sort();
  const read = db.prepare("SELECT title, body, text, actions, answer FROM cards WHERE id = ?");
  // One line per post or patch: a repost that changes only what is not read below still counts.
  const hash = crypto.createHash("sha256").update(`${noted.length}\0`);
  for (const id of ids) hash.update(JSON.stringify([id, read.get(id) ?? null]));
  return hash.digest("hex");
}

const SECTIONS = ["goal", "decided", "open", "next"] as const;
const HEADINGS = ["Goal", "Decided", "Open", "Next"];

/** The page before the agent writes it: the headings, and the four sections still to come. */
function skeleton(chat: string): string {
  const root = SECTIONS.flatMap((s) => [`${s}Head`, s]).join(", ");
  const heads = SECTIONS.map((s, i) => `${s}Head = TextContent("${HEADINGS[i]}", "small-heavy")`);
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Chat summary ${chat.slice(0, 8)}</title>
<script src="${CDN_RUNTIME_URL}"></script></head>
<body><script type="text/openui">
root = Stack([${root}], "column", "s")
${heads.join("\n")}
</script></body></html>
`;
}

/** `file` as one word of a shell command. Forward slashes on Windows, where every shell reads them. */
function shellPath(file: string): string {
  const p = process.platform === "win32" ? file.replaceAll("\\", "/") : file;
  // Double quotes are the form PowerShell and sh both read; only a name they would expand needs sh's single quotes.
  return /[$`"\\]/.test(p) ? `'${p.replaceAll("'", "'\\''")}'` : `"${p}"`;
}

/** What the held turn is told. */
function instruction(file: string, written: boolean): string {
  const page = shellPath(file);
  const names = SECTIONS.join(", ");
  return written
    ? `This chat changed since its summary page was last brought up to date. Patch only the statements (${names}) that are now wrong: \`austere-axi patch ${page}\` with them on stdin. Do not rewrite or re-read the file; \`austere-axi show ${page} ${SECTIONS.join(" ")}\` prints them if you no longer know what they say. If all four still hold, end without patching. Do not poll.`
    : `Before you end this turn, write this chat's summary page. Run \`austere-axi open ${page} --draft --no-open\`, then \`austere-axi patch ${page}\` with four statements on stdin: ${names}, each MarkDownRenderer("..."). They say the chat's goal, what was decided, what is open and what comes next, in a few short lines each: the page is read in a column 320 px wide. Change nothing else in the file. Do not poll.`;
}

/**
 * Whether the chat changed since its last stop, and what to tell its agent when it did. `live` is asked before
 * anything is remembered: a hook that stopped waiting never hears the answer, so the change must stay news.
 */
export function chatStop(
  db: sqlite.DatabaseSync,
  chat: string,
  fingerprint: string | null | undefined,
  live: () => boolean,
): { ask: string | null } {
  let before: Marker | null = null;
  try {
    before = JSON.parse(readText(markerFile(chat))) as Marker;
  } catch {
    // no stop yet, or a torn write: the chat counts as new
  }
  const cards = cardsDigest(db, chat);
  const changed =
    !before ||
    before.cards !== cards ||
    (fingerprint !== undefined && before.git !== undefined && before.git !== fingerprint);
  if (!live()) return { ask: null };
  fs.mkdirSync(chatDir(chat), { recursive: true, mode: 0o700 });
  const file = summaryFile(chat);
  // The page before the marker: a write that fails leaves the change news for the next stop.
  if (changed && !fs.existsSync(file)) fs.writeFileSync(file, skeleton(chat), { mode: 0o600 });
  const marker: Marker = { git: fingerprint === undefined ? before?.git : fingerprint, cards };
  fs.writeFileSync(markerFile(chat), JSON.stringify(marker), { mode: 0o600 });
  if (!changed) return { ask: null };
  const text = readText(file);
  const written = SECTIONS.every((s) => new RegExp(`^${s}\\s*=`, "m").test(text));
  return { ask: instruction(file, written) };
}

// ── the hook's side ──

/** What Claude Code writes to a Stop hook's stdin; only these are read. */
interface StopInput {
  session_id?: unknown;
  cwd?: unknown;
  stop_hook_active?: unknown;
  /** Set when a subagent stops. */
  agent_id?: unknown;
}

function readInput(): Promise<StopInput> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on("data", (c: Buffer) => chunks.push(c));
    process.stdin.on("error", reject);
    process.stdin.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as StopInput);
      } catch (err) {
        reject(err as Error);
      }
    });
  });
}

/**
 * `chat hook stop`. Exit 2 would hold the turn, so every way out here is exit 0 (or the CLI's 1): silence lets the
 * turn end, and one `decision: block` holds it once.
 */
export async function stopHook(): Promise<void> {
  setTimeout(() => process.exit(0), HOOK_MS).unref();
  const input = await readInput();
  // The turn this hook already held is ending: never hold it twice.
  if (input.stop_hook_active || input.agent_id || process.env.AUSTERE_AXI_RUN_ID) return;
  const chat = input.session_id;
  if (!isChatId(chat) || !(await serverIfRunning())) return;
  const fingerprint =
    typeof input.cwd === "string"
      ? await gitFingerprint(input.cwd, AbortSignal.timeout(GIT_MS))
      : undefined;
  const r = await request<{ ask?: string | null }>(
    "POST",
    "/api/chat/stop",
    { chat, git: fingerprint },
    { timeoutMs: HOOK_MS },
  );
  if (r.status === 200 && r.data.ask)
    process.stdout.write(`${JSON.stringify({ decision: "block", reason: r.data.ask })}\n`);
}
