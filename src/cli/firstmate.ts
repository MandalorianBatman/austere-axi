// The firstmate source: cards from a firstmate home's fleet ledger (state/fleet-ledger.jsonl, on while
// config/fleet-ledger exists; firstmate's docs/fleet-ledger.md), reconciled with
// `bin/fm-fleet-snapshot.sh --json` (fm-fleet-snapshot.v1). firstmate's code is never changed; only its own commands
// write in the home (`deliverAnswer`). One card per task, keyed by (home, task id).
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type * as sqlite from "node:sqlite";
import { dropFiles, hasFiles, setFiles, type AttachedFile } from "./card-files.ts";
import { setPictures, type Picture } from "./card-pictures.ts";
import {
  answerText,
  draftColumn,
  keepPost,
  parsed,
  seedRevision,
  sourceCard,
  writeSourceCard,
} from "./cards.ts";
import { setCardSession } from "./chats.ts";
import type { CardAction, CardAnswer, CardPatch, CardRow } from "./cards.ts";
import { activitySeen, crewmateActivity } from "./card-thread.ts";
import { sendNote, type InboxRunner } from "./firstmate-inbox.ts";
import { requestLine, sendToCrewmate, type SendRunner } from "./firstmate-send.ts";
import { fleetRecord, fleetSnapshot, projectName } from "./fleet.ts";
import { syncGithub } from "./github.ts";
import { syncNoMistakes } from "./nomistakes.ts";
import { stateDir } from "./paths.ts";
import { inTransaction } from "./projects.ts";

export const SNAPSHOT_SCHEMA = "fm-fleet-snapshot.v1";
/** At most this much of the ledger per pass; the rest is read on the next. */
const READ_CAP = 1 << 20;

/** One ledger line (v1). Members a reader does not know are ignored. */
export interface LedgerRecord {
  v?: number;
  ts: number;
  event: string;
  task: string;
  state?: string | null;
  key?: string | null;
  text?: string | null;
  kind?: string;
  project?: string | null;
  harness?: string | null;
  model?: string | null;
  pr?: string;
  via?: string;
}

/** The parts of a fm-fleet-snapshot.v1 the cards read. */
export interface Snapshot {
  schema: string;
  backlog?: { records?: BacklogRecord[] };
  tasks?: SnapshotTask[];
}

export interface BacklogRecord {
  structured?: boolean;
  id?: string | null;
  state?: string;
  title?: string;
  repo?: string | null;
  priority?: string | null;
  hold_kind?: string | null;
  hold_reason?: string | null;
  captain_actionable?: boolean;
  unresolved_blocker_ids?: string[];
}

export interface SnapshotTask {
  id: string;
  kind?: string | null;
  project?: string;
  harness?: string | null;
  model?: string | null;
  branch?: string | null;
  pr?: { url?: string | null };
  endpoint?: { exists?: boolean | null; status?: string };
  paths?: { worktree?: { path?: string | null } };
  current_state?: { state?: string; detail?: string };
  hints?: {
    pending_decision?: boolean;
    blocked_event?: boolean;
    open_decisions?: { key: string; verb: string; summary: string }[];
  };
}

export interface SourceRow {
  home: string;
  kind: string;
  ledger_offset: number;
  added_at: number;
  /** Why the last snapshot failed; null when it worked. */
  error: string | null;
}

type Patch = CardPatch;

/** How fm-send's `resolved` line opens when it closes the decision an austere answer carried (see answerCrewmate's body). */
const FM_SEND_CLOSE = "answered: The captain answered on your card";

