// The crew (fleet.ts) and the rail's two reads (fleet-view.ts) over a home whose ledger and snapshot were recorded from
// firstmate's real scripts: what each crewmate is kept as, what the panels are told, and that a quiet pass and a read
// write nothing. The intent is the Activity and Tasks panels: "show the activity and the agents it is managing".
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type * as sqlite from "node:sqlite";
import { recordCrewmate, recordSent, syncInbox } from "../src/cli/card-thread.ts";
import { listCards, writeSourceCard } from "../src/cli/cards.ts";
import { ACTIVITY_LINES, fleetStamp, readActivity, readCrew } from "../src/cli/fleet-view.ts";
import { fleetRow, projectName, type FleetRow } from "../src/cli/fleet.ts";
import { addSource, postToTask, syncSource, type Snapshot } from "../src/cli/firstmate.ts";
import { openDatabase } from "../src/cli/hub.ts";
import { sessionDir } from "../src/cli/primary-read.ts";
import { crewHome } from "./crew-home.ts";

// The First mate's session is looked for here, never in the real ~/.claude.
process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "austere-fleet-claude-"));

const FIXTURES = path.resolve(import.meta.dirname, "fixtures", "firstmate");

/** A crewmate's own session file, written now from the recorded fixture (test/fixtures/firstmate/crew-session). */
function writeSession(worktree: string, recorded: string): string {
  const dir = sessionDir(worktree);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "session.jsonl");
  // Written, never copied: Windows' copy keeps the fixture's modified time, and a session last written a quarter of
  // an hour ago reads idle (primary-read.ts STALE_MS), so a copy would fail in any checkout older than that.
  fs.writeFileSync(file, fs.readFileSync(path.join(FIXTURES, "crew-session", recorded)));
  return file;
}

interface Fleet {
  db: sqlite.DatabaseSync;
  home: string;
  snapshot: Snapshot;
  /** One card pass: the ledger's new lines, then the snapshot. */
  pass(): Promise<void>;
  append(...records: object[]): void;
  row(task: string): FleetRow | undefined;
  writes(): number;
  close(): void;
}

