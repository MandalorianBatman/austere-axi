// Runs the hub's own chats: one Claude Code process per open chat (`claude -p` with stream-json in and out), started
// through the adapter and the dispatcher's spawn and kill code, and resumed with `--resume`. The owner's words go in as
// turns; thinking, text and tool calls come out as partial messages and are kept in memory only (`live`), because
// Claude Code writes the finished messages to the session's own record, which the Chats screen reads. An idle chat
// releases its process, and the next words start it again. Nothing here bypasses a permission: asks leave through
// `--permission-prompt-tool` as cards (hub-chats.ts).
import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type * as sqlite from "node:sqlite";
import { chatHookSettings, chatMcpConfig, claudeChatArgs } from "./adapters/claude.ts";
import { findOnPath, spawnSpec } from "./adapters/index.ts";
import { postCard } from "./cards.ts";
import { registerChatSession } from "./chats.ts";
import { runningHubChats } from "./chats-read.ts";
import { groupAlive, killTree, runEnv, withCliShim } from "./dispatch.ts";
import {
  addHubChat,
  closePermits,
  dropWords,
  getHubChat,
  PLACES,
  keepWords,
  keptWords,
  savedInRecord,
  patchHubChat,
  SUBCHATS,
  type HubChatRow,
} from "./hub-chats.ts";
import { CLI_ENTRY, stateDir } from "./paths.ts";
import { programFile } from "./programs.ts";
import type {
  ChatLiveResponse,
  HubChatPlace,
  HubChatSubchats,
  NewChatRequest,
} from "../shared/hub-api.ts";

const exec = promisify(execFile);

/** A chat with nothing to do releases its process after this long; the next words resume it. */
export const IDLE_MS = 10 * 60_000;
/** A turn that ignores the interrupt is ended by killing the process: the chat resumes on the next words. */
const STOP_MS = 4000;
const MAX_TITLE = 80;
const MAX_REPORT = 4000;
const MAX_ERR = 600;
/** What a chat is told when the server stopped while it worked. */
const CUT_OFF =
  "The hub restarted while you were working, so your last turn was cut off. Carry on from where you stopped.";

/** What the API answers a refused request with: the words and a status (the request's mistake by default, a missing chat, or a failure here). */
export class ChatError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "ChatError";
    this.status = status;
  }
}

interface Live {
  child: ChildProcess;
  working: boolean;
  /** What the turn in progress ended with, kept until Claude Code says it is idle: the answer or the error. */
  last: { text: string; error: string | null } | null;
  thinking: string;
  text: string;
  tool: string | null;
  idle?: NodeJS.Timeout;
  stopping?: NodeJS.Timeout;
  /** Ended on purpose (released, stopped, or the server closing): its exit is no failure. */
  released: boolean;
  err: string;
  /** The last thing the agent said in the turn before a Stop hook sent it on to write its summary page. */
  said: string;
  /** The Stop hook held the turn: what is said now is the summary page's, not the turn's answer. */
  inHook: boolean;
  /** Output not yet ended by a newline. */
  rest: string;
}

export interface RunnerOptions {
  db: sqlite.DatabaseSync;
  /** Called after anything the screen shows changed (the pulse follows it). */
  changed: () => void;
  idleMs?: number;
  /** The Claude Code binary; the default is `claude` on PATH. */
  bin?: string;
  env?: NodeJS.ProcessEnv;
  /** The server's port, for the hooks' and cards' austere-axi commands. */
  port: number;
}

/** The record's folder name for a working folder: Claude Code writes every non-alphanumeric character as "-". */
export function recordDir(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, "-");
}

function claudeHome(env: NodeJS.ProcessEnv): string {
  return env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
}