/** The card a status line makes. needs-decision is a decision; blocked a decision when it carries a key, else attention; failed and stale attention; done a note. Anything else: the worker is on it. */
export function statusPatch(
  task: string,
  state: string | null | undefined,
  key: string | null | undefined,
  text: string | null | undefined,
): Patch {
  const line = (text ?? "").trim();
  const title = (fallback: string) => line.split("\n")[0].slice(0, 200) || fallback;
  // The key is what `fm-send --resolve-key` closes; only a decision has one.
  const base = { text: line || null, decision_key: null as string | null };
  switch (state) {
    case "needs-decision":
      return {
        ...base,
        // firstmate files a decision written without a key under "default"; fm-send closes it by that name.
        decision_key: key || "default",
        kind: "decision",
        raised_by: "agent",
        state: "open",
        stopped: 1,
        title: title(`${task} needs a decision`),
      };
    case "blocked":
      return key
        ? {
            ...base,
            decision_key: key,
            kind: "decision",
            raised_by: "agent",
            state: "open",
            stopped: 1,
            title: title(`${task} is blocked`),
          }
        : {
            ...base,
            kind: "attention",
            raised_by: "app",
            state: "open",
            stopped: 1,
            title: title(`${task} is blocked`),
          };
    case "failed":
    case "stale":
      return {
        ...base,
        kind: "attention",
        raised_by: "app",
        state: "open",
        stopped: 1,
        title: title(state === "failed" ? `${task} failed` : `${task} has gone quiet`),
      };
    case "done":
      return {
        ...base,
        kind: "note",
        raised_by: "agent",
        state: "done",
        stopped: 0,
        title: title(`${task} is done`),
      };
    default:
      // fm-send closes austere's own message with a `resolved` line that carries a capped excerpt of the captain's words and
      // the crewmate's instruction; the card keeps a plain title and no text instead of becoming that excerpt. A crewmate's
      // own `resolved` line (a phase ended, a blocker cleared) is an ordinary status line and keeps its words.
      if (state === "resolved" && line.startsWith(FM_SEND_CLOSE))
        return {
          ...base,
          text: null,
          kind: "note",
          raised_by: "agent",
          state: "working",
          stopped: 0,
          title: `${task} is working on your answer`,
        };
      return {
        ...base,
        kind: "note",
        raised_by: "agent",
        state: "working",
        stopped: 0,
        title: title(task),
      };
  }
}

