// The dispatcher's session lineage, on every platform: the real SessionStore and Dispatcher (no
// server), attach on with harness claude. A fake `claude` (a node script, launched through a
// claude.cmd shim on Windows and a shell shim elsewhere) works out the session it writes to as
// Claude Code does (--session-id: that id; --resume X: X; --fork-session: a new id), records its
// arguments and run markers, runs the real CLI's `patch` with CLAUDE_CODE_SESSION_ID set, as
// Claude Code's Bash tool does, and exits once the test has read and answered its notes as the
// server would for it. No run is killed, so no process group is needed (test/dispatch.test.ts
// kills runs by group and skips Windows).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { noteAuthor } from "../src/cli/agent-sessions.ts";
import { scopeIds, writeSetting } from "../src/cli/attach.ts";
import type { AttachFields } from "../src/cli/attach.ts";
import { Dispatcher } from "../src/cli/dispatch.ts";
import { SessionStore } from "../src/cli/sessions.ts";
import type { Session, UserEntry } from "../src/cli/sessions.ts";

const STATE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-lineage-state-")));
process.env.AUSTERE_AXI_STATE_DIR = STATE;
const WORK = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-lineage-work-")));
const BIN = path.join(WORK, "bin");
const CTL = path.join(WORK, "ctl");
const CLI = path.resolve("src/cli/main.ts");
fs.mkdirSync(path.join(WORK, ".git"));
fs.mkdirSync(BIN);
fs.mkdirSync(CTL);
fs.writeFileSync(
  path.join(STATE, "attach.json"),
  JSON.stringify({ debounceMs: 20, recheckMs: 200, runsPerHour: 1000, maxConcurrent: 4 }),
);

