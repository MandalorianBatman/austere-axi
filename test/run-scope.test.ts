// What a dispatched run, and a session's own note, may reach through the server and the CLI: a
// run's `note` and `reply` on another page, a trigger run's poll, a run that resumes a note's
// sender, an isolated run's caller, the sender's reply once another reader has its note, project
// feedback (through the server and, with no server, straight from hub.db), and which pages get a
// run when cloud features come back on. A real server on a scratch state dir and an ephemeral
// port; a fake `claude` (a node script behind claude.cmd on Windows, a shell shim elsewhere) is
// the only harness on its PATH.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { SessionStore } from "../src/cli/sessions.ts";
import { ownerHeaders } from "./owner.ts";
import { freePort } from "./port.ts";

const PORT = await freePort();
const STATE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-scope-state-")));
const WORK = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-scope-work-")));
const BIN = path.join(WORK, "bin");
const CTL = path.join(WORK, "ctl");
const REPO = path.join(WORK, "repo");
const CLI = path.resolve("src/cli/main.ts");
for (const d of [BIN, CTL, path.join(REPO, ".git")]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(
  path.join(STATE, "attach.json"),
  JSON.stringify({ debounceMs: 100, recheckMs: 300, runsPerHour: 1000 }),
);
let server: ChildProcess | undefined;
let OWNER: Record<string, string> = {};

// A stand-in claude: records its arguments and run markers, and when the test holds the page
// (`<page>.hold`), waits for `<run>.go` while the test reads and answers as the run would.
const FAKE = path.join(WORK, "fake-claude.mjs");
fs.writeFileSync(
  FAKE,
  `import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("2.1.400 (Claude Code)");
  process.exit(0);
}
const prompt = fs.readFileSync(0, "utf8");
const run = process.env.AUSTERE_AXI_RUN_ID;
const ctl = process.env.FAKE_CTL;
const flag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const sid = args.includes("--fork-session") ? crypto.randomUUID() : (flag("--session-id") ?? flag("--resume") ?? crypto.randomUUID());
const file = /^Page file: (.+)$/m.exec(prompt)[1];
// Written whole, then renamed: the test never reads a half-written record.
fs.writeFileSync(path.join(ctl, run + ".tmp"), JSON.stringify({ args, sid, isolated: process.env.AUSTERE_AXI_RUN_ISOLATED ?? null }));
fs.renameSync(path.join(ctl, run + ".tmp"), path.join(ctl, run + ".json"));
if (fs.existsSync(path.join(ctl, path.basename(file) + ".hold"))) {
  const go = path.join(ctl, run + ".go");
  for (const end = Date.now() + 60000; !fs.existsSync(go) && Date.now() < end; )
    await new Promise((res) => setTimeout(res, 25));
}
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: sid }));
console.log(JSON.stringify({ type: "result", subtype: "success", session_id: sid }));
`,
);
if (process.platform === "win32")
  fs.writeFileSync(path.join(BIN, "claude.cmd"), `@"${process.execPath}" "${FAKE}" %*\r\n`);
else {
  const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  fs.writeFileSync(
    path.join(BIN, "claude"),
    `#!/bin/sh\nexec ${sh(process.execPath)} ${sh(FAKE)} "$@"\n`,
  );
  fs.chmodSync(path.join(BIN, "claude"), 0o755);
}

/** process.env without a harness session of the shell the tests run in, nor any austere-axi variable. */
function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env))
    if (!/^(CLAUDE|AUSTERE_AXI_|PI_SESSION|COPILOT_AGENT|OPENCODE_SESSION|DSH_SESSION)/i.test(k))
      env[k] = v;
  return { ...env, OPENUI_TELEMETRY_DISABLED: "1" };
}

/** The CLI against this test's server, from `cwd`, with `extra` variables. */
function cli(args: string[], extra: NodeJS.ProcessEnv = {}, cwd = REPO) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    env: { ...cleanEnv(), AUSTERE_AXI_STATE_DIR: STATE, AUSTERE_AXI_PORT: String(PORT), ...extra },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

interface Answer {
  ok?: boolean;
  error?: string;
  status?: string;
  name?: string;
  session?: { id: string };
  entries?: { id: string; items: { text?: string }[] }[];
  batches?: { entries: { items: { text?: string }[] }[] }[];
}

