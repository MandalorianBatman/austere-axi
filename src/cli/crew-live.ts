// A crewmate's own session: what it is doing now, whether its turn runs, and the model it used. Claude Code keeps
// the session of a crewmate that works in a worktree in its projects folder, named after that worktree's path
// (primary-read.ts's sessionDir), so the file is found by the worktree alone. This module only reads it.
import { currentSession, parseSession, readTail } from "./primary-read.ts";

/** How much of a crewmate's session file's end is read: its newest turns, not the whole conversation. */
const TAIL_BYTES = 256 * 1024;

/** What a crewmate's own session says now. */
export interface CrewLive {
  /** Its newest tool call, as one line, and when it was written. */
  tool: { line: string; at: number } | null;
  /** Whether its turn runs now: a session quiet for a quarter of an hour is not running. */
  running: boolean;
  /** The model its last reply names. */
  model: string | null;
}

/**
 * A crewmate's own session: what it is doing now, whether its turn runs, and the model it used.
 * Null when the worktree holds no session file (no Claude Code session was ever started there), and when the file's
 * end holds no record of the conversation, as when it falls inside one long line such as a picture a tool read.
 */
export function crewLive(worktree: string, now = Date.now()): CrewLive | null {
  const session = currentSession(worktree);
  if (!session) return null;
  const { text } = readTail(session.file, session.size, TAIL_BYTES);
  const parsed = parseSession(text, session.mtimeMs, now);
  if (!parsed.read) return null;
  return { tool: parsed.lastTool, running: parsed.working !== null, model: parsed.model };
}