const FAKE = path.join(WORK, "fake-claude.mjs");
fs.writeFileSync(
  FAKE,
  `import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("2.1.400 (Claude Code)");
  process.exit(0);
}
const prompt = fs.readFileSync(0, "utf8");
const run = process.env.AUSTERE_AXI_RUN_ID;
const ctl = process.env.FAKE_CTL;
const flag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const resume = flag("--resume");
const sid = args.includes("--fork-session") ? crypto.randomUUID() : (flag("--session-id") ?? resume ?? crypto.randomUUID());
const file = /^Page file: (.+)$/m.exec(prompt)[1];
const r = spawnSync(process.execPath, [process.env.FAKE_CLI, "patch", file], {
  input: 'intro = TextContent("patched by ' + run + '")\\n',
  encoding: "utf8",
  env: { ...process.env, CLAUDE_CODE_SESSION_ID: sid },
});
// Written whole, then renamed: the test never reads a half-written record.
fs.writeFileSync(path.join(ctl, run + ".tmp"), JSON.stringify({
  args,
  sid,
  isolated: process.env.AUSTERE_AXI_RUN_ISOLATED ?? null,
  page: process.env.AUSTERE_AXI_RUN_PAGE ?? null,
  patch: String(r.stdout) + String(r.stderr),
  patched: r.status,
}));
fs.renameSync(path.join(ctl, run + ".tmp"), path.join(ctl, run + ".json"));
const go = path.join(ctl, run + ".go");
for (const end = Date.now() + 60000; !fs.existsSync(go) && Date.now() < end; )
  await new Promise((res) => setTimeout(res, 25));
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

// The dispatcher's environment: the fake first on PATH, no harness session of the shell the tests
// run in, and no other austere-axi variable.
const ENV: NodeJS.ProcessEnv = {};
for (const [k, v] of Object.entries(process.env))
  if (
    !/^(CLAUDE|AUSTERE_AXI_|PI_SESSION|COPILOT_AGENT|OPENCODE_SESSION|DSH_SESSION)/i.test(k) &&
    k.toUpperCase() !== "PATH"
  )
    ENV[k] = v;
const SYSTEM =
  process.platform === "win32"
    ? (process.env.Path ?? process.env.PATH ?? "").split(";").filter((d) => /windows/i.test(d))
    : ["/usr/bin", "/bin"];
ENV[process.platform === "win32" ? "Path" : "PATH"] = [BIN, ...SYSTEM].join(path.delimiter);
Object.assign(ENV, {
  FAKE_CTL: CTL,
  FAKE_CLI: CLI,
  AUSTERE_AXI_STATE_DIR: STATE,
  OPENUI_TELEMETRY_DISABLED: "1",
});

let store: SessionStore;
let d: Dispatcher;

before(async () => {
  store = await SessionStore.open(STATE);
  d = new Dispatcher({
    db: store.db,
    store,
    port: 1,
    log: () => {},
    listening: () => false,
    autoConflict: () => null,
    emit: () => {},
    env: ENV,
    cloudOn: () => true,
  });
  d.start();
});

after(async () => {
  await d.close();
  store.close();
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T, ms = 60_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

interface RunRow {
  id: string;
  status: string;
  reason: string | null;
  seq_from: number;
  seq_to: number;
  mode: string | null;
  agent_session_id: string | null;
}

/** What the fake recorded about its run. */
interface Recorded {
  args: string[];
  sid: string;
  isolated: string | null;
  page: string | null;
  patch: string;
  patched: number | null;
}

/** One step: the owner's note (L), a hosted note (H), or a note sent with `note` by `sender` (A). */
type Step =
  | { kind: "L" }
  | { kind: "H" }
  | { kind: "A"; sender: () => string; expect?: "stopped" | "isolated" };

/** How a run went, as the assertions read it. */
interface Outcome {
  step: string;
  run: RunRow;
  rec: Recorded | null;
  /** A run limited to the page (hosted notes, the `page` profile). */
  page: boolean;
  /** The session it resumed or forked (`--resume`), or null. */
  resumed: string | null;
  /** The texts of the notes it read, as the server's feedback would give them to it. */
  read: string[];
  /** The senders of those notes (`<harness>:<id>`, null for the owner's or a reviewer's). */
  senders: (string | null)[];
  /** The sender keys the dispatcher says are the run's own (resumedSender). */
  own: string[];
}

const text = (e: { items?: { text?: unknown }[] }) =>
  (e.items ?? []).map((i) => String(i.text ?? "")).join(" ");

function page(name: string): Session {
  const file = path.join(WORK, name);
  fs.writeFileSync(
    file,
    `<!doctype html><html><head><meta charset="utf-8"><title>Plan</title></head><body><script type="text/openui">
root = Stack([intro])
intro = TextContent("hello")
</script></body></html>`,
  );
  return store.ensure(file);
}

function runs(s: Session): RunRow[] {
  return (
    store.db
      .prepare(
        "SELECT id, status, reason, seq_from, seq_to, mode, agent_session_id FROM runs WHERE artifact_id = ? ORDER BY rowid",
      )
      .all(s.id) as unknown as RunRow[]
  ).map((r) => ({ ...r, seq_from: Number(r.seq_from), seq_to: Number(r.seq_to) }));
}

/** The sender keys of the harness session `sessionId` and every session it came from, read from the registry. */
function lineageOf(sessionId: string): string[] {
  const keys: string[] = [];
  let row = store.db
    .prepare("SELECT harness, session_id, parent_id FROM agent_sessions WHERE session_id = ?")
    .get(sessionId) as
    | { harness: string; session_id: string; parent_id: string | null }
    | undefined;
  if (!row) return [`claude:${sessionId}`];
  for (let i = 0; row && i < 50; i++) {
    keys.push(`${row.harness}:${row.session_id}`);
    row = row.parent_id
      ? (store.db
          .prepare("SELECT harness, session_id, parent_id FROM agent_sessions WHERE id = ?")
          .get(row.parent_id) as typeof row)
      : undefined;
  }
  return keys;
}

/** The owner's agent session, the author of the page: a Claude Code session with no process seen. */
function ownerSession(s: Session, sessionId: string): void {
  const now = Date.now();
  const id = `as-${sessionId.toLowerCase()}`;
  store.db
    .prepare(
      "INSERT INTO agent_sessions (id, harness, session_id, cwd, first_seen, last_seen) VALUES (?, 'claude', ?, ?, ?, ?)",
    )
    .run(id, sessionId, WORK, now, now);
  store.db
    .prepare(
      "INSERT INTO page_sessions (artifact_id, agent_session_id, role, at) VALUES (?, ?, 'author', ?)",
    )
    .run(s.id, id, now);
}

function attach(s: Session, fields: AttachFields): void {
  writeSetting(store.db, "page", scopeIds(store.db, s.id).page, "on", fields);
}

let counter = 0;

/**
 * Send the note of `step` on `s` and see its run through: what the run reads (store.feedback
 * with the server's own keys for it: its caller's, unless isolated, and the resumed lineage's),
 * its reply (closing as the server would), and its end.
 */
async function play(s: Session, step: Step): Promise<Outcome> {
  const n = ++counter;
  const label = step.kind === "L" ? `LOCAL-${n}` : step.kind === "H" ? `HOSTED-${n}` : `AGENT-${n}`;
  const items = [{ id: `i${n}`, kind: "message", text: label }];
  const known = new Set(runs(s).map((r) => r.id));
  if (step.kind === "L") store.addUserBatch(s, items, { released: true });
  else if (step.kind === "H")
    store.addUserBatch(s, items, { author: "Bo", remote: `${s.id}/${n}` });
  else {
    const key = step.sender();
    const [harness, sessionId] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    store.addUserBatch(s, items, {
      author: noteAuthor({ harness, sessionId }),
      sender: key,
      released: true,
    });
  }
  d.noteSeq(s);
  const row = await until(`${label}: a run`, () =>
    runs(s).find((r) => !known.has(r.id) && r.status !== "queued"),
  );
  const base = { step: `${step.kind}${n}`, page: false, resumed: null };
  if (row.status !== "running")
    return { ...base, run: row, rec: null, read: [], senders: [], own: [] };
  const recFile = path.join(CTL, `${row.id}.json`);
  await until(`${row.id} recorded`, () => fs.existsSync(recFile));
  const rec = JSON.parse(fs.readFileSync(recFile, "utf8")) as Recorded;
  const a = rec.args;
  const resumed = a.includes("--resume") ? a[a.indexOf("--resume") + 1] : null;
  const own = d.resumedSender(row.id);
  // The server's ownKeys: the run's caller (none for an isolated run), then the resumed lineage.
  const keys = [...(d.isolated(row.id) ? [] : [`claude:${rec.sid}`]), ...own];
  const { entries } = store.feedback(s, { upTo: row.seq_to, own: keys });
  const byId = new Map(
    s.transcript.filter((e): e is UserEntry => e.role === "user").map((e) => [e.id, e]),
  );
  store.addAgentReply(s, `done by ${row.id}`, row.seq_to, keys);
  fs.writeFileSync(path.join(CTL, `${row.id}.go`), "");
  const end = await until(`${row.id} ended`, () =>
    runs(s).find((r) => r.id === row.id && r.status !== "running"),
  );
  return {
    ...base,
    run: end,
    rec,
    page: a.includes("--strict-mcp-config"),
    resumed,
    read: entries.map(text),
    senders: entries.map((e) => {
      const entry = byId.get(e.id);
      return entry ? store.senderOf(entry) : null;
    }),
    own,
  };
}

const show = (o: Outcome) =>
  `${o.step} ${o.run.id} ${o.run.status}/${o.run.reason ?? ""} [${o.run.seq_from},${o.run.seq_to}] ${o.page ? "page" : "full"} args=${JSON.stringify(o.rec?.args.filter((x) => !x.startsWith("{")) ?? null)} read=${JSON.stringify(o.read)} own=${JSON.stringify(o.own)}`;

/** No run resumes or forks a session whose lineage sent a note the run reads; a resumed lineage is the run's own. */
function assertNoOwnNote(o: Outcome): void {
  if (!o.resumed) return;
  const lineage = lineageOf(o.resumed);
  for (const key of lineage)
    assert.ok(o.own.includes(key), `${show(o)}: ${key}, of the resumed lineage, is not its own`);
  o.senders.forEach((sender, i) =>
    assert.ok(
      !sender || !lineage.includes(sender),
      `${show(o)}: it resumes ${o.resumed}, whose lineage sent ${o.read[i]}`,
    ),
  );
}

/** A run in a fresh session of its own: nothing resumed, AUSTERE_AXI_RUN_ISOLATED set, recorded nowhere. */
function assertIsolated(o: Outcome): void {
  const rec = o.rec;
  assert.ok(rec, `${o.step}: no run started (${o.run.status}/${o.run.reason})`);
  assert.ok(rec.args.includes("--session-id"), `${show(o)}: not a fresh session`);
  assert.equal(o.resumed, null, `${show(o)}: resumes a session`);
  assert.equal(rec.isolated, "1", `${show(o)}: AUSTERE_AXI_RUN_ISOLATED is not set`);
  assert.equal(o.run.agent_session_id, null, `${show(o)}: runs.agent_session_id is set`);
  assert.equal(
    store.db.prepare("SELECT 1 FROM agent_sessions WHERE session_id = ?").get(rec.sid),
    undefined,
    `${show(o)}: its session is in agent_sessions`,
  );
}

test("a session's own note on its page: no run of its lineage reads it, a fork of its continuation included (R6-1), and the owner's next note is read", async () => {
  // Default attach (same, the page's author) with the owner's session OWNER as the author. A run
  // forks OWNER (no process seen for it, so it may be open), and the fork continues OWNER: the
  // next run forks the fork, one level down.
  const s = page("own-same.html");
  const OWNER = "OWNER-SESSION-0000";
  ownerSession(s, OWNER);
  attach(s, { mode: "same", session: "author", harness: "claude" });
  const owner = () => `claude:${OWNER}`;
  /** The session a run on the page would resume now: the newest continuation of OWNER. */
  const newest = () => {
    const out = runs(s).filter((r) => r.agent_session_id);
    const last = out.at(-1);
    const row = last
      ? (store.db
          .prepare("SELECT session_id FROM agent_sessions WHERE id = ?")
          .get(last.agent_session_id) as { session_id: string })
      : null;
    return `claude:${row?.session_id ?? OWNER}`;
  };
  const steps: [Step, (o: Outcome) => void][] = [
    // OWNER's own note: no run of OWNER's lineage starts for it.
    [{ kind: "A", sender: owner }, (o) => assert.equal(o.rec, null, show(o))],
    // The owner's note after it: a run that would fork OWNER could not read past OWNER's note, so
    // it starts a fresh session of its own (another agent) and reads both.
    [
      { kind: "L" },
      (o) => {
        assertIsolated(o);
        assert.deepEqual(o.read, ["AGENT-1", "LOCAL-2"], show(o));
      },
    ],
    // With nothing of OWNER's open, the next owner's note forks OWNER: S1, a continuation of it.
    [
      { kind: "L" },
      (o) => {
        assert.equal(o.resumed, OWNER, show(o));
        assert.deepEqual(o.read, ["LOCAL-3"], show(o));
      },
    ],
    // OWNER's note again: the run would fork S1, which came from OWNER, so it is OWNER's own (R6-1).
    [{ kind: "A", sender: owner }, (o) => assert.equal(o.rec, null, show(o))],
    [
      { kind: "L" },
      (o) => {
        assertIsolated(o);
        assert.deepEqual(o.read, ["AGENT-4", "LOCAL-5"], show(o));
      },
    ],
    [
      { kind: "L" },
      (o) => {
        assert.ok(o.resumed && o.resumed !== OWNER, `forks OWNER's continuation: ${show(o)}`);
        assert.deepEqual(o.read, ["LOCAL-6"], show(o));
      },
    ],
    // The newest continuation's own note, and the owner's after it.
    [{ kind: "A", sender: newest }, (o) => assert.equal(o.rec, null, show(o))],
    [
      { kind: "L" },
      (o) => {
        assertIsolated(o);
        assert.deepEqual(o.read, ["AGENT-7", "LOCAL-8"], show(o));
      },
    ],
  ];
  counter = 0;
  for (const [step, check] of steps) {
    const o = await play(s, step);
    if (step.kind === "A" && !o.rec)
      assert.deepEqual([o.run.status, o.run.reason], ["stopped", "answered"], show(o));
    if (o.rec) assert.equal(o.run.status, "done", show(o));
    assertNoOwnNote(o);
    check(o);
  }
  assert.deepEqual(
    s.transcript.filter((e): e is UserEntry => e.role === "user" && !e.doneAt).map(text),
    [],
    "every note was read and answered",
  );
});

