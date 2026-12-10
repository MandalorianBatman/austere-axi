// The dispatcher: with attach on, a note the owner sent or released starts the
// attached harness headless, so the agent reads the notes, patches the page and replies with the
// normal CLI. Runs are rows in hub.db `runs`; each has a 0600 prompt file piped on stdin and a
// 0600 log in `<state>/runs/`. Limits come from `<state>/attach.json`, read only from the state
// dir (docs/security.md). The adapters build the command line; this module
// decides when a run starts, spawns it, times it out, kills its process tree and judges it.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type * as sqlite from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { adapterFor, capabilitiesOf, findOnPath, spawnSpec } from "./adapters/index.ts";
import { extraArgsFor, isHarness, readAdapters } from "./adapters/config.ts";
import type { AdaptersConfig } from "./adapters/config.ts";
import { AdapterError } from "./adapters/types.ts";
import type { Adapter, AttachMode, BuiltCommand, Limits } from "./adapters/types.ts";
import {
  linkPage,
  liveness,
  noteAuthor,
  recordContinuation,
  sessionKey,
  sessionLineage,
} from "./agent-sessions.ts";
import type { AgentSessionRow, ParentKind } from "./agent-sessions.ts";
import { runPrompt } from "./agent-prompt.ts";
import { effectiveAttach, newestContinuation, resolveTarget } from "./attach.ts";
import type { RemoteProfile, RunTarget } from "./attach.ts";
import { systemProcessTable } from "./caller.ts";
import { CLI_ENTRY, stateDir } from "./paths.ts";
import { childEnv } from "./service.ts";
import { writePageGuard } from "./page-guard.ts";
import { systemProgram, withoutCwdLookup } from "./programs.ts";
import type { ProgramCommand } from "./programs.ts";
import { RENDER_CHECK_AUTHOR } from "./sessions.ts";
import type { QueuedEntry, Session, SessionStore, TranscriptEntry } from "./sessions.ts";

export type RunStatus =
  | "queued"
  | "waiting_for_session"
  | "running"
  | "done"
  | "failed"
  | "stopped"
  | "interrupted";

/**
 * Why a run failed or ended without running (`runs.reason`): the note's list (exit, timeout,
 * no_reply, session_in_use, cost_cap, stopped) plus the dispatcher's refusals (A17–A20).
 */
export type RunReasonCode =
  | "exit"
  | "timeout"
  | "no_reply"
  | "session_in_use"
  | "cost_cap"
  | "stopped"
  | "session_unknown"
  | "unsupported"
  | "unavailable"
  | "rate_limit"
  | "auto_conflict"
  | "config"
  | "listener"
  | "answered"
  | "attach_off"
  | "profile"
  | "cloud_off";

/** A row of `runs`. */
export interface RunRow {
  id: string;
  kind: "note" | "trigger";
  artifact_id: string | null;
  project_id: string | null;
  agent_session_id: string | null;
  harness: string | null;
  mode: AttachMode | null;
  model: string | null;
  seq_from: number | null;
  seq_to: number | null;
  started_at: number | null;
  ended_at: number | null;
  exit_code: number | null;
  status: RunStatus;
  reason: RunReasonCode | null;
  log_file: string | null;
  requeued_from: string | null;
  /** The run's process (its group's leader on POSIX) and its start time, while it runs: restart recovery kills a crashed server's orphan. */
  pid: number | null;
  pid_start: string | null;
  /** The file the run spawned (`omp.exe`, or `cmd.exe` for a `.cmd` shim): on Windows, with no start time, it tells a run's process from a later one with the same pid. */
  bin: string | null;
  /** A trigger run: the trigger in triggers.json that started it. */
  trigger_id: string | null;
}

/** What the owner's review page hears about a run (SSE `run`). */
export interface RunSummary {
  id: string;
  status: RunStatus;
  reason: RunReasonCode | null;
  mode: AttachMode | null;
  harness: string | null;
  model: string | null;
  started_at: number | null;
  ended_at: number | null;
  seq_from: number | null;
  seq_to: number | null;
}

export interface RunEvent {
  run: RunSummary;
  /** Why it was refused or failed, in words. */
  message?: string;
  /** The last lines of the log, when it failed. */
  tail?: string[];
}

// ── limits ──

/** `<state>/attach.json`. */
export interface AttachLimits {
  /** Wall clock per run; the process tree is killed after it (A15). */
  maxMinutes: number;
  /** Runs started per page in any hour. */
  runsPerHour: number;
  /** Runs at once on this machine. */
  maxConcurrent: number;
  /** How long after the owner's last note a run starts. */
  debounceMs: number;
  /** How often a run waiting for its session looks again. */
  recheckMs: number;
  /** omp `--max-cost`, in dollars. */
  maxCost?: number;
  /** Copilot `--max-ai-credits`. */
  maxAiCredits?: number;
}

export const DEFAULT_ATTACH_LIMITS: Readonly<AttachLimits> = Object.freeze({
  maxMinutes: 15,
  runsPerHour: 12,
  maxConcurrent: 2,
  debounceMs: 5000,
  recheckMs: 30_000,
});

/**
 * The spending cap, in USD, of a run that hosted notes started with the `page` profile, when
 * attach.json sets no `maxCost`: such a run only reads notes, patches the page and replies.
 */
export const PAGE_MAX_COST = 2;

/** The largest value each limit takes: the timers stay within setTimeout's 2^31-1 ms. */
const MAX_ATTACH_LIMITS: Readonly<Record<keyof AttachLimits, number>> = Object.freeze({
  maxMinutes: 24 * 60,
  runsPerHour: 1000,
  maxConcurrent: 16,
  debounceMs: 3_600_000,
  recheckMs: 3_600_000,
  maxCost: Number.MAX_VALUE,
  maxAiCredits: Number.MAX_VALUE,
});

export function attachFile(): string {
  return path.join(stateDir(), "attach.json");
}

/** The limits in attach.json over the defaults; the defaults when there is no file. A malformed file throws, naming it. */
export function readAttachLimits(): AttachLimits {
  const file = attachFile();
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { ...DEFAULT_ATTACH_LIMITS };
    throw err;
  }
  const bad = (why: string) => new Error(`${file} is malformed (${why}); ask the user to fix it`);
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw bad("not JSON");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw bad("not an object");
  const out: AttachLimits = { ...DEFAULT_ATTACH_LIMITS };
  for (const [key, value] of Object.entries(data)) {
    if (!Object.hasOwn(MAX_ATTACH_LIMITS, key)) throw bad(`unknown key ${JSON.stringify(key)}`);
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
      throw bad(`${key} must be a number above 0`);
    if ((key === "runsPerHour" || key === "maxConcurrent") && !Number.isInteger(value))
      throw bad(`${key} must be a whole number`);
    const max = MAX_ATTACH_LIMITS[key as keyof AttachLimits];
    if (value > max) throw bad(`${key} must be at most ${max}`);
    out[key as keyof AttachLimits] = value;
  }
  return out;
}

// ── reading runs ──