function req(
  route: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; data: Answer }> {
  const { promise, resolve, reject } = Promise.withResolvers<{ status: number; data: Answer }>();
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
      res.on("end", () =>
        resolve({ status: res.statusCode ?? 0, data: JSON.parse(data) as Answer }),
      );
    },
  );
  r.on("error", reject);
  r.end(JSON.stringify(body));
  return promise;
}

/** The owner presses Send on the review page. */
const send = (id: string, text: string) =>
  req(
    `/s/${id}/send`,
    { items: [{ kind: "message", text }] },
    { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}` },
  );

function page(name: string, dir = REPO): string {
  const file = path.join(dir, name);
  fs.writeFileSync(
    file,
    `<!doctype html><html><head><title>Plan</title></head><body><script type="text/openui">
root = Stack([intro])
intro = TextContent("hello")
</script></body></html>`,
  );
  return file;
}

async function open(
  file: string,
  session?: { harness: string; sessionId: string },
): Promise<string> {
  const r = await req("/api/open", { file, session });
  assert.ok(r.data.session?.id, JSON.stringify(r.data));
  return r.data.session.id;
}

const texts = (a: Answer) =>
  JSON.stringify([...(a.entries ?? []), ...(a.batches ?? []).flatMap((b) => b.entries)]);

let db: DatabaseSync;

/** The notes of a page by their text: open (no done_at) or not. */
function notes(id: string): Map<string, { seq: number; open: boolean }> {
  const rows = db
    .prepare("SELECT seq, items, done_at FROM notes WHERE artifact_id = ? ORDER BY seq")
    .all(id) as { seq: number; items: string; done_at: number | null }[];
  return new Map(
    rows.map((r) => [
      (JSON.parse(r.items) as { text?: string }[]).map((i) => i.text ?? "").join(" "),
      { seq: Number(r.seq), open: r.done_at == null },
    ]),
  );
}

function attachOn(id: string, fields: { mode: string; session?: string; harness: string }): void {
  const pageId =
    (db.prepare("SELECT page_id FROM artifacts WHERE id = ?").get(id) as { page_id: string | null })
      .page_id || id;
  db.prepare(
    `INSERT INTO attach_settings (scope, scope_id, state, mode, session, harness) VALUES ('page', ?, 'on', ?, ?, ?)
     ON CONFLICT DO UPDATE SET state = 'on', mode = excluded.mode, session = excluded.session, harness = excluded.harness`,
  ).run(pageId, fields.mode, fields.session ?? null, fields.harness);
}

function attachOff(): void {
  db.prepare("DELETE FROM attach_settings WHERE scope = 'page'").run();
}

interface RunRow {
  id: string;
  status: string;
  reason: string | null;
  seq_from: number;
  seq_to: number;
}

const runs = (id: string) =>
  db
    .prepare(
      "SELECT id, status, reason, seq_from, seq_to FROM runs WHERE artifact_id = ? ORDER BY rowid",
    )
    .all(id) as unknown as RunRow[];

async function until<T>(what: string, fn: () => T, ms = 30_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** The next run on the page that started (the fake recorded it), with what it recorded. */
async function started(id: string, known: Set<string>) {
  const row = await until("a run", () =>
    runs(id).find((r) => !known.has(r.id) && r.status !== "queued"),
  );
  known.add(row.id);
  assert.equal(row.status, "running", JSON.stringify(row));
  const recFile = path.join(CTL, `${row.id}.json`);
  await until(`${row.id} recorded`, () => fs.existsSync(recFile));
  const rec = JSON.parse(fs.readFileSync(recFile, "utf8")) as {
    args: string[];
    sid: string;
    isolated: string | null;
  };
  return { row, rec };
}

before(async () => {
  const sys =
    process.platform === "win32"
      ? (process.env.Path ?? process.env.PATH ?? "").split(";").filter((d) => /windows/i.test(d))
      : ["/usr/bin", "/bin"];
  const env = cleanEnv();
  for (const k of Object.keys(env)) if (k.toUpperCase() === "PATH") delete env[k];
  server = spawn(process.execPath, [CLI, "server", "--port", String(PORT)], {
    env: {
      ...env,
      [process.platform === "win32" ? "Path" : "PATH"]: [BIN, ...sys].join(path.delimiter),
      AUSTERE_AXI_STATE_DIR: STATE,
      AUSTERE_AXI_NO_TAILSCALE: "1",
      AUSTERE_AXI_NO_OPEN: "1",
      AUSTERE_AXI_CLOUD_URL: "http://127.0.0.1:9",
      FAKE_CTL: CTL,
    },
    stdio: "ignore",
  });
  for (let i = 0; i < 300; i++) {
    try {
      OWNER = ownerHeaders(STATE);
      if ((await req("/api/health", {})).data.name === "austere-axi") break;
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  db = new DatabaseSync(path.join(STATE, "hub.db"));
});

after(async () => {
  db?.close();
  if (server && server.exitCode === null) {
    const child = server;
    const exited = new Promise((r) => child.once("exit", r));
    child.kill();
    await exited;
  }
  fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test("a run's `note` and `reply` on another page are refused: the CLI names the run", async () => {
  const own = page("scope-own.html");
  const other = page("scope-other.html");
  const ownId = await open(own);
  const otherId = await open(other);
  await send(otherId, "OTHER-OWNER-NOTE");
  db.prepare(
    "INSERT INTO runs (id, kind, artifact_id, seq_from, seq_to, status, started_at) VALUES ('run-scope', 'note', ?, 0, 0, 'running', ?)",
  ).run(ownId, Date.now());
  // The run's own environment, minus AUSTERE_AXI_RUN_PAGE: the server alone scopes these.
  const run = { AUSTERE_AXI_RUN_ID: "run-scope" };
  const noted = cli(
    [
      "note",
      other,
      "RUN-NOTE-ELSEWHERE",
      "--session",
      "claude:0c5e7d1a-3333-4222-8333-444455556666",
    ],
    run,
  );
  assert.notEqual(noted.status, 0, noted.out);
  assert.match(noted.out, /another page/);
  assert.equal(notes(otherId).has("RUN-NOTE-ELSEWHERE"), false, "no note was added");
  const replied = cli(["reply", other, "--agent-reply", "done elsewhere"], run);
  assert.notEqual(replied.status, 0, replied.out);
  assert.match(replied.out, /another page/);
  assert.equal(
    notes(otherId).get("OTHER-OWNER-NOTE")?.open,
    true,
    "the other page's note stays open",
  );
  db.prepare("UPDATE runs SET status = 'done' WHERE id = 'run-scope'").run();
});

test("a trigger run (no page) may not poll a page, nor the checkout", async () => {
  const file = page("scope-trigger.html");
  const id = await open(file);
  const projectId = String(
    (db.prepare("SELECT project_id FROM artifacts WHERE id = ?").get(id) as { project_id: string })
      .project_id,
  );
  db.prepare(
    "INSERT INTO runs (id, kind, artifact_id, project_id, status, started_at) VALUES ('run-trigger', 'trigger', NULL, ?, 'running', ?)",
  ).run(projectId, Date.now());
  try {
    for (const body of [
      { file, run: "run-trigger", timeoutMs: 300 },
      { project: projectId, run: "run-trigger", timeoutMs: 300 },
    ]) {
      const r = await req("/api/poll", body);
      assert.equal(r.status, 403, JSON.stringify(r.data));
      assert.match(r.data.error ?? "", /not poll/);
    }
    for (const args of [["poll", file], ["poll"]]) {
      const r = cli([...args, "--timeout-ms", "1000"], { AUSTERE_AXI_RUN_ID: "run-trigger" });
      assert.notEqual(r.status, 0, `${args.join(" ")}: ${r.out}`);
      assert.match(r.out, /not poll/, args.join(" "));
    }
  } finally {
    db.prepare("UPDATE runs SET status = 'done' WHERE id = 'run-trigger'").run();
  }
});

for (const how of ["reply with a cursor", "reply without a cursor", "poll --agent-reply"] as const)
  for (const reader of ["a reader that names no session", "another session"] as const)
    test(`note: the sender's ${how}, after ${reader} acknowledged its note, leaves the note open`, async () => {
      const tag = `${how}-${reader}`.replace(/\W+/g, "-");
      const file = page(`own-${tag}.html`);
      const id = await open(file);
      const a = { harness: "omp", sessionId: `own-a-${tag}` };
      const sent = await req("/api/note", { file, text: "A-NOTE", session: a });
      assert.equal(sent.data.ok, true, JSON.stringify(sent.data));
      await send(id, "OWNER-1");
      const named = reader === "another session";
      const read = await req("/api/feedback", {
        file,
        session: named ? { harness: "omp", sessionId: `own-b-${tag}` } : undefined,
      });
      assert.match(texts(read.data), /A-NOTE[\s\S]*OWNER-1/, "the reader has both");
      const cursor = Math.max(...[...notes(id).values()].map((n) => n.seq));
      if (how === "poll --agent-reply") {
        const r = await req("/api/poll", { file, session: a, agentReply: "done", timeoutMs: 200 });
        assert.equal(r.status, 200, JSON.stringify(r.data));
      } else {
        const r = await req("/api/reply", {
          file,
          text: "done",
          session: a,
          cursor: how === "reply with a cursor" ? cursor : undefined,
        });
        assert.equal(r.data.ok, true, JSON.stringify(r.data));
      }
      const after = notes(id);
      assert.equal(
        after.get("A-NOTE")?.open,
        true,
        "the sender's reply does not close its own note",
      );
      // Acknowledged by a reader no session names, or answered with a cursor: the reply closes it
      // (so the filter above decided). Without a cursor, a note another named session read stays its.
      assert.equal(
        after.get("OWNER-1")?.open,
        named && how !== "reply with a cursor",
        "the owner's note is closed unless another session read it and the reply named no cursor",
      );
    });

