// Cards from no-mistakes (a recorded state.sqlite) and GitHub (a recorded `gh api graphql` answer), and one card per
// pull request across them and firstmate. No network: the CLI test puts a fake `gh` first on PATH.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type * as sqlite from "node:sqlite";
import { loadSqlite, openDatabase } from "../src/cli/hub.ts";
import { factsBody, getCard, listCards, markDone, prUrl, saveAnswer } from "../src/cli/cards.ts";
import type { Card } from "../src/cli/cards.ts";
import { addSource, applyRecord } from "../src/cli/firstmate.ts";
import { prChecks } from "../src/cli/fleet-view.ts";
import { factsOf, mergePull, syncCardPrs, syncGithub } from "../src/cli/github.ts";
import type { GhPull, GhPulls } from "../src/cli/github.ts";
import { syncNoMistakes } from "../src/cli/nomistakes.ts";
import { checkHtml } from "../src/cli/check.ts";
import { freePort } from "./port.ts";
import { waitForHealth } from "./health.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const FIX = path.join(ROOT, "test", "fixtures");
const PULLS = JSON.parse(
  fs.readFileSync(path.join(FIX, "github", "pulls.json"), "utf8"),
) as GhPulls;
/** The fixture's clock: T + 1 hour. */
const NOW = (1765800000 + 3600) * 1000;
const POSIX = { skip: process.platform === "win32" ? "a shell script stands in for gh" : false };

function tmp(): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-prs-")));
}

/** A no-mistakes home holding the recorded state.sqlite; `shift` seconds moves its runs' times (to today's for the CLI). */
async function nmHomeFixture(shift = 0): Promise<string> {
  const home = path.join(tmp(), "nm");
  fs.mkdirSync(home);
  const DatabaseSync = await loadSqlite();
  const db = new DatabaseSync(path.join(home, "state.sqlite"));
  // As no-mistakes opens it: in WAL mode the server's reads never block its writes.
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(fs.readFileSync(path.join(FIX, "no-mistakes", "state.sql"), "utf8"));
  if (shift)
    db.prepare(
      "UPDATE runs SET created_at = created_at + ?, updated_at = updated_at + ?, awaiting_agent_since = awaiting_agent_since + ?",
    ).run(shift, shift, shift);
  db.close();
  return home;
}

async function hubDb(): Promise<sqlite.DatabaseSync> {
  return openDatabase(":memory:");
}

const byTitle = (db: sqlite.DatabaseSync): Map<string, Card> =>
  new Map(listCards(db).map((c) => [c.title, c]));

function bodyChecks(c: Card): void {
  const r = checkHtml(`<script type="text/openui">${c.body}\n</script>`, { file: c.title });
  assert.deepEqual(r.errors, [], `${c.title}: ${JSON.stringify(r.errors)}`);
}

test("prUrl: one spelling for a GitHub PR, null for anything else", () => {
  assert.equal(
    prUrl("https://GitHub.com/Acme/Shop/pull/12/files#diff"),
    "https://github.com/acme/shop/pull/12",
  );
  assert.equal(prUrl("https://github.com/acme/shop/issues/12"), null);
  assert.equal(prUrl(null), null);
});

