// Draft cards (`card post --draft`, `card patch`): pending names, merging, the refused answer, the patch that
// finishes a card, and firstmate task cards.
// Source: the task "Cards that fill in section by section while the agent writes" (realtime cards plan, part
// card-drafts).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { openDatabase } from "../src/cli/hub.ts";
import { getCard, markDone, saveAnswer } from "../src/cli/cards.ts";
import type { Card } from "../src/cli/cards.ts";
import { addSource, applyRecord, postToTask } from "../src/cli/firstmate.ts";
import { waitForHealth } from "./health.ts";
import { freePort } from "./port.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOME = path.join(ROOT, "test", "fixtures", "firstmate", "home");
const PICTURE = path.join(ROOT, "docs", "social-preview.png");
const made: string[] = [];

function tmp(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-drafts-")));
  made.push(dir);
  return dir;
}

after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function envFor(state: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    AUSTERE_AXI_STATE_DIR: state,
    AUSTERE_AXI_NO_TAILSCALE: "1",
    OPENUI_TELEMETRY_DISABLED: "1",
  };
  delete env.FM_HOME;
  delete env.FM_TASK_ID;
  return env;
}

function cli(state: string, args: string[], input?: string) {
  const r = spawnSync(process.execPath, ["src/cli/main.ts", "card", ...args], {
    cwd: ROOT,
    env: envFor(state),
    input,
    encoding: "utf8",
  });
  return { status: r.status, out: r.stdout };
}

async function read(state: string, id: string): Promise<Card> {
  const db = await openDatabase(path.join(state, "hub.db"));
  try {
    return getCard(db, id)!;
  } finally {
    db.close();
  }
}

const SKELETON = "root = Stack([why, plan])\n";
const WHY = 'why = TextContent("The export ships behind a setting.")\n';
const PLAN = 'plan = TextContent("One pull request.")\n';

const idOf = (out: string): string => /^id: "?([a-f0-9]{12})"?$/m.exec(out)![1];

test("a draft names unwritten sections, patches merge them, and the last one lands it as new", async () => {
  const state = tmp();
  // prettier-ignore
  const post = cli(state, ["post", "--draft", "--title", "Plan: export", "--project", "shop", "--task", "csv", "--action", "Approve", "--body", "-"], SKELETON);
  assert.equal(post.status, 0, post.out);
  assert.match(post.out, /check: ok so far/);
  assert.match(post.out, /pending: why, plan/);
  assert.match(post.out, /next: .*Patch `why` next/);
  const id = idOf(post.out);
  let card = await read(state, id);
  assert.deepEqual(card.draft?.pending, ["why", "plan"]);
  assert.equal(card.group, "Quiet", "a new card being written waits for nothing");

  const first = cli(state, ["patch", "--project", "shop", "--task", "csv", "--body", "-"], WHY);
  assert.equal(first.status, 0, first.out);
  assert.match(first.out, /pending: plan/);
  card = await read(state, id);
  assert.match(card.body, /why = TextContent\("The export ships behind a setting\."\)/);
  assert.deepEqual(card.draft?.pending, ["plan"]);
  assert.equal(card.group, "Quiet");

  const db = await openDatabase(path.join(state, "hub.db"));
  assert.equal(
    saveAnswer(db, id, { action: "Approve", values: null, reply: null, notes: [] }),
    false,
  );
  db.close();
  assert.equal(cli(state, ["answer", id]).out.includes("answer: none yet"), true);

  const before = card.updated_at;
  const last = cli(state, ["patch", id, "--body", "-"], PLAN);
  assert.equal(last.status, 0, last.out);
  assert.doesNotMatch(last.out, /pending:/);
  assert.match(last.out, /card answer/);
  card = await read(state, id);
  assert.equal(card.draft, undefined);
  assert.equal(card.group, "Waiting on you");
  assert.equal(card.answer, null);
  assert.ok(card.updated_at > before);
  assert.ok(card.seen_at == null || card.seen_at < card.updated_at, "it shows as new");
  assert.equal(card.revisions, undefined, "one version, not one per patch");
});

test("a patch with errors or over 64 KB is refused and leaves the card as it was", async () => {
  const state = tmp();
  const id = idOf(cli(state, ["post", "--draft", "--title", "T", "--body", "-"], SKELETON).out);
  const was = await read(state, id);

  const bad = cli(state, ["patch", id, "--body", "-"], "why = NoSuchThing()\n");
  assert.equal(bad.status, 1);
  assert.match(bad.out, /the card was not changed/);
  const big = cli(
    state,
    ["patch", id, "--body", "-"],
    `why = TextContent("${"x".repeat(65 * 1024)}")\n`,
  );
  assert.equal(big.status, 1);
  assert.match(big.out, /over 64 KB/);
  const unnamed = cli(state, ["patch", id, "--body", "-"], 'why = Image("A page", "nope.png")\n');
  assert.equal(unnamed.status, 1);
  assert.match(unnamed.out, /no --picture gave/);
  assert.deepEqual(await read(state, id), was);

  // Without --draft, unwritten names are errors, as before.
  assert.equal(cli(state, ["post", "--title", "T", "--body", "-"], SKELETON).status, 1);
});

