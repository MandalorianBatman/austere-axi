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
import { claudeChatArgs } from "./adapters/claude.ts";
import { findOnPath, spawnSpec } from "./adapters/index.ts";
import { postCard } from "./cards.ts";
import { registerChatSession } from "./chats.ts";
import { runningHubChats } from "./chats-read.ts";
import { killTree } from "./dispatch.ts";
import {
  addHubChat,
  getHubChat,
  PLACES,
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

/** The words a chat failed with, never a refusal of the API: it is a client mistake. */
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

  constructor(o: RunnerOptions) {
    this.o = o;
    // A server that died took its processes along: what was running is idle and resumes on the next words.
    // The tool calls it was waiting on are gone with them, so their cards close.
    o.db.prepare("UPDATE hub_chats SET state = 'idle' WHERE state = 'working'").run();
    o.db
      .prepare(
        "UPDATE cards SET state = 'done' WHERE source = 'agent' AND state = 'open' AND task_key LIKE 'permit-%'",
      )
      .run();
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
    parent: { id: string; folder: string; subchats?: HubChatSubchats } | null = null,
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
      const top = (await git(folder, ["rev-parse", "--show-toplevel"]).catch(() => "")).trim();
      if (!top)
        throw new ChatError(
          `${folder} is not in a git repository, so it cannot have a worktree: pick "the folder itself" or "read only"`,
        );
      cwd = path.join(stateDir(), "chat-worktrees", id.slice(0, 8));
      fs.mkdirSync(path.dirname(cwd), { recursive: true, mode: 0o700 });
      await git(folder, ["worktree", "add", "-b", `chat/${id.slice(0, 8)}`, cwd, "HEAD"]);
      cwd = fs.realpathSync.native(cwd);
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
      { id: parent.id, folder: parent.folder },
    );
  }

  /** The owner's words as a turn: starts the chat's process when it is not running. */
  async send(id: string, text: string): Promise<void> {
    const row = getHubChat(this.o.db, id);
    if (!row) throw new ChatError("no such hub chat", 404);
    const words = typeof text === "string" ? text.trim() : "";
    if (!words) throw new ChatError("text is the owner's words");
    const l = this.live.get(id) ?? this.start(row);
    if (l.idle) clearTimeout(l.idle);
    l.idle = undefined;
    l.working = true;
    l.said = "";
    l.inHook = false;
    l.thinking = "";
    l.text = "";
    l.tool = null;
    patchHubChat(this.o.db, id, { state: "working", error: null });
    const line = JSON.stringify({
      type: "user",
      message: { role: "user", content: [{ type: "text", text: words }] },
    });
    l.child.stdin?.write(`${line}\n`);
    this.bump();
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
    runningHubChats.delete(id);
    try {
      l.child.stdin?.end();
    } catch {
      // already closed
    }
    if (l.child.pid) {
      const pid = l.child.pid;
      killTree(pid, "SIGTERM");
      setTimeout(() => killTree(pid, "SIGKILL"), 2000).unref();
    }
    patchHubChat(this.o.db, id, { state: "idle" });
    this.bump();
  }

  /** Server shutting down: every process ends. */
  close(): void {
    this.closed = true;
    for (const id of [...this.live.keys()]) this.release(id);
  }

  private start(row: HubChatRow): Live {
    const bin = this.o.bin ?? findOnPath("claude", this.env());
    if (!bin) throw new ChatError("Claude Code (claude) is not on PATH", 500);
    // A first turn ended before Claude Code wrote its record (a stop, a crash) leaves no session to resume: that start
    // mints the id again, as the first one did.
    const transcript = path.join(
      claudeHome(this.env()),
      "projects",
      recordDir(row.cwd),
      `${row.id}.jsonl`,
    );
    const args = claudeChatArgs({
      id: row.id,
      resume: row.started === 1 && fs.existsSync(transcript),
      model: row.model,
      place: row.place,
      subchats: row.subchats,
      node: process.execPath,
      cli: CLI_ENTRY,
      stateDir: process.env.AUSTERE_AXI_STATE_DIR || undefined,
    });
    const env: NodeJS.ProcessEnv = { ...this.env(), AUSTERE_HUB_CHAT: row.id };
    // A hub chat is the owner's own session: a dispatched run's markers must not carry into it.
    delete env.AUSTERE_AXI_RUN_ID;
    delete env.AUSTERE_AXI_RUN_ISOLATED;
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
    child.stdout?.on("data", (b: Buffer) => {
      this.read(row.id, l, b.toString("utf8"));
    });
    child.stderr?.on("data", (b: Buffer) => {
      l.err = (l.err + b.toString("utf8")).slice(-MAX_ERR);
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
    // The process ended by itself: a turn it was in is lost, and the next words resume the session.
    const detail = oneLine(l.err);
    patchHubChat(this.o.db, id, {
      state: why ? "failed" : "idle",
      error: why ? (detail ? `${why}: ${detail}` : why) : null,
    });
    this.bump();
  }

  /** One chunk of the process's stdout: stream-json, one JSON object a line. */
  private read(id: string, l: Live, chunk: string): void {
    l.rest += chunk;
    let at: number;
    let moved = false;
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
      moved = this.event(id, l, m) || moved;
    }
    if (moved) this.bump();
  }

  /** Whether the event changed what the screen shows. */
  private event(id: string, l: Live, m: Record<string, unknown>): boolean {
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
        return true;
      }
      if (e?.type === "content_block_start" && e.content_block?.type === "tool_use") {
        l.tool = e.content_block.name ?? "a tool";
        return true;
      }
      if (e?.type === "content_block_delta") {
        if (e.delta?.type === "thinking_delta") l.thinking += e.delta.thinking ?? "";
        else if (e.delta?.type === "text_delta") l.text += e.delta.text ?? "";
        else return false;
        return true;
      }
      return false;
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
      return false;
    }
    if (m.type === "result") {
      const failed = m.is_error === true;
      this.endTurn(
        id,
        l,
        l.said || (typeof m.result === "string" ? m.result : ""),
        failed ? String(m.result ?? "the turn failed") : null,
      );
      return true;
    }
    // An interrupted turn ends with no result: Claude Code only says it is idle again.
    if (
      m.type === "system" &&
      m.subtype === "session_state_changed" &&
      m.state === "idle" &&
      l.working
    ) {
      this.endTurn(id, l, null, null);
      return true;
    }
    return false;
  }

  /** The turn is over (its result, or an interrupt): the chat is idle, and a subchat reports what it ended with. */
  private endTurn(id: string, l: Live, result: string | null, error: string | null): void {
    l.working = false;
    l.thinking = "";
    l.text = "";
    l.tool = null;
    l.said = "";
    l.inHook = false;
    if (l.stopping) clearTimeout(l.stopping);
    l.stopping = undefined;
    patchHubChat(this.o.db, id, {
      state: "idle",
      error: error ? oneLine(error).slice(0, MAX_ERR) : null,
    });
    if (result !== null) this.report(id, result);
    this.arm(id, l);
  }

  private arm(id: string, l: Live): void {
    if (l.idle) clearTimeout(l.idle);
    l.idle = setTimeout(() => {
      if (this.live.get(id) === l && !l.working) this.release(id);
    }, this.o.idleMs ?? IDLE_MS);
    l.idle.unref?.();
  }

  /** A subchat reports back to its parent as a card when its turn ends. */
  private report(id: string, result: string): void {
    const row = getHubChat(this.o.db, id);
    if (!row?.parent || !getHubChat(this.o.db, row.parent)) return;
    const text = result.trim().slice(0, MAX_REPORT) || "It finished with nothing to say.";
    postCard(this.o.db, {
      // The parent's chat: a card is in the chat of the session that posted it.
      session: row.parent,
      title: `Subchat finished: ${row.title}`,
      kind: "note",
      task: `subchat-${row.id}`,
      text: `${text}\n\nIt worked in ${row.cwd}.`,
    });
  }
}
