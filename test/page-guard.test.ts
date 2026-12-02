import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { writePageGuard } from "../src/cli/page-guard.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "austere-page-guard-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
writePageGuard(dir);
const guard = path.join(dir, "page-guard.cjs");

function decide(event: unknown): number | null {
  const input = typeof event === "string" ? event : JSON.stringify(event);
  return spawnSync(process.execPath, [guard], { input, encoding: "utf8" }).status;
}
const bash = (command: string) => decide({ tool_name: "Bash", tool_input: { command } });

test("page guard: one plain austere-axi command passes", () => {
  for (const command of [
    "austere-axi feedback plan.html",
    "  austere-axi patch plan.html --from map.txt",
    "austere-axi reply plan.html --agent-reply 'Moved it; cost is $5 | see `x` (done) & more'",
    `austere-axi reply plan.html --agent-reply "Done, it's Friday now"`,
    String.raw`austere-axi reply plan.html --agent-reply "a \"quoted\" \$5 word"`,
    "austere-axi",
  ])
    assert.equal(bash(command), 0, command);
});

test("page guard: anything else is refused, with the reason on stderr", () => {
  for (const command of [
    "cat secret.txt",
    "head -n 5 secret.txt",
    "austere-axi-evil feedback",
    "FOO=1 austere-axi feedback plan.html",
    "austere-axi feedback plan.html; cat secret.txt",
    "austere-axi feedback plan.html && cat secret.txt",
    "austere-axi feedback plan.html | sh",
    "austere-axi feedback plan.html > out.txt",
    "austere-axi note plan.html --note-file - < secret.txt",
    "austere-axi reply plan.html --agent-reply $(cat secret.txt)",
    'austere-axi reply plan.html --agent-reply "$(cat secret.txt)"',
    `austere-axi reply plan.html --agent-reply "a'$(cat secret.txt)'"`,
    "austere-axi reply plan.html --agent-reply `cat secret.txt`",
    'austere-axi reply plan.html --agent-reply "`id`"',
    "austere-axi reply plan.html --agent-reply 'unclosed",
    "austere-axi feedback plan.html\ncat secret.txt",
    "austere-axi feedback plan.html & cat secret.txt",
    "austere-axi feedback {plan,secret}.txt",
  ])
    assert.equal(bash(command), 2, command);
  const r = spawnSync(process.execPath, [guard], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "cat x" } }),
    encoding: "utf8",
  });
  assert.match(r.stderr, /only run austere-axi's own commands/);
});

test("page guard: other tools and unreadable input are refused", () => {
  assert.equal(decide({ tool_name: "Read", tool_input: { file_path: "secret.txt" } }), 2);
  assert.equal(decide({ tool_name: "mcp__x__y", tool_input: {} }), 2);
  assert.equal(decide({ tool_name: "Bash", tool_input: {} }), 2);
  assert.equal(decide("not json"), 2);
});