/** What makes two ledger records the same, for at-least-once delivery: a status line by task, state, key and text; ts is left out (a repeat may be stamped again). */
export function recordKey(r: LedgerRecord): string {
  const parts =
    r.event === "task.status"
      ? [r.event, r.task, r.state ?? null, r.key ?? null, r.text ?? null]
      : [r.event, r.task, r.pr ?? null, r.via ?? null];
  return crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function taskCard(db: sqlite.DatabaseSync, home: string, task: string): CardRow | undefined {
  return sourceCard(db, "firstmate", home, task);
}

/**
 * Write `patch` to the task's card, making it when there is none; only what changes is written. A body and buttons
 * the task's worker posted (`postToTask`) answer one question: they go when the ledger ends it (the task works again
 * after an open card, or is done) or, once it is answered, asks the next one. A worker's plan stays a plan while the
 * ledger calls it a decision and the worker's body is on the card.
 */
function writeTask(
  db: sqlite.DatabaseSync,
  home: string,
  task: string,
  patch: Patch,
  at: number,
): void {
  const old = taskCard(db, home, task);
  if (old && (old.body != null || old.actions !== "[]" || hasFiles(db, old.id))) {
    // The ledger is read after it is written, much later once the server was down: a line older than the card's last
    // change (the worker's newer post) ends nothing. A post clears the answer, so an answer on the card means the body belongs to the question answered.
    const answered = old.answer != null;
    const ends =
      patch.state === "done" ||
      (patch.state === "working" && (old.state === "open" || old.state === "sent"));
    const asksAgain = patch.state === "open" && old.state === "sent";
    if ((ends && (answered || at > old.updated_at)) || (asksAgain && answered)) {
      patch = { ...patch, body: null, actions: "[]", ...(asksAgain ? { answer: null } : {}) };
      // A post may have had files and no body, which the patch then does not change.
      dropFiles(db, old.id);
    } else if (old.kind === "plan" && patch.kind === "decision") patch = { ...patch, kind: "plan" };
    // A task that stopped writes no more of its card, and a half-written one takes no answer: show the ledger's.
    if (old.draft && patch.stopped && at > old.updated_at) {
      patch = { ...patch, body: null, actions: "[]" };
      dropFiles(db, old.id);
    }
  }
  writeSourceCard(db, "firstmate", home, task, patch, at, old);
}

/** Apply one ledger record; false when it repeats the task's last one or is not one this reader knows. */
export function applyRecord(db: sqlite.DatabaseSync, home: string, r: LedgerRecord): boolean {
  if (typeof r.task !== "string" || !r.task || typeof r.event !== "string") return false;
  const at = (typeof r.ts === "number" ? r.ts : 0) * 1000 || Date.now();
  let patch: Patch;
  switch (r.event) {
    case "task.dispatched":
      // A status line may come first: the dispatch only fills in the project.
      patch = taskCard(db, home, r.task) ? {} : { title: r.task };
      if (typeof r.project === "string") patch.project = r.project;
      break;
    case "task.status":
      patch = statusPatch(r.task, r.state, r.key, r.text);
      break;
    case "task.pr_ready":
      patch = {
        kind: "merge",
        raised_by: "agent",
        state: "open",
        stopped: 0,
        title: `PR ready: ${r.task}`,
        text: r.pr ?? null,
        url: r.pr ?? null,
      };
      break;
    case "task.merged":
      patch = {
        kind: "note",
        raised_by: "app",
        state: "done",
        stopped: 0,
        title: `Merged: ${r.task}`,
        text: r.pr ?? (r.via === "local" ? "landed locally" : null),
      };
      break;
    case "task.cleaned_up":
      patch = { state: "done", stopped: 0 };
      break;
    default:
      return false;
  }
  // At least once: a repeat comes right after the record it repeats, so a task's record is applied unless it is
  // the one applied last. A line that comes back later (working, asked, working again) is news.
  const hash = recordKey(r);
  const last = db
    .prepare("SELECT hash FROM card_events WHERE source_ref = ? AND task_key = ?")
    .get(home, r.task) as { hash: string } | undefined;
  const fresh = last?.hash !== hash;
  if (fresh) {
    db.prepare(
      "INSERT INTO card_events (source_ref, task_key, hash) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET hash = excluded.hash",
    ).run(home, r.task, hash);
    writeTask(db, home, r.task, patch, at);
  }
  return fresh;
}

/** Read the ledger from `offset` to its last whole line. A file shorter than `offset` was truncated: read it from the start. */
export function readLedger(
  file: string,
  offset: number,
): { records: LedgerRecord[]; next: number } {
  let fd: number;
  try {
    fd = fs.openSync(file, "r");
  } catch {
    return { records: [], next: offset };
  }
  try {
    const size = fs.fstatSync(fd).size;
    if (size < offset) offset = 0;
    const buf = Buffer.alloc(Math.min(size - offset, READ_CAP));
    const n = fs.readSync(fd, buf, 0, buf.length, offset);
    const end = buf.subarray(0, n).lastIndexOf(10) + 1;
    const records: LedgerRecord[] = [];
    for (const line of buf.subarray(0, end).toString("utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as unknown;
        if (r && typeof r === "object") records.push(r as LedgerRecord);
      } catch {
        // a torn or foreign line: skipped
      }
    }
    return { records, next: offset + end };
  } finally {
    fs.closeSync(fd);
  }
}

export function ledgerFile(home: string): string {
  return path.join(home, "state", "fleet-ledger.jsonl");
}

/** The tasks of every whole line from `offset` on. One `readLedger` stops at its cap, so it is read on to the end. */
function tasksFrom(file: string, offset: number): Set<string> {
  const tasks = new Set<string>();
  for (;;) {
    const { records, next } = readLedger(file, offset);
    for (const r of records) tasks.add(r.task);
    if (next === offset) return tasks;
    offset = next;
  }
}

/** Once per home: what `fleet_tasks` needs from the lines the cards had already read, `upTo` bytes of the ledger. */
function scanFleet(db: sqlite.DatabaseSync, home: string, file: string, upTo: number): void {
  for (let offset = 0; offset < upTo;) {
    const { records, next } = readLedger(file, offset);
    // No more whole lines, or the ledger was cut since: the pass reads it from the start.
    if (next <= offset) break;
    for (const r of records) fleetRecord(db, home, r);
    offset = next;
  }
  db.prepare("UPDATE card_sources SET fleet_scanned = 1 WHERE home = ?").run(home);
}

/** firstmate's priority word as 0 urgent .. 3 low. */
export function priorityOf(p: string | null | undefined): number | null {
  if (!p) return null;
  const n = /\d/.exec(p);
  if (n) return Math.min(3, Number(n[0]));
  return (
    ({ urgent: 0, critical: 0, high: 1, medium: 2, normal: 2, low: 3 } as Record<string, number>)[
      p.trim().toLowerCase()
    ] ?? null
  );
}

/**
 * Whether the card is a captain hold's: the app raised its decision, which `card post --kind plan` draws as a plan.
 * A hold is never stopped; a stuck task's card is, and posting it as a plan leaves it so.
 */
export function onHold(card: Pick<CardRow, "kind" | "raised_by" | "stopped">): boolean {
  return (
    (card.kind === "decision" || card.kind === "plan") && card.raised_by === "app" && !card.stopped
  );
}

/** How `deliverAnswer` names an answer it gave a captain hold: the command recorded it and closed the hold. */
export const HOLD_ANSWER = "fm-captain-hold.sh answer";

/** Whether the card waits in Sent on an answer that went to its captain hold, not to the Mothership's inbox. */
function answeredHold(card: Pick<CardRow, "state" | "answer">): boolean {
  return card.state === "sent" && parsed<CardAnswer | null>(card.answer, null)?.via === HOLD_ANSWER;
}

/** Bring the home's cards in line with a snapshot: holds, priority, captain holds, and decisions the ledger has not caught up with. */
export function reconcile(
  db: sqlite.DatabaseSync,
  home: string,
  snap: Snapshot,
  at = Date.now(),
  since?: number,
): void {
  if (snap.schema !== SNAPSHOT_SCHEMA)
    throw new Error(`snapshot schema ${snap.schema}, expected ${SNAPSHOT_SCHEMA}`);
  const records = (snap.backlog?.records ?? []).filter(
    (r): r is BacklogRecord & { id: string } => !!r.structured && typeof r.id === "string",
  );
  const holds = new Map<string, number>();
  for (const r of records) {
    if (r.state === "done") continue;
    for (const b of new Set(r.unresolved_blocker_ids ?? [])) holds.set(b, (holds.get(b) ?? 0) + 1);
  }
  const byId = new Map(records.map((r) => [r.id, r]));
  inTransaction(db, () => {
    // Another pass reads the ledger while the snapshot is taken. A line past `since` is newer than the snapshot, so
    // what the snapshot says of that task waits for the next one. Read here, under the write lock, so that no line
    // is applied between this and the writes below.
    const newer = since === undefined ? new Set<string>() : tasksFrom(ledgerFile(home), since);
    for (const r of records) {
      if (newer.has(r.id)) continue;
      const card = taskCard(db, home, r.id);
      if (r.captain_actionable) {
        if (card?.state !== "open")
          writeTask(
            db,
            home,
            r.id,
            {
              kind: "decision",
              raised_by: "app",
              state: "open",
              stopped: 0,
              title: (r.title || r.id).slice(0, 200),
              text: r.hold_reason ?? null,
              ...(r.repo && !card?.project ? { project: r.repo } : {}),
            },
            at,
          );
      } else if (card && onHold(card) && (card.state === "open" || answeredHold(card))) {
        // Only a captain hold makes an app decision or plan: the hold is gone. One answered from the hub went to Sent,
        // and no status line follows a captain call to move it on, so it leaves here as an open one does.
        writeTask(db, home, r.id, { state: r.state === "done" ? "done" : "working" }, at);
      }
    }
    for (const t of snap.tasks ?? []) {
      if (typeof t.id !== "string" || newer.has(t.id)) continue;
      const card = taskCard(db, home, t.id);
      const state = t.current_state?.state;
      const open = t.hints?.open_decisions ?? [];
      const asks =
        open.find((d) => d.verb === "needs-decision") ?? open.find((d) => d.verb === "blocked");
      let patch: Patch = {};
      // An answered card waits in Sent for firstmate to act on the note: the hint still there is not news.
      if (asks && !(card?.state === "open" && card.stopped) && card?.state !== "sent")
        patch = statusPatch(t.id, asks.verb, asks.key || null, asks.summary);
      else if (state === "failed" && card?.kind !== "attention")
        patch = statusPatch(t.id, "failed", null, t.current_state?.detail);
      else if (!asks && state === "working" && card?.state === "open" && card.stopped)
        patch = {
          state: "working",
          stopped: 0,
          kind: "note",
          raised_by: "agent",
          decision_key: null,
        };
      if (!card && state === "done") continue;
      // The snapshot names the project by its full path, the dispatch record by its folder: one project is one name.
      const project = projectName(t.project);
      if (project && !card?.project) patch.project = project;
      if (card || Object.keys(patch).length) writeTask(db, home, t.id, patch, at);
    }
    for (const card of db
      .prepare("SELECT * FROM cards WHERE source = 'firstmate' AND source_ref = ?")
      .all(home) as unknown as CardRow[]) {
      if (!card.task_key) continue;
      const priority = priorityOf(byId.get(card.task_key)?.priority) ?? card.priority;
      // hub.db can still hold a snapshot's full path as a card's project, written before the snapshot's was named.
      const project =
        card.project && path.isAbsolute(card.project) ? projectName(card.project) : card.project;
      writeTask(
        db,
        home,
        card.task_key,
        { holds: holds.get(card.task_key) ?? 0, priority, project },
        at,
      );
    }
    fleetSnapshot(db, home, snap, newer);
  });
}

/**
 * The firstmate home whose task a worker's card belongs to: `home` when austere-axi reads it; without one, the only
 * home with a card for that task in `project`. Null: the card is the agent's own.
 */
export function taskHome(
  db: sqlite.DatabaseSync,
  task: string,
  home: string | null,
  project: string | null,
): string | null {
  if (home) return listSources(db).some((s) => s.home === home) ? home : null;
  if (!project) return null;
  const rows = db
    .prepare(
      "SELECT DISTINCT source_ref FROM cards WHERE source = 'firstmate' AND task_key = ? AND project = ?",
    )
    .all(task, project) as { source_ref: string }[];
  return rows.length === 1 ? rows[0].source_ref : null;
}

export interface WorkerPost {
  title: string;
  text: string | null;
  url: string | null;
  /** Checked OpenUI Lang, or null for the plain title and text. */
  body: string | null;
  /** The pictures the body names. */
  pictures?: Picture[];
  files?: AttachedFile[];
  actions: CardAction[];
  /** The worker asks for a plan's approval: the card is a plan while the ledger has it as a decision. */
  plan: boolean;
  /** The names the body does not define yet (`card post --draft`). */
  pending?: string[];
  /** As PostInput's. */
  session?: string | null;
}

/**
 * A worker's card for its firstmate task: it becomes that task's one card (made now if the ledger has not named the
 * task yet). The worker writes the title, text, link, body and buttons and clears an earlier answer; the ledger keeps
 * the kind, state and group, and its next line writes the title and text again. Returns the card's id.
 */
export function postToTask(
  db: sqlite.DatabaseSync,
  home: string,
  task: string,
  p: WorkerPost,
  at = Date.now(),
): string {
  return inTransaction(db, () => {
    const old = taskCard(db, home, task);
    if (old) seedRevision(db, old.id, old);
    const draft = draftColumn(old, p.pending, old ? Math.max(at, old.updated_at + 1) : at);
    writeTask(
      db,
      home,
      task,
      {
        title: p.title,
        text: p.text,
        body: p.body,
        actions: JSON.stringify(p.actions),
        answer: null,
        draft,
        ...(p.url ? { url: p.url } : {}),
        ...(p.plan ? { kind: "plan" } : {}),
      },
      at,
    );
    const id = taskCard(db, home, task)!.id;
    // New pictures or files under an unchanged body are still a new card: updated_at moves, so it shows as new
    // and an answer is for this version. Both are set whatever the other says.
    const attached = [setPictures(db, id, p.pictures ?? []), setFiles(db, id, p.files ?? [])];
    if (attached.includes(true) && old)
      db.prepare("UPDATE cards SET updated_at = ? WHERE id = ? AND updated_at = ?").run(
        Math.max(at, old.updated_at + 1),
        id,
        old.updated_at,
      );
    keepPost(db, id);
    if (p.session !== undefined) setCardSession(db, id, p.session, at);
    return id;
  });
}

/** `bin/fm-fleet-snapshot.sh --json` in the home. Its one write, a cache of second mates' summaries, goes to austere's state dir, not the home. */
export async function runSnapshot(home: string): Promise<Snapshot> {
  const cache = path.join(
    stateDir(),
    "firstmate-cache",
    crypto.createHash("sha256").update(home).digest("hex").slice(0, 16),
  );
  fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
  const { stdout } = await promisify(execFile)(
    path.join(home, "bin", "fm-fleet-snapshot.sh"),
    ["--json"],
    {
      cwd: home,
      env: { ...process.env, FM_HOME: home, FM_SNAPSHOT_CACHE_DIR: cache },
      timeout: 120_000,
      maxBuffer: 64 << 20,
    },
  );
  return JSON.parse(stdout) as Snapshot;
}

/** The home as stored: absolute, links resolved. Throws when it is not a firstmate home. */
export function firstmateHome(dir: string): string {
  const home = fs.realpathSync(path.resolve(dir));
  if (!fs.existsSync(path.join(home, "bin", "fm-fleet-snapshot.sh")))
    throw new Error(`${home} is not a firstmate home (no bin/fm-fleet-snapshot.sh)`);
  return home;
}

/** Whether the home publishes its ledger (config/fleet-ledger). */
export function ledgerOn(home: string): boolean {
  return fs.existsSync(path.join(home, "config", "fleet-ledger"));
}

/** The sources read: a firstmate home, a no-mistakes home (nomistakes.ts) or a GitHub repository (github.ts). */
export type SourceKind = "firstmate" | "no-mistakes" | "github";

export function addSource(
  db: sqlite.DatabaseSync,
  home: string,
  at = Date.now(),
  kind: SourceKind = "firstmate",
): boolean {
  return (
    Number(
      db
        .prepare("INSERT OR IGNORE INTO card_sources (home, kind, added_at) VALUES (?, ?, ?)")
        .run(home, kind, at).changes,
    ) > 0
  );
}

/** Stop reading a source; its cards and what was read stay. */
export function removeSource(
  db: sqlite.DatabaseSync,
  home: string,
  kind: SourceKind = "firstmate",
): boolean {
  return (
    Number(
      db.prepare("DELETE FROM card_sources WHERE home = ? AND kind = ?").run(home, kind).changes,
    ) > 0
  );
}

export function listSources(db: sqlite.DatabaseSync, kind: SourceKind = "firstmate"): SourceRow[] {
  return db
    .prepare("SELECT * FROM card_sources WHERE kind = ? ORDER BY added_at")
    .all(kind) as unknown as SourceRow[];
}

/** Whether any source of any kind is read: the server stays up to read it. */
export function hasSources(db: sqlite.DatabaseSync): boolean {
  return !!db.prepare("SELECT 1 FROM card_sources LIMIT 1").get();
}

/** One pass over a no-mistakes home or a GitHub repository; returns the error it records (null: it worked). */
export async function syncOther(
  db: sqlite.DatabaseSync,
  kind: "no-mistakes" | "github",
  home: string,
  every?: number,
): Promise<string | null> {
  let error: string | null = null;
  try {
    if (kind === "github") await syncGithub(db, home, { every });
    else await syncNoMistakes(db, home);
  } catch (err) {
    const why = (err as { stderr?: unknown }).stderr;
    error =
      `${kind}: ${(typeof why === "string" && why.trim()) || (err instanceof Error ? err.message : String(err))}`.slice(
        0,
        500,
      );
  }
  sourceError(db, home, error);
  return error;
}

/** Record why a source's last pass failed (null: it worked); written only when it changes, so the hub's pulse stays still. */
export function sourceError(db: sqlite.DatabaseSync, home: string, error: string | null): void {
  db.prepare("UPDATE card_sources SET error = ? WHERE home = ? AND error IS NOT ?").run(
    error,
    home,
    error,
  );
}

export interface SyncResult {
  /** New ledger records turned into card changes. */
  applied: number;
  /** Ledger records read this pass (repeats included). */
  read: number;
  reconciled: boolean;
  error: string | null;
}

/**
 * One pass over a home: the ledger's new lines, then (with `snapshot`) the snapshot. The read, its
 * cards and the new offset are one transaction, so two passes at once never apply a line twice.
 */
export async function syncSource(
  db: sqlite.DatabaseSync,
  home: string,
  {
    snapshot = true,
    take = runSnapshot,
  }: { snapshot?: boolean; take?: (home: string) => Promise<Snapshot> } = {},
): Promise<SyncResult> {
  const out: SyncResult = { applied: 0, read: 0, reconciled: false, error: null };
  const ledger = ledgerFile(home);
  /** How far into the ledger this pass read, before it takes the snapshot. */
  let since = 0;
  inTransaction(db, () => {
    const src = db
      .prepare("SELECT ledger_offset, fleet_scanned FROM card_sources WHERE home = ?")
      .get(home) as { ledger_offset: number; fleet_scanned: number } | undefined;
    if (src && !src.fleet_scanned) scanFleet(db, home, ledger, src.ledger_offset);
    const { records, next } = readLedger(ledger, src?.ledger_offset ?? 0);
    out.read = records.length;
    since = next;
    for (const r of records) {
      if (applyRecord(db, home, r)) out.applied++;
      fleetRecord(db, home, r);
    }
    if (src && next !== src.ledger_offset)
      db.prepare("UPDATE card_sources SET ledger_offset = ? WHERE home = ?").run(next, home);
  });
  if (snapshot) {
    try {
      const snap = await take(home);
      reconcile(db, home, snap, Date.now(), since);
      out.reconciled = true;
    } catch (err) {
      out.error = `snapshot: ${err instanceof Error ? err.message : String(err)}`.slice(0, 500);
    }
  }
  if (snapshot) sourceError(db, home, out.error);
  return out;
}

/** How an answer reached firstmate or its crewmate: the command used, and the record it became (none for a captain hold). */
export interface Delivered {
  via: string;
  /** The words as sent: the thread shows them. */
  text: string;
  /** The inbox note the Mothership holds for it. */
  note: { id: string; requestId: string; announced: boolean; acknowledged: boolean } | null;
  /** Sent straight to the crewmate: its steering record (null when fm-send said sent and its record cannot be followed). */
  crewmate?: { record: string | null; requestId: string; taken: boolean };
  /** Why an answer that belonged to the crewmate went to the Mothership. */
  fallback?: string;
}

/** The line that ends a card-answer note: how the Mothership puts its answer in the card's thread. */
export const REPLY_LINE =
  "To answer the captain on this card, run `bin/fm-inbox.sh reply <this note's id> -` with your words on stdin.";

/** The line that ends an answer sent to a crewmate: how it answers in the card's thread. */
export const CREWMATE_REPLY_LINE =
  'Do the work, then answer once in the card\'s thread: run `austere-axi card reply --task "$FM_TASK_ID" --body -` with your words on stdin.';

/**
 * Whether the card's crewmate is who an answer is for: a card the crewmate raised (its question, plan or merge ask, or
 * its working note) on a task still alive, and words alone on a merge card. A merge button (Merge it, Hold off) is the
 * Mothership's to act on, as are a stuck task (the app raised it), a captain hold and a finished task.
 */
export function forCrewmate(
  card: Pick<CardRow, "kind" | "raised_by" | "stopped" | "state" | "task_key">,
  answer: Pick<CardAnswer, "action">,
): boolean {
  // The task id is an argument of fm-send: one that could read as a flag is the Mothership's to sort out.
  if (!card.task_key || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(card.task_key)) return false;
  if (card.raised_by !== "agent" || onHold(card)) return false;
  if (card.state === "done") return false;
  if (card.kind === "merge") return !answer.action;
  return card.kind === "decision" || card.kind === "plan" || card.kind === "note";
}

/** What deliverAnswer reads and writes besides the home's commands. */
export interface DeliverDeps {
  /** The hub's database: the card's decision key, and the crewmate activity the Mothership's note opens with. */
  db?: sqlite.DatabaseSync;
  /** Runs `fm-inbox.sh`. */
  run?: InboxRunner;
  /** Runs `fm-send.sh`. */
  send?: SendRunner;
  now?: number;
}

/**
 * Hand the owner's answer to where it belongs through firstmate's own commands. A card the crewmate raised
 * (`forCrewmate`) goes straight to the crewmate: `fm-send.sh <task> [--resolve-key <key>] <text>`, which also closes
 * the decision. If fm-send refuses, the Mothership gets the answer as below and the thread says why. A captain hold
 * (`onHold`: reconcile makes one only from a hold) is answered with `fm-captain-hold.sh answer`, which records the
 * words and closes the hold. Any other card (a stuck task, a merge button, a finished task) goes in as an inbox note,
 * `fm-inbox.sh note`, which firstmate reads at its next turn; the note opens with the crewmate thread lines since the
 * last one. The request id makes a retry of the same answer land once.
 */
export async function deliverAnswer(
  home: string,
  card: Pick<
    CardRow,
    "id" | "kind" | "raised_by" | "stopped" | "state" | "task_key" | "title" | "updated_at"
  >,
  answer: CardAnswer,
  deps: DeliverDeps | InboxRunner = {},
): Promise<Delivered> {
  const {
    db,
    run,
    send,
    now = Date.now(),
  }: DeliverDeps = typeof deps === "function" ? { run: deps } : deps;
  if (!card.task_key) throw new Error("the card names no firstmate task");
  const words = answerText(answer);
  // A plan card keeps its kind after its hold ends, and the hold command refuses a task that is not held.
  if (onHold(card) && (card.kind === "decision" || card.state === "open")) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "austere-answer-"));
    const file = path.join(dir, "decision.txt");
    try {
      fs.writeFileSync(file, `${words}\n`, { mode: 0o600 });
      await promisify(execFile)(
        path.join(home, "bin", "fm-captain-hold.sh"),
        ["answer", card.task_key, "--decision-file", file],
        { cwd: home, env: { ...process.env, FM_HOME: home }, timeout: 60_000 },
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    return { via: HOLD_ANSWER, text: words, note: null };
  }
  let fallback: string | undefined;
  let partsSent = false;
  if (forCrewmate(card, answer)) {
    // Before the crewmate's copy: a failed note then leaves nothing delivered, and the retry of this version lands once.
    partsSent = await sendPlanParts(home, card, answer, db, run);
    const sent = await answerCrewmate(home, card, words, { db, run, send, now });
    if ("delivered" in sent) return sent.delivered;
    fallback = sent.why;
  }
  const refused = fallback
    ? `\n\n(This answer belonged to the crewmate, but fm-send refused it: ${fallback}. Relay it to the crewmate yourself.)`
    : "";
  const activity = db ? crewmateActivity(db, home, now) : { head: "", upTo: 0 };
  // The parts went in a note of their own already: this one keeps the rest of the answer.
  const said = partsSent ? answerText({ ...answer, values: withoutParts(answer.values) }) : words;
  const answered = `The captain answered on ${card.task_key} ("${card.title}"):\n${said}`;
  const note = `${activity.head ? `${activity.head}\n\n` : ""}${answered}${refused}\n\n${REPLY_LINE}`;
  // The same answer to the same version of the card: a retry after a failure lands once, whatever the thread
  // lines or the refusal words have become since.
  const requestId = `austere-${card.id}-${card.updated_at}-${crypto.createHash("sha256").update(`${answered}\n\n${REPLY_LINE}`).digest("hex").slice(0, 12)}`;
  const sent = await sendNote(home, requestId, note, run);
  if (db && activity.upTo) activitySeen(db, home, activity.upTo);
  return {
    via: "fm-inbox.sh note",
    text: words,
    note: { id: sent.id, requestId, announced: sent.announced, acknowledged: sent.acknowledged },
    ...(fallback ? { fallback: `fm-send refused it: ${fallback}` } : {}),
  };
}

