// `feedback` for later sessions, and the hub: always on, an SQLite index of pages by project,
// one row per page with a chip per copy (worktree).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { IncomingHttpHeaders } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { SessionStore, sessionId } from "../src/cli/sessions.ts";
import { Hub, SCHEMA_VERSION, openDatabase, unanswered } from "../src/cli/hub.ts";
import { shellPages } from "../src/cli/hub-api.ts";
import type { PagesResponse, SettingsResponse, ShellPage } from "../src/shared/hub-api.ts";
import { findProject, listProjects, mergeProjects, pageIdOf } from "../src/cli/projects.ts";
import { claimLink, ownerHeaders } from "./owner.ts";
import { freePort } from "./port.ts";
import { noChat, workDir } from "./work.ts";

interface Health {
  persist: boolean;
  pid: number;
}

interface Poll {
  status: string;
}

interface CliResult {
  code: number | null;
  out: string;
}

interface Res {
  status: number | undefined;
  data: string;
  headers: IncomingHttpHeaders;
}

const PORT = await freePort();
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-state-"));
const WORK = workDir("austere-hub-work-");
const PROJECT = path.join(WORK, "shop");
const FILE = path.join(PROJECT, "docs", "plan.html");
const ENV = {
  ...noChat(),
  AUSTERE_AXI_STATE_DIR: STATE,
  AUSTERE_AXI_PORT: String(PORT),
  AUSTERE_AXI_NO_TAILSCALE: "1",
  AUSTERE_AXI_NO_OPEN: "1",
  AUSTERE_AXI_IDLE_TIMEOUT_MS: "300",
  AUSTERE_AXI_PERSIST: "1",
  OPENUI_TELEMETRY_DISABLED: "1",
};

function cli(...args: string[]): Promise<CliResult> {
  return cliWith(ENV, ...args);
}

function cliWith(env: NodeJS.ProcessEnv, ...args: string[]): Promise<CliResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["src/cli/main.ts", ...args], { env });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ code, out }));
  });
}

/** As the owner of `state` (STATE by default): other ports here are only asked for their health, which needs no key. */
function req(
  method: string,
  route: string,
  body?: unknown,
  port = PORT,
  state = STATE,
  extra: Record<string, string> = {},
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path: route,
        headers: {
          "content-type": "application/json",
          host: `127.0.0.1:${port}`,
          ...ownerHeaders(state),
          ...extra,
        },
      },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve({ status: res.statusCode, data, headers: res.headers }));
      },
    );
    r.on("error", reject);
    if (payload) r.write(payload);
    r.end();
  });
}

/** The shell's page list (GET /hub/api/pages, `view` open by default) as the owner of `state`. */
async function hubPages(port = PORT, state = STATE, view = "open"): Promise<ShellPage[]> {
  const r = await req("GET", `/hub/api/pages?view=${view}`, undefined, port, state);
  assert.equal(r.status, 200, r.data);
  return (JSON.parse(r.data) as PagesResponse).pages;
}

before(() => {
  fs.mkdirSync(path.join(PROJECT, ".git"), { recursive: true });
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(
    FILE,
    `<!doctype html><html><head><title>Checkout plan</title><script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>
<body><script type="text/openui">
root = Stack([intro])
intro = TextContent("hello")
</script></body></html>`,
  );
});

