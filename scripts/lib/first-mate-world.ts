// A server with the First mate on, against the stand-in model: scratch state, home and project, a
// pasted key that signs in to the stand-in, and no way to the core's maker. The shakedown
// (scripts/shakedown.ts) and the browser journey of the First mate's views both start from here.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { CoreInvokeResult, FirstMateStatus } from "../../src/shared/hub-api.ts";
import { waitForHealth } from "../../test/health.ts";
import { ownerHeaders } from "../../test/owner.ts";
import { freePort } from "../../test/port.ts";
import { loadStandIn, type StandInScenario } from "./stand-in.ts";

/** The project, named in the ask so the stand-in files the task in it. */
export const PROJECT = "meterlab";
export const ASK_TITLE = "add the shakedown note to meterlab";
export const NOTE_FILE = "SHAKEDOWN.md";
const KEY_PROVIDER = "xai";

export const MERGE_TITLE = "Add the shakedown note";

/** The four headed sections the core asks of a finished change's card. */
const MERGE_BODY =
  "<h2>Why</h2><p>The project had no shakedown note.</p>" +
  `<h2>What changed</h2><p>It now has ${NOTE_FILE}.</p>` +
  "<h2>Before</h2><p>There was no note.</p>" +
  "<h2>After</h2><p data-inf-no-picture>A text file, so there is nothing to picture.</p>";

/** The crew agent's two steps: write and commit a file, then ask for the merge on its card. */
const addsANote: StandInScenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (isFirstmate || !wantsStream || !latestUserTail.includes(ASK_TITLE)) return undefined;
    if (hasToolResults) {
      if (latestUserTail.includes(MERGE_TITLE)) return undefined;
      const merge = { id: "merge", default: true, effect: { kind: "merge", after: "close" } };
      const low = { level: "low", why: "one new text file" };
      const risk = Object.fromEntries(
        ["blast", "behavior", "undo", "evidence", "sensitivity", "novelty", "deps"].map((d) => [
          d,
          low,
        ]),
      );
      return {
        calls: [
          {
            name: "emit_card",
            args: {
              title: MERGE_TITLE,
              body: MERGE_BODY,
              actions: [merge],
              required_actions: [],
              risk,
            },
          },
          { name: "report", args: { text: `${MERGE_TITLE}: committed.` } },
        ],
      };
    }
    const command =
      `printf 'shaken down\\n' > ${NOTE_FILE} && git add ${NOTE_FILE} && ` +
      "git commit -m 'docs: add the shakedown note'";
    return { calls: [{ name: "bash", args: { command } }] };
  };

export interface World {
  origin: string;
  port: number;
  stateDir: string;
  project: string;
  /** What starts a task when the First mate is told it. */
  spawnMarker: string;
  /** The owner's browser cookie. */
  cookie: string;
  call<T = unknown>(method: string, route: string, body?: unknown): Promise<T>;
  core<T = unknown>(channel: string, ...args: unknown[]): Promise<T>;
  /** Waits until `look` answers something; fails with `what` after `ms`. */
  until<T>(
    what: string,
    look: () => Promise<T | undefined> | T | undefined,
    ms?: number,
  ): Promise<T>;
  git(...args: string[]): string;
  /** Hosts of the core's maker that anything tried to reach. */
  reached(): string[];
  modelRequests(): number;
  serverOutput(): string;
  close(): Promise<void>;
}

