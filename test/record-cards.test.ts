// Cards a chat's own record makes (the captain's ask: a subtask card, a to-do card that ticks as the agent works, and
// a files-changed card with the diff, at no token cost). The lines follow what Claude Code 2.1.353 writes for these
// tools (the Edit and Agent shapes were read from its records; test/fixtures/chats holds a recorded Agent call), cut
// to the fields the reader looks at.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerChatSession } from "../src/cli/chats.ts";
import { readChatDetail } from "../src/cli/chats-read.ts";
import { openDatabase } from "../src/cli/hub.ts";
import { parseSession } from "../src/cli/primary-read.ts";
import type { RecordCard } from "../src/shared/hub-api.ts";

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "austere-record-cards-"));
after(() => fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

let tick = 0;
const stamp = () => new Date(Date.UTC(2026, 11, 20, 9, 0, tick++)).toISOString();
const line = (r: object) => JSON.stringify({ uuid: `u${tick}`, timestamp: stamp(), ...r });
const you = (text: string) => line({ type: "user", message: { role: "user", content: text } });
const use = (id: string, name: string, input: object) =>
  line({
    type: "assistant",
    message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
  });
const answer = (id: string, content: unknown, extra: object = {}, isError = false) =>
  line({
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }],
    },
    ...extra,
  });
const parse = (...lines: string[]) => parseSession(lines.join("\n"), 0, 0).turns;
const records = (turns: { records?: RecordCard[] }[]) => turns.flatMap((t) => t.records ?? []);

test("one turn's edits are one files card: a diff per file, a failed edit left out, the next prompt starts another", () => {
  const cards = records(
    parse(
      you("fix the title"),
      use("e1", "Edit", { file_path: "/w/a.ts", old_string: "one\ntwo", new_string: "uno" }),
      answer("e1", "The file /w/a.ts has been updated successfully."),
      use("e2", "Write", { file_path: "/w/b.ts", content: "x\ny\n" }),
      answer("e2", "File created successfully at: /w/b.ts"),
      use("e3", "Edit", { file_path: "/w/a.ts", old_string: "nope", new_string: "never" }),
      answer("e3", "String to replace not found in file.", {}, true),
      use("e4", "Edit", { file_path: "/w/a.ts", old_string: "tail", new_string: "end" }),
      answer("e4", "updated"),
      you("and now the docs"),
      use("e5", "Edit", { file_path: "/w/c.md", old_string: "a", new_string: "b" }),
      answer("e5", "updated"),
    ),
  );
  assert.equal(cards.length, 2);
  assert.deepEqual(cards[0], {
    kind: "files",
    id: "e1",
    at: Date.UTC(2026, 11, 20, 9, 0, 1),
    files: [
      { path: "/w/a.ts", added: 2, removed: 3, diff: "-one\n-two\n+uno\n-tail\n+end" },
      { path: "/w/b.ts", added: 2, removed: 0, diff: "+x\n+y" },
    ],
  });
  assert.deepEqual(cards[1].kind === "files" && cards[1].files.map((f) => f.path), ["/w/c.md"]);
});

test("a task list is one card that ticks; a finished list is followed by a new card", () => {
  const list = (...s: string[]) => ({
    todos: s.map((status, i) => ({
      content: `step ${i + 1}`,
      status,
      activeForm: `doing ${i + 1}`,
    })),
  });
  const turns = parse(
    you("plan it"),
    use("t1", "TodoWrite", list("in_progress", "pending")),
    answer("t1", "Todos have been modified successfully."),
    use("t2", "TodoWrite", list("completed", "in_progress")),
    answer("t2", "ok"),
    use("t3", "TodoWrite", list("completed", "completed")),
    answer("t3", "ok"),
    you("next"),
    use("t4", "TodoWrite", list("pending")),
    answer("t4", "ok"),
  );
  const cards = records(turns);
  assert.deepEqual(
    cards.map((c) => c.kind === "todo" && [c.id, c.items.map((i) => i.status)]),
    [
      ["t1", ["completed", "completed"]],
      ["t4", ["pending"]],
    ],
  );
});

