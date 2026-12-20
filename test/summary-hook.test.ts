// `chat hook stop`, the Claude Code plugin's Stop hook. Source of every intent here: the approved goal of the summary
// hook. It holds a turn once, only when the chat posted, patched or had answered a card, or its folder's git HEAD,
// status or diff changed; never when stop_hook_active; a missing, refusing or slow server lets the turn end. What it
// remembers is beside the page, never in hub.db.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type net from "node:net";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { checkHtml } from "../src/cli/check.ts";
import { CALLER_ENV_VARS } from "../src/cli/caller.ts";
import { ownerKey } from "../src/cli/invites.ts";
import type { CardsResponse, HubCard, PulseResponse } from "../src/shared/hub-api.ts";
import { waitForHealth } from "./health.ts";
import { ownerHeaders } from "./owner.ts";
import { freePort } from "./port.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const MAIN = path.join(ROOT, "src", "cli", "main.ts");
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-stop-state-"));
const REPO = fs.mkdtempSync(path.join(os.tmpdir(), "austere-stop-repo-"));
const CHAT = "3f1c9a62-5a0e-4f0b-9d55-2b7d1c0e8a41";

let port = 0;
let server: ChildProcess;
let env: NodeJS.ProcessEnv;

function git(...args: string[]): void {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd: REPO, encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
}

