// Harness adapters: turn (mode, session, model, prompt) into one command line per
// harness, and read the session id of the run back from its output. The argv of each harness
// is in docs/cli.md "Adapters". An adapter only builds and
// parses: the dispatcher spawns, times out and logs.

/** A harness an agent session can run in. */
export type HarnessId = "omp" | "copilot" | "claude" | "codex" | "opencode";

/** What a configured adapter is: a harness, or a fixed `command` from adapters.json. */
export type AdapterKind = HarnessId | "command";

/** How a run relates to an existing agent session: continue it, branch from it, or start fresh. */
export type AttachMode = "same" | "fork" | "new";

export const ATTACH_MODES: readonly AttachMode[] = ["same", "fork", "new"];

/** Whether an adapter can do something here, and why not when it cannot. */
export type Capability = { ok: true } | { ok: false; reason: string };

export interface Capabilities {
  same: Capability;
  fork: Capability;
  new: Capability;
  /** Choosing the model per run. */
  model: Capability;
  /** A spending cap per run (omp `--max-cost`, Copilot `--max-ai-credits`, Claude Code `--max-budget-usd`). */
  maxCost: Capability;
}

/** Per-run limits from `<state>/attach.json`. Each adapter passes only its own. Time is the dispatcher's timeout (A15). */
export interface Limits {
  /** omp `--max-cost` and Claude Code `--max-budget-usd`, in dollars. */
  maxCost?: number;
  /** Copilot `--max-ai-credits`. */
  maxAiCredits?: number;
}

export interface BuildInput {
  mode: AttachMode;
  /** The harness session to resume (`same`) or fork (`fork`). */
  sessionId?: string;
  /** The folder that session ran in, when the registry knows it: Claude Code finds a session by it. */
  sessionCwd?: string;
  model?: string;
  /** The 0600 prompt file; it goes on stdin, never in argv. */
  promptFile: string;
  cwd: string;
  limits: Limits;
  /** The owner's `--extra-args` from adapters.json, appended last (A13). */
  extraArgs: readonly string[];
  /** Mints the session id of a Copilot `new` run (default crypto.randomUUID). */
  mintId?: () => string;
}

/** A command ready to spawn: `bin args…` in `cwd`, with `stdinFile` piped on stdin and `env` added to the run's environment. */
export interface BuiltCommand {
  bin: string;
  args: string[];
  env: Record<string, string>;
  stdinFile: string;
  cwd: string;
  /** The session id chosen before the run (Copilot `new`), when the adapter picks it. */
  sessionId?: string;
}

/** What a finished run printed. */
export interface RunOutput {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

/** Why a run failed, when its output says (the `runs.reason` values an adapter can tell). */
export type RunReason = "cost_cap" | "session_in_use";

export interface RunResult {
  /** The session the run wrote to. */
  sessionId?: string;
  /** omp `parentSession`: the session it continues or forks. */
  parentSessionId?: string;
  /** omp `continuationOf`: set when a resume continued in a new session because the old one was open (A14). */
  continuationOf?: string;
  reason?: RunReason;
}

export interface Adapter {
  id: AdapterKind;
  /** The binary looked up on PATH. */
  bin: string;
  /**
   * The arguments of a run limited to the page (the `page` profile of a run hosted notes started):
   * the harness may run only the CLI's own commands. They replace the owner's extra arguments.
   * `guard` is the command of the hook that enforces it (src/cli/page-guard.ts), for a harness
   * that runs one. Absent: the harness cannot be limited so, and such a run refuses (`profile`).
   */
  pageOnly?: (guard: string) => string[];
  /**
   * The oldest version of the harness (`<bin> --version`) whose `pageOnly` arguments hold. A run
   * limited to the page refuses (`profile`) on an older one, or one whose version it cannot read.
   */
  pageOnlyMinVersion?: string;
  /**
   * A `same` run on a session that may be open in another process (alive, or its liveness
   * unknown, as always on Windows) forks it instead of resuming it: resuming would put a second
   * writer on the open session (Claude Code continues it under the same id), or fail outright for
   * a running background session. The fork is the run's session, recorded as a continuation, so
   * the next run takes it up. Such a run neither waits for the open session nor needs its liveness.
   */
  forksOpen?: true;
  /** What it can do once its binary is found (see `capabilitiesOf` in index.ts for the live answer). */
  capabilities: Capabilities;
  /** Throws AdapterError for a mode it cannot run or a missing session id. */
  build(input: BuildInput): BuiltCommand;
  readResult(out: RunOutput): RunResult;
}

export class AdapterError extends Error {
  code: "unsupported_mode" | "missing_session";
  constructor(code: "unsupported_mode" | "missing_session", message: string) {
    super(message);
    this.name = "AdapterError";
    this.code = code;
  }
}

export const OK: Capability = { ok: true };

/** The session id build() needs for `same` and `fork`. */
export function requireSession(id: AdapterKind, input: BuildInput): string {
  if (!input.sessionId)
    throw new AdapterError("missing_session", `${id} ${input.mode} needs a session id`);
  return input.sessionId;
}

/** Throws when the capability for this mode is off, with its reason. */
export function requireMode(id: AdapterKind, caps: Capabilities, mode: AttachMode): void {
  const cap = caps[mode];
  if (!cap.ok)
    throw new AdapterError("unsupported_mode", `${id} cannot run mode ${mode}: ${cap.reason}`);
}

/** Non-empty lines of a run's stdout. */
export function lines(stdout: string): string[] {
  return stdout.split(/\r?\n/).filter((l) => l.trim() !== "");
}

/** One JSON line as an object, or null when it is not one. */
export function jsonLine(line: string | undefined): Record<string, unknown> | null {
  if (line === undefined) return null;
  try {
    const v: unknown = JSON.parse(line);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export const str = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : undefined;
