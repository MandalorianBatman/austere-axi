// Cards: kind and group from what happened, attention order, posting, and the firstmate source
// (dedupe of at-least-once ledger lines, reconcile with a recorded snapshot) over the fixture home.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { test } from "node:test";
import type * as sqlite from "node:sqlite";
import { openDatabase } from "../src/cli/hub.ts";
import { getFile, MAX_FILE_BYTES } from "../src/cli/card-files.ts";
import {
  answerText,
  bodyCardId,
  cleanAnswer,
  defaultBody,
  filesCardId,
  inlineProgram,
  getCard,
  groupOf,
  listCards,
  markDone,
  markSeen,
  postCard,
  postedKind,
  saveAnswer,
  scoreOf,
} from "../src/cli/cards.ts";
import type { Card, CardRow } from "../src/cli/cards.ts";
import {
  addSource,
  applyRecord,
  deliverAnswer,
  HOLD_ANSWER,
  postToTask,
  readLedger,
  reconcile,
  statusPatch,
  syncSource,
  taskHome,
} from "../src/cli/firstmate.ts";
import {
  BRIEF_TEXT,
  briefState,
  mateText,
  mateTold,
  removeBrief,
  tellMate,
  untellMate,
  writeBrief,
} from "../src/cli/firstmate-brief.ts";
import type { Snapshot } from "../src/cli/firstmate.ts";
import { crewHome } from "./crew-home.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOME = path.join(ROOT, "test", "fixtures", "firstmate", "home");
const SNAPSHOT = JSON.parse(fs.readFileSync(path.join(HOME, "snapshot.json"), "utf8")) as Snapshot;

function tmp(): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-cards-")));
}

/** A copy of the fixture home, so a test can append to its ledger. */
function homeCopy(): string {
  const dir = path.join(tmp(), "fm");
  fs.cpSync(HOME, dir, { recursive: true });
  return dir;
}

const byTask = (db: sqlite.DatabaseSync): Map<string, Card> =>
  new Map(listCards(db).map((c) => [c.task_key ?? c.id, c]));

test("kind is worked out: posted cards by hint and actions; firstmate states by what they mean", () => {
  assert.equal(postedKind(undefined, []), "note");
  assert.equal(postedKind(undefined, [{ label: "Yes" }]), "decision");
  assert.equal(postedKind("plan", [{ label: "Approve" }]), "plan");
  assert.equal(postedKind("merge", []), "merge");
  assert.equal(postedKind("attention", []), "note", "only a source raises attention");
  const k = (state: string, key: string | null = null) => {
    const p = statusPatch("t", state, key, " x");
    return `${p.kind}/${p.state}/${p.stopped}/${p.raised_by}`;
  };
  assert.equal(k("needs-decision", "db"), "decision/open/1/agent");
  assert.equal(k("blocked", "db"), "decision/open/1/agent");
  assert.equal(k("blocked"), "attention/open/1/app");
  assert.equal(k("failed"), "attention/open/1/app");
  assert.equal(k("stale"), "attention/open/1/app");
  assert.equal(k("done"), "note/done/0/agent");
  assert.equal(k("working"), "note/working/0/agent");
  assert.equal(statusPatch("t", "blocked", null, "").title, "t is blocked");
});

test("groups: the first rule that holds", () => {
  const g = (c: Partial<CardRow>) =>
    groupOf({
      kind: "decision",
      state: "open",
      stopped: 0,
      holds: 0,
      updated_at: 2,
      seen_at: null,
      ...c,
    });
  assert.equal(g({ stopped: 1, holds: 3 }), "Stopped on you");
  assert.equal(g({ holds: 1 }), "Holding up work");
  assert.equal(g({}), "Waiting on you");
  assert.equal(g({ seen_at: 5 }), "Waiting on you", "seeing a decision does not answer it");
  assert.equal(g({ kind: "note" }), "New since you looked");
  assert.equal(g({ kind: "note", holds: 2 }), "New since you looked");
  assert.equal(g({ kind: "note", seen_at: 2 }), "Quiet");
  assert.equal(
    g({ kind: "note", seen_at: 1 }),
    "New since you looked",
    "changed since it was seen",
  );
  assert.equal(g({ state: "done" }), "New since you looked");
  assert.equal(g({ state: "sent" }), "Sent");
  assert.equal(g({ state: "working" }), "Quiet");
  assert.equal(g({ state: "done", seen_at: 3 }), "Quiet");
});

test("attention order: app attention 40, decision 30, app note 25, note 15, then priority, then oldest", async () => {
  assert.deepEqual(
    [
      scoreOf({ kind: "attention", raised_by: "app" }),
      scoreOf({ kind: "decision", raised_by: "agent" }),
      scoreOf({ kind: "plan", raised_by: "agent" }),
      scoreOf({ kind: "merge", raised_by: "agent" }),
      scoreOf({ kind: "note", raised_by: "app" }),
      scoreOf({ kind: "note", raised_by: "agent" }),
    ],
    [40, 30, 30, 30, 25, 15],
  );
  const db = await openDatabase(":memory:");
  try {
    const ins = db.prepare(
      "INSERT INTO cards (id, source, kind, raised_by, priority, title, state, created_at, updated_at) VALUES (?, 'agent', ?, ?, ?, ?, 'done', ?, 9)",
    );
    ins.run("a", "note", "agent", 0, "agent note", 1);
    ins.run("b", "note", "app", null, "app note", 5);
    ins.run("c", "decision", "agent", 2, "decision p2", 2);
    ins.run("d", "decision", "agent", 1, "decision p1 newer", 4);
    ins.run("e", "decision", "agent", 1, "decision p1 older", 3);
    ins.run("f", "attention", "app", 3, "attention", 6);
    // All done and unseen: one group, so the order is the score's.
    assert.deepEqual(
      listCards(db).map((c) => c.id),
      ["f", "e", "d", "c", "b", "a"],
    );
    assert.deepEqual(
      listCards(db, { sort: "oldest" }).map((c) => c.id),
      ["a", "b", "c", "d", "e", "f"],
    );
  } finally {
    db.close();
  }
});

test("post: a task's next post replaces its card and makes it new again; seen and done", async () => {
  const db = await openDatabase(":memory:");
  try {
    const a = postCard(db, { title: "Draft ready", project: "shop", task: "t1" }, 10);
    assert.equal(a.replaced, false);
    assert.equal(markSeen(db, [a.id], 11), 1);
    assert.equal(listCards(db)[0].group, "Quiet");
    const b = postCard(
      db,
      { title: "Pick one", project: "shop", task: "t1", actions: [{ label: "A" }, { label: "B" }] },
      12,
    );
    assert.deepEqual(b, { id: a.id, replaced: true });
    const [c] = listCards(db);
    assert.equal(c.kind, "decision");
    assert.equal(c.group, "Waiting on you");
    assert.deepEqual(c.actions, [{ label: "A" }, { label: "B" }]);
    assert.ok(c.body_default && c.body.includes('TextContent("Pick one"'), c.body);
    // A firstmate status line is both title and text: the plain body says it once.
    assert.ok(!defaultBody("CI failed", " CI failed ").includes("detail"));
    assert.ok(
      defaultBody("CI failed", "the runner crashed").includes(
        'detail = TextContent("the runner crashed")',
      ),
    );
    postCard(db, { title: "Other project", project: "web", task: "t1" }, 13);
    assert.equal(listCards(db).length, 2, "a task key is per project");
    assert.ok(markDone(db, a.id, 14));
    assert.equal(listCards(db, { project: "shop" })[0].group, "Quiet");
    assert.equal(markSeen(db, null, 15), 1, "the other project's note");
  } finally {
    db.close();
  }
});