test("mode new: the dispatcher's session's own note, and its root's after a fork, are not read by a run of its lineage", async () => {
  const s = page("own-new.html");
  attach(s, { mode: "new", harness: "claude" });
  /** The dispatcher's sessions on the page, oldest first. */
  const sessions = () =>
    store.db
      .prepare(
        "SELECT a.session_id FROM page_sessions p JOIN agent_sessions a ON a.id = p.agent_session_id WHERE p.artifact_id = ? ORDER BY a.first_seen, a.rowid",
      )
      .all(s.id)
      .map((r) => `claude:${String((r as { session_id: string }).session_id)}`);
  const newest = () => sessions().at(-1) ?? "claude:none";
  const root = () => sessions()[0] ?? "claude:none";
  counter = 0;
  const first = await play(s, { kind: "L" });
  assert.ok(first.rec?.args.includes("--session-id"), show(first));
  assert.equal(first.rec?.isolated, null, show(first));
  assert.notEqual(first.run.agent_session_id, null, "the dispatcher's first session is recorded");
  // The run's own note (as a full-grant run's `note` on its page sends it): no run resumes it for it.
  const own = await play(s, { kind: "A", sender: newest });
  assert.deepEqual([own.run.status, own.run.reason, own.rec], ["stopped", "answered", null]);
  const after = await play(s, { kind: "L" });
  assertIsolated(after);
  assert.deepEqual(after.read, ["AGENT-2", "LOCAL-3"], show(after));
  const next = await play(s, { kind: "L" });
  assert.ok(next.resumed, `resumes the dispatcher's session: ${show(next)}`);
  assert.deepEqual(next.read, ["LOCAL-4"], show(next));
  assertNoOwnNote(next);
  // The root of the lineage (one level up when the last run forked) is the sender this time.
  const rootNote = await play(s, { kind: "A", sender: root });
  assert.deepEqual([rootNote.run.status, rootNote.run.reason], ["stopped", "answered"]);
  const last = await play(s, { kind: "L" });
  assertIsolated(last);
  assert.deepEqual(last.read, ["AGENT-5", "LOCAL-6"], show(last));
});