test("note: the sender's project feedback, through the server, leaves its own note out", async () => {
  const repo = path.join(WORK, "project-feedback");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  const file = page("pf.html", repo);
  const id = await open(file);
  const a = { harness: "omp", sessionId: "pf-sender" };
  assert.equal((await req("/api/note", { file, text: "PF-A-NOTE", session: a })).data.ok, true);
  await send(id, "PF-OWNER-NOTE");
  const projectId = String(
    (db.prepare("SELECT project_id FROM artifacts WHERE id = ?").get(id) as { project_id: string })
      .project_id,
  );
  const mine = await req("/api/feedback", { project: projectId, session: a, peek: true });
  assert.equal(mine.status, 200, JSON.stringify(mine.data));
  assert.doesNotMatch(texts(mine.data), /PF-A-NOTE/);
  // Its note comes first, so the owner's after it waits too: said so, not "answered".
  assert.deepEqual((mine.data as { waiting?: string[] }).waiting, [file]);
  const viaCli = cli(["feedback", "--peek", "--session", "omp:pf-sender"], {}, repo);
  assert.equal(viaCli.status, 0, viaCli.out);
  assert.doesNotMatch(viaCli.out, /PF-A-NOTE/);
  assert.match(viaCli.out, /status: waiting/, viaCli.out);
  assert.doesNotMatch(viaCli.out, /has been answered/, viaCli.out);
  // Anyone else gets it.
  const theirs = await req("/api/feedback", { project: projectId, peek: true });
  assert.match(texts(theirs.data), /PF-A-NOTE/);
});

