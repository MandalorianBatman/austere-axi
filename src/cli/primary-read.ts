// Reading Claude Code's session files: the one seam for them, so another agent can replace Claude Code. The
// First mate (firstmate's first mate) is a Claude Code session started in the firstmate home, and a crewmate's may be
// one started in its worktree (crew-live.ts). Claude Code keeps each as an append-only JSONL file of its own, and this
// module only reads them. firstmate is never changed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChatTurn } from "../shared/hub-api.ts";

/** How much of the First mate's session file's end is read. */
const TAIL_BYTES = 4 * 1024 * 1024;

/** A session untouched this long is not working, whatever its last line says (its agent quit or crashed). */
const STALE_MS = 15 * 60_000;

/** Where Claude Code keeps the sessions started in `home`: its projects folder, named after the folder. */
export function sessionDir(home: string): string {
  const root = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  return path.join(root, "projects", path.resolve(home).replace(/[^a-zA-Z0-9]/g, "-"));
}

/**
 * The session of the agent working in `home` (the First mate's home, or a crewmate's worktree): the session file in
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

/**
 * The turns in a session file's lines: the owner's (typed in the First mate's terminal) and the First mate's (its
 * words, and its tool calls folded into one line each). Thinking, tool results, side conversations (subagents) and
 * every other record are left out. A line that does not parse (the first, cut by reading the tail) is skipped.
 */
export function parseSession(text: string, mtimeMs: number, now = Date.now()): ParsedChat {
  const turns: ChatTurn[] = [];
  let mate: ChatTurn | null = null;
  let busySince: number | null = null;
  let doing: string | null = null;
  let lastTool: { line: string; at: number } | null = null;
  let model: string | null = null;
  let read = false;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let r: Record<string, unknown>;
    try {
      r = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    // Left out: side conversations (subagents), meta lines, and the summary a compaction writes.
    if (
      (r.type !== "user" && r.type !== "assistant") ||
      r.isSidechain ||
      r.isMeta ||
      r.isCompactSummary ||
      r.isVisibleInTranscriptOnly
    )
      continue;
    read = true;
    const at = Date.parse(String(r.timestamp ?? "")) || 0;
    const id = typeof r.uuid === "string" ? r.uuid : `${turns.length}`;
    const content = (r.message as { content?: unknown } | undefined)?.content;
    const blocks = (Array.isArray(content) ? content : [{ type: "text", text: content }]).filter(
      (b: unknown) => !!b && typeof b === "object",
    ) as { type?: string; text?: unknown; name?: unknown; input?: unknown }[];
    if (r.type === "user") {
      // A tool's result, or anything else that reaches the session, keeps (or sets) it working.
      busySince ??= at;
      if (blocks.some((b) => b.type === "tool_result")) continue;
      const words = blocks
        .filter((b) => b.type === "text" && typeof b.text === "string")
        .map((b) => b.text as string)
        .join("\n");
      // A new prompt (the owner's, or a wake firstmate hands it) starts the First mate's next turn.
      mate = null;
      // The owner stopped it: it waits for them.
      if (words.trim().startsWith("[Request interrupted")) {
        busySince = null;
        doing = null;
        continue;
      }
      if (!ownerText(words)) continue;
      busySince = at;
      doing = null;
      turns.push({ id, who: "you", at, text: words.trim() });
      continue;
    }
    // Claude Code names a placeholder in angle brackets ("<synthetic>") on the records it writes itself, such as an
    // API error or a usage limit: the last real model stays.
    const named = (r.message as { model?: unknown } | undefined)?.model;
    if (typeof named === "string" && named.trim() && !named.startsWith("<")) model = named.trim();
    let said = false;
    for (const b of blocks) {
      if (b.type === "text" && typeof b.text === "string" && b.text.trim()) {
        if (!mate) turns.push((mate = { id, who: "mate", at, text: "", tools: [] }));
        mate.text = mate.text ? `${mate.text}\n\n${b.text.trim()}` : b.text.trim();
        said = true;
      } else if (b.type === "tool_use" && typeof b.name === "string") {
        if (!mate) turns.push((mate = { id, who: "mate", at, text: "", tools: [] }));
        doing = toolLine(b.name, b.input);
        mate.tools!.push(doing);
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
  const working =
    busySince !== null && now - mtimeMs < STALE_MS ? { since: busySince, doing } : null;
  return { turns, working, lastTool, model, read };
}

/** The end of a session file: at most `bytes` of it, and whether there was more before it. */
export function readTail(
  file: string,
  size: number,
  bytes = TAIL_BYTES,
): { text: string; more: boolean } {
  const fd = fs.openSync(file, "r");
  try {
    // shortcut: the First mate view reads only TAIL_BYTES (older turns are not shown); read backwards by turn if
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

/** What moves when a primary agent's conversation changes; the pulse carries it, so a hub read still writes nothing. */
export function primaryStamp(homes: string[]): string {
  return homes
    .map((h) => {
      const s = currentSession(h);
      return s ? `${path.basename(s.file)}:${s.size}:${Math.floor(s.mtimeMs)}` : "";
    })
    .join("|");
}