for (const [name, fields, author] of [
  ["new", { mode: "new", harness: "claude", remote: "page" }, false],
  [
    "same/author, no author",
    { mode: "same", session: "author", harness: "claude", remote: "page" },
    false,
  ],
  [
    "same/author, the owner's session",
    { mode: "same", session: "author", harness: "claude", remote: "page" },
    true,
  ],
] as const)
  for (const steps of ["LHL", "HLHL"])
    test(`hosted notes, mode ${name}, ${steps}: page runs work in fresh sessions recorded nowhere, and no full-grant run resumes one`, async () => {
      const s = page(`hosted-${name.replace(/\W+/g, "-")}-${steps}.html`);
      if (author) ownerSession(s, `OWNER-${steps}-${name.length}`);
      attach(s, fields);
      counter = 0;
      const pageSids = new Set<string>();
      const outcomes: Outcome[] = [];
      for (const kind of steps) {
        const o = await play(s, { kind: kind === "H" ? "H" : "L" });
        outcomes.push(o);
        assert.ok(o.rec, `${o.step}: no run started (${o.run.status}/${o.run.reason})`);
        assert.equal(o.run.status, "done", show(o));
        assert.equal(o.read.at(-1), o.step.replace(/^L/, "LOCAL-").replace(/^H/, "HOSTED-"));
        assert.equal(o.page, kind === "H", `${show(o)}: the profile follows the hosted note`);
        if (o.page) {
          assertIsolated(o);
          pageSids.add(o.rec.sid);
          // The run's own `patch` names its session to nobody.
          assert.match(o.rec.patch, /session: "?not detected/, o.rec.patch);
        } else {
          assert.equal(o.rec.isolated, null, `${show(o)}: a full-grant run is not isolated`);
          assert.ok(!o.resumed || !pageSids.has(o.resumed), `${show(o)}: resumes a page run`);
          assert.ok(!o.read.some((t) => t.startsWith("HOSTED")), `${show(o)}: reads hosted text`);
        }
      }
      for (const sid of pageSids)
        assert.equal(
          store.db
            .prepare(
              "SELECT 1 FROM page_sessions p JOIN agent_sessions a ON a.id = p.agent_session_id WHERE a.session_id = ?",
            )
            .get(sid),
          undefined,
          "a page run's session takes no role",
        );
      if (author)
        assert.ok(
          outcomes.some((o) => !o.page && o.resumed?.startsWith("OWNER-")),
          `the owner's notes go to the owner's session: ${outcomes.map(show).join("\n")}`,
        );
    });

test("resumedSender and isolated read the run's row: a run no dispatcher holds (after a restart) keeps its lineage, and names no session", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "austere-lineage-row-"));
  const store = await SessionStore.open(dir);
  try {
    const s = store.ensure(path.join(dir, "p.html"));
    const ins = store.db.prepare(
      "INSERT INTO agent_sessions (id, harness, session_id, parent_id, first_seen, last_seen) VALUES (?, 'claude', ?, ?, 1, 1)",
    );
    ins.run("a1", "S1", null);
    ins.run("a2", "S2", "a1");
    const add = store.db.prepare(
      "INSERT INTO runs (id, kind, artifact_id, seq_from, seq_to, status, started_at, agent_session_id) VALUES (?, ?, ?, 1, 2, ?, 1, ?)",
    );
    add.run("r-left", "note", s.id, "running", "a2");
    add.run("r-fresh", "note", s.id, "running", null);
    add.run("r-done", "note", s.id, "done", "a2");
    add.run("r-trig", "trigger", null, "running", "a2");
    const d = new Dispatcher({
      db: store.db,
      store,
      port: 1,
      log: () => {},
      listening: () => false,
      autoConflict: () => null,
      emit: () => {},
    });
    assert.deepEqual(d.resumedSender("r-left"), ["claude:S2", "claude:S1"]);
    assert.deepEqual(d.resumedSender("r-fresh"), []);
    assert.deepEqual(d.resumedSender("r-done"), []);
    assert.deepEqual(d.resumedSender("r-trig"), []);
    assert.deepEqual(d.resumedSender(undefined), []);
    assert.equal(d.isolated("r-left"), true);
    assert.equal(d.isolated("r-fresh"), true);
    assert.equal(d.isolated("r-done"), false);
    assert.equal(d.isolated("r-trig"), false);
    assert.equal(d.isolated("nope"), false);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