const isParts = (k: string, v: unknown): v is string =>
  k.endsWith("_plan") && typeof v === "string" && v.trim() !== "";

function withoutParts(values: CardAnswer["values"]): CardAnswer["values"] {
  if (!values) return values;
  const rest = Object.fromEntries(Object.entries(values).filter(([k, v]) => !isParts(k, v)));
  return Object.keys(rest).length ? rest : null;
}

/** Whether the owner pressed the card's approving button: its first, unless that one declines. */
function approved(db: sqlite.DatabaseSync | undefined, id: string, answer: CardAnswer): boolean {
  if (!db || !answer.action) return false;
  const r = db.prepare("SELECT actions FROM cards WHERE id = ?").get(id) as
    | { actions: string }
    | undefined;
  let first: { label?: unknown; declines?: unknown } | undefined;
  try {
    first = (JSON.parse(r?.actions ?? "[]") as (typeof first)[])[0];
  } catch {
    return false;
  }
  return !!first && !first.declines && first.label === answer.action;
}

/**
 * An approved plan's worded parts (the `<name>_plan` form values) are work for the Mothership to file as tasks: a
 * crewmate cannot start tasks. The answer itself goes to the crewmate, so the parts go to the Mothership as their own
 * inbox note, only when the owner pressed the approving button; words, Change it and a decline send none. The request
 * id is the card's version and the note's words, so a retry lands once. A failed send throws before anything is sent.
 */
