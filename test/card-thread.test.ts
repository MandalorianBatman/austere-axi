// A card's thread: the owner's answers go to the Mothership through fm-inbox.sh, what it took and replied is read back
// in the card pass. The fixture home's fm-inbox.sh replays outputs recorded from firstmate's real script
// (test/fixtures/firstmate/home/recorded); the real script itself is proved in a scratch home by the task's validation.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type * as sqlite from "node:sqlite";
import { getCard, listCards, markSeen, postCard, saveAnswer } from "../src/cli/cards.ts";
import { CHAT_REF, recordSent, syncInbox } from "../src/cli/card-thread.ts";
import { readChat, sendChat } from "../src/cli/chat.ts";
import { deliverAnswer } from "../src/cli/firstmate.ts";
import { mateState, runInbox } from "../src/cli/firstmate-inbox.ts";
import { addSource } from "../src/cli/firstmate.ts";
import { openDatabase } from "../src/cli/hub.ts";

const FIXTURE = path.join(import.meta.dirname, "fixtures", "firstmate", "home");
const RECORDED = path.join(FIXTURE, "recorded");
const posix = { skip: process.platform === "win32" && "firstmate's scripts are POSIX shell" };

function home(): string {
  const dir = path.join(
    fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-thread-"))),
    "fm",
  );
  fs.cpSync(FIXTURE, dir, { recursive: true });
  return dir;
}
const recorded = (name: string): string => fs.readFileSync(path.join(RECORDED, name), "utf8");
/** What the stub's receipts answer next: a recorded output, with the request id of a card's answer where asked. */
function receipts(h: string, name: string, requestId?: string): void {
  fs.mkdirSync(path.join(h, "state"), { recursive: true });
  fs.writeFileSync(
    path.join(h, "state", "receipts.json"),
    requestId ? recorded(name).replaceAll("austere-chat-abc12345", requestId) : recorded(name),
  );
}
const NOTE = { id: "1797363954-VAHDQM", requestId: "austere-chat-abc12345" };

function card(db: sqlite.DatabaseSync, h: string): string {
  const { id } = postCard(
    db,
    { title: "Pick a db", project: "p", task: "t-1", actions: [{ label: "Postgres" }] },
    100,
  );
  db.prepare(
    "UPDATE cards SET source = 'firstmate', source_ref = ?, state = 'sent' WHERE id = ?",
  ).run(h, id);
  return id;
}

test(
  "an answer to a card goes in as one inbox note with its words on stdin; exit 3 is saved but not woken, a refusal keeps the draft",
  posix,
  async () => {
    const h = home();
    const c = {
      id: "aaaaaaaaaaaa",
      // A stuck task is the first mate's to answer; a crewmate's own card goes straight to the crewmate.
      kind: "attention" as const,
      raised_by: "app" as const,
      stopped: 1,
      state: "open" as const,
      task_key: "t-1",
      title: "Pick a db",
      updated_at: 7,
    };
    const answer = {
      action: "Postgres",
      values: null,
      reply: "Fast enough, and we know it.",
      notes: [],
    };
    const sent = await deliverAnswer(h, c, answer);
    assert.deepEqual(
      sent.note && { announced: sent.note.announced, acknowledged: sent.note.acknowledged },
      {
        announced: true,
        acknowledged: false,
      },
    );
    const log = fs.readFileSync(path.join(h, "state", "answers.log"), "utf8");
    assert.match(
      log,
      /^fm-inbox\.sh note --request-id austere-aaaaaaaaaaaa-7-[a-f0-9]{12} --json -\n/,
    );
    assert.match(
      log,
      /\nPostgres\nFast enough, and we know it\.\n\nTo answer the captain on this card, run `bin\/fm-inbox\.sh reply <this note's id> -`/,
    );
    assert.ok(!/ -- /.test(log), "the words are not on the command line");

    fs.writeFileSync(path.join(h, "UNWOKEN"), "");
    const unwoken = await deliverAnswer(h, { ...c, updated_at: 8 }, answer);
    assert.equal(unwoken.note?.announced, false, "exit 3: saved, the Mothership not woken");

    fs.writeFileSync(path.join(h, "FAIL_NOTE"), "");
    await assert.rejects(
      deliverAnswer(h, { ...c, updated_at: 9 }, answer),
      /fm-inbox\.sh note exited 1: .*empty note/,
    );
  },
);

