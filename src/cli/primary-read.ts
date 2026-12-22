// Reading Claude Code's session files: the one seam for them, so another agent can replace Claude Code. A chat
// (chats.ts) is one or more of them; the Mothership (firstmate's first mate) is a session started in the firstmate
// home, and a crewmate's may be one started in its worktree (crew-live.ts). Claude Code keeps each as an append-only
// JSONL file of its own, and this module only reads them. firstmate is never changed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChatTurn } from "../shared/hub-api.ts";
import { RecordCards, resultText } from "./record-cards.ts";

/** How much of the Mothership's session file's end is read. */
const TAIL_BYTES = 4 * 1024 * 1024;

/** A session untouched this long is not working, whatever its last line says (its agent quit or crashed). */
export const STALE_MS = 15 * 60_000;

/** Where Claude Code keeps the sessions started in `home`: its projects folder, named after the folder. */
export function sessionDir(home: string): string {
  const root = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  return path.join(root, "projects", path.resolve(home).replace(/[^a-zA-Z0-9]/g, "-"));
}

/**
 * The session of the agent working in `home` (the Mothership's home, or a crewmate's worktree): the session file in
 * that folder written last.
 * shortcut: the newest file wins; another Claude Code session started in the same folder would be read instead, so
 * read the session id firstmate's lock records if that ever happens.
 */
export function currentSession(
  home: string,
): { file: string; size: number; mtimeMs: number } | null {
  const dir = sessionDir(home);
  let best: { file: string; size: number; mtimeMs: number } | null = null;
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    try {
      const st = fs.statSync(path.join(dir, name));
      if (st.isFile() && (!best || st.mtimeMs > best.mtimeMs))
        best = { file: path.join(dir, name), size: st.size, mtimeMs: st.mtimeMs };
    } catch {
      // gone between the listing and the stat
    }
  }
  return best;
}

/** Where Claude Code keeps its sessions: the folder a record file (`<config>/projects/<folder>/<id>.jsonl`) is in. */
export function configDir(transcript: string): string {
  return path.dirname(path.dirname(path.dirname(transcript)));
}

/** What Claude Code keeps about a running process of its own (`<config>/sessions/<pid>.json`). */
export function processRecord(
  config: string,
  pid: number,
): { session: string | null; procStart: string | null } | null {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(config, "sessions", `${pid}.json`), "utf8")) as {
      sessionId?: unknown;
      procStart?: unknown;
    };
    return {
      session: typeof r.sessionId === "string" ? r.sessionId : null,
      procStart: typeof r.procStart === "string" ? r.procStart : null,
    };
  } catch {
    return null;
  }
}

/** A tool call as one line: what it is and what it was for. */
function toolLine(name: string, input: unknown): string {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === "string" ? v.trim().split("\n")[0] : "");
  const what =
    s(i.description) ||
    s(i.command) ||
    (s(i.file_path) && path.basename(s(i.file_path))) ||
    s(i.pattern) ||
    s(i.prompt) ||
    s(i.url);
  const line = what ? `${name}: ${what}` : name;
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

/** Text the owner typed, not something the harness or a hook put in the conversation: its tags, firstmate's wakes. */
function ownerText(t: string): boolean {
  const s = t.trim();
  return (
    !!s &&
    !/^<(command-|local-command-|task-notification|system-reminder|bash-|user-prompt-submit-hook)/.test(
      s,
    ) &&
    !s.startsWith("[Request interrupted") &&
    !/^(check|signal|stale|heartbeat):/.test(s)
  );
}

export interface ParsedChat {
  turns: ChatTurn[];
  /** Busy since when (ms), and the tool call it is on; null when its turn is not running. */
  working: { since: number; doing: string | null } | null;
  /** Its newest tool call, with when it was written: what it did last, even after its turn ended. */
  lastTool: { line: string; at: number } | null;
  /** The model its last reply names. */
  model: string | null;
  /** Whether the lines held any record of the conversation: without one they say nothing about its turn. */
  read: boolean;
}

