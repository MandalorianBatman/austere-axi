// Which chat made a page: titles and folders from the agents' own files, the command that opens a chat again (run in a
// real shell), and that none of it reaches a teammate.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { registerSession } from "../src/cli/agent-sessions.ts";
import type { AgentSessionRow } from "../src/cli/agent-sessions.ts";
import { detectCaller } from "../src/cli/caller.ts";
import {
  describeChat,
  findChatFile,
  pageChats,
  resumeCommand,
  saveChats,
} from "../src/cli/chats.ts";
import { openDatabase } from "../src/cli/hub.ts";
import { recordRevision } from "../src/cli/history.ts";
import { chatName } from "../src/shared/chat-name.ts";
import type { ChatSummary } from "../src/shared/hub-api.ts";
import { claimLink, ownerHeaders } from "./owner.ts";
import { freePort } from "./port.ts";
import { noChat } from "./work.ts";

const MAIN = path.resolve("src/cli/main.ts");
const WORK = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-chats-")));
const STATE = path.join(WORK, "state");
const CLAUDE = path.join(WORK, "claude");
/** A folder no shell takes unquoted (Windows file names have no double quote). */
const START = path.join(
  WORK,
  process.platform === "win32" ? "it's a $HOME" : `it's \\'; a "$HOME" \`id\``,
);
const PORT = await freePort();
const ENV: NodeJS.ProcessEnv = {
  ...noChat(),
  AUSTERE_AXI_STATE_DIR: STATE,
  AUSTERE_AXI_PORT: String(PORT),
  AUSTERE_AXI_NO_TAILSCALE: "1",
  AUSTERE_AXI_LINK_HOST: "127.0.0.1",
  AUSTERE_AXI_NO_OPEN: "1",
  AUSTERE_AXI_PERSIST: "1",
  OPENUI_TELEMETRY_DISABLED: "1",
  CLAUDE_CONFIG_DIR: CLAUDE,
};

const jsonl = (...lines: unknown[]): string => lines.map((l) => `${JSON.stringify(l)}\n`).join("");
const write = (file: string, text: string): string => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
const claudeFile = (id: string): string =>
  path.join(CLAUDE, "projects", "-some-folder", `${id}.jsonl`);
const page = (text: string): string =>
  `<!doctype html><html><head><title>Plan</title><script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>\n<body><script type="text/openui">\nroot = Stack([intro])\nintro = TextContent("${text}")\n</script></body></html>\n`;

function cli(env: NodeJS.ProcessEnv, args: string[], stdin = ""): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [MAIN, ...args], { env: { ...ENV, ...env }, cwd: WORK });
    let out = "";
    child.stdout.on("data", (c: Buffer) => (out += c));
    child.on("close", () => resolve(out));
    child.stdin.end(stdin);
  });
}

