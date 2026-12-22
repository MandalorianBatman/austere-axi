// The hub's chat process code against a stand-in for Claude Code (test/fake-claude.ts), so it runs wherever the tests
// do. Intent: words sent while a turn runs are the next turn and the chat keeps working; Stop ends a turn and keeps the
// process; a chat the server stopped mid-turn starts again with its session resumed; a chat's process gets the environment
// of a run, its settings by path and no inherited session; a subchat starts from where its parent works and reports a
// failure; an unanswered permission card closes with its chat's process; characters split across writes arrive whole.
// test/hub-chats.test.ts runs the same code against the real Claude Code.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { postCard } from "../src/cli/cards.ts";
import { getHubChat, keepWords } from "../src/cli/hub-chats.ts";
import { ChatRunner } from "../src/cli/hub-chat-runner.ts";
import { openDatabase } from "../src/cli/hub.ts";

const WORK = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-chat-runner-")));
const STATE = path.join(WORK, "state");
const CONFIG = path.join(WORK, "claude-config");
const LOG = path.join(WORK, "claude.log");
const FAKE = path.join(import.meta.dirname, "fake-claude.ts");
let bin = "";
let db: DatabaseSync;
const runners: ChatRunner[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(
  what: string,
  fn: () => T | null | undefined | false,
  ms = 20_000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

const quote = (p: string) => p.replace(/'/g, `'\\''`);

before(async () => {
  fs.mkdirSync(STATE, { recursive: true });
  // The runner writes its files into the state folder of the process it runs in.
  process.env.AUSTERE_AXI_STATE_DIR = STATE;
  const shim = path.join(WORK, process.platform === "win32" ? "claude.cmd" : "claude");
  fs.writeFileSync(
    shim,
    process.platform === "win32"
      ? `@"${process.execPath}" "${FAKE}" %*\r\n`
      : `#!/bin/sh\nexec '${quote(process.execPath)}' '${quote(FAKE)}' "$@"\n`,
    { mode: 0o755 },
  );
  bin = shim;
  db = await openDatabase(path.join(STATE, "hub.db"));
});

after(async () => {
  await Promise.all(runners.map((r) => r.close()));
  db.close();
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

function runner(extra: Partial<ConstructorParameters<typeof ChatRunner>[0]> = {}): ChatRunner {
  const r = new ChatRunner({
    db,
    changed: () => {},
    bin,
    port: 4389,
    // A session of another Claude Code in the server's own environment must not reach the chat.
    env: {
      ...process.env,
      CLAUDE_CONFIG_DIR: CONFIG,
      CLAUDE_CODE_SESSION_ID: "someone-elses",
      CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "0",
      FAKE_CLAUDE_LOG: LOG,
    },
    ...extra,
  });
  runners.push(r);
  return r;
}

function repo(name: string): string {
  const dir = path.join(WORK, name);
  fs.mkdirSync(path.join(dir, "pkg"), { recursive: true });
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      {
        stdio: "pipe",
      },
    );
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "pkg", "a.txt"), "a\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  return fs.realpathSync.native(dir);
}

// The stand-ins append to the log while a test polls it, and a read can land part way through a line's write: only a line
// ended by its newline is whole. The text after the last newline is left for the next poll.
const logged = () =>
  fs.existsSync(LOG)
    ? fs
        .readFileSync(LOG, "utf8")
        .split("\n")
        .slice(0, -1)
        .map((l) => JSON.parse(l) as Record<string, any>)
    : [];
const starts = () =>
  logged()
    .filter((l) => l.start)
    .map((l) => l.start as Record<string, any>);
const state = (id: string) => getHubChat(db, id)?.state;

test("words sent while a turn runs are the next turn, and the chat works until both are answered", async () => {
  const r = runner();
  const folder = repo("queue");
  const chat = await r.create({ task: "SLOW first", folder, place: "folder" });
  await until("the first turn to run", () => state(chat.id) === "working");
  await r.send(chat.id, "SLOW second words");
  await until("the words sent to run after the turn", () =>
    logged().some(
      (l) => l.line?.priority === "later" && /second words/.test(JSON.stringify(l.line)),
    ),
  );
  const seen = new Set<string>();
  const end = Date.now() + 15_000;
  // The first answer ends the first turn: the second is still owed, so the chat must still be working then.
  while (Date.now() < end) {
    const answered = /Echo: SLOW second words/.test(recordText(chat));
    seen.add(`${state(chat.id)}:${answered ? "answered" : "owed"}`);
    if (answered && state(chat.id) === "idle") break;
    await sleep(10);
  }
  assert.ok(!seen.has("idle:owed"), [...seen].join(", "));
  assert.equal(state(chat.id), "idle");
  assert.equal(r.busy(), false);
});