async function git(cwd: string, args: string[]): Promise<string> {
  const program = programFile("git");
  if (!program) throw new ChatError("git is not on PATH, so a worktree cannot be made", 500);
  try {
    return (await exec(program, ["-C", cwd, ...args], { windowsHide: true, timeout: 30_000 }))
      .stdout;
  } catch (err) {
    const e = err as { stderr?: string; message: string };
    throw new ChatError(
      `git ${args[0]} failed: ${(e.stderr || e.message).trim().slice(0, MAX_ERR)}`,
    );
  }
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export class ChatRunner {
  readonly o: RunnerOptions;
  private live = new Map<string, Live>();
  /** Moves with anything the screen shows that hub.db or a record file does not hold. */
  rev = 0;
  private closed = false;
  /** Processes released but not yet exited: a shutdown waits for them too. */
  private ending = new Set<ChildProcess>();

  constructor(o: RunnerOptions) {
    this.o = o;
    // A server that stopped took its processes along. The tool calls they were waiting on are gone with them, so
    // those chats' permission cards close; the chats stay marked working until `resumeCut` starts them again.
    for (const { id } of o.db.prepare("SELECT id FROM hub_chats WHERE state = 'working'").all() as {
      id: string;
    }[])
      closePermits(o.db, id);
  }

  /** Whether any chat is mid-turn, which keeps the server up. */
  busy(): boolean {
    return [...this.live.values()].some((l) => l.working);
  }

  /** Start again each chat a server stop cut off mid-turn, with its session resumed. */
  resumeCut(): void {
    for (const row of this.o.db
      .prepare("SELECT * FROM hub_chats WHERE state = 'working'")
      .all() as unknown as HubChatRow[]) {
      if (this.live.has(row.id)) continue;
      try {
        // Words Claude Code had not yet saved are sent again; if it had saved them all, it is told to carry on.
        const has = fs.existsSync(this.transcript(row));
        const record = has ? fs.readFileSync(this.transcript(row)) : Buffer.alloc(0);
        const kept = keptWords(this.o.db, row.id);
        const unsaved = kept.filter((w) => !savedInRecord(record, w)).map((w) => w.text);
        dropWords(this.o.db, row.id);
        // The turn Claude Code did receive was cut off: it is told so before the words it never got.
        const again =
          unsaved.length && unsaved.length < kept.length
            ? [CUT_OFF, ...unsaved]
            : unsaved.length
              ? unsaved
              : has
                ? [CUT_OFF]
                : [];
        if (!again.length) {
          patchHubChat(this.o.db, row.id, { state: "idle" });
          continue;
        }
        let sent = 0;
        (async () => {
          for (const words of again) {
            await this.send(row.id, words);
            sent++;
          }
        })().catch((err: Error) => {
          // Claude Code would not start: the words it never got stay kept, and the owner's next send gives them first.
          for (const words of again.slice(sent))
            if (words !== CUT_OFF) keepWords(this.o.db, row.id, words, 0);
          patchHubChat(this.o.db, row.id, { state: "failed", error: err.message });
        });
      } catch (err) {
        patchHubChat(this.o.db, row.id, { state: "failed", error: (err as Error).message });
      }
    }
  }

  private transcript(row: HubChatRow): string {
    return path.join(claudeHome(this.env()), "projects", recordDir(row.cwd), `${row.id}.jsonl`);
  }

  private bump(): void {
    this.rev++;
    this.o.changed();
  }

  private env(): NodeJS.ProcessEnv {
    return this.o.env ?? process.env;
  }

  /** Whether the chat's process runs now. */
  running(id: string): boolean {
    return this.live.has(id);
  }

  liveOf(id: string): ChatLiveResponse {
    const l = this.live.get(id);
    return {
      working: !!l?.working,
      thinking: l?.thinking ?? "",
      text: l?.text ?? "",
      tool: l?.tool ?? null,
    };
  }

  /** Make a chat and give it its first words. The row exists once this returns; the turn runs after. */
  async create(
    req: NewChatRequest,
    parent: { id: string; from: string } | null = null,
  ): Promise<HubChatRow> {
    const task = typeof req.task === "string" ? req.task.trim() : "";
    if (!task) throw new ChatError("task is the words to start the chat with");
    if (task.length > 20_000) throw new ChatError("task is at most 20000 characters");
    if (typeof req.folder !== "string" || !path.isAbsolute(req.folder))
      throw new ChatError("folder is the absolute path of a folder");
    let folder: string;
    try {
      folder = fs.realpathSync.native(req.folder);
      if (!fs.statSync(folder).isDirectory()) throw new Error("not a folder");
    } catch {
      throw new ChatError(`${req.folder} is not a folder on this computer`);
    }
    const place: HubChatPlace = req.place ?? "worktree";
    if (!PLACES.includes(place)) throw new ChatError(`place is one of: ${PLACES.join(", ")}`);
    const subchats: HubChatSubchats = req.subchats ?? "agent";
    if (!SUBCHATS.includes(subchats))
      throw new ChatError(`subchats is one of: ${SUBCHATS.join(", ")}`);
    const model = typeof req.model === "string" && req.model.trim() ? req.model.trim() : null;
    if (model && !/^[\w.[\]-]{1,80}$/.test(model)) throw new ChatError("model is not a model name");
    const bin = this.o.bin ?? findOnPath("claude", this.env());
    if (!bin) throw new ChatError("Claude Code (claude) is not on PATH", 500);

    const id = crypto.randomUUID();
    let cwd = folder;
    if (place === "worktree") {
      // A worktree is made from a git repository; a plain folder is refused rather than worked in directly.
      // A subchat is cut from where its parent works, so it holds what the parent has committed.
      const from = parent?.from ?? folder;
      const found = (await git(from, ["rev-parse", "--show-toplevel"]).catch(() => "")).trim();
      if (!found)
        throw new ChatError(
          `${folder} is not in a git repository, so it cannot have a worktree: pick "the folder itself" or "read only"`,
        );
      cwd = path.join(stateDir(), "chat-worktrees", id.slice(0, 8));
      fs.mkdirSync(path.dirname(cwd), { recursive: true, mode: 0o700 });
      await git(from, ["worktree", "add", "-b", `chat/${id.slice(0, 8)}`, cwd, "HEAD"]);
      // A folder inside the repository keeps its place in the copy.
      cwd = path.join(
        fs.realpathSync.native(cwd),
        path.relative(fs.realpathSync.native(found), from),
      );
    }
    const title = oneLine(task).slice(0, MAX_TITLE);
    addHubChat(this.o.db, {
      id,
      parent: parent?.id ?? null,
      title,
      folder,
      cwd,
      place,
      subchats,
      model,
    });
    this.bump();
    const row = getHubChat(this.o.db, id) as HubChatRow;
    await this.send(id, task);
    return row;
  }

  /** A subchat of `parentId`: a chat of its own in a worktree of the parent's folder, reporting back as a card. */
  async subchat(parentId: string, task: string): Promise<HubChatRow> {
    const parent = getHubChat(this.o.db, parentId);
    if (!parent) throw new ChatError("no such hub chat", 404);
    return this.create(
      {
        task,
        folder: parent.folder,
        place: "worktree",
        subchats: parent.subchats,
        model: parent.model ?? undefined,
      },
      { id: parent.id, from: parent.cwd },
    );
  }

  /** The owner's words as a turn: starts the chat's process when it is not running. */
  async send(id: string, text: string): Promise<void> {
    const row = getHubChat(this.o.db, id);
    if (!row) throw new ChatError("no such hub chat", 404);
    const words = typeof text === "string" ? text.trim() : "";
    if (!words) throw new ChatError("text is the owner's words");
    // The process starts before the held words are taken: a start that fails again leaves them kept for the next try.
    const l = this.live.get(id) ?? this.start(row);
    const held = row.state === "failed" ? keptWords(this.o.db, id) : [];
    if (held.length) {
      dropWords(this.o.db, id);
      for (const w of held) await this.send(id, w.text);
    }
    if (l.idle) clearTimeout(l.idle);
    l.idle = undefined;
    if (!l.working) this.begin(l);
    patchHubChat(this.o.db, id, { state: "working", error: null });
    const record = this.transcript(row);
    keepWords(this.o.db, id, words, fs.existsSync(record) ? fs.statSync(record).size : 0);
    // "later": words sent during a turn wait for it to end and run as a turn of their own; the default would fold
    // them into the turn that is running, which ends once.
    const line = JSON.stringify({
      type: "user",
      priority: "later",
      message: { role: "user", content: [{ type: "text", text: words }] },
    });
    l.child.stdin?.write(`${line}\n`);
    this.bump();
  }

  private begin(l: Live): void {
    l.working = true;
    l.said = "";
    l.inHook = false;
    l.thinking = "";
    l.text = "";
    l.tool = null;
  }

  /** End the running turn: an interrupt first; a turn that ignores it is ended with its process. */
  stop(id: string): void {
    const l = this.live.get(id);
    if (!l?.working) return;
    l.child.stdin?.write(
      `${JSON.stringify({ type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "interrupt" } })}\n`,
    );
    l.stopping ??= setTimeout(() => {
      l.stopping = undefined;
      if (this.live.get(id) === l && l.working) this.release(id);
    }, STOP_MS);
    l.stopping.unref?.();
  }

  /** Change what applies from the next start (a running process keeps the setting it started with). */
  setSubchats(id: string, subchats: unknown): void {
    if (!getHubChat(this.o.db, id)) throw new ChatError("no such hub chat", 404);
    if (!SUBCHATS.includes(subchats as HubChatSubchats))
      throw new ChatError(`subchats is one of: ${SUBCHATS.join(", ")}`);
    patchHubChat(this.o.db, id, { subchats: subchats as HubChatSubchats });
    // The process in place keeps the setting it started with: release it when it is not mid-turn, so the next words
    // start one with the new setting.
    if (!this.live.get(id)?.working) this.release(id);
    this.bump();
  }

  /** End the chat's process; its session stays, and the next words resume it. */
  release(id: string): void {
    const l = this.live.get(id);
    if (!l) return;
    l.released = true;
    if (l.idle) clearTimeout(l.idle);
    if (l.stopping) clearTimeout(l.stopping);
    this.live.delete(id);
    this.ending.add(l.child);
    l.child.once("close", () => this.ending.delete(l.child));
    runningHubChats.delete(id);
    try {
      l.child.stdin?.end();
    } catch {
      // already closed
    }
    if (l.child.pid) {
      const pid = l.child.pid;
      killTree(pid, "SIGTERM");
      // Not once it has gone: its pid may be another program's by then.
      setTimeout(() => {
        // The leader may have exited with its children still running: the group decides where there is one.
        if ((l.child.exitCode === null && l.child.signalCode === null) || groupAlive(pid))
          killTree(pid, "SIGKILL");
      }, 2000).unref();
    }
    closePermits(this.o.db, id);
    // A server stop leaves a working chat and its unfinished words marked, so the next server starts it again.
    if (!this.closed) {
      dropWords(this.o.db, id);
      patchHubChat(this.o.db, id, { state: "idle" });
    }
    this.bump();
  }

  /** Server shutting down: every process tree ends, and this resolves once they have (or after a short grace). */
  async close(): Promise<void> {
    this.closed = true;
    for (const id of [...this.live.keys()]) this.release(id);
    const lives = [...this.ending].map((child) => ({ child }));
    const gone = (l: { child: ChildProcess }) =>
      (l.child.exitCode !== null || l.child.signalCode !== null) &&
      !(l.child.pid && groupAlive(l.child.pid));
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    for (const deadline = Date.now() + 3000; !lives.every(gone) && Date.now() < deadline;)
      await sleep(50);
    for (const l of lives) if (!gone(l) && l.child.pid) killTree(l.child.pid, "SIGKILL");
    for (const deadline = Date.now() + 500; !lives.every(gone) && Date.now() < deadline;)
      await sleep(50);
  }

  private start(row: HubChatRow): Live {
    const bin = this.o.bin ?? findOnPath("claude", this.env());
    if (!bin) throw new ChatError("Claude Code (claude) is not on PATH", 500);
    // A first turn ended before Claude Code wrote its record (a stop, a crash) leaves no session to resume: that start
    // mints the id again, as the first one did.
    const transcript = this.transcript(row);
    // The two JSON settings go by path: an npm shim for claude re-reads inline JSON through a shell.
    const dir = path.join(stateDir(), "hub-chats", row.id.slice(0, 8));
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const mcpFile = path.join(dir, "mcp.json");
    const settingsFile = path.join(dir, "settings.json");
    const stateEnv = process.env.AUSTERE_AXI_STATE_DIR || undefined;
    fs.writeFileSync(
      mcpFile,
      JSON.stringify(
        chatMcpConfig({ id: row.id, node: process.execPath, cli: CLI_ENTRY, stateDir: stateEnv }),
      ),
    );
    fs.writeFileSync(settingsFile, JSON.stringify(chatHookSettings(process.execPath, CLI_ENTRY)));
    const args = claudeChatArgs({
      mcpFile,
      settingsFile,
      id: row.id,
      resume: row.started === 1 && fs.existsSync(transcript),
      model: row.model,
      place: row.place,
      subchats: row.subchats,
      node: process.execPath,
      cli: CLI_ENTRY,
      stateDir: process.env.AUSTERE_AXI_STATE_DIR || undefined,
    });
    // A run's environment (no inherited session, this server's state dir and port, its own CLI first on PATH) without
    // the run's markers: a hub chat is the owner's own session.
    const env = withCliShim(runEnv("", this.o.port, this.env()));
    delete env.AUSTERE_AXI_RUN_ID;
    delete env.AUSTERE_AXI_RUN_ISOLATED;
    delete env.AUSTERE_AXI_RUN_PAGE;
    // A run turns globbing off for its page-guarded commands; with it off Claude Code's own bash hooks fail to parse.
    if (this.env().MSYS === undefined) delete env.MSYS;
    else env.MSYS = this.env().MSYS;
    env.AUSTERE_HUB_CHAT = row.id;
    // Without it Claude Code does not say when a turn starts or ends, which the chat's state follows.
    env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS = "1";
    const spec = spawnSpec(bin, args, process.platform, env);
    const child = spawn(spec.file, spec.args, {
      cwd: row.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
    });
    const l: Live = {
      child,
      working: false,
      last: null,
      thinking: "",
      text: "",
      tool: null,
      released: false,
      err: "",
      said: "",
      inHook: false,
      rest: "",
    };
    this.live.set(row.id, l);
    runningHubChats.add(row.id);
    patchHubChat(this.o.db, row.id, { started: 1 });
    // The chat is in the Chats screen from its start: Claude Code's own record follows the first words.
    registerChatSession(this.o.db, {
      session: row.id,
      transcript,
      cwd: row.cwd,
      pid: null,
      procStart: null,
    });
    child.stdin?.on("error", () => {});
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (b: string) => this.read(row.id, l, b));
    child.stderr?.on("data", (b: string) => {
      l.err = (l.err + b).slice(-MAX_ERR);
    });
    child.on("error", (err) => this.exited(row.id, l, `Could not start claude: ${err.message}`));
    child.on("close", (code) =>
      this.exited(row.id, l, code === 0 ? null : `claude exited with code ${code}`),
    );
    return l;
  }

  private exited(id: string, l: Live, why: string | null): void {
    if (this.live.get(id) === l) {
      this.live.delete(id);
      runningHubChats.delete(id);
    }
    if (l.idle) clearTimeout(l.idle);
    if (l.stopping) clearTimeout(l.stopping);
    if (l.released || this.closed) return;
    closePermits(this.o.db, id);
    dropWords(this.o.db, id);
    // The process ended by itself: a turn it was in is lost, and the next words resume the session.
    const detail = oneLine(l.err);
    const error = why ? (detail ? `${why}: ${detail}` : why) : null;
    patchHubChat(this.o.db, id, { state: why ? "failed" : "idle", error });
    if (l.working) this.report(id, "", error ?? "the process ended mid-turn");
    this.bump();
  }

  /** One chunk of the process's stdout: stream-json, one JSON object a line. */
  private read(id: string, l: Live, chunk: string): void {
    l.rest += chunk;
    let at: number;
    while ((at = l.rest.indexOf("\n")) >= 0) {
      const line = l.rest.slice(0, at).trim();
      l.rest = l.rest.slice(at + 1);
      if (!line) continue;
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      this.event(id, l, m);
    }
  }

  /**
   * One event. Streaming text moves nothing but `/live`, which the screen polls while a turn runs; only a turn's
   * start and end move the pulse, so the lists are not read again for every word.
   */
  private event(id: string, l: Live, m: Record<string, unknown>): void {
    if (m.type === "stream_event") {
      const e = m.event as
        | {
            type?: string;
            content_block?: { type?: string; name?: string };
            delta?: { type?: string; thinking?: string; text?: string };
          }
        | undefined;
      if (e?.type === "message_start") {
        l.thinking = "";
        l.text = "";
        l.tool = null;
      } else if (e?.type === "content_block_start" && e.content_block?.type === "tool_use") {
        l.tool = e.content_block.name ?? "a tool";
      } else if (e?.type === "content_block_delta") {
        if (e.delta?.type === "thinking_delta") l.thinking += e.delta.thinking ?? "";
        else if (e.delta?.type === "text_delta") l.text += e.delta.text ?? "";
      }
      return;
    }
    if (m.type === "assistant" || m.type === "user") {
      const content = (m.message as { content?: unknown } | undefined)?.content;
      const blocks = Array.isArray(content) ? (content as { type?: string; text?: string }[]) : [];
      if (
        m.type === "user" &&
        blocks.some((b) => b.type === "text" && /^Stop hook feedback/.test(b.text ?? ""))
      )
        l.inHook = true;
      const said = blocks
        .filter((b) => b.type === "text")
        .map((b) => b.text ?? "")
        .join("\n")
        .trim();
      if (m.type === "assistant" && said && !l.inHook) l.said = said;
      // Claude Code sends each block when it ends, and the record holds it from then: what streamed of it is not
      // shown a second time.
      if (m.type === "assistant") {
        if (blocks.some((b) => b.type === "thinking")) l.thinking = "";
        if (blocks.some((b) => b.type === "text")) l.text = "";
      }
      return;
    }
    if (m.type === "result") {
      // A turn the owner stopped ends as an error result (terminal_reason aborted_*); that is not a failure.
      const aborted = l.stopping !== undefined || /^aborted/.test(String(m.terminal_reason ?? ""));
      l.last = {
        text: l.said || (typeof m.result === "string" ? m.result : ""),
        error: m.is_error === true && !aborted ? String(m.result ?? "the turn failed") : null,
      };
      // No ask of a turn outlives its result, so a card left by a stopped turn no longer decides anything.
      closePermits(this.o.db, id);
      // Words waiting behind a stopped turn run next: the stop is done, and what they say starts afresh.
      if (l.stopping) clearTimeout(l.stopping);
      l.stopping = undefined;
      l.said = "";
      l.inHook = false;
      return;
    }
    // Claude Code says when a turn starts and ends, including one it starts itself (after a background command); a
    // turn's result comes just before its idle, and idle comes only when no waiting words are left.
    if (m.type === "system" && m.subtype === "session_state_changed") {
      if (m.state === "running" && !l.working) {
        this.begin(l);
        patchHubChat(this.o.db, id, { state: "working", error: null });
        this.bump();
      } else if (m.state === "idle" && l.working) {
        const last = l.last;
        this.endTurn(id, l, last ? last.text : null, last ? last.error : null);
      }
    }
  }

  /** The turn is over (its result, then idle): the chat is idle, and a subchat reports what it ended with. */
  private endTurn(id: string, l: Live, result: string | null, error: string | null): void {
    l.working = false;
    l.last = null;
    l.thinking = "";
    l.text = "";
    l.tool = null;
    l.said = "";
    l.inHook = false;
    if (l.stopping) clearTimeout(l.stopping);
    l.stopping = undefined;
    closePermits(this.o.db, id);
    dropWords(this.o.db, id);
    if (result !== null || error) this.report(id, result ?? "", error);
    patchHubChat(this.o.db, id, {
      state: "idle",
      error: error ? oneLine(error).slice(0, MAX_ERR) : null,
    });
    this.arm(id, l);
    this.bump();
  }

  private arm(id: string, l: Live): void {
    if (l.idle) clearTimeout(l.idle);
    l.idle = setTimeout(() => {
      if (this.live.get(id) === l && !l.working) this.release(id);
    }, this.o.idleMs ?? IDLE_MS);
    l.idle.unref?.();
  }

  /** A subchat reports back to its parent as a card when its turn ends: what it said, or why it failed. */
  private report(id: string, result: string, error: string | null = null): void {
    const row = getHubChat(this.o.db, id);
    if (!row?.parent || !getHubChat(this.o.db, row.parent)) return;
    const text = error
      ? `It stopped with an error: ${oneLine(error).slice(0, MAX_ERR)}`
      : result.trim().slice(0, MAX_REPORT) || "It finished with nothing to say.";
    postCard(this.o.db, {
      // The parent's chat: a card is in the chat of the session that posted it.
      session: row.parent,
      title: `${error ? "Subchat failed" : "Subchat finished"}: ${row.title}`,
      kind: "note",
      task: `subchat-${row.id}`,
      text: `${text}\n\nIt worked in ${row.cwd}.`,
    });
  }
}