before(() => fs.mkdirSync(START));
after(async () => {
  await cli({}, ["stop"]);
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

/** A hub.db with one page, and a chat that opened it. */
async function withPage(
  run: (
    db: DatabaseSync,
    wrote: (
      harness: "claude" | "omp" | "codex" | "copilot",
      id: string,
      file: string | undefined,
      at: number,
    ) => void,
  ) => void,
): Promise<void> {
  const dir = fs.mkdtempSync(path.join(WORK, "db-"));
  const db = await openDatabase(path.join(dir, "hub.db"));
  try {
    db.exec(
      "INSERT INTO artifacts (id, file, project, created_at, updated_at) VALUES ('p', '/p.html', '', 1, 1)",
    );
    run(db, (harness, sessionId, sessionFile, at) => {
      registerSession(
        db,
        { harness, sessionId, sessionFile, cwd: "/where/the/last/command/ran" },
        { artifactIds: ["p"], action: "patch", at },
      );
    });
  } finally {
    db.close();
  }
}

test("Claude Code: the newest title from the end of the file, the starting folder from its first line", async () => {
  const id = "11111111-aaaa-4aaa-8aaa-000000000001";
  const file = write(
    claudeFile(id),
    jsonl(
      { type: "queue-operation" },
      { type: "user", isMeta: true, cwd: START, message: { role: "user", content: "<reminder>" } },
      {
        type: "user",
        cwd: START,
        message: { role: "user", content: [{ type: "text", text: "Compare the\nqueues" }] },
      },
      { type: "ai-title", aiTitle: "Old title" },
      {
        type: "assistant",
        cwd: "/elsewhere",
        message: { role: "assistant", content: "x".repeat(400_000) },
      },
      { type: "custom-title", customTitle: "Pick a queue" },
      { type: "assistant", message: { role: "assistant", content: "customTitle" } },
    ),
  );
  assert.equal(findChatFile({ harness: "claude", sessionId: id }, ENV), file);
  assert.equal(findChatFile({ harness: "claude", sessionId: "nobody" }, ENV), undefined);
  await withPage((db, wrote) => {
    wrote("claude", id, file, 1);
    let { chat } = pageChats(db, "p");
    assert.equal(chat?.title, "Pick a queue");
    assert.equal(chat?.agent, "Claude Code");
    assert.equal(chat?.folder, path.basename(START));
    assert.ok(chat?.resume?.endsWith(`claude --resume ${id}`));

    fs.appendFileSync(file, jsonl({ type: "custom-title", customTitle: "Renamed" }));
    assert.equal(
      pageChats(db, "p").chat?.title,
      "Renamed",
      "a new title shows without a new write",
    );
    saveChats(db);
    fs.rmSync(file);
    chat = pageChats(db, "p").chat;
    assert.equal(chat?.title, "Renamed", "the saved name outlives the file");
    assert.equal(chat?.folder, path.basename(START));
    assert.equal(chat?.resume, undefined, "but there is nothing to reopen");
  });
});

test("omp and Codex: their titles, and the first message for a chat without one", async () => {
  const omp = write(
    path.join(WORK, "omp sessions", "a.jsonl"),
    jsonl(
      { type: "title", title: "" },
      { type: "session", id: "o1", cwd: START },
      {
        type: "message",
        message: { role: "user", content: [{ type: "text", text: "Plan the move" }] },
      },
    ),
  );
  const codex = write(
    path.join(
      WORK,
      "codex",
      "sessions",
      "2026",
      "12",
      "29",
      "rollout-2026-12-29T10-00-00-c1.jsonl",
    ),
    jsonl(
      { type: "session_meta", payload: { id: "c1", cwd: START } },
      { type: "event_msg", payload: { type: "user_message", message: "Fix it" } },
    ),
  );
  const env = { CODEX_HOME: path.join(WORK, "codex") };
  assert.equal(findChatFile({ harness: "codex", sessionId: "c1" }, env), codex);
  assert.deepEqual(detectCaller({ CODEX_THREAD_ID: "c1" }, undefined, null), {
    harness: "codex",
    sessionId: "c1",
  });
  await withPage((db, wrote) => {
    wrote("omp", "o1", omp, 1);
    assert.equal(pageChats(db, "p").chat?.title, "Plan the move");
    wrote("codex", "c1", codex, 2);
    const both = pageChats(db, "p");
    assert.equal(both.chat?.title, "Fix it");
    assert.equal(both.madeBy?.title, "Plan the move", "another chat made the page");
    write(
      path.join(WORK, "codex", "session_index.jsonl"),
      jsonl(
        { id: "c1", thread_name: "Old" },
        { id: "c1", thread_name: "Fix the build" },
        { id: "c2", thread_name: "No" },
      ),
    );
    assert.equal(pageChats(db, "p").chat?.title, "Fix the build");
    assert.match(String(pageChats(db, "p").chat?.resume), /codex resume c1$/);
  });
});

test("a chat without a title: its first message when all of it is one short line, else when it started", async () => {
  const at = "2026-12-26T02:30:25.953Z";
  const chat = (id: string, ...content: string[]): string =>
    write(
      path.join(WORK, "omp sessions", `${id}.jsonl`),
      jsonl(
        { type: "title", title: id === "titled" ? "Pick a queue" : "" },
        { type: "session", id, cwd: START, timestamp: at },
        { type: "message", message: { role: "user", content: content.map((text) => ({ text })) } },
        // A later message never names the chat.
        { type: "message", message: { role: "user", content: [{ text: "and now this" }] } },
      ),
    );
  const long =
    "You are a made-up helper that waters the plants of a made-up office every morning, ok";
  await withPage((db, wrote) => {
    const named = (id: string, ...content: string[]): (string | null | undefined)[] => {
      wrote("omp", id, chat(id, ...content), 1);
      const row = db
        .prepare("SELECT * FROM agent_sessions WHERE session_id = ?")
        .get(id) as unknown as AgentSessionRow;
      const seen = describeChat(row);
      assert.equal(row.title, seen.title, "saved as shown");
      return [seen.title, chatName(seen, "UTC", Date.parse("2026-12-30"))];
    };
    const untitled = [null, "Untitled chat, 26 Dec 02:30"];
    assert.equal(long.length > 80, true);
    assert.equal(named("titled", long)[1], "Pick a queue");
    assert.equal(named("short", "give me an overview")[1], "give me an overview");
    assert.equal(
      named("tagged", "<system-reminder>be nice</system-reminder>", "water them")[1],
      "water them",
    );
    assert.equal(
      named("joined", "<system-reminder>be nice</system-reminder>\nwater them")[1],
      "water them",
    );
    assert.equal(
      named("quoted", "why <command-name>/clear</command-name>?")[1],
      "why <command-name>/clear</command-name>?",
    );
    assert.equal(named("angle", "<b> is broken")[1], "<b> is broken");
    assert.deepEqual(named("task", `<task>${long}</task>`), untitled);
    assert.deepEqual(named("command", "<command-name>/water</command-name>"), untitled);
    assert.equal(named("just", long.slice(0, 80))[1], long.slice(0, 80));
    assert.deepEqual(named("long", long), untitled);
    assert.deepEqual(named("lines", "Water the plants\nof the office"), untitled);
    assert.deepEqual(named("parts", "Water the plants", "of the office"), untitled);
  });
  const start = { title: null, started_at: Date.parse(at) };
  assert.equal(
    chatName(start, "Asia/Kolkata", Date.parse("2027-01-02")),
    "Untitled chat, 26 Dec 2026 08:00",
    "the reader's clock, and the year when it is another",
  );
});

test("names saved by the builds before 0.47.0 are read again", async () => {
  const file = path.join(fs.mkdtempSync(path.join(WORK, "db-")), "hub.db");
  let db = await openDatabase(file);
  registerSession(
    db,
    {
      harness: "omp",
      sessionId: "old",
      sessionFile: write(
        path.join(WORK, "omp sessions", "old.jsonl"),
        jsonl(
          { type: "session", id: "old", timestamp: "2026-12-26T02:30:25.953Z" },
          { type: "message", message: { role: "user", content: "Water the plants\nevery day" } },
        ),
      ),
    },
    { artifactIds: [], action: "patch", at: 1 },
  );
  db.exec(
    "ALTER TABLE agent_sessions DROP COLUMN started_at; UPDATE agent_sessions SET title = 'Water the plants every day'; PRAGMA user_version = 30",
  );
  db.close();
  db = await openDatabase(file);
  try {
    assert.equal(db.prepare("SELECT title FROM agent_sessions").get()?.title, null);
  } finally {
    db.close();
  }
});

test("the chat of a page is who wrote it last, never one that only listened or looked", async () => {
  await withPage((db, wrote) => {
    assert.deepEqual(pageChats(db, "p"), { chat: null, madeBy: undefined });
    wrote("omp", "first", undefined, 1);
    wrote("copilot", "second", undefined, 2);
    registerSession(
      db,
      { harness: "claude", sessionId: "listener" },
      { artifactIds: ["p"], action: "poll", at: 9 },
    );
    assert.equal(pageChats(db, "p").chat?.agent, "Copilot CLI");
    // `first` signs the newest version; `second` then opens the page again and changes nothing.
    const first = db.prepare("SELECT id FROM agent_sessions WHERE session_id = 'first'").get()?.id;
    recordRevision(db, "p", page("v1"), { source: "patch", agentSessionId: String(first) });
    const open = (sessionId: string, at: number): void => {
      registerSession(
        db,
        { harness: "copilot", sessionId },
        { artifactIds: ["p"], action: "open", at },
      );
    };
    open("second", 10);
    const { chat, madeBy } = pageChats(db, "p");
    assert.equal(chat?.agent, "omp");
    assert.equal(madeBy, undefined, "it made the page too");
    assert.equal(chat?.title, null);
    assert.equal(chat?.resume, undefined, "no file, no command");
    // An edit of the file nobody signed is the chat's that opens the page with it; the owner's restore is nobody's.
    recordRevision(db, "p", page("v2"), { source: "file" });
    assert.equal(pageChats(db, "p").chat?.agent, "omp");
    open("second", 11);
    assert.equal(pageChats(db, "p").chat?.agent, "Copilot CLI");
    recordRevision(db, "p", page("v1"), { source: "restore" });
    registerSession(
      db,
      { harness: "dsh", sessionId: "looks" },
      { artifactIds: ["p"], action: "open", at: 12 },
    );
    assert.equal(pageChats(db, "p").chat?.agent, "Copilot CLI");
    // 0.46.0 let `check` sign a version: that chat did not write the page.
    const listener = db
      .prepare("SELECT id FROM agent_sessions WHERE session_id = 'listener'")
      .get()?.id;
    recordRevision(db, "p", page("v3"), { source: "open", agentSessionId: String(listener) });
    assert.equal(pageChats(db, "p").chat?.agent, "Copilot CLI");
  });
});

test("the reopen command refuses ids and paths no agent makes, and quotes for the shell", () => {
  const ok = { harness: "claude" as const, sessionId: "a-1", file: "/f.jsonl", cwd: "/w" };
  assert.equal(resumeCommand(ok, "linux"), "cd '/w' && claude --resume a-1");
  assert.equal(
    resumeCommand({ ...ok, harness: "omp", file: "/a b/it's.jsonl" }, "linux"),
    `cd '/w' && omp --resume='/a b/it'\\''s.jsonl'`,
  );
  assert.equal(
    resumeCommand({ ...ok, file: "C:\\f", cwd: "C:\\it's" }, "win32"),
    "Set-Location -LiteralPath 'C:\\it''s'; claude --resume a-1",
  );
  assert.match(
    String(resumeCommand({ ...ok, file: "C:\\f", cwd: "C:\\a’; calc" }, "win32")),
    /a’’; calc'; claude/,
  );
  // fish reads \\' inside single quotes as a quote, so a backslash stands outside them.
  assert.equal(
    resumeCommand({ ...ok, cwd: "/a\\'b" }, "linux"),
    `cd '/a'\\\\''\\''b' && claude --resume a-1`,
  );
  assert.equal(
    resumeCommand({ ...ok, harness: "omp", cwd: undefined }, "linux"),
    "omp --resume='/f.jsonl'",
    "omp opens a chat whose folder is gone",
  );
  for (const bad of [
    { sessionId: "a; rm -rf x" },
    { sessionId: "$(id)" },
    { sessionId: "--print" },
    { sessionId: "" },
    { cwd: "relative" },
    { cwd: "/two\nlines" },
    { file: "/esc\u001b[31m" },
    { cwd: undefined },
    { harness: "opencode" as const },
  ])
    assert.equal(resumeCommand({ ...ok, ...bad }, "linux"), undefined, JSON.stringify(bad));
});

test(
  "run from another folder, the command starts the agent in the chat's folder with its id or file",
  { skip: process.platform === "win32" && "sh" },
  () => {
    const bin = path.join(WORK, "bin");
    for (const name of ["claude", "omp"]) {
      write(path.join(bin, name), `#!/bin/sh\npwd\nprintf '%s\\n' "$@"\n`);
      fs.chmodSync(path.join(bin, name), 0o755);
    }
    const file = path.join(START, "chat.jsonl");
    const run = (harness: "claude" | "omp"): string[] =>
      execFileSync(
        "sh",
        ["-c", String(resumeCommand({ harness, sessionId: "s1", file, cwd: START }))],
        {
          cwd: os.tmpdir(),
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
          encoding: "utf8",
        },
      ).split("\n");
    assert.deepEqual(run("claude").slice(0, 3), [START, "--resume", "s1"]);
    assert.deepEqual(run("omp").slice(0, 2), [START, `--resume=${file}`]);
  },
);

test("the owner's review page gets the chat; a teammate gets nothing of it in any answer", async () => {
  const id = "22222222-bbbb-4bbb-8bbb-000000000002";
  const chatFile = write(
    claudeFile(id),
    jsonl(
      { type: "user", cwd: START, message: { role: "user", content: "SECRET-PROMPT" } },
      { type: "ai-title", aiTitle: "SECRET-TITLE" },
    ),
  );
  const file = write(path.join(WORK, "pages", "plan.html"), page("hello"));
  const me = { CLAUDE_CODE_SESSION_ID: id };
  const opened = await cli(me, ["open", file]);
  assert.match(opened, /claude 000002 registered/);
  await cli(me, ["patch", file], 'intro = TextContent("patched")\n');
  const base = `http://127.0.0.1:${PORT}`;
  const owner = ownerHeaders(STATE);
  const link = /http:\/\/\S+invite=[\w-]+/.exec(await cli({}, ["share", file, "--as", "Ana"]))?.[0];
  assert.ok(link);
  const sid = new URL(link).pathname.split("/")[2];

  const hist = (await (
    await fetch(`${base}/s/${sid}/history`, { headers: { cookie: owner.cookie } })
  ).json()) as { chat: ChatSummary | null; madeBy?: ChatSummary };
  assert.equal(hist.chat?.title, "SECRET-TITLE");
  assert.match(String(hist.chat?.resume), new RegExp(`claude --resume ${id}$`));
  assert.equal(hist.madeBy, undefined);

  const cookie = await claimLink(PORT, link);
  const headers = { cookie, origin: base, "content-type": "application/json" };
  // The event stream stays open: what arrives while a note is sent, answered and the page changes.
  const stop = new AbortController();
  let stream = "";
  const events = await fetch(`${base}/s/${sid}/events`, { headers, signal: stop.signal });
  const reading = (async () => {
    const text = new TextDecoder();
    for await (const c of events.body!) stream += text.decode(c as Uint8Array, { stream: true });
  })().catch(() => {});
  const sent = await fetch(`${base}/s/${sid}/send`, {
    method: "POST",
    headers,
    body: JSON.stringify({ items: [{ kind: "message", text: "from Ana" }] }),
  });
  assert.equal(sent.status, 200);
  const held = (await sent.clone().json()) as { entry: { id: string } };
  await fetch(`${base}/s/${sid}/release`, {
    method: "POST",
    headers: { cookie: owner.cookie, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ ids: [held.entry.id] }),
  });
  assert.match(await cli(me, ["feedback", file]), /from Ana/);
  await cli(me, ["reply", file, "--agent-reply", "done, Ana"]);
  await cli(me, ["patch", file], 'intro = TextContent("patched again")\n');
  for (
    let i = 0;
    i < 50 && !(stream.includes("done, Ana") && stream.includes("patched again"));
    i++
  )
    await new Promise((r) => setTimeout(r, 100));
  assert.match(stream, /done, Ana/);
  assert.match(stream, /patched again/);

  const answers: [string, string][] = [
    ["send", await sent.text()],
    ["events", stream],
  ];
  const html = await (await fetch(`${base}/s/${sid}`, { headers })).text();
  const frame = JSON.parse(`"${/"artifactUrl":"([^"]+)"/.exec(html)?.[1]}"`) as string;
  answers.push(["page", html], ["frame", await (await fetch(base + frame, { headers })).text()]);
  assert.match(answers[3][1], /patched again/, "the frame is the page");
  for (const [method, route, status] of [
    ["GET", "/transcript", 200],
    ["GET", "/history", 403],
    ["GET", "/history?statement=intro", 403],
    ["GET", "/boot", 403],
    ["GET", "/share", 403],
    ["GET", "/agent-prompt", 403],
    ["GET", "/archive", 403],
    ["GET", "/export", 403],
    ["POST", "/viewed", 403],
    ["POST", "/restore", 403],
  ] as const) {
    const r = await fetch(`${base}/s/${sid}${route}`, {
      method,
      headers,
      body: method === "POST" ? "{}" : undefined,
    });
    assert.equal(r.status, status, route);
    answers.push([route, (await r.text()) + JSON.stringify([...r.headers])]);
  }
  for (const route of [
    "/",
    "/pages",
    "/hub/api/pages",
    "/hub/api/pages?view=archived",
    "/hub/api/settings",
    "/hub/api/search?q=plan",
    `/hub/api/page/${sid}`,
  ]) {
    const r = await fetch(base + route, { headers });
    assert.equal(r.status, 403, route);
    answers.push([route, await r.text()]);
  }
  stop.abort();
  await reading;
  for (const [what, text] of answers)
    for (const secret of [
      "SECRET",
      id,
      "000002",
      path.basename(START),
      "resume",
      chatFile,
      "Claude",
    ])
      assert.ok(!text.includes(secret), `${what} tells a teammate ${secret}`);
});