export interface ParseOptions {
  /** The file is a subagent's own, whose every record is a side conversation. */
  sidechain?: boolean;
  /** Cards this session posted, oldest first: a turn ends where one was posted, and lists it. */
  cards?: { id: string; at: number }[];
  /**
   * Whether the session's turn is still running, when the caller knows better than the record's age: a hub chat's
   * process can wait on a permission card longer than STALE_MS without writing to its record.
   */
  running?: boolean;
}

/** The summary hook is told from other Stop hooks by this in its command (`austere-axi chat hook stop`). */
const SUMMARY_HOOK = /\bchat hook stop\b/;

/**
 * A chat's summary page, as a command or a tool's input names it: `<state dir>/chats/<chat id>/summary.html`. A Windows
 * path in a Git Bash command often has its backslashes doubled.
 */
const SUMMARY_PAGE =
  /(?:^|[\\/])chats[\\/]+[A-Za-z0-9][A-Za-z0-9._-]*[\\/]+summary\.html(?![\w.-])/;

// `austere-axi.cmd` and a path to it run the same command; the state dir `.austere-axi` in the page's path does not.
const CLI_PATCH = /(?<![\w.-])austere-axi\b\S*\s+patch\b/;
const CLI_OPEN = /(?<![\w.-])austere-axi\b\S*\s+open\b/;

/**
 * The page one CLI command acts on: its first argument after the verb, past flags and the values `--from` and `--rev`
 * take (`patch new.html --from plan.html#a` writes new.html). Null when the command does not run the verb.
 */
function cliTarget(command: string, verb: RegExp): string | null {
  const m = verb.exec(command);
  if (!m) return null;
  let value = false;
  for (const [, double, single, bare] of command
    .slice(m.index + m[0].length)
    .matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) {
    if (value) {
      value = false;
      continue;
    }
    if (bare?.startsWith("<")) return null;
    if (bare?.startsWith("-")) {
      value = bare === "--from" || bare === "--rev";
      continue;
    }
    return double ?? single ?? bare ?? null;
  }
  return null;
}

/**
 * What a tool call does to a chat's summary page: `write` it (`austere-axi patch`, its MCP tool, or a file tool) or
 * `open` it, which writes nothing but stops the write when it is refused. Reading it (`show`) is neither. A shell
 * call counts only where one of its commands patches or opens the page itself.
 */
function summaryCall(name: string, input: unknown): "write" | "open" | null {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  if (name === "Bash" || name === "PowerShell") {
    // A heredoc's body comes after the line of the command it feeds, so splitting at new lines keeps that command whole.
    const commands = s(i.command)
      .replace(/\\\r?\n/g, " ")
      .split(/;|&&|\|\||\||\r?\n/);
    const acts = (verb: RegExp) =>
      commands.some((c) => SUMMARY_PAGE.test(cliTarget(c, verb) ?? ""));
    if (acts(CLI_PATCH)) return "write";
    return acts(CLI_OPEN) ? "open" : null;
  }
  const tool = /^mcp__.+__(patch|open)$/.exec(name)?.[1];
  if (tool) return SUMMARY_PAGE.test(s(i.file)) ? (tool === "patch" ? "write" : "open") : null;
  return ["Write", "Edit", "MultiEdit"].includes(name) && SUMMARY_PAGE.test(s(i.file_path))
    ? "write"
    : null;
}

/** What the summary hook's ask came to, by what its calls answered. */
interface SummaryAsk {
  note: ChatTurn;
  wrote: boolean;
  /** A call to open or write the page was refused (the owner said no) or failed. */
  refused: boolean;
  /** Its calls to open or write the page that have no result yet, such as one waiting on a permission card. */
  pending: number;
}

/** How much of one turn's thinking is kept: the screen folds it away. */
const MAX_THINKING = 4000;

/**
 * The turns in a session file's lines: the owner's and the agent's (its words and thinking, and its tool calls folded
 * into one line each). What the summary hook made the agent do is one `note` turn, whose words say whether a call wrote
 * the page, one to open or write it was refused, it is still under way, or none wrote it. Tool results show only as the record cards
 * they update (record-cards.ts); side conversations (subagents) and every other record are left out. A line that does not parse (the first, cut by reading the tail) is
 * skipped.
 */