test("note: with no server, the sender's feedback (a page's and its checkout's) leaves its own note out", async () => {
  const state = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-scope-direct-")));
  const repo = path.join(WORK, "direct");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  const file = page("direct.html", repo);
  try {
    const store = await SessionStore.open(state);
    try {
      const s = store.ensure(file);
      store.addUserBatch(s, [{ id: "i1", kind: "message", text: "DIRECT-A-NOTE" }], {
        author: "Agent (omp direct)",
        sender: "omp:direct-sender",
        released: true,
      });
      store.addUserBatch(s, [{ id: "i2", kind: "message", text: "DIRECT-OWNER" }], {
        released: true,
      });
    } finally {
      store.close();
    }
    // Nothing listens on this port: the CLI reads hub.db itself.
    const env = { AUSTERE_AXI_STATE_DIR: state, AUSTERE_AXI_PORT: String(await freePort()) };
    const run = (...args: string[]) => cli(["feedback", ...args, "--peek"], env, repo);
    for (const args of [[file], []]) {
      const mine = run(...args, "--session", "omp:direct-sender");
      assert.equal(mine.status, 0, mine.out);
      assert.doesNotMatch(mine.out, /DIRECT-A-NOTE/, `feedback ${args.join(" ")}: ${mine.out}`);
      assert.match(mine.out, /status: waiting/, `feedback ${args.join(" ")}: ${mine.out}`);
      const theirs = run(...args);
      assert.match(theirs.out, /DIRECT-A-NOTE/, `feedback ${args.join(" ")}: ${theirs.out}`);
    }
    assert.equal(fs.existsSync(path.join(state, "server.lock")), false, "no server was started");
  } finally {
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a run that forks a note's sender does not read or close that note, though another reader acknowledged it; an isolated run's commands name no session", async () => {
  const file = page("resumed.html");
  fs.writeFileSync(path.join(CTL, "resumed.html.hold"), "");
  const OWNER_SESSION = "RS-OWNER-0000";
  const owner = { harness: "claude", sessionId: OWNER_SESSION };
  const id = await open(file, owner);
  const known = new Set<string>();
  try {
    // Before attach: the owner's note, the author's own note, and a reader that names no session
    // acknowledges both.
    await send(id, "RS-LOCAL-1");
    assert.equal(
      (await req("/api/note", { file, text: "RS-AUTHOR-2", session: owner })).data.ok,
      true,
    );
    await req("/api/feedback", { file });
    attachOn(id, { mode: "same", session: "author", harness: "claude" });
    await send(id, "RS-LOCAL-3");
    // The run forks the author (no process seen for it), with the author's acknowledged note in its range.
    const first = await started(id, known);
    assert.ok(first.rec.args.includes("--fork-session"), JSON.stringify(first.rec.args));
    assert.equal(first.rec.args[first.rec.args.indexOf("--resume") + 1], OWNER_SESSION);
    const n = notes(id);
    assert.ok(
      first.row.seq_from <= Number(n.get("RS-AUTHOR-2")?.seq) &&
        Number(n.get("RS-AUTHOR-2")?.seq) <= first.row.seq_to,
      `the author's note is in the run's range: ${JSON.stringify(first.row)}`,
    );
    // The run's own commands, as its CLI sends them: the run id, and its own (forked) session.
    const as = { run: first.row.id, session: { harness: "claude", sessionId: first.rec.sid } };
    const read = await req("/api/feedback", { file, ...as });
    assert.equal(read.status, 200, JSON.stringify(read.data));
    assert.doesNotMatch(texts(read.data), /RS-AUTHOR-2/, "the resumed session's own note");
    assert.match(texts(read.data), /RS-LOCAL-1[\s\S]*RS-LOCAL-3/);
    const replied = await req("/api/reply", {
      file,
      text: "done",
      cursor: first.row.seq_to,
      ...as,
    });
    assert.equal(replied.data.ok, true, JSON.stringify(replied.data));
    fs.writeFileSync(path.join(CTL, `${first.row.id}.go`), "");
    await until("the first run ended", () =>
      runs(id).find((r) => r.id === first.row.id && r.status !== "running"),
    );
    let now = notes(id);
    assert.equal(now.get("RS-AUTHOR-2")?.open, true, "the author's note stays for another agent");
    assert.equal(now.get("RS-LOCAL-1")?.open, false);
    assert.equal(now.get("RS-LOCAL-3")?.open, false);
    assert.equal(runs(id).find((r) => r.id === first.row.id)?.status, "done");

    // A new, unread note of the author's (no run starts for it), then the owner's note: a run of
    // the author's lineage could not read past it, so that run is isolated in a fresh session, and
    // its commands name no session.
    assert.equal(
      (await req("/api/note", { file, text: "RS-AUTHOR-4", session: owner })).data.ok,
      true,
    );
    await until("the author's note ends its run", () =>
      runs(id).some((r) => !known.has(r.id) && r.status === "stopped"),
    );
    for (const r of runs(id)) known.add(r.id);
    await send(id, "RS-LOCAL-5");
    const second = await started(id, known);
    assert.ok(second.rec.args.includes("--session-id"), JSON.stringify(second.rec.args));
    assert.equal(second.rec.isolated, "1");
    // Its CLI drops the session (AUSTERE_AXI_RUN_ISOLATED); a session it names anyway is dropped too.
    const noted = await req("/api/note", {
      file,
      text: "RS-ISOLATED-NOTE",
      run: second.row.id,
      session: { harness: "claude", sessionId: second.rec.sid },
    });
    assert.equal(noted.status, 400, JSON.stringify(noted.data));
    assert.match(noted.data.error ?? "", /sending session/);
    const isoRead = await req("/api/feedback", {
      file,
      run: second.row.id,
      session: { harness: "claude", sessionId: second.rec.sid },
    });
    assert.match(
      texts(isoRead.data),
      /RS-AUTHOR-4[\s\S]*RS-LOCAL-5/,
      "another agent reads the author's note",
    );
    await req("/api/reply", { file, text: "done", cursor: second.row.seq_to, run: second.row.id });
    fs.writeFileSync(path.join(CTL, `${second.row.id}.go`), "");
    await until("the second run ended", () =>
      runs(id).find((r) => r.id === second.row.id && r.status !== "running"),
    );
    now = notes(id);
    assert.equal(now.has("RS-ISOLATED-NOTE"), false);
    assert.equal(now.get("RS-LOCAL-5")?.open, false);
    assert.equal(
      db.prepare("SELECT 1 FROM agent_sessions WHERE session_id = ?").get(second.rec.sid),
      undefined,
      "the isolated run's session is recorded nowhere",
    );
  } finally {
    attachOff();
    fs.rmSync(path.join(CTL, "resumed.html.hold"), { force: true });
    for (const f of fs.readdirSync(CTL))
      if (f.endsWith(".json")) fs.writeFileSync(path.join(CTL, f.replace(/\.json$/, ".go")), "");
  }
});

test("cloud features back on: a run is queued for a page whose last run waited for them or that has an open hosted note, and for no other", async () => {
  // A harness that is not on the server's PATH: a queued run ends at launch, nothing runs.
  const make = async (name: string) => {
    const file = page(`cloud-${name}.html`);
    const id = await open(file);
    await send(id, `CLOUD-${name}`);
    attachOn(id, { mode: "new", harness: "codex" });
    return id;
  };
  const insert = db.prepare(
    "INSERT INTO runs (id, kind, artifact_id, seq_from, seq_to, status, reason, ended_at) VALUES (?, 'note', ?, 0, 0, ?, ?, ?)",
  );
  try {
    // Its last run waited for cloud features: queued (as test/wake.test.ts has it too).
    const waited = await make("waited");
    insert.run(`cb-${waited}`, waited, "stopped", "cloud_off", Date.now());
    // An open hosted note: queued.
    const hosted = await make("hosted");
    db.prepare("UPDATE notes SET remote_id = ? WHERE artifact_id = ?").run(`${hosted}/n1`, hosted);
    // A run that waited, then a later one that did not: the page's last run is not cloud_off.
    const older = await make("older");
    insert.run(`cb-${older}-1`, older, "stopped", "cloud_off", Date.now());
    insert.run(`cb-${older}-2`, older, "failed", "exit", Date.now());
    // Its last run waited, but its notes are answered since.
    const answered = await make("answered");
    insert.run(`cb-${answered}`, answered, "stopped", "cloud_off", Date.now());
    const cursor = Math.max(...[...notes(answered).values()].map((n) => n.seq));
    const answeredFile = path.join(REPO, "cloud-answered.html");
    await req("/api/feedback", { file: answeredFile });
    const r = await req("/api/reply", { file: answeredFile, text: "done", cursor });
    assert.equal(r.data.ok, true, JSON.stringify(r.data));
    assert.equal(notes(answered).get("CLOUD-answered")?.open, false);
    const before = (id: string) => runs(id).filter((x) => !x.id.startsWith("cb-")).length;
    for (const id of [waited, hosted, older, answered]) assert.equal(before(id), 0);

    const on = await req("/api/settings/cloud", { on: true });
    assert.equal(on.status, 200, JSON.stringify(on.data));
    assert.equal(before(waited), 1, "the page whose last run waited");
    assert.equal(before(hosted), 1, "the page with an open hosted note");
    assert.equal(before(older), 0, "a page whose last run did not wait");
    assert.equal(before(answered), 0, "a page with nothing open");
  } finally {
    await req("/api/settings/cloud", { on: false });
    attachOff();
  }
});