export function runsDir(): string {
  const dir = path.join(stateDir(), "runs");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function summary(row: RunRow): RunSummary {
  const { id, status, reason, mode, harness, model, started_at, ended_at, seq_from, seq_to } = row;
  return { id, status, reason, mode, harness, model, started_at, ended_at, seq_from, seq_to };
}

/** A run as `run list` shows it: with its copy's file. */
export type ListedRun = RunRow & { file: string | null };

/** The runs of one copy, of every copy in a project, or all of them; the newest first. */
export function listRuns(
  db: sqlite.DatabaseSync,
  where: { artifactId: string } | { projectId: string } | null,
  limit = 50,
): ListedRun[] {
  const filter = !where
    ? ""
    : "artifactId" in where
      ? "WHERE r.artifact_id = ?"
      : "WHERE r.project_id = ?";
  const args = !where ? [] : "artifactId" in where ? [where.artifactId] : [where.projectId];
  return db
    .prepare(
      `SELECT r.*, a.file AS file FROM runs r LEFT JOIN artifacts a ON a.id = r.artifact_id ${filter} ORDER BY r.rowid DESC LIMIT ?`,
    )
    .all(...args, limit) as unknown as ListedRun[];
}

export function getRun(db: sqlite.DatabaseSync, id: string): RunRow | null {
  return (
    (db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as unknown as RunRow | undefined) ?? null
  );
}

/** The text of a run's log; null when it has none (yet, or swept after 30 days). */
export function readRunLog(row: RunRow): string | null {
  if (!row.log_file) return null;
  try {
    return fs.readFileSync(row.log_file, "utf8");
  } catch {
    return null;
  }
}

/** The last `n` lines of a log file. */
export function logTail(file: string | null, n = 20): string[] {
  if (!file) return [];
  try {
    const fd = fs.openSync(file, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, 64 * 1024);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      return buf
        .toString("utf8")
        .split(/\r?\n/)
        .filter((l) => l !== "")
        .slice(-n);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
}

// ── processes ──

export const LOG_CAP = 1024 * 1024;
const OUTPUT_KEEP = 64 * 1024;
export const KILL_GRACE_MS = 5000;
// A stopping server waits this long for its runs' trees after SIGTERM, then SIGKILLs them: short,
// since a replacement server waits only 3 s for the state dir's lock.
const SHUTDOWN_GRACE_MS = 1000;
const LOG_DAYS = 30;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const PID_CHECK_MS = 1000;

/**
 * The caller-detection variables of the harness the server was started from (caller.ts): a run
 * is its own session and must not report the server's. Claude Code's also name that session's
 * inbox and its token, which a run must not hold.
 */
const INHERITED_SESSION_VARS = [
  "PI_SESSION_ID",
  "PI_SESSION_FILE",
  "COPILOT_AGENT_SESSION_ID",
  "OPENCODE_SESSION_ID",
  "DSH_SESSION_ID",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_HOST_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
];

/**
 * How the session a run wrote to stands to the one it started from, by the mode the page asked
 * for: a `fork` run's is a fork, which `author` does not follow. Any other's continues it, a
 * `same` run that forked an open Claude Code session (`forksOpen`) too, so the next run starts
 * from the fork (forking it in turn while its liveness is unknown) rather than from the original.
 */
export function sessionEdge(asked: AttachMode): ParentKind {
  return asked === "fork" ? "fork" : "continuation";
}

/**
 * Whether the version `<bin> --version` printed (`text`) is `min` or newer: the first `x.y.z` on
 * the line that names Claude Code, else on the last line that has one (a wrapper may print its
 * own version first). False when there is none.
 */
export function versionAtLeast(text: string, min: string): boolean {
  const XYZ = /(\d+)\.(\d+)\.(\d+)/;
  const lines = text.split("\n").filter((l) => XYZ.test(l));
  const line = lines.find((l) => /claude code/i.test(l)) ?? lines.at(-1);
  const found = line === undefined ? null : XYZ.exec(line);
  if (!found) return false;
  const want = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const have = Number(found[i + 1]);
    if (have !== want[i]) return have > want[i];
  }
  return true;
}

/**
 * `<bin> --version`, by binary path and modification time: asked once per installed version. It
 * runs on the server's event loop, so it is short, and a failure ("") is kept for a minute rather
 * than asked again on every run.
 */
const versions = new Map<string, { text: string; at: number }>();
const VERSION_RETRY_MS = 60_000;
function versionOf(bin: string, env: NodeJS.ProcessEnv): string {
  let key = bin;
  try {
    key = `${bin}|${fs.statSync(bin).mtimeMs}`;
  } catch {
    // not a file we can stat: keyed by path alone
  }
  const known = versions.get(key);
  if (known && (known.text || Date.now() - known.at < VERSION_RETRY_MS)) return known.text;
  const spec = spawnSpec(bin, ["--version"], process.platform, env);
  // It runs in the server's folder (a project's, where its CLI was run), and needs nothing from it.
  const r = spawnSync(spec.file, spec.args, {
    env: withoutCwdLookup(env),
    encoding: "utf8",
    timeout: 5_000,
    windowsHide: true,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
  });
  const text = r.status === 0 ? String(r.stdout || "").trim() : "";
  versions.set(key, { text, at: Date.now() });
  return text;
}

/**
 * The remote profile a run on notes `seqFrom`..`seqTo` of `s` gets: the page's (`remote()`) when an
 * open note from the hosted page is among them (D3 in .agents/agent-loop-v2.md), else null, the
 * owner's grant. A hosted note discarded or answered already is not the run's to act on.
 */
export function runProfile(
  s: Session,
  seqFrom: number,
  seqTo: number,
  remote: () => RemoteProfile,
): RemoteProfile | null {
  const hosted = s.transcript.some(
    (e) => deliverable(e) && e.remote && !e.doneAt && e.seq >= seqFrom && e.seq <= seqTo,
  );
  return hosted ? remote() : null;
}

/**
 * The open notes a run may take now. With cloud features off (a kill switch) hosted notes wait
 * until they are on again, and only the notes before the first of them run, so no range takes one in.
 */
export function runPool(open: readonly QueuedEntry[], cloudOn: boolean): QueuedEntry[] {
  if (cloudOn) return [...open];
  const firstHosted = Math.min(...open.filter((e) => e.remote).map((e) => e.seq));
  return open.filter((e) => e.seq < firstHosted);
}

/**
 * Whether a run on `pool` is limited to the page (an open hosted note, the `page` profile) and so
 * works in a fresh session of its own: it resumes none the owner or a full-grant run continues, is
 * not seeded with their history, and its own session is not recorded for later runs.
 */
export function isolatedRun(remote: RemoteProfile, pool: readonly QueuedEntry[]): boolean {
  return remote === "page" && pool.some((e) => e.remote);
}

/**
 * The arguments a run adds after the adapter's own. A run that notes from the hosted service
 * started (`profile` set) with the `page` profile gets the adapter's page-only arguments instead
 * of the owner's grant, or, when the harness cannot be limited so, why it does not start. Every
 * other run gets the owner's extra arguments (a command adapter: none).
 */
export function runArgs(
  adapter: Adapter,
  profile: RemoteProfile | null,
  cfg: AdaptersConfig,
  guard: () => string,
): string[] | string {
  if (profile === "page") {
    if (adapter.pageOnly) return adapter.pageOnly(guard());
    return `Notes from the hosted page started this run, and such runs may only run austere-axi's own commands, which ${adapter.id === "command" ? `command adapter ${adapter.bin}` : adapter.id} cannot be limited to (only claude can).`;
  }
  return isHarness(adapter.id) ? extraArgsFor(adapter.id, cfg) : [];
}

/** The environment of a run: the server's, without the markers above, with `AUSTERE_AXI_RUN_ID` and the state dir and port of this server (never the owner key). */
export function runEnv(
  runId: string,
  port: number,
  base: NodeJS.ProcessEnv = process.env,
  page?: string,
  isolated = false,
): NodeJS.ProcessEnv {
  const env = childEnv(base);
  for (const name of INHERITED_SESSION_VARS) delete env[name];
  env.AUSTERE_AXI_RUN_ID = runId;
  // Git Bash on Windows halves runs of backslashes in its argv unless globbing is off; the page
  // guard refuses them anyway, and this keeps a shell from rewriting what it allowed.
  if (process.platform === "win32" && !/\bnoglob\b/.test(env.MSYS ?? ""))
    env.MSYS = [env.MSYS, "noglob"].filter(Boolean).join(" ");
  // The run's page: the CLI's `patch` refuses another (the server scopes the rest by the run id).
  if (page) env.AUSTERE_AXI_RUN_PAGE = page;
  else delete env.AUSTERE_AXI_RUN_PAGE;
  // An isolated run's commands name no session, so it takes no role a later run would resume.
  if (isolated) env.AUSTERE_AXI_RUN_ISOLATED = "1";
  else delete env.AUSTERE_AXI_RUN_ISOLATED;
  env.AUSTERE_AXI_STATE_DIR = stateDir();
  env.AUSTERE_AXI_PORT = String(port);
  return env;
}

/**
 * Put this server's own CLI first on a run's PATH, as `austere-axi`. The prompt tells the agent to
 * run `austere-axi feedback|patch|reply`; without the shim that resolves to whatever is installed
 * globally, which may be an older version that does not register the session or know the flags.
 * Written into `<state>/runs/bin` (0700) on each launch, so it follows the running server.
 */
export function withCliShim(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const dir = path.join(runsDir(), "bin");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (platform === "win32") {
    fs.writeFileSync(
      path.join(dir, "austere-axi.cmd"),
      `@"${process.execPath}" "${CLI_ENTRY}" %*\r\n`,
      { mode: 0o700 },
    );
  }
  // POSIX shells, and Git Bash on Windows (Claude Code's Bash tool there): they skip a `.cmd` and
  // would find a global install's own script instead. Git Bash reads forward-slashed Windows paths.
  const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const posix = (p: string) => (platform === "win32" ? p.replace(/\\/g, "/") : p);
  const file = path.join(dir, "austere-axi");
  fs.writeFileSync(
    file,
    `#!/bin/sh\nexec ${sh(posix(process.execPath))} ${sh(posix(CLI_ENTRY))} "$@"\n`,
    { mode: 0o700 },
  );
  if (platform !== "win32") fs.chmodSync(file, 0o700);
  // Windows spells it `Path`; keep whichever key the environment already uses.
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const delimiter = platform === "win32" ? ";" : ":";
  return { ...env, [key]: env[key] ? `${dir}${delimiter}${env[key]}` : dir };
}

/**
 * What ends the process tree of `pid` on Windows. taskkill is named by its full path: Node looks
 * for a bare name in the working directory first, and the server's is the folder its CLI was run in.
 */
export function taskkillCommand(pid: number, env: NodeJS.ProcessEnv = process.env): ProgramCommand {
  return { cmd: systemProgram("taskkill", env), args: ["/pid", String(pid), "/T", "/F"] };
}

/** Kill a run's whole process tree: its process group (POSIX, the run is spawned detached), `taskkill /T` on Windows. */
export function killTree(pid: number, signal: NodeJS.Signals): void {
  if (process.platform === "win32") {
    const kill = taskkillCommand(pid);
    spawn(kill.cmd, kill.args, { stdio: "ignore", windowsHide: true }).on("error", () => {});
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    // the group is gone
  }
}

/** The start time of `pid` in this OS's process table; null when there is no such process, no table, or it cannot tell. */
export function startOf(pid: number): string | null {
  const p = systemProcessTable()?.info(pid);
  return p && p !== "unreadable" ? p.start : null;
}

export function groupAlive(pid: number): boolean {
  if (process.platform === "win32") return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Whether a process with this pid exists (EPERM: it does, as another user's). */
function pidExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** What `tasklist /FI "PID eq <pid>" /FO CSV /NH` printed, or null when it could not run (or timed out). */
export type Tasklist = (pid: number) => string | null;

/** What lists the process `pid` on Windows, as one CSV row. tasklist is named by its full path, as taskkill is. */
export function tasklistCommand(pid: number, env: NodeJS.ProcessEnv = process.env): ProgramCommand {
  return {
    cmd: systemProgram("tasklist", env),
    args: ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"],
  };
}

function runTasklist(pid: number): string | null {
  const list = tasklistCommand(pid);
  try {
    return execFileSync(list.cmd, list.args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
      windowsHide: true,
    });
  } catch {
    return null;
  }
}

/** The images a run's own process can be when no binary was recorded (a row from before `runs.bin`). */
const RUN_IMAGES = ["cmd.exe", "node.exe", "omp.exe", "copilot.exe", "bun.exe"];

/**
 * Windows has no start time to tell a recorded pid from a later process that reused it, so its
 * image name decides: true when the pid runs the run's own binary (`runs.bin`, the file spawned:
 * `cmd.exe` for a `.cmd` shim; else one a run can be), false when no process has the pid or it runs
 * something else (reused: the run's own process is gone), null when `tasklist` fails.
 */
export function windowsLeftover(
  pid: number,
  bin: string | null,
  tasklist: Tasklist = runTasklist,
): boolean | null {
  const out = tasklist(pid);
  if (out === null) return null;
  // One CSV row per match, `"image","pid",…`; no match prints an INFO line instead.
  const image = out
    .split(/\r?\n/)
    .map((l) => /^"([^"]*)","(\d+)"/.exec(l.trim()))
    .find((m) => m && Number(m[2]) === pid)?.[1];
  if (image === undefined) return false;
  const images = bin ? [bin] : RUN_IMAGES;
  return images.some((i) => i.toLowerCase() === image.toLowerCase());
}

/** What a run's row records of its process. */
type RunProcess = Pick<RunRow, "pid" | "pid_start" | "bin">;

/**
 * Whether a run's recorded process tree still runs though no server owns it, failing safe: true
 * (it is the run's: kill it), false (nothing of it runs), or null (something may, but whether it is
 * the run's cannot be confirmed; the row stays `running`).
 * POSIX: the leader with the recorded start time, or (it exited) the rest of its group, since a pid
 * is not reused while its group lives; a pid that is another process now is not the run's. With no
 * start recorded, or a table that cannot tell, only a group that is gone is an answer (false).
 * Windows has no process table and no start time: the pid's image name decides (windowsLeftover).
 */
function leftoverAlive(run: RunProcess): boolean | null {
  const { pid, pid_start: pidStart } = run;
  if (pid == null) return false;
  if (process.platform === "win32") return windowsLeftover(pid, run.bin);
  const leader = pidStart ? systemProcessTable()?.info(pid) : undefined;
  if (leader && leader !== "unreadable") return leader.start === pidStart;
  if (leader === null) return groupAlive(pid);
  return groupAlive(pid) ? null : false;
}

/**
 * End what is left of a run no server owns (`run stop` without a server): its tree is killed
 * (SIGKILL; `taskkill /T /F` on Windows), then waited for. True once nothing of it runs; false when
 * that cannot be confirmed (leftoverAlive cannot tell, or the tree outlived the kill), so the caller
 * leaves the row `running`.
 */
export async function endLeftover(run: RunProcess): Promise<boolean> {
  const alive = leftoverAlive(run);
  const { pid } = run;
  if (alive !== true || pid == null) return alive !== null;
  killTree(pid, "SIGKILL");
  const still = () => (process.platform === "win32" ? pidExists(pid) : groupAlive(pid));
  for (const deadline = Date.now() + 2000; still();) {
    if (Date.now() >= deadline) return false;
    await sleep(50);
  }
  return true;
}

/** A run in progress. */
interface Running {
  row: RunRow;
  s: Session;
  child: ChildProcess;
  adapter: Adapter;
  built: BuiltCommand;
  /** The session the run resumed or forked, when there was one. */
  from: AgentSessionRow | null;
  /**
   * How the session the run wrote to stands to `from`: a `fork` run's is a fork; any other's
   * continues it, a `same` run that forked an open session (`forksOpen`) too, so the page's
   * `author` follows to it.
   */
  edge: ParentKind;
  /** A run limited to the page in a fresh session: its session is recorded nowhere later runs resume. */
  isolated: boolean;
  /** The sender keys of `from` and the sessions it came from: their own notes are not this run's. */
  ownKeys: string[];
  promptFile: string;
  logFd: number;
  logged: number;
  head: string;
  tail: string;
  stderr: string;
  stopped: boolean;
  timedOut: boolean;
  timer: NodeJS.Timeout;
  done: Promise<void>;
  resolve: () => void;
}

const deliverable = (e: TranscriptEntry): e is QueuedEntry =>
  e.role === "user" && e.seq != null && !e.held && !e.discarded;

/**
 * Why the open notes keep a run from starting (A17), or null: a reviewer's note that has a seq
 * the owner never gave it (no `releasedAt`), as an `--auto` invite, since revoked, gave it. Notes
 * from a hosted page are the hosted page's to release (a hosted `--auto` page is refused as a
 * whole), and the page's own render check is not a reviewer: its notes hold only `render-error`
 * items, which a reviewer cannot send (server.ts keeps a reviewer to annotations, messages and edits),
 * so a reviewer whose invite took that name before it was reserved still counts.
 */
export function unreleasedNotes(open: readonly QueuedEntry[]): string | null {
  const notes = open.filter(
    (e) =>
      e.author &&
      !(
        e.author === RENDER_CHECK_AUTHOR &&
        e.items.length > 0 &&
        e.items.every((i) => i.kind === "render-error")
      ) &&
      !e.releasedAt &&
      !e.remote,
  );
  if (!notes.length) return null;
  const names = [...new Set(notes.map((e) => e.author))].join(", ");
  const [these, them] = notes.length === 1 ? ["A note", "it"] : [`${notes.length} notes`, "them"];
  return `${these} from ${names} reached the inbox without the owner releasing ${them} (an --auto invite, since revoked), and a run reads only notes the owner sent or released, so it does not start (Q3). Answer or discard ${them} on the review page; to have the agent act on one, send it yourself.`;
}

export interface DispatcherOptions {
  db: sqlite.DatabaseSync;
  store: SessionStore;
  /** The port this server listens on: a run's CLI talks to it. */
  port: number;
  log: (...a: unknown[]) => void;
  /** Whether a poll (the page's own or its project's) holds the page. */
  listening: (s: Session) => boolean;
  /** Why the page takes notes no owner sent (Q3, A17), or null. */
  autoConflict: (s: Session) => string | null;
  /** Tell the owner's review pages of the copy (SSE `run`). */
  emit: (artifactId: string, event: RunEvent) => void;
  /** The environment runs start from (tests put fake harnesses on PATH). */
  env?: NodeJS.ProcessEnv;
  /** Whether cloud features are on: a run hosted notes started does not start while they are off. */
  cloudOn?: () => boolean;
}

export class Dispatcher {
  private o: DispatcherOptions;
  private running = new Map<string, Running>();
  /** Copy id → when its debounce ends. */
  private readyAt = new Map<string, number>();
  private timers = new Map<string, NodeJS.Timeout>();
  private intervals: NodeJS.Timeout[] = [];
  private closed = false;
  /** Waiting runs whose wait the owner has heard of: one "Waiting for…" each, not one per recheck. */
  private announced = new Set<string>();

  constructor(o: DispatcherOptions) {
    this.o = o;
  }

  private get db(): sqlite.DatabaseSync {
    return this.o.db;
  }

  private limits(): AttachLimits {
    try {
      return readAttachLimits();
    } catch (err) {
      this.o.log("attach-config", (err as Error).message);
      return { ...DEFAULT_ATTACH_LIMITS };
    }
  }

  /**
   * After a restart: a run that was running or waiting is `interrupted`, and queued once more
   * unless it was itself a requeue. A crashed server's run that still runs is killed first; one
   * whose process may still run but cannot be confirmed as the run's stays `running` (the page takes
   * no other run meanwhile; `run stop` without a server, or the next start, looks again). Old logs
   * and stray prompt files go. Then the timers start.
   */
  start(): void {
    const now = Date.now();
    const stale = this.db
      .prepare("SELECT * FROM runs WHERE status IN ('running', 'waiting_for_session')")
      .all() as unknown as RunRow[];
    const interrupted: string[] = [];
    for (const row of stale) {
      if (row.status === "running" && row.pid != null) {
        const alive = leftoverAlive(row);
        if (alive === null) {
          this.o.log("run-orphan-unconfirmed", row.id, `pid=${row.pid}`);
          continue;
        }
        // A server that crashed left its run running: that tree goes before a replacement can start on the page.
        if (alive) {
          killTree(row.pid, "SIGKILL");
          this.o.log("run-orphan-killed", row.id, `pid=${row.pid}`);
        }
      }
      interrupted.push(row.id);
      this.db
        .prepare("UPDATE runs SET status = 'interrupted', ended_at = ? WHERE id = ?")
        .run(now, row.id);
      if (row.requeued_from || !row.artifact_id) continue;
      this.db
        .prepare(
          "INSERT INTO runs (id, kind, artifact_id, project_id, seq_from, seq_to, status, requeued_from) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?)",
        )
        .run(
          newRunId(),
          row.kind,
          row.artifact_id,
          row.project_id,
          row.seq_from,
          row.seq_to,
          row.id,
        );
    }
    if (interrupted.length) this.o.log("runs-interrupted", interrupted.join(","));
    this.sweep(true);
    const { recheckMs } = this.limits();
    this.intervals.push(
      setInterval(() => this.recheck(false), Math.min(PID_CHECK_MS, recheckMs)),
      setInterval(() => this.recheck(true), recheckMs),
      setInterval(() => this.sweep(false), DAY_MS),
    );
    for (const t of this.intervals) t.unref();
    setImmediate(() => this.pump());
  }

  /**
   * Stop the timers and kill every run's process tree; resolves once the trees are gone (SIGKILL
   * after SHUTDOWN_GRACE_MS for what ignores SIGTERM), so a stopping server keeps the state dir until
   * no harness it started can still write the page. Their rows stay `running`: the next start marks
   * them interrupted and queues them again (finish leaves a closed dispatcher's rows alone).
   */
  async close(): Promise<void> {
    this.closed = true;
    for (const t of this.intervals) clearInterval(t);
    for (const t of this.timers.values()) clearTimeout(t);
    const runs = [...this.running.values()];
    const pids: number[] = [];
    for (const r of runs) {
      clearTimeout(r.timer);
      if (r.child.pid) {
        killTree(r.child.pid, "SIGTERM");
        pids.push(r.child.pid);
      }
    }
    if (!runs.length) return;
    for (
      const deadline = Date.now() + SHUTDOWN_GRACE_MS;
      pids.some(groupAlive) && Date.now() < deadline;
    )
      await sleep(50);
    for (const pid of pids) if (groupAlive(pid)) killTree(pid, "SIGKILL");
    for (const deadline = Date.now() + 500; pids.some(groupAlive) && Date.now() < deadline;)
      await sleep(50);
    // Windows has no group to probe (taskkill /T /F ends the tree): wait for the runs' own exit.
    await Promise.race([Promise.all(runs.map((r) => r.done)), sleep(500)]);
  }

  /** Logs older than 30 days go; at start, prompt files a crash left behind go too. */
  private sweep(atStart: boolean): void {
    let dir: string;
    try {
      dir = runsDir();
    } catch {
      return;
    }
    const cutoff = Date.now() - LOG_DAYS * DAY_MS;
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      try {
        if ((atStart && name.endsWith(".prompt")) || fs.statSync(file).mtimeMs < cutoff)
          fs.unlinkSync(file);
      } catch {
        // gone already
      }
    }
  }

  // ── triggers ──

  /**
   * A note on `s` got a seq because the owner sent or released it, and no poll held the page
   * (the server reads that before the poll is answered). With attach on, a run is queued (one
   * per copy; a note while one runs queues the next), and starts after the debounce.
   */
  noteSeq(s: Session): void {
    if (this.closed || effectiveAttach(this.db, s.id).state !== "on") return;
    const seq = Math.max(0, ...s.transcript.filter(deliverable).map((e) => e.seq));
    const pending = this.db
      .prepare(
        "SELECT * FROM runs WHERE artifact_id = ? AND status IN ('queued', 'waiting_for_session') ORDER BY rowid LIMIT 1",
      )
      .get(s.id) as unknown as RunRow | undefined;
    if (pending)
      this.db
        .prepare("UPDATE runs SET seq_to = MAX(COALESCE(seq_to, 0), ?) WHERE id = ?")
        .run(seq, pending.id);
    else {
      this.db
        .prepare(
          "INSERT INTO runs (id, kind, artifact_id, project_id, seq_from, seq_to, status) VALUES (?, 'note', ?, ?, ?, ?, 'queued')",
        )
        .run(newRunId(), s.id, this.o.store.projectIdOf(s), seq, seq);
    }
    const { debounceMs } = this.limits();
    this.readyAt.set(s.id, Date.now() + debounceMs);
    clearTimeout(this.timers.get(s.id));
    const t = setTimeout(() => {
      this.timers.delete(s.id);
      this.pump();
    }, debounceMs);
    t.unref();
    this.timers.set(s.id, t);
  }

  /**
   * Cloud features are on again: a page with an open hosted note that waited for them (a run
   * that ended `cloud_off`, or one that ran only the local notes before it) gets a run queued,
   * as a note would (noteSeq does nothing with attach off, nor while a run is queued already).
   */
  cloudBack(): void {
    const ids = this.db
      .prepare(
        `SELECT artifact_id FROM notes WHERE remote_id IS NOT NULL AND done_at IS NULL
         UNION SELECT artifact_id FROM runs r WHERE reason = 'cloud_off' AND artifact_id IS NOT NULL
           AND rowid = (SELECT MAX(rowid) FROM runs WHERE artifact_id = r.artifact_id)`,
      )
      .all() as { artifact_id: string }[];
    for (const { artifact_id } of ids) {
      const s = this.o.store.get(artifact_id);
      if (s && s.transcript.some((e) => deliverable(e) && !e.doneAt)) this.noteSeq(s);
    }
  }

  /**
   * The sender keys (`<harness>:<sessionId>`) of the session a running run resumed or forked and
   * of the sessions it came from, or none: their own notes are not the run's to read or answer.
   * Read from the run's row (`agent_session_id` is that session while it runs), so a run a restart
   * could not confirm ended, which is in no dispatcher's `running`, gets them too.
   */
  resumedSender(runId: unknown): string[] {
    const row = this.runningRow(runId);
    const from = row?.agent_session_id ? sessionRow(this.db, row.agent_session_id) : null;
    return from ? sessionLineage(this.db, from) : [];
  }

  /**
   * Whether `runId` is a running isolated run: its session takes no role on any page. A `running`
   * row this dispatcher does not own (a restart could not confirm its process ended) counts as
   * one: no finish here records its session, so nothing a later run resumes ever names it.
   */
  isolated(runId: unknown): boolean {
    if (!this.runningRow(runId)) return false;
    const r = this.running.get(runId as string);
    return r ? r.isolated : true;
  }

  /** The row of note run `runId` while it is `running`, else null (trigger runs are not this dispatcher's). */
  private runningRow(runId: unknown): Pick<RunRow, "agent_session_id"> | null {
    if (typeof runId !== "string" || !runId) return null;
    const row = this.db
      .prepare(
        "SELECT agent_session_id FROM runs WHERE id = ? AND kind = 'note' AND status = 'running'",
      )
      .get(runId) as Pick<RunRow, "agent_session_id"> | undefined;
    return row ?? null;
  }

  /** A poll arrived for `s`, or a woken agent session took its notes: a run that has not started is not needed. */
  pollArrived(
    s: Session,
    message = "An agent started polling the page: the notes go to it.",
  ): void {
    const rows = this.db
      .prepare(
        "SELECT * FROM runs WHERE artifact_id = ? AND status IN ('queued', 'waiting_for_session')",
      )
      .all(s.id) as unknown as RunRow[];
    for (const row of rows) this.end(row, "stopped", "listener", message);
  }

  /**
   * The owner stops the page's runs: a running one is killed with its process tree, queued and
   * waiting ones end. A `running` row no dispatcher owns (one a restart could not confirm ended) is
   * killed as `run stop` without a server does, and stays `running` while that cannot be confirmed.
   * Resolves when no child is left, with how many runs it stopped.
   */
  async stop(artifactId: string): Promise<number> {
    const rows = this.db
      .prepare(
        "SELECT * FROM runs WHERE artifact_id = ? AND status IN ('queued', 'waiting_for_session', 'running')",
      )
      .all(artifactId) as unknown as RunRow[];
    const waits: Promise<void>[] = [];
    let stopped = 0;
    for (const row of rows) {
      const r = this.running.get(row.id);
      if (r) {
        r.stopped = true;
        this.kill(r);
        waits.push(r.done);
      } else if (row.status === "running" && !(await endLeftover(row))) {
        this.o.log("run-orphan-unconfirmed", row.id, `pid=${row.pid}`);
        continue;
      } else this.end(row, "stopped", "stopped", "Stopped by the owner.");
      stopped++;
    }
    await Promise.all(waits);
    return stopped;
  }

  /**
   * The owner retries the page's last run when it failed: its notes are queued once more, with no
   * debounce. Retry is the owner's act only; a failed run is never retried on its own. Returns the
   * new run, or why there is nothing to retry.
   */
  retry(artifactId: string): { run: RunRow } | { error: string } {
    if (this.closed) return { error: "the server is stopping" };
    if (effectiveAttach(this.db, artifactId).state !== "on")
      return { error: "attach is off for this page: turn it on first" };
    const last = this.db
      .prepare("SELECT * FROM runs WHERE artifact_id = ? ORDER BY rowid DESC LIMIT 1")
      .get(artifactId) as unknown as RunRow | undefined;
    if (!last || last.status !== "failed")
      return {
        error: last ? `the last run is ${last.status}, not failed` : "this page has no run yet",
      };
    const id = newRunId();
    this.db
      .prepare(
        "INSERT INTO runs (id, kind, artifact_id, project_id, seq_from, seq_to, status) VALUES (?, 'note', ?, ?, ?, ?, 'queued')",
      )
      .run(id, artifactId, last.project_id, last.seq_from, last.seq_to);
    this.readyAt.delete(artifactId);
    this.emit(id, { message: `Retrying run ${last.id}.` });
    setImmediate(() => this.pump());
    return { run: getRun(this.db, id) as RunRow };
  }

  // ── scheduling ──

  /** End a run that is not running now, with its reason in its log and in the event. */
  private end(row: RunRow, status: RunStatus, reason: RunReasonCode, message: string): void {
    let logFile = row.log_file;
    try {
      logFile ??= path.join(runsDir(), `${row.id}.log`);
      fs.appendFileSync(logFile, `[austere-axi] ${status} (${reason}): ${message}\n`, {
        mode: 0o600,
      });
    } catch {
      logFile = row.log_file;
    }
    this.announced.delete(row.id);
    this.db
      .prepare("UPDATE runs SET status = ?, reason = ?, ended_at = ?, log_file = ? WHERE id = ?")
      .run(status, reason, Date.now(), logFile, row.id);
    this.emit(row.id, { message });
    this.o.log("run", row.id, status, reason);
  }

  private emit(id: string, extra: Omit<RunEvent, "run"> = {}): void {
    const row = getRun(this.db, id);
    if (row?.artifact_id) this.o.emit(row.artifact_id, { run: summary(row), ...extra });
  }

  /** This dispatcher's run that is using `session` now: one started on it, or one resuming its harness session id. */
  private holderOf(session: AgentSessionRow): Running | null {
    for (const r of this.running.values()) {
      if (
        r.row.agent_session_id === session.id ||
        (r.adapter.id === session.harness && r.built.sessionId === session.session_id)
      )
        return r;
    }
    return null;
  }

  /** Waiting runs look again: now and then their session (exited, or this dispatcher's run on it ended → run), and every `recheckMs` everything. */
  private recheck(full: boolean): void {
    if (this.closed) return;
    const rows = this.db
      .prepare("SELECT * FROM runs WHERE status = 'waiting_for_session'")
      .all() as unknown as RunRow[];
    let changed = full;
    for (const row of rows) {
      const s = row.artifact_id ? this.o.store.get(row.artifact_id) : null;
      const session = row.agent_session_id ? sessionRow(this.db, row.agent_session_id) : null;
      if (
        !full &&
        s &&
        session &&
        (this.holderOf(session) || liveness(session) === "alive") &&
        !this.o.listening(s)
      )
        continue;
      // Back to the queue; pump decides again (and waits again if the session still runs).
      this.db.prepare("UPDATE runs SET status = 'queued' WHERE id = ?").run(row.id);
      changed = true;
    }
    if (changed) this.pump();
  }

  /** Start what can start: every queued run whose debounce is over, one per copy, up to maxConcurrent. */
  private pump(): void {
    if (this.closed) return;
    const limits = this.limits();
    const now = Date.now();
    const queued = this.db
      .prepare("SELECT * FROM runs WHERE status = 'queued' AND kind = 'note' ORDER BY rowid")
      .all() as unknown as RunRow[];
    const busy = this.db.prepare(
      "SELECT 1 FROM runs WHERE artifact_id = ? AND status IN ('running', 'waiting_for_session') LIMIT 1",
    );
    for (const row of queued) {
      const artifactId = row.artifact_id as string;
      if ((this.readyAt.get(artifactId) ?? 0) > now || busy.get(artifactId)) continue;
      const s = this.o.store.get(artifactId);
      if (!s) {
        this.db.prepare("DELETE FROM runs WHERE id = ?").run(row.id);
        continue;
      }
      const setting = effectiveAttach(this.db, s.id);
      if (setting.state !== "on") {
        this.end(row, "stopped", "attach_off", "Attach was turned off before the run started.");
        continue;
      }
      if (this.o.listening(s)) {
        this.end(row, "stopped", "listener", "An agent is polling the page: the notes go to it.");
        continue;
      }
      const openNotes = s.transcript.filter((e): e is QueuedEntry => deliverable(e) && !e.doneAt);
      if (!openNotes.length) {
        this.end(row, "stopped", "answered", "Every note on the page is answered already.");
        continue;
      }
      const conflict = this.o.autoConflict(s);
      if (conflict) {
        this.end(
          row,
          "failed",
          "auto_conflict",
          `${conflict}; a run reads only notes the owner sent or released, so it does not start (Q3). Run \`austere-axi attach off\` for the page, or publish or share it without --auto.`,
        );
        continue;
      }
      const unreleased = unreleasedNotes(openNotes);
      if (unreleased) {
        this.end(row, "failed", "auto_conflict", unreleased);
        continue;
      }
      let open = openNotes.map((e) => e.seq);
      const started = Number(
        (
          this.db
            .prepare("SELECT COUNT(*) AS n FROM runs WHERE artifact_id = ? AND started_at >= ?")
            .get(artifactId, now - HOUR_MS) as { n: number }
        ).n,
      );
      if (started >= limits.runsPerHour) {
        this.end(
          row,
          "failed",
          "rate_limit",
          `${started} runs started on this page in the last hour; the limit is ${limits.runsPerHour} (runsPerHour in ${attachFile()}). The notes wait in the inbox.`,
        );
        continue;
      }
      const pool = runPool(openNotes, !this.o.cloudOn || this.o.cloudOn());
      if (!pool.length) {
        this.end(
          row,
          "stopped",
          "cloud_off",
          "The first open note came from the hosted page, and cloud features are off: it and the notes after it wait until cloud features are on again (`austere-axi cloud on`, or Settings), which starts their run.",
        );
        continue;
      }
      let isolated = isolatedRun(setting.remote, pool);
      const resolved = resolveTarget(this.db, s.id, setting);
      const fresh: RunTarget = { mode: "new", harness: resolved.harness, session: null };
      let target: RunTarget = isolated ? fresh : resolved;
      // A session is never started by its own note (`note`): the run would resume, or fork, the
      // sender or a session that came from it. Only notes from others count.
      const resumes = isolated
        ? null
        : target.mode === "new"
          ? this.dispatcherSession(s.id, target.harness)
          : target.session;
      open = pool.map((e) => e.seq);
      if (resumes) {
        const caller = { harness: resumes.harness, sessionId: resumes.session_id };
        const lineage = sessionLineage(this.db, resumes);
        // What that session may read (store.feedback with these keys): not its own notes, and
        // nothing after the first of them still unread, which is another session's to read first.
        const mine = (e: QueuedEntry): boolean => this.o.store.sentBy(e, lineage);
        const firstOwn = Math.min(
          ...pool.filter((e) => mine(e) && e.seq > s.ackedSeq).map((e) => e.seq),
        );
        if (!pool.some((e) => !mine(e))) {
          this.end(
            row,
            "stopped",
            "answered",
            `The open notes are from ${noteAuthor(caller)}, the session this run would resume, or one it came from; a session is not started by its own note.`,
          );
          continue;
        }
        if (pool.some((e) => !mine(e) && e.seq > firstOwn)) {
          // Notes wait behind that session's own unread note, which it may not read: the run
          // starts a fresh session of its own (another agent, so it may take that note too),
          // resumes nothing and is recorded nowhere.
          isolated = true;
          target = fresh;
        } else open = pool.filter((e) => !mine(e)).map((e) => e.seq);
      }
      let forked = false;
      if (target.mode === "same" && target.session) {
        // Busy when this dispatcher runs on it (another page, the same author session), else when its own process still runs.
        const holder = this.holderOf(target.session);
        const live = holder ? "alive" : liveness(target.session);
        // A harness that forks an open session only waits for this dispatcher's own run on it.
        const forks = !holder && live !== "exited" && this.forksOpen(target.harness);
        if (live === "unknown" && !forks) {
          this.end(
            row,
            "failed",
            "session_unknown",
            `Cannot tell whether ${target.session.harness} session ${target.session.session_id} is still open (no harness process was recorded for it), and resuming an open session is unsafe. Choose fork, or new, for this page.`,
          );
          continue;
        }
        if (live === "alive" && !forks) {
          this.park(row, target.session, target, setting.model, holder);
          continue;
        }
        forked = forks;
      }
      if (this.running.size >= limits.maxConcurrent) continue;
      try {
        const run: RunTarget = forked ? { ...target, mode: "fork" } : target;
        this.launch(
          row,
          s,
          run,
          setting.model,
          Math.min(...open),
          Math.max(...open),
          sessionEdge(target.mode),
          isolated,
        );
      } catch (err) {
        // launch ends its run itself on every failure it knows; this keeps the server up, and no row stuck, on one it does not.
        this.o.log("run-launch", row.id, (err as Error).message);
        const current = getRun(this.db, row.id);
        if (
          current &&
          !this.running.has(row.id) &&
          (current.status === "queued" || current.status === "running")
        )
          this.end(
            current,
            "failed",
            "unavailable",
            `Could not start the run: ${(err as Error).message}`,
          );
      }
    }
  }

  /** Wait for `session` to be free (a run of this dispatcher, or its own process, holds it): announced once per run. */
  private park(
    row: RunRow,
    session: AgentSessionRow,
    target: Pick<RunTarget, "harness" | "mode">,
    model: string | null,
    holder: Running | null,
  ): void {
    this.db
      .prepare(
        "UPDATE runs SET status = 'waiting_for_session', agent_session_id = ?, harness = ?, mode = ?, model = ? WHERE id = ?",
      )
      .run(session.id, target.harness, target.mode, model, row.id);
    if (this.announced.has(row.id)) return;
    this.announced.add(row.id);
    const why = holder ? `run ${holder.row.id} is using it` : "it is still running";
    this.emit(row.id, {
      message: `Waiting for ${target.harness} session ${session.session_id} to be free: ${why}.`,
    });
  }

  /** Whether `harness` forks a session that may be open elsewhere (Adapter.forksOpen); false when adapters.json cannot be read. */
  private forksOpen(harness: string): boolean {
    try {
      return !!adapterFor(harness, readAdapters())?.forksOpen;
    } catch {
      return false;
    }
  }

  /** The session the first `new` run on this copy made with this harness, followed through continuations (A18). */
  private dispatcherSession(artifactId: string, harness: string): AgentSessionRow | null {
    const prior = this.db
      .prepare(
        "SELECT agent_session_id FROM runs WHERE artifact_id = ? AND mode = 'new' AND harness = ? AND agent_session_id IS NOT NULL ORDER BY started_at DESC, rowid DESC LIMIT 1",
      )
      .get(artifactId, harness) as { agent_session_id: string } | undefined;
    const row = prior ? sessionRow(this.db, prior.agent_session_id) : null;
    return row ? newestContinuation(this.db, row) : null;
  }

  private launch(
    row: RunRow,
    s: Session,
    target: RunTarget,
    model: string | null,
    seqFrom: number,
    seqTo: number,
    edge: ParentKind,
    isolated = false,
  ): void {
    const fail = (reason: RunReasonCode, message: string) => {
      this.db
        .prepare(
          "UPDATE runs SET harness = ?, mode = ?, model = ?, agent_session_id = ?, seq_from = ?, seq_to = ? WHERE id = ?",
        )
        .run(
          target.harness,
          target.mode,
          model,
          target.session?.id ?? null,
          seqFrom,
          seqTo,
          row.id,
        );
      this.end(row, "failed", reason, message);
    };
    let adapter: Adapter | null;
    try {
      adapter = adapterFor(target.harness, readAdapters());
    } catch (err) {
      return fail("config", (err as Error).message);
    }
    if (!adapter)
      return fail(
        "unavailable",
        `No adapter named ${target.harness}: a harness (omp, copilot, claude, codex, opencode) or a command set with \`austere-axi adapter set\`.`,
      );
    let fileLimits: AttachLimits;
    try {
      fileLimits = readAttachLimits();
    } catch (err) {
      return fail("config", (err as Error).message);
    }
    const env = runEnv(row.id, this.o.port, this.o.env ?? process.env, s.file, isolated);
    const bin = findOnPath(adapter.bin, env);
    if (!bin) return fail("unavailable", `${adapter.bin} not found on PATH.`);
    const cap = capabilitiesOf(adapter, env)[target.mode];
    if (!cap.ok)
      return fail(
        "unsupported",
        `${target.harness} cannot run mode ${target.mode}: ${cap.reason}.`,
      );

    // A run that hosted notes started gets the page's remote profile (D3 in .agents/agent-loop-v2.md).
    const profile = runProfile(s, seqFrom, seqTo, () => effectiveAttach(this.db, s.id).remote);
    // `cloud off` is a kill switch: a run queued, or waiting for its session, from hosted notes
    // before it was turned off does not start after.
    if (profile && this.o.cloudOn && !this.o.cloudOn())
      return fail(
        "cloud_off",
        "Notes from the hosted page started this run, and cloud features are off. Turn them on (`austere-axi cloud on`, or Settings) and send the notes again to run on them.",
      );
    let extraArgs: string[];
    try {
      const args = runArgs(adapter, profile, readAdapters(), () =>
        writePageGuard(path.join(runsDir(), "bin"), [s.file]),
      );
      if (typeof args === "string")
        return fail(
          "profile",
          `${args} To give such runs the full grant, run at a terminal: \`austere-axi attach on ${s.file} --remote full\`.`,
        );
      const min = profile === "page" ? adapter.pageOnlyMinVersion : undefined;
      if (min) {
        const version = versionOf(bin, env);
        if (!versionAtLeast(version, min))
          return fail(
            "profile",
            `Notes from the hosted page started this run, and limiting ${adapter.bin} to austere-axi's own commands needs version ${min} or later (older ones let a call through when the guard cannot run); found ${version || "no readable version"}. Update it, or give such runs the full grant at a terminal: \`austere-axi attach on ${s.file} --remote full\`.`,
          );
      }
      extraArgs = args;
    } catch (err) {
      return fail("config", (err as Error).message);
    }

    // A `new` run resumes the session the dispatcher's first `new` run on this page made (A18).
    let from = target.session;
    let buildMode = target.mode;
    if (target.mode === "new" && adapter.id !== "command" && !isolated) {
      from = this.dispatcherSession(s.id, target.harness);
      if (from) {
        // Now a resume of that session: it waits, as a `same` run does, while a run of this
        // dispatcher or a harness process (one that resumed it since and registered) holds it.
        // A session nobody can observe (no process recorded, as the dispatcher records its own) is free.
        const holder = this.holderOf(from);
        const live = holder ? "alive" : liveness(from);
        const open = !holder && live !== "exited" && !!adapter.forksOpen;
        if (!open && (live === "alive" || (live === "unknown" && from.pid != null)))
          return this.park(row, from, target, model, holder);
        buildMode = open ? "fork" : "same";
      }
    }
    // The run's files: a failure here (a full disk, a runs dir it cannot write) fails the run, not the server.
    let promptFile: string;
    let logFile: string;
    const discardPrompt = () => {
      try {
        fs.rmSync(promptFile, { force: true });
      } catch {
        // the next start sweeps it
      }
    };
    let childEnvVars: NodeJS.ProcessEnv;
    try {
      const dir = runsDir();
      promptFile = path.join(dir, `${row.id}.prompt`);
      logFile = path.join(dir, `${row.id}.log`);
      fs.writeFileSync(promptFile, runPrompt({ file: s.file, cursor: seqTo }), { mode: 0o600 });
      childEnvVars = withCliShim(env);
    } catch (err) {
      return fail(
        "unavailable",
        `Could not write the run's prompt file: ${(err as Error).message}`,
      );
    }
    const art = this.db.prepare("SELECT root FROM artifacts WHERE id = ?").get(s.id) as
      | { root: string | null }
      | undefined;
    const cwd = art?.root && fs.existsSync(art.root) ? art.root : path.dirname(s.file);
    const runLimits: Limits = {};
    if (fileLimits.maxCost !== undefined) runLimits.maxCost = fileLimits.maxCost;
    else if (profile === "page") runLimits.maxCost = PAGE_MAX_COST;
    if (fileLimits.maxAiCredits !== undefined) runLimits.maxAiCredits = fileLimits.maxAiCredits;
    let built: BuiltCommand;
    try {
      built = adapter.build({
        mode: buildMode,
        sessionId: from?.session_id,
        sessionCwd: from?.cwd && fs.existsSync(from.cwd) ? from.cwd : undefined,
        model: model ?? undefined,
        promptFile,
        cwd,
        limits: runLimits,
        extraArgs,
      });
    } catch (err) {
      discardPrompt();
      return fail(
        err instanceof AdapterError && err.code === "missing_session"
          ? "unavailable"
          : "unsupported",
        (err as Error).message,
      );
    }

    let logFd: number | undefined;
    let promptFd: number;
    try {
      logFd = fs.openSync(logFile, "a", 0o600);
      promptFd = fs.openSync(promptFile, "r");
    } catch (err) {
      if (logFd !== undefined) fs.closeSync(logFd);
      discardPrompt();
      return fail("unavailable", `Could not open the run's files: ${(err as Error).message}`);
    }
    this.announced.delete(row.id);
    // A .cmd shim on Windows runs through cmd.exe (spawnSpec); the prompt stays on stdin either way.
    const spec = spawnSpec(bin, built.args, process.platform, env);
    // The row as it now stands: the run keeps this copy, so nothing after the spawn reads the database
    // before the child is owned. `bin` is the image its process runs (Windows restart recovery checks it).
    const started: RunRow = {
      ...row,
      status: "running",
      started_at: Date.now(),
      harness: target.harness,
      mode: target.mode,
      model,
      agent_session_id: from?.id ?? null,
      seq_from: seqFrom,
      seq_to: seqTo,
      log_file: logFile,
      reason: null,
      bin: path.basename(spec.file),
    };
    this.db
      .prepare(
        "UPDATE runs SET status = 'running', started_at = ?, harness = ?, mode = ?, model = ?, agent_session_id = ?, seq_from = ?, seq_to = ?, log_file = ?, reason = NULL, bin = ? WHERE id = ?",
      )
      .run(
        started.started_at,
        started.harness,
        started.mode,
        started.model,
        started.agent_session_id,
        seqFrom,
        seqTo,
        logFile,
        started.bin,
        row.id,
      );
    let child: ChildProcess;
    try {
      child = spawn(spec.file, spec.args, {
        cwd: built.cwd,
        env: { ...childEnvVars, ...built.env },
        stdio: [promptFd, "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
        windowsVerbatimArguments: spec.windowsVerbatimArguments,
      });
    } catch (err) {
      fs.closeSync(logFd);
      discardPrompt();
      return this.end(
        { ...row, log_file: logFile },
        "failed",
        "unavailable",
        `Could not start ${bin}: ${(err as Error).message}`,
      );
    } finally {
      fs.closeSync(promptFd);
    }
    // From here the child is this dispatcher's before anything that can fail: in `running` (stop and
    // close find it), with its timeout and its exit and error handlers; a later step that throws kills
    // it, and it ends through the normal path (finish).
    const { promise: done, resolve } = Promise.withResolvers<void>();
    const r: Running = {
      row: started,
      s,
      child,
      adapter,
      built,
      from,
      edge,
      isolated,
      ownKeys: from ? sessionLineage(this.db, from) : [],
      promptFile,
      logFd,
      logged: 0,
      head: "",
      tail: "",
      stderr: "",
      stopped: false,
      timedOut: false,
      timer: setTimeout(() => {
        r.timedOut = true;
        this.kill(r);
      }, fileLimits.maxMinutes * 60_000),
      done,
      resolve,
    };
    this.running.set(row.id, r);
    const write = (chunk: Buffer) => {
      if (r.logged >= LOG_CAP) return;
      const room = LOG_CAP - r.logged;
      const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
      try {
        fs.writeSync(r.logFd, part);
        r.logged += part.length;
        if (r.logged >= LOG_CAP) fs.writeSync(r.logFd, "\n[austere-axi] log truncated at 1 MB\n");
      } catch {
        r.logged = LOG_CAP;
      }
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      write(chunk);
      const text = chunk.toString("utf8");
      if (r.head.length < OUTPUT_KEEP) r.head += text.slice(0, OUTPUT_KEEP - r.head.length);
      r.tail = (r.tail + text).slice(-OUTPUT_KEEP);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      write(chunk);
      r.stderr = (r.stderr + chunk.toString("utf8")).slice(-OUTPUT_KEEP);
    });
    let exited = false;
    child.on("error", (err) => {
      if (exited) return;
      exited = true;
      write(Buffer.from(`[austere-axi] could not start ${bin}: ${err.message}\n`));
      this.finish(r, null, "unavailable");
    });
    child.on("exit", (code) => {
      if (exited) return;
      exited = true;
      // Output still in the pipes comes before the verdict; a background job that keeps them open does not hold it up.
      let finished = false;
      const settle = () => {
        if (finished) return;
        finished = true;
        child.stdout?.destroy();
        child.stderr?.destroy();
        this.finish(r, code, null);
      };
      child.once("close", settle);
      setTimeout(settle, 2000).unref();
    });
    try {
      // The run's process, for a restart after a crash (start) or an offline `run stop`; its group is the run's tree on POSIX.
      if (child.pid)
        this.db
          .prepare("UPDATE runs SET pid = ?, pid_start = ? WHERE id = ?")
          .run(child.pid, startOf(child.pid), row.id);
      this.o.log("run", row.id, "running", target.harness, buildMode, `seq=${seqFrom}..${seqTo}`);
      this.emit(row.id);
    } catch (err) {
      // A run that cannot be recorded or announced must not go on unseen.
      this.o.log("run-start", row.id, (err as Error).message);
      write(
        Buffer.from(
          `[austere-axi] could not record the run's start, so it is stopped: ${(err as Error).message}\n`,
        ),
      );
      this.kill(r);
    }
  }

  /** SIGTERM to the run's process tree, SIGKILL after 5 s for what is left. */
  private kill(r: Running): void {
    const pid = r.child.pid;
    if (!pid) return;
    killTree(pid, "SIGTERM");
    setTimeout(() => {
      if (groupAlive(pid)) killTree(pid, "SIGKILL");
    }, KILL_GRACE_MS).unref();
  }

  /** Judge a finished run, record the session it wrote to, and start what waits. */
  private finish(r: Running, code: number | null, forced: RunReasonCode | null): void {
    clearTimeout(r.timer);
    this.running.delete(r.row.id);
    try {
      fs.rmSync(r.promptFile, { force: true });
    } catch {
      // the next start sweeps it
    }
    if (this.closed) {
      // close() killed it: the row stays `running`, so the next start marks it interrupted and
      // queues it again; a server that is stopping does not judge it (nor overwrite a newer server's row).
      try {
        fs.closeSync(r.logFd);
      } catch {
        // closed already
      }
      r.resolve();
      return;
    }
    const stdout =
      r.head.length + r.tail.length <= OUTPUT_KEEP || r.tail.startsWith(r.head)
        ? r.tail
        : `${r.head}\n${r.tail}`;
    const result = r.adapter.readResult({ stdout, stderr: r.stderr, exitCode: code });
    // Only a session the output names: a minted id the harness never confirmed was never made (A18).
    const agentSessionId = this.recordSession(r, result.sessionId);
    const { row, s } = r;
    let status: RunStatus = "done";
    let reason: RunReasonCode | null = null;
    let message: string | undefined;
    if (r.stopped) [status, reason, message] = ["stopped", "stopped", "Stopped by the owner."];
    else if (forced) [status, reason] = ["failed", forced];
    else if (r.timedOut)
      [status, reason, message] = [
        "failed",
        "timeout",
        `The run passed its time limit and was killed.`,
      ];
    else if (result.reason) [status, reason] = ["failed", result.reason];
    else if (code !== 0)
      [status, reason, message] = [
        "failed",
        "exit",
        `The harness exited with ${code ?? "a signal"}.`,
      ];
    else {
      const from = row.seq_from ?? 0;
      const to = row.seq_to ?? 0;
      // A note the resumed session (or one it came from) sent is not the run's to answer (as in pump).
      const missing = s.transcript.filter(
        (e): e is QueuedEntry =>
          deliverable(e) &&
          e.seq >= from &&
          e.seq <= to &&
          !e.doneAt &&
          !this.o.store.sentBy(e, r.ownKeys),
      );
      if (missing.length)
        [status, reason, message] = [
          "failed",
          "no_reply",
          "The harness exited without replying to the notes (a harness that denies writes still exits 0; see `austere-axi adapter list`).",
        ];
    }
    try {
      if (message) fs.writeSync(r.logFd, `[austere-axi] ${status} (${reason}): ${message}\n`);
      fs.closeSync(r.logFd);
    } catch {
      // the log is best effort
    }
    // An exit handler must not throw (it would take the server down): a verdict that cannot be
    // written leaves the row `running`, for the next start's recovery to interrupt and requeue.
    try {
      this.db
        .prepare(
          "UPDATE runs SET status = ?, reason = ?, exit_code = ?, ended_at = ?, agent_session_id = COALESCE(?, agent_session_id) WHERE id = ?",
        )
        .run(status, reason, code, Date.now(), agentSessionId, row.id);
      this.o.log("run", row.id, status, reason ?? "", `exit=${code}`);
      this.emit(row.id, status === "done" ? {} : { message, tail: logTail(row.log_file) });
    } catch (err) {
      this.o.log("run-finish", row.id, (err as Error).message);
    }
    r.resolve();
    this.pump();
  }

  /**
   * The session a run wrote to, recorded in the registry and linked to the copy as `editor`: a
   * new session the dispatcher made (A18), or one that continues or forks the requested one (A14).
   * Returns its `agent_sessions.id`, or null when the run named none.
   */
  private recordSession(r: Running, sessionId: string | undefined): string | null {
    if (!sessionId || !isHarness(r.adapter.id) || r.isolated) return null;
    try {
      if (r.from) {
        if (r.from.session_id === sessionId) return r.from.id;
        const next = recordContinuation(this.db, r.from.id, sessionId, r.edge);
        linkPage(this.db, r.s.id, next.id, "editor");
        return next.id;
      }
      const now = Date.now();
      const start = r.child.pid ? startOf(r.child.pid) : null;
      const row = this.db
        .prepare(
          `INSERT INTO agent_sessions (id, harness, session_id, cwd, model, pid, pid_start, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(harness, session_id) DO UPDATE SET last_seen = MAX(agent_sessions.last_seen, excluded.last_seen)
           RETURNING id`,
        )
        .get(
          crypto.randomBytes(6).toString("hex"),
          r.adapter.id,
          sessionId,
          r.built.cwd,
          r.row.model,
          start ? (r.child.pid ?? null) : null,
          start,
          now,
          now,
        ) as { id: string };
      linkPage(this.db, r.s.id, row.id, "editor");
      return row.id;
    } catch (err) {
      this.o.log("run-session", r.row.id, (err as Error).message);
      return null;
    }
  }
}

function sessionRow(db: sqlite.DatabaseSync, id: string): AgentSessionRow | null {
  return (
    (db.prepare("SELECT * FROM agent_sessions WHERE id = ?").get(id) as unknown as
      | AgentSessionRow
      | undefined) ?? null
  );
}

export function newRunId(): string {
  return `r${crypto.randomBytes(6).toString("hex")}`;
}