async function fleet(): Promise<Fleet> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "austere-fleet-"));
  const home = crewHome(path.join(dir, "fm"));
  const db = await openDatabase(":memory:");
  addSource(db, home, 1);
  const snapshot = JSON.parse(
    fs.readFileSync(path.join(home, "snapshot.json"), "utf8"),
  ) as Snapshot;
  return {
    db,
    home,
    snapshot,
    async pass() {
      const r = await syncSource(db, home, { take: async () => structuredClone(snapshot) });
      assert.equal(r.error, null);
    },
    append(...records) {
      fs.appendFileSync(
        path.join(home, "state", "fleet-ledger.jsonl"),
        records.map((r) => `${JSON.stringify(r)}\n`).join(""),
      );
    },
    row: (task) => fleetRow(db, home, task),
    writes: () => Number(db.prepare("SELECT total_changes() AS n").get()?.n),
    close() {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("each task is kept with its agent, last report and the snapshot's facts; a quiet pass writes nothing", async () => {
  const f = await fleet();
  try {
    await f.pass();
    const login = f.row("fix-login")!;
    assert.deepEqual(
      [login.live, login.kind, login.project, login.harness, login.model, login.title],
      [1, "ship", "webapp", "claude", "opus", "Fix the login redirect"],
    );
    assert.deepEqual(
      [login.report_state, login.report, login.report_at, login.dispatched_at],
      ["working", "bug reproduced", 1797373924000, 1797373444000],
    );
    assert.deepEqual(
      [login.state, login.branch, login.pr_url, login.endpoint, login.worktree],
      [
        "working",
        "fm/fix-login",
        "https://github.com/acme/webapp/pull/7",
        "unknown",
        "/srv/fleet/wt/fix-login",
      ],
    );
    assert.equal(f.row("LDG-22")?.live, 0, "cleaned up");
    const before = f.writes();
    await f.pass();
    assert.equal(f.writes(), before);
  } finally {
    f.close();
  }
});

test("a repeated status line keeps its first time; a task id used again after cleanup starts over", async () => {
  const f = await fleet();
  try {
    await f.pass();
    const status = {
      v: 1,
      event: "task.status",
      task: "fix-login",
      state: "working",
      key: null,
      text: " bug reproduced",
    };
    f.append({ ...status, ts: 1797376000 });
    await f.pass();
    assert.equal(f.row("fix-login")?.report_at, 1797373924000);
    // The snapshot can list the id again before its dispatch record is read: nothing of the old task shows.
    f.snapshot.tasks!.push({ id: "LDG-22" });
    await f.pass();
    const early = f.row("LDG-22")!;
    assert.deepEqual(
      [early.live, early.report, early.pr_url, early.dispatched_at],
      [1, null, null, null],
    );
    f.append({
      v: 1,
      ts: 1797376100,
      event: "task.dispatched",
      task: "LDG-22",
      kind: "ship",
      project: "ledger",
      harness: "codex",
      model: null,
    });
    await f.pass();
    const again = f.row("LDG-22")!;
    assert.deepEqual(
      [again.live, again.harness, again.model, again.report, again.pr_url, again.dispatched_at],
      [1, "codex", null, null, null, 1797376100000],
    );
  } finally {
    f.close();
  }
});

test("a crewmate the snapshot no longer lists leaves the crew; one whose terminal is gone reads gone", async () => {
  const f = await fleet();
  try {
    await f.pass();
    f.snapshot.tasks = f.snapshot.tasks!.filter((t) => t.id !== "LDG-14");
    f.snapshot.tasks.find((t) => t.id === "TRL-9")!.endpoint = { exists: false, status: "absent" };
    await f.pass();
    const crew = readCrew(f.db).crew;
    assert.deepEqual(
      crew.map((m) => `${m.task} ${m.state}`),
      ["fix-login working", "pick-db parked", "flaky-ci failed", "TRL-9 gone"],
    );
  } finally {
    f.close();
  }
});

test("a home whose cards had read the ledger before the crew was kept is scanned once", async () => {
  const f = await fleet();
  try {
    // As a database of the schema before: the ledger read to its end, nothing of it kept for the crew.
    const size = fs.statSync(path.join(f.home, "state", "fleet-ledger.jsonl")).size;
    f.db.prepare("UPDATE card_sources SET ledger_offset = ?").run(size);
    await syncSource(f.db, f.home, { snapshot: false });
    assert.deepEqual(
      [f.row("fix-login")?.model, f.row("fix-login")?.report, f.row("LDG-22")?.live],
      ["opus", "bug reproduced", 0],
    );
    f.db.exec("DELETE FROM fleet_tasks");
    await syncSource(f.db, f.home, { snapshot: false });
    assert.equal(f.row("fix-login"), undefined, "not scanned again");
  } finally {
    f.close();
  }
});

// Intent (ledger-now): status lines are applied as they arrive, so one can be applied while a snapshot is still
// being taken. That older snapshot must not undo it.
test("a snapshot taken before a newer ledger line leaves that line's card and crewmate as they are", async () => {
  const f = await fleet();
  try {
    await f.pass();
    const card = () => listCards(f.db).find((c) => c.task_key === "fix-login")!;
    const r = await syncSource(f.db, f.home, {
      // The recorded snapshot: fix-login at work with no open decision, and no new-crew.
      take: async () => {
        // Delivered again and again, past the 1 MiB one read of the ledger takes: the two lines below lie beyond it.
        const repeated = {
          v: 1,
          ts: 1797375900,
          event: "task.status",
          task: "TRL-9",
          state: "working",
          key: null,
          text: " rebasing on main",
        };
        f.append(...Array.from({ length: 10_000 }, () => repeated));
        f.append(
          {
            v: 1,
            ts: 1797376000,
            event: "task.status",
            task: "fix-login",
            state: "needs-decision",
            key: null,
            text: " keep the old redirect?",
          },
          {
            v: 1,
            ts: 1797376001,
            event: "task.dispatched",
            task: "new-crew",
            kind: "ship",
            project: "shop",
            harness: "claude",
            model: "opus",
          },
        );
        await syncSource(f.db, f.home, { snapshot: false });
        await syncSource(f.db, f.home, { snapshot: false });
        postToTask(f.db, f.home, "fix-login", {
          title: "Keep the old redirect?",
          text: null,
          url: null,
          body: 'root = Stack([a])\na = TextContent("The old path still gets visits")\n',
          actions: [{ label: "Keep" }],
          plan: false,
        });
        return structuredClone(f.snapshot);
      },
    });
    assert.equal(r.error, null);
    assert.deepEqual(
      [card().kind, card().state, card().actions.map((a) => a.label), f.row("new-crew")?.live],
      ["decision", "open", ["Keep"], 1],
    );
  } finally {
    f.close();
  }
});

test(
  "the crew read: the First mate's presence, each live crewmate's facts and its pull request's checks",
  { skip: process.platform === "win32" && "firstmate's scripts are POSIX shell" },
  async () => {
    const f = await fleet();
    try {
      await f.pass();
      await syncInbox(f.db, f.home);
      writeSourceCard(
        f.db,
        "github",
        "acme/webapp",
        "#7",
        {
          title: "Checks running: #7 Fix the login redirect",
          url: "https://github.com/acme/webapp/pull/7",
        },
        1,
      );
      const before = f.writes();
      const read = readCrew(f.db);
      assert.equal(f.writes(), before, "a read writes nothing");
      assert.equal(read.mate, "ready");
      assert.deepEqual(
        read.crew.map((m) => m.task),
        ["fix-login", "pick-db", "flaky-ci", "LDG-14", "TRL-9"],
      );
      const { card, home, ...login } = read.crew[0];
      assert.ok(card);
      assert.equal(home, f.home);
      assert.deepEqual(login, {
        task: "fix-login",
        title: "Fix the login redirect",
        project: "webapp",
        harness: "claude",
        model: "opus",
        state: "working",
        // firstmate's "harness busy (fm-spawn)" says nothing to the owner.
        detail: null,
        // No session of its own yet: the Now line is its last report.
        now: { text: "bug reproduced", at: 1797373924000, live: false },
        report: { state: "working", text: "bug reproduced", at: 1797373924000 },
        pr: { url: "https://github.com/acme/webapp/pull/7", checks: "running" },
        since: 1797373444000,
      });
    } finally {
      f.close();
    }
  },
);

test("a crewmate's own session: its newest tool call, its turn's state and the model it used", async () => {
  const f = await fleet();
  try {
    await f.pass();
    const file = writeSession("/srv/fleet/wt/fix-login", "session.jsonl");
    const before = f.writes();
    const crew = readCrew(f.db).crew;
    assert.equal(f.writes(), before, "a read writes nothing");
    const login = crew.find((m) => m.task === "fix-login")!;
    // The tool call it made last, as one line, and when it made it.
    assert.deepEqual(login.now, {
      text: "Read: firstmate.ts",
      at: Date.parse("2026-12-15T22:53:21.227Z"),
      live: true,
    });
    // Its turn runs, so it reads working, and the model its last reply names replaces the one the ledger asked for.
    assert.equal(login.state, "working");
    assert.equal(login.model, "claude-opus-5-5");
    // The pulse follows the session file's size, so the panels read again when the crewmate works.
    const stamp = fleetStamp(f.db, [f.home]);
    fs.appendFileSync(
      file,
      `${JSON.stringify({
        type: "assistant",
        uuid: "u-late",
        timestamp: "2026-12-15T22:54:00.000Z",
        message: {
          role: "assistant",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: "Reading the poller now." }],
        },
      })}\n`,
    );
    assert.notEqual(fleetStamp(f.db, [f.home]), stamp, "the session grew");
  } finally {
    f.close();
  }
});

/** A crewmate's session with `records` appended, then fix-login's crew read. */
async function readAfter(records: object[]) {
  const f = await fleet();
  try {
    await f.pass();
    const file = writeSession("/srv/fleet/wt/fix-login", "session.jsonl");
    for (const r of records) fs.appendFileSync(file, `${JSON.stringify(r)}\n`);
    return readCrew(f.db).crew.find((m) => m.task === "fix-login")!;
  } finally {
    f.close();
  }
}

test("a record Claude Code writes itself, such as an API error, does not replace the crewmate's model", async () => {
  // The shape Claude Code writes when its sign-in runs out: no model answered, so the name is a placeholder.
  const login = await readAfter([
    {
      type: "assistant",
      uuid: "u-error",
      timestamp: "2026-12-15T22:54:00.000Z",
      isApiErrorMessage: true,
      error: "authentication_failed",
      message: {
        role: "assistant",
        model: "<synthetic>",
        stop_reason: "stop_sequence",
        content: [{ type: "text", text: "Failed to authenticate: OAuth session expired" }],
      },
    },
  ]);
  assert.equal(login.model, "claude-opus-5-5");
  assert.equal(login.state, "idle");
});

test("a session whose read window holds no record of the conversation changes nothing", async () => {
  // A picture a tool read is one line longer than the 256 KB window; Claude Code's own notes may follow it.
  const login = await readAfter([
    {
      type: "user",
      uuid: "u-picture",
      timestamp: "2026-12-15T22:54:00.000Z",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "t1", content: "A".repeat(340_000) }],
      },
    },
    { type: "last-prompt", lastPrompt: "carry on" },
  ]);
  // The snapshot's working, the ledger's model and the last report stand, rather than a false idle.
  assert.equal(login.state, "working");
  assert.equal(login.model, "opus");
  assert.deepEqual(login.now, { text: "bug reproduced", at: 1797373924000, live: false });
});