test("words Claude Code folds into the running turn do not leave the chat working", async () => {
  const r = runner({
    env: {
      ...process.env,
      CLAUDE_CONFIG_DIR: CONFIG,
      FAKE_CLAUDE_LOG: LOG,
      FAKE_CLAUDE_ABSORB: "1",
    },
  });
  const chat = await r.create({ task: "SLOW first", folder: repo("absorb"), place: "folder" });
  await until("the first turn to run", () => state(chat.id) === "working");
  await r.send(chat.id, "folded in");
  await until("idle", () => state(chat.id) === "idle");
  assert.equal(r.busy(), false);
  assert.ok(logged().some((l) => l.absorbed === "folded in"));
});

function recordText(chat: { cwd: string; id: string }): string {
  const file = recordOf(chat.cwd, chat.id);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}

function recordOf(cwd: string, id: string): string {
  return path.join(CONFIG, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"), `${id}.jsonl`);
}

test("Stop ends the turn and the same process takes the next words", async () => {
  const r = runner();
  const chat = await r.create({ task: "HOLD this", folder: repo("stop"), place: "folder" });
  await until("the live text", () => r.liveOf(chat.id).text.includes("partial answer"));
  assert.match(r.liveOf(chat.id).thinking, /Considering HOLD this/);
  const before = starts().filter((s) => s.cwd === chat.cwd).length;
  const at = Date.now();
  r.stop(chat.id);
  await until("the turn to end", () => state(chat.id) === "idle");
  // Well inside the four seconds after which a turn is ended with its process.
  assert.ok(Date.now() - at < 2000, `${Date.now() - at} ms`);
  assert.equal(r.running(chat.id), true);
  // The owner asked for the stop: the aborted result it ends with is not a failure.
  assert.equal(getHubChat(db, chat.id)?.error, null);
  await r.send(chat.id, "after the stop");
  await until("the next words answered", () => /Echo: after the stop/.test(recordText(chat)));
  assert.equal(starts().filter((s) => s.cwd === chat.cwd).length, before, "one process throughout");
});

test("the process gets a run's environment, its settings by path, and no session of another Claude Code", async () => {
  const r = runner();
  const chat = await r.create({ task: "environment", folder: repo("env"), place: "folder" });
  const s = await until("the process", () => starts().find((x) => x.cwd === chat.cwd));
  assert.equal(s.env.CLAUDE_CODE_SESSION_ID, undefined);
  assert.equal(s.env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS, "1");
  assert.equal(s.env.AUSTERE_HUB_CHAT, chat.id);
  assert.equal(s.env.AUSTERE_AXI_STATE_DIR, STATE);
  assert.equal(s.env.AUSTERE_AXI_PORT, "4389");
  assert.equal(s.env.AUSTERE_AXI_RUN_ID, undefined);
  const pathKey = Object.keys(s.env).find((k) => k.toUpperCase() === "PATH") as string;
  assert.ok(
    fs.existsSync(path.join(s.env[pathKey].split(path.delimiter)[0], "austere-axi")),
    "the server's own CLI comes first on PATH",
  );
  const arg = (f: string) => s.args[s.args.indexOf(f) + 1] as string;
  for (const f of ["--mcp-config", "--settings"]) assert.ok(fs.statSync(arg(f)).isFile(), f);
  const hooks = JSON.parse(fs.readFileSync(arg("--settings"), "utf8")).hooks;
  assert.match(hooks.SessionStart[0].hooks[0].command, /AUSTERE_HUB_HOOK=1/);
});

test("a chat the server stopped mid-turn starts again with its session resumed", async () => {
  const first = runner();
  const chat = await first.create({
    task: "HOLD for the restart",
    folder: repo("cut"),
    place: "folder",
  });
  await until("the live text", () => first.liveOf(chat.id).text.includes("partial"));
  first.close();
  assert.equal(state(chat.id), "working", "a stop leaves the cut turn marked");
  const again = runner();
  again.resumeCut();
  await until("the resumed turn answered", () => /Echo: The hub restarted/.test(recordText(chat)));
  const resumed = starts()
    .filter((s) => s.cwd === chat.cwd)
    .at(-1) as Record<string, any>;
  assert.ok(resumed.args.includes("--resume"));
  await until("idle", () => state(chat.id) === "idle");
});

test("a restart after some words were saved tells the chat its turn was cut, then sends the unsaved words", async () => {
  const first = runner();
  const chat = await first.create({
    task: "HOLD for words",
    folder: repo("cut-words"),
    place: "folder",
  });
  await until("the live text", () => first.liveOf(chat.id).text.includes("partial"));
  first.close();
  // "saved" reached Claude Code's record before the stop; "unsaved" did not.
  const record = recordOf(chat.cwd, chat.id);
  const at = fs.statSync(record).size;
  fs.appendFileSync(
    record,
    `${JSON.stringify({ type: "user", message: { content: "saved words" } })}\n`,
  );
  db.prepare("DELETE FROM hub_chat_words WHERE chat = ?").run(chat.id);
  keepWords(db, chat.id, "saved words", at);
  keepWords(db, chat.id, "unsaved words", at);
  const mark = logged().length;
  runner().resumeCut();
  await until("both sent", () => /unsaved words/.test(JSON.stringify(logged().slice(mark))));
  const sent = logged()
    .slice(mark)
    .flatMap((l) => (l.line?.type === "user" ? [JSON.stringify(l.line)] : []));
  assert.match(sent[0], /The hub restarted/);
  assert.match(sent[1], /unsaved words/);
  assert.equal(sent.length, 2, "the saved words are not sent again");
});

test("Stop with words waiting leaves the next turn to run, even when it takes longer than the stop wait", async () => {
  const r = runner();
  const chat = await r.create({ task: "HOLD this", folder: repo("stop-wait"), place: "folder" });
  await until("the live text", () => r.liveOf(chat.id).text.includes("partial answer"));
  await r.send(chat.id, "LONG next words");
  postCard(db, {
    session: chat.id,
    title: "Claude wants to use Bash",
    kind: "decision",
    task: "permit-toolu_stop",
    text: "ls",
    actions: [{ label: "Allow once" }],
    priority: 1,
  });
  r.stop(chat.id);
  // The stopped turn's card closes at its result, while the waiting turn still runs.
  await until(
    "the card closed",
    () => !db.prepare("SELECT 1 FROM cards WHERE session = ? AND state = 'open'").get(chat.id),
  );
  assert.equal(state(chat.id), "working");
  // The next turn runs for six seconds, past the four after which a turn that ignores Stop is killed.
  await until(
    "the waiting words answered",
    () => /Echo: LONG next words/.test(recordText(chat)),
    30_000,
  );
  assert.equal(starts().filter((s) => s.cwd === chat.cwd).length, 1, "one process throughout");
  await until("idle", () => state(chat.id) === "idle");
  assert.equal(getHubChat(db, chat.id)?.error, null);
});

test("a stopped subchat reports back as finished, not failed", async () => {
  const r = runner();
  const parent = await r.create({ task: "parent", folder: repo("stop-sub"), place: "folder" });
  await until("the parent idle", () => state(parent.id) === "idle");
  const child = await r.subchat(parent.id, "HOLD this");
  await until("the live text", () => r.liveOf(child.id).text.includes("partial answer"));
  r.stop(child.id);
  const card = await until(
    "the report card",
    () =>
      db
        .prepare("SELECT title FROM cards WHERE session = ? AND task_key = ?")
        .get(parent.id, `subchat-${child.id}`) as { title: string } | undefined,
  );
  assert.match(card.title, /^Subchat finished/);
});

test("a subchat is cut from its parent's work, keeps the folder's place, and reports a failure", async () => {
  const r = runner();
  const folder = path.join(repo("sub"), "pkg");
  const parent = await r.create({ task: "parent", folder, place: "worktree" });
  assert.ok(parent.cwd.endsWith(`${path.sep}pkg`), parent.cwd);
  await until("the parent idle", () => state(parent.id) === "idle");
  const top = path.dirname(parent.cwd);
  fs.writeFileSync(path.join(top, "pkg", "parent-work.txt"), "committed by the parent\n");
  const git = (...a: string[]) =>
    execFileSync("git", ["-C", top, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], {
      stdio: "pipe",
    });
  git("add", "-A");
  git("commit", "-q", "-m", "parent work");
  const child = await r.subchat(parent.id, "CRASH now");
  assert.ok(
    fs.existsSync(path.join(child.cwd, "parent-work.txt")),
    "it holds what the parent committed",
  );
  assert.ok(child.cwd.endsWith(`${path.sep}pkg`));
  const card = await until(
    "the failure card",
    () =>
      db
        .prepare("SELECT title, text FROM cards WHERE session = ? AND task_key = ?")
        .get(parent.id, `subchat-${child.id}`) as { title: string; text: string } | undefined,
  );
  assert.match(card.title, /^Subchat failed/);
  assert.match(card.text, /exited with code 3/);
});

test("a character split across two writes arrives whole in a subchat's report", async () => {
  const r = runner();
  const parent = await r.create({ task: "parent", folder: repo("utf8"), place: "folder" });
  const child = await r.subchat(parent.id, "UNICODE please");
  const card = await until(
    "the report",
    () =>
      db
        .prepare("SELECT text FROM cards WHERE session = ? AND task_key = ?")
        .get(parent.id, `subchat-${child.id}`) as { text: string } | undefined,
  );
  assert.match(card.text, /caf\u00e9 \u2192 done/);
});

test("a permission card closes when its chat's process ends", async () => {
  const r = runner();
  const chat = await r.create({ task: "HOLD for a card", folder: repo("card"), place: "folder" });
  postCard(db, {
    session: chat.id,
    title: "Claude wants to use Bash",
    kind: "decision",
    task: "permit-toolu_1",
    text: "ls",
    actions: [{ label: "Allow once" }],
    priority: 1,
  });
  const open = () =>
    db.prepare("SELECT 1 FROM cards WHERE session = ? AND state = 'open'").get(chat.id);
  assert.ok(open());
  r.release(chat.id);
  assert.ok(!open());
});

test("words kept through a start that failed are sent first by the next words", async () => {
  const chat = await runner().create({
    task: "HOLD for failed start",
    folder: repo("failed-start"),
    place: "folder",
  });
  await until("working", () => state(chat.id) === "working");
  await runners.at(-1)!.close();
  db.prepare("DELETE FROM hub_chat_words WHERE chat = ?").run(chat.id);
  keepWords(db, chat.id, "words before the failure", 0);
  // No claude to start: the resumed chat fails, and its waiting words must stay.
  const noClaude = runner({ bin: undefined, env: { PATH: "" } });
  noClaude.resumeCut();
  await until("failed", () => state(chat.id) === "failed");
  assert.deepEqual(
    db
      .prepare("SELECT text FROM hub_chat_words WHERE chat = ?")
      .all(chat.id)
      .map((r) => r.text),
    ["words before the failure"],
  );
  // A retry that cannot start either leaves the held words in place.
  await assert.rejects(noClaude.send(chat.id, "lost try"));
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM hub_chat_words WHERE chat = ?").get(chat.id)!.n,
    1,
  );
  const mark = logged().length;
  await runner().send(chat.id, "next words");
  await until("both sent", () => /next words/.test(JSON.stringify(logged().slice(mark))));
  const sent = logged()
    .slice(mark)
    .flatMap((l) => (l.line?.type === "user" ? [JSON.stringify(l.line)] : []));
  assert.match(sent[0], /words before the failure/);
  assert.match(sent[1], /next words/);
});

test("close resolves only after the chat's process has ended", async () => {
  const r = runner();
  const chat = await r.create({
    task: "HOLD for close",
    folder: repo("close-wait"),
    place: "folder",
  });
  await until("the live text", () => r.liveOf(chat.id).text.includes("partial"));
  const pid = (r as unknown as { live: Map<string, { child: { pid: number } }> }).live.get(chat.id)!
    .child.pid;
  await r.close();
  assert.throws(() => process.kill(pid, 0), "the process is gone when close resolves");
});

test("close also waits for a process released a moment before it", async () => {
  const r = runner();
  const chat = await r.create({
    task: "HOLD for early release",
    folder: repo("close-released"),
    place: "folder",
  });
  await until("the live text", () => r.liveOf(chat.id).text.includes("partial"));
  const pid = (r as unknown as { live: Map<string, { child: { pid: number } }> }).live.get(chat.id)!
    .child.pid;
  r.release(chat.id);
  await r.close();
  assert.throws(() => process.kill(pid, 0), "a released process is gone when close resolves");
});