test(
  "the card pass: a note in handled is taken, its reply joins the thread (matched by note id), an unwoken note is announced, and a quiet pass writes nothing",
  posix,
  async () => {
    const h = home();
    const db = await openDatabase(":memory:");
    try {
      addSource(db, h, 1);
      const id = card(db, h);
      const sent = await deliverAnswer(
        h,
        {
          id,
          kind: "attention",
          raised_by: "app",
          stopped: 1,
          state: "open" as const,
          task_key: "t-1",
          title: "Pick a db",
          updated_at: 100,
        },
        { action: "Postgres", values: null, reply: null, notes: [] },
      );
      fs.writeFileSync(path.join(h, "UNWOKEN"), "");
      saveAnswer(
        db,
        id,
        { action: "Postgres", values: null, reply: null, notes: [], via: "fm-inbox.sh note" },
        200,
      );
      // The unwoken one is the second answer's note: sent while the home cannot wake the Mothership.
      const second = await deliverAnswer(
        h,
        {
          id,
          kind: "attention",
          raised_by: "app",
          stopped: 1,
          state: "open" as const,
          task_key: "t-1",
          title: "Pick a db",
          updated_at: 200,
        },
        { action: null, values: null, reply: "And SQLite for tests", notes: [] },
      );
      recordSent(db, { ref: id, home: h, text: "Postgres", at: 200, note: sent.note });
      recordSent(db, {
        ref: id,
        home: h,
        text: "And SQLite for tests",
        at: 210,
        note: second.note,
      });
      assert.equal(second.note?.announced, false);
      const updated = getCard(db, id)!.updated_at;
      assert.deepEqual(
        getCard(db, id)!.thread.map((m) => [m.who, m.announced, m.taken_at]),
        [
          ["you", true, null],
          ["you", false, null],
        ],
      );
      assert.equal(getCard(db, id)!.answers_next, "firstmate");

      // Both notes are pending in the inbox, as the real script listed a fresh one.
      const pend = JSON.parse(recorded("receipts-pending.json"));
      const base = pend.pending[0];
      pend.pending = [sent.note!, second.note!].map((n) => ({
        ...base,
        id: n.id,
        request_id: n.requestId,
      }));
      fs.writeFileSync(path.join(h, "state", "receipts.json"), JSON.stringify(pend));
      // Still unwoken: announce is tried and refused (exit 3); the note stays unannounced.
      await syncInbox(db, h);
      assert.equal(getCard(db, id)!.thread[1].announced, false);
      // The Mothership can be woken now.
      fs.rmSync(path.join(h, "UNWOKEN"));
      const t = Date.now();
      assert.equal((await syncInbox(db, h, undefined, t)).changed >= 1, true);
      assert.deepEqual(
        getCard(db, id)!.thread.map((m) => [m.announced]),
        [[true], [true]],
        "the unwoken note was announced",
      );

      // The recorded receipts: the first note's id handled (taken), with a reply.
      const sentId = sent.note!.id;
      fs.writeFileSync(
        path.join(h, "state", "receipts.json"),
        recorded("receipts-reply.json")
          .replaceAll(NOTE.id, sentId)
          .replaceAll(NOTE.requestId, sent.note!.requestId),
      );
      const r = await syncInbox(db, h, undefined, t + 1000);
      assert.ok(r.changed >= 3, "two notes taken, and the reply");
      // The second note is in neither list: gone from the whole pending list, so taken too.
      assert.deepEqual(
        getCard(db, id)!.thread.map((m) => [m.who, m.text, m.taken_at ?? null]),
        [
          ["you", "Postgres", t + 1000],
          ["you", "And SQLite for tests", t + 1000],
          ["firstmate", "Dispatched; answer is **in**.", null],
        ],
      );
      const after = getCard(db, id)!;
      assert.equal(after.updated_at, updated, "a reply does not change updated_at");
      assert.equal(after.group, "Sent", "and never moves the card");
      assert.equal(after.unread_reply, true);
      assert.equal(after.answers_next, null, "the last word is the Mothership's");
      assert.equal(
        (
          db.prepare("SELECT reply_cursor FROM card_sources WHERE home = ?").get(h) as {
            reply_cursor: string;
          }
        ).reply_cursor,
        "000000000001",
      );

      // The same receipts again: a quiet pass writes nothing.
      assert.equal((await syncInbox(db, h, undefined, t + 2000)).changed, 0);
      const quiet = db.prepare("SELECT total_changes() AS n").get() as { n: number };
      await syncInbox(db, h, undefined, t + 3000);
      assert.equal((db.prepare("SELECT total_changes() AS n").get() as { n: number }).n, quiet.n);

      // Seen with the reply: the dot goes, the card stays where it was.
      assert.equal(markSeen(db, [id], t + 4000), 1);
      assert.equal(getCard(db, id)!.unread_reply, false);
    } finally {
      db.close();
    }
  },
);