async function sendPlanParts(
  home: string,
  card: Pick<CardRow, "id" | "title" | "task_key" | "updated_at">,
  answer: CardAnswer,
  db: sqlite.DatabaseSync | undefined,
  run?: InboxRunner,
): Promise<boolean> {
  const parts = Object.entries(answer.values ?? {})
    .filter(([k, v]) => isParts(k, v))
    .map(([k, v]) => `${k}: ${v}`);
  if (!parts.length || !approved(db, card.id, answer)) return false;
  const rest = answerText({ ...answer, values: withoutParts(answer.values) });
  const body = `The captain answered on ${card.task_key} ("${card.title}"):\n${rest}\n\nThe answer went straight to the crewmate, which cannot start tasks. If the captain approved, the plan's parts are yours to file:\n${parts.join("\n")}`;
  const requestId = `austere-plan-${card.id}-${card.updated_at}-${crypto.createHash("sha256").update(body).digest("hex").slice(0, 12)}`;
  await sendNote(home, requestId, body, run);
  return true;
}

/** The decision key the card asks, as the ledger gave it. */
function decisionKey(db: sqlite.DatabaseSync | undefined, id: string): string | null {
  if (!db) return null;
  const r = db.prepare("SELECT decision_key FROM cards WHERE id = ?").get(id) as
    | { decision_key: string | null }
    | undefined;
  return r?.decision_key || null;
}

