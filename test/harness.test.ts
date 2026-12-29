// Harness integrations and what a known agent session changes: the OpenCode plugin that names the session a
// command runs in, the links older versions told people to make, and who may answer a note.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import omp from "../src/harness/omp.ts";
import { AustereSession } from "../src/harness/opencode.ts";
import { ownerHeaders } from "./owner.ts";
import { freePort } from "./port.ts";
import { waitForHealth } from "./health.ts";

const PORT = await freePort();
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-harness-state-"));
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "austere-harness-work-"));
const OWNER = ownerHeaders(STATE);
let server: ChildProcess | undefined;

interface Answer {
  session?: { id: string };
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
      AUSTERE_AXI_LINK_URL: `http://127.0.0.1:${PORT}`,
      OPENUI_TELEMETRY_DISABLED: "1",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  await waitForHealth(PORT, server);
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

test("the OpenCode plugin names the root session to the commands it runs, a subagent's too", async () => {
  const hooks = await AustereSession();
  const named = async (sessionID?: string): Promise<string | undefined> => {
    const output = { env: {} as Record<string, string> };
    await hooks["shell.env"]({ cwd: WORK, sessionID }, output);
    return output.env.OPENCODE_SESSION_ID;
  };
  const event = (type: string, info: object) =>
    hooks.event({ event: { type, properties: { info } } });
  assert.equal(await named("ses_root"), "ses_root");
  await event("session.created", { id: "ses_child", parentID: "ses_root" });
  await event("session.updated", { id: "ses_grand", parentID: "ses_child" });
  assert.equal(await named("ses_grand"), "ses_root");
  await event("session.deleted", { id: "ses_child" });
  assert.equal(await named("ses_child"), "ses_child");
  assert.equal(await named(), undefined, "a command outside a session names none");
  await hooks.event({ event: { type: "session.idle", properties: { sessionID: "ses_root" } } });
});

test("a link to the omp extension of 0.46.0 loads and does nothing", () => {
  assert.equal(omp(), undefined);
});

test("a client of 0.46.0 still running in a session is refused, so it stops asking", async () => {
  const r = await req("/api/sessions/omp:old-session/wake-poll", {
    client: "client-aaaa",
    timeoutMs: 0,
  });
  assert.equal(typeof r.error, "string");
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
    // The owner's next note goes to B's poll.
    await send(id, "HD-OWNER-2");
    const polled = await req("/api/poll", { file, session: b, timeoutMs: 5_000 });
    assert.match(JSON.stringify(polled), /HD-OWNER-2/);
    const seen = db.prepare("SELECT seen_at FROM notes WHERE artifact_id = ? ORDER BY seq DESC");
    await until("the note to count as handed over", () => seen.get(id)?.seen_at != null);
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
