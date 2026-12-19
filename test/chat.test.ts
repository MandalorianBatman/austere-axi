// The First mate's conversation (src/cli/primary-read.ts): a Claude Code session file read as turns, and where it is looked
// for. The fixture is a trimmed session in Claude Code's own record format; no real session is read.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { parseSession, sessionDir } from "../src/cli/primary-read.ts";

const SESSION = fs.readFileSync(
  path.join(import.meta.dirname, "fixtures", "firstmate", "claude", "session.jsonl"),
  "utf8",
);
const at = (s: string) => Date.parse(`2026-12-14T${s}Z`);

test("a session's turns: the owner's typed words, the First mate's words and its tool calls one line each", () => {
  const { turns, working } = parseSession(SESSION, at("12:24:05"), at("12:25:00"));
  assert.deepEqual(
    turns.map((t) => ({ who: t.who, at: t.at, text: t.text, tools: t.tools })),
    [
      {
        who: "you",
        at: at("08:40:00"),
        text: "Pull my bank transactions into ledger every night so I stop typing them in.",
        tools: undefined,
      },
      {
        who: "mate",
        at: at("08:40:05"),
        text: "Started **LDG-22**. It needs your bank key before the first run, so it will ask you:\n\n- the key stays on this machine\n- the import runs at 02:00",
        tools: ["Bash: Start LDG-22 for the nightly import"],
      },
      // A wake (a task notification) starts the First mate's next turn and is not shown.
      {
        who: "mate",
        at: at("11:58:02"),
        text: "I asked LDG-14 to drop bills from part 1. The card updates in place and marks what changed.",
        tools: ["Bash: Read the captain's inbox", "Bash: Tell LDG-14 to drop bills"],
      },
      // Meta lines and side conversations (subagents) are left out.
      {
        who: "you",
        at: at("12:24:00"),
        text: "Why is the calendar task taking so long?",
        tools: undefined,
      },
      { who: "mate", at: at("12:24:04"), text: "", tools: ["Read: TRL-9.log"] },
    ],
  );
  assert.deepEqual(working, { since: at("12:24:00"), doing: "Read: TRL-9.log" });
});

test("working: not after the First mate's last words, nor when the session has gone quiet", () => {
  const done = SESSION.split("\n").slice(0, 12).join("\n");
  assert.equal(parseSession(done, at("11:58:30"), at("11:59:00")).working, null);
  assert.equal(
    parseSession(SESSION, at("12:24:05"), at("13:00:00")).working,
    null,
    "15 minutes quiet",
  );
  // A cut first line (the tail of a long file) is skipped.
  assert.equal(parseSession(`{"type":"us\n${SESSION}`, 0, 0).turns.length, 5);
});

test(
  "sessionDir: Claude Code's projects folder for the home, under CLAUDE_CONFIG_DIR",
  { skip: process.platform === "win32" && "POSIX paths" },
  () => {
    const was = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = "/tmp/cc";
    try {
      assert.equal(
        sessionDir("/home/captain/first.mate"),
        "/tmp/cc/projects/-home-captain-first-mate",
      );
    } finally {
      if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = was;
    }
  },
);

test("an interruption ends the working; a compaction's summary, harness tags and odd blocks are not turns; the owner's [brackets] are", () => {
  const rec = (type: string, content: unknown, t: string, extra = {}) =>
    JSON.stringify({
      type,
      uuid: t,
      timestamp: `2026-12-14T${t}Z`,
      message: { role: type, content },
      ...extra,
    });
  const text = [
    rec("user", "Run the tests", "10:00:00"),
    rec(
      "assistant",
      [null, { type: "tool_use", name: "Bash", input: { command: "npm test" } }],
      "10:00:01",
    ),
    rec("user", [{ type: "text", text: "[Request interrupted by user for tool use]" }], "10:00:05"),
    rec("user", "This session is being continued from a previous conversation...", "10:00:06", {
      isCompactSummary: true,
      isVisibleInTranscriptOnly: true,
    }),
    rec("user", "<command-name>/compact</command-name>", "10:00:07"),
    rec("user", "[urgent] stop LDG-22 now", "10:00:08"),
  ].join("\n");
  const { turns, working } = parseSession(text, at("10:00:08"), at("10:00:09"));
  assert.deepEqual(
    turns.map((t) => `${t.who}: ${t.text || t.tools?.join()}`),
    ["you: Run the tests", "mate: Bash: npm test", "you: [urgent] stop LDG-22 now"],
  );
  assert.deepEqual(working, { since: at("10:00:08"), doing: null });
  assert.equal(
    parseSession(text.split("\n").slice(0, 3).join("\n"), at("10:00:05"), at("10:00:06")).working,
    null,
  );
});