test(
  "a reply with no recorded note matches by its request id prefix; one for something else is left alone; a note gone from the pending list is taken",
  posix,
  async () => {
    const h = home();
    const db = await openDatabase(":memory:");
    try {
      addSource(db, h, 1);
      const id = card(db, h);
      // The reply is the recorded one, for a note this hub never recorded but sent with a card's request id.
      receipts(h, "receipts-reply.json", `austere-${id}-100-abcdefabcdef`);
      await syncInbox(db, h);
      assert.deepEqual(
        getCard(db, id)!.thread.map((m) => `${m.who}: ${m.text}`),
        ["firstmate: Dispatched; answer is **in**."],
      );
      // An unrelated note's reply (not austere's) never lands anywhere.
      const other = card(db, h + "-other");
      db.prepare("DELETE FROM card_messages").run();
      receipts(h, "receipts-reply.json", "some-other-tool-1");
      db.prepare("UPDATE card_sources SET reply_cursor = NULL WHERE home = ?").run(h);
      await syncInbox(db, h);
      assert.equal(db.prepare("SELECT count(*) AS n FROM card_messages").get()?.n, 0);
      assert.equal(getCard(db, other)!.thread.length, 0);
      // Gone from the (whole) pending list is taken too: pending first, then nothing.
      recordSent(db, {
        ref: id,
        home: h,
        text: "Postgres",
        at: 1,
        note: { id: NOTE.id, requestId: `austere-${id}-1-x`, announced: true, acknowledged: false },
      });
      receipts(h, "receipts-pending.json");
      await syncInbox(db, h, undefined, 5);
      assert.equal(getCard(db, id)!.thread[0].taken_at, null, "still pending");
      fs.writeFileSync(path.join(h, "state", "receipts.json"), recorded("receipts-empty.json"));
      await syncInbox(db, h, undefined, 6);
      assert.equal(getCard(db, id)!.thread[0].taken_at, 6, "gone from pending");
    } finally {
      db.close();
    }
  },
);

test("ready: what the Mothership's session is, read from the recorded output", () => {
  const ready = JSON.parse(recorded("ready-sample.json"));
  assert.equal(mateState(ready), "offline", "a free lock cannot receive");
  assert.equal(mateState({ ...ready, can_receive: true }), "ready");
  assert.equal(mateState({ ...ready, can_receive: true, posture: { state: "away" } }), "away");
  assert.equal(mateState({ ...ready, can_receive: "unknown" }), "unknown");
  assert.equal(mateState(null), "unknown");
});

test(
  "the Mothership view: a hub-sent turn shows taken, the Mothership's reply is a turn, and a free session lock leaves no working line",
  posix,
  async () => {
    const h = home();
    const db = await openDatabase(":memory:");
    try {
      addSource(db, h, 1);
      await sendChat(db, h, "m-0001-abcd", "Drop it and start over.", 1000);
      const turns = () => readChat(db, h, 2000).turns.filter((t) => t.via);
      assert.deepEqual(
        turns().map((t) => [t.via, t.taken_at]),
        [["hub", null]],
      );
      // Receipts as the real script printed them: the note handled, with the Mothership's reply.
      fs.writeFileSync(
        path.join(h, "state", "receipts.json"),
        recorded("receipts-reply.json")
          .replaceAll(NOTE.id, "1797362916-stub1")
          .replaceAll(NOTE.requestId, "austere-chat-m-0001-abcd"),
      );
      fs.writeFileSync(path.join(h, "state", "ready.json"), recorded("ready-sample.json"));
      await syncInbox(db, h, undefined, 1500);
      const t = turns();
      assert.deepEqual(
        t.map((x) => [x.who, x.via, x.taken_at ?? null]),
        [
          ["you", "hub", 1500],
          ["mate", "reply", null],
        ],
      );
      const chat = readChat(db, h, 2000);
      assert.equal(chat.mate, "offline");
      assert.equal(chat.working, null, "the recorded ready: the session lock is free");
      assert.equal(CHAT_REF, "chat");
    } finally {
      db.close();
    }
  },
);