test("no-mistakes: each branch's newest recent run makes one card, read-only", async () => {
  const home = await nmHomeFixture();
  const db = await hubDb();
  const file = path.join(home, "state.sqlite");
  const before = fs.statSync(file).mtimeMs;
  try {
    await syncNoMistakes(db, home, NOW);
    const cards = byTitle(db);
    assert.deepEqual([...cards.keys()].sort(), [
      "Merged: dark-mode",
      "PR ready: export-csv",
      "ci-watch: CI is no longer watched",
      "fix-login: Tests failed",
      "flaky-ci: Tests",
      "pick-db: Review waits at its gate",
    ]);
    const failed = cards.get("fix-login: Tests failed")!;
    assert.equal(failed.kind, "attention");
    assert.equal(failed.group, "Stopped on you");
    assert.equal(failed.project, "shop");
    assert.equal(failed.text, "3 tests failed in auth.test.ts");
    assert.match(failed.body, /CheckedFacts\(\["Review passed\."\]/);
    assert.match(failed.body, /Tests failed: 3 tests failed in auth\.test\.ts/);
    assert.match(failed.body, /Lint not done yet\./);
    const ready = cards.get("PR ready: export-csv")!;
    assert.equal(ready.kind, "merge");
    assert.equal(ready.url, "https://github.com/acme/shop/pull/12");
    assert.match(ready.body, /Gate typecheck passed\./);
    assert.deepEqual(ready.actions, [], "no-mistakes cards have no buttons");
    assert.equal(cards.get("Merged: dark-mode")!.state, "done");
    assert.equal(cards.get("flaky-ci: Tests")!.state, "working");
    for (const c of cards.values()) bodyChecks(c);
    // A gate parked for less than 10 minutes waits for the driving agent, not the owner.
    await syncNoMistakes(db, home, (1765798200 + 300) * 1000);
    assert.equal(byTitle(db).get("pick-db: Review")?.kind, "note");
    assert.equal(fs.statSync(file).mtimeMs, before, "state.sqlite is never written");
    assert.ok(!fs.existsSync(path.join(home, "state.sqlite-journal")));
  } finally {
    db.close();
    fs.rmSync(path.dirname(home), {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    });
  }
});

test("no-mistakes: a card the owner put away stays away until the run changes", async () => {
  const home = await nmHomeFixture();
  const db = await hubDb();
  try {
    await syncNoMistakes(db, home, NOW);
    const failed = byTitle(db).get("fix-login: Tests failed")!;
    markDone(db, failed.id, NOW);
    await syncNoMistakes(db, home, NOW + 60_000);
    assert.equal(getCard(db, failed.id)!.state, "done", "the same run is not news");
    const DatabaseSync = await loadSqlite();
    const nm = new DatabaseSync(path.join(home, "state.sqlite"));
    nm.exec(
      "UPDATE runs SET status = 'checks_passed', pr_url = 'https://github.com/acme/shop/pull/20', pr_state = 'open', updated_at = 1765803000 WHERE id = 'run-a'; UPDATE step_results SET status = 'completed' WHERE run_id = 'run-a'",
    );
    nm.close();
    await syncNoMistakes(db, home, NOW + 120_000);
    const again = getCard(db, failed.id)!;
    assert.equal(again.kind, "merge");
    assert.equal(again.state, "open");
    assert.equal(again.group, "Waiting on you");
  } finally {
    db.close();
    fs.rmSync(path.dirname(home), {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    });
  }
});

// The crew summary's "pull request and its checks" (the Tasks panel).
test("the crew reads a pull request's checks as the card of its run or pull request says them", async () => {
  const home = await nmHomeFixture();
  const db = await hubDb();
  const DatabaseSync = await loadSqlite();
  const pull = (n: number) => prChecks(db).get(`https://github.com/acme/shop/pull/${n}`);
  /** The export-csv run (pull request 12) after `sql`, as the next pass reads it. */
  const after = async (sql: string) => {
    const nm = new DatabaseSync(path.join(home, "state.sqlite"));
    nm.exec(sql);
    nm.close();
    await syncNoMistakes(db, home, NOW);
    return pull(12);
  };
  const run = (set: string) => after(`UPDATE runs SET ${set} WHERE id = 'run-b'`);
  try {
    await syncNoMistakes(db, home, NOW);
    // Ready, merged, and one whose CI is no longer watched.
    assert.deepEqual([pull(12), pull(9), pull(14)], ["passing", "merged", null]);
    assert.equal(await run("status = 'running'"), "running");
    assert.equal(await run("status = 'completed', pr_state = 'none'"), "passing", "Passed");
    assert.equal(await run("status = 'cancelled', pr_state = 'open'"), null);
    assert.equal(await run("status = 'running', pr_state = 'closed'"), "closed");
    assert.equal(await run("status = 'failed', pr_state = 'open'"), "failing");
    assert.equal(
      await after(
        "UPDATE runs SET status = 'running', awaiting_agent_since = 1765798200 WHERE id = 'run-b'; UPDATE step_results SET status = 'awaiting_approval' WHERE id = 'b4'",
      ),
      null,
      "waits at its gate",
    );
    addSource(db, "acme/shop", Date.parse("2025-12-15T10:00:00Z"), "github");
    await syncGithub(db, "acme/shop", { fetch: async () => PULLS, now: NOW });
    // GitHub's word wins over a run's: ready, failing, a draft, conflicts, a review request.
    assert.deepEqual(
      [pull(12), pull(14), pull(16), pull(17), pull(15)],
      ["passing", "failing", null, "conflicts", null],
    );
  } finally {
    db.close();
    fs.rmSync(path.dirname(home), {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    });
  }
});

test("github: review requests, merges, failures, conflicts and merges after the repo was added", async () => {
  const db = await hubDb();
  try {
    addSource(db, "acme/shop", Date.parse("2025-12-15T10:00:00Z"), "github");
    await syncGithub(db, "acme/shop", { fetch: async () => PULLS, now: NOW });
    const cards = byTitle(db);
    assert.deepEqual([...cards.keys()].sort(), [
      "Checks failing: #14 Retry the flaky upload test",
      "Conflicts: #17 Rename the billing tables",
      "Draft: #16 Bump the build image",
      "Merged: #9 Dark mode for charts",
      "Ready to merge: #12 Export spending as CSV",
      "Review: #15 Add a dark theme",
    ]);
    const merge = cards.get("Ready to merge: #12 Export spending as CSV")!;
    assert.equal(merge.kind, "merge");
    assert.deepEqual(merge.actions, [{ label: "Merge (squash)" }]);
    assert.match(merge.body, /Head commit `12fffff`/);
    assert.deepEqual(merge.pr, {
      url: "https://github.com/acme/shop/pull/12",
      number: 12,
      facts: {
        state: "open",
        checks: "passed",
        failed: [],
        review: "approved",
        additions: 214,
        deletions: 9,
      },
    });
    const failing = cards.get("Checks failing: #14 Retry the flaky upload test")!;
    assert.equal(failing.kind, "attention");
    assert.equal(failing.group, "Stopped on you");
    assert.equal(failing.pr!.facts!.checks, "failed");
    assert.deepEqual(failing.pr!.facts!.failed, ["test (node 22)"]);
    const review = cards.get("Review: #15 Add a dark theme")!;
    assert.equal(review.kind, "decision");
    assert.equal(review.text, "sam asked for your review.");
    assert.match(review.body, /sam asked for your review\./);
    assert.match(
      cards.get("Conflicts: #17 Rename the billing tables")!.body,
      /It no longer merges cleanly into its base\./,
    );
    // Facts are kept only for pull requests a card names.
    assert.deepEqual(
      (db.prepare("SELECT url FROM card_prs ORDER BY url").all() as { url: string }[]).map(
        (r) => r.url,
      ),
      [12, 14, 15, 16, 17, 9].map((n) => `https://github.com/acme/shop/pull/${n}`).sort(),
    );
    assert.equal(review.pr!.facts!.checks, "running");
    assert.equal(review.pr!.facts!.review, "needed");
    assert.equal(cards.get("Merged: #9 Dark mode for charts")!.state, "done");
    for (const c of cards.values()) bodyChecks(c);
    // Merge runs gh at the head the card showed, with the repository's method; another label merges nothing.
    const ran: string[][] = [];
    const via = await mergePull(db, merge, "Merge (squash)", async (args) => ran.push(args));
    assert.equal(via, "gh pr merge --squash");
    assert.deepEqual(ran, [
      [
        "pr",
        "merge",
        "https://github.com/acme/shop/pull/12",
        "--squash",
        "--match-head-commit",
        `12${"f".repeat(38)}`,
      ],
    ]);
    await assert.rejects(mergePull(db, merge, "Hold off", async (args) => ran.push(args)));
    assert.equal(ran.length, 1);
    // Answered (Sent) stays Sent while the PR has no news; merged, it becomes a done note.
    saveAnswer(
      db,
      merge.id,
      { action: "Merge (squash)", values: null, reply: null, notes: [] },
      NOW + 1,
    );
    await syncGithub(db, "acme/shop", { fetch: async () => PULLS, now: NOW + 2 });
    assert.equal(getCard(db, merge.id)!.state, "sent");
    const merged = structuredClone(PULLS);
    const pr12 = merged.data.repository!.open.nodes.shift()!;
    merged.data.repository!.ended.nodes.unshift({
      ...pr12,
      state: "MERGED",
      mergedAt: "2025-12-15T12:10:00Z",
    });
    await syncGithub(db, "acme/shop", { fetch: async () => merged, now: NOW + 3 });
    const done = getCard(db, merge.id)!;
    assert.equal(done.title, "Merged: #12 Export spending as CSV");
    assert.equal(done.state, "done");
    // A new head from a pass that started before the last write is still a new version of the card.
    const moved = structuredClone(PULLS);
    moved.data.repository!.open.nodes[0].headRefOid = "ab".repeat(20);
    const before = getCard(db, merge.id)!.updated_at;
    await syncGithub(db, "acme/shop", { fetch: async () => moved, now: NOW - 60_000 });
    assert.ok(getCard(db, merge.id)!.updated_at > before);
    // Someone else's PR merged since the add makes no card.
    const stranger = structuredClone(PULLS);
    stranger.data.repository!.ended.nodes.unshift({
      ...stranger.data.repository!.open.nodes[5],
      number: 30,
      url: "https://github.com/acme/shop/pull/30",
      state: "MERGED",
      mergedAt: "2025-12-15T12:20:00Z",
    });
    await syncGithub(db, "acme/shop", { fetch: async () => stranger, now: NOW + 3 });
    assert.ok(!listCards(db).some((c) => c.title.includes("#30")));
    // A PR that stops making a card (the review was given) puts its card away.
    const reviewed = structuredClone(PULLS);
    reviewed.data.repository!.open.nodes[2].reviewRequests.nodes = [];
    await syncGithub(db, "acme/shop", { fetch: async () => reviewed, now: NOW + 4 });
    assert.equal(getCard(db, review.id)!.state, "done");
  } finally {
    db.close();
  }
});

test("one card per PR: firstmate's wins over no-mistakes'; its default body shows the run's checks", async () => {
  const home = await nmHomeFixture();
  const db = await hubDb();
  try {
    await syncNoMistakes(db, home, NOW);
    const on = (n: number) =>
      listCards(db).filter((c) => prUrl(c.url) === `https://github.com/acme/shop/pull/${n}`);
    assert.equal(on(12).length, 1);
    assert.equal(on(12)[0].source, "no-mistakes");
    // firstmate's task opens the same PR (another spelling): its card is the one, and its plain body shows the run's.
    applyRecord(db, "/fm", {
      ts: NOW / 1000 + 10,
      event: "task.pr_ready",
      task: "export-csv",
      pr: "https://github.com/Acme/shop/pull/12",
    });
    assert.equal(on(12).length, 1);
    const fm = on(12)[0];
    assert.equal(fm.source, "firstmate");
    assert.equal(fm.kind, "merge");
    assert.deepEqual(
      fm.actions.map((a) => a.label),
      ["Merge it", "Hold off"],
    );
    assert.match(fm.body, /Gate typecheck passed\./);
    // A filter never shows the card put behind another.
    assert.equal(
      listCards(db, { source: "no-mistakes" }).filter((c) => c.url?.endsWith("/12")).length,
      0,
    );
    // Put away, every card on the PR goes with it.
    markDone(db, fm.id, NOW + 20_000);
    assert.ok(
      (
        db.prepare("SELECT state FROM cards WHERE url LIKE '%/pull/12'").all() as {
          state: string;
        }[]
      ).every((r) => r.state === "done"),
    );
  } finally {
    db.close();
    fs.rmSync(path.dirname(home), {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    });
  }
});

test("one card per PR: firstmate's wins, then the most urgent, then GitHub's; its status line shows GitHub's checks", async () => {
  const home = await nmHomeFixture();
  const db = await hubDb();
  try {
    addSource(db, "acme/shop", Date.parse("2025-12-15T10:00:00Z"), "github");
    await syncNoMistakes(db, home, NOW);
    await syncGithub(db, "acme/shop", { fetch: async () => PULLS, now: NOW });
    const on = (n: number) =>
      listCards(db).filter((c) => prUrl(c.url) === `https://github.com/acme/shop/pull/${n}`);
    // #12: both say merge; GitHub's (live) shows, with its Merge button.
    assert.equal(on(12).length, 1);
    assert.equal(on(12)[0].source, "github");
    // #14: no-mistakes and GitHub both say attention; GitHub's shows.
    assert.equal(on(14).length, 1);
    assert.equal(on(14)[0].title, "Checks failing: #14 Retry the flaky upload test");
    // #9: merged on both.
    assert.equal(on(9).length, 1);
    // Put away, GitHub's card on #14 never hides no-mistakes' news about it.
    markDone(db, on(14)[0].id, NOW + 5);
    const nm = new (await loadSqlite())(path.join(home, "state.sqlite"));
    nm.exec(
      "UPDATE runs SET error = 'restarted again', updated_at = updated_at + 10 WHERE id = 'run-g'",
    );
    nm.close();
    await syncNoMistakes(db, home, NOW + 10);
    assert.equal(on(14)[0].source, "no-mistakes");
    assert.equal(on(14)[0].state, "open");
    // A filter never shows the card put behind another.
    assert.equal(
      listCards(db, { source: "no-mistakes" }).filter((c) => c.url?.endsWith("/12")).length,
      0,
    );
    // firstmate's task opens the same PR: its card is the one, with GitHub's checks on its status line. Its plain
    // body borrows the no-mistakes run's: GitHub's own body only names the commit.
    applyRecord(db, "/fm", {
      ts: NOW / 1000 + 10,
      event: "task.pr_ready",
      task: "export-csv",
      pr: "https://github.com/Acme/shop/pull/12",
    });
    assert.equal(on(12).length, 1);
    const fm = on(12)[0];
    assert.equal(fm.source, "firstmate");
    assert.equal(fm.kind, "merge");
    assert.deepEqual(
      fm.actions.map((a) => a.label),
      ["Merge it", "Hold off"],
    );
    assert.equal(fm.pr!.facts!.checks, "passed");
    assert.match(fm.body, /Gate typecheck passed\./);
    assert.match(
      getCard(db, fm.id)!.body,
      /Gate typecheck passed\./,
      "the card's own page shows the same body",
    );
    // A GitHub body with a detail line is still lent, ahead of the run's.
    applyRecord(db, "/fm", {
      ts: NOW / 1000 + 11,
      event: "task.pr_ready",
      task: "billing",
      pr: "https://github.com/acme/shop/pull/17",
    });
    assert.equal(on(17)[0].source, "firstmate");
    assert.match(on(17)[0].body, /It no longer merges cleanly into its base\./);
    // Put away, every card on the PR goes with it.
    markDone(db, fm.id, NOW + 20_000);
    assert.equal(on(12).length, 1);
    assert.ok(
      (
        db.prepare("SELECT state FROM cards WHERE url LIKE '%/pull/12'").all() as {
          state: string;
        }[]
      ).every((r) => r.state === "done"),
    );
  } finally {
    db.close();
    fs.rmSync(path.dirname(home), {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    });
  }
});

/** The recorded pulls.json's open PR `number`, as the one-pull-request read answers it. */
function recordedPull(number: number): GhPull {
  return structuredClone(PULLS.data.repository!.open.nodes.find((p) => p.number === number)!);
}

test("a PR's status facts: checks from GitHub's rollup, the review it still wants, a merged state", () => {
  const conflicting = recordedPull(17);
  conflicting.reviewDecision = "CHANGES_REQUESTED";
  conflicting.commits.nodes[0].commit.statusCheckRollup = null;
  assert.equal(factsOf(conflicting).checks, "none");
  assert.equal(factsOf(conflicting).review, "changes");
  assert.equal(factsOf(recordedPull(14)).review, null);
  assert.equal(factsOf({ ...recordedPull(12), state: "MERGED" }).state, "merged");
  // More than 100 checks: the rollup still says failed when the names read are all green.
  const many = recordedPull(12);
  many.commits.nodes[0].commit.statusCheckRollup!.state = "ERROR";
  assert.deepEqual([factsOf(many).checks, factsOf(many).failed], ["failed", []]);
});

test("a card naming a PR gets its status line, whichever source posted it; a quiet pass writes nothing", async () => {
  const db = await hubDb();
  const url = "https://github.com/acme/shop/pull/14";
  try {
    const at = Date.now();
    applyRecord(db, "/fm", {
      ts: at / 1000,
      event: "task.pr_ready",
      task: "flaky",
      pr: "https://github.com/Acme/shop/pull/14",
    });
    const asked: string[] = [];
    const read = async (u: string) => {
      asked.push(u);
      return recordedPull(14);
    };
    const card = () => listCards(db)[0];
    assert.deepEqual(card().pr, { url, number: 14, facts: null });
    const writes = () => (db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
    assert.deepEqual(await syncCardPrs(db, { fetch: read, now: at, every: 1000 }), []);
    assert.equal(card().pr!.facts!.checks, "failed");
    // Not due yet: GitHub is not asked. Due with the same answer: nothing is written, so the hub's pulse stays.
    await syncCardPrs(db, { fetch: read, now: at + 999, every: 1000 });
    assert.deepEqual(asked, [url]);
    const before = writes();
    await syncCardPrs(db, { fetch: read, now: at + 1000, every: 1000 });
    assert.deepEqual(asked, [url, url]);
    assert.equal(writes(), before);
    // A failed read drops the facts it can no longer vouch for, and waits twice as long.
    const down = async () => {
      throw Object.assign(new Error("exit 1"), { stderr: "HTTP 502\n" });
    };
    assert.deepEqual(await syncCardPrs(db, { fetch: down, now: at + 2000, every: 1000 }), [
      `${url}: HTTP 502`,
    ]);
    assert.equal(card().pr!.facts, null);
    await syncCardPrs(db, { fetch: read, now: at + 3999, every: 1000 });
    assert.equal(asked.length, 2);
    await syncCardPrs(db, { fetch: read, now: at + 4000, every: 1000 });
    assert.equal(asked.length, 3);
    // Merged: read once more, then never again.
    const merged = async () => ({ ...recordedPull(14), state: "MERGED" as const });
    await syncCardPrs(db, { fetch: merged, now: at + 5000, every: 1000 });
    await syncCardPrs(db, { fetch: read, now: at + 9000, every: 1000 });
    assert.equal(asked.length, 3);
    assert.equal(card().pr!.facts!.state, "merged");
  } finally {
    db.close();
  }
});

test("a PR read with its repository is not read again on its own until that pass is due", async () => {
  const db = await hubDb();
  try {
    addSource(db, "acme/shop", Date.parse("2025-12-15T10:00:00Z"), "github");
    await syncGithub(db, "acme/shop", { fetch: async () => PULLS, now: NOW, every: 600_000 });
    const asked: string[] = [];
    const read = async (u: string) => {
      asked.push(u);
      return recordedPull(14);
    };
    await syncCardPrs(db, { fetch: read, now: NOW + 599_999 });
    assert.equal(asked.length, 0);
    await syncCardPrs(db, { fetch: read, now: NOW + 600_000 });
    assert.ok(asked.includes("https://github.com/acme/shop/pull/12"));
  } finally {
    db.close();
  }
});

test(
  "the server: a gh that hangs on a card's pull request never holds back the next pass",
  POSIX,
  async () => {
    const state = tmp();
    const home = await nmHomeFixture(Math.floor(Date.now() / 1000) - NOW / 1000);
    const bin = path.join(state, "bin");
    fs.mkdirSync(bin);
    // Hangs while the state dir stands, so nothing is left running after the test.
    const asked = path.join(state, "asked");
    fs.writeFileSync(
      path.join(bin, "gh"),
      `#!/bin/sh\ntouch ${JSON.stringify(asked)}\nwhile [ -e ${JSON.stringify(asked)} ]; do sleep 0.2; done\n`,
      { mode: 0o755 },
    );
    const port = await freePort();
    const env = {
      ...process.env,
      AUSTERE_AXI_STATE_DIR: state,
      AUSTERE_AXI_PORT: String(port),
      AUSTERE_AXI_NO_TAILSCALE: "1",
      AUSTERE_AXI_NO_OPEN: "1",
      AUSTERE_AXI_CLOUD_URL: "http://127.0.0.1:9",
      AUSTERE_AXI_CARD_POLL_MS: "100",
      OPENUI_TELEMETRY_DISABLED: "1",
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      NM_HOME: home,
    };
    const main = path.join(ROOT, "src", "cli", "main.ts");
    assert.equal(spawnSync(process.execPath, [main, "card", "no-mistakes"], { env }).status, 0);
    const server = spawn(process.execPath, [main, "server", "--port", String(port)], {
      env,
      stdio: ["ignore", "ignore", "pipe"],
    });
    const until = async (done: () => boolean) => {
      const end = Date.now() + 10_000;
      while (!done() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    };
    try {
      await waitForHealth(port, server);
      await until(() => fs.existsSync(asked));
      assert.ok(fs.existsSync(asked), "the server is waiting on gh");
      const DatabaseSync = await loadSqlite();
      const nm = new DatabaseSync(path.join(home, "state.sqlite"));
      nm.exec("PRAGMA busy_timeout = 5000");
      nm.exec(
        "UPDATE step_results SET status = 'failed', error = 'lint: 2 problems' WHERE id = 'a4'; UPDATE step_results SET status = 'completed' WHERE id = 'a3'; UPDATE runs SET updated_at = updated_at + 1 WHERE id = 'run-a'",
      );
      nm.close();
      const list = () =>
        spawnSync(process.execPath, [main, "card", "list"], { env, encoding: "utf8" }).stdout;
      await until(() => list().includes("fix-login: Lint failed"));
      assert.match(list(), /fix-login: Lint failed/);
    } finally {
      if (server.exitCode === null) {
        const exited = new Promise((r) => server.once("exit", r));
        server.kill();
        await exited;
      }
      for (const dir of [state, path.dirname(home)])
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  },
);

test("a review or a check result at the same head is news: the card comes back, or is new again", async () => {
  const db = await hubDb();
  try {
    addSource(db, "acme/shop", Date.parse("2025-12-15T10:00:00Z"), "github");
    await syncGithub(db, "acme/shop", { fetch: async () => PULLS, now: NOW });
    const failing = byTitle(db).get("Checks failing: #14 Retry the flaky upload test")!.id;
    const ready = byTitle(db).get("Ready to merge: #12 Export spending as CSV")!.id;
    markDone(db, failing, NOW + 1);
    const before = getCard(db, ready)!;
    const next = structuredClone(PULLS);
    const pull = (n: number) => next.data.repository!.open.nodes.find((p) => p.number === n)!;
    // Another check of #14 finishes, and a reviewer of #12 asks for changes: same heads, same titles.
    const rollup = pull(14).commits.nodes[0]!.commit.statusCheckRollup!;
    const lint = rollup.contexts.nodes.push({ __typename: "CheckRun", name: "lint" }) - 1;
    Object.assign(rollup.contexts.nodes[lint]!, { status: "COMPLETED", conclusion: "SUCCESS" });
    pull(12).reviewDecision = "CHANGES_REQUESTED";
    await syncGithub(db, "acme/shop", { fetch: async () => next, now: NOW + 2 });
    assert.equal(getCard(db, failing)!.state, "open");
    const after = getCard(db, ready)!;
    assert.ok(after.updated_at > before.updated_at, "the merge card is a new version");
    assert.equal(after.body, before.body);
    // The same answer again is no news.
    markDone(db, failing, NOW + 3);
    await syncGithub(db, "acme/shop", { fetch: async () => next, now: NOW + 4 });
    assert.equal(getCard(db, failing)!.state, "done");
    assert.equal(getCard(db, ready)!.updated_at, after.updated_at);
  } finally {
    db.close();
  }
});

test("an upgrade rewrites a GitHub card's older body without bringing back a card put away", async () => {
  const db = await hubDb();
  try {
    addSource(db, "acme/shop", Date.parse("2025-12-15T10:00:00Z"), "github");
    await syncGithub(db, "acme/shop", { fetch: async () => PULLS, now: NOW });
    const title = "Checks failing: #14 Retry the flaky upload test";
    // As an earlier version left it: the checks listed in the body, under another digest of the same head.
    const id = byTitle(db).get(title)!.id;
    db.prepare("UPDATE cards SET body = ? WHERE id = ?").run(
      factsBody("Failed: test (node 22).", ["build passed."], "GitHub's checks.", []),
      id,
    );
    db.prepare("UPDATE card_events SET hash = ? WHERE task_key = '#14'").run(
      `14${"f".repeat(38)}:earlier`,
    );
    markDone(db, id, NOW + 1);
    const put = getCard(db, id)!;
    await syncGithub(db, "acme/shop", { fetch: async () => PULLS, now: NOW + 2 });
    const now = getCard(db, id)!;
    assert.equal(now.state, "done");
    assert.equal(now.updated_at, put.updated_at);
    assert.doesNotMatch(now.body, /CheckedFacts/);
    await syncGithub(db, "acme/shop", { fetch: async () => PULLS, now: NOW + 2 });
    assert.equal(getCard(db, id)!.state, "done", "nor on the pass after");
    // A new commit is news all the same.
    const moved = structuredClone(PULLS);
    moved.data.repository!.open.nodes.find((p) => p.number === 14)!.headRefOid = "ab".repeat(20);
    await syncGithub(db, "acme/shop", { fetch: async () => moved, now: NOW + 3 });
    assert.equal(getCard(db, id)!.state, "open");
  } finally {
    db.close();
  }
});

test("a review asked again after an upgrade comes back, its card still in the older format", async () => {
  const db = await hubDb();
  try {
    addSource(db, "acme/shop", Date.parse("2025-12-15T10:00:00Z"), "github");
    await syncGithub(db, "acme/shop", { fetch: async () => PULLS, now: NOW });
    const id = byTitle(db).get("Review: #15 Add a dark theme")!.id;
    const given = structuredClone(PULLS);
    given.data.repository!.open.nodes.find((p) => p.number === 15)!.reviewRequests.nodes = [];
    await syncGithub(db, "acme/shop", { fetch: async () => given, now: NOW + 1 });
    assert.equal(getCard(db, id)!.state, "done");
    // As an earlier version left it: put away by the source, its body still listing the checks.
    db.prepare("UPDATE cards SET body = ? WHERE id = ?").run(
      factsBody("sam asked for your review.", [], "GitHub's checks.", []),
      id,
    );
    await syncGithub(db, "acme/shop", { fetch: async () => PULLS, now: NOW + 2 });
    assert.equal(getCard(db, id)!.state, "open");
  } finally {
    db.close();
  }
});

test(
  "CLI: card github and card no-mistakes add, read, list and stop their sources",
  POSIX,
  async () => {
    const state = tmp();
    const home = await nmHomeFixture(Math.floor(Date.now() / 1000) - NOW / 1000);
    const bin = path.join(state, "bin");
    fs.mkdirSync(bin);
    // The fake gh: the recorded answer for `api graphql`, a record of anything else.
    fs.writeFileSync(
      path.join(bin, "gh"),
      `#!/bin/sh\nif [ "$1" = api ]; then cat ${JSON.stringify(path.join(FIX, "github", "pulls.json"))}; else echo "$@" >> ${JSON.stringify(path.join(state, "gh-calls"))}; fi\n`,
      { mode: 0o755 },
    );
    const env = {
      ...process.env,
      AUSTERE_AXI_STATE_DIR: state,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      NM_HOME: home,
    };
    const cli = (args: string[]) =>
      spawnSync(process.execPath, [path.join(ROOT, "src", "cli", "main.ts"), ...args], {
        env,
        encoding: "utf8",
      });
    try {
      assert.match(cli(["card", "github"]).stdout, /github: none/);
      assert.equal(cli(["card", "no-mistakes", state]).status, 1, "not a no-mistakes home");
      assert.equal(cli(["card", "github", "not a repo"]).status, 1);
      const add = cli(["card", "github", "https://github.com/Acme/Shop"]);
      assert.equal(add.status, 0, add.stdout + add.stderr);
      assert.match(add.stdout, /repo: acme\/shop/);
      assert.match(cli(["card", "list"]).stdout, /Ready to merge: #12 Export spending as CSV/);
      const nm = cli(["card", "no-mistakes"]);
      assert.equal(nm.status, 0, nm.stdout + nm.stderr);
      assert.match(nm.stdout, /added: true/);
      assert.match(cli(["card", "list"]).stdout, /fix-login: Tests failed/);
      assert.match(cli(["card", "sync"]).stdout, /status: ok/);
      assert.match(cli(["card", "github", "acme/shop", "--off"]).stdout, /stopped:/);
      assert.match(cli(["card", "no-mistakes", "--off"]).stdout, /stopped:/);
      assert.match(cli(["card", "no-mistakes"]).stdout, /added: true/, "a home can be added again");
      assert.ok(!fs.existsSync(path.join(state, "gh-calls")), "nothing but reads went to gh");
    } finally {
      fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
      fs.rmSync(path.dirname(home), {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 100,
      });
    }
  },
);

test("the server: a no-mistakes home keeps it up past its idle time, and it reads the home each fourth pass", async () => {
  const state = tmp();
  const home = await nmHomeFixture(Math.floor(Date.now() / 1000) - NOW / 1000);
  const port = await freePort();
  const env = {
    ...process.env,
    AUSTERE_AXI_STATE_DIR: state,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_TAILSCALE: "1",
    // Cards here name made-up pull requests: never ask the real gh about them.
    AUSTERE_AXI_NO_PR_STATUS: "1",
    AUSTERE_AXI_NO_OPEN: "1",
    AUSTERE_AXI_CLOUD_URL: "http://127.0.0.1:9",
    AUSTERE_AXI_CARD_POLL_MS: "100",
    AUSTERE_AXI_IDLE_TIMEOUT_MS: "300",
    OPENUI_TELEMETRY_DISABLED: "1",
    NM_HOME: home,
  };
  const main = path.join(ROOT, "src", "cli", "main.ts");
  assert.equal(spawnSync(process.execPath, [main, "card", "no-mistakes"], { env }).status, 0);
  const server = spawn(process.execPath, [main, "server", "--port", String(port)], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  try {
    await waitForHealth(port, server);
    // The run fails again at another step: the server's next read shows it.
    const DatabaseSync = await loadSqlite();
    const nm = new DatabaseSync(path.join(home, "state.sqlite"));
    // The server may be mid-read: wait for its lock as no-mistakes would.
    nm.exec("PRAGMA busy_timeout = 5000");
    nm.exec(
      "UPDATE step_results SET status = 'failed', error = 'lint: 2 problems' WHERE id = 'a4'; UPDATE step_results SET status = 'completed' WHERE id = 'a3'; UPDATE runs SET updated_at = updated_at + 1 WHERE id = 'run-a'",
    );
    nm.close();
    const list = () =>
      spawnSync(process.execPath, [main, "card", "list"], { env, encoding: "utf8" }).stdout;
    const until = Date.now() + 10_000;
    while (!list().includes("fix-login: Lint failed") && Date.now() < until)
      await new Promise((r) => setTimeout(r, 200));
    assert.match(list(), /fix-login: Lint failed/);
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(server.exitCode, null, "still up after three idle times");
  } finally {
    const exited = new Promise((r) => server.once("exit", r));
    if (server.exitCode === null) server.kill();
    await exited;
    // Windows may still hold the folder for a while after the server exits: a temp dir left behind is not a failure.
    for (const dir of [state, path.dirname(home)])
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
      } catch (err) {
        if (process.platform !== "win32") throw err;
      }
  }
});
