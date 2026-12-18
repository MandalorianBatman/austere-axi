// The captain's answer on a crewmate's card goes straight to the crewmate (firstmate's own `fm-send.sh`), the rest to
// the first mate. The runners are stand-ins that replay what the real scripts printed (test/fixtures/firstmate/home/
// recorded, taken in a scratch home with a stubbed terminal) and write the steering record as the real fm-send does;
// the real scripts themselves are proved end to end in a scratch home by the task's validation.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SCHEMA_VERSION, openDatabase } from "../src/cli/hub.ts";
import {
  activitySeen,
  crewmateActivity,
  recordCrewmate,
  recordSent,
  takeCrewmateRecords,
  threadsOf,
  answersNext,
} from "../src/cli/card-thread.ts";
import { applyRecord, deliverAnswer, forCrewmate, postToTask } from "../src/cli/firstmate.ts";
import type { CardAnswer, CardRow } from "../src/cli/cards.ts";
import type { InboxRunner, RunResult } from "../src/cli/firstmate-inbox.ts";
import { readActivity } from "../src/cli/fleet-view.ts";
import { findRecord, recordHandled, requestLine } from "../src/cli/firstmate-send.ts";
import type { SendRunner } from "../src/cli/firstmate-send.ts";

const RECORDED = path.join(import.meta.dirname, "fixtures", "firstmate", "home", "recorded");
const recorded = (name: string): string => fs.readFileSync(path.join(RECORDED, name), "utf8");

function home(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-crew-")));
  fs.mkdirSync(path.join(dir, "state"), { recursive: true });
  return dir;
}
const meta = (h: string, task: string): void =>
  fs.writeFileSync(path.join(h, "state", `${task}.meta`), "window=sess:fm-x\nkind=ship\n");

/** fm-send as the recorded runs show it: an unknown task and a closed key refuse and write nothing; else the text is a record. */
function fmSend(
  h: string,
  { closed = false, failAfter = false }: { closed?: boolean; failAfter?: boolean } = {},
): { run: SendRunner; calls: string[][] } {
  const calls: string[][] = [];
  const replay = (name: string): string =>
    recorded(name).replaceAll("@HOME@", h).replaceAll("@FM@", h);
  const run: SendRunner = async (_home, args) => {
    calls.push(args);
    const task = args[0];
    if (!fs.existsSync(path.join(h, "state", `${task}.meta`)))
      return { code: 1, stdout: "", stderr: replay("send-unknown-task.stderr") };
    if (args.includes("--resolve-key") && closed)
      return { code: 1, stdout: "", stderr: replay("send-closed-key.stderr") };
    const dir = path.join(h, "state", `${task}.inbox`);
    fs.mkdirSync(path.join(dir, "handled"), { recursive: true });
    const n = [...fs.readdirSync(dir), ...fs.readdirSync(path.join(dir, "handled"))].filter((f) =>
      f.endsWith(".msg"),
    ).length;
    fs.writeFileSync(
      path.join(dir, `${String(n + 1).padStart(3, "0")}.msg`),
      args[args.length - 1],
    );
    return failAfter
      ? { code: 1, stdout: "", stderr: "error: decision close failed after delivery" }
      : { code: 0, stdout: "", stderr: replay("send-ok.stderr") };
  };
  return { run, calls };
}

/** fm-inbox.sh note as recorded: every note is saved and woken; the call is kept. */
function fmInbox(): { run: InboxRunner; notes: string[] } {
  const notes: string[] = [];
  const run: InboxRunner = async (_h, args, stdin): Promise<RunResult> => {
    notes.push(stdin ?? "");
    const req = args[args.indexOf("--request-id") + 1];
    return {
      code: 0,
      stdout: recorded("note-sample.json").replace("austere-sample-3", req),
      stderr: "",
    };
  };
  return { run, notes };
}

const LEDGER = (task: string, state: string, key: string | null, text: string) => ({
  ts: 1_790_000_000,
  event: "task.status",
  task,
  state,
  key,
  text,
});

