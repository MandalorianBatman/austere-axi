// What the Mothership's crew is doing, one row per task of a firstmate home (`fleet_tasks`): the ledger says who was
// started on what and what each last reported, a snapshot says how each is now. The card pass writes it
// (firstmate.ts), only what changed, so a quiet pass leaves the hub's pulse still; fleet-view.ts reads it.
import path from "node:path";
import type * as sqlite from "node:sqlite";
import type { LedgerRecord, Snapshot } from "./firstmate.ts";

export const FLEET_SCHEMA = `
CREATE TABLE IF NOT EXISTS fleet_tasks (
  home TEXT NOT NULL,
  task TEXT NOT NULL,
  live INTEGER NOT NULL DEFAULT 1,
  kind TEXT,
  project TEXT,
  harness TEXT,
  model TEXT,
  title TEXT,
  dispatched_at INTEGER,
  report_state TEXT,
  report TEXT,
  report_at INTEGER,
  state TEXT,
  detail TEXT,
  branch TEXT,
  pr_url TEXT,
  endpoint TEXT,
  worktree TEXT,
  PRIMARY KEY (home, task)
);
`;

/** `dispatched_at`, `report_at` in ms. `endpoint`: firstmate's `endpoint.status`, "absent" or "dead" once the crewmate's terminal is gone. */
export interface FleetRow {
  home: string;
  task: string;
  /** 0 once the task is cleaned up, or a snapshot no longer lists it. */
  live: number;
  kind: string | null;
  project: string | null;
  harness: string | null;
  model: string | null;
  title: string | null;
  dispatched_at: number | null;
  report_state: string | null;
  report: string | null;
  report_at: number | null;
  state: string | null;
  detail: string | null;
  branch: string | null;
  pr_url: string | null;
  endpoint: string | null;
  worktree: string | null;
}

type FleetPatch = Partial<Omit<FleetRow, "home" | "task">>;

/** A status line or a state's detail is a sentence; a longer one is cut. */
const MAX_TEXT = 500;

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, MAX_TEXT) : null;

/** The ledger names a project by its folder, the snapshot by its full path: the folder's name is what both mean. */
export function projectName(v: unknown): string | null {
  // The folder's name first, then the cut: a path cut first would keep a parent folder's name.
  return typeof v === "string" ? text(path.basename(v.trim())) : null;
}

export function fleetRow(
  db: sqlite.DatabaseSync,
  home: string,
  task: string,
): FleetRow | undefined {
  return db.prepare("SELECT * FROM fleet_tasks WHERE home = ? AND task = ?").get(home, task) as
    | FleetRow
    | undefined;
}

function write(
  db: sqlite.DatabaseSync,
  home: string,
  task: string,
  patch: FleetPatch,
  old: FleetRow | undefined,
): void {
  const keys = (Object.keys(patch) as (keyof FleetPatch)[]).filter(
    (k) => patch[k] !== undefined && (!old || patch[k] !== old[k]),
  );
  const values = keys.map((k) => patch[k] ?? null);
  if (!old)
    db.prepare(
      `INSERT INTO fleet_tasks (home, task${keys.map((k) => `, ${k}`).join("")}) VALUES (?, ?${", ?".repeat(keys.length)})`,
    ).run(home, task, ...values);
  else if (keys.length)
    db.prepare(
      `UPDATE fleet_tasks SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE home = ? AND task = ?`,
    ).run(...values, home, task);
}

/** Keep what a ledger record says of its task. A repeat of what is kept writes nothing, so a report keeps its first time. */
export function fleetRecord(db: sqlite.DatabaseSync, home: string, r: LedgerRecord): void {
  if (typeof r.task !== "string" || !r.task) return;
  const at = (typeof r.ts === "number" ? r.ts : 0) * 1000 || Date.now();
  const old = fleetRow(db, home, r.task);
  switch (r.event) {
    case "task.dispatched": {
      const agent: FleetPatch = {
        kind: text(r.kind) ?? undefined,
        project: projectName(r.project) ?? undefined,
        harness: text(r.harness) ?? undefined,
        model: text(r.model),
      };
      // A task id used again after its cleanup is a new task: nothing of the old one stays.
      if (old && !old.live) {
        db.prepare("DELETE FROM fleet_tasks WHERE home = ? AND task = ?").run(home, r.task);
        write(db, home, r.task, { ...agent, dispatched_at: at }, undefined);
      } else write(db, home, r.task, { ...agent, dispatched_at: old?.dispatched_at ?? at }, old);
      break;
    }
    case "task.status": {
      const state = text(r.state);
      const report = text(r.text);
      if (old && old.report_state === state && old.report === report) break;
      write(db, home, r.task, { report_state: state, report, report_at: at }, old);
      break;
    }
    case "task.pr_ready":
      // A pull request alone starts no crewmate: a row made for it would only be cleared by the next snapshot.
      if (old) write(db, home, r.task, { pr_url: text(r.pr) ?? undefined }, old);
      break;
    case "task.cleaned_up":
      // What it did goes with it: a snapshot can list the id again before the next dispatch record is read.
      if (old)
        write(
          db,
          home,
          r.task,
          {
            live: 0,
            dispatched_at: null,
            report_state: null,
            report: null,
            report_at: null,
            state: null,
            detail: null,
            pr_url: null,
          },
          old,
        );
      break;
  }
}

/**
 * Keep how a snapshot says each task is now. A snapshot without `tasks` says nothing of them. `newer`: the tasks the
 * ledger has said more of since the snapshot was taken, which are left as they are.
 */
export function fleetSnapshot(
  db: sqlite.DatabaseSync,
  home: string,
  snap: Snapshot,
  newer: ReadonlySet<string>,
): void {
  if (!Array.isArray(snap.tasks)) return;
  const titles = new Map((snap.backlog?.records ?? []).map((r) => [r.id, r.title]));
  const listed = new Set<string>();
  for (const t of snap.tasks) {
    if (typeof t.id !== "string" || !t.id) continue;
    listed.add(t.id);
    if (newer.has(t.id)) continue;
    const old = fleetRow(db, home, t.id);
    write(
      db,
      home,
      t.id,
      {
        live: 1,
        kind: text(t.kind) ?? undefined,
        // The dispatch record's name stays: the snapshot's is the same project, by its path.
        project: old?.project ?? projectName(t.project) ?? undefined,
        harness: text(t.harness) ?? undefined,
        model: text(t.model) ?? undefined,
        title: text(titles.get(t.id)) ?? undefined,
        state: text(t.current_state?.state),
        detail: text(t.current_state?.detail),
        branch: text(t.branch),
        pr_url: text(t.pr?.url) ?? undefined,
        endpoint: t.endpoint?.exists === false ? "absent" : text(t.endpoint?.status),
        worktree: text(t.paths?.worktree?.path),
      },
      old,
    );
  }
  const live = db.prepare("SELECT task FROM fleet_tasks WHERE home = ? AND live = 1").all(home) as {
    task: string;
  }[];
  for (const { task } of live)
    if (!listed.has(task) && !newer.has(task))
      db.prepare("UPDATE fleet_tasks SET live = 0 WHERE home = ? AND task = ?").run(home, task);
}