after(async () => {
  await cli("stop");
  fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test("feedback: what no agent has acknowledged or answered; reading it acknowledges it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "austere-fb-"));
  const store = await SessionStore.open(dir);
  try {
    const s = store.ensure("/x/plan.html");
    const first = store.addUserBatch(s, [{ kind: "message", text: "one" }]);
    store.ack(s, first.seq as number);
    store.addAgentReply(s, "done");
    store.addUserBatch(s, [{ kind: "message", text: "two" }]);
    const peek = store.feedback(s, { peek: true });
    assert.deepEqual(
      peek.entries.map((e) => [e.items[0].text, e.status]),
      [["two", "open"]],
    );
    assert.equal(store.unread(s).length, 1, "peek leaves it unread");
    const read = store.feedback(s);
    assert.equal(read.fresh.length, 1);
    assert.equal(store.unread(s).length, 0);
    assert.deepEqual(
      store.feedback(s).entries.map((e) => e.status),
      ["received"],
    );
    assert.deepEqual(
      store.feedback(s, { all: true }).entries.map((e) => e.status),
      ["addressed", "received"],
    );
    store.addAgentReply(s, "did two");
    assert.deepEqual(store.feedback(s).entries, []);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("hub: always on; check-only pages hidden until --all; hands feedback to a later session", async () => {
  // check registers the artifact without a review: listed only with --all.
  let r = await cli("check", FILE);
  assert.match(r.out, /status: ok/);
  r = await cli("hub", "list");
  assert.match(r.out, /pages: none/);
  r = await cli("hub", "list", "--all");
  assert.match(r.out, /Checkout plan/);
  assert.match(r.out, /state: checked/);

  // A fresh state dir, no `hub on`: / is the hub.
  r = await cli(FILE);
  assert.match(r.out, /status: registered/);
  const home = await req("GET", "/");
  assert.equal(home.status, 200);
  assert.match(home.data, /<title>Pages · austere-axi<\/title>/);
  assert.match(
    home.data,
    /\/__austere\/chrome\/shell\.js/,
    "the shell, a client app over /hub/api",
  );
  let [page] = await hubPages();
  assert.equal(page.project, "shop");
  assert.equal(page.title, "Checkout plan");
  assert.equal(page.rel_path, "docs/plan.html");
  assert.equal(page.status, "new", "nobody opened it yet");
  assert.equal(page.listening, false);

  // Opening from the hub goes to the review.
  const id = page.open_id;
  const open = await req("GET", `/hub/open/${id}`);
  assert.equal(open.status, 302);
  assert.equal(open.headers.location, `/s/${id}`);
  assert.equal((await req("GET", "/hub/open/000000000000")).status, 404);
  // Another site cannot make the owner's browser post to the hub (or any page route).
  const foreign = await req("POST", `/hub/open/${id}`, {}, PORT, STATE, {
    origin: "https://evil.example",
  });
  assert.equal(foreign.status, 403);
  assert.equal((await req("POST", `/hub/open/${id}`, {})).status, 405, "the hub takes GET only");

  // The reviewer sends feedback while no agent listens; a later session reads it.
  await req("POST", `/s/${id}/send`, {
    items: [{ kind: "annotation", target: "intro", component: "TextContent", note: "say more" }],
  });
  [page] = await hubPages();
  assert.equal(page.unanswered, 1);
  assert.equal(page.status, "new", "the owner's turn comes before an agent's");
  assert.equal(page.listening, false, "no agent listens");

  r = await cli("feedback", FILE);
  assert.match(r.out, /status: feedback/);
  assert.match(r.out, /annotation: intro \(TextContent\)/);
  assert.match(r.out, /note: say more/);
  assert.equal((await hubPages())[0].unanswered, 1, "received is still unanswered");
  // Received, so the next poll does not repeat it.
  const poll = JSON.parse(
    (await req("POST", "/api/poll", { file: FILE, timeoutMs: 200 })).data,
  ) as Poll;
  assert.notEqual(poll.status, "feedback");

  r = await cli("reply", FILE, "--agent-reply", "Expanded the intro");
  assert.match(r.out, /replied/);
  r = await cli("feedback", FILE);
  assert.match(r.out, /status: none/);
  [page] = await hubPages();
  assert.equal(page.unanswered, 0);

  // While a poll waits on the page, its copy says an agent is listening; once it ends, the page is quiet again.
  const waiting = req("POST", "/api/poll", { file: FILE, timeoutMs: 1500 });
  await new Promise((res) => setTimeout(res, 300));
  assert.equal((await hubPages())[0].listening, true);
  await waiting;
  assert.equal((await hubPages())[0].listening, false);

  r = await cli("hub", "list");
  assert.match(r.out, /page: docs\/plan\.html/);
  assert.match(r.out, /copies:/);
  r = await cli("hub", "list", "--project", PROJECT, "checkout");
  assert.match(r.out, /Checkout plan/);
  r = await cli("hub", "list", "--project", "shop");
  assert.match(r.out, /Checkout plan/);
  r = await cli("hub", "list", "--project", "no-such-project");
  assert.equal(r.code, 1);
  assert.match(r.out, /no project no-such-project/);
  r = await cli("hub", "notes", "--project", PROJECT);
  assert.match(r.out, /text: say more/);
  assert.match(r.out, /project: shop/);
  r = await cli("hub", "list", "nothing-like-this");
  assert.match(r.out, /pages: none/);

  // No server: the index stays and feedback still works.
  await cli("stop");
  await new Promise((res) => setTimeout(res, 300));
  r = await cli("feedback", FILE, "--all");
  assert.match(r.out, /status: addressed/);
  r = await cli("hub", "list");
  assert.match(r.out, /Checkout plan/);
});

test("CLI output has no `session` key, and a page that is not registered gets one message", async () => {
  const unregistered = path.join(WORK, "never-opened.html");
  fs.copyFileSync(FILE, unregistered);
  const runs: CliResult[] = [];
  for (const args of [
    [],
    [FILE],
    ["poll", FILE, "--timeout-ms", "200"],
    ["feedback", FILE, "--all"],
    ["reply", FILE, "--agent-reply", "ok"],
    ["hub", "list"],
    ["hub", "list", "--all"],
    ["hub", "notes"],
    ["project", "list"],
    ["archive", FILE],
    ["unarchive", FILE],
  ]) {
    const r = await cli(...args);
    assert.equal(r.code, 0, `${args.join(" ")}: ${r.out}`);
    runs.push(r);
  }
  const keys = runs.flatMap((r) =>
    Array.from(r.out.matchAll(/^[ \t-]*([A-Za-z_][\w-]*):/gm), (m) => m[1]),
  );
  assert.ok(
    keys.includes("pages") && keys.includes("status"),
    `output keys were read: ${keys.join(" ")}`,
  );
  // `session:` is the agent's own session line and `sessions` a command name; the review-session key `open_sessions` is gone.
  assert.deepEqual(
    keys.filter((k) => /session/i.test(k) && k !== "session" && k !== "sessions"),
    [],
    "no output key says session",
  );

  // The path is quoted (and escaped again in YAML) when it has a backslash, as on Windows: match around it.
  const message =
    /this page is not registered yet: run `austere-axi [^\n]*never-opened\.html[^\n]*` first/;
  for (const args of [
    ["poll", unregistered],
    ["reply", unregistered, "--agent-reply", "x"],
    ["login", unregistered],
    ["feedback", unregistered],
  ]) {
    const r = await cli(...args);
    assert.match(r.out, message, args.join(" "));
    assert.doesNotMatch(r.out, /never been reviewed|no review|no session/i, args.join(" "));
  }
});

test("hub on|off|status exit 2 as removed, with the replacement", async () => {
  for (const sub of ["on", "off", "status"]) {
    const r = await cli("hub", sub);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /^status: error$/m, r.out);
    assert.match(r.out, /^code: REMOVED$/m, r.out);
    assert.ok(
      r.out.includes(
        `austere-axi hub ${sub} was removed: the hub has no on/off switch; open it with \`austere-axi hub open\``,
      ),
      r.out,
    );
  }
});

test("archive hides a page until unarchive; a deleted file is listed as missing", async () => {
  const port = await freePort();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-archive-"));
  const env = { ...ENV, AUSTERE_AXI_STATE_DIR: state, AUSTERE_AXI_PORT: String(port) };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-archive-work-"));
  const keep = path.join(work, "keep.html");
  const gone = path.join(work, "gone.html");
  for (const f of [keep, gone]) fs.copyFileSync(FILE, f);
  const listed = async (view = "open"): Promise<string[]> =>
    (await hubPages(port, state, view)).map((p) => path.basename(p.rel_path));
  try {
    await cliWith(env, keep);
    await cliWith(env, gone);
    let r = await cliWith(env, "archive", keep);
    assert.match(r.out, /status: archived/);
    r = await cliWith(env, "hub", "list");
    assert.doesNotMatch(r.out, /keep\.html/);
    assert.match(r.out, /gone\.html/);
    r = await cliWith(env, "hub", "list", "--archived");
    assert.match(r.out, /keep\.html/);
    assert.match(r.out, /state: archived/);
    assert.doesNotMatch(r.out, /gone\.html/);
    assert.deepEqual(await listed(), ["gone.html"]);
    assert.deepEqual(await listed("archived"), ["keep.html"]);

    fs.rmSync(gone);
    r = await cliWith(env, "hub", "list");
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /gone\.html/);
    assert.match(r.out, /state: missing/);
    assert.equal(
      (await hubPages(port, state)).find((p) => p.rel_path.endsWith("gone.html"))?.copies[0]
        .missing,
      true,
    );
    // A gone file can still be archived.
    r = await cliWith(env, "archive", gone);
    assert.match(r.out, /status: archived/);
    r = await cliWith(env, "unarchive", keep);
    assert.match(r.out, /status: unarchived/);
    r = await cliWith(env, "hub", "list");
    assert.match(r.out, /keep\.html/);
    assert.doesNotMatch(r.out, /gone\.html/);
    r = await cliWith(env, "archive", path.join(work, "never.html"));
    assert.equal(r.code, 1);
    assert.match(r.out, /not in the hub/);
  } finally {
    await cliWith(env, "stop");
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a missing copy opens a page with its notes and an Archive button; archiving takes it out of the lists", async () => {
  const port = await freePort();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-gone-"));
  const env = { ...ENV, AUSTERE_AXI_STATE_DIR: state, AUSTERE_AXI_PORT: String(port) };
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-gone-work-")));
  fs.mkdirSync(path.join(work, ".git"));
  const file = path.join(work, "gone.html");
  fs.copyFileSync(FILE, file);
  const call = (
    method: string,
    route: string,
    body?: unknown,
    extra: Record<string, string> = {},
  ) => req(method, route, body, port, state, extra);
  try {
    await cliWith(env, file);
    const files = async (): Promise<string[]> =>
      (await hubPages(port, state)).map((p) => p.rel_path);
    const id = (await hubPages(port, state))[0].open_id;
    await call("POST", `/s/${id}/send`, {
      items: [{ kind: "message", text: "<b>shorten</b> the intro" }],
    });
    assert.equal(
      (await call("GET", `/hub/open/${id}`)).status,
      302,
      "a copy that is there opens the review",
    );

    fs.rmSync(file);
    const gone = await call("GET", `/hub/open/${id}`);
    assert.equal(gone.status, 410);
    assert.match(String(gone.headers["content-type"]), /text\/html/);
    assert.ok(gone.data.includes(file), "the full path is on the page");
    assert.ok(gone.data.includes("&lt;b&gt;shorten&lt;/b&gt; the intro"), "its notes, escaped");
    assert.ok(!gone.data.includes("<b>shorten</b>"));
    assert.match(gone.data, /<form method="post" action="\/hub\/archive\/[a-f0-9]{12}"><button/);

    // Only the owner's own page posts here: not another site, and a copy the hub does not know is a 404.
    assert.equal(
      (await call("POST", `/hub/archive/${id}`, {}, { origin: "https://evil.example" })).status,
      403,
    );
    assert.equal((await call("POST", "/hub/archive/000000000000", {})).status, 404);
    assert.deepEqual(await files(), ["gone.html"], "listed until archived");

    const done = await call("POST", `/hub/archive/${id}`, {});
    assert.equal(done.status, 303);
    assert.equal(done.headers.location, "/");
    assert.deepEqual(await files(), [], "archived: out of the list");
    const again = await call("GET", `/hub/open/${id}`);
    assert.equal(again.status, 410);
    assert.doesNotMatch(again.data, /<form/, "an archived copy has nothing left to archive");
    assert.match(again.data, /archived/i);
  } finally {
    await cliWith(env, "stop");
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("project feedback marks a batch whose file is gone with missing: true", async () => {
  const port = await freePort();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-gone-fb-"));
  const env = { ...ENV, AUSTERE_AXI_STATE_DIR: state, AUSTERE_AXI_PORT: String(port) };
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-gone-fb-work-")));
  fs.mkdirSync(path.join(work, ".git"));
  const keep = path.join(work, "keep.html");
  const gone = path.join(work, "gone.html");
  for (const f of [keep, gone]) fs.copyFileSync(FILE, f);
  const call = (route: string, body: unknown) => req("POST", route, body, port, state);
  try {
    for (const f of [keep, gone]) {
      await cliWith(env, f);
      const id = sessionId(f);
      await call(`/s/${id}/send`, {
        items: [{ kind: "message", text: `note on ${path.basename(f)}` }],
      });
    }
    fs.rmSync(gone);
    const r = JSON.parse(
      (await call("/api/feedback", { project: path.basename(work), peek: true })).data,
    ) as { batches: { file: string; missing?: boolean }[] };
    const byFile = Object.fromEntries(r.batches.map((b) => [path.basename(b.file), b.missing]));
    assert.deepEqual(Object.keys(byFile).sort(), ["gone.html", "keep.html"]);
    assert.equal(byFile["gone.html"], true);
    assert.ok(!byFile["keep.html"], "a file that is there carries no marker");
  } finally {
    await cliWith(env, "stop");
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("the server idles out unless it persists", async () => {
  const port = await freePort();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-mode-"));
  const env = { ...ENV, AUSTERE_AXI_STATE_DIR: state, AUSTERE_AXI_PORT: String(port) };
  const health = async () =>
    JSON.parse((await req("GET", "/api/health", undefined, port)).data) as Health;
  const up = async () =>
    (await req("GET", "/api/health", undefined, port).catch(() => null))?.status === 200;
  try {
    // Persisting (as behind a proxy): no idle exit.
    await cliWith(env, FILE);
    const h = await health();
    assert.equal(h.persist, true);
    await new Promise((res) => setTimeout(res, 1000)); // the idle timeout here is 300 ms
    assert.equal((await health()).pid, h.pid, "still the same server");
    await cliWith(env, "stop");
    const gone = async () => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && (await up()))
        await new Promise((res) => setTimeout(res, 100));
      return !(await up());
    };
    assert.ok(await gone());

    // Without it, an unused server exits; opening the hub starts one like any review.
    await cliWith({ ...env, AUSTERE_AXI_PERSIST: "" }, "hub", "open");
    assert.equal((await health()).persist, false);
    await new Promise((res) => setTimeout(res, 2000)); // health checks count as use, so wait without them
    assert.equal(await up(), false, "idled out");
  } finally {
    await cliWith(env, "stop");
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

async function notesHub() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "austere-notes-"));
  const hub = await Hub.open(path.join(dir, "hub.db"));
  // Page b is in a repository, page a in no project.
  fs.mkdirSync(path.join(dir, "b", ".git"), { recursive: true });
  hub.register({ id: "aaaaaaaaaaaa", file: path.join(dir, "a", "plan.html"), title: "Plan <A>" });
  hub.register({ id: "bbbbbbbbbbbb", file: path.join(dir, "b", "report.html"), title: "Report" });
  const put = (
    id: string,
    artifact: string,
    at: number,
    kind: string,
    target: string | null,
    text: string,
    status: string,
  ) =>
    hub.db
      .prepare(
        "INSERT INTO items (id, artifact_id, entry_id, at, kind, target, text, status, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}')",
      )
      .run(id, artifact, id, at, kind, target, text, status);
  put("n1", "aaaaaaaaaaaa", 1000, "annotation", "intro", "make it 100% shorter", "open");
  put("n2", "aaaaaaaaaaaa", 3000, "message", null, "<script>alert(1)</script>", "received");
  put("n3", "bbbbbbbbbbbb", 2000, "annotation", "table_1", "add a_b column", "addressed");
  put("n4", "bbbbbbbbbbbb", 4000, "render-error", "x", "boom", "open");
  return { hub, dir };
}

test("Hub.notes: newest first, filters by text, target, title, status and project", async () => {
  const { hub, dir } = await notesHub();
  try {
    assert.deepEqual(
      hub.notes().map((n) => n.id),
      ["n2", "n3", "n1"],
      "render errors are not notes",
    );
    assert.deepEqual(
      hub.notes({ status: "unanswered" }).map((n) => n.id),
      ["n2", "n1"],
    );
    assert.deepEqual(
      hub.notes({ status: "answered" }).map((n) => n.id),
      ["n3"],
    );
    assert.deepEqual(
      hub.notes({ q: "table_1" }).map((n) => n.id),
      ["n3"],
      "matches target",
    );
    assert.deepEqual(
      hub.notes({ q: "plan <a>" }).map((n) => n.id),
      ["n2", "n1"],
      "matches page title",
    );
    assert.deepEqual(
      hub.notes({ q: "%" }).map((n) => n.id),
      ["n1"],
      "LIKE wildcards are escaped",
    );
    assert.deepEqual(
      hub.notes({ q: "a_b" }).map((n) => n.id),
      ["n3"],
    );
    assert.deepEqual(
      hub.notes({ q: "a_c" }).map((n) => n.id),
      [],
    );
    assert.deepEqual(
      hub.notes({ project: findProject(hub.db, path.join(dir, "b"))?.id }).map((n) => n.id),
      ["n3"],
    );
    assert.deepEqual(
      hub.notes().map((n) => [n.id, n.project, n.project_id]),
      [
        ["n2", null, null],
        ["n3", "b", findProject(hub.db, path.join(dir, "b"))?.id],
        ["n1", null, null],
      ],
      "a page with no project reports null",
    );
    assert.equal(hub.notes({ limit: 1 }).length, 1);
  } finally {
    hub.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("hub index: an item field that is not a string does not stop later notes from being indexed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "austere-sync-"));
  const store = await SessionStore.open(dir);
  try {
    const s = store.ensure(path.join(dir, "plan.html"));
    store.addUserBatch(s, [{ kind: "annotation", id: "bad", target: { x: 1 }, note: { y: 2 } }]);
    store.addUserBatch(s, [{ kind: "message", id: "good", text: "LATER-NOTE" }]);
    assert.deepEqual(
      new Hub(store.db)
        .notes()
        .map((n) => n.id)
        .sort(),
      ["bad", "good"],
    );
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

/** A repository at `<dir>/shop` on main and its worktree `<dir>/shop-feat` on feat, as git lays them out. */
function shopWithWorktree(dir: string): { main: string; wt: string } {
  const main = path.join(dir, "shop");
  const wt = path.join(dir, "shop-feat");
  const gitdir = path.join(main, ".git", "worktrees", "shop-feat");
  fs.mkdirSync(gitdir, { recursive: true });
  fs.writeFileSync(path.join(main, ".git", "HEAD"), "ref: refs/heads/main\n");
  fs.writeFileSync(path.join(gitdir, "commondir"), "../..\n");
  fs.writeFileSync(path.join(gitdir, "HEAD"), "ref: refs/heads/feat\n");
  fs.writeFileSync(path.join(gitdir, "gitdir"), path.join(wt, ".git") + "\n");
  fs.mkdirSync(path.join(wt, "docs"), { recursive: true });
  fs.mkdirSync(path.join(main, "docs"), { recursive: true });
  fs.writeFileSync(path.join(wt, ".git"), `gitdir: ${gitdir}\n`);
  return { main, wt };
}

test("two worktrees holding docs/plan.html: one row, two chips, notes per copy, unanswered first", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-copies-")));
  const { main, wt } = shopWithWorktree(dir);
  const a = path.join(main, "docs", "plan.html");
  const b = path.join(wt, "docs", "plan.html");
  const other = path.join(main, "docs", "other.html");
  for (const f of [a, b, other]) fs.copyFileSync(FILE, f);
  const store = await SessionStore.open(fs.mkdtempSync(path.join(dir, "state-")));
  try {
    const sa = store.ensure(a);
    const sb = store.ensure(b);
    const so = store.ensure(other);
    store.addUserBatch(sa, [{ kind: "message", text: "only on main" }]);
    store.addUserBatch(sb, [{ kind: "annotation", target: "intro", note: "only on feat" }]);
    store.addUserBatch(sb, [{ kind: "message", text: "held for the owner" }], {
      author: "Ana",
      hold: true,
    });
    // The page with no notes had the latest activity, and still comes after the one with unanswered notes.
    store.db
      .prepare("UPDATE artifacts SET updated_at = ? WHERE id = ?")
      .run(Date.now() + 60_000, so.id);
    const hub = new Hub(store.db);
    const pages = hub.list();
    assert.equal(pages.length, 2);
    const plan = pages.find((p) => p.rel_path === "docs/plan.html");
    assert.ok(plan);
    assert.deepEqual(plan.copies.map((c) => [c.label, c.file]).sort(), [
      ["feat", b],
      ["main", a],
    ]);
    assert.equal(unanswered(plan), 3, "summed across copies, held notes included");
    assert.deepEqual(plan.copies.map((c) => [c.label, unanswered(c)]).sort(), [
      ["feat", 2],
      ["main", 1],
    ]);
    assert.deepEqual(
      hub.list({ limit: 1 }).map((p) => p.rel_path),
      ["docs/plan.html"],
      "the limit applies after the order",
    );
    assert.equal(
      pages.find((p) => p.rel_path === "docs/other.html")?.project_id,
      plan.project_id,
      "one project",
    );

    // Notes stay per copy.
    const notes = hub.notes();
    assert.deepEqual(
      notes.filter((n) => n.artifact_id === sa.id).map((n) => [n.text, n.label]),
      [["only on main", "main"]],
    );
    assert.deepEqual(
      notes
        .filter((n) => n.artifact_id === sb.id)
        .map((n) => [n.text, n.label])
        .sort(),
      [
        ["held for the owner", "feat"],
        ["only on feat", "feat"],
      ],
    );
    assert.equal(hub.notes({ project: plan.project_id! }).length, 3);
    assert.equal(
      hub.notes({ status: "unanswered" }).length,
      3,
      "the Notes view counts held notes as unanswered too",
    );

    const row = shellPages(hub, "open", () => false).find((p) => p.rel_path === "docs/plan.html")!;
    assert.deepEqual(row.copies.map((c) => c.label).sort(), ["feat", "main"]);
    assert.equal(row.unanswered, 3);
    assert.equal(row.status, "held", "a note held for the owner needs the owner");
    assert.equal(row.open_id, sb.id, "the row opens the copy its status is about");
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a page's title opens a copy that is still there, the newest one when every copy is gone", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-gone-copy-")));
  const { main, wt } = shopWithWorktree(dir);
  const a = path.join(main, "docs", "plan.html");
  const b = path.join(wt, "docs", "plan.html");
  for (const f of [a, b]) fs.copyFileSync(FILE, f);
  const store = await SessionStore.open(fs.mkdtempSync(path.join(dir, "state-")));
  try {
    const sa = store.ensure(a);
    const sb = store.ensure(b);
    // The worktree's copy is the newest, then its file is deleted.
    store.addUserBatch(sb, [{ kind: "message", text: "on feat" }], { at: Date.now() + 60_000 });
    fs.rmSync(b);
    const hub = new Hub(store.db);
    const titleLink = (): string => shellPages(hub, "open", () => false)[0].open_id;
    assert.equal(hub.list()[0].copies[0].id, sb.id, "the gone copy is the newest");
    assert.equal(titleLink(), sa.id);
    fs.rmSync(a);
    assert.equal(titleLink(), sb.id);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("archiving one of two copies names it, the copy that stays open and the notes that go with it; --every-copy takes both", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-archive-copies-")));
  const { main, wt } = shopWithWorktree(dir);
  const a = path.join(main, "docs", "plan.html");
  const b = path.join(wt, "docs", "plan.html");
  for (const f of [a, b]) fs.copyFileSync(FILE, f);
  const state = fs.mkdtempSync(path.join(dir, "state-"));
  const env = { ...ENV, AUSTERE_AXI_STATE_DIR: state, AUSTERE_AXI_PORT: String(await freePort()) };
  const store = await SessionStore.open(state);
  try {
    const sa = store.ensure(a);
    const sb = store.ensure(b);
    for (const text of ["one", "two", "three"]) store.addUserBatch(sa, [{ kind: "message", text }]);
    store.addUserBatch(sb, [{ kind: "message", text: "on feat" }]);
    const hub = new Hub(store.db);
    // A third worktree where the page was only checked, never opened for review: no list shows it.
    const fix = path.join(dir, "shop-fix");
    const fixGit = path.join(main, ".git", "worktrees", "shop-fix");
    fs.mkdirSync(fixGit, { recursive: true });
    fs.writeFileSync(path.join(fixGit, "commondir"), "../..\n");
    fs.writeFileSync(path.join(fixGit, "HEAD"), "ref: refs/heads/fix\n");
    fs.writeFileSync(path.join(fixGit, "gitdir"), path.join(fix, ".git") + "\n");
    fs.mkdirSync(path.join(fix, "docs"), { recursive: true });
    fs.writeFileSync(path.join(fix, ".git"), `gitdir: ${fixGit}\n`);
    const c = path.join(fix, "docs", "plan.html");
    fs.copyFileSync(FILE, c);
    hub.register({ id: sessionId(c), file: c });
    assert.equal(
      hub.list({ all: true })[0].copies.length,
      3,
      "the checked copy is a copy of the same page",
    );
    assert.equal(hub.archivePlan("000000000000"), null, "a copy the hub does not know");
    assert.deepEqual(
      hub.archivePlan(sa.id),
      {
        copy: "main",
        archived: [{ id: sa.id, file: a, copy: "main", unanswered: 3 }],
        others: [{ id: sb.id, file: b, copy: "feat", unanswered: 1 }],
      },
      "the checked copy neither goes nor is said to stay open",
    );
    assert.deepEqual(
      hub.archivePlan(sa.id, true)?.archived.map((c) => c.copy),
      ["main", "feat"],
    );
    assert.deepEqual(hub.archivePlan(sa.id, true)?.others, []);
  } finally {
    store.close();
  }
  try {
    // No server runs: the CLI writes hub.db itself, with the same plan.
    let r = await cliWith(env, "archive", a);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^status: archived$/m);
    assert.match(r.out, /^copy: main$/m, "names the copy it archived");
    assert.match(r.out, /^unanswered: 3$/m, "and the notes that go with it");
    assert.match(
      r.out,
      /still_open:\n\s+- file: [^\n]*shop-feat[^\n]*plan\.html"?\n\s+copy: feat\n\s+unanswered: 1\n/,
    );
    assert.match(
      r.out,
      /Only this copy \(main\) is archived.*3 unanswered notes go with it.*leave the hub's counts.*archive [^`]+plan\.html[^`]* --every-copy` archives them too/,
    );

    const reopened = await SessionStore.open(state);
    try {
      const hub = new Hub(reopened.db);
      const pages = hub.list();
      assert.deepEqual(
        pages.map((p) => p.copies.map((c) => c.label)),
        [["feat"]],
        "the row stays, with the copy that is still open",
      );
      assert.equal(unanswered(pages[0]), 1, "the archived copy's notes leave the counts");
      const [page] = shellPages(hub, "open", () => false);
      assert.equal(page.open_id, sessionId(b), "the row opens the copy that stays");
      assert.deepEqual(
        page.copies.map((c) => c.label),
        ["feat"],
        "neither the archived copy nor the checked one",
      );
    } finally {
      reopened.close();
    }

    assert.match((await cliWith(env, "unarchive", a)).out, /status: unarchived/);
    r = await cliWith(env, "archive", b, "--every-copy");
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Every copy of this page is archived/);
    assert.doesNotMatch(r.out, /still_open/);
    r = await cliWith(env, "hub", "list");
    assert.doesNotMatch(r.out, /plan\.html/, "no copy is left open");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("/hub/api: the owner's only (403 without the cookie, also from loopback, and with a reviewer's); no other site; shapes; archive and unarchive", async () => {
  const port = await freePort();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-api-"));
  // A share link needs an address to name: loopback, as for a test.
  const env = {
    ...ENV,
    AUSTERE_AXI_STATE_DIR: state,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_LINK_HOST: "127.0.0.1",
  };
  const work = workDir("austere-hub-api-work-");
  fs.mkdirSync(path.join(work, ".git"));
  const file = path.join(work, "plan.html");
  fs.copyFileSync(FILE, file);
  const two = workDir("austere-hub-api-two-");
  const call = (
    method: string,
    route: string,
    extra: Record<string, string> = {},
    body: unknown = undefined,
  ) => req(method, route, body, port, state, extra);
  try {
    assert.equal((await cliWith(env, file)).code, 0);
    const [page] = await hubPages(port, state);
    const id = page.open_id;
    await call(
      "POST",
      `/s/${id}/send`,
      {},
      {
        items: [
          { kind: "annotation", target: "intro", component: "TextContent", note: "say more" },
        ],
      },
    );
    const reads = [
      "/hub/api/pages",
      "/hub/api/pages?view=archived",
      "/hub/api/search?q=hello",
      `/hub/api/page/${id}`,
    ];
    const writes = [
      `/hub/api/page/${id}/archive`,
      `/hub/api/page/${id}/unarchive`,
      `/hub/api/page/${id}/move`,
    ];

    // Loopback is not the owner: no cookie, no data.
    const nobody = { cookie: "", "x-austere-key": "" };
    for (const route of reads) assert.equal((await call("GET", route, nobody)).status, 403, route);
    for (const route of writes)
      assert.equal((await call("POST", route, nobody, {})).status, 403, route);
    assert.equal((await call("GET", "/", nobody)).status, 403, "the shell itself");
    // A reviewer's device is not the owner either.
    const shared = JSON.parse(
      (await call("POST", "/api/share", {}, { file, name: "Ana" })).data,
    ) as { link: string };
    const ana = { cookie: await claimLink(port, shared.link), "x-austere-key": "" };
    assert.equal((await call("GET", `/s/${id}`, ana)).status, 200, "the reviewer reaches the page");
    for (const route of [...reads, "/"])
      assert.equal((await call("GET", route, ana)).status, 403, route);
    for (const route of writes)
      assert.equal(
        (await call("POST", route, { ...ana, origin: `http://127.0.0.1:${port}` }, {})).status,
        403,
        route,
      );
    // The owner's browser on another site's page: refused, GET included.
    for (const route of reads)
      assert.equal(
        (await call("GET", route, { origin: "https://evil.example" })).status,
        403,
        route,
      );
    for (const route of writes)
      assert.equal(
        (await call("POST", route, { origin: "https://evil.example" }, {})).status,
        403,
        route,
      );
    assert.equal(
      (await call("GET", "/hub/api/pages", { host: "evil.example" })).status,
      403,
      "Host allowlist",
    );
    assert.equal((await call("GET", "/hub/api/nothing")).status, 404);
    assert.equal((await call("POST", "/hub/api/pages", {}, {})).status, 405);

    // Shapes, as the owner.
    const json = async <T>(route: string): Promise<T> => {
      const r = await call("GET", route);
      assert.equal(r.status, 200, `${route}: ${r.data}`);
      return JSON.parse(r.data) as T;
    };
    const list = await json<PagesResponse>("/hub/api/pages");
    assert.deepEqual(
      list.projects.map((p) => p.name),
      [path.basename(work)],
      "the projects a page can go to",
    );
    assert.equal(list.missing, 0);
    const search = await json<{
      pages: ShellPage[];
      parts: { artifact_id: string; statement: string }[];
    }>("/hub/api/search?q=hello");
    assert.deepEqual(
      search.parts.map((p) => [p.artifact_id, p.statement]),
      [[id, "intro"]],
      "a part found by its text",
    );
    assert.deepEqual(
      (await json<{ pages: ShellPage[] }>("/hub/api/search?q=Checkout")).pages.map(
        (p) => p.open_id,
      ),
      [id],
      "a page found by its title",
    );
    const summary = await json<{
      id: string;
      title: string;
      rel_path: string;
      project: { name: string };
      copies: { id: string }[];
      unanswered: number;
    }>(`/hub/api/page/${id}`);
    assert.deepEqual(
      [
        summary.id,
        summary.title,
        summary.rel_path,
        summary.project.name,
        summary.copies.map((c) => c.id),
        summary.unanswered,
      ],
      [id, "Checkout plan", "plan.html", path.basename(work), [id], 1],
    );
    assert.equal((await call("GET", "/hub/api/page/000000000000")).status, 404);
    const open = await call("GET", `/hub/open/${id}?part=intro`);
    assert.equal(
      open.headers.location,
      `/s/${id}#part=intro`,
      "a search hit opens the page at its part",
    );
    assert.equal(
      (await call("GET", `/hub/open/${id}?part=${encodeURIComponent("a b<")}`)).headers.location,
      `/s/${id}`,
      "a part that is no statement name is dropped",
    );
    // The addresses of the screens before the one list lead to it.
    for (const old of ["/pages", "/notes?status=unanswered", "/inbox", "/projects"]) {
      const r = await call("GET", old);
      assert.deepEqual([r.status, r.headers.location], [302, "/"], old);
      assert.equal((await call("GET", old, ana)).status, 403, old);
    }
    assert.equal((await call("GET", "/?view=notes&device=d0000000000")).status, 200);

    // Archive from the shell: out of the list; Unarchive brings it back.
    const done = await call("POST", writes[0], { origin: `http://127.0.0.1:${port}` }, {});
    assert.deepEqual(JSON.parse(done.data), { ok: true, ids: [id] });
    assert.deepEqual(await hubPages(port, state), []);
    assert.deepEqual(
      (await hubPages(port, state, "archived")).map((p) => p.open_id),
      [id],
    );
    assert.equal(
      (await call("POST", `/s/${id}/send`, {}, { items: [{ kind: "message", text: "late" }] }))
        .status,
      409,
      "an archived page takes no notes",
    );
    assert.deepEqual(JSON.parse((await call("POST", writes[1], {}, {})).data), {
      ok: true,
      ids: [id],
    });
    assert.deepEqual(
      (await hubPages(port, state)).map((p) => p.open_id),
      [id],
    );
    assert.equal((await call("POST", "/hub/api/page/000000000000/archive", {}, {})).status, 404);

    // Undo reverses exactly what the action changed: a copy the owner archived before stays archived.
    const { main, wt } = shopWithWorktree(two);
    const [a, b] = [path.join(main, "docs", "plan.html"), path.join(wt, "docs", "plan.html")];
    for (const f of [a, b]) {
      fs.copyFileSync(FILE, f);
      assert.equal((await cliWith(env, f)).code, 0);
    }
    const [ida, idb] = [sessionId(a), sessionId(b)];
    assert.deepEqual(
      JSON.parse((await call("POST", `/hub/api/page/${ida}/archive`, {}, { ids: [ida] })).data),
      { ok: true, ids: [ida] },
      "the copy on main, on purpose",
    );
    const row = (await hubPages(port, state)).find((p) => p.rel_path === "docs/plan.html");
    assert.deepEqual(
      row?.copies.map((c) => c.id),
      [idb],
      "the row shows the copy that is open",
    );
    const archived = JSON.parse(
      (await call("POST", `/hub/api/page/${idb}/archive`, {}, {})).data,
    ) as { ids: string[] };
    assert.deepEqual(archived.ids, [idb], "Archive on the row: the open copy");
    assert.deepEqual(
      JSON.parse(
        (await call("POST", `/hub/api/page/${idb}/unarchive`, {}, { ids: archived.ids })).data,
      ),
      { ok: true, ids: [idb] },
      "Undo",
    );
    assert.deepEqual(
      (await hubPages(port, state, "archived"))
        .find((p) => p.rel_path === "docs/plan.html")
        ?.copies.map((c) => c.id),
      [ida],
      "main stays archived",
    );
    // Another tab archives the row's copy (ids of another page are ignored), then the row's Archive arrives:
    // it returns no copy it did not change, so its Undo cannot open one.
    assert.deepEqual(
      JSON.parse((await call("POST", `/hub/api/page/${idb}/archive`, {}, { ids: [id, idb] })).data)
        .ids,
      [idb],
      "ids of another page are ignored",
    );
    assert.deepEqual(
      JSON.parse((await call("POST", `/hub/api/page/${idb}/archive`, {}, {})).data).ids,
      [],
      "nothing left open to archive",
    );
    assert.deepEqual(
      JSON.parse((await call("POST", `/hub/api/page/${idb}/unarchive`, {}, { ids: [idb] })).data)
        .ids,
      [idb],
    );
    assert.deepEqual(
      JSON.parse((await call("POST", `/hub/api/page/${idb}/unarchive`, {}, { ids: [idb] })).data)
        .ids,
      [],
      "already open: unchanged",
    );

    // Move to a project: every copy goes, it sticks when a copy is opened again, "No project" is not "no move", Undo restores exactly.
    const { projects } = await json<PagesResponse>("/hub/api/pages");
    const [shop, other] = [
      projects.find((p) => p.name === "shop")?.id,
      projects.find((p) => p.name === path.basename(work))?.id,
    ];
    assert.ok(shop && other && shop !== other);
    const plan = async (): Promise<ShellPage | undefined> =>
      (await hubPages(port, state)).find((p) => p.rel_path === "docs/plan.html");
    const move = (copy: string, body: unknown) =>
      call("POST", `/hub/api/page/${copy}/move`, { origin: `http://127.0.0.1:${port}` }, body);
    assert.equal((await plan())?.project_id, shop);
    const moved = JSON.parse((await move(idb, { move: { project: other } })).data);
    assert.deepEqual(moved, { ok: true, move: { project: other }, previous: null, project: other });
    assert.equal((await plan())?.project_id, other, "the page moved");
    assert.deepEqual(
      (await hubPages(port, state, "archived")).map((p) => [p.copies[0].id, p.project_id]),
      [[ida, other]],
      "with both copies, the archived one too",
    );
    assert.equal((await cliWith(env, b)).code, 0, "opened again");
    assert.equal((await plan())?.project_id, other, "a move sticks when a copy is opened again");
    // "No project" is a move; Undo of it goes back to the move before, and of the first move to none at all.
    const none = JSON.parse((await move(ida, { move: { project: null } })).data);
    assert.deepEqual(none, {
      ok: true,
      move: { project: null },
      previous: { project: other },
      previous_name: path.basename(work),
      project: null,
    });
    assert.equal((await plan())?.project_id, null);
    assert.equal((await cliWith(env, b)).code, 0);
    assert.equal((await plan())?.project_id, null, "not taken back by the folder rules");
    const undoNone = JSON.parse((await move(idb, { move: none.previous })).data);
    assert.deepEqual(undoNone.move, { project: other });
    assert.equal((await plan())?.project_id, other);
    const undoMove = JSON.parse((await move(idb, { move: moved.previous })).data);
    assert.deepEqual([undoMove.move, undoMove.previous], [null, { project: other }]);
    assert.ok(undoMove.previous_name, "Undo of a move out of a project knows its name");
    assert.equal(undoMove.project, shop, "no move: the folder rules decide");
    assert.equal((await plan())?.project_id, shop);
    assert.equal((await cliWith(env, b)).code, 0);
    assert.equal((await plan())?.project_id, shop, "not pinned to a project either");
    // Undo of a move from "No project" restores "No project", not "no move".
    await move(idb, { move: { project: null } });
    const fromNone = JSON.parse((await move(idb, { move: { project: other } })).data);
    assert.deepEqual(fromNone.previous, { project: null });
    await move(idb, { move: fromNone.previous });
    assert.equal((await plan())?.project_id, null);
    await move(idb, { move: null });

    // To a new project, offered while a page is in it.
    const named = async (): Promise<string[]> =>
      (await json<PagesResponse>("/hub/api/pages")).projects.map((p) => p.name);
    const made = JSON.parse((await move(idb, { move: { name: " Trips " } })).data);
    assert.match(made.move.project, /^[0-9a-f]{12}$/);
    assert.equal((await plan())?.project, "Trips");
    assert.ok((await named()).includes("Trips"));
    assert.equal((await cliWith(env, "project", "list")).code, 0, "a project with no folder lists");
    await move(idb, { move: made.previous });
    assert.ok(!(await named()).includes("Trips"), "Undo leaves no empty project behind");
    assert.equal((await move(idb, { move: made.move })).status, 404, "gone with its last page");
    const again = JSON.parse((await move(idb, { move: { ...made.move, name: "Trips" } })).data);
    assert.deepEqual(again.move, made.move, "Undo brings back the same one, and who may open it");
    // One that is there is never joined by its name: the people let into it would see the page.
    const taken = await move(idb, { move: { name: "SHOP" } });
    assert.equal(taken.status, 400);
    assert.match(taken.data, /There is a project named SHOP already/);
    assert.equal((await plan())?.project, "Trips");
    assert.equal((await move(idb, { move: { project: "../x", name: "New" } })).status, 400);
    assert.equal((await move(idb, { move: { project: 123456789012, name: "New" } })).status, 400);
    for (const name of [" ", "x".repeat(81), "0123456789ab"])
      assert.equal((await move(idb, { move: { name } })).status, 400, name);
    await move(idb, { move: null });

    // Refusals: an unknown project and an unknown copy are 404, a body that is not a move is 400, and nothing changes.
    assert.equal((await move(idb, { move: { project: "nope" } })).status, 404);
    assert.equal((await move("000000000000", { move: { project: other } })).status, 404);
    for (const bad of [
      {},
      { move: 5 },
      { move: "x" },
      { move: [] },
      { move: {} },
      { move: { project: 3 } },
    ])
      assert.equal((await move(idb, bad)).status, 400, JSON.stringify(bad));
    assert.equal(
      (await call("GET", `/hub/api/page/${idb}/move`, { origin: `http://127.0.0.1:${port}` }))
        .status,
      405,
    );
    assert.equal((await plan())?.project_id, shop, "refusals changed nothing");
  } finally {
    await cliWith(env, "stop");
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    fs.rmSync(two, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("the owner's /s/<id> is the owner's app at that page, a reviewer's the review page; /s/<id>/boot is the owner's only, opens a copy the hub knows, and a preload changes nothing", async () => {
  const port = await freePort();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-boot-"));
  // A share link needs an address to name: loopback, as for a test.
  const env = {
    ...ENV,
    AUSTERE_AXI_STATE_DIR: state,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_LINK_HOST: "127.0.0.1",
  };
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-boot-work-")));
  fs.mkdirSync(path.join(work, ".git"));
  // plan is under review; later, gone and quiet are only checked: the hub knows them, no review holds them.
  const [file, later, gone, quiet] = ["plan", "later", "gone", "quiet"].map((n) => {
    const f = path.join(work, `${n}.html`);
    fs.copyFileSync(FILE, f);
    return f;
  });
  const [id, laterId, goneId, quietId] = [file, later, gone, quiet].map(sessionId);
  const call = (route: string, extra: Record<string, string> = {}) =>
    req("GET", route, undefined, port, state, extra);
  const site = { origin: `http://127.0.0.1:${port}` };
  type Boot = {
    id: string;
    title: string;
    file: string;
    viewer: { role: string };
    artifactUrl: string;
  };
  const inlined = (html: string): Boot =>
    JSON.parse(/window\.__AUSTERE__=(\{.*?\})<\/script>/.exec(html)![1]) as Boot;
  const boot = async (route: string, extra: Record<string, string> = site): Promise<Boot> => {
    const r = await call(route, extra);
    assert.equal(r.status, 200, `${route}: ${r.data}`);
    assert.equal(r.headers["cache-control"], "no-store");
    return (JSON.parse(r.data) as { boot: Boot }).boot;
  };
  try {
    for (const f of [later, gone, quiet]) assert.equal((await cliWith(env, "check", f)).code, 0);
    assert.equal((await cliWith(env, file)).code, 0);

    // The owner's page is the owner's app (the hub's document) with this page's boot inlined.
    const page = await call(`/s/${id}`);
    assert.equal(page.status, 200);
    assert.match(page.data, /<title>Checkout plan · austere<\/title>/);
    assert.match(page.data, /\/__austere\/chrome\/shell\.js/);
    assert.match(page.data, /window\.__AUSTERE_HUB__=/);
    assert.doesNotMatch(page.data, /chrome\/chrome\.js/);
    const first = inlined(page.data);
    assert.deepEqual([first.id, first.file, first.viewer.role], [id, file, "owner"]);
    assert.doesNotMatch((await call("/")).data, /window\.__AUSTERE__=/, "the hub opens no page");

    // /boot: the same boot, whose frame opens without a cookie.
    const owned = await boot(`/s/${id}/boot`);
    assert.deepEqual(owned, first);
    assert.ok(owned.artifactUrl.startsWith(`/s/${id}/a/`));
    assert.equal((await call(owned.artifactUrl, { cookie: "" })).status, 200);
    assert.equal(
      (await call(`/s/${id}/boot`, { origin: "https://evil.example" })).status,
      403,
      "never for another site, GET included",
    );
    const nobody = { cookie: "", "x-austere-key": "" };
    assert.equal((await call(`/s/${id}/boot`, nobody)).status, 403, "loopback is not the owner");

    // A reviewer keeps the review page alone, and never gets the owner's boot: not with the owner cookie too.
    const shared = JSON.parse(
      (await req("POST", "/api/share", { file, name: "Ana" }, port, state)).data,
    ) as { link: string };
    const ana = await claimLink(port, shared.link);
    const theirs = await call(`/s/${id}`, { cookie: ana });
    assert.equal(theirs.status, 200);
    assert.match(theirs.data, /\/__austere\/chrome\/chrome\.js/);
    assert.doesNotMatch(theirs.data, /shell\.js|__AUSTERE_HUB__/);
    assert.deepEqual(
      [inlined(theirs.data).viewer.role, inlined(theirs.data).file],
      ["reviewer", ""],
    );
    for (const cookie of [ana, `${ownerHeaders(state).cookie}; ${ana}`]) {
      const r = await call(`/s/${id}/boot`, { ...site, cookie });
      assert.equal(r.status, 403, cookie);
      assert.deepEqual(JSON.parse(r.data), { error: "owner only" });
    }

    // A copy the hub knows but no review holds: a preload or a reviewer makes nothing; the owner's boot opens it.
    assert.equal((await call(`/s/${laterId}`)).status, 404);
    const preloaded = await call(`/s/${laterId}/boot?preload=1`, site);
    assert.equal(preloaded.status, 404);
    assert.deepEqual(JSON.parse(preloaded.data), { error: "no such page" });
    // A reviewer is refused before anything is looked up or recorded.
    for (const route of [`/s/${laterId}/boot?preload=1`, `/s/${laterId}/boot`]) {
      const r = await call(route, { ...site, cookie: ana });
      assert.equal(r.status, 403, route);
      assert.deepEqual(JSON.parse(r.data), { error: "owner only" });
    }
    assert.equal((await call(`/s/${laterId}`)).status, 404, "still not held");
    const opened = await boot(`/s/${laterId}/boot`);
    assert.deepEqual([opened.id, opened.file], [laterId, later]);
    assert.equal((await call(`/s/${laterId}`)).status, 200, "held now");
    assert.ok((await hubPages(port, state)).some((p) => p.open_id === laterId));

    // Its file gone: 410, as /hub/open answers.
    fs.rmSync(gone);
    const missing = await call(`/s/${goneId}/boot`, site);
    assert.equal(missing.status, 410);
    assert.deepEqual(JSON.parse(missing.data), { missing: true });
    // A copy a review holds whose file then goes: 410 too, a preload included (it only reads the disk), and the
    // frame's own answer is a page that paints its own canvas.
    const frameUrl = opened.artifactUrl;
    fs.rmSync(later);
    for (const route of [`/s/${laterId}/boot`, `/s/${laterId}/boot?preload=1`]) {
      const r = await call(route, site);
      assert.equal(r.status, 410, route);
      assert.deepEqual(JSON.parse(r.data), { missing: true });
    }
    const frame = await call(frameUrl);
    assert.equal(frame.status, 404);
    assert.match(String(frame.headers["content-type"]), /^text\/html/);
    assert.match(frame.data, /<meta name="color-scheme" content="light dark">/);

    // A preload reads no file: a copy held but not watched keeps its stored title until a boot watches it.
    assert.equal((await call(`/hub/open/${quietId}`)).status, 302, "held, not watched");
    fs.writeFileSync(
      quiet,
      fs.readFileSync(quiet, "utf8").replace("<title>Checkout plan", "<title>Shipping plan"),
    );
    assert.equal((await boot(`/s/${quietId}/boot?preload=1`)).title, "Checkout plan");
    assert.equal((await boot(`/s/${quietId}/boot`)).title, "Shipping plan");
  } finally {
    await cliWith(env, "stop");
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a 0.10.4 hub.db opens: a repo and its worktree become one project with two roots", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-migrate-")));
  const { main, wt } = shopWithWorktree(dir);
  for (const f of [path.join(main, "docs", "plan.html"), path.join(wt, "docs", "plan.html")])
    fs.copyFileSync(FILE, f);
  const file = path.join(dir, "hub.db");
  fs.copyFileSync(path.join(import.meta.dirname, "fixtures", "hub-0.10.4.db"), file);
  try {
    // The fixture names its folders /FIXTURE/...; point them at this machine's temp dir, in the old schema.
    const old = new DatabaseSync(file);
    assert.ok(
      !old
        .prepare("PRAGMA table_info(artifacts)")
        .all()
        .some((c) => c.name === "project_id"),
      "the fixture has the 0.10.4 schema",
    );
    old
      .prepare(
        "UPDATE artifacts SET file = replace(file, '/FIXTURE', ?), project = replace(project, '/FIXTURE', ?)",
      )
      .run(dir, dir);
    old.close();

    const db = await openDatabase(file);
    const hub = new Hub(db);
    try {
      const projects = hub.projects();
      assert.deepEqual(
        projects.map((p) => [p.name, p.roots]),
        [["shop", [main, wt]]],
      );
      assert.deepEqual(
        (
          db.prepare("SELECT kind FROM project_roots ORDER BY root").all() as { kind: string }[]
        ).map((r) => r.kind),
        ["git", "worktree"],
      );
      const all = hub.list({ all: true });
      const plan = all.find((p) => p.rel_path === "docs/plan.html");
      assert.deepEqual(plan?.copies.map((c) => c.label).sort(), ["feat", "main"]);
      assert.ok(all.some((p) => p.rel_path === "docs/checked.html"));
      // Default list: the check-only page is hidden, and the copy closed under 0.10.4 is archived.
      assert.deepEqual(
        hub.list().map((p) => [p.rel_path, p.copies.map((c) => c.label)]),
        [["docs/plan.html", ["main"]]],
      );
      assert.deepEqual(
        hub
          .notes()
          .map((n) => n.text)
          .sort(),
        ["on feat", "on main"],
        "notes survive",
      );
      // The session registry's tables are there, with the columns the design note names.
      const tables = (
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('agent_sessions', 'page_sessions') ORDER BY name",
          )
          .all() as { name: string }[]
      ).map((r) => r.name);
      assert.deepEqual(tables, ["agent_sessions", "page_sessions"]);
      const columns = (table: string) =>
        (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
      assert.deepEqual(columns("agent_sessions"), [
        "id",
        "harness",
        "session_id",
        "session_file",
        "cwd",
        "model",
        "parent_id",
        "parent_kind",
        "pid",
        "pid_start",
        "first_seen",
        "last_seen",
        "title",
        "start_cwd",
        "started_at",
      ]);
      assert.deepEqual(columns("page_sessions"), ["artifact_id", "agent_session_id", "role", "at"]);
      // Access requests and where they are on (off everywhere: no rows).
      assert.deepEqual(columns("access_requests"), [
        "id",
        "name",
        "page",
        "secret_hash",
        "status",
        "addr",
        "host",
        "user_agent",
        "verified_login",
        "ts_device",
        "device_id",
        "created_at",
        "decided_at",
      ]);
      assert.deepEqual(columns("access_settings"), ["scope", "scope_id", "requests"]);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM access_settings").get()?.n, 0);
    } finally {
      hub.close();
    }
    // A 0.10.4 CLI sharing the migrated hub.db closes the main copy: it writes closed_at only. By id:
    // the fixture's paths keep their `/` separators after the rewrite, so a joined path misses on Windows.
    const shared = new DatabaseSync(file);
    try {
      assert.equal(
        Number(
          shared
            .prepare("UPDATE artifacts SET closed_at = 1 WHERE id = ? AND archived_at IS NULL")
            .run("e050da28afb0").changes,
        ),
        1,
      );
    } finally {
      shared.close();
    }
    const again = await Hub.open(file);
    try {
      assert.deepEqual(
        again.list(),
        [],
        "closed under 0.10.4 after the migration: archived on the next open",
      );
      assert.deepEqual(
        again.list({ archived: true }).map((p) => p.copies.map((c) => c.label).sort()),
        [["feat", "main"]],
      );
    } finally {
      again.close();
    }
  } finally {
    // Windows may still hold hub.db's WAL files for a moment: a failed cleanup must not hide the test's own error.
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch (err) {
      if (process.platform !== "win32") throw err;
    }
  }
});

test("a 0.10.4 page ended but not closed, with an unread note: listed, not archived, and the note reaches the next poll", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-migrate-ended-")));
  const { main, wt } = shopWithWorktree(dir);
  for (const f of [path.join(main, "docs", "plan.html"), path.join(wt, "docs", "plan.html")])
    fs.copyFileSync(FILE, f);
  fs.copyFileSync(
    path.join(import.meta.dirname, "fixtures", "hub-0.10.4.db"),
    path.join(dir, "hub.db"),
  );
  try {
    // In 0.10.4 terms: the feat copy's review was ended (Send & End) and never closed, and its note is unread.
    const old = new DatabaseSync(path.join(dir, "hub.db"));
    old
      .prepare(
        "UPDATE artifacts SET file = replace(file, '/FIXTURE', ?), project = replace(project, '/FIXTURE', ?)",
      )
      .run(dir, dir);
    const feat = old.prepare("SELECT id FROM artifacts WHERE file LIKE '%shop-feat%'").get() as {
      id: string;
    };
    old
      .prepare("UPDATE artifacts SET ended_at = 1, closed_at = NULL, acked_seq = 0 WHERE id = ?")
      .run(feat.id);
    old.close();

    const store = await SessionStore.open(dir);
    try {
      const hub = new Hub(store.db);
      assert.deepEqual(
        hub.list().map((p) => p.copies.map((c) => c.label).sort()),
        [["feat", "main"]],
        "ended is not archived: both copies are listed",
      );
      assert.ok(hub.notes({ status: "unanswered" }).some((n) => n.text === "on feat"));
      const s = store.get(feat.id);
      assert.ok(s, "the copy is a review page");
      assert.deepEqual(
        store.after(s, s.ackedSeq).flatMap((e) => e.items.map((it) => it.text ?? it.note)),
        ["on feat"],
        "the next poll gets the unread note",
      );
    } finally {
      store.close();
    }
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch (err) {
      if (process.platform !== "win32") throw err;
    }
  }
});

test("a 0.10.4 hub.db whose folders are gone: its roots are kept as git roots, and a re-key leaves the pages in their projects", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-migrate-gone-")));
  const file = path.join(dir, "hub.db");
  fs.copyFileSync(path.join(import.meta.dirname, "fixtures", "hub-0.10.4.db"), file);
  try {
    // The fixture's folders are pointed at this temp dir, where they were never made.
    const old = new DatabaseSync(file);
    old
      .prepare(
        "UPDATE artifacts SET file = replace(file, '/FIXTURE', ?), project = replace(project, '/FIXTURE', ?)",
      )
      .run(dir, dir);
    old.close();
    const hub = await Hub.open(file);
    try {
      const shape = () =>
        listProjects(hub.db).map((p) => [
          p.name,
          p.pages,
          p.roots.map((r) => `${path.relative(dir, r.root)} (${r.kind})`),
        ]);
      assert.deepEqual(shape(), [
        ["shop", 2, ["shop (git)"]],
        ["shop-feat", 1, ["shop-feat (git)"]],
      ]);
      // A page in the folder above: a guessed root there takes in guessed roots below it, never these.
      fs.writeFileSync(path.join(dir, "readme.html"), "<title>r</title>");
      hub.register({ id: "dddddddddddd", file: path.join(dir, "readme.html") });
      assert.deepEqual(
        shape().filter((p) => p[0] !== path.basename(dir)),
        [
          ["shop", 2, ["shop (git)"]],
          ["shop-feat", 1, ["shop-feat (git)"]],
        ],
      );
      // The review's repro: a merge re-keys every page of both projects.
      mergeProjects(hub.db, "shop", "shop-feat");
      assert.deepEqual(
        shape().filter((p) => p[0] !== path.basename(dir)),
        [["shop", 2, ["shop (git)", "shop-feat (git)"]]],
      );
      assert.deepEqual(
        hub
          .list({ all: true })
          .filter((p) => p.project === "shop")
          .map((p) => [p.rel_path, p.copies.length])
          .sort(),
        [
          ["docs/checked.html", 1],
          ["docs/plan.html", 2],
        ],
      );
    } finally {
      hub.close();
    }
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch (err) {
      if (process.platform !== "win32") throw err;
    }
  }
});

test("project add and forget-root say what they did: forget-root names where pages went", async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-project-cli-state-"));
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-project-cli-work-")));
  const env = { ...ENV, AUSTERE_AXI_STATE_DIR: state, AUSTERE_AXI_PORT: String(await freePort()) };
  try {
    const notes = path.join(work, "notes");
    const shop = path.join(work, "shop");
    fs.mkdirSync(path.join(shop, ".git"), { recursive: true });
    const hub = await Hub.open(path.join(state, "hub.db"));
    try {
      for (const [id, f] of [
        ["aaaaaaaaaaaa", path.join(notes, "a", "x.html")],
        ["bbbbbbbbbbbb", path.join(notes, "b", "x.html")],
        ["cccccccccccc", path.join(shop, "x.html")],
      ]) {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, "<title>x</title>");
        hub.register({ id, file: f });
      }
    } finally {
      hub.close();
    }
    const added = await cliWith(env, "project", "add", notes);
    assert.equal(added.code, 0, added.out);
    assert.match(added.out, /status: added/);

    const forgot = await cliWith(env, "project", "forget-root", shop);
    assert.equal(forgot.code, 0, forgot.out);
    assert.match(forgot.out, /status: found again/);
    assert.match(forgot.out, /went/);
    assert.match(forgot.out, /has a \.git, so it is a root again at once/);

    const empty = await cliWith(env, "project", "rename", "notes", "");
    assert.equal(empty.code, 1, empty.out);
    assert.match(empty.out, /cannot be empty/);
  } finally {
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("hub.db from 0.39.0 (schema 12) and from 0.44.0 (27) opens at the current schema: notes stay, and so do the card and chat tables", async () => {
  for (const from of [12, 27]) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-migrate-cards-")));
    const file = path.join(dir, "hub.db");
    try {
      const old = await openDatabase(file);
      old
        .prepare(
          "INSERT INTO artifacts (id, file, project, title, created_at, updated_at, reviewed) VALUES ('aaaaaaaaaaaa', ?, ?, 'A', 1, 1, 1)",
        )
        .run(path.join(dir, "a.html"), dir);
      old.exec(
        "INSERT INTO items (id, artifact_id, entry_id, at, kind, target, text, status, data) VALUES ('n1', 'aaaaaaaaaaaa', 'n1', 1, 'message', NULL, 'keep me', 'open', '{}')",
      );
      if (from === 27)
        old.exec(
          "CREATE TABLE cards (id TEXT PRIMARY KEY, title TEXT NOT NULL); INSERT INTO cards VALUES ('c1', 'Ship it?'); CREATE TABLE chat_sessions (id TEXT PRIMARY KEY); INSERT INTO chat_sessions VALUES ('s1')",
        );
      old.exec(`PRAGMA user_version = ${from}`);
      old.close();
      const hub = await Hub.open(file);
      try {
        assert.equal(hub.db.prepare("PRAGMA user_version").get()?.user_version, SCHEMA_VERSION);
        // Above what every 0.40.0 to 0.44.0 build wrote.
        assert.ok(SCHEMA_VERSION >= 28);
        assert.equal(hub.notes({ artifact: "aaaaaaaaaaaa" })[0].text, "keep me");
        const cards = hub.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'cards'").get();
        assert.equal(cards != null, from === 27, "cards tables are left alone, never made");
        if (from === 27) {
          assert.equal(hub.db.prepare("SELECT title FROM cards").get()?.title, "Ship it?");
          assert.equal(hub.db.prepare("SELECT id FROM chat_sessions").get()?.id, "s1");
        }
      } finally {
        hub.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  }
});

test("a schema 9 hub.db upgrades to 10: page_moves appears, data stays (the pins of 0.46.0 too), a move works and survives a reopen", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-migrate-moves-")));
  const file = path.join(dir, "hub.db");
  try {
    const old = await openDatabase(file);
    old.exec("DROP TABLE page_moves");
    old
      .prepare(
        "INSERT INTO artifacts (id, file, project, title, created_at, updated_at, reviewed) VALUES ('aaaaaaaaaaaa', ?, ?, 'A', 1, 1, 1)",
      )
      .run(path.join(dir, "a.html"), dir);
    old
      .prepare(
        "INSERT INTO items (id, artifact_id, entry_id, at, kind, target, text, status, data) VALUES ('n1', 'aaaaaaaaaaaa', 'n1', 1, 'message', NULL, 'keep me', 'open', '{}')",
      )
      .run();
    old.exec(
      "CREATE TABLE pins (page_id TEXT PRIMARY KEY, position INTEGER NOT NULL, pinned_at INTEGER NOT NULL); INSERT INTO pins VALUES ('aaaaaaaaaaaa', 0, 1)",
    );
    old.exec("PRAGMA user_version = 9");
    old.close();
    for (const pass of [1, 2]) {
      const hub = await Hub.open(file);
      try {
        assert.equal(
          hub.db.prepare("PRAGMA user_version").get()?.user_version,
          SCHEMA_VERSION,
          `pass ${pass}`,
        );
        assert.ok(
          hub.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'page_moves'").get(),
          "the page_moves table",
        );
        assert.equal(hub.notes({ artifact: "aaaaaaaaaaaa" })[0].text, "keep me");
        const page = hub.artifact("aaaaaaaaaaaa")?.page_id;
        assert.ok(page);
        assert.equal(hub.db.prepare("SELECT page_id FROM pins").get()?.page_id, "aaaaaaaaaaaa");
        if (pass === 1)
          assert.deepEqual(hub.movePage("aaaaaaaaaaaa", { project: null }), {
            previous: null,
            move: { project: null },
          });
        assert.deepEqual(
          hub.db
            .prepare("SELECT page_id, project_id FROM page_moves")
            .all()
            .map((r) => ({ ...r })),
          [{ page_id: page, project_id: null }],
          `the move is there on pass ${pass}`,
        );
      } finally {
        hub.close();
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a moved page: every copy goes, open files it there, 'No project' is not 'no move', Undo restores exactly", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-moves-")));
  const { main, wt } = shopWithWorktree(dir);
  const elsewhere = path.join(dir, "other");
  fs.mkdirSync(path.join(elsewhere, ".git"), { recursive: true });
  const state = fs.mkdtempSync(path.join(dir, "state-"));
  const was = process.env.AUSTERE_AXI_STATE_DIR;
  process.env.AUSTERE_AXI_STATE_DIR = state;
  const store = await SessionStore.open(state);
  try {
    const file = (root: string): string => {
      const f = path.join(root, "docs", "plan.html");
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.copyFileSync(FILE, f);
      return f;
    };
    const [fa, fb, fo] = [file(main), file(wt), file(elsewhere)];
    const [a, b] = [store.ensure(fa), store.ensure(fb)];
    store.ensure(fo);
    const hub = new Hub(store.db);
    const projectOf = (id: string): string | null => hub.artifact(id)?.project_id ?? null;
    const shop = projectOf(a.id);
    const other = projectOf(sessionId(fo));
    assert.ok(shop && other && shop !== other);
    assert.equal(projectOf(b.id), shop);
    const page = hub.artifact(a.id)?.page_id;
    const rows = (): number =>
      Number(hub.db.prepare("SELECT COUNT(*) AS n FROM page_moves").get()?.n);
    // What opening a copy again does: register (the server, the CLI).
    const reopen = (): void => {
      hub.db.prepare("UPDATE artifacts SET project_id = NULL, root = NULL").run();
      hub.register({ id: a.id, file: fa });
      hub.register({ id: b.id, file: fb });
    };
    assert.equal(hub.movePage("000000000000", { project: other }), "unknown");
    assert.equal(hub.movePage(a.id, { project: "nope" }), "no project");
    assert.equal(rows(), 0, "a refusal records nothing");

    const first = hub.movePage(a.id, { project: other });
    assert.deepEqual(first, { previous: null, move: { project: other } });
    assert.deepEqual([projectOf(a.id), projectOf(b.id)], [other, other], "every copy");
    assert.equal(hub.artifact(a.id)?.page_id, page, "the page keeps its id");
    reopen();
    assert.deepEqual([projectOf(a.id), projectOf(b.id)], [other, other], "open: the move wins");

    const none = hub.movePage(b.id, { project: null });
    assert.deepEqual(none, { previous: { project: other }, move: { project: null } });
    reopen();
    assert.deepEqual(
      [projectOf(a.id), projectOf(b.id)],
      [null, null],
      "open: not taken back by the folder rules",
    );

    // Undo of "No project" -> the move before; of a first move -> no move at all (the folder rules decide).
    assert.ok(typeof none === "object" && typeof first === "object");
    assert.deepEqual(hub.movePage(a.id, none.previous), {
      previous: { project: null },
      move: { project: other },
    });
    const undo = hub.movePage(a.id, first.previous);
    assert.deepEqual(undo, { previous: { project: other }, move: null });
    assert.equal(rows(), 0, "no row: not pinned to its folder's project");
    assert.deepEqual([projectOf(a.id), projectOf(b.id)], [shop, shop]);
    reopen();
    assert.deepEqual([projectOf(a.id), projectOf(b.id)], [shop, shop]);

    // From "No project", Undo is "No project" again.
    hub.movePage(a.id, { project: null });
    const back = hub.movePage(a.id, { project: other });
    assert.ok(typeof back === "object");
    hub.movePage(a.id, back.previous);
    assert.deepEqual([projectOf(a.id), projectOf(b.id)], [null, null]);
    assert.equal(rows(), 1, "a move to No project is a row");
  } finally {
    if (was === undefined) delete process.env.AUSTERE_AXI_STATE_DIR;
    else process.env.AUSTERE_AXI_STATE_DIR = was;
    store.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a schema 7 hub.db upgrades: guessed folder roots and the projects left without roots go, their pages keep notes, git and assigned projects stay", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-migrate-folders-")));
  const file = path.join(dir, "hub.db");
  const at = (...p: string[]): string => path.join(dir, ...p);
  try {
    const old = await openDatabase(file);
    const project = old.prepare("INSERT INTO projects (id, name, created_at) VALUES (?, ?, 1)");
    const root = old.prepare(
      "INSERT INTO project_roots (root, project_id, kind, created_at) VALUES (?, ?, ?, 1)",
    );
    const page = old.prepare("INSERT INTO pages (id, project_id, rel_path) VALUES (?, ?, ?)");
    const artifact = old.prepare(
      "INSERT INTO artifacts (id, file, project, title, created_at, updated_at, reviewed, project_id, root, page_id) VALUES (?, ?, ?, ?, 1, 1, 1, ?, ?, ?)",
    );
    // guessed: a project of one folder root. mixed: a folder root and an assigned root. shop: git. docs: assigned.
    for (const [id, name] of [
      ["guessed000000", "notes"],
      ["mixed0000000", "mixed"],
      ["shop00000000", "shop"],
      ["docs00000000", "docs"],
    ])
      project.run(id, name);
    root.run(at("notes"), "guessed000000", "folder");
    root.run(at("mixed", "loose"), "mixed0000000", "folder");
    root.run(at("mixed", "kept"), "mixed0000000", "assigned");
    root.run(at("shop"), "shop00000000", "git");
    root.run(at("docs"), "docs00000000", "assigned");
    const pageOf = (id: string, rel: string): string => {
      page.run(`${id}-${rel}`.slice(0, 12), id, rel);
      return `${id}-${rel}`.slice(0, 12);
    };
    const place = (id: string, name: string, projectId: string, rootDir: string): void => {
      artifact.run(
        id,
        at(rootDir, name),
        at(rootDir),
        name,
        projectId,
        at(rootDir),
        pageOf(projectId, name),
      );
    };
    place("aaaaaaaaaaaa", "a.html", "guessed000000", "notes");
    place("bbbbbbbbbbbb", "b.html", "mixed0000000", "mixed/loose");
    place("cccccccccccc", "c.html", "shop00000000", "shop");
    place("dddddddddddd", "d.html", "docs00000000", "docs");
    old
      .prepare(
        "INSERT INTO items (id, artifact_id, entry_id, at, kind, target, text, status, data) VALUES ('n1', 'aaaaaaaaaaaa', 'n1', 1, 'message', NULL, 'keep me', 'open', '{}')",
      )
      .run();
    old.exec("PRAGMA user_version = 7");
    old.close();

    for (const pass of [1, 2]) {
      const hub = await Hub.open(file);
      try {
        assert.deepEqual(
          listProjects(hub.db).map((p) => [
            p.name,
            p.roots.map((r) => `${path.relative(dir, r.root).replaceAll("\\", "/")} (${r.kind})`),
          ]),
          [
            ["docs", ["docs (assigned)"]],
            ["mixed", ["mixed/kept (assigned)"]],
            ["shop", ["shop (git)"]],
          ],
          `pass ${pass}`,
        );
        const where = (id: string) => {
          const a = hub.artifact(id)!;
          return [a.project_id, a.root, a.page_id];
        };
        assert.deepEqual(where("aaaaaaaaaaaa"), [null, null, pageIdOf("", at("notes", "a.html"))]);
        assert.deepEqual(where("bbbbbbbbbbbb"), [
          null,
          null,
          pageIdOf("", at("mixed/loose/b.html")),
        ]);
        assert.equal(hub.artifact("cccccccccccc")!.project_id, "shop00000000");
        assert.equal(hub.artifact("cccccccccccc")!.root, at("shop"));
        assert.equal(hub.artifact("dddddddddddd")!.project_id, "docs00000000");
        assert.equal(hub.notes({ artifact: "aaaaaaaaaaaa" })[0].text, "keep me");
        assert.equal(hub.notes({ artifact: "aaaaaaaaaaaa" })[0].project, null);
        assert.equal(
          hub.db
            .prepare(
              "SELECT COUNT(*) AS n FROM pages WHERE project_id IN ('guessed000000', 'mixed0000000')",
            )
            .get()?.n,
          0,
          "their page rows are gone",
        );
        assert.equal(hub.db.prepare("PRAGMA user_version").get()?.user_version, SCHEMA_VERSION);
      } finally {
        hub.close();
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a 0.11.0 hub.db opens: a review closed under 0.11.0 is archived once", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "austere-migrate-closed-"));
  const file = path.join(dir, "hub.db");
  try {
    // 0.11.0 already has archived_at, so the column check no longer copies closed_at.
    const db = await openDatabase(file);
    const insert = db.prepare(
      "INSERT INTO artifacts (id, file, project, created_at, updated_at, reviewed, closed_at, archived_at) VALUES (?, ?, '', 1, 1, 1, ?, ?)",
    );
    insert.run("closed", "/x/closed.html", 5, null);
    insert.run("both", "/x/both.html", 6, 7);
    insert.run("open", "/x/open.html", null, null);
    db.close();

    const hub = await Hub.open(file);
    try {
      const rows = hub.db
        .prepare("SELECT id, closed_at, archived_at FROM artifacts ORDER BY id")
        .all();
      assert.deepEqual(
        rows.map((r) => [r.id, r.closed_at, r.archived_at]),
        [
          ["both", null, 7],
          ["closed", null, 5],
          ["open", null, null],
        ],
      );
    } finally {
      hub.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("hub list on a state dir a server of another version holds: hub.db is left as it is, and the output says why", async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-otherversion-"));
  const file = path.join(state, "hub.db");
  const port = await freePort();
  const env = { ...ENV, AUSTERE_AXI_STATE_DIR: state, AUSTERE_AXI_PORT: String(port) };
  // This test process stands in for the holder: a live pid, a fresh lock, another version.
  const holdAs = (version: string) =>
    fs.writeFileSync(
      path.join(state, "server.lock"),
      JSON.stringify({ pid: process.pid, port, at: Date.now(), version }),
    );
  // A read-only reader of a WAL database may leave empty -wal/-shm files beside it, as the holder does; hub.db is what must not change.
  const snapshot = () => fs.readFileSync(file).toString("base64");
  try {
    // A 0.10.4 database: this build could only read it after migrating it.
    fs.copyFileSync(path.join(import.meta.dirname, "fixtures", "hub-0.10.4.db"), file);
    holdAs("0.0.1");
    const before = snapshot();
    const list = await cliWith(env, "hub", "list");
    assert.equal(list.code, 1, list.out);
    assert.match(
      list.out,
      new RegExp(`in use by austere-axi v0\\.0\\.1 \\(pid ${process.pid}, port ${port}\\)`),
    );
    assert.match(list.out, /older than this build's .* after a migration/);
    const add = await cliWith(env, "project", "add", WORK);
    assert.equal(add.code, 1, add.out);
    assert.match(add.out, /in use by austere-axi v0\.0\.1/);
    assert.deepEqual(snapshot(), before, "neither command touched hub.db");

    // At this build's schema it is read as it is: recorded, or a 0.12.0 database that predates the record.
    fs.rmSync(path.join(state, "server.lock"));
    (await Hub.open(file)).close();
    holdAs("0.0.1");
    const current = snapshot();
    const readable = await cliWith(env, "hub", "list", "--all");
    assert.equal(readable.code, 0, readable.out);
    assert.match(readable.out, /plan\.html/);
    assert.deepEqual(snapshot(), current, "read-only");
    // Without a record the version is inferred from the columns, and schema 8 adds none: the database is read as older.
    const db = new DatabaseSync(file);
    assert.equal(
      db.prepare("PRAGMA user_version").get()?.user_version,
      SCHEMA_VERSION,
      "migrate() records the schema version",
    );
    db.exec("PRAGMA user_version = 0");
    db.close();
    const unrecorded = await cliWith(env, "hub", "list", "--all");
    assert.equal(unrecorded.code, 1, unrecorded.out);
    assert.match(unrecorded.out, /older than this build's/);
  } finally {
    try {
      fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch (err) {
      if (process.platform !== "win32") throw err;
    }
  }
});

test("/hub/api/settings: the owner's only; network, defaults, about; the default for notes; the theme; missing pages", async () => {
  const port = await freePort();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-settings-"));
  const env = {
    ...ENV,
    AUSTERE_AXI_STATE_DIR: state,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_LINK_HOST: "127.0.0.1",
  };
  const work = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-settings-work-")),
  );
  const call = (
    method: string,
    route: string,
    extra: Record<string, string> = {},
    body: unknown = undefined,
  ) => req(method, route, body, port, state, extra);
  const json = async <T>(
    method: string,
    route: string,
    body: unknown = undefined,
    extra: Record<string, string> = {},
  ): Promise<T> => {
    const r = await call(method, route, extra, body);
    assert.equal(r.status, 200, `${method} ${route}: ${r.data}`);
    return JSON.parse(r.data) as T;
  };
  const same = { origin: `http://127.0.0.1:${port}` };
  // Two repositories, a page in each.
  const pageIn = (name: string): string => {
    fs.mkdirSync(path.join(work, name, ".git"), { recursive: true });
    const file = path.join(work, name, "plan.html");
    fs.copyFileSync(FILE, file);
    return file;
  };
  const [shopFile, cartFile] = [pageIn("shop"), pageIn("cart")];
  try {
    for (const f of [shopFile, cartFile]) assert.equal((await cliWith(env, f)).code, 0);

    // The owner's only: no cookie, a reviewer, another site.
    const writes = [
      "/hub/api/settings/review",
      "/hub/api/settings/appearance",
      "/hub/api/people/share",
      "/hub/api/archive-missing",
    ];
    const nobody = { cookie: "", "x-austere-key": "" };
    assert.equal((await call("GET", "/hub/api/settings", nobody)).status, 403);
    for (const route of writes)
      assert.equal(
        (await call("POST", route, { ...nobody, ...same }, { auto: true })).status,
        403,
        route,
      );
    const shared = JSON.parse(
      (await call("POST", "/api/share", {}, { file: shopFile, name: "Ana" })).data,
    ) as { link: string };
    const ana = { cookie: await claimLink(port, shared.link), "x-austere-key": "" };
    assert.equal((await call("GET", "/hub/api/settings", ana)).status, 403);
    for (const route of writes)
      assert.equal(
        (await call("POST", route, { ...ana, ...same }, { auto: true })).status,
        403,
        route,
      );
    assert.equal(
      (await call("GET", "/hub/api/settings", { origin: "https://evil.example" })).status,
      403,
    );
    for (const route of writes)
      assert.equal(
        (await call("POST", route, { origin: "https://evil.example" }, { auto: true })).status,
        403,
        route,
      );

    // Appearance: the owner's theme reaches the hub and their review page before any script runs; a reviewer's browser
    // follows its own setting whatever the owner picked.
    const shopPage = sessionId(shopFile);
    const themeOf = async (route: string, who: Record<string, string> = {}) => {
      const r = await call("GET", route, who);
      assert.equal(r.status, 200, route);
      const boot = /window\.__AUSTERE(?:_HUB)?__=(\{.*?\})<\/script>/.exec(r.data)?.[1];
      return {
        attr: /<html lang="en"(?: class="route-(?:hub|page)")? data-theme="([a-z]+)">/.exec(
          r.data,
        )?.[1],
        scheme: /<meta name="color-scheme" content="([a-z ]+)">/.exec(r.data)?.[1],
        boot: boot && (JSON.parse(boot) as { theme?: string }).theme,
      };
    };
    const theme = async () =>
      (await json<{ appearance: { theme: string } }>("GET", "/hub/api/settings")).appearance.theme;
    const system = { attr: "system", scheme: "dark light", boot: "system" };
    const light = { attr: "light", scheme: "light", boot: "light" };
    assert.equal(await theme(), "system", "System until the owner picks");
    assert.deepEqual(await themeOf("/"), system);
    assert.equal(
      (
        await json<{ ok: boolean }>(
          "POST",
          "/hub/api/settings/appearance",
          { theme: "light" },
          same,
        )
      ).ok,
      true,
    );
    assert.equal(await theme(), "light");
    assert.deepEqual(await themeOf("/"), light, "the hub");
    assert.deepEqual(await themeOf(`/s/${shopPage}`), light, "the owner's review page");
    assert.deepEqual(
      await themeOf(`/s/${shopPage}`, ana),
      system,
      "a reviewer's page: their browser's own setting",
    );
    for (const bad of ["auto", "", "LIGHT", null, 1])
      assert.equal(
        (await call("POST", "/hub/api/settings/appearance", same, { theme: bad })).status,
        400,
        JSON.stringify(bad),
      );
    assert.equal(await theme(), "light", "a refused theme changes nothing");
    await json("POST", "/hub/api/settings/appearance", { theme: "system" }, same);
    assert.deepEqual(await themeOf(`/s/${shopPage}`), system, "back to System");

    // A newer CLI than the server says so in About.
    assert.equal((await call("GET", "/api/sessions", { "x-austere-cli": "99.0.0" })).status, 200);
    const s = await json<SettingsResponse>("GET", "/hub/api/settings");
    assert.deepEqual(
      s.network.addresses.map((a) => [a.kind, a.url]),
      [["this_computer", `http://127.0.0.1:${port}`]],
    );
    assert.deepEqual(s.network.share, { url: `http://127.0.0.1:${port}`, from: "link_host" });
    assert.equal(s.network.tailscale, null);
    assert.deepEqual(
      s.network.always_on,
      { mode: "kept_on", supervisor: null, unit: null, idle_minutes: null },
      "AUSTERE_AXI_PERSIST",
    );
    assert.equal(s.review.auto, false);
    assert.deepEqual(s.about, {
      version: JSON.parse(fs.readFileSync("package.json", "utf8")).version,
      state_dir: state,
      newer_cli: "99.0.0",
    });

    // The default for a new reviewer's notes: a share or an approval that does not say takes it; one that does keeps its own.
    assert.deepEqual(await json("POST", "/hub/api/settings/review", { auto: true }, same), {
      ok: true,
      message: "New reviewers' notes go straight to the agent.",
    });
    assert.equal(
      (await call("POST", "/hub/api/settings/review", same, { auto: "yes" })).status,
      400,
    );
    assert.match(
      (await cliWith(env, "share", "default")).out,
      /auto: a new reviewer's notes go straight to the agent/,
    );
    assert.equal(
      JSON.parse((await call("POST", "/api/share", {}, { file: shopFile, name: "Bo" })).data).auto,
      true,
    );
    assert.equal(
      JSON.parse(
        (await call("POST", "/api/share", {}, { file: shopFile, name: "Cy", auto: false })).data,
      ).auto,
      false,
    );
    const held = await cliWith(env, "share", shopFile, "--as", "Di", "--hold");
    assert.match(held.out, /mode: "hold:/, held.out);
    assert.equal((await cliWith(env, "share", "default", "hold")).code, 0);
    assert.equal((await json<SettingsResponse>("GET", "/hub/api/settings")).review.auto, false);
    assert.equal(
      (await cliWith(env, "share", shopFile, "--as", "Ed", "--auto", "--hold")).code,
      2,
      "--auto and --hold exclude each other",
    );

    // A link from the page's Share section: a page by its id.
    const shopId = sessionId(shopFile);
    const link = await json<{ name: string; auto: boolean; reaches: string; link: string }>(
      "POST",
      "/hub/api/people/share",
      { page: shopId, name: "Fy", scope: "page" },
      same,
    );
    assert.deepEqual([link.name, link.auto, link.reaches], ["Fy", false, shopFile]);
    assert.match(link.link, new RegExp(`^http://127\\.0\\.0\\.1:${port}/s/${shopId}\\?invite=`));
    assert.equal(
      (await call("POST", "/hub/api/people/share", same, { page: "000000000000", name: "Gu" }))
        .status,
      404,
    );

    // Pages whose file is gone, put away at once.
    fs.rmSync(path.join(work, "cart"), { recursive: true });
    assert.equal((await json<PagesResponse>("GET", "/hub/api/pages")).missing, 1);
    assert.deepEqual(await json("POST", "/hub/api/archive-missing", {}, same), {
      ok: true,
      message: "Archived 1 missing page.",
    });
    const left = await json<PagesResponse>("GET", "/hub/api/pages");
    assert.deepEqual([left.missing, left.pages.length], [0, 1]);
  } finally {
    await cliWith(env, "stop");
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
