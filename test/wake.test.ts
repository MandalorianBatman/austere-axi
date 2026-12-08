// Push delivery: the server's wake-poll and wake-ack routes, and the omp,
// Copilot and OpenCode extensions' client against a real server with a fake harness (idle or busy, and what it was sent).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { copilotWake } from "../src/harness/copilot.ts";
import type { CopilotEvent } from "../src/harness/copilot.ts";
import { ompWake } from "../src/harness/omp.ts";
import type { HostApi, HostContext } from "../src/harness/omp.ts";
import { opencodeWake } from "../src/harness/opencode.ts";
import { quote } from "../src/cli/paths.ts";
import { ownerHeaders } from "./owner.ts";
import { freePort } from "./port.ts";

const PORT = await freePort();
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-wake-state-"));
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "austere-wake-work-"));
const OWNER = ownerHeaders(STATE);
const ENV = { AUSTERE_AXI_STATE_DIR: STATE, AUSTERE_AXI_PORT: String(PORT) };
let server: ChildProcess | undefined;

interface Answer {
  status: string;
  claim?: string;
  prompt?: string;
  pages?: { file: string; notes: number; cursor: number }[];
  delivered?: number;
  name?: string;
  session?: { id: string };
  entries?: { status: string }[];
  error?: string;
}

function req(route: string, body: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const { promise, resolve, reject } = Promise.withResolvers<Answer>();
  const r = http.request(
    {
      host: "127.0.0.1",
      port: PORT,
      method: "POST",
      path: route,
      headers: { "content-type": "application/json", ...OWNER, ...headers },
    },
    (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve(JSON.parse(data) as Answer));
    },
  );
  r.on("error", reject);
  r.end(JSON.stringify(body));
  return promise;
}

const wakePoll = (id: string, client: string, timeoutMs = 0) =>
  req(`/api/sessions/omp:${id}/wake-poll`, { client, timeoutMs });
const wakeAck = (id: string, client: string, claim: string, outcome: string) =>
  req(`/api/sessions/omp:${id}/wake-ack`, { client, claim, outcome });

function page(name: string): string {
  const file = path.join(WORK, name);
  fs.writeFileSync(
    file,
    `<!doctype html><html><head><title>Plan</title></head><body><script type="text/openui">
root = Stack([intro])
intro = TextContent("hello")
</script></body></html>`,
  );
  return file;
}

/** `open` from an agent session: the session becomes the page's author. */
async function openAs(file: string, sessionId: string, harness = "omp"): Promise<string> {
  const r = await req("/api/open", { file, session: { harness, sessionId } });
  return r.session?.id ?? "";
}