before(async () => {
  port = await freePort();
  env = {
    ...process.env,
    AUSTERE_AXI_STATE_DIR: STATE,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_TAILSCALE: "1",
    AUSTERE_AXI_NO_PR_STATUS: "1",
    AUSTERE_AXI_NO_OPEN: "1",
    AUSTERE_AXI_PERSIST: "",
    OPENUI_TELEMETRY_DISABLED: "1",
  };
  // The agent session running these tests is not the chat under test.
  for (const name of [...CALLER_ENV_VARS, "AUSTERE_AXI_RUN_ID", "AUSTERE_AXI_RUN_ISOLATED"])
    delete env[name];
  server = spawn(process.execPath, [MAIN, "server", "--port", String(port)], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  await waitForHealth(port, server);
  git("init", "-q");
  fs.writeFileSync(path.join(REPO, "session.ts"), "export const store = 'memory';\n");
  git("add", ".");
  git("commit", "-qm", "feat: sessions in memory");
});

after(async () => {
  if (server.exitCode === null && server.signalCode === null) {
    const exited = once(server, "exit");
    server.kill();
    await exited;
  }
  for (const dir of [STATE, REPO])
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

interface Ran {
  code: number | null;
  stdout: string;
  ms: number;
}

/** Run the CLI without blocking this process, which plays the slow server in one test. */
async function cli(
  args: string[],
  { stdin = "", extra = {} }: { stdin?: string; extra?: NodeJS.ProcessEnv } = {},
): Promise<Ran> {
  const began = Date.now();
  const child = spawn(process.execPath, [MAIN, ...args], {
    cwd: REPO,
    env: { ...env, ...extra },
    stdio: ["pipe", "pipe", "ignore"],
    // A hook that never gives up is killed, so its test fails instead of hanging.
    timeout: 20_000,
  });
  let stdout = "";
  child.stdout.on("data", (c: Buffer) => (stdout += c));
  child.stdin.end(stdin);
  const [code] = (await once(child, "close")) as [number | null];
  return { code, stdout, ms: Date.now() - began };
}

/** Stop as Claude Code runs it; what the held turn is told, or null when the turn ends. */
async function stop(
  input: Record<string, unknown> = {},
  extra: NodeJS.ProcessEnv = {},
): Promise<string | null> {
  const r = await cli(["chat", "hook", "stop"], {
    extra,
    stdin: JSON.stringify({
      session_id: CHAT,
      transcript_path: path.join(STATE, `${CHAT}.jsonl`),
      cwd: REPO,
      hook_event_name: "Stop",
      stop_hook_active: false,
      ...input,
    }),
  });
  assert.equal(r.code, 0, r.stdout);
  if (!r.stdout.trim()) return null;
  const out = JSON.parse(r.stdout) as { decision: string; reason: string };
  assert.equal(out.decision, "block");
  return out.reason;
}

const chatFile = (name: string) => path.join(STATE, "chats", CHAT, name);

function call(method: string, route: string, body?: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path: route,
        agent: false,
        headers: {
          host: `127.0.0.1:${port}`,
          origin: `http://127.0.0.1:${port}`,
          cookie: ownerHeaders(STATE).cookie,
          "content-type": "application/json",
        },
      },
      (res) => {
        let data = "";
        res.on("data", (c: Buffer) => (data += c));
        res.on("end", () => resolve(data));
      },
    );
    r.on("error", reject);
    r.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function cardById(match: (c: HubCard) => boolean): Promise<HubCard> {
  const { groups } = JSON.parse(await call("GET", "/hub/api/cards")) as CardsResponse;
  const card = groups.flatMap((g) => g.cards).find(match);
  assert.ok(card);
  return card;
}

test("the first stop holds the turn and lays out a page that passes check", async () => {
  const told = await stop();
  assert.match(told ?? "", /write this chat's summary page/);
  const page = chatFile("summary.html");
  assert.ok(told?.includes(page.replaceAll("\\", "/")), told ?? "");
  const checked = checkHtml(fs.readFileSync(page, "utf8"), { file: page, draft: true });
  assert.ok(checked.ok, JSON.stringify(checked.errors));
  assert.deepEqual(checked.pending, ["goal", "decided", "open", "next"]);
});

test("a turn that changed nothing ends, and the hook's memory is not in hub.db", async () => {
  const tick = async () => (JSON.parse(await call("GET", "/hub/api/pulse")) as PulseResponse).tick;
  const before = await tick();
  assert.equal(await stop(), null);
  assert.equal(await tick(), before);
});

test("an edit, an edit to an untracked file and a commit each hold one turn", async () => {
  // The two commands the first held turn names, as the agent runs them.
  const page = chatFile("summary.html");
  const opened = await cli(["open", page, "--draft", "--no-open"]);
  assert.equal(opened.code, 0, opened.stdout);
  const patched = await cli(["patch", page], {
    stdin: `goal = MarkDownRenderer("Sessions in Postgres")
decided = MarkDownRenderer("Dual-write for 7 days")
open = MarkDownRenderer("The cutover window")
next = MarkDownRenderer("Write the backfill script")
`,
  });
  assert.equal(patched.code, 0, patched.stdout);
  fs.writeFileSync(path.join(REPO, "session.ts"), "export const store = 'postgres';\n");
  assert.match((await stop()) ?? "", /Patch only the statements/);
  assert.equal(await stop(), null);
  // A second edit leaves the status line as it was: only the diff tells.
  fs.writeFileSync(path.join(REPO, "session.ts"), "export const store = 'both';\n");
  assert.ok(await stop());
  fs.writeFileSync(path.join(REPO, "backfill.ts"), "// copy sessions\n");
  assert.ok(await stop());
  // Untracked: neither the status nor the diff says its content changed.
  fs.writeFileSync(path.join(REPO, "backfill.ts"), "// copy sessions in batches of 500\n");
  assert.ok(await stop());
  git("add", ".");
  git("commit", "-qm", "feat: sessions in postgres");
  assert.ok(await stop());
  assert.equal(await stop(), null);
});

test("a card the chat posts, patches or has answered holds one turn; another chat's does not", async () => {
  const mine = { CLAUDE_CODE_SESSION_ID: CHAT };
  const body = path.join(STATE, "cutover.openui");
  fs.writeFileSync(body, 'root = Stack([why])\nwhy = TextContent("Reads cut over at night")\n');
  const post = ["card", "post", "--title", "When should reads cut over?", "--action", "Tonight"];
  const posted = await cli([...post, "--body", body], { extra: mine });
  assert.equal(posted.code, 0, posted.stdout);
  assert.ok(await stop());
  assert.equal(await stop(), null);

  const card = await cardById((c) => c.title === "When should reads cut over?");
  const patch = path.join(STATE, "patch.openui");
  fs.writeFileSync(patch, 'why = TextContent("Reads cut over on Saturday")\n');
  const patched = await cli(["card", "patch", card.id, "--body", patch], { extra: mine });
  assert.equal(patched.code, 0, patched.stdout);
  assert.ok(await stop());
  assert.equal(await stop(), null);

  const fresh = await cardById((c) => c.id === card.id);
  const answered = await call("POST", "/hub/api/cards/answers", {
    answers: [{ id: card.id, version: fresh.updated_at, answer: { action: "Tonight" } }],
  });
  assert.match(answered, /"sent":true/);
  assert.ok(await stop());
  assert.equal(await stop(), null);

  const other = await cli(["card", "post", "--title", "Pick a queue"], {
    extra: { CLAUDE_CODE_SESSION_ID: "a9d2e7b4-0c13-4a6e-8f2a-6b1f3e5d9c70" },
  });
  assert.equal(other.code, 0, other.stdout);
  assert.equal(await stop(), null);
});

test("never twice in one turn, and never for a subagent or an attached run", async () => {
  fs.writeFileSync(path.join(REPO, "session.ts"), "export const store = 'pg';\n");
  assert.equal(await stop({ stop_hook_active: true }), null);
  assert.equal(await stop({ agent_id: "a3f9" }), null);
  assert.equal(await stop({}, { AUSTERE_AXI_RUN_ID: "run-1" }), null);
  // None of those consumed the change.
  assert.ok(await stop());
});

test("no server, a refusing one and a silent one each let the turn end", async () => {
  // The hook's own limit is 2 s; the rest is Node starting on a loaded runner.
  const LIMIT_MS = 2000 + 3000;
  fs.writeFileSync(path.join(REPO, "session.ts"), "export const store = 'cockroach';\n");
  const input = JSON.stringify({ session_id: CHAT, cwd: REPO, stop_hook_active: false });
  const run = (at: number) =>
    cli(["chat", "hook", "stop"], { stdin: input, extra: { AUSTERE_AXI_PORT: String(at) } });

  const none = await run(await freePort());
  assert.deepEqual([none.code, none.stdout], [0, ""]);

  const listen = async (s: net.Server) => {
    s.listen(0, "127.0.0.1");
    await once(s, "listening");
    return (s.address() as AddressInfo).port;
  };
  // A listener that is not the owner's server.
  const refusing = http.createServer((_req, res) => res.writeHead(403).end());
  const refused = await run(await listen(refusing));
  refusing.close();
  assert.deepEqual([refused.code, refused.stdout], [0, ""]);

  // The owner's server, stuck: it proves itself, then answers a byte at a time and never ends, so only the
  // hook's own limit stops the wait.
  let asked = 0;
  const drips: NodeJS.Timeout[] = [];
  const slowServer = http.createServer((req, res) => {
    const at = (slowServer.address() as AddressInfo).port;
    const nonce = new URL(req.url ?? "", "http://x").searchParams.get("nonce");
    if (nonce) {
      const proof = crypto.createHmac("sha256", ownerKey(STATE)).update(`${at}:${nonce}`);
      res.end(JSON.stringify({ name: "austere-axi", proof: proof.digest("base64url") }));
      return;
    }
    asked += 1;
    res.writeHead(200);
    drips.push(setInterval(() => res.write(" "), 500));
  });
  const slow = await run(await listen(slowServer));
  for (const d of drips) clearInterval(d);
  slowServer.closeAllConnections();
  slowServer.close();
  assert.deepEqual([slow.code, slow.stdout], [0, ""]);
  assert.equal(asked, 1, "the hook asked the slow server");
  assert.ok(slow.ms < LIMIT_MS, `${slow.ms} ms`);

  // Nobody heard of the change, so it still holds the next turn.
  assert.ok(await stop());
});