export function parseSession(
  text: string,
  mtimeMs: number,
  now = Date.now(),
  { sidechain = false, cards = [], running }: ParseOptions = {},
): ParsedChat {
  const turns: ChatTurn[] = [];
  let mate: ChatTurn | null = null;
  let busySince: number | null = null;
  let doing: string | null = null;
  let lastTool: { line: string; at: number } | null = null;
  let model: string | null = null;
  let read = false;
  let next = 0;
  const records = new RecordCards();
  /** The turn each card-making tool call was in, until its result says whether it made a card. */
  const called = new Map<string, ChatTurn>();
  const asks: SummaryAsk[] = [];
  /**
   * The ask of the turn the summary hook held, until the next prompt. Its calls follow its note into later turns: a
   * permission card ends the turn it was posted in. Set in `summarize` and `fromOwner`, which TypeScript's narrowing
   * does not follow: `= null` alone would read as always null below.
   */
  let ask = null as SummaryAsk | null;
  /** The ask each call to open or write the page was made for, until its result. */
  const summaryCalls = new Map<string, { ask: SummaryAsk; write: boolean }>();
  // Thinking is written before the words or the tool call it led to: it joins their turn, which starts with them.
  let thought = "";
  const think = (turn: ChatTurn, words: string) => {
    const all = turn.thinking ? `${turn.thinking}\n\n${words}` : words;
    turn.thinking = all.slice(0, MAX_THINKING);
  };
  const agentTurn = (id: string, at: number): ChatTurn => {
    if (!mate) {
      turns.push((mate = { id, who: "mate", at, text: "", tools: [] }));
      if (thought) think(mate, thought);
      thought = "";
    }
    return mate;
  };
  /**
   * Words or thinking that come after a record card's call start the next turn, as they do after a posted card. A
   * turn's calls (parallel ones too) stay together: only words end it, so a failed edit that made no card splits
   * nothing.
   */
  const afterCard = () => {
    if (mate?.records?.length) mate = null;
  };
  /** Give the cards posted before `at` to the turn that posted them, which ends there. */
  const placeCards = (at: number) => {
    for (; next < cards.length && cards[next].at < at; next++) {
      const card = cards[next];
      const last = turns.at(-1);
      const turn = last && last.who !== "you" ? last : agentTurn(`card-${card.id}`, card.at);
      (turn.cards ??= []).push(card.id);
      mate = null;
    }
  };
  /** What the summary hook had the agent do starts here: one turn, whichever records told of it. */
  const summarize = (id: string, at: number) => {
    placeCards(at);
    busySince ??= at;
    if (mate?.who === "note" && !mate.detail && !mate.tools?.length) return;
    // Its words say what came of it, once the records are read.
    turns.push((mate = { id, who: "note", at, text: "", tools: [] }));
    asks.push((ask = { note: mate, wrote: false, refused: false, pending: 0 }));
  };
  const fromOwner = (id: string, at: number, words: string) => {
    // The summary's ask ends at the owner's next words, also words queued into its turn; its calls still answer it.
    ask = null;
    records.nextTurn();
    mate = null;
    thought = "";
    busySince = at;
    doing = null;
    turns.push({ id, who: "you", at, text: words.trim() });
  };
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let r: Record<string, unknown>;
    try {
      r = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const at = Date.parse(String(r.timestamp ?? "")) || 0;
    const id = typeof r.uuid === "string" ? r.uuid : `${turns.length}`;
    if (r.type === "attachment") {
      const a = (r.attachment ?? {}) as {
        type?: string;
        commandMode?: string;
        isMeta?: boolean;
        origin?: { kind?: string };
        prompt?: unknown;
        blockingError?: { command?: unknown };
      };
      // Words the owner typed while the agent worked: Claude Code queues them into its turn.
      if (
        a.type === "queued_command" &&
        a.commandMode === "prompt" &&
        !a.isMeta &&
        (a.origin?.kind ?? "human") === "human" &&
        typeof a.prompt === "string" &&
        ownerText(a.prompt)
      ) {
        placeCards(at);
        fromOwner(id, at, a.prompt);
      } else if (
        a.type === "hook_blocking_error" &&
        SUMMARY_HOOK.test(String(a.blockingError?.command ?? ""))
      ) {
        summarize(id, at);
      }
      continue;
    }
    // A Stop hook that blocks has Claude Code write its words as a meta line, naming the hook's command.
    const meta = r.isMeta ? (r.message as { content?: unknown } | undefined)?.content : null;
    if (r.type === "user" && typeof meta === "string") {
      const command = /^Stop hook feedback:\n\[([^\n]*)\]: /.exec(meta)?.[1];
      if (command && SUMMARY_HOOK.test(command)) summarize(id, at);
    }
    // Left out: side conversations (subagents), meta lines, and the summary a compaction writes.
    if (
      (r.type !== "user" && r.type !== "assistant") ||
      (r.isSidechain && !sidechain) ||
      r.isMeta ||
      r.isCompactSummary ||
      r.isVisibleInTranscriptOnly
    )
      continue;
    read = true;
    placeCards(at);
    const content = (r.message as { content?: unknown } | undefined)?.content;
    const blocks = (Array.isArray(content) ? content : [{ type: "text", text: content }]).filter(
      (b: unknown) => !!b && typeof b === "object",
    ) as {
      type?: string;
      text?: unknown;
      thinking?: unknown;
      name?: unknown;
      input?: unknown;
      id?: unknown;
      tool_use_id?: unknown;
      content?: unknown;
      is_error?: unknown;
    }[];
    if (r.type === "user") {
      // A tool's result, or anything else that reaches the session, keeps (or sets) it working.
      busySince ??= at;
      const answered = blocks.filter((b) => b.type === "tool_result");
      for (const b of answered) {
        if (typeof b.tool_use_id !== "string") continue;
        const page = summaryCalls.get(b.tool_use_id);
        if (page) {
          summaryCalls.delete(b.tool_use_id);
          page.ask.pending--;
          // A refused call comes back as an error, as does a command that exits with one.
          if (b.is_error === true) page.ask.refused = true;
          else if (page.write) page.ask.wrote = true;
        }
        const made = records.result(
          b.tool_use_id,
          resultText(b.content),
          b.is_error === true,
          r.toolUseResult,
        );
        // A new card goes to the turn whose call made it, which stays open until words follow the card (afterCard);
        // one the record changes (a ticking list) is the same object.
        if (made?.fresh) called.get(b.tool_use_id)?.records?.push(made.card);
      }
      if (answered.length) continue;
      const words = blocks
        .filter((b) => b.type === "text" && typeof b.text === "string")
        .map((b) => b.text as string)
        .join("\n");
      // A new prompt (the owner's, or a wake handed to it) starts the agent's next turn.
      mate = null;
      ask = null;
      records.nextTurn();
      thought = "";
      // The owner stopped it: it waits for them.
      if (words.trim().startsWith("[Request interrupted")) {
        busySince = null;
        doing = null;
        continue;
      }
      // Claude Code names where a prompt came from: a background task or another session is not the owner.
      const origin = (r.origin as { kind?: string } | undefined)?.kind;
      if ((origin && origin !== "human") || !ownerText(words)) continue;
      fromOwner(id, at, words);
      continue;
    }
    // Claude Code names a placeholder in angle brackets ("<synthetic>") on the records it writes itself, such as an
    // API error or a usage limit: the last real model stays.
    const named = (r.message as { model?: unknown } | undefined)?.model;
    if (typeof named === "string" && named.trim() && !named.startsWith("<")) model = named.trim();
    let said = false;
    for (const b of blocks) {
      if (b.type === "text" && typeof b.text === "string" && b.text.trim()) {
        afterCard();
        const turn = agentTurn(id, at);
        const key = turn.who === "note" ? "detail" : "text";
        turn[key] = turn[key] ? `${turn[key]}\n\n${b.text.trim()}` : b.text.trim();
        said = true;
      } else if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking.trim()) {
        afterCard();
        if (mate) think(mate, b.thinking.trim());
        else thought = thought ? `${thought}\n\n${b.thinking.trim()}` : b.thinking.trim();
      } else if (b.type === "tool_use" && typeof b.name === "string") {
        doing = toolLine(b.name, b.input);
        const turn = agentTurn(id, at);
        (turn.tools ??= []).push(doing);
        if (ask && typeof b.id === "string") {
          const page = summaryCall(b.name, b.input);
          if (page) {
            summaryCalls.set(b.id, { ask, write: page === "write" });
            ask.pending++;
          }
        }
        const made = typeof b.id === "string" ? records.use(b.id, b.name, b.input, at) : null;
        if (made && typeof b.id === "string") {
          turn.records ??= [];
          called.set(b.id, turn);
          if (made.card) turn.records.push(made.card);
        }
        lastTool = { line: doing, at };
        said = false;
        busySince ??= at;
      }
    }
    // Its words with no tool call after them end its turn: it waits for the owner.
    if (said) {
      busySince = null;
      doing = null;
    }
  }
  placeCards(Infinity);
  const working =
    busySince !== null && now - mtimeMs < STALE_MS ? { since: busySince, doing } : null;
  const runs = running ?? working !== null;
  // A page written once is updated, whatever was refused around it; a call still out may yet write it.
  for (const a of asks)
    a.note.text = a.wrote
      ? "Updated the summary"
      : runs && (a.pending > 0 || (!a.refused && a === ask))
        ? "Updating the summary"
        : a.refused
          ? "Summary update refused"
          : "Summary not updated";
  return { turns, working, lastTool, model, read };
}