test("numbered tasks: TaskCreate adds, TaskUpdate by its number ticks", () => {
  const [card] = records(
    parse(
      you("go"),
      use("c1", "TaskCreate", { subject: "Read", description: "d", activeForm: "Reading" }),
      answer("c1", "Task #1 created successfully: Read"),
      use("c2", "TaskCreate", { subject: "Write", description: "d" }),
      answer("c2", "Task #2 created successfully: Write"),
      use("u1", "TaskUpdate", { taskId: "2", status: "in_progress" }),
      answer("u1", "Updated task #2 status"),
      use("u2", "TaskUpdate", { taskId: "1", status: "completed" }),
      answer("u2", "Updated task #1 status"),
    ),
  );
  assert.deepEqual(card.kind === "todo" && card.items, [
    { text: "Read", status: "completed" },
    { text: "Write", status: "in_progress" },
  ]);
});

test("a subagent launched in the background says running, with the id its chat opens by", () => {
  const [card] = records(
    parse(
      you("delegate"),
      use("a1", "Agent", { description: "Port forms", prompt: "Do the forms.\nMore." }),
      answer(
        "a1",
        [
          {
            type: "text",
            text: "Async agent launched successfully.\nagentId: a98f8cf84bcbbc0ee (internal)",
          },
        ],
        {
          toolUseResult: { isAsync: true, status: "async_launched", agentId: "a98f8cf84bcbbc0ee" },
        },
      ),
    ),
  );
  assert.deepEqual(card, {
    kind: "subtask",
    id: "a1",
    at: card.at,
    goal: "Port forms",
    state: "running",
    result: null,
    agent: "a98f8cf84bcbbc0ee",
  });
});

test("a recorded foreground subagent call is done with its answer", () => {
  const record = fs.readFileSync(
    path.join(import.meta.dirname, "fixtures", "chats", "session.jsonl"),
    "utf8",
  );
  const [card] = records(parseSession(record, 0, 0).turns);
  assert.equal(card.kind === "subtask" && card.goal, "Count the files");
  assert.equal(card.kind === "subtask" && card.state, "done");
  assert.equal(card.kind === "subtask" && card.result, "ok");
});

test("the chat settles a background subagent from its own files", async () => {
  const transcript = path.join(WORK, "projects", "p", "s1.jsonl");
  const dir = path.join(WORK, "projects", "p", "s1", "subagents");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    transcript,
    [
      you("delegate"),
      use("a1", "Agent", { description: "Port forms", prompt: "p" }),
      answer("a1", "Async agent launched successfully.\nagentId: ab12", {
        toolUseResult: { isAsync: true, agentId: "ab12" },
      }),
      use("a2", "Agent", { description: "Port charts", prompt: "p" }),
      answer("a2", "Async agent launched successfully.\nagentId: cd34", {
        toolUseResult: { isAsync: true, agentId: "cd34" },
      }),
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(dir, "agent-ab12.meta.json"),
    JSON.stringify({ agentType: "general-purpose", description: "Port forms", finished: true }),
  );
  fs.writeFileSync(
    path.join(dir, "agent-ab12.jsonl"),
    [
      line({ type: "user", isSidechain: true, message: { role: "user", content: "p" } }),
      line({
        type: "assistant",
        isSidechain: true,
        message: { role: "assistant", content: [{ type: "text", text: "Ported all six forms." }] },
      }),
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(dir, "agent-cd34.meta.json"),
    JSON.stringify({ agentType: "general-purpose", description: "Port charts" }),
  );
  const db = await openDatabase(path.join(WORK, "hub.db"));
  try {
    registerChatSession(db, { session: "s1", transcript, cwd: WORK, pid: null, procStart: null });
    const chat = await readChatDetail(db, "s1", Date.now());
    assert.deepEqual(
      records(chat?.turns ?? []).map((c) => c.kind === "subtask" && [c.agent, c.state, c.result]),
      [
        ["ab12", "done", "Ported all six forms."],
        ["cd34", "running", null],
      ],
    );
  } finally {
    db.close();
  }
});