test("a crewmate whose turn is done reads idle, and its last report is the Now line when that is newer", async () => {
  const f = await fleet();
  try {
    await f.pass();
    writeSession("/srv/fleet/wt/TRL-9", "session-done.jsonl");
    writeSession("/srv/fleet/wt/flaky-ci", "session.jsonl");
    const crew = readCrew(f.db).crew;
    const trail = crew.find((m) => m.task === "TRL-9")!;
    // Its turn ended with its words: idle, and its newest tool call is the Now line.
    assert.equal(trail.state, "idle");
    assert.deepEqual(trail.now, {
      text: "Read: cards.ts",
      at: Date.parse("2026-12-15T22:53:19.888Z"),
      live: true,
    });
    // flaky-ci reported after that tool call: the report is the Now line, and firstmate's own state stays.
    const flaky = crew.find((m) => m.task === "flaky-ci")!;
    assert.deepEqual(flaky.now, {
      text: "the test runner crashed twice",
      at: Date.parse("2026-12-15T22:57:04.000Z"),
      live: false,
    });
    assert.equal(flaky.state, "failed");
  } finally {
    f.close();
  }
});

test("a session untouched for a quarter of an hour reads idle, whatever its last line says", async () => {
  const f = await fleet();
  try {
    await f.pass();
    const file = writeSession("/srv/fleet/wt/fix-login", "session.jsonl");
    // Its last write was a quarter of an hour ago: the crewmate is not working now.
    const old = new Date(Date.now() - 16 * 60_000);
    fs.utimesSync(file, old, old);
    const login = readCrew(f.db).crew.find((m) => m.task === "fix-login")!;
    assert.equal(login.state, "idle");
    // What it did last is still what it did last.
    assert.deepEqual(login.now, {
      text: "Read: firstmate.ts",
      at: Date.parse("2026-12-15T22:53:21.227Z"),
      live: true,
    });
  } finally {
    f.close();
  }
});