/** The owner presses Send on the review page. */
const send = (id: string, text: string) =>
  req(
    `/s/${id}/send`,
    { items: [{ kind: "message", text }] },
    { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}` },
  );

async function until(what: string, ok: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!ok()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

before(async () => {
  server = spawn(process.execPath, ["src/cli/main.ts", "server", "--port", String(PORT)], {
    env: {
      ...process.env,
      AUSTERE_AXI_STATE_DIR: STATE,
      AUSTERE_AXI_NO_TAILSCALE: "1",
      OPENUI_TELEMETRY_DISABLED: "1",
    },
    stdio: "ignore",
  });
  for (let i = 0; i < 200; i++) {
    try {
      if ((await req("/api/health", {})).name === "austere-axi") return;
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("server did not start");
});

after(async () => {
  if (server && server.exitCode === null) {
    const child = server;
    const exited = new Promise((r) => child.once("exit", r));
    child.kill();
    await exited;
  }
  fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test("a session with no page role gets no_role at once", async () => {
  assert.equal((await wakePoll("no-page-session", "client-aaaa", 30_000)).status, "no_role");
});

test("the owner's note wakes one waiting client of the author session, once, with a pointer only", async () => {
  const file = page("plan.html");
  const id = await openAs(file, "author-1");
  assert.equal((await wakePoll("author-1", "client-aaaa")).status, "idle");

  // Two processes on one session wait; only one gets the claim.
  const a = wakePoll("author-1", "client-aaaa", 20_000);
  const b = wakePoll("author-1", "client-bbbb", 2_000);
  await new Promise((r) => setTimeout(r, 100));
  await send(id, "SECRET-NOTE-TEXT make it louder");
  const got = await a;
  assert.equal(got.status, "wake");
  assert.deepEqual(got.pages, [{ file, notes: 1, cursor: got.pages?.[0].cursor }]);
  assert.match(got.prompt ?? "", /austere-axi feedback/);
  assert.doesNotMatch(got.prompt ?? "", /SECRET-NOTE-TEXT/, "the prompt never carries note text");
  assert.equal((await b).status, "timeout", "the claim holds the page for one client");

  // Another session's ack changes nothing; the right one marks the note delivered.
  assert.equal((await wakeAck("other", "client-aaaa", got.claim ?? "", "delivered")).delivered, 0);
  assert.equal(
    (await wakeAck("author-1", "client-aaaa", got.claim ?? "", "delivered")).delivered,
    1,
  );
  assert.equal((await wakePoll("author-1", "client-bbbb")).status, "idle", "never twice");
});

test("note: one agent session's note wakes the page's session, signed with the sender; its own note never wakes itself", async () => {
  const file = page("api.html");
  const apiId = await openAs(file, "api-author");
  const waiting = wakePoll("api-author", "client-api1", 20_000);
  await new Promise((r) => setTimeout(r, 100));
  const sent = await req("/api/note", {
    file,
    text: "The client sends ids as strings now",
    session: { harness: "claude", sessionId: "0c5e7d1a-1111-4222-8333-444455556666" },
  });
  assert.equal((sent as { ok?: boolean }).ok, true, JSON.stringify(sent));
  const got = await waiting;
  assert.equal(got.status, "wake", "another session's note wakes the author");
  assert.equal(got.pages?.[0].file, file);
  const fb = await req("/api/feedback", { file, peek: true });
  const notes = (fb.entries ?? []) as { author?: string; status: string }[];
  assert.ok(
    notes.some((n) => n.author === "Agent (claude 556666)"),
    JSON.stringify(notes),
  );
  // The sender's session id stays on this machine: not in the author, not in what a page's viewers get.
  assert.doesNotMatch(JSON.stringify(fb), /0c5e7d1a/);
  assert.doesNotMatch(JSON.stringify(await snapshot(apiId)), /0c5e7d1a/);
  assert.equal(
    (await wakeAck("api-author", "client-api1", got.claim ?? "", "delivered")).delivered,
    1,
  );

  // The author sends a note on its own page: nobody else takes it, and it does not wake the author.
  const own = await req("/api/note", {
    file,
    text: "note to self",
    session: { harness: "omp", sessionId: "api-author" },
  });
  assert.equal((own as { ok?: boolean }).ok, true);
  assert.equal((await wakePoll("api-author", "client-api2", 1_000)).status, "timeout");
  assert.match(String((await req("/api/note", { file, text: "  " })).error), /empty/);
  // Without the sender, its own poll could take the note: refused.
  assert.match(String((await req("/api/note", { file, text: "x" })).error), /sending session/);

  // Another session whose id ends like the author's is still another session: its note wakes.
  const twin = page("twin.html");
  await openAs(twin, "target-123456");
  const twinWait = wakePoll("target-123456", "client-twin1", 20_000);
  await new Promise((r) => setTimeout(r, 100));
  const fromTwin = await req("/api/note", {
    file: twin,
    text: "from the other one",
    session: { harness: "omp", sessionId: "sender-123456" },
  });
  assert.equal((fromTwin as { ok?: boolean }).ok, true, JSON.stringify(fromTwin));
  const woke = await twinWait;
  assert.equal(woke.status, "wake", "same short id, different session: woken");
  await wakeAck("target-123456", "client-twin1", woke.claim ?? "", "delivered");
});

test("note: the sender's own checkout poll does not take its note; the page's session is woken", async () => {
  const repo = path.join(WORK, "checkout");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  const web = path.join(repo, "web.html");
  const api = path.join(repo, "api.html");
  for (const f of [web, api]) fs.copyFileSync(page("seed.html"), f);
  await openAs(web, "poller-a");
  await openAs(api, "owner-b");
  const poll = spawn(
    process.execPath,
    [path.resolve("src/cli/main.ts"), "poll", "--session", "omp:poller-a", "--timeout-ms", "4000"],
    { cwd: repo, env: { ...process.env, ...ENV, OPENUI_TELEMETRY_DISABLED: "1" } },
  );
  let out = "";
  poll.stdout.on("data", (c) => (out += c));
  const ended = new Promise<number | null>((r) => poll.once("exit", r));
  const b = wakePoll("owner-b", "client-b1", 20_000);
  await new Promise((r) => setTimeout(r, 1_000)); // the poll is waiting
  const sent = await req("/api/note", {
    file: api,
    text: "hand-off",
    session: { harness: "omp", sessionId: "poller-a" },
  });
  assert.equal((sent as { ok?: boolean }).ok, true, JSON.stringify(sent));
  const woke = await b;
  assert.equal(woke.status, "wake", "the page's session gets the note");
  assert.equal(woke.pages?.[0].file, api);
  await ended;
  assert.match(out, /timeout/, `the sender's poll only times out: ${out}`);
  assert.doesNotMatch(out, /hand-off|api\.html/);
  await wakeAck("owner-b", "client-b1", woke.claim ?? "", "delivered");
});

test("note: a checkout poll whose session sent the note passes the page to another session's project poll", async () => {
  const repo = path.join(WORK, "handoff");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  const web = path.join(repo, "web.html");
  const api = path.join(repo, "api.html");
  for (const f of [web, api]) fs.copyFileSync(page("seed2.html"), f);
  await openAs(web, "root-a");
  await openAs(api, "project-b");
  const env = { ...process.env, ...ENV, OPENUI_TELEMETRY_DISABLED: "1" };
  const listen = (...args: string[]) => {
    const child = spawn(
      process.execPath,
      [path.resolve("src/cli/main.ts"), "poll", ...args, "--timeout-ms", "6000"],
      { cwd: repo, env },
    );
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    return new Promise<string>((r) => child.once("exit", () => r(out)));
  };
  // A polls its checkout; B polls the whole project (the checkout's poll has precedence).
  const a = listen("--session", "omp:root-a");
  const b = listen("--session", "omp:project-b", "--project", repo);
  await new Promise((r) => setTimeout(r, 1_500)); // both polls are waiting
  const sent = await req("/api/note", {
    file: api,
    text: "over to you",
    session: { harness: "omp", sessionId: "root-a" },
  });
  assert.equal((sent as { ok?: boolean }).ok, true, JSON.stringify(sent));
  const got = await b;
  assert.match(got, /over to you/, `the project poll takes it: ${got}`);
  const own = await a;
  assert.doesNotMatch(own, /over to you/, `the sender's checkout poll does not: ${own}`);
});

