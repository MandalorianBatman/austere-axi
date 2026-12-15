// The no-mistakes source: cards from the runs no-mistakes (github.com/kunchenguid/no-mistakes, Kun Chen, MIT) records
// in `$NM_HOME/state.sqlite` (default ~/.no-mistakes). The database is opened read-only, the way no-mistakes' own
// `axi status` and `export` read it: nothing is created, migrated or written, and the daemon is never asked. One card
// per branch, keyed by ("<home>#<repo id>", branch), from the branch's newest run.
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import type * as sqlite from "node:sqlite";
import { factsBody, prUrl, writeIfNew } from "./cards.ts";
import type { CardPatch } from "./cards.ts";
import { loadSqlite } from "./hub.ts";
import { inTransaction } from "./projects.ts";

/** Runs changed longer ago than this are not read: adding a home with years of runs makes no cards for them. */
const RECENT_S = 14 * 24 * 3600;
/** A gate parked this long waits for a person, not for the agent driving the run. */
const PARKED_S = 10 * 60;

/** A run row (no-mistakes' `runs`, joined with `repos`): the columns the cards read. Later columns may be missing. */
export interface NmRun {
  id: string;
  repo_id: string;
  branch: string;
  head_sha: string;
  status: string;
  pr_url: string | null;
  pr_state?: string | null;
  error: string | null;
  awaiting_agent_since?: number | null;
  updated_at: number;
  working_path: string;
  upstream_url: string;
}

/** A step row (no-mistakes' `step_results`). */
export interface NmStep {
  run_id: string;
  step_name: string;
  step_order: number;
  status: string;
  error: string | null;
}

/** The no-mistakes home as stored: absolute, links resolved. Throws when it holds no state.sqlite. */
export function nmHome(dir: string | undefined): string {
  const home = path.resolve(dir || process.env.NM_HOME || path.join(os.homedir(), ".no-mistakes"));
  if (!fs.existsSync(path.join(home, "state.sqlite")))
    throw new Error(`${home} is not a no-mistakes home (no state.sqlite)`);
  return fs.realpathSync(home);
}