export async function startWorld(): Promise<World> {
  const standIn = await loadStandIn();
  const model = await standIn.startMockProvider({
    scenarios: [addsANote],
  });
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-first-mate-")));
  const stateDir = path.join(root, "state");
  const home = path.join(root, "home");
  const project = path.join(root, PROJECT);
  const netLog = path.join(root, "net.log");
  const auth = path.join(stateDir, "firstmate", "auth");
  for (const dir of [auth, home, project]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(auth, "models.json"),
    standIn.mockProviderOverrideModelsJson(model.port, KEY_PROVIDER),
  );
  fs.writeFileSync(
    path.join(home, ".gitconfig"),
    "[user]\n\tname = Shakedown\n\temail = shakedown@localhost\n[init]\n\tdefaultBranch = main\n",
  );
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "appdata"),
    LOCALAPPDATA: path.join(home, "localappdata"),
    CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    CODEX_HOME: path.join(home, ".codex"),
    AUSTERE_AXI_STATE_DIR: stateDir,
    AUSTERE_AXI_NO_TAILSCALE: "1",
    AUSTERE_AXI_NO_OPEN: "1",
    AUSTERE_AXI_PERSIST: "",
    AUSTERE_AXI_NET_LOG: netLog,
    OPENUI_TELEMETRY_DISABLED: "1",
    NODE_OPTIONS: `--import=${pathToFileURL(path.resolve("scripts/lib/no-vendor-net.mjs")).href}`,
  };
  // A commit's identity comes from the scratch home, not from whoever runs this.
  for (const name of Object.keys(env)) if (/^GIT_(AUTHOR|COMMITTER)_/.test(name)) delete env[name];

  const git = (...args: string[]): string => {
    const r = spawnSync("git", ["-C", project, ...args], { env, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git("init", "-q");
  fs.writeFileSync(path.join(project, "README.md"), "# meterlab\n");
  git("add", "README.md");
  git("commit", "-qm", "chore: start");

  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  env.AUSTERE_AXI_PORT = String(port);
  const child = spawn(process.execPath, ["src/cli/main.ts", "server", "--port", String(port)], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream?.on("data", (c: Buffer) => (output = (output + c.toString()).slice(-20_000)));
  await waitForHealth(port, child);
  const cookie = ownerHeaders(stateDir).cookie;
  const headers = { cookie, origin, "content-type": "application/json" };

  async function call<T>(method: string, route: string, body?: unknown): Promise<T> {
    const res = await fetch(origin + route, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    assert.ok(res.ok, `${method} ${route}: ${res.status} ${text}`);
    return JSON.parse(text) as T;
  }
  const core = async <T>(channel: string, ...args: unknown[]): Promise<T> =>
    (await call<CoreInvokeResult & { ok: true }>("POST", "/hub/api/core/invoke", { channel, args }))
      .value as T;
  async function until<T>(
    what: string,
    look: () => Promise<T | undefined> | T | undefined,
    ms = 90_000,
  ): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const found = await look();
      if (found !== undefined) return found;
      if (Date.now() > end) assert.fail(`waited ${ms} ms for ${what}\n${output}`);
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  // The sign-in asks for the key in a push, so the events are followed while it runs.
  const prompts: string[] = [];
  const events = http.get(`${origin}/hub/api/events`, { headers }, (res) => {
    let buffer = "";
    res.setEncoding("utf8");
    res.on("data", (chunk: string) => {
      buffer += chunk;
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        const data = /^event: core\ndata: (.*)$/m.exec(block)?.[1];
        if (!data) continue;
        const push = JSON.parse(data) as { channel: string; payload?: { promptId?: string } };
        if (push.channel === "inf:auth:prompt" && push.payload?.promptId)
          prompts.push(push.payload.promptId);
      }
    });
  });

  events.on("error", () => {});
  child.on("exit", (code, signal) => console.error(`server exited ${code} ${signal}\n${output}`));

  const close = async (): Promise<void> => {
    events.destroy();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      // Turned off first, so the core puts its crew away before the process goes.
      await call("POST", "/hub/api/settings/first-mate", { on: false }).catch(() => {});
      await until(
        "the First mate to stop",
        async () =>
          (await call<FirstMateStatus>("GET", "/hub/api/core/status")).state === "off" || undefined,
        20_000,
      ).catch(() => {});
      child.kill();
      await exited;
    }
    await model.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
  };

  try {
    await call("POST", "/hub/api/settings/first-mate", { on: true });
    await until("the First mate to run", async () => {
      const now = await call<FirstMateStatus>("GET", "/hub/api/core/status");
      assert.notEqual(now.state, "failed", `${now.reason ?? ""}\n${output}`);
      return now.state === "running" || undefined;
    });
    const added = core("inf:accounts:add", KEY_PROVIDER, "api_key");
    const prompt = await until("the key prompt", () => prompts[0]);
    await core("inf:auth:prompt-reply", prompt, "shakedown-key");
    await added;
    await core("inf:repos:setup", { kind: "adopt", path: project });
  } catch (error) {
    await close();
    throw error;
  }

  return {
    origin,
    port,
    stateDir,
    project,
    spawnMarker: standIn.SPAWN_PROMPT_MARKER,
    cookie,
    call,
    core,
    until,
    git,
    reached: () =>
      fs.existsSync(netLog) ? fs.readFileSync(netLog, "utf8").split("\n").filter(Boolean) : [],
    modelRequests: () => model.requests(),
    serverOutput: () => output,
    close,
  };
}