async function setup(h: string) {
  const db = await openDatabase(":memory:");
  applyRecord(
    db,
    h,
    LEDGER("auth-api", "needs-decision", "tokens", "needs-decision: JWT or opaque tokens?"),
  );
  const card = (task: string) =>
    db.prepare("SELECT * FROM cards WHERE task_key = ?").get(task) as unknown as CardRow;
  return { db, card };
}

const ANSWER = { action: "JWT", values: null, reply: "Short-lived ones", notes: [] };

test("routing: a crewmate's question, plan, working note and words on its merge card go to it; everything else to the first mate", () => {
  const base = { stopped: 0, state: "open" as const, task_key: "t" };
  const words = { action: null };
  const button = { action: "Merge it" };
  const agent = { ...base, raised_by: "agent" as const };
  assert.ok(
    forCrewmate({ ...agent, kind: "decision", stopped: 1 }, { action: "JWT" }),
    "keyed needs-decision",
  );
  assert.ok(forCrewmate({ ...agent, kind: "plan" }, words), "a plan the crewmate asks approval of");
  assert.ok(forCrewmate({ ...agent, kind: "note", state: "working" }, words), "its working note");
  assert.ok(forCrewmate({ ...agent, kind: "merge" }, words), "words alone on a merge card");
  assert.ok(
    !forCrewmate({ ...agent, kind: "merge" }, button),
    "Merge it and Hold off are the first mate's",
  );
  assert.ok(!forCrewmate({ ...agent, kind: "decision", state: "done" }, words), "a finished task");
  assert.ok(
    !forCrewmate({ ...base, raised_by: "app", kind: "attention", stopped: 1 }, button),
    "a stuck task",
  );
  assert.ok(!forCrewmate({ ...base, raised_by: "app", kind: "decision" }, words), "a captain hold");
  assert.ok(!forCrewmate({ ...base, raised_by: "app", kind: "plan" }, words), "a plan on a hold");
  assert.ok(!forCrewmate({ ...agent, kind: "note", task_key: null }, words), "no task");
  assert.ok(
    !forCrewmate({ ...agent, kind: "decision", task_key: "--key" }, words),
    "a task id that reads as a flag",
  );
});