/** Each branch's newest run changed since `since` (Unix seconds), with its steps. */
export async function readRuns(
  home: string,
  since: number,
): Promise<{ runs: NmRun[]; steps: NmStep[] }> {
  const DatabaseSync = await loadSqlite();
  const db = new DatabaseSync(path.join(home, "state.sqlite"), { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    // One read transaction: the runs and their steps agree.
    db.exec("BEGIN");
    try {
      const runs = db
        .prepare(
          `SELECT r.*, p.working_path, p.upstream_url FROM runs r JOIN repos p ON p.id = r.repo_id
           WHERE r.updated_at >= ? AND NOT EXISTS (SELECT 1 FROM runs n WHERE n.repo_id = r.repo_id AND n.branch = r.branch
             AND (n.created_at > r.created_at OR (n.created_at = r.created_at AND n.id > r.id)))`,
        )
        .all(since) as unknown as NmRun[];
      const steps = runs.length
        ? (db
            .prepare(
              `SELECT run_id, step_name, step_order, status, error FROM step_results
               WHERE run_id IN (${runs.map(() => "?").join(",")}) ORDER BY step_order`,
            )
            .all(...runs.map((r) => r.id)) as unknown as NmStep[])
        : [];
      return { runs, steps };
    } finally {
      db.exec("COMMIT");
    }
  } finally {
    db.close();
  }
}

const STEP_LABEL: Record<string, string> = {
  intent: "Intent",
  rebase: "Rebase",
  review: "Review",
  test: "Tests",
  document: "Docs",
  lint: "Lint",
  push: "Push",
  pr: "PR",
  ci: "CI",
};

function stepLabel(name: string): string {
  // A repository's own command gate is `gate.<label>.<n>`.
  return STEP_LABEL[name] ?? (name.startsWith("gate.") ? `Gate ${name.split(".")[1]}` : name);
}

function firstLine(s: string | null | undefined, max = 300): string {
  return (s ?? "").trim().split(/\r?\n/)[0].slice(0, max);
}

/** The run's steps as checked facts, under the card's detail: what passed, and what failed, was skipped or is still to come. */
function stepsBody(detail: string | null | undefined, run: NmRun, steps: NmStep[]): string {
  const facts: string[] = [];
  const notDone: string[] = [];
  for (const s of steps) {
    const label = stepLabel(s.step_name);
    if (s.status === "completed") facts.push(`${label} passed.`);
    else if (s.status === "failed")
      notDone.push(`${label} failed${s.error ? `: ${firstLine(s.error)}` : "."}`);
    else if (s.status === "skipped") notDone.push(`${label} skipped.`);
    else if (s.status === "awaiting_approval" || s.status === "fix_review")
      notDone.push(`${label} is waiting for an answer at its gate.`);
    else notDone.push(`${label} not done yet.`);
  }
  const how = `no-mistakes run \`${run.id}\` on \`${run.branch}\` at \`${run.head_sha.slice(0, 7)}\`. \`no-mistakes axi status --run ${run.id}\` in \`${run.working_path}\` shows it.`;
  return factsBody(detail, facts, how, notDone);
}

function projectOf(run: NmRun): string {
  const m = /([^/:]+?)(\.git)?\/?$/.exec(run.upstream_url || "");
  return m?.[1] || path.basename(run.working_path);
}

/** The card a branch's newest run makes. */
export function runPatch(run: NmRun, steps: NmStep[], now = Date.now() / 1000): CardPatch {
  const project = projectOf(run);
  const url = prUrl(run.pr_url ?? "") ?? (run.pr_url || null);
  const base: CardPatch = { project, url, actions: "[]", priority: null, holds: 0 };
  const parked = steps.find((s) => s.status === "awaiting_approval" || s.status === "fix_review");
  const failed = steps.find((s) => s.status === "failed");
  const card = (p: CardPatch & { title: string }): CardPatch => ({
    ...base,
    ...p,
    body: stepsBody(p.text, run, steps),
  });
  if (run.pr_state === "merged")
    return card({
      kind: "note",
      raised_by: "app",
      state: "done",
      stopped: 0,
      title: `Merged: ${run.branch}`,
      text: null,
    });
  if (run.pr_state === "closed" || run.status === "cancelled")
    return card({
      kind: "note",
      raised_by: "app",
      state: "done",
      stopped: 0,
      title: `${run.status === "cancelled" ? "Cancelled" : "Closed"}: ${run.branch}`,
      text: firstLine(run.error) || null,
    });
  if (run.status === "failed")
    return card({
      kind: "attention",
      raised_by: "app",
      state: "open",
      stopped: 1,
      title: `${run.branch}: ${failed ? `${stepLabel(failed.step_name)} failed` : "the run failed"}`,
      text: firstLine(failed?.error) || firstLine(run.error) || null,
    });
  if (run.status === "ci_monitor_interrupted")
    return card({
      kind: "attention",
      raised_by: "app",
      state: "open",
      stopped: 1,
      title: `${run.branch}: CI is no longer watched`,
      text: firstLine(run.error) || "The daemon restarted; the PR is still open.",
    });
  if (parked && run.awaiting_agent_since != null && now - run.awaiting_agent_since >= PARKED_S)
    return card({
      kind: "attention",
      raised_by: "app",
      state: "open",
      stopped: 1,
      title: `${run.branch}: ${stepLabel(parked.step_name)} waits at its gate`,
      text: `Nobody has answered it since it parked. \`no-mistakes axi status --run ${run.id}\` shows the findings.`,
    });
  if (
    url &&
    (run.status === "checks_passed" ||
      run.status === "handed_off" ||
      (run.status === "completed" && run.pr_state === "open"))
  )
    return card({
      kind: "merge",
      raised_by: "agent",
      state: "open",
      stopped: 0,
      title: `PR ready: ${run.branch}`,
      text: null,
    });
  if (run.status === "completed")
    return card({
      kind: "note",
      raised_by: "app",
      state: "done",
      stopped: 0,
      title: `Passed: ${run.branch}`,
      text: null,
    });
  const at = steps.find((s) => s.status !== "completed" && s.status !== "skipped");
  return card({
    kind: "note",
    raised_by: "agent",
    state: "working",
    stopped: 0,
    title: `${run.branch}: ${at ? stepLabel(at.step_name) : "starting"}`,
    text: null,
  });
}

/** One pass over a no-mistakes home: each branch's newest recent run onto its card. */
export async function syncNoMistakes(
  db: sqlite.DatabaseSync,
  home: string,
  now = Date.now(),
): Promise<{ runs: number }> {
  const { runs, steps } = await readRuns(home, Math.floor(now / 1000) - RECENT_S);
  inTransaction(db, () => {
    for (const run of runs)
      writeIfNew(
        db,
        "no-mistakes",
        `${home}#${run.repo_id}`,
        run.branch,
        runPatch(
          run,
          steps.filter((s) => s.run_id === run.id),
          now / 1000,
        ),
        run.updated_at * 1000,
      );
  });
  return { runs: runs.length };
}
