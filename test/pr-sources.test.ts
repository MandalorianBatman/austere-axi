// Cards from no-mistakes (a recorded state.sqlite), and one card per pull request across it and firstmate.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type * as sqlite from "node:sqlite";
import { loadSqlite, openDatabase } from "../src/cli/hub.ts";
import { getCard, listCards, markDone, prUrl } from "../src/cli/cards.ts";
import type { Card } from "../src/cli/cards.ts";
import { applyRecord } from "../src/cli/firstmate.ts";
import { syncNoMistakes } from "../src/cli/nomistakes.ts";
import { checkHtml } from "../src/cli/check.ts";
import { freePort } from "./port.ts";
import { waitForHealth } from "./health.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const FIX = path.join(ROOT, "test", "fixtures");
/** The fixture's clock: T + 1 hour. */
const NOW = (1765800000 + 3600) * 1000;

function tmp(): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-prs-")));
}

/** A no-mistakes home holding the recorded state.sqlite; `shift` seconds moves its runs' times (to today's for the CLI). */
async function nmHomeFixture(shift = 0): Promise<string> {
  const home = path.join(tmp(), "nm");
  fs.mkdirSync(home);
  const DatabaseSync = await loadSqlite();
  const db = new DatabaseSync(path.join(home, "state.sqlite"));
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
    fs.rmSync(path.dirname(home), { recursive: true, force: true });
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
    fs.rmSync(path.dirname(home), { recursive: true, force: true });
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
    fs.rmSync(path.dirname(home), { recursive: true, force: true });
  }
});

test("CLI: card no-mistakes adds, reads and stops a home", async () => {
  const state = tmp();
  const home = await nmHomeFixture(Math.floor(Date.now() / 1000) - NOW / 1000);
  const env = { ...process.env, AUSTERE_AXI_STATE_DIR: state, NM_HOME: home };
  const cli = (args: string[]) =>
    spawnSync(process.execPath, [path.join(ROOT, "src", "cli", "main.ts"), ...args], {
      env,
      encoding: "utf8",
    });
  try {
    assert.equal(cli(["card", "no-mistakes", state]).status, 1, "not a no-mistakes home");
    const nm = cli(["card", "no-mistakes"]);
    assert.equal(nm.status, 0, nm.stdout + nm.stderr);
    assert.match(nm.stdout, /added: true/);
    assert.match(cli(["card", "list"]).stdout, /fix-login: Tests failed/);
    assert.match(cli(["card", "sync"]).stdout, /status: ok/);
    assert.match(cli(["card", "no-mistakes", "--off"]).stdout, /stopped:/);
    assert.equal(cli(["card", "no-mistakes", "--off"]).status, 1);
  } finally {
    fs.rmSync(state, { recursive: true, force: true });
    fs.rmSync(path.dirname(home), { recursive: true, force: true });
  }
});

test("the server: a no-mistakes home keeps it up past its idle time, and it reads the home each fourth pass", async () => {
  const state = tmp();
  const home = await nmHomeFixture(Math.floor(Date.now() / 1000) - NOW / 1000);
  const port = await freePort();
  const env = {
    ...process.env,
    AUSTERE_AXI_STATE_DIR: state,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_TAILSCALE: "1",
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
    fs.rmSync(state, { recursive: true, force: true });
    fs.rmSync(path.dirname(home), { recursive: true, force: true });
  }
});