test("a picture goes with the patch that names it, and stays through later patches", async () => {
  const state = tmp();
  const id = idOf(cli(state, ["post", "--draft", "--title", "T", "--body", "-"], SKELETON).out);
  // prettier-ignore
  const one = cli(state, ["patch", id, "--picture", PICTURE, "--body", "-"], 'why = Image("The page", "social-preview.png")\n');
  assert.equal(one.status, 0, one.out);
  const two = cli(state, ["patch", id, "--body", "-"], PLAN);
  assert.equal(two.status, 0, two.out);
  assert.match((await read(state, id)).pictures!, /^social-preview\.png:\d+$/);
});

test("drafting a waiting card again keeps its group and adds one version", async () => {
  const state = tmp();
  const post = (args: string[], body: string) =>
    // prettier-ignore
    cli(state, ["post", "--title", "Ship it?", "--task", "k", "--action", "Ship", ...args, "--body", "-"], body);
  const id = idOf(post([], `${SKELETON}${WHY}${PLAN}`).out);
  assert.equal((await read(state, id)).group, "Waiting on you");
  assert.equal(post(["--draft"], SKELETON).status, 0);
  let card = await read(state, id);
  assert.equal(card.group, "Waiting on you");
  assert.deepEqual(card.draft?.pending, ["why", "plan"]);
  assert.equal(cli(state, ["patch", id, "--body", "-"], WHY).status, 0);
  assert.equal(cli(state, ["patch", id, "--body", "-"], 'plan = TextContent("Two.")\n').status, 0);
  card = await read(state, id);
  assert.equal(card.draft, undefined);
  assert.deepEqual(
    card.revisions?.map((r) => r.rev),
    [2],
  );
});

test("Done puts a draft away, and the half-written card takes no answer", async () => {
  const state = tmp();
  const id = idOf(cli(state, ["post", "--draft", "--title", "T", "--body", "-"], SKELETON).out);
  const db = await openDatabase(path.join(state, "hub.db"));
  markDone(db, id);
  const card = getCard(db, id)!;
  const taken = saveAnswer(db, id, { action: "Approve", values: null, reply: null, notes: [] });
  assert.equal(card.state, "done");
  assert.equal(card.group, "Quiet");
  assert.equal(taken, false);

  // The agent keeps writing: the card stays put away until it is whole, then comes back.
  cli(state, ["patch", id, "--body", "-"], 'why = TextContent("Because.")\n');
  assert.equal(getCard(db, id)!.state, "done");
  assert.equal(getCard(db, id)!.group, "Quiet");
  cli(state, ["patch", id, "--body", "-"], 'plan = TextContent("This way.")\n');
  assert.equal(getCard(db, id)!.state, "open");
  db.close();
});