test("answers: checked at the door; kept on the card, which goes to Sent; a new post clears it", async () => {
  assert.equal(cleanAnswer(null), "answer must be an object");
  assert.equal(cleanAnswer({ reply: "  ", notes: [{ note: "" }] }), "the answer is empty");
  assert.equal(cleanAnswer({ action: 3 }), "action must be a string");
  assert.equal(cleanAnswer({ values: [1] }), "values must be an object");
  assert.equal(cleanAnswer({ reply: "x".repeat(8001) }), "reply is longer than 8000 characters");
  const a = cleanAnswer({
    action: " Approve ",
    values: { db: "Postgres", parts: [1, 2] },
    reply: "Go",
    notes: [{ note: "why?", quote: "part 2", part: "p2", extra: 1 }, { note: " " }],
    sent_at: 1,
  });
  assert.deepEqual(a, {
    action: "Approve",
    values: { db: "Postgres", parts: [1, 2] },
    reply: "Go",
    notes: [{ note: "why?", quote: "part 2", part: "p2" }],
  });
  assert.equal(
    answerText(a as Exclude<typeof a, string>),
    'Approve\nGo\ndb: Postgres\nparts: [1,2]\nNote on "part 2": why?',
  );
  const db = await openDatabase(":memory:");
  try {
    const { id } = postCard(
      db,
      { title: "Pick", project: "p", task: "t", actions: [{ label: "A" }] },
      10,
    );
    assert.ok(
      saveAnswer(
        db,
        id,
        { action: "A", values: null, reply: null, notes: [], via: "card answer" },
        20,
      ),
    );
    let [c] = listCards(db);
    assert.equal(`${c.state} ${c.group}`, "sent Sent");
    assert.deepEqual(c.answer, {
      action: "A",
      values: null,
      reply: null,
      notes: [],
      via: "card answer",
      sent_at: 20,
    });
    postCard(db, { title: "Pick again", project: "p", task: "t", actions: [{ label: "A" }] }, 30);
    [c] = listCards(db);
    assert.equal(`${c.state} ${c.answer}`, "open null", "a new question waits for a new answer");
    assert.ok(
      !saveAnswer(db, "000000000000", { action: "A", values: null, reply: null, notes: [] }),
    );
  } finally {
    db.close();
  }
});

test(
  "firstmate answers: a captain hold through fm-captain-hold.sh answer, anything else an fm-inbox.sh note",
  { skip: process.platform === "win32" && "firstmate's scripts are POSIX shell" },
  async () => {
    const home = homeCopy();
    const db = await openDatabase(":memory:");
    try {
      addSource(db, home, 1);
      await syncSource(db, home, { snapshot: false });
      reconcile(db, home, SNAPSHOT, 5_000_000_000_000);
      const cards = byTask(db);
      // firstmate sends no buttons: a merge and a stuck task get the kind's own.
      assert.deepEqual(
        cards.get("flaky-ci")!.actions.map((x) => x.label),
        ["Nudge it", "Back to the backlog", "Drop it"],
      );
      assert.deepEqual(cards.get("pricing")!.actions, [], "a captain hold is answered in words");
      const log = path.join(home, "state", "answers.log");
      const hold = cards.get("pricing")!;
      const answer = { action: null, values: null, reply: "Keep the old price", notes: [] };
      assert.equal((await deliverAnswer(home, hold, answer)).via, "fm-captain-hold.sh answer");
      const [line, words] = fs.readFileSync(log, "utf8").split("\n");
      const file = /--decision-file (\S+)$/.exec(line)![1];
      assert.equal(line, `fm-captain-hold.sh answer pricing --decision-file ${file}`);
      assert.equal(words, "Keep the old price");
      assert.ok(!fs.existsSync(file), "the decision file is removed");
      fs.rmSync(log);
      const auth = cards.get("auth-api")!;
      assert.equal(`${auth.kind} ${auth.raised_by}`, "decision agent");
      // A stuck task is the first mate's to act on: its answer is an inbox note.
      const stuck = cards.get("flaky-ci")!;
      assert.equal(`${stuck.kind} ${stuck.raised_by}`, "attention app");
      const pick = { ...answer, action: "Nudge it", reply: null };
      const sent = await deliverAnswer(home, stuck, pick);
      assert.equal(sent.via, "fm-inbox.sh note");
      assert.equal(sent.note?.announced, true);
      assert.match(sent.note!.id, /^1797362916-stub1$/, "the note id the real script printed");
      await deliverAnswer(home, stuck, pick);
      const notes = fs.readFileSync(log, "utf8").split(/(?=^fm-inbox)/m);
      assert.equal(notes.length, 2);
      assert.equal(
        notes[0],
        notes[1],
        "the same answer again is the same request: firstmate keeps one",
      );
      assert.match(
        notes[0],
        /^fm-inbox\.sh note --request-id austere-[a-f0-9]{12}-\d+-[a-f0-9]{12} --json -\nThe captain answered on flaky-ci \("the test runner crashed twice"\):\nNudge it\n\nTo answer the captain on this card, run `bin\/fm-inbox\.sh reply <this note's id> -` with your words on stdin\.\n$/,
      );
      fs.writeFileSync(path.join(home, "FAIL_ANSWER"), "");
      await assert.rejects(deliverAnswer(home, hold, answer), /not held for the captain/);
      // Answered, the card waits in Sent: the snapshot's open decision is not a new one.
      saveAnswer(db, auth.id, { ...pick, via: "fm-send.sh" }, 6_000_000_000_000);
      reconcile(db, home, SNAPSHOT, 7_000_000_000_000);
      assert.equal(byTask(db).get("auth-api")!.group, "Sent");
    } finally {
      db.close();
    }
  },
);

test("firstmate: the recorded ledger makes one card per task; repeats and unknown events change nothing", async () => {
  const db = await openDatabase(":memory:");
  try {
    addSource(db, HOME, 1);
    const r = await syncSource(db, HOME, { snapshot: false });
    assert.equal(r.read, 15);
    // 15 lines: one repeated needs-decision line and one unknown event are not applied.
    assert.equal(r.applied, 13);
    const cards = byTask(db);
    assert.deepEqual([...cards.keys()].sort(), ["auth-api", "fix-login", "flaky-ci", "pick-db"]);
    const pick = cards.get("pick-db")!;
    assert.equal(
      pick.project,
      "shop",
      "a status line before its dispatch keeps the project the dispatch names",
    );
    assert.equal(`${pick.kind} ${pick.group}`, "decision Stopped on you");
    assert.equal(pick.title, "Postgres or SQLite for the orders table?");
    assert.equal(pick.updated_at, 1790133000 * 1000, "the repeat did not touch it");
    assert.equal(
      `${cards.get("flaky-ci")!.kind} ${cards.get("flaky-ci")!.group}`,
      "attention Stopped on you",
    );
    assert.equal(`${cards.get("auth-api")!.kind} ${cards.get("auth-api")!.group}`, "note Quiet");
    const login = cards.get("fix-login")!;
    assert.equal(`${login.kind} ${login.state} ${login.raised_by}`, "note done app");
    assert.equal(login.url, "https://github.com/acme/webapp/pull/7");
    // A second pass reads nothing new; the whole ledger again ends where it was.
    assert.equal((await syncSource(db, HOME, { snapshot: false })).read, 0);
    const where = () => listCards(db).map((c) => `${c.task_key} ${c.kind} ${c.state} ${c.title}`);
    const before = where();
    db.prepare("UPDATE card_sources SET ledger_offset = 0").run();
    await syncSource(db, HOME, { snapshot: false });
    assert.deepEqual(where(), before);
  } finally {
    db.close();
  }
});

test("firstmate: a merge card, then the status lines that close it", async () => {
  const db = await openDatabase(":memory:");
  try {
    const rec = { v: 1, task: "x", event: "task.pr_ready", ts: 100, pr: "https://h/pr/1" };
    assert.ok(applyRecord(db, "/h", rec));
    let c = listCards(db)[0];
    assert.equal(`${c.kind} ${c.group} ${c.score}`, "merge Waiting on you 30");
    assert.equal(applyRecord(db, "/h", { ...rec, ts: 200 }), false, "the same PR again");
    assert.ok(applyRecord(db, "/h", { v: 1, task: "x", event: "task.cleaned_up", ts: 300 }));
    c = listCards(db)[0];
    assert.equal(`${c.state} ${c.group}`, "done New since you looked");
    // A line that comes back after another one is news, not a repeat.
    const line = (state: string, ts: number) =>
      applyRecord(db, "/h", {
        v: 1,
        task: "x",
        event: "task.status",
        ts,
        state,
        key: null,
        text: " tests",
      });
    assert.ok(line("working", 400));
    assert.ok(line("needs-decision", 500));
    assert.equal(listCards(db)[0].group, "Stopped on you");
    assert.ok(line("working", 600));
    assert.equal(line("working", 601), false, "a repeat right after it");
    assert.equal(listCards(db)[0].state, "working");
    // Another home's task of the same name is another card.
    applyRecord(db, "/other", rec);
    assert.equal(listCards(db).length, 2);
  } finally {
    db.close();
  }
});