test("a crewmate in another harness keeps its report line", async () => {
  const f = await fleet();
  try {
    // firstmate's own row says another harness for this one.
    f.snapshot.tasks!.find((t) => t.id === "TRL-9")!.harness = "codex";
    await f.pass();
    writeSession("/srv/fleet/wt/TRL-9", "session.jsonl");
    const trail = readCrew(f.db).crew.find((m) => m.task === "TRL-9")!;
    assert.equal(trail.harness, "codex");
    assert.deepEqual(trail.now, {
      text: "rebasing on main",
      at: Date.parse("2026-12-15T22:46:04.000Z"),
      live: false,
    });
    assert.equal(trail.state, "working");
    assert.equal(trail.model, null, "the model the ledger asked for, which was none");
  } finally {
    f.close();
  }
});

test("the activity read: one line per event and message, oldest first, repeats and torn lines left out", async () => {
  const f = await fleet();
  try {
    await f.pass();
    const card = String(f.db.prepare("SELECT id FROM cards WHERE task_key = 'pick-db'").get()?.id);
    recordSent(f.db, {
      ref: card,
      home: f.home,
      text: "Postgres.\nThe reporting queries need it.",
      at: 1797376000000,
      note: { id: "n1", requestId: "r1", announced: true, acknowledged: false },
    });
    // The First mate replied within the second, and the pass saw the note taken later.
    f.db.prepare("UPDATE card_messages SET taken_at = 1797376099000").run();
    f.db
      .prepare(
        "INSERT INTO card_messages (ref, home, note_id, who, text, at) VALUES (?, ?, 'n1', 'firstmate', 'Moving the schema now.', 1797376001000)",
      )
      .run(card, f.home);
    recordCrewmate(f.db, card, f.home, "Schema moved.", 1797376002000);
    recordSent(f.db, { ref: "chat", home: f.home, text: "How is it going?", at: 1797376003000 });
    const failed = {
      v: 1,
      ts: 1797376050,
      event: "task.status",
      task: "flaky-ci",
      state: "failed",
      key: null,
      text: " the test runner crashed twice",
    };
    f.append(failed, { v: 1, ts: 1797376060, event: "task.future_thing", task: "flaky-ci" });
    fs.appendFileSync(path.join(f.home, "state", "fleet-ledger.jsonl"), 'not json\n{"v":1,"ts":17');
    const before = f.writes();
    const { lines } = readActivity(f.db);
    assert.equal(f.writes(), before, "a read writes nothing");
    assert.deepEqual(
      lines.map((l) => `${l.kind} ${l.task ?? "-"} ${l.text}`),
      [
        "started fix-login Started · claude opus · webapp",
        "started pick-db Started · claude · shop",
        "started flaky-ci Started · claude opus · webapp",
        "started LDG-14 Started · claude opus · ledger",
        "started TRL-9 Started · claude · trail",
        "started LDG-22 Started · claude sonnet · ledger",
        "report LDG-22 reading the bank export format",
        "report fix-login bug reproduced",
        "report pick-db reading the schema",
        "asks pick-db asks: Postgres or SQLite for the orders table?",
        "report TRL-9 rebasing on main",
        "report LDG-14 dropped bills from part 1",
        "failed flaky-ci failed: the test runner crashed twice",
        "pr_ready LDG-22 PR ready: #12",
        "merged LDG-22 Merged #12",
        "cleaned_up LDG-22 Cleaned up",
        "answer pick-db You answered: Postgres.",
        "taken pick-db The First mate took your answer",
        "reply pick-db First mate: Moving the schema now.",
        "reply pick-db Crewmate: Schema moved.",
        "answer - You: How is it going?",
      ],
    );
    const asked = lines.find((l) => l.kind === "asks")!;
    assert.deepEqual([asked.at, asked.project, asked.card], [1797374164000, "shop", card]);
    assert.equal(new Set(lines.map((l) => l.id)).size, lines.length);
  } finally {
    f.close();
  }
});

