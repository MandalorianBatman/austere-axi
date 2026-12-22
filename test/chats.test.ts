// Chats read from Claude Code's own session records. The intent each test names is the feature's ask: every session
// with the plugin on is a chat read from its own record at no token cost; cards sit where they were posted; a `/clear`
// continues the chat; what the summary hook had the agent do is one line, never the owner's words; hooks never hold up
// a turn; the hub's reads write nothing.
//
// test/fixtures/chats was recorded by Claude Code 2.1.353 (a scripted model answering), cut to the records the reader
// looks at. Its Stop hook stands in for the summary hook: its command names `chat hook stop`.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { bash } from "./bash.ts";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { saveAnswer } from "../src/cli/cards.ts";
import { registerChatSession, setCardSession, takeAnswer } from "../src/cli/chats.ts";
import { chatPrUrls, chatStamp, readChatDetail } from "../src/cli/chats-read.ts";
import { openDatabase } from "../src/cli/hub.ts";
import { addHubChat, patchHubChat } from "../src/cli/hub-chats.ts";
import { parseSession, sessionFacts, STALE_MS } from "../src/cli/primary-read.ts";
import type {
  CardsResponse,
  ChatAgentResponse,
  ChatDetailResponse,
  ChatsResponse,
  PulseResponse,
} from "../src/shared/hub-api.ts";
import { waitForHealth } from "./health.ts";
import { ownerHeaders } from "./owner.ts";
import { freePort } from "./port.ts";

const FIXTURE = path.join(import.meta.dirname, "fixtures", "chats");
const RECORD = fs.readFileSync(path.join(FIXTURE, "session.jsonl"), "utf8");
const WORK = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-chats-")));
const SERVERS: ChildProcess[] = [];