test("a patch drops the picture its body stops naming, and keeps the ones still waiting for a section", async () => {
  const state = tmp();
  const shots = tmp();
  const shot = (name: string): string => {
    const file = path.join(shots, name);
    fs.copyFileSync(PICTURE, file);
    return file;
  };
  const eight = [1, 2, 3, 4, 5, 6, 7, 8].flatMap((n) => ["--picture", shot(`${n}.png`)]);
  const first = 'why = Image("Before", "1.png")\n';
  // prettier-ignore
  const post = cli(state, ["post", "--draft", "--title", "T", ...eight, "--body", "-"], `${SKELETON}${first}`);
  assert.equal(post.status, 0, post.out);
  const id = idOf(post.out);
  // prettier-ignore
  const retaken = cli(state, ["patch", id, "--picture", shot("9.png"), "--body", "-"], 'why = Image("After", "9.png")\n');
  assert.equal(retaken.status, 0, retaken.out);
  // Eight were the cap, so the ninth fits only because 1.png left; 2 to 8 wait for `plan`.
  const names = (await read(state, id)).pictures!.split(",").map((p) => p.split(":")[0]);
  assert.deepEqual(
    names.sort(),
    [2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}.png`),
  );
});

test("a firstmate task's card takes drafts and patches, and the ledger keeps its kind and state", async () => {
  const state = tmp();
  const home = path.join(tmp(), "fm");
  fs.cpSync(HOME, home, { recursive: true });
  const db = await openDatabase(path.join(state, "hub.db"));
  addSource(db, home);
  applyRecord(db, home, {
    event: "task.status",
    task: "draft-task",
    state: "working",
    ts: 1_700_000_000,
  });
  db.close();

  // prettier-ignore
  const post = cli(state, ["post", "--draft", "--task", "draft-task", "--firstmate", home, "--title", "Which one?", "--action", "A", "--body", "-"], SKELETON);
  assert.equal(post.status, 0, post.out);
  assert.match(post.out, /pending: why, plan/);
  const id = idOf(post.out);
  const patch = cli(
    state,
    ["patch", "--task", "draft-task", "--firstmate", home, "--body", "-"],
    WHY,
  );
  assert.equal(patch.status, 0, patch.out);
  let card = await read(state, id);
  assert.equal(card.state, "working", "the ledger's state");
  assert.deepEqual(card.draft?.pending, ["plan"]);

  const later = await openDatabase(path.join(state, "hub.db"));
  // A worker that fails while writing leaves no half a card: the ledger's buttons answer.
  postToTask(later, home, "failing-task", {
    title: "T",
    text: null,
    url: null,
    body: SKELETON,
    actions: [{ label: "A" }],
    plan: false,
    pending: ["why", "plan"],
  });
  // The crewmate's post made this card: no status line came first.
  const fresh = later.prepare("SELECT draft FROM cards WHERE task_key = 'failing-task'").get() as {
    draft: string | null;
  };
  assert.match(fresh.draft ?? "", /"pending":\["why","plan"\]/);
  applyRecord(later, home, {
    event: "task.status",
    task: "failing-task",
    state: "failed",
    ts: 4_000_000_000,
  });
  const failed = later.prepare("SELECT id FROM cards WHERE task_key = 'failing-task'").get() as {
    id: string;
  };
  card = getCard(later, failed.id)!;
  assert.equal(card.draft, undefined);
  assert.equal(card.group, "Stopped on you");
  assert.equal(
    saveAnswer(later, card.id, { action: "Nudge it", values: null, reply: null, notes: [] }),
    true,
  );
  applyRecord(later, home, {
    event: "task.status",
    task: "draft-task",
    state: "done",
    ts: 4_000_000_000,
  });
  card = getCard(later, id)!;
  assert.equal(card.draft, undefined, "a task that ended drops the half-written body");
  // The same body posted again without --draft is not a draft.
  postToTask(later, home, "draft-task", {
    title: "T",
    text: null,
    url: null,
    body: SKELETON,
    actions: [],
    plan: false,
    pending: ["why"],
  });
  assert.deepEqual(getCard(later, id)!.draft?.pending, ["why"]);
  postToTask(later, home, "draft-task", {
    title: "T",
    text: null,
    url: null,
    body: SKELETON,
    actions: [],
    plan: false,
  });
  assert.equal(getCard(later, id)!.draft, undefined);
  later.close();
});

test("the hub refuses an answer until the card is written, and card answer --wait then returns it", async () => {
  const state = tmp();
  const port = await freePort();
  const env = { ...envFor(state), AUSTERE_AXI_PORT: String(port) };
  const server = spawn(process.execPath, ["src/cli/main.ts", "server", "--port", String(port)], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  try {
    await waitForHealth(port, server);
    const id = idOf(
      cli(state, ["post", "--draft", "--title", "T", "--action", "Ship", "--body", "-"], SKELETON)
        .out,
    );
    const login = spawnSync(process.execPath, ["src/cli/main.ts", "login"], {
      cwd: ROOT,
      env: { ...env, AUSTERE_AXI_NO_OPEN: "1" },
      encoding: "utf8",
    });
    const code = /login=([\w-]+)/.exec(login.stdout)![1];
    const signIn = await fetch(`http://127.0.0.1:${port}/?login=${code}`, { redirect: "manual" });
    const cookie = signIn.headers.getSetCookie()[0].split(";")[0];
    const send = async () => {
      const version = (await read(state, id)).updated_at;
      const r = await fetch(`http://127.0.0.1:${port}/hub/api/cards/answers`, {
        method: "POST",
        headers: { cookie, origin: `http://127.0.0.1:${port}`, "content-type": "application/json" },
        body: JSON.stringify({ answers: [{ id, version, answer: { action: "Ship", notes: [] } }] }),
      });
      return ((await r.json()) as { results: { sent: boolean; error?: string }[] }).results[0];
    };
    assert.deepEqual(await send(), { id, sent: false, error: "the card is still being written" });

    const waiting = spawn(
      process.execPath,
      ["src/cli/main.ts", "card", "answer", id, "--wait", "30s"],
      {
        cwd: ROOT,
        env,
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    let out = "";
    waiting.stdout.on("data", (d: Buffer) => (out += String(d)));
    const done = new Promise((r) => waiting.once("close", r));
    assert.equal(cli(state, ["patch", id, "--body", "-"], `${WHY}${PLAN}`).status, 0);
    assert.equal((await send()).sent, true);
    await done;
    assert.match(out, /action: Ship/);
  } finally {
    const exited = new Promise((r) => server.once("exit", r));
    server.kill();
    await exited;
  }
});