test("firstmate: reconcile adds holds, priority, captain holds and the decisions the ledger has not caught up with", async () => {
  const db = await openDatabase(":memory:");
  try {
    addSource(db, HOME, 1);
    await syncSource(db, HOME, { snapshot: false });
    reconcile(db, HOME, SNAPSHOT, 5_000_000_000_000);
    let cards = byTask(db);
    const auth = cards.get("auth-api")!;
    assert.equal(auth.holds, 2, "billing-ui and sso wait on it");
    assert.equal(auth.priority, 1);
    assert.equal(
      `${auth.kind} ${auth.group}`,
      "decision Stopped on you",
      "the snapshot's open decision",
    );
    assert.equal(auth.title, "JWT or opaque tokens?");
    const pricing = cards.get("pricing")!;
    assert.equal(
      `${pricing.kind} ${pricing.group}`,
      "decision Holding up work",
      "a captain hold sso waits on",
    );
    assert.equal(pricing.project, "shop");
    assert.equal(pricing.text, "Needs your call on the new price before the page changes");
    assert.equal(
      cards.get("pick-db")!.updated_at,
      1790133000 * 1000,
      "already open: left as it is",
    );
    assert.ok(!cards.has("billing-ui"), "queued work with nothing to ask makes no card");
    // Reconcile again with the same snapshot: nothing changes.
    const before = JSON.stringify(listCards(db));
    reconcile(db, HOME, SNAPSHOT, 6_000_000_000_000);
    assert.equal(JSON.stringify(listCards(db)), before);
    // The decision is answered and the hold lifted: the snapshot says so before the ledger does.
    const later: Snapshot = structuredClone(SNAPSHOT);
    later.tasks = later.tasks!.map((t) =>
      t.id === "auth-api"
        ? {
            ...t,
            current_state: { state: "working" },
            hints: { pending_decision: false, open_decisions: [] },
          }
        : t,
    );
    for (const r of later.backlog!.records!) {
      if (r.id === "pricing") r.captain_actionable = false;
      if (r.id === "sso") r.unresolved_blocker_ids = ["auth-api"];
    }
    reconcile(db, HOME, later, 7_000_000_000_000);
    cards = byTask(db);
    assert.equal(
      `${cards.get("auth-api")!.state} ${cards.get("auth-api")!.group}`,
      "working Quiet",
    );
    assert.equal(cards.get("pricing")!.state, "working");
    assert.equal(cards.get("pricing")!.holds, 0);
    assert.throws(() => reconcile(db, HOME, { schema: "fm-fleet-snapshot.v2" }), /schema/);
  } finally {
    db.close();
  }
});

// Intent (a bug: a hold answered from the hub stayed in Sent after its task closed): the card leaves Sent once the
// snapshot shows its task closed or released, as an open hold does; an answer that went in as an inbox note still
// waits there for the first mate (docs/cards.md, The thread).
test("firstmate: a hold answered from the hub leaves Sent when its task closes or is released", async () => {
  const after = (state: string): Snapshot => ({
    ...SNAPSHOT,
    backlog: {
      ...SNAPSHOT.backlog,
      records: (SNAPSHOT.backlog?.records ?? []).map((r) =>
        r.id === "pricing"
          ? { ...r, state, hold_kind: null, hold_reason: null, captain_actionable: false }
          : r,
      ),
    },
  });
  const words = { action: null, values: null, reply: "Keep the old price", notes: [] };
  for (const [state, leaves] of [
    ["done", "done"],
    ["queued", "working"],
  ]) {
    const db = await openDatabase(":memory:");
    try {
      reconcile(db, HOME, SNAPSHOT, 5_000_000_000_000);
      const held = byTask(db).get("pricing")!;
      // What the hub's answer route keeps once fm-captain-hold.sh answer has run.
      saveAnswer(db, held.id, { ...words, via: HOLD_ANSWER }, 6_000_000_000_000);
      assert.equal(byTask(db).get("pricing")!.state, "sent");
      reconcile(db, HOME, after(state), 7_000_000_000_000);
      assert.equal(byTask(db).get("pricing")!.state, leaves, `a hold whose task is ${state}`);
    } finally {
      db.close();
    }
  }
  // A plan stays a plan after its hold ends, so a late answer on it goes to the inbox.
  const db = await openDatabase(":memory:");
  try {
    postToTask(
      db,
      HOME,
      "pricing",
      {
        title: "Price",
        text: null,
        url: null,
        body: 'root = Stack([a])\na = TextContent("Two prices")',
        actions: [{ label: "Approve" }],
        plan: true,
      },
      4_000_000_000_000,
    );
    reconcile(db, HOME, SNAPSHOT, 5_000_000_000_000);
    reconcile(db, HOME, after("done"), 6_000_000_000_000);
    const plan = byTask(db).get("pricing")!;
    assert.deepEqual([plan.kind, plan.state], ["plan", "done"]);
    saveAnswer(db, plan.id, { ...words, via: "fm-inbox.sh note" }, 7_000_000_000_000);
    reconcile(db, HOME, after("done"), 8_000_000_000_000);
    assert.equal(byTask(db).get("pricing")!.state, "sent", "a note still waits for the first mate");
  } finally {
    db.close();
  }
});