after(async () => {
  for (const child of SERVERS) await stop(child);
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

async function stop(child: ChildProcess, signal?: NodeJS.Signals): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill(signal);
  await exited;
}

/** When Claude Code wrote the first record holding `text`. */
function at(text: string): number {
  const line = RECORD.split("\n").find((l) => l.includes(text));
  assert.ok(line, `no record holds ${text}`);
  return Date.parse((JSON.parse(line) as { timestamp: string }).timestamp);
}

/** Who said what, without ids and times: the shape a screen shows. */
function shown(record: string, cards: { id: string; at: number }[] = []) {
  return parseSession(record, 0, 0, { cards }).turns.map((t) => [
    t.who,
    t.text,
    ...(t.tools?.length ? [{ tools: t.tools }] : []),
    ...(t.cards ? [{ cards: t.cards }] : []),
    ...(t.detail ? [{ detail: t.detail }] : []),
  ]);
}

const TURNS = [
  [
    "you",
    'hello RUN[austere-axi card post --title "Pick a database" --action Postgres --action SQLite]',
  ],
  ["mate", "Running it.", { tools: ["Bash: Run the step"] }, { cards: ["c1"] }],
  ["mate", "Finished the step."],
  ["you", "now RUN[austere-axi open page.html --no-open]"],
  ["mate", "Running it.\n\nFinished the step.", { tools: ["Bash: Run the step"] }],
  ["you", "what did I say"],
  ["mate", "Reply number 6."],
  ["you", "use an AGENT please"],
  // The subagent's card ends the turn the call was in: its answer comes after it.
  ["mate", "", { tools: ["Agent: Count the files"] }],
  ["mate", "Finished the step."],
  // The background task's notification starts the agent's next turn, and is nobody's words.
  ["mate", "Reply number 12."],
  ["you", "finish up"],
  ["mate", "Reply number 14."],
  // The stand-in hook's agent answered in words and wrote no page.
  ["note", "Summary not updated", { detail: "Reply number 16." }],
  ["you", "work RUN[sleep 8]"],
  ["mate", "Running it.", { tools: ["Bash: Run the step"] }],
  // Typed while the agent worked.
  ["you", "also this while you work"],
  ["mate", "Finished the step."],
];

/** The card was posted by the first tool call. */
const CARD = { id: "c1", at: at('"name":"Bash"') + 1 };

test("a session's turns: split where a card was posted, tools folded, the summary update one line", () => {
  assert.deepEqual(shown(RECORD, [CARD]), TURNS);
  const [, first] = parseSession(RECORD, 0, 0, { cards: [CARD] }).turns;
  assert.equal(first.thinking, "I will run it.");
});

test("a turn with only its thinking so far is not shown as an empty one", () => {
  const lines = RECORD.split("\n");
  const soFar = lines.slice(0, lines.findIndex((l) => l.includes('"type":"thinking"')) + 1);
  assert.deepEqual(
    shown(soFar.join("\n")).map(([who]) => who),
    ["you"],
  );
});

// test/fixtures/chats/summary.jsonl is one hub chat recorded by Claude Code 2.1.353 through the server and its summary
// hook, with a scripted model and the owner answering each permission card (summary-cards.json, when each was posted):
// the summary turns' calls were denied, allowed, failed, never made, then made through the MCP patch tool and Edit.
// Intent (a defect fixed): the note says Updated the summary only when the page was written, and otherwise that the
// update was refused or did not happen.
const SUMMARY_RECORD = fs.readFileSync(path.join(FIXTURE, "summary.jsonl"), "utf8");
const PERMITS = JSON.parse(fs.readFileSync(path.join(FIXTURE, "summary-cards.json"), "utf8")) as {
  id: string;
  at: number;
}[];
/** The same chat up to its first call to open the page, while the owner had not yet answered that call's card. */
const SUMMARY_WAITING = (() => {
  const lines = SUMMARY_RECORD.split("\n");
  return lines
    .slice(0, lines.findIndex((l) => l.includes('--draft --no-open","description')) + 1)
    .join("\n");
})();

test("the summary hook's line says whether the page was written, also when a permission card split its turn", () => {
  const turns = parseSession(SUMMARY_RECORD, 0, 0, { cards: PERMITS }).turns;
  assert.deepEqual(
    turns.filter((t) => t.who === "note").map((t) => [t.text, t.tools]),
    [
      // The owner denied the open call.
      ["Summary update refused", ["Bash: Open the summary page"]],
      // Open and patch allowed: the patch, after the open call's card, is in the next turn.
      ["Updated the summary", ["Bash: Open the summary page"]],
      // The patch exited 1 (nothing on stdin).
      ["Summary update refused", ["Bash: Patch the summary page"]],
      // The agent answered in words only.
      ["Summary not updated", []],
      ["Updated the summary", ["ToolSearch", "mcp__austere_hub__patch"]],
      // Read is no write; the Edit after its card is.
      ["Updated the summary", ["Read: summary.html"]],
    ],
  );
});

test("a Bash call naming the page with its backslashes doubled, as agents write Windows paths in Git Bash, counts", () => {
  const page =
    "C:/Users/dev/AppData/Local/Temp/austere-rec/state/chats/e1ed87f6-5c62-4a2d-825e-3dd69a0d1182/summary.html";
  // Four backslashes in the JSON text are two in the command.
  const doubled = SUMMARY_RECORD.split("\n")
    .map((l) =>
      l.includes('"name":"Bash"') ? l.replaceAll(page, page.replaceAll("/", "\\\\\\\\")) : l,
    )
    .join("\n");
  assert.notEqual(doubled, SUMMARY_RECORD);
  const notes = (record: string) =>
    parseSession(record, 0, 0, { cards: PERMITS })
      .turns.filter((t) => t.who === "note")
      .map((t) => t.text);
  assert.deepEqual(notes(doubled), notes(SUMMARY_RECORD));
});

test("a summary turn still waiting on its call is under way, and once its record is stale it did not happen", () => {
  const note = (now: number) =>
    parseSession(SUMMARY_WAITING, 0, now).turns.find((t) => t.who === "note")?.text;
  assert.equal(note(0), "Updating the summary");
  assert.equal(note(STALE_MS), "Summary not updated");
});

test("a call to open the page still out after a refusal is under way, and once the record is stale the refusal stands", () => {
  const lines = SUMMARY_RECORD.split("\n");
  // The denied open call, then the allowed scenario's open call made again and waiting on its card.
  const denied = lines.findIndex((l) => l.includes('"is_error":true'));
  const again = lines.filter((l) => l.includes('--draft --no-open","description'))[1];
  assert.ok(denied > 0 && again);
  const record = [...lines.slice(0, denied + 1), again].join("\n");
  const note = (now: number) =>
    parseSession(record, 0, now).turns.find((t) => t.who === "note")?.text;
  assert.equal(note(0), "Updating the summary");
  assert.equal(note(STALE_MS), "Summary update refused");
});

test("the owner's words queued into a summary turn end its ask: the work that follows is not the summary's", () => {
  const lines = SUMMARY_RECORD.split("\n");
  // The turn whose agent found the summary still right, the owner's words queued into it, then the next card's call.
  const held = lines.findIndex((l) => l.includes("The summary still holds."));
  const queued = RECORD.split("\n").find((l) => l.includes('"type":"queued_command"'));
  const next = lines.find((l) => l.includes('"tool_use"') && l.includes("Made d.txt"));
  assert.ok(held > 0 && queued && next);
  const turns = parseSession([...lines.slice(0, held + 1), queued, next].join("\n"), 0, 0).turns;
  assert.equal(turns.findLast((t) => t.who === "note")?.text, "Summary not updated");
  assert.equal(turns.findLast((t) => t.who === "you")?.text, "also this while you work");
});

test("a shell call counts only where the CLI's patch or open acts on the page, not where the call names it otherwise", () => {
  const page =
    "C:/Users/dev/AppData/Local/Temp/austere-rec/state/chats/e1ed87f6-5c62-4a2d-825e-3dd69a0d1182/summary.html";
  const patch = `austere-axi patch \\"${page}\\"`;
  const other = `\\"C:/Users/dev/austere-axi/notes.html\\"`;
  // Both recorded patch calls, made to patch another page after reading the summary one, or from a part of it.
  for (const instead of [
    `cat \\"${page}\\"; austere-axi patch ${other}`,
    `austere-axi patch ${other} --from \\"${page}#root\\"`,
  ]) {
    const lines = SUMMARY_RECORD.split("\n").map((l) =>
      l.includes('"name":"Bash"') ? l.replace(patch, instead) : l,
    );
    assert.equal(lines.filter((l) => l.includes("notes.html")).length, 2);
    assert.deepEqual(
      parseSession(lines.join("\n"), 0, 0, { cards: PERMITS })
        .turns.filter((t) => t.who === "note")
        .map((t) => t.text),
      [
        "Summary update refused",
        // Opened, and another page patched.
        "Summary not updated",
        // A failed patch of another page.
        "Summary not updated",
        "Summary not updated",
        "Updated the summary",
        "Updated the summary",
      ],
      instead,
    );
  }
});

test("a hub chat's summary turn is under way while the chat works, though its card waits past the record's stale age", async () => {
  // A hub chat's permission card waits up to an hour, and Claude Code writes nothing to the record meanwhile.
  const id = "5f0c2a8e-3b71-4d9e-a6c4-81e2b7d90f13";
  const dir = path.join(WORK, "hub-summary-wait");
  const transcript = path.join(dir, `${id}.jsonl`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(transcript, SUMMARY_WAITING);
  const quiet = new Date(Date.now() - 2 * STALE_MS);
  fs.utimesSync(transcript, quiet, quiet);
  const db = await openDatabase(path.join(dir, "hub.db"));
  try {
    addHubChat(db, {
      id,
      parent: null,
      title: "Say hello",
      folder: dir,
      cwd: dir,
      place: "folder",
      subchats: "agent",
      model: null,
    });
    patchHubChat(db, id, { state: "working", started: 1 });
    registerChatSession(db, { session: id, transcript, cwd: dir, pid: null, procStart: null });
    const note = async () =>
      (await readChatDetail(db, id))?.turns.find((t) => t.who === "note")?.text;
    assert.equal(await note(), "Updating the summary");
    patchHubChat(db, id, { state: "idle" });
    assert.equal(await note(), "Summary not updated");
  } finally {
    db.close();
  }
});

test("another plugin's Stop hook is not a summary update, and its words are not the owner's", () => {
  const other = RECORD.replaceAll("chat hook stop", "lint gate");
  const turns = shown(other);
  assert.equal(turns.filter(([who]) => who === "note").length, 0);
  assert.equal(
    turns.filter(([who, text]) => who === "you" && String(text).includes("Stop hook")).length,
    0,
  );
});

test("the ticket's facts: folder, branch, Claude Code's title and its cost estimate", () => {
  assert.deepEqual(sessionFacts(RECORD), {
    cwd: "/home/dev/shop",
    branch: "feat/search",
    title: "Probe chat",
    prs: [],
    cost: { usd: 0.00028000000000000003, ms: 96723 },
  });
});

// ── the hooks, as the plugin runs them ──

interface Home {
  state: string;
  config: string;
  env: NodeJS.ProcessEnv;
}

/** A state dir and a Claude Code config folder of its own, with this test process standing in for Claude Code. */
function home(name: string, extra: NodeJS.ProcessEnv = {}): Home {
  const state = path.join(WORK, name, "state");
  const config = path.join(WORK, name, "claude");
  fs.mkdirSync(path.join(config, "sessions"), { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    AUSTERE_AXI_STATE_DIR: state,
    AUSTERE_AXI_PORT: "1",
    AUSTERE_AXI_NO_TAILSCALE: "1",
    AUSTERE_AXI_NO_PR_STATUS: "1",
    AUSTERE_AXI_NO_OPEN: "1",
    AUSTERE_AXI_PERSIST: "",
    AUSTERE_AXI_RUN_ID: "",
    AUSTERE_AXI_RUN_ISOLATED: "",
    OPENUI_TELEMETRY_DISABLED: "1",
    CLAUDE_CONFIG_DIR: config,
    CLAUDE_PID: String(process.pid),
    ...extra,
  };
  return { state, config, env };
}

/** What Claude Code keeps about its own process: the session it is in now. */
function runs(h: Home, session: string): void {
  fs.writeFileSync(
    path.join(h.config, "sessions", `${process.pid}.json`),
    JSON.stringify({ pid: process.pid, sessionId: session, procStart: "134050000000000000" }),
  );
}

const transcript = (h: Home, session: string) =>
  path.join(h.config, "projects", "shop", `${session}.jsonl`);

function cli(h: Home, args: string[], input = "", env: NodeJS.ProcessEnv = {}) {
  const r = spawnSync(process.execPath, ["src/cli/main.ts", ...args], {
    env: { ...h.env, ...env },
    input,
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return r.stdout;
}

/** Run a hook on the input Claude Code gives it; returns the context it adds, or "". */
function hook(
  h: Home,
  event: "start" | "prompt",
  session: string,
  more: Record<string, unknown> = {},
): string {
  if (!("agent_id" in more)) runs(h, session);
  const out = cli(
    h,
    ["chat", "hook", event],
    JSON.stringify({
      session_id: session,
      transcript_path: transcript(h, session),
      cwd: WORK,
      ...(event === "start" ? { source: "startup" } : { prompt: "next" }),
      ...more,
    }),
  );
  if (!out) return "";
  const { hookSpecificOutput } = JSON.parse(out) as {
    hookSpecificOutput: { hookEventName: string; additionalContext: string };
  };
  assert.equal(
    hookSpecificOutput.hookEventName,
    event === "start" ? "SessionStart" : "UserPromptSubmit",
  );
  return hookSpecificOutput.additionalContext;
}

async function withDb<T>(
  h: Home,
  read: (db: Awaited<ReturnType<typeof openDatabase>>) => T,
): Promise<T> {
  const db = await openDatabase(path.join(h.state, "hub.db"));
  try {
    return read(db);
  } finally {
    db.close();
  }
}

/** A card posted from the session, as its agent posts one. */
function post(h: Home, session: string, title: string, ...more: string[]): string {
  const out = cli(h, ["card", "post", "--title", title, "--action", "Yes", ...more], "", {
    CLAUDE_CODE_SESSION_ID: session,
  });
  const id = /\bid: "?([a-f0-9]{12})/.exec(out)?.[1];
  assert.ok(id, out);
  return id;
}

const answer = (h: Home, card: string, reply: string) =>
  withDb(h, (db) =>
    saveAnswer(db, card, { action: null, values: null, reply, notes: [], sent_at: Date.now() }),
  );

const chats = (h: Home) =>
  withDb(
    h,
    (db) =>
      db.prepare("SELECT session, chat FROM chat_sessions ORDER BY rowid").all() as {
        session: string;
        chat: string;
      }[],
  ).then((rows) => rows.map((r) => [r.session, r.chat]));

test("SessionStart asks for cards and markdown replies; a /clear continues the chat, a resume does not", async () => {
  const h = home("registry");
  const context = hook(h, "start", "one");
  assert.match(context, /austere-axi card post/);
  assert.match(context, /plain markdown/);
  hook(h, "start", "two", { source: "clear" });
  // Another session of the same process, resumed, is its own chat.
  hook(h, "start", "three", { source: "resume" });
  // A subagent's hooks register nothing.
  hook(h, "start", "four", { agent_id: "a1" });
  assert.deepEqual(await chats(h), [
    ["one", "one"],
    ["two", "one"],
    ["three", "three"],
  ]);
});

test("a card's answer arrives with the owner's next message, once", async () => {
  const h = home("answers");
  hook(h, "start", "one");
  const card = post(h, "one", "Pick a database");
  await answer(h, card, "Use SQLite");
  // A background task's notification is not the owner's message: the answer waits.
  assert.equal(
    hook(h, "prompt", "one", { prompt: "<task-notification>\n<status>completed</status>" }),
    "",
  );
  // After a `/clear` the chat is still owed what its earlier session asked.
  hook(h, "start", "two", { source: "clear" });
  const context = hook(h, "prompt", "two");
  assert.match(context, /Pick a database/);
  assert.match(context, /Use SQLite/);
  assert.equal(hook(h, "prompt", "two"), "");
  // A new answer is owed again.
  await answer(h, card, "Postgres after all");
  assert.match(hook(h, "prompt", "two"), /Postgres after all/);
});

test("an answer the agent read with `card answer` is not added again; another session reading it changes nothing", async () => {
  const h = home("read-answers");
  hook(h, "start", "one");
  const mine = post(h, "one", "Ship it");
  const theirs = post(h, "one", "Rename it");
  await answer(h, mine, "yes");
  await answer(h, theirs, "no, keep the name");
  cli(h, ["card", "answer", mine], "", { CLAUDE_CODE_SESSION_ID: "one" });
  cli(h, ["card", "answer", theirs], "", { CLAUDE_CODE_SESSION_ID: "someone-else" });
  const context = hook(h, "prompt", "one");
  assert.match(context, /keep the name/);
  assert.doesNotMatch(context, /Ship it/);
});

test("a session whose SessionStart was missed is told with its first message", () => {
  const h = home("missed");
  assert.match(hook(h, "prompt", "one"), /austere-axi card post/);
  assert.equal(hook(h, "prompt", "one"), "");
});

test("a session with no record to read is forgotten after a day, unless it posted a card", async () => {
  const h = home("pruned");
  hook(h, "start", "unsaid");
  hook(h, "start", "posted");
  hook(h, "start", "said");
  post(h, "posted", "Pick a database");
  fs.mkdirSync(path.dirname(transcript(h, "said")), { recursive: true });
  fs.writeFileSync(transcript(h, "said"), RECORD);
  await withDb(h, (db) => db.prepare("UPDATE chat_sessions SET seen_at = 0").run());
  hook(h, "start", "next");
  assert.deepEqual(
    (await chats(h)).map(([session]) => session),
    ["posted", "said", "next"],
  );
});

// ── never holding up a turn ──

test("a hook with a broken state folder or unreadable input says nothing and succeeds", () => {
  const h = home("broken");
  const file = path.join(WORK, "broken", "not-a-folder");
  fs.writeFileSync(file, "");
  const input = JSON.stringify({ session_id: "one", transcript_path: transcript(h, "one") });
  assert.equal(cli(h, ["chat", "hook", "start"], input, { AUSTERE_AXI_STATE_DIR: file }), "");
  assert.equal(cli(h, ["chat", "hook", "prompt"], "not json"), "");
});

/** A folder as bash's PATH names it: a drive letter's colon would split it. */
const shellPath = (dir: string) =>
  dir
    .replaceAll("\\", "/")
    .replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`);

test("the plugin's hook commands let the turn go on without the CLI, or with one that lacks them", () => {
  const { hooks } = JSON.parse(fs.readFileSync("hooks/hooks.json", "utf8")) as {
    hooks: Record<string, { hooks: { command: string; timeout: number }[] }[]>;
  };
  const bin = path.join(WORK, "bin");
  fs.mkdirSync(bin);
  const run = (command: string) => {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"),
    );
    return spawnSync(bash(), ["-c", `PATH="$1"; ${command}`, "hook", shellPath(bin)], {
      env: { ...env, PATH: process.env.PATH },
      encoding: "utf8",
    });
  };
  for (const event of ["SessionStart", "UserPromptSubmit"]) {
    const [{ command, timeout }] = hooks[event][0].hooks;
    assert.equal(timeout, 2);
    fs.rmSync(path.join(bin, "austere-axi"), { force: true });
    const missing = run(command);
    assert.deepEqual([missing.status, missing.stdout], [0, ""]);
    // An older CLI: an unknown command is exit 2, which would erase the owner's prompt.
    fs.writeFileSync(path.join(bin, "austere-axi"), "#!/bin/sh\necho unknown command\nexit 2\n", {
      mode: 0o755,
    });
    const older = run(command);
    assert.deepEqual([older.status, older.stdout], [0, ""]);
    fs.writeFileSync(path.join(bin, "austere-axi"), '#!/bin/sh\necho "$*"\n', { mode: 0o755 });
    const present = run(command);
    assert.deepEqual(
      [present.status, present.stdout],
      [0, `chat hook ${event === "SessionStart" ? "start" : "prompt"}`],
    );
  }
});

// ── with a server ──

async function serve(h: Home): Promise<{ child: ChildProcess; port: number }> {
  const port = await freePort();
  h.env.AUSTERE_AXI_PORT = String(port);
  const child = spawn(process.execPath, ["src/cli/main.ts", "server", "--port", String(port)], {
    env: h.env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  SERVERS.push(child);
  await waitForHealth(port, child);
  return { child, port };
}

test("a page note reaches the next message once, with a server and without", async () => {
  const h = home("notes");
  const srv = await serve(h);
  hook(h, "start", "one");
  const page = path.join(WORK, "notes", "page.html");
  fs.copyFileSync("examples/pr-summary.html", page);
  cli(h, ["open", page, "--no-open"], "", { CLAUDE_CODE_SESSION_ID: "one" });
  const id = await withDb(
    h,
    (db) => (db.prepare("SELECT id FROM artifacts").get() as { id: string }).id,
  );
  const note = async (text: string) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}/s/${id}/send`, {
      method: "POST",
      headers: {
        ...ownerHeaders(h.state),
        origin: `http://127.0.0.1:${srv.port}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ items: [{ kind: "message", text }] }),
    });
    assert.equal(r.status, 200, await r.text());
  };
  await note("Make the title bigger");
  const context = hook(h, "prompt", "one");
  assert.match(context, /Make the title bigger/);
  assert.match(context, /austere-axi reply/);
  assert.equal(hook(h, "prompt", "one"), "");

  await note("And the footer smaller");
  await stop(srv.child);
  const without = hook(h, "prompt", "one");
  assert.match(without, /footer smaller/);
  // Still unanswered, but already given.
  assert.doesNotMatch(without, /title bigger/);
});

test("a server that does not answer costs the notes, not the turn or the answers", async () => {
  const h = home("silent");
  const srv = await serve(h);
  hook(h, "start", "one");
  const page = path.join(WORK, "silent", "page.html");
  fs.copyFileSync("examples/pr-summary.html", page);
  cli(h, ["open", page, "--no-open"], "", { CLAUDE_CODE_SESSION_ID: "one" });
  await answer(h, post(h, "one", "Pick a name"), "Call it shop");
  const id = await withDb(
    h,
    (db) => (db.prepare("SELECT id FROM artifacts").get() as { id: string }).id,
  );
  await fetch(`http://127.0.0.1:${srv.port}/s/${id}/send`, {
    method: "POST",
    headers: {
      ...ownerHeaders(h.state),
      origin: `http://127.0.0.1:${srv.port}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ items: [{ kind: "message", text: "unheard" }] }),
  });
  // Killed outright: shutting down would remove the state dir's lock.
  await stop(srv.child, "SIGKILL");
  // A hung server: its port, which the lock still names, accepts and never replies. In this process, so
  // the hook is run without blocking it.
  const open: net.Socket[] = [];
  const silent = net.createServer((socket) => open.push(socket.on("error", () => {})));
  silent.listen(srv.port, "127.0.0.1");
  await once(silent, "listening");
  try {
    runs(h, "one");
    const started = Date.now();
    const child = spawn(process.execPath, ["src/cli/main.ts", "chat", "hook", "prompt"], {
      env: h.env,
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stdin.end(
      JSON.stringify({
        session_id: "one",
        transcript_path: transcript(h, "one"),
        prompt: "next",
      }),
    );
    const [status] = (await once(child, "close")) as [number];
    assert.equal(status, 0);
    assert.match(out, /Call it shop/);
    // Its own deadline, well inside the hook's timeout plus a slow runner's start of Node.
    assert.ok(Date.now() - started < 4000, `${Date.now() - started} ms`);
  } finally {
    for (const socket of open) socket.destroy();
    silent.close();
  }
});

test("the owner API: cards in place, subagents nested, facts from the record and git, and reads write nothing", async () => {
  const h = home("api");
  const repo = path.join(WORK, "api", "shop");
  fs.mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync("git", [
      "-C",
      repo,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      ...args,
    ]);
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "start");
  git("checkout", "-q", "-b", "feat/search");
  git("commit", "-q", "--allow-empty", "-m", "add search");
  // The session works in the repository under another name, as a link or a Windows short name gives one: it is
  // still not a linked worktree.
  const folder = path.join(WORK, "api", "shop-link");
  fs.symlinkSync(repo, folder, "junction");

  const file = transcript(h, "one");
  const agents = path.join(h.config, "projects", "shop", "one", "subagents");
  fs.mkdirSync(agents, { recursive: true });
  // The recorded session, its folder moved to this repository, with the line Claude Code adds for a pull request.
  const pr = "https://github.com/dev/shop/pull/7";
  fs.writeFileSync(
    file,
    `${RECORD.replaceAll('"/home/dev/shop"', JSON.stringify(folder))}${JSON.stringify({ type: "pr-link", prUrl: pr })}\n`,
  );
  for (const name of ["agent-a1.jsonl", "agent-a1.meta.json"])
    fs.copyFileSync(path.join(FIXTURE, name), path.join(agents, name));

  const srv = await serve(h);
  hook(h, "start", "one", { cwd: folder });
  const carded = "https://github.com/dev/shop/pull/8";
  const card = post(h, "one", "Pick a database", "--url", carded);
  await withDb(h, (db) => {
    // Posted now; the record is from when it was made.
    db.prepare("UPDATE cards SET session = NULL WHERE id = ?").run(card);
    setCardSession(db, card, "one", CARD.at);
  });
  // A session that said nothing and posted nothing is not a chat yet.
  hook(h, "start", "empty");
  runs(h, "one");

  const base = `http://127.0.0.1:${srv.port}/hub/api`;
  const get = async <T>(route: string): Promise<T> => {
    const r = await fetch(base + route, { headers: ownerHeaders(h.state) });
    assert.equal(r.status, 200, route);
    return (await r.json()) as T;
  };
  const before = await get<PulseResponse>("/pulse");
  const list = await get<ChatsResponse>("/chats");
  assert.deepEqual(
    list.chats.map((c) => [c.id, c.title, c.status, c.branch, c.waiting]),
    [["one", "Probe chat", "waiting", "feat/search", 1]],
  );
  const chat = await get<ChatDetailResponse>("/chats/one");
  assert.deepEqual(
    chat.turns.map((t) => [t.who, t.cards]),
    TURNS.map(([who], i) => [who, i === 1 ? [card] : undefined]),
  );
  assert.deepEqual(
    {
      cwd: chat.cwd,
      worktree: chat.worktree,
      ahead: chat.ahead,
      model: chat.model,
      spent: chat.spent?.usd,
      sessions: chat.sessions,
      agents: chat.subagents.map((a) => [a.id, a.type, a.description, a.finished]),
    },
    {
      cwd: folder,
      worktree: false,
      ahead: 1,
      model: "claude-haiku-5-5",
      spent: 0.00028000000000000003,
      sessions: ["one"],
      agents: [["a1", "general-purpose", "Count the files", true]],
    },
  );
  assert.deepEqual(
    chat.prs.map((p) => p.url),
    [pr, carded],
  );
  const agent = await get<ChatAgentResponse>("/chats/one?agent=a1");
  assert.deepEqual(
    agent.turns.map((t) => [t.who, t.text]),
    [
      ["you", "Say how many files"],
      ["mate", "Reply number 10."],
    ],
  );
  const after = await get<PulseResponse>("/pulse");
  assert.deepEqual([after.tick, after.chats], [before.tick, before.chats]);
  // The Inbox filters by it and opens that chat at the card: a card says which chat posted it, and no other does.
  const loose = post(h, "", "No chat posted this");
  const listed = (await get<CardsResponse>("/cards")).groups.flatMap((g) => g.cards);
  assert.deepEqual(
    [card, loose].map((id) => listed.find((x) => x.id === id)?.chat),
    ["one", undefined],
  );
  // The Inbox tab's count of cards comes with the sidebar, so no tab reads the whole card list for it: both cards
  // are open decisions, which wait on the owner.
  const side = await get<{ inbox: { cards_need?: number } }>("/sidebar");
  assert.equal(side.inbox.cards_need, 2);
  // The Mothership view's conversation route went with the view.
  for (const [method, body] of [
    ["GET", undefined],
    ["POST", JSON.stringify({ id: "m-0001-abcd", text: "hi" })],
  ] as const) {
    const gone = await fetch(`${base}/chat`, {
      method,
      body,
      headers: { ...ownerHeaders(h.state), "content-type": "application/json" },
    });
    // No such route: a read finds nothing, a post is refused for its method.
    assert.ok([404, 405].includes(gone.status), `${method} /hub/api/chat answered ${gone.status}`);
  }

  for (const route of [
    "/chats/nope",
    "/chats/..%2F..%2Fsecret",
    "/chats/one?agent=nope",
    "/chats/one?agent=..%2Fone",
  ]) {
    const r = await fetch(base + route, { headers: ownerHeaders(h.state) });
    assert.equal(r.status, 404, route);
  }
  for (const route of ["/chats", "/chats/one"])
    assert.equal((await fetch(base + route)).status, 403, route);

  // The record grows: the stamp moves. The process moves on: the chat ends.
  fs.appendFileSync(file, `${JSON.stringify({ type: "ai-title", aiTitle: "Search" })}\n`);
  const grown = await get<PulseResponse>("/pulse");
  assert.notEqual(grown.chats, before.chats);
  runs(h, "elsewhere");
  assert.notEqual((await get<PulseResponse>("/pulse")).chats, grown.chats);
  const ended = await get<ChatDetailResponse>("/chats/one");
  assert.deepEqual([ended.title, ended.status], ["Search", "ended"]);

  // Once an ended chat is some minutes old its files are not looked at again; its pull request is read for two weeks.
  await withDb(h, (db) => {
    const later = Date.now() + STALE_MS;
    const quiet = chatStamp(db, later);
    const recent = chatStamp(db);
    fs.appendFileSync(file, "{}\n");
    assert.equal(chatStamp(db, later), quiet);
    assert.notEqual(chatStamp(db), recent);
    assert.deepEqual(chatPrUrls(db), [pr]);
    assert.deepEqual(chatPrUrls(db, Date.now() + 15 * 24 * 60 * 60_000), []);
  });
});

test("a note the hook gave up waiting for is not marked received: it comes with a later message", async () => {
  const h = home("slow");
  const srv = await serve(h);
  hook(h, "start", "one");
  const page = path.join(WORK, "slow", "page.html");
  fs.copyFileSync("examples/pr-summary.html", page);
  cli(h, ["open", page, "--no-open"], "", { CLAUDE_CODE_SESSION_ID: "one" });
  const id = await withDb(
    h,
    (db) => (db.prepare("SELECT id FROM artifacts").get() as { id: string }).id,
  );
  const sent = await fetch(`http://127.0.0.1:${srv.port}/s/${id}/send`, {
    method: "POST",
    headers: {
      ...ownerHeaders(h.state),
      origin: `http://127.0.0.1:${srv.port}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ items: [{ kind: "message", text: "Check the totals" }] }),
  });
  assert.equal(sent.status, 200, await sent.text());
  // The real server, whose notes come back later than the hook waits. The CLI trusts a server only by
  // its health proof, which is over the port, so this one signs its own.
  const slow = http.createServer((req, res) => {
    if (req.url?.startsWith("/api/health")) {
      const nonce = new URL(req.url, "http://127.0.0.1").searchParams.get("nonce");
      const proof = createHmac("sha256", ownerHeaders(h.state)["x-austere-key"])
        .update(`${(slow.address() as net.AddressInfo).port}:${nonce}`)
        .digest("base64url");
      return void res.end(JSON.stringify({ name: "austere-axi", proof }));
    }
    const forward = http.request(
      { port: srv.port, method: req.method, path: req.url, headers: req.headers },
      (answered) =>
        setTimeout(
          () => {
            res.writeHead(answered.statusCode ?? 502, answered.headers);
            answered.pipe(res);
          },
          req.url === "/api/feedback" ? 2000 : 0,
        ).unref(),
    );
    // The hook hangs up on it, and so does this.
    forward.on("error", () => res.destroy());
    req.pipe(forward);
  });
  slow.listen(0, "127.0.0.1");
  await once(slow, "listening");
  h.env.AUSTERE_AXI_PORT = String((slow.address() as net.AddressInfo).port);
  try {
    const child = spawn(process.execPath, ["src/cli/main.ts", "chat", "hook", "prompt"], {
      env: h.env,
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stdin.end(
      JSON.stringify({ session_id: "one", transcript_path: transcript(h, "one"), prompt: "next" }),
    );
    assert.deepEqual(await once(child, "close"), [0, null]);
    assert.equal(out, "");
  } finally {
    slow.closeAllConnections();
    slow.close();
  }
  h.env.AUSTERE_AXI_PORT = String(srv.port);
  assert.match(hook(h, "prompt", "one"), /Check the totals/);
});

// ── what two writers or a quiet session must not get wrong ──

test("an answer saved after the one handed over is still owed", async () => {
  const h = home("answer-version");
  hook(h, "start", "one");
  const card = post(h, "one", "Pick a database");
  const at = Date.now();
  const save = (reply: string, sent_at: number) =>
    withDb(h, (db) =>
      saveAnswer(db, card, { action: null, values: null, reply, notes: [], sent_at }, sent_at),
    );
  await save("Use SQLite", at);
  await save("Postgres after all", at + 1);
  // As a hook does that read the first answer before the owner saved the second.
  await withDb(h, (db) => takeAnswer(db, card, at));
  assert.match(hook(h, "prompt", "one"), /Postgres after all/);
});

test("a task's card posted again by a caller that is not Claude Code leaves the earlier chat", async () => {
  const h = home("repost");
  hook(h, "start", "one");
  const card = post(h, "one", "Pick a database", "--task", "db");
  cli(h, ["card", "post", "--title", "Pick a store", "--action", "Yes", "--task", "db"], "", {
    CLAUDE_CODE_SESSION_ID: "",
    CLAUDECODE: "",
  });
  await answer(h, card, "Use SQLite");
  assert.equal(hook(h, "prompt", "one"), "");
});

test("the chats stamp moves when a quiet session stops counting as working", async () => {
  const h = home("quiet");
  hook(h, "start", "one");
  fs.mkdirSync(path.dirname(transcript(h, "one")), { recursive: true });
  fs.writeFileSync(transcript(h, "one"), RECORD);
  await withDb(h, (db) => {
    const later = Date.now() + STALE_MS;
    const now = chatStamp(db);
    assert.equal(chatStamp(db), now);
    const quiet = chatStamp(db, later);
    assert.notEqual(quiet, now);
    // A live session: its record is still looked at, however old.
    fs.appendFileSync(transcript(h, "one"), "{}\n");
    assert.notEqual(chatStamp(db, later), quiet);
  });
});

test("a locked hub.db costs a hook its context, not the hook's timeout", async () => {
  const h = home("locked");
  hook(h, "start", "one");
  const writer = new DatabaseSync(path.join(h.state, "hub.db"));
  try {
    writer.exec("BEGIN IMMEDIATE");
    const started = Date.now();
    assert.equal(hook(h, "prompt", "one"), "");
    // Under the 3 s another command waits for a lock, with a slow runner's start of Node inside it.
    assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
  } finally {
    writer.close();
  }
});

test("the chat's ticket lists its summary page first, then the pages its session wrote, never an archived one", async () => {
  const h = home("pages");
  const srv = await serve(h);
  hook(h, "start", "one");
  const write = (name: string) => {
    const file = path.join(WORK, "pages", name);
    fs.copyFileSync("examples/pr-summary.html", file);
    cli(h, ["open", file, "--no-open"], "", { CLAUDE_CODE_SESSION_ID: "one" });
    return file;
  };
  const other = write("plan.html");
  // The summary page lives where the Stop hook keeps it: <state>/chats/<chat>/summary.html.
  const summary = path.join(h.state, "chats", "one", "summary.html");
  fs.mkdirSync(path.dirname(summary), { recursive: true });
  fs.copyFileSync("examples/pr-summary.html", summary);
  cli(h, ["open", summary, "--no-open"], "", { CLAUDE_CODE_SESSION_ID: "one" });
  const old = write("old.html");
  cli(h, ["archive", old], "", { CLAUDE_CODE_SESSION_ID: "one" });
  // A page another session wrote is not this chat's.
  const foreign = path.join(WORK, "pages", "foreign.html");
  fs.copyFileSync("examples/pr-summary.html", foreign);
  cli(h, ["open", foreign, "--no-open"], "", { CLAUDE_CODE_SESSION_ID: "two" });
  await withDb(h, (db) => setCardSession(db, post(h, "one", "Pick a database"), "one"));

  const r = await fetch(`http://127.0.0.1:${srv.port}/hub/api/chats/one`, {
    headers: ownerHeaders(h.state),
  });
  assert.equal(r.status, 200);
  const chat = (await r.json()) as ChatDetailResponse;
  assert.deepEqual(
    chat.pages.map((p) => [p.file, p.summary]),
    [
      ["summary.html", true],
      [path.basename(other), false],
    ],
  );
});

test("the summary page is the summary when the state folder is reached through a link", async () => {
  const h = home("linked");
  // Page files are stored by real path; the folder the hooks and the server are given is a junction to it.
  const real = fs.realpathSync(h.state);
  const link = path.join(WORK, "linked", "state-link");
  fs.symlinkSync(real, link, "junction");
  h.state = link;
  h.env.AUSTERE_AXI_STATE_DIR = link;
  const srv = await serve(h);
  hook(h, "start", "one");
  const summary = path.join(link, "chats", "one", "summary.html");
  fs.mkdirSync(path.dirname(summary), { recursive: true });
  fs.copyFileSync("examples/pr-summary.html", summary);
  cli(h, ["open", summary, "--no-open"], "", { CLAUDE_CODE_SESSION_ID: "one" });
  await withDb(h, (db) => setCardSession(db, post(h, "one", "Pick a database"), "one"));

  const r = await fetch(`http://127.0.0.1:${srv.port}/hub/api/chats/one`, {
    headers: ownerHeaders(h.state),
  });
  const chat = (await r.json()) as ChatDetailResponse;
  assert.deepEqual(
    chat.pages.map((p) => [p.file, p.summary]),
    [["summary.html", true]],
  );
});

test("the chat's cards come with it, one a pull request's newer card hides in the Cards list included", async () => {
  const h = home("pr-cards");
  const srv = await serve(h);
  hook(h, "start", "one");
  const url = "https://github.com/dev/shop/pull/7";
  const ours = post(h, "one", "Merge the search change", "--url", url);
  await withDb(h, (db) => setCardSession(db, ours, "one"));
  // Another card on the same pull request, newer: the Cards list shows one card for a pull request.
  const theirs = post(h, "two", "Search change checks", "--url", url);
  const headers = ownerHeaders(h.state);
  const listed = (
    (await (await fetch(`http://127.0.0.1:${srv.port}/hub/api/cards`, { headers })).json()) as {
      groups: { cards: { id: string }[] }[];
    }
  ).groups.flatMap((g) => g.cards.map((c) => c.id));
  assert.ok(listed.includes(theirs) && !listed.includes(ours), "the premise: ours is hidden there");

  const chat = (await (
    await fetch(`http://127.0.0.1:${srv.port}/hub/api/chats/one`, { headers })
  ).json()) as ChatDetailResponse;
  assert.deepEqual(
    chat.cards.map((c) => c.id),
    [ours],
  );
});

test("a card says whether the chat that posted it has been given the answer to what it asks now", async () => {
  const h = home("answer-read");
  const srv = await serve(h);
  hook(h, "start", "one");
  const card = post(h, "one", "Pick a database", "--task", "store");
  await withDb(h, (db) => setCardSession(db, card, "one"));
  await answer(h, card, "Use SQLite");
  const headers = ownerHeaders(h.state);
  const read = async () =>
    (
      (await (
        await fetch(`http://127.0.0.1:${srv.port}/hub/api/chats/one`, { headers })
      ).json()) as ChatDetailResponse
    ).cards[0].answer_read;
  assert.equal(await read(), false);
  // The owner's next message hands the answer over.
  assert.match(hook(h, "prompt", "one"), /Use SQLite/);
  assert.equal(await read(), true);
  // The same card asks something new, which nobody has answered.
  assert.equal(post(h, "one", "Pick a table name", "--task", "store"), card);
  assert.equal(await read(), false);
});