test("note: a later note does not wake the sender past its own note; another session gets both, in order", async () => {
  const file = page("gap.html");
  const id = await openAs(file, "gap-b");
  await openAs(file, "gap-a");
  const sent = await req("/api/note", {
    file,
    text: "for b",
    session: { harness: "omp", sessionId: "gap-a" },
  });
  assert.equal((sent as { ok?: boolean }).ok, true, JSON.stringify(sent));
  await send(id, "from the owner");
  // A has a role on the page but its own note is unread there: the page is not A's to take.
  assert.notEqual((await wakePoll("gap-a", "client-gapa", 800)).status, "wake");
  const b = await wakePoll("gap-b", "client-gapb", 5_000);
  assert.equal(b.status, "wake", JSON.stringify(b));
  assert.equal(b.pages?.[0].notes, 2, "both notes, A's first");
  assert.equal((await wakeAck("gap-b", "client-gapb", b.claim ?? "", "delivered")).delivered, 1);
});

test("note at the CLI: signed with the short id, says who takes it, and refuses words with --note-file", () => {
  const file = page("cli-note.html");
  // No harness session in the environment (the one running the tests, say): only --session names one.
  const env: NodeJS.ProcessEnv = { ...process.env, ...ENV, OPENUI_TELEMETRY_DISABLED: "1" };
  for (const name of Object.keys(env))
    if (/^(PI|COPILOT_AGENT|OPENCODE|DSH|CLAUDE_CODE(_HOST)?)_SESSION_ID$/.test(name))
      delete env[name];
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [path.resolve("src/cli/main.ts"), "note", file, ...args], {
      env,
      encoding: "utf8",
    });
  const text = path.join(WORK, "note.txt");
  fs.writeFileSync(text, "from a file");
  const both = run("words too", "--note-file", text);
  assert.equal(both.status, 2, both.stdout + both.stderr);
  assert.match(both.stdout + both.stderr, /not both/);
  spawnSync(process.execPath, [path.resolve("src/cli/main.ts"), "open", file], {
    env: { ...process.env, ...ENV, OPENUI_TELEMETRY_DISABLED: "1" },
  });
  // With no session known, its own poll could not leave the note to others: refused.
  const anonymous = run("hello");
  assert.equal(anonymous.status, 2, anonymous.stdout + anonymous.stderr);
  assert.match(anonymous.stdout + anonymous.stderr, /needs the sending session/);
  // An isolated run's commands name no session, --session included.
  const isolated = spawnSync(
    process.execPath,
    [path.resolve("src/cli/main.ts"), "note", file, "hello", "--session", "claude:0c5e7d1a"],
    { env: { ...env, AUSTERE_AXI_RUN_ISOLATED: "1" }, encoding: "utf8" },
  );
  assert.equal(isolated.status, 2, isolated.stdout + isolated.stderr);
  assert.match(isolated.stdout + isolated.stderr, /needs the sending session/);
  const sent = run("hello", "--session", "claude:0c5e7d1a-1111-4222-8333-444455556666");
  assert.equal(sent.status, 0, sent.stdout + sent.stderr);
  assert.match(sent.stdout, /from: "?Agent \(claude 556666\)/);
  assert.match(sent.stdout, /Whoever takes this page's notes gets it/);
  assert.match(sent.stdout, /pass the same --session/);
  assert.doesNotMatch(sent.stdout, /registered|0c5e7d1a/);
});

test("a busy session releases its claim, and the note waits for the next idle poll", async () => {
  const file = page("busy.html");
  const id = await openAs(file, "author-2");
  await send(id, "one");
  const first = await wakePoll("author-2", "client-aaaa");
  assert.equal(first.status, "wake");
  assert.equal((await wakePoll("author-2", "client-bbbb")).status, "idle", "claimed");
  await wakeAck("author-2", "client-aaaa", first.claim ?? "", "released");
  const again = await wakePoll("author-2", "client-bbbb");
  assert.equal(again.status, "wake");
  await wakeAck("author-2", "client-bbbb", again.claim ?? "", "delivered");
});

test("a page an agent polls is the poll's: no wake", async () => {
  const file = page("polled.html");
  const id = await openAs(file, "author-3");
  const poll = req("/api/poll", { file, timeoutMs: 5_000 });
  await new Promise((r) => setTimeout(r, 100));
  await send(id, "for the poll");
  assert.equal((await poll).status, "feedback");
  assert.equal((await wakePoll("author-3", "client-aaaa")).status, "idle");
});

test("a dispatched run reads and closes only the notes it was started for; a note sent during it waits", async () => {
  // Its own checkout, so `feedback` with no file finds the project.
  const repo = path.join(WORK, "runs");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  const inRepo = (name: string) => {
    const f = path.join(repo, name);
    fs.copyFileSync(page(`seed-${name}`), f);
    return f;
  };
  const file = inRepo("run-range.html");
  const id = await openAs(file, "run-author");
  await send(id, "the note the run started for");
  const first = await req("/api/feedback", { file, peek: true });
  assert.equal(first.entries?.length, 1);
  // The run, as the dispatcher records it: its profile was chosen on the notes up to the first.
  const db = new DatabaseSync(path.join(STATE, "hub.db"));
  const seqTo = Number(
    (
      db.prepare("SELECT MAX(seq) AS n FROM notes WHERE artifact_id = ?").get(id) as {
        n: number;
      }
    ).n,
  );
  db.prepare(
    "INSERT INTO runs (id, kind, artifact_id, seq_from, seq_to, status, started_at) VALUES ('run-range', 'note', ?, ?, ?, 'running', ?)",
  ).run(id, seqTo, seqTo, Date.now());
  db.close();
  // A note comes in while the run starts (from a hosted page, say: the profile was not chosen on it).
  await send(id, "LATER-NOTE");
  const read = await req("/api/feedback", { file, run: "run-range" });
  assert.equal(read.entries?.length, 1, JSON.stringify(read));
  assert.doesNotMatch(JSON.stringify(read), /LATER-NOTE/);
  // A run does not poll, the page or its project: a poll would take the later note too.
  const ids = new DatabaseSync(path.join(STATE, "hub.db"));
  const projectId = String(
    (ids.prepare("SELECT project_id FROM artifacts WHERE id = ?").get(id) as { project_id: string })
      .project_id,
  );
  ids.close();
  for (const body of [
    { file, run: "run-range" },
    { project: projectId, run: "run-range" },
  ]) {
    const polled = await req("/api/poll", body);
    assert.match(polled.error ?? "", /not poll/, JSON.stringify(polled));
  }
  // Something else acknowledges the later note meanwhile (feedback outside the run).
  const peeked = await req("/api/feedback", { file, peek: true });
  assert.match(JSON.stringify(peeked), /LATER-NOTE/);
  await req("/api/feedback", { file });
  const replied = await req("/api/reply", { file, text: "done", cursor: 999, run: "run-range" });
  assert.equal((replied as { ok?: boolean }).ok, true, JSON.stringify(replied));
  // The run's reply closes only the notes it was started for.
  const done = new DatabaseSync(path.join(STATE, "hub.db"));
  const open = done
    .prepare("SELECT seq FROM notes WHERE artifact_id = ? AND done_at IS NULL")
    .all(id) as { seq: number }[];
  done.close();
  assert.deepEqual(
    open.map((r) => Number(r.seq)),
    [seqTo + 1],
    "the later note is still open for the next run",
  );
  // A run of another page may not read, answer or poll here.
  const other = inRepo("run-other.html");
  await openAs(other, "run-author");
  const otherId = (await req("/api/open", { file: other })).session?.id ?? "";
  await send(otherId, "not for that run");
  for (const [route, body] of [
    ["/api/feedback", { file: other, run: "run-range" }],
    ["/api/reply", { file: other, text: "x", run: "run-range" }],
    ["/api/poll", { file: other, run: "run-range" }],
    [
      "/api/note",
      { file: other, text: "x", run: "run-range", session: { harness: "omp", sessionId: "r1" } },
    ],
  ] as const) {
    const r = await req(route, body);
    assert.match(r.error ?? "", /another page/, `${route}: ${JSON.stringify(r)}`);
  }
  // A run's patch is refused on another page before anything is read.
  const patch = spawnSync(process.execPath, [path.resolve("src/cli/main.ts"), "patch", other], {
    cwd: repo,
    env: {
      ...process.env,
      ...ENV,
      OPENUI_TELEMETRY_DISABLED: "1",
      AUSTERE_AXI_RUN_PAGE: file,
    },
    input: 'x = TextContent("y")\n',
    encoding: "utf8",
  });
  assert.notEqual(patch.status, 0);
  assert.match(
    patch.stdout + patch.stderr,
    /started for .*run-range\.html; it changes only that page/,
  );
  const restore = spawnSync(
    process.execPath,
    [path.resolve("src/cli/main.ts"), "restore", other, "--rev", "1"],
    {
      cwd: repo,
      env: { ...process.env, ...ENV, OPENUI_TELEMETRY_DISABLED: "1", AUSTERE_AXI_RUN_PAGE: file },
      encoding: "utf8",
    },
  );
  assert.notEqual(restore.status, 0);
  assert.match(restore.stdout + restore.stderr, /it changes only that page/);
  // Nor does project-wide feedback from inside the run: the CLI names the run, the server caps each page.
  const feedback = (run: string | undefined, ...args: string[]) =>
    spawnSync(process.execPath, [path.resolve("src/cli/main.ts"), "feedback", ...args, "--peek"], {
      cwd: repo,
      env: {
        ...process.env,
        ...ENV,
        OPENUI_TELEMETRY_DISABLED: "1",
        ...(run ? { AUSTERE_AXI_RUN_ID: run } : {}),
      },
      encoding: "utf8",
    });
  const free = feedback(undefined);
  assert.equal(free.status, 0, free.stdout + free.stderr);
  assert.match(free.stdout, /LATER-NOTE/, "without a run, the project's open notes");
  assert.match(free.stdout, /not for that run/);
  const scoped = feedback("run-range");
  assert.equal(scoped.status, 0, scoped.stdout + scoped.stderr);
  assert.doesNotMatch(scoped.stdout, /LATER-NOTE|not for that run/);
  // The CLI names the run for one page too: the later note is not the run's, another page refused.
  assert.match(feedback(undefined, file).stdout, /LATER-NOTE/);
  const own = feedback("run-range", file);
  assert.equal(own.status, 0, own.stdout + own.stderr);
  assert.doesNotMatch(own.stdout, /LATER-NOTE/);
  const elsewhere = feedback("run-range", other);
  assert.notEqual(elsewhere.status, 0);
  assert.match(elsewhere.stdout + elsewhere.stderr, /another page/);
  // The CLI names the run on poll too, the page's and the project's: refused, and it says so.
  for (const args of [["poll", file], ["poll"]]) {
    const polled = spawnSync(process.execPath, [path.resolve("src/cli/main.ts"), ...args], {
      cwd: repo,
      env: {
        ...process.env,
        ...ENV,
        OPENUI_TELEMETRY_DISABLED: "1",
        AUSTERE_AXI_RUN_ID: "run-range",
      },
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.notEqual(polled.status, 0, `${args.join(" ")}: ${polled.stdout}${polled.stderr}`);
    assert.match(polled.stdout + polled.stderr, /not poll/, args.join(" "));
  }
});

/** The owner's review page as it first loads: presence, the wake status and the notes. */
interface Snapshot {
  presence: string;
  wake?: { harness: string; state: string };
  transcript: { role: string; seenAt?: number; seenBy?: string }[];
}

function snapshot(id: string): Promise<Snapshot> {
  const { promise, resolve, reject } = Promise.withResolvers<Snapshot>();
  const r = http.get(
    { host: "127.0.0.1", port: PORT, path: `/s/${id}/events`, headers: OWNER },
    (res) => {
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => {
        buf += c;
        const m = /event: snapshot\ndata: (.*)\n\n/.exec(buf);
        if (!m) return;
        r.destroy();
        resolve(JSON.parse(m[1]) as Snapshot);
      });
    },
  );
  r.on("error", (err) => (r.destroyed ? undefined : reject(err)));
  return promise;
}

async function wakeUntil(id: string, state: string): Promise<Snapshot["wake"]> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const { wake } = await snapshot(id);
    if (wake?.state === state) return wake;
    if (Date.now() > deadline) assert.fail(`wake never read ${state}: ${JSON.stringify(wake)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

test("the review page says whether a session would be woken, and which harness a note was delivered to", async () => {
  const file = page("status.html");
  const id = await openAs(file, "status-1");
  assert.equal((await snapshot(id)).wake, undefined, "no client has asked: nothing to say");

  // The client waits: Send wakes it now.
  const ac = new AbortController();
  const waiting = http.request({
    host: "127.0.0.1",
    port: PORT,
    method: "POST",
    path: "/api/sessions/omp:status-1/wake-poll",
    headers: { "content-type": "application/json", ...OWNER },
    signal: ac.signal,
  });
  waiting.on("error", () => {});
  waiting.end(JSON.stringify({ client: "client-status", timeoutMs: 20_000 }));
  assert.deepEqual(await wakeUntil(id, "idle"), { harness: "omp", state: "idle" });

  // A turn starts (the client stops waiting), and the process cannot be checked: busy.
  ac.abort();
  await wakeUntil(id, "busy");

  // The turn ends; the client takes the note; the page names the harness it went to.
  await send(id, "note for the status line");
  const got = await wakePoll("status-1", "client-status");
  assert.equal(got.status, "wake");
  await wakeAck("status-1", "client-status", got.claim ?? "", "delivered");
  const note = (await snapshot(id)).transcript.find((e) => e.role === "user");
  assert.equal(note?.seenBy, "omp");
  assert.ok(note?.seenAt);
});

/** A fake omp session: idle or busy, and the turns the extension started. */
function fakeHarness(sessionId: string) {
  const sent: string[] = [];
  const host = { busy: false };
  const ctx: HostContext = {
    isIdle: () => !host.busy,
    hasPendingMessages: () => false,
    sessionManager: { getSessionId: () => sessionId },
  };
  const api: HostApi = { on: () => {}, sendUserMessage: (t) => sent.push(t) };
  const { client, context } = ompWake(api, ENV);
  context(ctx);
  return { sent, host, client };
}

test("the omp extension stays inert without a role, and wakes its idle session once a page has it", async () => {
  const h = fakeHarness("ext-1");
  await h.client.check();
  assert.equal(h.client.active, false, "no role: inert after one check");

  const file = page("ext.html");
  const id = await openAs(file, "ext-1");
  // A turn that ran austere-axi makes the next turn end check again.
  h.client.toolRan("bash", { command: `austere-axi ${file}` });
  h.client.turnEnd();
  await until("the client to activate", () => h.client.active);

  try {
    // Busy: nothing is sent.
    h.host.busy = true;
    await send(id, "busy note");
    // Real time: the absence of a turn is the point, over more than two of the client's 1 s ticks.
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(h.sent.length, 0, "never folds into a running turn");
    // The turn ends: the note arrives within ~3 s, once.
    const idleAt = Date.now();
    h.host.busy = false;
    await until("the wake", () => h.sent.length > 0, 8_000);
    assert.ok(Date.now() - idleAt < 4000, `woken ${Date.now() - idleAt} ms after idle`);
    assert.ok(h.sent[0].includes(`austere-axi feedback ${quote(file)}`), h.sent[0]);
    // As above: a second turn would come within two ticks.
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(h.sent.length, 1, "delivered once");
    const fb = await req("/api/feedback", { file, peek: true });
    assert.equal(fb.entries?.[0].status, "open", "delivered, not yet read by the agent");
  } finally {
    h.client.stop();
  }
});

/** A fake Copilot session: the events the extension hears, and the messages it sent. */
function fakeCopilot(sessionId: string) {
  const sent: { prompt: string; source?: string }[] = [];
  let handler: (e: CopilotEvent) => void = () => {};
  const client = copilotWake(
    {
      sessionId,
      on: (h) => (handler = h),
      send: async (m) => (sent.push(m), "msg"),
    },
    ENV,
  );
  return { sent, client, emit: (e: CopilotEvent) => handler(e) };
}

test("the Copilot extension is busy from a turn's start to session.idle, and wakes its idle session once", async () => {
  const h = fakeCopilot("cop-1");
  const file = page("copilot.html");
  try {
    // A turn runs `austere-axi open` from Copilot's shell tool; the session ends it idle.
    h.emit({ type: "user.message" });
    h.emit({ type: "assistant.turn_start" });
    const id = await openAs(file, "cop-1", "copilot");
    h.emit({
      type: "tool.execution_start",
      data: { toolName: "bash", arguments: { command: `austere-axi open ${file}` } },
    });
    h.emit({ type: "session.idle" });
    await until("the client to activate", () => h.client.active);

    // A new turn; a sub-agent's idle is not the session's.
    h.emit({ type: "user.message" });
    h.emit({ type: "assistant.turn_start" });
    h.emit({ type: "assistant.idle", agentId: "sub-1" });
    await send(id, "busy note");
    // Real time, as above: the absence of a turn is the point, over more than two 1 s ticks.
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(h.sent.length, 0, "never folds into a running turn");

    const idleAt = Date.now();
    h.emit({ type: "session.idle" });
    await until("the wake", () => h.sent.length > 0, 8_000);
    assert.ok(Date.now() - idleAt < 4000, `woken ${Date.now() - idleAt} ms after idle`);
    assert.ok(h.sent[0].prompt.includes(`austere-axi feedback ${quote(file)}`), h.sent[0].prompt);
    assert.equal(h.sent[0].source, "automation-austere-axi");
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(h.sent.length, 1, "delivered once");
  } finally {
    h.client.stop();
  }
});

/** A fake OpenCode process: the bus events the plugin hears, and the prompts it started. */
function fakeOpenCode() {
  const sent: { id: string; text: string }[] = [];
  const { hooks, sessions } = opencodeWake(
    {
      session: {
        promptAsync: async ({ path: p, body }) => (
          sent.push({ id: p.id, text: body.parts[0].text }),
          {}
        ),
      },
    },
    ENV,
  );
  const status = (sessionID: string, type: string) =>
    hooks.event({ event: { type: "session.status", properties: { sessionID, status: { type } } } });
  return { sent, hooks, sessions, status };
}

test("the OpenCode plugin names the root session to bash, and wakes that idle session once", async () => {
  const h = fakeOpenCode();
  const file = page("opencode.html");
  try {
    // A subagent's bash names the session that started it.
    await h.hooks.event({
      event: {
        type: "session.created",
        properties: { info: { id: "ses_sub", parentID: "ses_oc1" } },
      },
    });
    const env: Record<string, string> = {};
    await h.hooks["shell.env"]({ cwd: WORK, sessionID: "ses_sub" }, { env });
    assert.equal(env.OPENCODE_SESSION_ID, "ses_oc1");

    // A turn runs `austere-axi open`; the session ends it idle.
    await h.status("ses_oc1", "busy");
    const id = await openAs(file, "ses_oc1", "opencode");
    await h.hooks["tool.execute.after"](
      { tool: "bash", sessionID: "ses_oc1", args: { command: `austere-axi ${file}` } },
      {},
    );
    await h.status("ses_oc1", "idle");
    await until("the client to activate", () => h.sessions.get("ses_oc1")?.client.active ?? false);
    assert.equal(h.sessions.has("ses_sub"), false, "a subagent's session is not watched");

    // A new turn; the subagent's idle is not the root's.
    await h.status("ses_oc1", "busy");
    await h.status("ses_sub", "idle");
    await send(id, "busy note");
    // Real time, as above: the absence of a turn is the point, over more than two 1 s ticks.
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(h.sent.length, 0, "never folds into a running turn");

    const idleAt = Date.now();
    await h.status("ses_oc1", "idle");
    await until("the wake", () => h.sent.length > 0, 8_000);
    assert.ok(Date.now() - idleAt < 4000, `woken ${Date.now() - idleAt} ms after idle`);
    assert.equal(h.sent[0].id, "ses_oc1");
    assert.ok(h.sent[0].text.includes(`austere-axi feedback ${quote(file)}`), h.sent[0].text);
    // The wake counts as busy until OpenCode says otherwise: no second turn.
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(h.sent.length, 1, "delivered once");
  } finally {
    for (const w of h.sessions.values()) w.client.stop();
  }
});

test("a run's own commands give its session no role: an authorless page gets no author from it", async () => {
  const file = page("run-author.html");
  const id = (await req("/api/open", { file })).session?.id ?? "";
  assert.ok(id);
  const db = new DatabaseSync(path.join(STATE, "hub.db"));
  db.prepare(
    "INSERT INTO runs (id, kind, artifact_id, seq_from, seq_to, status, started_at) VALUES ('run-author', 'note', ?, 0, 0, 'running', ?)",
  ).run(id, Date.now());
  db.close();
  const sessionId = "0c5e7d1a-2222-4222-8333-444455556666";
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...ENV,
    OPENUI_TELEMETRY_DISABLED: "1",
    AUSTERE_AXI_RUN_ID: "run-author",
    AUSTERE_AXI_RUN_PAGE: file,
    CLAUDE_CODE_SESSION_ID: sessionId,
  };
  const cli = (input: string | undefined, ...args: string[]) =>
    spawnSync(process.execPath, [path.resolve("src/cli/main.ts"), ...args], {
      env,
      input,
      encoding: "utf8",
    });
  // The run patches the page (the CLI writes hub.db itself), reads and answers (the server).
  const patched = cli('intro = TextContent("changed")\n', "patch", file);
  assert.equal(patched.status, 0, patched.stdout + patched.stderr);
  assert.match(patched.stdout, /a run: the server records its session/);
  const read = cli(undefined, "feedback", file, "--peek");
  assert.equal(read.status, 0, read.stdout + read.stderr);
  const opened = cli(undefined, "open", file, "--no-open");
  assert.equal(opened.status, 0, opened.stdout + opened.stderr);
  const check = new DatabaseSync(path.join(STATE, "hub.db"));
  const rows = check.prepare("SELECT id FROM agent_sessions WHERE session_id = ?").all(sessionId);
  check.close();
  assert.deepEqual(rows, [], "the run's session was registered");
});

test("note: the sender's own feedback and reply leave its note to the other session", async () => {
  const file = page("own-feedback.html");
  const id = await openAs(file, "own-b");
  await openAs(file, "own-a");
  const a = { harness: "omp", sessionId: "own-a" };
  await req("/api/note", { file, text: "A-HANDOFF-FOR-B", session: a });
  await send(id, "OWNER-NOTE");
  // A reads the page as the wake prompt says: not its own note, nor anything after it (the
  // cursor cannot pass a note no one has read), and it acknowledges nothing.
  const read = await req("/api/feedback", { file, session: a });
  assert.doesNotMatch(JSON.stringify(read), /A-HANDOFF-FOR-B|OWNER-NOTE/);
  assert.equal((read as { ownUnread?: boolean }).ownUnread, true, "it says why");
  const db = new DatabaseSync(path.join(STATE, "hub.db"));
  const open = () =>
    (
      db
        .prepare("SELECT seq FROM notes WHERE artifact_id = ? AND done_at IS NULL ORDER BY seq")
        .all(id) as { seq: number }[]
    ).map((r) => Number(r.seq));
  try {
    // Note seqs are global across pages: the newest of the two is the cursor.
    const both = open();
    assert.equal(both.length, 2);
    await req("/api/reply", { file, text: "done", cursor: both[1], session: a });
    assert.deepEqual(open(), both, "A's reply closed nothing");
    // B gets both, in order, and its reply closes both.
    const b = await req("/api/feedback", { file, session: { harness: "omp", sessionId: "own-b" } });
    assert.match(JSON.stringify(b), /A-HANDOFF-FOR-B[\s\S]*OWNER-NOTE/);
    await req("/api/reply", {
      file,
      text: "done",
      cursor: both[1],
      session: { harness: "omp", sessionId: "own-b" },
    });
    assert.deepEqual(open(), []);
  } finally {
    db.close();
  }
});

test("note: the sender's poll never gets its own note, and its reply acknowledges nothing past it", async () => {
  const file = page("own-poll-ack.html");
  const id = await openAs(file, "opa-b");
  await openAs(file, "opa-a");
  const a = { harness: "omp", sessionId: "opa-a" };
  const b = { harness: "omp", sessionId: "opa-b" };
  const db = new DatabaseSync(path.join(STATE, "hub.db"));
  const open = () =>
    (
      db
        .prepare("SELECT seq FROM notes WHERE artifact_id = ? AND done_at IS NULL ORDER BY seq")
        .all(id) as { seq: number }[]
    ).map((r) => Number(r.seq));
  try {
    // A's page poll waits from the start; A's note keeps it from the page while unread.
    const aPoll = req("/api/poll", { file, session: a, timeoutMs: 8_000 });
    await new Promise((r) => setTimeout(r, 300));
    await req("/api/note", { file, text: "OPA-HANDOFF", session: a });
    await send(id, "OPA-OWNER-1");
    // B is woken with both (delivered, not yet acknowledged by a reply): A's reply then
    // acknowledges and closes nothing, since A's own note comes first.
    const woke = await wakePoll("opa-b", "client-opab", 5_000);
    assert.equal(woke.status, "wake", JSON.stringify(woke));
    assert.equal(woke.pages?.[0].notes, 2, "both notes, A's first");
    await wakeAck("opa-b", "client-opab", woke.claim ?? "", "delivered");
    const seen = db
      .prepare("SELECT COUNT(*) AS n FROM notes WHERE artifact_id = ? AND seen_at IS NOT NULL")
      .get(id) as { n: number };
    assert.equal(Number(seen.n), 2, "both delivered to B");
    // Note seqs are global across pages: the second of these two is the cursor.
    const both = open();
    assert.equal(both.length, 2);
    await req("/api/reply", { file, text: "done", cursor: both[1], session: a });
    assert.deepEqual(open(), both, "A's reply closed nothing");
    // B acknowledges both; the owner's next note goes to A's waiting poll, without A's own note.
    await req("/api/reply", { file, text: "done", cursor: both[1], session: b });
    assert.deepEqual(open(), []);
    await send(id, "OPA-OWNER-2");
    const got = JSON.stringify(await aPoll);
    assert.match(got, /OPA-OWNER-2/, got);
    assert.doesNotMatch(got, /OPA-HANDOFF/);
  } finally {
    db.close();
  }
});

test("note: two sessions that noted one page for each other are each woken for the notes before their own", async () => {
  const file = page("mutual.html");
  const id = await openAs(file, "mut-a");
  await openAs(file, "mut-b");
  const a = { harness: "omp", sessionId: "mut-a" };
  const b = { harness: "omp", sessionId: "mut-b" };
  await req("/api/note", { file, text: "MUT-A-FOR-B", session: a });
  await req("/api/note", { file, text: "MUT-B-FOR-A", session: b });
  await send(id, "MUT-OWNER");
  // A's note comes first: nothing is before it, so A is not woken. B gets A's note only: its own
  // note, and the owner's after it, wait for A.
  assert.notEqual((await wakePoll("mut-a", "client-muta", 500)).status, "wake");
  const wb = await wakePoll("mut-b", "client-mutb", 5_000);
  assert.equal(wb.status, "wake", JSON.stringify(wb));
  assert.equal(wb.pages?.[0].notes, 1, "A's note only");
  await wakeAck("mut-b", "client-mutb", wb.claim ?? "", "delivered");
  const read = JSON.stringify(await req("/api/feedback", { file, session: b }));
  assert.match(read, /MUT-A-FOR-B/, read);
  assert.doesNotMatch(read, /MUT-B-FOR-A|MUT-OWNER/, read);
  // B read A's note: A is woken for B's note and the owner's.
  const wa = await wakePoll("mut-a", "client-muta", 5_000);
  assert.equal(wa.status, "wake", JSON.stringify(wa));
  assert.equal(wa.pages?.[0].notes, 2, "B's note and the owner's");
});

test("note: the sender's wake and poll take the notes before its own unread note, and leave the rest", async () => {
  const file = page("before-own.html");
  const id = await openAs(file, "bo-a");
  await openAs(file, "bo-b");
  const a = { harness: "omp", sessionId: "bo-a" };
  await send(id, "BO-OWNER-1");
  await req("/api/note", { file, text: "BO-HANDOFF", session: a });
  await send(id, "BO-OWNER-3");
  const wa = await wakePoll("bo-a", "client-boa", 5_000);
  assert.equal(wa.status, "wake", JSON.stringify(wa));
  assert.equal(wa.pages?.[0].notes, 1, "the owner's first note only");
  await wakeAck("bo-a", "client-boa", wa.claim ?? "", "delivered");
  // The rest is B's, in order: A's note, then the owner's after it.
  const wb = await wakePoll("bo-b", "client-bob", 5_000);
  assert.equal(wb.status, "wake", JSON.stringify(wb));
  assert.equal(wb.pages?.[0].notes, 2, "A's note and the owner's after it");
  // A's page poll gets the same: the note before its own, at once.
  const polled = JSON.stringify(await req("/api/poll", { file, session: a, timeoutMs: 2_000 }));
  assert.match(polled, /BO-OWNER-1/, polled);
  assert.doesNotMatch(polled, /BO-HANDOFF|BO-OWNER-3/, polled);
});

test("reply without a cursor: a note last handed to another session is neither acknowledged nor closed", async () => {
  const file = page("handed.html");
  const id = await openAs(file, "hd-a");
  await openAs(file, "hd-b");
  const a = { harness: "omp", sessionId: "hd-a" };
  const b = { harness: "omp", sessionId: "hd-b" };
  const db = new DatabaseSync(path.join(STATE, "hub.db"));
  const open = () =>
    (
      db
        .prepare(
          "SELECT seq FROM notes WHERE artifact_id = ? AND seq IS NOT NULL AND done_at IS NULL ORDER BY seq",
        )
        .all(id) as { seq: number }[]
    ).map((r) => Number(r.seq));
  const acked = () =>
    Number(
      (db.prepare("SELECT acked_seq AS n FROM artifacts WHERE id = ?").get(id) as { n: number }).n,
    );
  try {
    await send(id, "HD-OWNER-1");
    const [first] = open();
    assert.match(JSON.stringify(await req("/api/feedback", { file, session: a })), /HD-OWNER-1/);
    // The owner's next note goes to B, woken while A is busy.
    await send(id, "HD-OWNER-2");
    const wb = await wakePoll("hd-b", "client-hdb", 5_000);
    assert.equal(wb.status, "wake", JSON.stringify(wb));
    await wakeAck("hd-b", "client-hdb", wb.claim ?? "", "delivered");
    const second = open()[1];
    // A answers what it read, with no cursor: the note handed to B stays B's.
    await req("/api/reply", { file, text: "done with HD-OWNER-1", session: a });
    assert.deepEqual(open(), [second], "A closed its own read only");
    assert.equal(acked(), first, "A acknowledged nothing past what it read");
    await req("/api/reply", { file, text: "done with HD-OWNER-2", session: b });
    assert.deepEqual(open(), []);
    assert.equal(acked(), second);
  } finally {
    db.close();
  }
});

test("note: a session that came from the sender (a run's fork resumed by hand) is not handed its note either", async () => {
  const file = page("lineage-own.html");
  const id = await openAs(file, "lin-a");
  const a = { harness: "omp", sessionId: "lin-a" };
  await send(id, "LIN-OWNER-1");
  await req("/api/note", { file, text: "LIN-HANDOFF", session: a });
  await send(id, "LIN-OWNER-3");
  const db = new DatabaseSync(path.join(STATE, "hub.db"));
  try {
    const row = db
      .prepare("SELECT id FROM agent_sessions WHERE harness = 'omp' AND session_id = 'lin-a'")
      .get() as { id: string };
    db.prepare(
      "INSERT INTO agent_sessions (id, harness, session_id, parent_id, first_seen, last_seen) VALUES ('lin-f1-row', 'omp', 'lin-f1', ?, 1, 1)",
    ).run(row.id);
  } finally {
    db.close();
  }
  const read = JSON.stringify(
    await req("/api/feedback", { file, session: { harness: "omp", sessionId: "lin-f1" } }),
  );
  assert.match(read, /LIN-OWNER-1/, read);
  assert.doesNotMatch(read, /LIN-HANDOFF|LIN-OWNER-3/, read);
});

test("cloud features back on: a page whose notes waited (cloud_off) gets its run queued", async () => {
  const file = page("cloud-back.html");
  const id = await openAs(file, "cloud-back");
  await send(id, "held while cloud was off");
  const db = new DatabaseSync(path.join(STATE, "hub.db"));
  try {
    // Attach is set per page (its page id), which a copy's id stands for only without one.
    const pageId =
      (
        db.prepare("SELECT page_id FROM artifacts WHERE id = ?").get(id) as {
          page_id: string | null;
        }
      ).page_id || id;
    db.prepare(
      "INSERT INTO attach_settings (scope, scope_id, state) VALUES ('page', ?, 'on') ON CONFLICT DO UPDATE SET state = 'on'",
    ).run(pageId);
    db.prepare("DELETE FROM runs WHERE artifact_id = ?").run(id);
    db.prepare(
      "INSERT INTO runs (id, kind, artifact_id, seq_from, seq_to, status, reason) VALUES ('run-cloud-off', 'note', ?, 1, 1, 'stopped', 'cloud_off')",
    ).run(id);
    const on = await req("/api/settings/cloud", { on: true });
    assert.equal((on as { error?: string }).error, undefined, JSON.stringify(on));
    const queued = db
      .prepare("SELECT status FROM runs WHERE artifact_id = ? AND id != 'run-cloud-off'")
      .all(id) as { status: string }[];
    assert.equal(queued.length, 1, "a run is queued for the held note");
  } finally {
    await req("/api/settings/cloud", { on: false });
    db.prepare("DELETE FROM attach_settings WHERE scope = 'page'").run();
    db.close();
  }
});