/** What a session's lines say about it, for a chat's ticket: the newest of each wins. */
export interface SessionFacts {
  cwd: string | null;
  branch: string | null;
  /** The title the owner gave it, else the one Claude Code generated. */
  title: string | null;
  /** The pull requests Claude Code saw the session open or work on. */
  prs: string[];
  /** Claude Code's own estimate, which it writes when the session is cleared or ends. */
  cost: { usd: number; ms: number } | null;
}

export function sessionFacts(text: string): SessionFacts {
  let cwd: string | null = null;
  let branch: string | null = null;
  let custom: string | null = null;
  let generated: string | null = null;
  let cost: SessionFacts["cost"] = null;
  const prs = new Set<string>();
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let r: Record<string, unknown>;
    try {
      r = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    cwd = str(r.cwd) ?? cwd;
    // "HEAD" is what Claude Code writes outside a branch.
    if (str(r.gitBranch)) branch = r.gitBranch === "HEAD" ? null : (r.gitBranch as string);
    if (r.type === "custom-title") custom = str(r.customTitle) ?? custom;
    else if (r.type === "ai-title") generated = str(r.aiTitle) ?? generated;
    else if (r.type === "pr-link" && str(r.prUrl)) prs.add(r.prUrl as string);
    else if (r.type === "cost-state" && typeof r.totalCostUSD === "number")
      cost = { usd: r.totalCostUSD, ms: Number(r.totalDuration) || 0 };
  }
  return { cwd, branch, title: custom ?? generated, prs: [...prs], cost };
}

/** The end of a session file: at most `bytes` of it, and whether there was more before it. */
export function readTail(
  file: string,
  size: number,
  bytes = TAIL_BYTES,
): { text: string; more: boolean } {
  const fd = fs.openSync(file, "r");
  try {
    // shortcut: a caller reads only TAIL_BYTES (older turns are not shown); read backwards by turn if
    // owners ask for them.
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return { text: buf.toString("utf8"), more: start > 0 };
  } finally {
    fs.closeSync(fd);
  }
}

/** The primary agent's conversation in `home`: its turns, whether it is working, and why there are none. */
export function readPrimary(
  home: string,
  now = Date.now(),
): ParsedChat & { more: boolean; error?: string } {
  const s = currentSession(home);
  if (!s)
    return {
      turns: [],
      working: null,
      lastTool: null,
      model: null,
      read: false,
      more: false,
      error: "no Claude Code session in this firstmate home yet",
    };
  const { text, more } = readTail(s.file, s.size);
  return { ...parseSession(text, s.mtimeMs, now), more };
}
