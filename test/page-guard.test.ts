import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { writePageGuard } from "../src/cli/page-guard.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "austere-page-guard-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const work = path.join(dir, "work");
const page = path.join(work, "plan.html");
// The hook command ends with the pages argument; the script is the file before it.
const command = writePageGuard(path.join(dir, "bin"), [page]);
const arg = command.split(" ").pop() as string;
const guard = path.join(dir, "bin", "page-guard.cjs");

function run(event: unknown): { status: number | null; stderr: string } {
  const input = typeof event === "string" ? event : JSON.stringify(event);
  const r = spawnSync(process.execPath, [guard, arg], { input, encoding: "utf8" });
  return { status: r.status, stderr: r.stderr };
}
const bash = (cmd: string, cwd = work) =>
  run({ tool_name: "Bash", tool_input: { command: cmd }, cwd }).status;
const P = JSON.stringify(page);

test("page guard: feedback, patch and reply on the run's page pass", () => {
  for (const cmd of [
    `austere-axi feedback ${P}`,
    "austere-axi feedback plan.html --peek",
    `  austere-axi reply ${P} --cursor 4`,
    `austere-axi reply ${P} --agent-reply "#1 * ? [x] ~ done"`,
    "austere-axi reply plan.html --agent-reply 'see #2, ~/x and *.html'",
    `austere-axi reply ${P} --cursor=4 --agent-reply 'Moved it; cost is $5 | see \`x\` (done) & more'`,
    `austere-axi reply ${P} --cursor 4 --agent-reply "Done, it's Friday now"`,
    String.raw`austere-axi reply plan.html --agent-reply "a \"quoted\" \$5 word"`,
    `austere-axi patch ${P} <<'EOF'\nwhen = TextContent("Friday $(not run) \`x\`")\nEOF`,
    `austere-axi patch ${P} <<"EOF"\nwhen = TextContent("Friday")\nEOF\n`,
  ])
    assert.equal(bash(cmd), 0, cmd);
  assert.equal(bash(`austere-axi feedback ../work/plan.html`, path.join(dir, "bin")), 0);
});

test("page guard: other commands, files, flags and shell syntax are refused, with the reason", () => {
  for (const cmd of [
    "cat secret.txt",
    "head -n 5 secret.txt",
    "austere-axi",
    "austere-axi --version",
    `austere-axi show ${P}`,
    "austere-axi feedback other.html",
    `austere-axi feedback ${P} other.html`,
    "austere-axi feedback",
    `austere-axi reply ${P} --agent-reply-file secret.txt`,
    `austere-axi reply ${P} --agent-reply-file=secret.txt`,
    `austere-axi note ${P} --note-file secret.txt`,
    `austere-axi patch ${P} --from other.html`,
    `austere-axi reply ${P} --agent-reply`,
    `austere-axi feedback ${P} -x`,
    "austere-axi-evil feedback plan.html",
    `FOO=1 austere-axi feedback ${P}`,
    `austere-axi feedback ${P}; cat secret.txt`,
    `austere-axi feedback ${P} && cat secret.txt`,
    `austere-axi feedback ${P} | sh`,
    `austere-axi feedback ${P} > out.txt`,
    `austere-axi patch ${P} < secret.txt`,
    `austere-axi reply ${P} --agent-reply $(cat secret.txt)`,
    `austere-axi reply ${P} --agent-reply "$(cat secret.txt)"`,
    `austere-axi reply ${P} --agent-reply "a'$(cat secret.txt)'"`,
    `austere-axi reply ${P} --agent-reply \`cat secret.txt\``,
    `austere-axi reply ${P} --agent-reply 'unclosed`,
    `austere-axi feedback ${P}\ncat secret.txt`,
    `austere-axi feedback ${P} & cat secret.txt`,
    // Here-documents: only for patch, with a quoted delimiter, and nothing after them.
    `austere-axi patch ${P} <<EOF\nx = TextContent("$(id)")\nEOF`,
    `austere-axi reply ${P} <<'EOF'\ntext\nEOF`,
    `austere-axi patch ${P} <<'EOF'\nx = 1\nEOF\ncat secret.txt`,
    `austere-axi patch ${P} <<'EOF'\nx = 1\n`,
    `austere-axi patch ${P}; cat secret.txt <<'EOF'\nx\nEOF`,
    // Flags only on the commands that take them.
    `austere-axi feedback ${P} --cursor 4`,
    `austere-axi feedback ${P} --agent-reply x`,
    `austere-axi reply ${P} --peek`,
    `austere-axi patch ${P} --cursor 4 <<'EOF'\nx = 1\nEOF`,
    // An unquoted # starts a comment: the lines after it would run as commands.
    `austere-axi reply plan.html --agent-reply #'\ncat secret.txt\n#'`,
    `austere-axi reply #/../plan.html --agent-reply 'x\ncat secret.txt\n#'`,
    `austere-axi patch #/../plan.html <<'EOF'\ncat secret.txt\nEOF`,
    `austere-axi patch plan.html --cursor #<<'EOF'\ncat secret.txt\nEOF`,
    `austere-axi reply plan.html --agent-reply #'\naustere-axi reply plan.html --agent-reply-file secret.txt\n#'`,
    "austere-axi reply plan.html --agent-reply x#y",
    // Globs and ~ expand into other paths, which the CLI would take as the page.
    "austere-axi reply --agent-reply ../*/plan.html plan.html",
    "austere-axi reply --agent-reply ../proj[AB]/plan.html --agent-reply 'Chosen text' plan.html",
    "austere-axi reply --agent-reply ../proj?/plan.html plan.html",
    "austere-axi reply --agent-reply ~/plan.html plan.html",
    "austere-axi feedback plan.htm?",
  ])
    assert.equal(bash(cmd), 2, cmd);
  const r = run({ tool_name: "Bash", tool_input: { command: "cat x" }, cwd: work });
  assert.match(r.stderr, /austere-axi feedback\|patch\|reply/);
});

test("page guard: other tools, unreadable input and no pages are refused", () => {
  assert.equal(run({ tool_name: "Read", tool_input: { file_path: page } }).status, 2);
  assert.equal(run({ tool_name: "mcp__x__y", tool_input: {} }).status, 2);
  assert.equal(run({ tool_name: "Bash", tool_input: {} }).status, 2);
  assert.equal(run("not json").status, 2);
  const none = spawnSync(process.execPath, [guard], {
    input: JSON.stringify({
      tool_name: "Bash",
      tool_input: { command: `austere-axi feedback ${P}` },
    }),
    encoding: "utf8",
  });
  assert.equal(none.status, 2);
});