test("the activity read keeps the newest lines, and a line keeps its id as the ledger grows", async () => {
  const f = await fleet();
  try {
    const status = (i: number) => ({
      v: 1,
      ts: 1797376000 + i,
      event: "task.status",
      task: "TRL-9",
      state: "working",
      key: null,
      text: `step ${i}`,
    });
    f.append(...Array.from({ length: 250 }, (_, i) => status(i)));
    const first = readActivity(f.db).lines;
    assert.equal(first.length, ACTIVITY_LINES);
    assert.equal(first.at(-1)?.text, "step 249");
    assert.equal(first[0].text, "step 50");
    const stamp = fleetStamp(f.db, [f.home]);
    f.append(status(250));
    assert.notEqual(fleetStamp(f.db, [f.home]), stamp);
    const next = readActivity(f.db).lines;
    assert.equal(next[0].id, first[1].id);
  } finally {
    f.close();
  }
});

// The bug (a review of the project-name fix): the path was cut to 500 characters before its folder was taken, so a
// project deep in a long path was named after a parent folder, and its card left that project's filter chip.
test("a project at the end of a path over 500 characters is named by its own folder", () => {
  const deep = `/srv/fleet/${"projects-archive-2026/".repeat(30)}trail`;
  assert.ok(deep.length > 500);
  assert.equal(projectName(deep), "trail");
});
