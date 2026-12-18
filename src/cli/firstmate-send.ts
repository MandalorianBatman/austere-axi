// Steering a crewmate through firstmate's own `bin/fm-send.sh`: the captain's answer on a crewmate's card becomes a
// durable record in the task's steering inbox (state/<task>.inbox/NNN.msg), and the crewmate acknowledges it by moving
// the record into handled/. `--resolve-key` makes fm-send close the crewmate's open decision as it writes the record.
// firstmate is never changed; the request line in the text is how a record is found again.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { RunResult } from "./firstmate-inbox.ts";

/** Runs `fm-send.sh` in a home with `args`; the tests replace it with recorded outputs. */
export type SendRunner = (home: string, args: string[]) => Promise<RunResult>;

export const runSend: SendRunner = (home, args) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      path.join(home, "bin", "fm-send.sh"),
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
    child.stdin?.end();
  });

/** The line in a sent text that names its request: a retry finds the record it already wrote by it. */
export const requestLine = (requestId: string): string => `austere request ${requestId}`;

const inboxDir = (home: string, task: string): string => path.join(home, "state", `${task}.inbox`);

/** A steering record carrying a request line: its name (`<task>.inbox/NNN.msg`), and whether the crewmate moved it to handled/. */
export interface SteerRecord {
  record: string;
  taken: boolean;
}

/** The record that carries `requestId`, in the task's inbox or its handled/; null when none was written. */
export function findRecord(home: string, task: string, requestId: string): SteerRecord | null {
  const dir = inboxDir(home, task);
  const line = requestLine(requestId);
  for (const [sub, taken] of [
    ["", false],
    ["handled", true],
  ] as const) {
    let names: string[];
    try {
      names = fs.readdirSync(path.join(dir, sub)).filter((n) => n.endsWith(".msg"));
    } catch {
      continue;
    }
    for (const name of names) {
      try {
        if (fs.readFileSync(path.join(dir, sub, name), "utf8").includes(line))
          return { record: `${task}.inbox/${name}`, taken };
      } catch {
        // A record moved while it was read: the next look finds it in handled/.
      }
    }
  }
  return null;
}

/** Whether a record (`<task>.inbox/NNN.msg`) is in handled/ now. */
export function recordHandled(home: string, record: string): boolean {
  const [dir, name] = record.split("/");
  if (!dir || !name) return false;
  return fs.existsSync(path.join(home, "state", dir, "handled", name));
}

/** What `fm-send.sh` said when it refused a `--resolve-key` because nothing open owns the key (closed already, or mistyped). */
const CLOSED_KEY = /--resolve-key '[^']*': no open decision or blocker with that key/;

/** fm-send's own words for a refusal: its `error:` lines (a supervision warning often comes first), else all it said. */
function refusal(r: RunResult): string {
  const all = (r.stderr.trim() || r.stdout.trim()).split("\n");
  const errors = all
    .filter((l) => l.startsWith("error:"))
    .map((l) => l.slice("error:".length).trim());
  return (errors.length ? errors.join(" ") : all.join(" ")).slice(0, 500);
}

export type CrewmateSend =
  | ({ sent: true } & SteerRecord)
  /** Exit 0 and no record found: durably sent by fm-send's own word, but this reader cannot follow it. */
  | { sent: true; record: null; taken: false }
  | { sent: false; closed: boolean; why: string };

/**
 * Send `text` to a crewmate with `fm-send.sh <task> [--resolve-key <key>] <text>`. A record already carrying
 * `requestId` means it was sent (a retry lands once), and so does one found after a nonzero exit: fm-send exits
 * nonzero after writing the record when only the decision close failed. `closed`: fm-send refused the key because the
 * decision is closed already, and wrote nothing. Any other refusal is `closed: false` with fm-send's own words.
 */
export async function sendToCrewmate(
  home: string,
  task: string,
  key: string | null,
  text: string,
  requestId: string,
  run: SendRunner = runSend,
): Promise<CrewmateSend> {
  const before = findRecord(home, task, requestId);
  if (before) return { sent: true, ...before };
  let r: RunResult;
  try {
    r = await run(home, [task, ...(key ? ["--resolve-key", key] : []), text]);
  } catch (err) {
    // A timeout or a lost process may have come after the record was written.
    const found = findRecord(home, task, requestId);
    if (found) return { sent: true, ...found };
    const why = (err as { stderr?: unknown }).stderr;
    return {
      sent: false,
      closed: false,
      why:
        (typeof why === "string" && why.trim()) ||
        (err instanceof Error ? err.message : String(err)),
    };
  }
  const found = findRecord(home, task, requestId);
  if (found) return { sent: true, ...found };
  if (r.code === 0) return { sent: true, record: null, taken: false };
  return { sent: false, closed: !!key && CLOSED_KEY.test(r.stderr), why: refusal(r) };
}