/** Steer the card's crewmate with the answer; `why` when fm-send refused (nothing was sent). */
async function answerCrewmate(
  home: string,
  card: Pick<CardRow, "id" | "title" | "task_key" | "updated_at">,
  words: string,
  {
    db,
    run,
    send,
    now,
  }: { db?: sqlite.DatabaseSync; run?: InboxRunner; send?: SendRunner; now: number },
): Promise<{ delivered: Delivered } | { why: string }> {
  const task = card.task_key!;
  const body = `The captain answered on your card "${card.title}":\n${words}\n\n${CREWMATE_REPLY_LINE}`;
  // One request per answer to this version of the card: a retry finds the record it wrote.
  const requestId = `austere-${card.id}-${card.updated_at}-${crypto.createHash("sha256").update(body).digest("hex").slice(0, 12)}`;
  const text = `${body}\n${requestLine(requestId)}`;
  const key = decisionKey(db, card.id);
  let sent = await sendToCrewmate(home, task, key, text, requestId, send);
  if (!sent.sent && sent.closed) {
    // The decision is closed already; the answer still goes, and says so.
    const closedText = `${body}\n(This decision was closed already; the captain's words stand.)\n${requestLine(requestId)}`;
    sent = await sendToCrewmate(home, task, null, closedText, requestId, send);
  }
  if (!sent.sent) return { why: sent.why };
  // The key is closed now (by this send or before it): a later answer on the card has none to close.
  if (db && key) db.prepare("UPDATE cards SET decision_key = NULL WHERE id = ?").run(card.id);
  const delivered: Delivered = {
    via: "fm-send.sh",
    text: words,
    note: null,
    crewmate: { record: sent.record, requestId, taken: sent.taken },
  };
  return { delivered };
}
