// firstmate's inbox, driven through its own commands (`bin/fm-inbox.sh`): the one seam austere sends to the
// Mothership and reads its answers through, so another primary agent can replace firstmate's. firstmate is never
// changed.
import { execFile } from "node:child_process";
import path from "node:path";

/** What `fm-inbox.sh note --json` says of a note it saved. */
export interface SentNote {
  /** The note's own id: the only key the read side matches a reply or a receipt with. */
  id: string;
  /** False when the note is saved but the Mothership was not woken (exit 3): `announce` repairs that. */
  announced: boolean;
  /** The note was already taken when it was sent (a retry of one the Mothership had). */
  acknowledged: boolean;
}

export interface InboxReceipt {
  id: string;
  at: string;
  request_id: string | null;
  body: string;
  acknowledged: boolean;
  announced: boolean | null;
  reply: { id: string; at: string; body: string; cursor: string } | null;
}

/** `receipts --json`, as far as austere reads it. */
export interface Receipts {
  pending: InboxReceipt[];
  handled: InboxReceipt[];
  replies: { id: string; at: string; body: string; cursor: string }[];
  reply_cursor: string;
  omitted: { surface: string; reveal: string }[];
}

/** `ready`, as far as austere reads it. */
export interface Ready {
  lock: { state: string };
  wake_consumer: { state: string };
  posture: { state: string };
  can_receive: boolean | "unknown";
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs `fm-inbox.sh` in a home with `args` and `stdin`; the tests replace it with recorded outputs. */
export type InboxRunner = (home: string, args: string[], stdin?: string) => Promise<RunResult>;

export const runInbox: InboxRunner = (home, args, stdin) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      path.join(home, "bin", "fm-inbox.sh"),
      args,
      {
        cwd: home,
        env: { ...process.env, FM_HOME: home },
        timeout: 60_000,
        maxBuffer: 16 << 20,
      },
      (err, stdout, stderr) => {
        const code = (err as { code?: unknown } | null)?.code;
        if (!err) return resolve({ code: 0, stdout, stderr });
        // A number is the script's own exit code; anything else (a missing script, a timeout) is no answer at all.
        if (typeof code === "number") return resolve({ code, stdout, stderr });
        reject(Object.assign(err, { stderr }));
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(stdin ?? "");
  });

function failure(what: string, r: RunResult): Error {
  return Object.assign(
    new Error(`${what} exited ${r.code}: ${r.stderr.trim() || r.stdout.trim()}`),
    {
      stderr: r.stderr,
    },
  );
}

function json<T>(what: string, r: RunResult): T {
  try {
    return JSON.parse(r.stdout) as T;
  } catch {
    throw failure(`${what} (unreadable answer)`, r);
  }
}

/**
 * Hand `text` to the Mothership as a note. The words go on stdin, so a long answer never meets a command line's limit.
 * Exit 0 is saved and woken; exit 3 is saved but the Mothership was not woken (`announce` repairs it on a later pass);
 * exit 1 is nothing saved, so the caller keeps its draft. `requestId` makes a retry land once.
 */
export async function sendNote(
  home: string,
  requestId: string,
  text: string,
  run: InboxRunner = runInbox,
): Promise<SentNote> {
  const r = await run(home, ["note", "--request-id", requestId, "--json", "-"], text);
  if (r.code !== 0 && r.code !== 3) throw failure("fm-inbox.sh note", r);
  const o = json<{ id?: unknown; announced?: unknown; acknowledged?: unknown }>(
    "fm-inbox.sh note",
    r,
  );
  if (typeof o.id !== "string" || !o.id) throw failure("fm-inbox.sh note (no note id)", r);
  return {
    id: o.id,
    announced: r.code === 0,
    acknowledged: o.acknowledged === true,
  };
}

/** Wake the Mothership for a note that was saved without it; true once it is woken (or already taken). */
export async function announceNote(
  home: string,
  id: string,
  run: InboxRunner = runInbox,
): Promise<boolean> {
  const r = await run(home, ["announce", "--json", id]);
  return r.code === 0;
}

/** Everything pending, the replies after `cursor` (all of them: the script's own bound would drop some) and the handled notes. */
export async function readReceipts(
  home: string,
  cursor: string | null,
  run: InboxRunner = runInbox,
): Promise<Receipts> {
  const r = await run(home, [
    "receipts",
    ...(cursor ? ["--after", cursor] : []),
    "--all-pending",
    "--all-replies",
  ]);
  if (r.code !== 0) throw failure("fm-inbox.sh receipts", r);
  return json<Receipts>("fm-inbox.sh receipts", r);
}

export async function readReady(home: string, run: InboxRunner = runInbox): Promise<Ready> {
  const r = await run(home, ["ready"]);
  if (r.code !== 0) throw failure("fm-inbox.sh ready", r);
  return json<Ready>("fm-inbox.sh ready", r);
}

/** What `ready` means for the owner: ready (a session is there and woken), away, or offline. Unknown shows nothing. */
export type MateState = "ready" | "away" | "offline" | "unknown";

export function mateState(r: Ready | null): MateState {
  if (!r) return "unknown";
  if (r.posture.state === "away") return "away";
  if (r.can_receive === true) return "ready";
  if (r.can_receive === false) return "offline";
  return "unknown";
}