// The bug: a task the ledger never dispatched took the snapshot's full path as its project, so the Cards view's
// project filter offered that path beside the project's own chip, and the project's chip missed the card.
test("firstmate: a task with no dispatch record is filed under its project's name, not the snapshot's path", async () => {
  const dir = tmp();
  const db = await openDatabase(":memory:");
  try {
    const home = crewHome(path.join(dir, "fm"));
    const ledger = path.join(home, "state", "fleet-ledger.jsonl");
    // TRL-9 was dispatched before firstmate kept a ledger: its status lines are there, its dispatch is not.
    const lines = fs.readFileSync(ledger, "utf8").split("\n");
    const dispatch = lines.findIndex((l) => l.includes('"task.dispatched","task":"TRL-9"'));
    assert.notEqual(dispatch, -1);
    lines.splice(dispatch, 1);
    fs.writeFileSync(ledger, lines.join("\n"));
    const snapshot = JSON.parse(
      fs.readFileSync(path.join(home, "snapshot.json"), "utf8"),
    ) as Snapshot;
    addSource(db, home, 1);
    const pass = () => syncSource(db, home, { take: async () => structuredClone(snapshot) });
    assert.equal((await pass()).error, null);
    const trail = () => byTask(db).get("TRL-9")!;
    assert.equal(trail().project, "trail");
    assert.deepEqual(
      [...new Set(listCards(db).map((c) => c.project))].sort(),
      ["ledger", "shop", "trail", "webapp"],
      "one chip per project",
    );
    // A card an earlier version filed under the path is renamed, and the rename is not news.
    db.prepare("UPDATE cards SET project = ? WHERE source = 'firstmate' AND task_key = ?").run(
      "/srv/fleet/projects/trail",
      "TRL-9",
    );
    const at = trail().updated_at;
    // A day later, so that a rename counted as news would move updated_at.
    reconcile(db, home, structuredClone(snapshot), at + 86_400_000);
    assert.equal(trail().project, "trail");
    assert.equal(trail().updated_at, at);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("firstmate: a worker's card becomes its task's card, keeps its body through reconciles, and goes when the question ends", async () => {
  const db = await openDatabase(":memory:");
  try {
    addSource(db, HOME, 1);
    await syncSource(db, HOME, { snapshot: false });
    assert.equal(taskHome(db, "pick-db", HOME, null), HOME);
    assert.equal(
      taskHome(db, "pick-db", "/not/read", null),
      null,
      "a home austere-axi does not read",
    );
    assert.equal(
      taskHome(db, "pick-db", null, "shop"),
      HOME,
      "the only home with that task in the project",
    );
    assert.equal(taskHome(db, "pick-db", null, "webapp"), null);
    const before = byTask(db).get("pick-db")!;
    const body = 'root = Stack([a])\na = TextContent("Postgres runs the report.")\n';
    const actions = [{ label: "Go with it" }];
    const id = postToTask(
      db,
      HOME,
      "pick-db",
      { title: "Postgres or SQLite?", text: null, url: null, body, actions, plan: false },
      1790133100_000,
    );
    assert.equal(id, before.id, "the same card, not a second one");
    let c = byTask(db).get("pick-db")!;
    assert.equal(listCards(db).length, 4);
    assert.equal(
      `${c.kind} ${c.state} ${c.group}`,
      "decision open Stopped on you",
      "the ledger's state stays",
    );
    assert.equal(c.body, body);
    assert.equal(c.body_default, false);
    assert.deepEqual(c.actions, actions);
    assert.equal(c.title, "Postgres or SQLite?");
    // The snapshot reconciles the home twice: the worker's body and buttons stay.
    reconcile(db, HOME, SNAPSHOT, 5_000_000_000_000);
    reconcile(db, HOME, SNAPSHOT, 6_000_000_000_000);
    c = byTask(db).get("pick-db")!;
    assert.equal(c.body, body);
    assert.deepEqual(c.actions, actions);
    // Posting the same thing again changes nothing; the ledger's next line writes its own title.
    const at = c.updated_at;
    postToTask(db, HOME, "pick-db", {
      title: "Postgres or SQLite?",
      text: null,
      url: null,
      body,
      actions,
      plan: false,
    });
    assert.equal(byTask(db).get("pick-db")!.updated_at, at);
    const line = (task: string, state: string, ts: number, text = " next") =>
      applyRecord(db, HOME, { v: 1, task, event: "task.status", ts, state, key: "db", text });
    line("pick-db", "needs-decision", 1790133200, " Which database?");
    c = byTask(db).get("pick-db")!;
    assert.equal(`${c.title} ${c.body === body}`, "Which database? true");
    // Answered and back at work: the question is over, so is the worker's body.
    saveAnswer(db, id, { action: "Go with it", values: null, reply: null, notes: [] });
    line("pick-db", "working", 1790133300);
    c = byTask(db).get("pick-db")!;
    assert.equal(`${c.state} ${c.body_default} ${c.actions.length}`, "working true 0");

    // A plan posted while the task works: firstmate's needs-decision keeps it a plan, with the worker's body.
    postToTask(db, HOME, "tokens", {
      title: "Plan: tokens",
      text: null,
      url: null,
      body,
      actions,
      plan: true,
    });
    c = byTask(db).get("tokens")!;
    assert.equal(`${c.kind} ${c.state}`, "plan working");
    line("tokens", "needs-decision", 1790133400, " Approve the plan?");
    c = byTask(db).get("tokens")!;
    assert.equal(
      `${c.kind} ${c.state} ${c.group} ${c.body === body}`,
      "plan open Stopped on you true",
    );
    // A merge card for a task the ledger has not named yet: made now, the ledger fills it in.
    const fresh = postToTask(
      db,
      HOME,
      "new-task",
      {
        title: "Ready: CSV",
        text: null,
        url: "https://h/pr/9",
        body,
        actions: [],
        plan: false,
      },
      1790133450_000,
    );
    applyRecord(db, HOME, {
      v: 1,
      task: "new-task",
      event: "task.pr_ready",
      ts: 1790133500,
      pr: "https://h/pr/9",
    });
    c = byTask(db).get("new-task")!;
    assert.equal(c.id, fresh);
    assert.equal(`${c.kind} ${c.group} ${c.body === body}`, "merge Waiting on you true");
    assert.deepEqual(
      c.actions.map((a) => a.label),
      ["Merge it", "Hold off"],
      "no buttons of its own: the kind's",
    );
    applyRecord(db, HOME, {
      v: 1,
      task: "new-task",
      event: "task.merged",
      ts: 1790133600,
      pr: "https://h/pr/9",
    });
    c = byTask(db).get("new-task")!;
    assert.equal(
      `${c.kind} ${c.state} ${c.body_default}`,
      "note done true",
      "merged: the plain note",
    );
  } finally {
    db.close();
  }
});

test("firstmate: the ledger read late never drops a newer post; an answered body goes when the next question comes", async () => {
  const db = await openDatabase(":memory:");
  try {
    const H = "/h";
    const body = (q: string) => `root = Stack([a])\na = TextContent("${q}")\n`;
    const post = (q: string, at: number, plan = false) =>
      postToTask(
        db,
        H,
        "t",
        { title: q, text: null, url: null, body: body(q), actions: [{ label: q }], plan },
        at,
      );
    const line = (state: string, ts: number, key: string | null = "k") =>
      applyRecord(db, H, {
        v: 1,
        task: "t",
        event: "task.status",
        ts,
        state,
        key,
        text: ` ${state} ${ts}`,
      });
    const card = () => listCards(db)[0];
    // Q1 asked and answered.
    const id = post("Q1", 1_000_000);
    line("needs-decision", 1001);
    saveAnswer(db, id, { action: "Q1", values: null, reply: null, notes: [] }, 1_002_000);
    // The crewmate goes back to work, posts Q2, asks again; the server reads both lines only afterwards.
    line("working", 1003);
    assert.equal(card().state, "working", "an answered question is over");
    post("Q2", 1_004_000);
    line("needs-decision", 1005);
    assert.equal(
      `${card().state} ${card().body === body("Q2")} ${card().actions[0]?.label}`,
      "open true Q2",
    );
    // The race: the working line is written before the post but read after it.
    saveAnswer(db, id, { action: "Q2", values: null, reply: null, notes: [] }, 1_006_000);
    post("Q3", 1_008_000);
    line("working", 1007);
    line("needs-decision", 1009);
    assert.equal(`${card().state} ${card().body === body("Q3")}`, "open true", "Q3 kept");
    // An answered plan, then a new question with no post: the plan's body, buttons and kind go.
    saveAnswer(db, id, { action: "Q3", values: null, reply: null, notes: [] }, 1_010_000);
    post("Plan", 1_011_000, true);
    line("needs-decision", 1012, "plan");
    assert.equal(card().kind, "plan");
    saveAnswer(db, id, { action: "Approve", values: null, reply: null, notes: [] }, 1_013_000);
    line("needs-decision", 1014, "port");
    const c = card();
    assert.equal(
      `${c.kind} ${c.state} ${c.body_default} ${c.actions.length}`,
      "decision open true 0",
    );
    assert.equal(c.answer, null, "the old answer does not answer the new question");
  } finally {
    db.close();
  }
});

test("firstmate: --brief writes, updates and removes only austere-axi's section of brief-include.md", () => {
  const home = homeCopy();
  const file = path.join(home, "config", "brief-include.md");
  try {
    assert.equal(briefState(home), "missing");
    // No file yet: the section is the file, and taking it out removes the file.
    assert.equal(writeBrief(home), "added");
    assert.equal(briefState(home), "current");
    assert.ok(fs.readFileSync(file, "utf8").includes(BRIEF_TEXT));
    assert.equal(writeBrief(home), "unchanged");
    assert.ok(removeBrief(home));
    assert.ok(!fs.existsSync(file));
    assert.equal(removeBrief(home), false);
    // The owner's own lines, before and after: kept byte for byte.
    const mine = "Always run `make lint` before you push.\n";
    fs.writeFileSync(file, mine);
    writeBrief(home);
    fs.appendFileSync(file, "\nA line the owner added later.\n");
    const text = fs.readFileSync(file, "utf8");
    assert.ok(text.startsWith(mine));
    // An older section is replaced in place.
    fs.writeFileSync(file, text.replace("## Cards for the captain", "## Old words"));
    assert.equal(briefState(home), "outdated");
    assert.equal(writeBrief(home), "updated");
    assert.equal(fs.readFileSync(file, "utf8"), text);
    assert.ok(removeBrief(home));
    assert.equal(fs.readFileSync(file, "utf8"), `${mine}\nA line the owner added later.\n`);
    fs.writeFileSync(file, mine);
    writeBrief(home);
    removeBrief(home);
    assert.equal(fs.readFileSync(file, "utf8"), mine);
    // A section whose end line was deleted: reported, never overwritten blindly.
    fs.writeFileSync(
      file,
      `${mine}<!-- austere-axi cards: begin. \`austere-axi card firstmate <home> --brief\` rewrites what is between these lines -->\nold\n`,
    );
    assert.equal(briefState(home), "outdated");
    assert.throws(() => writeBrief(home), /is missing/);
    fs.writeFileSync(file, mine);
    // firstmate refuses an include that carries a delivery contract line; ours never does.
    assert.doesNotMatch(BRIEF_TEXT, /^Delivery contract: mode=/m);
    assert.ok(
      fs.readFileSync(path.join(ROOT, "docs", "cards.md"), "utf8").includes(BRIEF_TEXT),
      "docs/cards.md quotes the section as it is",
    );
    assert.deepEqual(fs.readdirSync(path.join(home, "config")).sort(), [
      "brief-include.md",
      "fleet-ledger",
    ]);
  } finally {
    fs.rmSync(path.dirname(home), { recursive: true, force: true });
  }
});

// Intent: the plan part "tell the first mate": one inbox note, sent again only when the wording changes, taken back by
// --off, each state reported; austere never writes data/captain.md (the owner's mate_channel answer).
test(
  "firstmate: the Mothership is told once by an inbox note, again only for new wording, and asked to drop it",
  { skip: process.platform === "win32" && "firstmate's scripts are POSIX shell" },
  async () => {
    const home = homeCopy();
    const db = await openDatabase(path.join(tmp(), "hub.db"));
    const captain = path.join(home, "data", "captain.md");
    const mine = "# Captain preferences\n\n## Shipping\n- Squash merges only.\n";
    fs.mkdirSync(path.dirname(captain));
    fs.writeFileSync(captain, mine);
    const sent = () => {
      const log = path.join(home, "state", "answers.log");
      const text = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
      return [...text.matchAll(/^fm-inbox\.sh note --request-id (\S+) --json -$/gm)].map(
        (m) => m[1],
      );
    };
    try {
      assert.equal(mateTold(db, home), "missing");
      assert.equal(await untellMate(db, home), null, "nothing to take back");

      // A note the inbox refused is not recorded as told, and its retry keeps the request id.
      fs.writeFileSync(path.join(home, "FAIL_NOTE"), "");
      await assert.rejects(tellMate(db, home), /refusing/);
      assert.equal(mateTold(db, home), "missing");
      fs.rmSync(path.join(home, "FAIL_NOTE"));
      assert.deepEqual(await tellMate(db, home), { sent: true, announced: true });
      assert.equal(sent()[0], sent()[1]);
      assert.equal(mateTold(db, home), "current");
      assert.ok(
        fs.readFileSync(path.join(home, "state", "answers.log"), "utf8").includes(mateText(home)),
      );
      assert.deepEqual(await tellMate(db, home), { sent: false, announced: true });
      assert.equal(sent().length, 2);

      // What an older austere-axi sent: outdated, and told again.
      db.prepare("UPDATE card_messages SET text = 'older wording' WHERE ref = 'mate'").run();
      assert.equal(mateTold(db, home), "outdated");
      assert.equal((await tellMate(db, home)).sent, true);
      assert.equal(mateTold(db, home), "current");

      assert.deepEqual(await untellMate(db, home), { announced: true });
      assert.equal(mateTold(db, home), "missing");
      // Told again after that: a new note, not a replay of the first one.
      assert.equal((await tellMate(db, home)).sent, true);
      assert.equal(new Set(sent()).size, 4);
      assert.equal(fs.readFileSync(captain, "utf8"), mine);

      // A removal saved without a wake: asking again wakes it, sending no other note.
      fs.writeFileSync(path.join(home, "UNWOKEN"), "");
      assert.deepEqual(await untellMate(db, home), { announced: false });
      const removal = sent().length;
      assert.deepEqual(await untellMate(db, home), { announced: false });
      fs.rmSync(path.join(home, "UNWOKEN"));
      assert.deepEqual(await untellMate(db, home), { announced: true });
      assert.equal(await untellMate(db, home), null);
      assert.equal(sent().length, removal);
      assert.equal((await tellMate(db, home)).sent, true);

      // Saved without a wake: said so, and the next run wakes it without another note.
      await untellMate(db, home);
      fs.writeFileSync(path.join(home, "UNWOKEN"), "");
      assert.deepEqual(await tellMate(db, home), { sent: true, announced: false });
      assert.deepEqual(await tellMate(db, home), { sent: false, announced: false });
      fs.rmSync(path.join(home, "UNWOKEN"));
      const before = sent().length;
      assert.deepEqual(await tellMate(db, home), { sent: false, announced: true });
      assert.equal(sent().length, before);

      // The command the Mothership runs names this home as one shell word.
      assert.ok(mateText("/srv/fm").includes("card post --firstmate /srv/fm --task <id> "));
      assert.ok(mateText("/srv/my fleet").includes("--firstmate '/srv/my fleet' --task"));
      assert.ok(
        fs
          .readFileSync(path.join(ROOT, "docs", "cards.md"), "utf8")
          .includes(mateText("/h").replace("--firstmate /h ", "--firstmate <home> ")),
        "docs/cards.md quotes the note as it is",
      );
    } finally {
      db.close();
      fs.rmSync(path.dirname(home), { recursive: true, force: true });
    }
  },
);

// Intent: the plan part's edge cases: the Mothership posts before it holds, and a plan-kind card on a hold still
// leaves once the hold is answered.
test(
  "firstmate: a card posted before the hold draws the hold; a plan on a hold is answered and leaves as one",
  { skip: process.platform === "win32" && "firstmate's scripts are POSIX shell" },
  async () => {
    const home = homeCopy();
    const db = await openDatabase(path.join(tmp(), "hub.db"));
    const released: Snapshot = {
      ...SNAPSHOT,
      backlog: {
        ...SNAPSHOT.backlog,
        records: (SNAPSHOT.backlog?.records ?? []).map((r) =>
          r.id === "pricing" ? { ...r, state: "done", captain_actionable: false } : r,
        ),
      },
    };
    const body = 'root = Stack([a])\na = TextContent("Two prices")';
    try {
      for (const plan of [false, true]) {
        postToTask(
          db,
          home,
          "pricing",
          { title: "Price", text: null, url: null, body, actions: [{ label: "Approve" }], plan },
          4_000_000_000_000,
        );
        reconcile(db, home, SNAPSHOT, 5_000_000_000_000);
        const held = byTask(db).get("pricing")!;
        assert.deepEqual(
          [held.kind, held.state, held.raised_by, held.body, held.actions.length],
          [plan ? "plan" : "decision", "open", "app", body, 1],
        );
        const sent = await deliverAnswer(home, held, {
          action: "Approve",
          values: null,
          reply: "",
          notes: [],
        });
        assert.equal(sent.via, "fm-captain-hold.sh answer");
        // Answered elsewhere (firstmate's terminal): the hold is gone, so the card leaves.
        reconcile(db, home, released, 6_000_000_000_000);
        const gone = byTask(db).get("pricing")!;
        assert.equal(gone.state, "done");
        // A late reply on the plan goes as a note: the hold command refuses a task that is not held.
        if (plan) {
          const late = { action: null, values: null, reply: "One more thing", notes: [] };
          assert.equal((await deliverAnswer(home, gone, late)).via, "fm-inbox.sh note");
        }
      }
      // A stuck task's card posted as a plan is the app's and a plan too, but no hold: the answer is a note.
      applyRecord(db, home, {
        ts: 7_000_000_000,
        event: "task.status",
        task: "exports",
        state: "failed",
        text: "failed: the export job died",
      });
      postToTask(db, home, "exports", {
        title: "Retry the export",
        text: null,
        url: null,
        body,
        actions: [{ label: "Approve" }],
        plan: true,
      });
      const stuck = byTask(db).get("exports")!;
      assert.deepEqual([stuck.kind, stuck.raised_by], ["plan", "app"]);
      const note = await deliverAnswer(home, stuck, {
        action: "Approve",
        values: null,
        reply: "",
        notes: [],
      });
      assert.equal(note.via, "fm-inbox.sh note");
    } finally {
      db.close();
      fs.rmSync(path.dirname(home), { recursive: true, force: true });
    }
  },
);

test("firstmate: a line still being written waits for the next pass", () => {
  const dir = homeCopy();
  const ledger = path.join(dir, "state", "fleet-ledger.jsonl");
  const size = fs.statSync(ledger).size;
  fs.appendFileSync(ledger, '{"v":1,"ts":1,"event":"task.status","task":"y","state":"done"');
  const a = readLedger(ledger, 0);
  assert.equal(a.next, size);
  fs.appendFileSync(ledger, ',"key":null,"text":"ok"}\n');
  const b = readLedger(ledger, a.next);
  assert.equal(b.records.length, 1);
  assert.equal(b.records[0].task, "y");
  fs.rmSync(path.dirname(dir), { recursive: true, force: true });
});

// firstmate is POSIX shell: Windows cannot run its snapshot script (nor the fixture's stand-in).
const POSIX = { skip: process.platform === "win32" && "firstmate's scripts are POSIX shell" };

test(
  "CLI: card firstmate reads the fixture home with its snapshot script; card post checks the body",
  POSIX,
  () => {
    const state = tmp();
    // A space in the path: the commands printed back have to keep it one shell word.
    const home = `${homeCopy()} two`;
    fs.renameSync(home.slice(0, -" two".length), home);
    const env = { ...process.env, AUSTERE_AXI_STATE_DIR: state };
    const cli = (args: string[], input?: string) =>
      spawnSync(process.execPath, [path.join(ROOT, "src", "cli", "main.ts"), ...args], {
        env,
        input,
        encoding: "utf8",
      });
    try {
      const add = cli(["card", "firstmate", home]);
      assert.equal(add.status, 0, add.stdout + add.stderr);
      assert.match(add.stdout, /applied: 13/);
      const cache = path.join(state, "firstmate-cache");
      assert.ok(
        fs.readdirSync(cache).some((d) => fs.existsSync(path.join(cache, d, "fixture-ran"))),
        "the snapshot's cache is austere's, not the home's",
      );
      const list = cli(["card", "list", "--group", "Holding up work"]);
      assert.match(list.stdout, /Raise the Pro price\?/);
      const bad = cli(
        ["card", "post", "--title", "x", "--body", "-"],
        'root = Stack([a])\na = Nope("x")\n',
      );
      assert.equal(bad.status, 1);
      assert.match(bad.stdout, /unknown-component/);
      assert.match(bad.stdout, /line: 2/);
      const ok = cli(
        [
          "card",
          "post",
          "--title",
          "Ship it?",
          "--project",
          "shop",
          "--action",
          "Ship",
          "--body",
          "-",
        ],
        'root = Stack([a])\na = TextContent("Ready")\n',
      );
      assert.equal(ok.status, 0, ok.stdout);
      assert.match(ok.stdout, /kind: decision/);
      assert.match(ok.stdout, /group: Waiting on you/);
      assert.equal(cli(["card", "post", "--title", "x", "--kind", "attention"]).status, 2);
      // Warnings only: posted, and the warnings come back.
      const warned = cli(
        ["card", "post", "--title", "w", "--body", "-"],
        'root = Stack([a])\na = TextContent("hi")\nb = TextContent("unused")\n',
      );
      assert.equal(warned.status, 0, warned.stdout);
      assert.match(warned.stdout, /code: orphaned/);
      const big = cli(
        ["card", "post", "--title", "big", "--body", "-"],
        `root = Stack([a])\na = TextContent("${"x".repeat(70_000)}")\n`,
      );
      assert.equal(big.status, 1);
      assert.match(big.stdout, /over 64 KB/);
      // A crewmate: FM_HOME from its pane, --task its id. The post is the task's card.
      const crew = spawnSync(
        process.execPath,
        [
          path.join(ROOT, "src", "cli", "main.ts"),
          "card",
          "post",
          "--task",
          "pick-db",
          "--title",
          "Which database?",
          "--priority",
          "0",
          "--body",
          "-",
        ],
        {
          env: { ...env, FM_HOME: home },
          input: 'root = Stack([a])\na = TextContent("Postgres")\n',
          encoding: "utf8",
        },
      );
      assert.equal(crew.status, 0, crew.stdout);
      assert.match(crew.stdout, /firstmate: .*task pick-db/);
      assert.match(crew.stdout, /kind: decision/);
      assert.match(crew.stdout, /ignored: "--priority: firstmate sets these/);
      const five = cli([
        "card",
        "post",
        "--title",
        "x",
        ...["a", "b", "c", "d", "e"].flatMap((a) => ["--action", a]),
      ]);
      assert.equal(five.status, 2, "at most four buttons");
      assert.equal(
        (cli(["card", "list"]).stdout.match(/task: pick-db/g) ?? []).length,
        1,
        "one card for the task",
      );
      const notRead = cli(["card", "post", "--title", "x", "--task", "t", "--firstmate", state]);
      assert.equal(notRead.status, 1);
      assert.match(notRead.stdout, /not reading/);
      // The brief: offered, written, taken out.
      assert.match(
        cli(["card", "firstmate", home]).stdout,
        /brief: "missing: crewmates are not told/,
      );
      assert.match(
        cli(["card", "firstmate", home]).stdout,
        /mothership: "missing: the Mothership is not told/,
      );
      const told = cli(["card", "firstmate", home, "--brief"]);
      assert.equal(told.status, 0, told.stdout);
      assert.match(told.stdout, /brief: added/);
      assert.match(told.stdout, /mothership: "told: one inbox note/);
      const after = cli(["card", "firstmate", home]).stdout;
      assert.match(after, /brief: current/);
      assert.match(after, /mothership: current/);
      assert.match(cli(["card", "firstmate"]).stdout, /brief: current\n.*mothership: current/);
      // The Mothership (no FM_TASK_ID for the task) posts before it holds; the task's crewmate keeps its status line.
      const post = (task: string, extra: NodeJS.ProcessEnv) =>
        spawnSync(
          process.execPath,
          [
            path.join(ROOT, "src", "cli", "main.ts"),
            "card",
            "post",
            "--title",
            "x",
            "--task",
            task,
          ].concat(["--firstmate", home]),
          { env: { ...env, ...extra }, encoding: "utf8" },
        ).stdout;
      assert.match(post("new-call", { FM_TASK_ID: "" }), /fm-captain-hold\.sh hold new-call /);
      assert.match(post("new-call", { FM_TASK_ID: "new-call" }), /Write your status line/);
      assert.match(post("pricing", { FM_TASK_ID: "pricing" }), /fm-captain-hold\.sh hold pricing /);
      const off = cli(["card", "firstmate", home, "--brief", "--off"]).stdout;
      assert.match(off, /brief: removed/);
      assert.ok(off.includes(`card firstmate '${home}' --brief`), off);
      assert.match(off, /mothership: one inbox note asks it to drop/);
      assert.ok(!fs.existsSync(path.join(home, "config", "brief-include.md")));
      assert.match(cli(["card", "firstmate", home, "--off"]).stdout, /stopped:/);
      assert.match(cli(["card", "firstmate"]).stdout, /firstmate: none/);
    } finally {
      fs.rmSync(state, { recursive: true, force: true });
      fs.rmSync(path.dirname(home), { recursive: true, force: true });
    }
  },
);

const shot = (file: string): string => path.join(ROOT, file);
const PNG = shot("src/chrome/icons/hub-192.png");

/** The card's pictures as hub.db holds them: name and type. */
const held = (db: sqlite.DatabaseSync, id: string): string[] =>
  (
    db.prepare("SELECT name, type FROM card_pictures WHERE card_id = ? ORDER BY name").all(id) as {
      name: string;
      type: string;
    }[]
  ).map((p) => `${p.name} ${p.type}`);

// The owner's ask: an answer names each question's label, value and whether it was changed, kept as
// proposed, skipped or written in, and a reply carries the picks as context.
test("answers: one worded line per choice question; a reply's picks are context; Decline is none", () => {
  const answer = cleanAnswer({
    values: { invite: "link", tell: { over: true }, currency: "Swiss franc", note: "soon" },
    questions: [
      { name: "invite", values: ["link"], labels: ["Anyone with the link"], how: "changed" },
      { name: "tell", values: ["over"], labels: ["A budget goes over"], how: "proposed" },
      { name: "currency", values: [], labels: [], how: "written", written: "Swiss franc" },
      { name: "colour", values: ["teal"], labels: ["Teal"], how: "skipped" },
      { name: "extra", values: [], labels: [], how: "skipped" },
      { name: "when", values: ["now"], labels: ["now"], how: "changed" },
    ],
  });
  assert.ok(typeof answer !== "string", String(answer));
  const lines = [
    '- invite: "Anyone with the link" (link), changed',
    '- tell: "A budget goes over" (over), as proposed',
    '- currency: "Swiss franc", written in',
    '- colour: skipped, default "Teal" (teal), as proposed',
    "- extra: skipped",
    '- when: "now", changed',
    "note: soon",
  ];
  assert.equal(answerText(answer), lines.join("\n"));
  assert.equal(
    answerText({ ...answer, reply: "which is safer?" }),
    ["which is safer?", "Current settings (context, not permission):", ...lines].join("\n"),
  );
  // With a button the picks are the answer, not context.
  assert.equal(
    answerText({ ...answer, action: "Build it", reply: "go" }),
    ["Build it", "go", ...lines].join("\n"),
  );
  const declined = cleanAnswer({ declined: true, values: { invite: "link" } });
  assert.ok(typeof declined !== "string");
  assert.equal(declined.values, null);
  assert.equal(answerText(declined), "Decline: none of these");
  assert.equal(cleanAnswer({ questions: {} }), "questions must be an array");
  assert.equal(
    cleanAnswer({ questions: [{ name: "x", values: ["a"], labels: ["A"], how: "guessed" }] }),
    "a question needs name, values, labels and how",
  );
});

test("card post: refuses a required choice that arrives picked, warns where no Something else is", () => {
  const state = tmp();
  const env: NodeJS.ProcessEnv = { ...process.env, AUSTERE_AXI_STATE_DIR: state };
  delete env.FM_HOME;
  const post = (body: string) =>
    spawnSync(
      process.execPath,
      [
        path.join(ROOT, "src", "cli", "main.ts"),
        ...["card", "post", "--title", "Who can Sam invite?", "--project", "ledger"],
        ...["--action", "Build it", "--no", "Not now", "--body", "-"],
      ],
      { env, input: body, encoding: "utf8" },
    );
  const program = (field: string) =>
    `$who = "household"\nroot = Stack([q])\nq = FormControl("Who can Sam invite?", f)\nf = ${field}\na = RadioItem("People in your household", "", "household")\nb = RadioItem("Anyone with the link", "", "link")\n`;
  try {
    const picked = post(program('RadioGroup("invite", [a, b], null, null, $who)'));
    assert.equal(picked.status, 1, picked.stdout);
    assert.match(picked.stdout, /pre-picked-choice/);
    // The same binding on an optional question, and a default on a required one, are how a card says its pick.
    for (const field of [
      'RadioGroup("invite", [a, b], null, {required: false}, $who)',
      'RadioGroup("invite", [a, b], "household")',
    ]) {
      const ok = post(program(field));
      assert.equal(ok.status, 0, ok.stdout);
      assert.doesNotMatch(ok.stdout, /pre-picked|warnings/);
    }
    // A closed tab is not mounted, so the hub would not wait for its question or send its answer.
    const tabbed = post(
      program('RadioGroup("invite", [a, b], "household")').replace(
        "root = Stack([q])",
        'root = Stack([t])\nt = Tabs([one])\none = TabItem("one", "Invites", [q])',
      ),
    );
    assert.equal(tabbed.status, 1, tabbed.stdout);
    assert.match(tabbed.stdout, /hidden-question/);
    const chips = post('root = Stack([f])\nf = Chips("when", [c])\nc = ChipItem("Now", "now")\n');
    assert.equal(chips.status, 0, chips.stdout);
    assert.match(chips.stdout, /no-something-else/);
    assert.match(chips.stdout, /actions: "Build it \| Not now"/);
  } finally {
    fs.rmSync(state, { recursive: true, force: true });
  }
});

test("card post --picture: keeps what the body names, and a refused post changes nothing", async () => {
  const state = tmp();
  const env: NodeJS.ProcessEnv = { ...process.env, AUSTERE_AXI_STATE_DIR: state };
  delete env.FM_HOME;
  const post = (pictures: string[], body: string) =>
    spawnSync(
      process.execPath,
      [
        path.join(ROOT, "src", "cli", "main.ts"),
        ...["card", "post", "--title", "Ship it?", "--project", "shop", "--task", "export"],
        ...pictures.flatMap((p) => ["--picture", p]),
        ...["--body", "-"],
      ],
      { env, input: body, encoding: "utf8" },
    );
  const images = (...names: string[]): string =>
    `root = Stack([${names.map((_, i) => `p${i}`).join(", ")}])\n${names.map((n, i) => `p${i} = Image("Screen ${i}", "${n}")`).join("\n")}\n`;
  try {
    const ok = post(
      [PNG, shot("test/fixtures/cards/hub.jpg"), shot("test/fixtures/cards/hub.webp")],
      // A name through a variable and with "./", and a picture from the web, which is not asked for.
      'root = Stack([a, b, c, d])\nbefore = "./hub-192.png"\na = Image("Before", before)\nb = Image("After", "hub.jpg")\nc = Image("Later", "hub.webp")\nd = Image("Logo", "https://example.com/logo.png")\n',
    );
    assert.equal(ok.status, 0, ok.stdout);
    assert.doesNotMatch(ok.stdout, /warnings/);
    const id = /^id: "?([a-f0-9]{12})"?$/m.exec(ok.stdout)![1];
    const all = ["hub-192.png image/png", "hub.jpg image/jpeg", "hub.webp image/webp"];
    const db = await openDatabase(path.join(state, "hub.db"));
    try {
      assert.deepEqual(held(db, id), all);

      const big = path.join(state, "big.png");
      fs.copyFileSync(PNG, big);
      fs.truncateSync(big, 8 * 1024 * 1024 + 1);
      const hidden = path.join(state, ".shot.png");
      fs.copyFileSync(PNG, hidden);
      // A browser strips these spaces from the address, so the picture would be asked for by another name.
      const spaced = [" shot.png", "shot.png "].map((name) => path.join(state, name));
      for (const f of spaced) fs.copyFileSync(PNG, f);
      const copy = path.join(state, "hub-192.png");
      fs.copyFileSync(PNG, copy);
      const nine = Array.from({ length: 9 }, (_, i) => {
        const f = path.join(state, `shot-${i}.png`);
        fs.copyFileSync(PNG, f);
        return f;
      });
      const refused: [string[], string, RegExp][] = [
        [[PNG], images("hub-192.png", "after.png"), /unknown-picture[\s\S]*after\.png/],
        [[], images("/shots/before.png"), /unknown-picture/],
        [[shot("package.json")], images("package.json"), /not a PNG, JPEG or WebP/],
        [[big], images("big.png"), /over 8 MB/],
        [[state], images("x.png"), /not a file/],
        [[hidden], images(".shot.png"), /cannot name/],
        [[spaced[0]], images(" shot.png"), /cannot name/],
        [[spaced[1]], images("shot.png "), /cannot name/],
        [[PNG, copy], images("hub-192.png"), /two --picture files are named hub-192\.png/],
        [nine, images("shot-0.png"), /at most 8/],
      ];
      for (const [pictures, body, why] of refused) {
        const r = post(pictures, body);
        assert.equal(r.status, 1, r.stdout);
        assert.match(r.stdout, why);
        assert.deepEqual(held(db, id), all, "the card keeps its pictures");
      }

      const unused = post([PNG, shot("test/fixtures/cards/hub.jpg")], images("hub.jpg"));
      assert.equal(unused.status, 0, unused.stdout);
      assert.match(unused.stdout, /code: unused-picture[\s\S]*hub-192\.png/);
      assert.deepEqual(held(db, id), ["hub-192.png image/png", "hub.jpg image/jpeg"]);

      assert.equal(post([], 'root = Stack([a])\na = TextContent("Done")\n').status, 0);
      assert.deepEqual(held(db, id), [], "a new post replaces them");
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(state, { recursive: true, force: true });
  }
});

test("pictures go when firstmate ends the question, and new pictures under one body are a new card", async () => {
  const db = await openDatabase(":memory:");
  const home = "/fm";
  const post = (file: string, at: number) =>
    postToTask(
      db,
      home,
      "pick-db",
      {
        title: "Which database?",
        text: null,
        url: null,
        body: 'root = Stack([a])\na = Image("The schema", "hub-192.png")\n',
        pictures: [{ name: "hub-192.png", type: "image/png", data: fs.readFileSync(file) }],
        actions: [],
        plan: false,
      },
      at,
    );
  const updated = () => listCards(db)[0].updated_at;
  const stamp = () => listCards(db)[0].pictures;
  const status = (state: string, ts: number) =>
    applyRecord(db, home, { ts, event: "task.status", task: "pick-db", state, text: state });
  status("needs-decision", 1);
  const id = post(PNG, 2000);
  const first = updated();
  assert.equal(
    stamp(),
    `hub-192.png:${fs.statSync(PNG).size}`,
    "the stamp names each picture and its size",
  );
  post(PNG, 3000);
  assert.equal(updated(), first, "the same pictures again are no news");
  post(shot("src/chrome/icons/hub-512.png"), 4000);
  assert.ok(updated() > first, "new pictures make it a new card");
  assert.equal(stamp(), `hub-192.png:${fs.statSync(shot("src/chrome/icons/hub-512.png")).size}`);
  status("needs-decision", 5);
  assert.equal(held(db, id).length, 1, "the question still stands");
  status("working", 6);
  assert.deepEqual(held(db, id), []);
  db.close();
});

test("a card showing another's body on the same PR draws that card's pictures", async () => {
  const db = await openDatabase(":memory:");
  const url = "https://github.com/acme/shop/pull/7";
  applyRecord(db, "/fm", { ts: 1, event: "task.pr_ready", task: "export", pr: url });
  const posted = postCard(db, {
    title: "Ready: Export CSV",
    url,
    body: 'root = Stack([a])\na = Image("The button", "hub-192.png")\n',
    pictures: [{ name: "hub-192.png", type: "image/png", data: fs.readFileSync(PNG) }],
  });
  const [shown, ...rest] = listCards(db);
  assert.deepEqual(rest, []);
  assert.equal(shown.source, "firstmate");
  assert.match(shown.body, /hub-192\.png/);
  assert.equal(shown.pictures, `hub-192.png:${fs.statSync(PNG).size}`, "the lent body's pictures");
  assert.equal(bodyCardId(getCard(db, shown.id)!), posted.id);
  db.close();
});

/** How many contents hub.db keeps for attached files. */
const contents = (db: sqlite.DatabaseSync): number =>
  Number(db.prepare("SELECT COUNT(*) AS n FROM card_file_data").get()?.n);

// `card post --file` keeps a copy by content, a refused post posts nothing, and files go with the body.
test("card post --file: the card keeps its own copy of each file, once for each content", async () => {
  const state = tmp();
  const env: NodeJS.ProcessEnv = { ...process.env, AUSTERE_AXI_STATE_DIR: state };
  delete env.FM_HOME;
  const post = (task: string, files: string[]) =>
    spawnSync(
      process.execPath,
      [
        path.join(ROOT, "src/cli/main.ts"),
        "card",
        "post",
        "--title",
        "Ship the release?",
        "--project",
        "shop",
        "--task",
        task,
        ...files.flatMap((f) => ["--file", f]),
      ],
      { env, encoding: "utf8" },
    );
  const work = tmp();
  const put = (name: string, data: Buffer | string): string => {
    const file = path.join(work, name);
    fs.writeFileSync(file, data);
    return file;
  };
  const changelog = fs.readFileSync(path.join(ROOT, "CHANGELOG.md"));
  const log = put("release run.log", changelog);
  const files = [
    log,
    put("report.pdf", fs.readFileSync(path.join(ROOT, "test/fixtures/cards/report.pdf"))),
    put("walkthrough.webm", fs.readFileSync(path.join(ROOT, "docs/demo.webm"))),
    put("walkthrough.mp4", fs.readFileSync(path.join(ROOT, "docs/demo.mp4"))),
    put("hub.webp", fs.readFileSync(path.join(ROOT, "test/fixtures/cards/hub.webp"))),
    // Named like a picture, but its bytes are a gzip archive: the type comes from the bytes.
    put("export.png", zlib.gzipSync(changelog)),
  ];
  const posted = post("release", files);
  assert.equal(posted.status, 0, posted.stdout + posted.stderr);
  // The source changes and goes: the card's copy does not.
  fs.appendFileSync(log, "written after the post\n");
  fs.rmSync(files[1]);

  const db = await openDatabase(path.join(state, "hub.db"));
  try {
    const [card] = listCards(db);
    const size = (f: string) => fs.statSync(f).size;
    assert.deepEqual(card.files, [
      { name: "release run.log", size: changelog.length, view: true },
      {
        name: "report.pdf",
        size: size(path.join(ROOT, "test/fixtures/cards/report.pdf")),
        view: true,
      },
      { name: "walkthrough.webm", size: size(files[2]), view: true },
      { name: "walkthrough.mp4", size: size(files[3]), view: true },
      { name: "hub.webp", size: size(files[4]), view: true },
      { name: "export.png", size: size(files[5]), view: false },
    ]);
    assert.ok(Buffer.from(getFile(db, card.id, "release run.log")!.data).equals(changelog));
    assert.equal(getFile(db, card.id, "release run.log")!.type, "text/plain");

    // Another card with the same content shares it.
    assert.equal(post("notes", [put("CHANGELOG.md", changelog)]).status, 0);
    assert.equal(contents(db), 6);

    const big = put("big.log", Buffer.alloc(MAX_FILE_BYTES + 1, "a"));
    const elsewhere = path.join(tmp(), "report.pdf");
    fs.writeFileSync(elsewhere, "%PDF-1.7\n");
    const report = put("report.pdf", "%PDF-1.7\n");
    const refused: [string[], RegExp][] = [
      [[log, big], /is over 8 MB/],
      [[log, path.join(work, "gone.log")], /cannot read the file/],
      [[log, work], /not a file/],
      [[report, elsewhere], /two --file files are named report\.pdf/],
      [Array.from({ length: 9 }, () => log), /at most 8 --file files/],
    ];
    const before = listCards(db).map((c) => [c.task_key, c.updated_at, c.files]);
    for (const [given, why] of refused) {
      const r = post("release", given);
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stdout, why);
      assert.deepEqual(
        listCards(db).map((c) => [c.task_key, c.updated_at, c.files]),
        before,
        "a refused post changes nothing",
      );
    }

    // A post without files drops them; what another card still holds stays.
    assert.equal(post("release", []).status, 0);
    assert.equal(byTask(db).get("release")!.files, undefined);
    assert.equal(contents(db), 1);
    assert.ok(
      Buffer.from(getFile(db, byTask(db).get("notes")!.id, "CHANGELOG.md")!.data).equals(changelog),
    );
  } finally {
    db.close();
  }
});

// Files go when the card's body goes, also when the post had files and no body.
test("files go when firstmate ends the question, and new files are a new card", async () => {
  const db = await openDatabase(":memory:");
  const status = (state: string, ts: number) =>
    applyRecord(db, "/fm", { ts, event: "task.status", task: "export", state, text: state });
  const post = (name: string, at: number) =>
    postToTask(
      db,
      "/fm",
      "export",
      {
        title: "Which export?",
        text: null,
        url: null,
        body: null,
        files: [{ name, type: "text/plain", data: fs.readFileSync(path.join(ROOT, "LICENSE")) }],
        actions: [],
        plan: false,
      },
      at,
    );
  status("needs-decision", 1);
  const id = post("LICENSE", 2000);
  const updated = () => getCard(db, id)!.updated_at;
  const first = updated();
  post("LICENSE", 3000);
  assert.equal(updated(), first, "the same files again are no news");
  post("LICENSE.txt", 4000);
  assert.ok(updated() > first);
  status("needs-decision", 5);
  assert.equal(getCard(db, id)!.files?.length, 1, "the question still stands");
  status("working", 6);
  assert.equal(getCard(db, id)!.files, undefined);
  assert.equal(contents(db), 0);
  db.close();
});

// One card shows for a pull request, so it must not hide the files of the card behind it.
test("a card showing another's body on the same PR lists that card's files", async () => {
  const db = await openDatabase(":memory:");
  const url = "https://github.com/acme/shop/pull/7";
  applyRecord(db, "/fm", { ts: 1, event: "task.pr_ready", task: "export", pr: url });
  const posted = postCard(db, {
    title: "Ready: Export CSV",
    url,
    files: [
      { name: "LICENSE", type: "text/plain", data: fs.readFileSync(path.join(ROOT, "LICENSE")) },
    ],
  });
  const [shown, ...rest] = listCards(db);
  assert.deepEqual(rest, []);
  assert.equal(shown.source, "firstmate");
  assert.deepEqual(
    shown.files?.map((f) => f.name),
    ["LICENSE"],
  );
  assert.equal(filesCardId(getCard(db, shown.id)!), posted.id);
  db.close();
});

test("inlineProgram: nothing in a card's program ends its script element, and each string reads the same", () => {
  // Double-quoted strings decode JSON escapes; single-quoted ones drop a backslash before any character.
  const cases: [string, string][] = [
    [
      `t = TextContent("a </script> <!-- b \\" <!-- c")`,
      `t = TextContent("a <\\/script> \\u003c!-- b \\" \\u003c!-- c")`,
    ],
    [
      `t = TextContent('a </script> <!-- b \\' </x')`,
      `t = TextContent('a <\\/script> <\\!-- b \\' <\\/x')`,
    ],
    [`t = TextContent('x \\</script>')`, `t = TextContent('x \\<\\/script>')`],
  ];
  for (const [program, inlined] of cases) {
    assert.equal(inlineProgram(program), inlined);
    assert.doesNotMatch(inlineProgram(program), /<\/|<!--/);
  }
});