test(
  "card reply: the crewmate that wrote the card speaks in its thread, which never moves the card",
  posix,
  async () => {
    const h = home();
    const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-thread-state-"));
    const env = { ...process.env, AUSTERE_AXI_STATE_DIR: state, FM_HOME: h, FM_TASK_ID: "t-1" };
    const run = (...args: string[]) =>
      spawnSync(process.execPath, ["src/cli/main.ts", "card", ...args], {
        env,
        encoding: "utf8",
        input: "Going with Postgres, as you said.\n",
      });
    assert.equal(run("firstmate", h).status, 0);
    const posted = run(
      "post",
      "--task",
      "t-1",
      "--title",
      "Pick a db",
      "--action",
      "Postgres",
      "--firstmate",
      h,
    );
    assert.equal(posted.status, 0);
    // The task's own crewmate ends its turn: the answer reaches its steering inbox, so waiting too would give it twice.
    assert.match(posted.stdout, /end your turn/);
    assert.doesNotMatch(posted.stdout, /--wait/);
    const r = run("reply", "--task", "t-1", "--body", "-");
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /steering inbox/);
    assert.doesNotMatch(r.stdout, /--wait/);
    const miss = run("reply", "--task", "nope", "--body", "-");
    assert.notEqual(miss.status, 0);
    const db = await openDatabase(path.join(state, "hub.db"));
    try {
      const c = listCards(db).find((x) => x.task_key === "t-1" && x.title === "Pick a db")!;
      assert.deepEqual(
        c.thread.map((m) => `${m.who}: ${m.text}`),
        ["crewmate: Going with Postgres, as you said."],
      );
      assert.equal(c.unread_reply, true);
      assert.equal(c.answers_next, null);
    } finally {
      db.close();
    }
  },
);

test(
  "review fixes: a note recorded while receipts runs is not judged gone; a captain hold waits for nobody; only a sent card waits",
  posix,
  async () => {
    const h = home();
    const db = await openDatabase(":memory:");
    try {
      addSource(db, h, 1);
      const id = card(db, h);
      recordSent(db, {
        ref: id,
        home: h,
        text: "first",
        at: 10,
        note: { id: "n-1", requestId: "austere-x-1", announced: true, acknowledged: false },
      });
      // A second answer is saved while `receipts` is being read: its answer cannot list it, and it must not read as taken.
      receipts(h, "receipts-pending.json");
      const racing: typeof runInbox = async (home, args, stdin) => {
        const r = await runInbox(home, args, stdin);
        if (args[0] === "receipts")
          recordSent(db, {
            ref: id,
            home: h,
            text: "second",
            at: 20,
            note: { id: "n-2", requestId: "austere-x-2", announced: true, acknowledged: false },
          });
        return r;
      };
      await syncInbox(db, h, racing, 30);
      assert.deepEqual(
        getCard(db, id)!.thread.map((m) => [m.text, m.taken_at]),
        [
          ["first", 30],
          ["second", null],
        ],
        "the first note is gone from pending; the second was not there to be listed",
      );
      assert.equal(getCard(db, id)!.answers_next, "firstmate");

      // A captain hold goes back through fm-captain-hold.sh: no note, so nothing is waited for.
      const { id: held } = postCard(
        db,
        { title: "Hold", project: "p", task: "t-2", actions: [{ label: "Stay" }] },
        100,
      );
      db.prepare(
        "UPDATE cards SET source = 'firstmate', source_ref = ?, state = 'sent' WHERE id = ?",
      ).run(h, held);
      recordSent(db, { ref: held, home: h, text: "Hold stays", at: 40, note: null });
      assert.equal(getCard(db, held)!.thread[0].announced, undefined);
      assert.equal(getCard(db, held)!.answers_next, null);

      // Only a Sent card waits: one that is open again (posted anew) does not.
      db.prepare("UPDATE cards SET state = 'open' WHERE id = ?").run(id);
      assert.equal(getCard(db, id)!.answers_next, null);
      db.prepare("UPDATE cards SET state = 'sent' WHERE id = ?").run(id);
      assert.equal(
        getCard(db, id)!.mate,
        "ready",
        "ready as the stub's default reading says, once the pass stored it",
      );
    } finally {
      db.close();
    }
  },
);