test("a keyed decision: fm-send --resolve-key with the card's title, the answer, how to reply and the request line; the record is what the thread follows", async () => {
  const h = home();
  meta(h, "auth-api");
  const { db, card } = await setup(h);
  try {
    const c = card("auth-api");
    assert.equal(c.decision_key, "tokens", "the ledger's key stays on the card");
    const send = fmSend(h);
    const inbox = fmInbox();
    const d = await deliverAnswer(h, c, ANSWER, { db, send: send.run, run: inbox.run });
    assert.equal(d.via, "fm-send.sh");
    assert.equal(d.note, null);
    assert.deepEqual(inbox.notes, [], "next-turn: the first mate is not woken");
    assert.deepEqual(send.calls[0].slice(0, 3), ["auth-api", "--resolve-key", "tokens"]);
    const text = send.calls[0][3];
    assert.equal(send.calls[0].length, 4);
    assert.match(
      text,
      /^The captain answered on your card "needs-decision: JWT or opaque tokens\?":\nJWT\nShort-lived ones\n\nDo the work, then answer once in the card's thread: run `austere-axi card reply --task "\$FM_TASK_ID" --body -` with your words on stdin\.\naustere request austere-[0-9a-f]{12}-\d+-[0-9a-f]{12}$/,
    );
    assert.deepEqual(d.crewmate, {
      record: "auth-api.inbox/001.msg",
      requestId: /austere request (\S+)$/.exec(text)![1],
      taken: false,
    });
    assert.equal(fs.readFileSync(path.join(h, "state", "auth-api.inbox", "001.msg"), "utf8"), text);
  } finally {
    db.close();
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("an approved plan's parts go to the first mate as their own note, once, beside the answer that went to the crewmate (the captain's choice on the plan-parts question)", async () => {
  const h = home();
  meta(h, "auth-api");
  const { db, card } = await setup(h);
  try {
    db.prepare("UPDATE cards SET kind = 'plan', actions = ? WHERE task_key = 'auth-api'").run(
      JSON.stringify([
        { label: "Approve" },
        { label: "Change it" },
        { label: "Not now", declines: true },
      ]),
    );
    const c = card("auth-api");
    const parts = "If they approved, file each part as a task.\n1. Build the API (implement)";
    const press = (action: string | null, reply: string | null = null) => ({
      action,
      values: { careful_plan: parts },
      reply,
      notes: [],
    });
    const send = fmSend(h);
    const inbox = fmInbox();
    const d = await deliverAnswer(h, c, press("Approve", "Go ahead"), {
      db,
      send: send.run,
      run: inbox.run,
    });
    assert.equal(d.via, "fm-send.sh", "the answer itself still goes to the crewmate");
    assert.equal(d.note, null, "the thread row follows the crewmate's record");
    assert.equal(send.calls.length, 1);
    assert.equal(inbox.notes.length, 1, "one note for the first mate: the parts");
    assert.ok(
      inbox.notes[0].includes(`careful_plan: ${parts}`),
      "the worded parts reach the first mate whole",
    );
    assert.match(
      inbox.notes[0],
      /^The captain answered on auth-api \("needs-decision: JWT or opaque tokens\?"\):\nApprove\nGo ahead\n\n/,
    );
    assert.match(
      inbox.notes[0],
      /which cannot start tasks\. If the captain approved, the plan's parts are yours to file/,
    );
    assert.equal(inbox.notes[0].split("Build the API").length, 2, "the parts appear once");

    // Change it, the card's own decline, a decline that is not first, and words alone approve nothing.
    for (const [action, reply] of [
      ["Change it", "Smaller"],
      ["Not now", null],
      [null, "A question"],
    ] as const) {
      const none = fmInbox();
      const c2 = { ...c, updated_at: c.updated_at + 1 };
      await deliverAnswer(h, c2, press(action, reply), { db, send: send.run, run: none.run });
      assert.deepEqual(none.notes, [], `no parts note for ${action ?? "words alone"}`);
    }
    // Without a plan value nothing goes to the first mate.
    const none = fmInbox();
    await deliverAnswer(h, c, ANSWER, { db, send: send.run, run: none.run });
    assert.deepEqual(none.notes, []);
    // A first button that declines approves nothing.
    db.prepare("UPDATE cards SET actions = ? WHERE task_key = 'auth-api'").run(
      JSON.stringify([{ label: "Not now", declines: true }, { label: "Approve" }]),
    );
    const declined = fmInbox();
    await deliverAnswer(h, c, press("Not now"), { db, send: send.run, run: declined.run });
    assert.deepEqual(declined.notes, []);
  } finally {
    db.close();
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("a parts note that fails sends nothing to the crewmate, and the retry lands each message once; when fm-send refuses, the fallback note does not repeat the parts", async () => {
  const h = home();
  meta(h, "auth-api");
  const { db, card } = await setup(h);
  try {
    db.prepare("UPDATE cards SET kind = 'plan', actions = ? WHERE task_key = 'auth-api'").run(
      JSON.stringify([{ label: "Approve" }]),
    );
    const c = card("auth-api");
    const answer = {
      action: "Approve",
      values: { careful_plan: "1. Build the API" },
      reply: null,
      notes: [],
    };
    const send = fmSend(h);
    const failing: InboxRunner = async () => ({
      code: 1,
      stdout: "",
      stderr: "fm-inbox: python3 is required",
    });
    await assert.rejects(
      deliverAnswer(h, c, answer, { db, send: send.run, run: failing }),
      /python3/,
    );
    assert.equal(send.calls.length, 0, "nothing reached the crewmate");
    const inbox = fmInbox();
    const d = await deliverAnswer(h, c, answer, { db, send: send.run, run: inbox.run });
    assert.equal(d.via, "fm-send.sh");
    assert.equal(send.calls.length, 1);
    assert.equal(inbox.notes.length, 1);

    // fm-send refuses an unknown task: the first mate's note carries the answer without the parts.
    const gone = { ...c, task_key: "gone-task" };
    const refused = fmInbox();
    const g = await deliverAnswer(h, gone, answer, { db, send: send.run, run: refused.run });
    assert.equal(g.via, "fm-inbox.sh note");
    assert.equal(refused.notes.length, 2, "the parts note, then the fallback note");
    assert.ok(refused.notes[0].includes("1. Build the API"));
    assert.ok(
      !refused.notes[1].includes("Build the API"),
      "the fallback note leaves the parts to the first note",
    );
    assert.match(refused.notes[1], /fm-send refused it/);
  } finally {
    db.close();
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("a retry never sends twice: a record with the request line already there, or written before a nonzero exit, counts as sent", async () => {
  const h = home();
  meta(h, "auth-api");
  const { db, card } = await setup(h);
  try {
    const c = card("auth-api");
    const send = fmSend(h, { failAfter: true });
    const first = await deliverAnswer(h, c, ANSWER, { db, send: send.run });
    assert.equal(first.via, "fm-send.sh", "exit 1 after the record was written: sent, not refused");
    assert.equal(first.crewmate?.record, "auth-api.inbox/001.msg");
    const again = await deliverAnswer(h, c, ANSWER, { db, send: send.run });
    assert.equal(
      send.calls.length,
      1,
      "the same answer to the same card version is not sent again",
    );
    assert.deepEqual(again.crewmate, first.crewmate);
    // The crewmate has since moved the record: still the same send.
    fs.renameSync(
      path.join(h, "state", "auth-api.inbox", "001.msg"),
      path.join(h, "state", "auth-api.inbox", "handled", "001.msg"),
    );
    const late = await deliverAnswer(h, c, ANSWER, { db, send: send.run });
    assert.equal(send.calls.length, 1);
    assert.equal(late.crewmate?.taken, true);
    assert.equal(
      findRecord(h, "auth-api", late.crewmate!.requestId)?.record,
      "auth-api.inbox/001.msg",
    );
  } finally {
    db.close();
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("a key closed already: sent again without --resolve-key, saying so; any other refusal goes to the first mate with the reason", async () => {
  const h = home();
  meta(h, "auth-api");
  const { db, card } = await setup(h);
  try {
    const c = card("auth-api");
    const closed = fmSend(h, { closed: true });
    const d = await deliverAnswer(h, c, ANSWER, { db, send: closed.run });
    assert.equal(d.via, "fm-send.sh");
    assert.deepEqual(
      closed.calls.map((a) => a.includes("--resolve-key")),
      [true, false],
    );
    assert.match(
      closed.calls[1][closed.calls[1].length - 1],
      /\(This decision was closed already; the captain's words stand\.\)\naustere request /,
    );
    assert.equal(d.fallback, undefined);

    // No such task in firstmate's records (a gone crewmate): fm-send refuses, so the first mate gets it.
    const inbox = fmInbox();
    const gone = { ...c, id: "bbbbbbbbbbbb", task_key: "nosuch" };
    const g = await deliverAnswer(h, gone, ANSWER, { db, send: fmSend(h).run, run: inbox.run });
    assert.equal(g.via, "fm-inbox.sh note");
    assert.match(g.fallback!, /^fm-send refused it: .*target 'nosuch' is not resolvable/s);
    assert.match(
      inbox.notes[0],
      /belonged to the crewmate, but fm-send refused it: .*not resolvable.*Relay it to the crewmate yourself\.\)/s,
    );
    assert.match(inbox.notes[0], /bin\/fm-inbox\.sh reply <this note's id> -/);
  } finally {
    db.close();
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("Merge it, a stuck task and a finished task stay with the first mate; fm-send is not run", async () => {
  const h = home();
  meta(h, "t1");
  const { db } = await setup(h);
  try {
    applyRecord(db, h, {
      ts: 1_790_000_100,
      event: "task.pr_ready",
      task: "t1",
      pr: "https://github.com/a/b/pull/1",
    });
    applyRecord(db, h, LEDGER("t2", "failed", null, "failed: the job died"));
    applyRecord(db, h, LEDGER("t3", "done", null, "done: shipped"));
    const row = (t: string) =>
      db.prepare("SELECT * FROM cards WHERE task_key = ?").get(t) as unknown as CardRow;
    const send = fmSend(h);
    for (const [task, answer] of [
      ["t1", { action: "Merge it", values: null, reply: null, notes: [] }],
      ["t2", { action: "Nudge it", values: null, reply: null, notes: [] }],
      ["t3", { action: null, values: null, reply: "thanks", notes: [] }],
    ] as [string, CardAnswer][]) {
      const inbox = fmInbox();
      const d = await deliverAnswer(h, row(task), answer, { db, send: send.run, run: inbox.run });
      assert.equal(d.via, "fm-inbox.sh note", task);
      assert.ok(!d.fallback, task);
      assert.match(inbox.notes[0], new RegExp(`^The captain answered on ${task} `), task);
    }
    assert.equal(send.calls.length, 0);
    // Words alone on the merge card go to its crewmate.
    const words = await deliverAnswer(
      h,
      row("t1"),
      { action: null, values: null, reply: "Squash please", notes: [] },
      { db, send: send.run },
    );
    assert.equal(words.via, "fm-send.sh");
    assert.deepEqual(send.calls[0].slice(0, 1), ["t1"]);
    assert.ok(!send.calls[0].includes("--resolve-key"), "a merge ask has no decision key");
  } finally {
    db.close();
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("the thread: waiting for the crewmate, taken when its record is in handled/ (or it replies), and answers_next says who", async () => {
  const h = home();
  meta(h, "auth-api");
  const { db, card } = await setup(h);
  try {
    const c = card("auth-api");
    const d = await deliverAnswer(h, c, ANSWER, { db, send: fmSend(h).run });
    recordSent(db, { ref: c.id, home: h, text: d.text, at: 1000, crewmate: d.crewmate });
    const thread = () => threadsOf(db, [c.id]).get(c.id)!;
    assert.deepEqual(
      thread().map((m) => [m.who, m.to, m.announced, m.taken_at]),
      [["you", "crewmate", true, null]],
    );
    assert.equal(answersNext(thread(), "sent"), "crewmate");
    assert.equal(takeCrewmateRecords(db, h, 2000), 0, "not moved yet");
    fs.renameSync(
      path.join(h, "state", "auth-api.inbox", "001.msg"),
      path.join(h, "state", "auth-api.inbox", "handled", "001.msg"),
    );
    assert.ok(recordHandled(h, d.crewmate!.record!));
    assert.equal(takeCrewmateRecords(db, h, 2000), 1);
    assert.equal(takeCrewmateRecords(db, h, 3000), 0, "a quiet pass writes nothing");
    assert.equal(thread()[0].taken_at, 2000);
    assert.equal(answersNext(thread(), "sent"), "crewmate", "still the crewmate's to answer");
    recordCrewmate(db, c.id, h, "Used short-lived JWTs.", 2500);
    assert.equal(answersNext(thread(), "sent"), null);
  } finally {
    db.close();
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("a crewmate's reply proves it read what was sent to it", async () => {
  const h = home();
  meta(h, "auth-api");
  const { db, card } = await setup(h);
  try {
    const c = card("auth-api");
    const d = await deliverAnswer(h, c, ANSWER, { db, send: fmSend(h).run });
    recordSent(db, { ref: c.id, home: h, text: d.text, at: 1000, crewmate: d.crewmate });
    recordCrewmate(db, c.id, h, "On it.", 1500);
    assert.equal(threadsOf(db, [c.id]).get(c.id)![0].taken_at, 1500);
  } finally {
    db.close();
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("next-turn: the next note to the first mate opens with up to 8 crewmate-thread lines from the last 6 hours, once", async () => {
  const h = home();
  const { db } = await setup(h);
  try {
    const now = 100 * 3600_000;
    db.prepare("INSERT INTO card_sources (home, kind, added_at) VALUES (?, 'firstmate', 1)").run(h);
    for (let i = 1; i <= 10; i++) {
      applyRecord(
        db,
        h,
        LEDGER(`t${i}`, "needs-decision", `k${i}`, `needs-decision: question ${i}`),
      );
      const id = (
        db.prepare("SELECT id FROM cards WHERE task_key = ?").get(`t${i}`) as { id: string }
      ).id;
      recordSent(db, {
        ref: id,
        home: h,
        text: `answer ${i}`,
        at: now - 60_000 * (11 - i),
        crewmate: { record: null, requestId: `r${i}`, taken: false },
      });
    }
    const old = (db.prepare("SELECT id FROM cards WHERE task_key = 't1'").get() as { id: string })
      .id;
    recordSent(db, {
      ref: old,
      home: h,
      text: "too old",
      at: now - 7 * 3600_000,
      crewmate: { record: null, requestId: "old", taken: false },
    });
    recordCrewmate(db, old, h, "Done, thanks.\nMore detail.", now - 1000);
    const first = crewmateActivity(db, h, now);
    const lines = first.head.split("\n");
    assert.match(lines[0], /^Card threads with crewmates since austere's last note/);
    assert.equal(lines.length - 1 - 1, 8, "eight lines and the count of the earlier ones");
    assert.match(lines[lines.length - 2], /^- t1: the crewmate replied: Done, thanks\.$/);
    assert.equal(lines[lines.length - 1], "- and 3 earlier");
    assert.ok(!first.head.includes("too old"));
    const inbox = fmInbox();
    const stuck = {
      id: "cccccccccccc",
      kind: "attention" as const,
      raised_by: "app" as const,
      stopped: 1,
      state: "open" as const,
      task_key: "x",
      title: "X failed",
      updated_at: 5,
    };
    const sent = await deliverAnswer(
      h,
      stuck,
      { action: "Nudge it", values: null, reply: null, notes: [] },
      { db, run: inbox.run, now },
    );
    assert.equal(sent.via, "fm-inbox.sh note");
    assert.ok(inbox.notes[0].startsWith(first.head + "\n\nThe captain answered on x"));
    const next = crewmateActivity(db, h, now + 1000);
    assert.equal(next.head, "", "the lines came once");
  } finally {
    db.close();
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("a note that failed to send keeps its crewmate lines for the next one; only a saved note moves the cursor", async () => {
  const h = home();
  const { db } = await setup(h);
  try {
    db.prepare("INSERT INTO card_sources (home, kind, added_at) VALUES (?, 'firstmate', 1)").run(h);
    applyRecord(db, h, LEDGER("t1", "needs-decision", "k1", "needs-decision: question 1"));
    const id = (db.prepare("SELECT id FROM cards WHERE task_key = 't1'").get() as { id: string })
      .id;
    recordSent(db, {
      ref: id,
      home: h,
      text: "answer 1",
      at: 1000,
      crewmate: { record: null, requestId: "r1", taken: false },
    });
    const stuck = {
      id: "cccccccccccc",
      kind: "attention" as const,
      raised_by: "app" as const,
      stopped: 1,
      state: "open" as const,
      task_key: "x",
      title: "X failed",
      updated_at: 5,
    };
    const failing: InboxRunner = async () => ({
      code: 1,
      stdout: "",
      stderr: "fm-inbox: python3 is required",
    });
    await assert.rejects(
      deliverAnswer(
        h,
        stuck,
        { action: "Nudge it", values: null, reply: null, notes: [] },
        { db, run: failing, now: 2000 },
      ),
    );
    assert.match(
      crewmateActivity(db, h, 2000).head,
      /t1: the captain's answer went straight to the crewmate: answer 1/,
    );
  } finally {
    db.close();
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("a card the ledger moved on keeps no decision key; a plan the crewmate posted keeps its key", async () => {
  const h = home();
  const { db, card } = await setup(h);
  try {
    postToTask(db, h, "auth-api", {
      title: "Plan",
      text: null,
      url: null,
      body: null,
      actions: [],
      plan: true,
    });
    assert.equal(card("auth-api").kind, "plan");
    assert.equal(card("auth-api").decision_key, "tokens");
    applyRecord(db, h, LEDGER("auth-api", "working", null, "working: on it"));
    assert.equal(card("auth-api").decision_key, null);
  } finally {
    db.close();
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("activity bookkeeping: the cursor only moves forward", async () => {
  const h = home();
  const { db } = await setup(h);
  try {
    db.prepare("INSERT INTO card_sources (home, kind, added_at) VALUES (?, 'firstmate', 1)").run(h);
    activitySeen(db, h, 5);
    activitySeen(db, h, 3);
    assert.equal(
      (db.prepare("SELECT activity_cursor AS n FROM card_sources").get() as { n: number }).n,
      5,
    );
    assert.equal(requestLine("abc"), "austere request abc");
  } finally {
    db.close();
  }
});

test('a decision written without a key is filed under firstmate\'s key "default" and closed by it', async () => {
  const h = home();
  meta(h, "auth-api");
  const db = await openDatabase(":memory:");
  try {
    // The ledger blanks the default key to null (fm-fleet-ledger.sh); firstmate's open-decision fold names it "default".
    applyRecord(
      db,
      h,
      LEDGER("auth-api", "needs-decision", null, "needs-decision: which database?"),
    );
    const c = db
      .prepare("SELECT * FROM cards WHERE task_key = 'auth-api'")
      .get() as unknown as CardRow;
    assert.equal(c.decision_key, "default");
    const send = fmSend(h);
    await deliverAnswer(h, c, ANSWER, { db, send: send.run });
    assert.deepEqual(send.calls[0].slice(0, 3), ["auth-api", "--resolve-key", "default"]);
    // A blocked line with no key is not a decision: nothing to close.
    applyRecord(db, h, LEDGER("t2", "blocked", null, "blocked: waiting on CI"));
    const b = db.prepare("SELECT * FROM cards WHERE task_key = 't2'").get() as unknown as CardRow;
    assert.equal(b.decision_key, null);
  } finally {
    db.close();
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("a second answer on the same card does not close the key again or claim the first mate closed it", async () => {
  const h = home();
  meta(h, "auth-api");
  const { db, card } = await setup(h);
  try {
    const c = card("auth-api");
    const send = fmSend(h);
    await deliverAnswer(h, c, ANSWER, { db, send: send.run });
    assert.equal(card("auth-api").decision_key, null, "the key is closed by the first send");
    const later = { ...ANSWER, reply: "Also, rotate them daily" };
    await deliverAnswer(h, { ...c, updated_at: c.updated_at + 1 }, later, {
      db,
      send: send.run,
    });
    assert.equal(send.calls.length, 2);
    assert.ok(!send.calls[1].includes("--resolve-key"));
    assert.doesNotMatch(send.calls[1][send.calls[1].length - 1], /closed/);
  } finally {
    db.close();
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("the first-mate note's request id follows the card's words alone, not the thread lines or the refusal", async () => {
  const h = home();
  meta(h, "auth-api");
  const { db, card } = await setup(h);
  try {
    const gone = { ...card("auth-api"), id: "bbbbbbbbbbbb", task_key: "nosuch" };
    const ids: string[] = [];
    const run: InboxRunner = async (_h, args): Promise<RunResult> => {
      const req = args[args.indexOf("--request-id") + 1];
      ids.push(req);
      return {
        code: 0,
        stdout: recorded("note-sample.json").replace("austere-sample-3", req),
        stderr: "",
      };
    };
    await deliverAnswer(h, gone, ANSWER, { db, send: fmSend(h).run, run });
    // A crewmate card's reply lands in between, so the retry's note would open with another line.
    recordSent(db, {
      ref: card("auth-api").id,
      home: h,
      text: "x",
      at: Date.now() - 2_000,
      crewmate: { record: null, requestId: "r", taken: false },
    });
    recordCrewmate(db, card("auth-api").id, h, "done it", Date.now() - 1_000);
    await deliverAnswer(h, gone, ANSWER, { db, send: fmSend(h).run, run });
    assert.equal(ids.length, 2);
    assert.equal(ids[0], ids[1]);
  } finally {
    db.close();
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("fm-send's resolved line does not turn the answered card's title into the answer text", async () => {
  const h = home();
  const db = await openDatabase(":memory:");
  try {
    applyRecord(
      db,
      h,
      LEDGER("auth-api", "needs-decision", "tokens", "needs-decision: JWT or opaque tokens?"),
    );
    applyRecord(
      db,
      h,
      LEDGER(
        "auth-api",
        "resolved",
        "tokens",
        'answered: The captain answered on your card "JWT or opaque tokens?": JWT',
      ),
    );
    const c = db
      .prepare("SELECT * FROM cards WHERE task_key = 'auth-api'")
      .get() as unknown as CardRow;
    assert.equal(c.state, "working");
    assert.equal(c.title, "auth-api is working on your answer");
    assert.equal(c.text, null);
  } finally {
    db.close();
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("a crewmate's own resolved line keeps its text and title", async () => {
  const h = home();
  const db = await openDatabase(":memory:");
  try {
    applyRecord(
      db,
      h,
      LEDGER("auth-api", "needs-decision", "tokens", "needs-decision: JWT or opaque tokens?"),
    );
    applyRecord(db, h, LEDGER("auth-api", "resolved", "tokens", "phase 1 done, moving to tests"));
    const c = db
      .prepare("SELECT * FROM cards WHERE task_key = 'auth-api'")
      .get() as unknown as CardRow;
    assert.equal(c.title, "phase 1 done, moving to tests");
    assert.equal(c.text, "phase 1 done, moving to tests");
  } finally {
    db.close();
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("migration 23 is additive: a schema 22 hub.db keeps its cards and thread, gains the columns, and opens again unchanged", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "austere-mig-"));
  const file = path.join(dir, "hub.db");
  try {
    const first = await openDatabase(file);
    first
      .prepare(
        "INSERT INTO cards (id, source, source_ref, task_key, kind, raised_by, title, state, created_at, updated_at) VALUES ('aaaaaaaaaaaa', 'firstmate', '/h', 't', 'decision', 'agent', 'Q', 'sent', 1, 1)",
      )
      .run();
    recordSent(first, { ref: "aaaaaaaaaaaa", home: "/h", text: "yes", at: 2 });
    // The schema 22 shape: the columns this migration adds are not there.
    for (const [table, column] of [
      ["cards", "decision_key"],
      ["card_messages", "recipient"],
      ["card_messages", "record"],
      ["card_messages", "fallback"],
      ["card_sources", "activity_cursor"],
    ])
      first.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    first.exec("PRAGMA user_version = 22");
    first.close();
    const db = await openDatabase(file);
    const has = (table: string, column: string): boolean =>
      db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .some((c) => c.name === column);
    for (const [table, column] of [
      ["cards", "decision_key"],
      ["card_messages", "recipient"],
      ["card_messages", "record"],
      ["card_messages", "fallback"],
      ["card_sources", "activity_cursor"],
    ])
      assert.ok(has(table, column), `${table}.${column}`);
    assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, SCHEMA_VERSION);
    assert.deepEqual(
      threadsOf(db, ["aaaaaaaaaaaa"])
        .get("aaaaaaaaaaaa")!
        .map((m) => [m.who, m.text, m.to]),
      [["you", "yes", undefined]],
    );
    db.close();
    (await openDatabase(file)).close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the Activity panel says who took an answer: the crewmate for one sent straight to it", async () => {
  const h = home();
  meta(h, "auth-api");
  const { db, card } = await setup(h);
  try {
    db.prepare("INSERT INTO card_sources (home, kind, added_at) VALUES (?, 'firstmate', 1)").run(h);
    const c = card("auth-api");
    const d = await deliverAnswer(h, c, ANSWER, { db, send: fmSend(h).run });
    recordSent(db, {
      ref: c.id,
      home: h,
      text: d.text,
      at: 1_000_000,
      crewmate: { ...d.crewmate!, taken: true },
    });
    const lines = readActivity(db).lines.filter((l) => l.kind === "answer" || l.kind === "taken");
    assert.deepEqual(
      lines.map((l) => l.text),
      ["You answered: JWT", "The crewmate took your answer"],
    );
  } finally {
    db.close();
    fs.rmSync(h, { recursive: true, force: true });
  }
});
