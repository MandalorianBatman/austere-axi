import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runPrompt, shellWord } from "../src/cli/agent-prompt.ts";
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
// The page as the run's prompt spells it (forward slashes on Windows, where a doubled backslash is refused).
const P = shellWord(page);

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
    // <<- strips the delimiter line's leading tabs; after <<, a tab-indented EOF is body text.
    `austere-axi patch ${P} <<-'EOF'\nx = 1\n\tEOF`,
    `austere-axi patch ${P} <<'EOF'\nx = 1\n\tEOF\nEOF`,
  ])
    assert.equal(bash(cmd), 0, cmd);
  // A double-quoted absolute page (on Windows its backslashes are doubled, which is refused there).
  if (process.platform !== "win32")
    assert.equal(bash(`austere-axi feedback ${JSON.stringify(page)}`), 0);
  assert.equal(bash(`austere-axi feedback ${P}`, path.join(dir, "bin")), 0, "from another folder");
  // A .. segment is refused: nothing that rewrites the word may climb out of a folder.
  assert.equal(bash(`austere-axi feedback ../work/plan.html`, path.join(dir, "bin")), 2);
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
    // The shell drops a backslash-newline in double quotes, so the guard's word and the shell's
    // differ; a line break or CR in the page is refused too.
    `austere-axi reply ".\\\n\\..\\plan.html"`,
    `austere-axi reply "./\\\n/../plan.html"`,
    `austere-axi reply ".\\\n./../plan.html"`,
    `austere-axi feedback "../../proj\\\n\\../work/plan.html"`,
    `austere-axi feedback "plan.html\\\r"`,
    `austere-axi feedback ${P}\r`,
    `austere-axi feedback "plan\n.html"`,
    `austere-axi feedback 'plan\r.html'`,
    // Git Bash drops every CR, so a CR-ended here-document ends early for the shell.
    `austere-axi patch plan.html <<'EOF'\nx = 1\n\rEOF\ncat secret.txt\nEOF`,
    `austere-axi patch plan.html <<'EOF'\nx = 1\nE\rOF\ncat secret.txt\nEOF`,
    `austere-axi patch plan.html <<-'EOF'\nx = 1\n\t\rEOF\ncat secret.txt\nEOF`,
    // After << (no dash) a tab-indented EOF does not end the here-document, so it never ends.
    `austere-axi patch plan.html <<'EOF'\nx = 1\n\tEOF`,
    `austere-axi patch '.\r./../plan.html' <<'EOF'\nx = 1\nEOF`,
    `austere-axi reply ".\r./../plan.html"`,
    `austere-axi patch plan.html <<'EOF'\r\nx = 1\r\nEOF\r\n`,
    // Whitespace the shell reads as a word character is not trimmed away.
    ` austere-axi feedback plan.html`,
    // Claude Code rewrites >nul to >/dev/null after this hook, whatever the quotes.
    "austere-axi reply 'docs/v2/>nul;/../../../plan.html' --agent-reply probe",
    `austere-axi reply "x/>nul;/../plan.html"`,
    `austere-axi patch plan.html <<'EOF'\nx = 1\nEOF\n\u000b`,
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

test("page guard: every command the run's prompt gives passes, whatever the page's path holds", () => {
  for (const name of ["C#", "x~y", "a[1]", "it's $HOME", "plain"]) {
    const file = path.join(dir, name, "plan.html");
    const hook = writePageGuard(path.join(dir, "bin"), [file]).split(" ").pop() as string;
    const prompt = runPrompt({ file, cursor: 3 });
    const commands = [...prompt.matchAll(/`(austere-axi [^`]+)`/g)]
      .map((m) => m[1].replace("<one line: what changed>", "done"))
      .filter((c) => /^austere-axi (feedback|reply) /.test(c));
    const doc = /^(austere-axi patch .+ <<'EOF')$/m.exec(prompt);
    assert.ok(doc, prompt);
    commands.push(`${doc[1]}\nx = 1\nEOF`);
    assert.equal(commands.length, 3, prompt);
    for (const command of commands) {
      const r = spawnSync(process.execPath, [guard, hook], {
        input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: work }),
        encoding: "utf8",
      });
      assert.equal(r.status, 0, `${name}: ${command}\n${r.stderr}`);
    }
  }
});

/** The guard's exit for `command` in a run on `file`, from `cwd`. */
function guarded(file: string, command: string, cwd = work): number | null {
  const hook = writePageGuard(path.join(dir, "bin"), [file]).split(" ").pop() as string;
  return spawnSync(process.execPath, [guard, hook], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd }),
    encoding: "utf8",
  }).status;
}

test("page guard: a page word with > is refused even when it names the page", () => {
  // Claude Code rewrites >nul after the hook, so the word that runs is not the one checked. The
  // guard only resolves paths, so the folder need not exist (Windows forbids > in a name).
  const file = path.join(dir, "x>nul", "plan.html");
  assert.equal(guarded(file, "austere-axi feedback 'x>nul/plan.html'", dir), 2);
  assert.equal(guarded(file, `austere-axi feedback ${shellWord(file)}`, dir), 2);
});

test("page guard: the refusal names the page as the prompt quotes it", () => {
  const file = path.join(dir, "C#", "plan.html");
  const hook = writePageGuard(path.join(dir, "bin"), [file]).split(" ").pop() as string;
  const r = spawnSync(process.execPath, [guard, hook], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "cat x" }, cwd: work }),
    encoding: "utf8",
  });
  assert.equal(r.status, 2);
  assert.ok(r.stderr.includes(`reply ${shellWord(file)}`), r.stderr);
});

test(
  "page guard on Windows: two backslashes in a row are refused (Git Bash halves them before bash parses)",
  {
    skip: process.platform !== "win32" && "Git Bash rewrites the command line on Windows only",
  },
  () => {
    for (const cmd of [
      String.raw`austere-axi reply plan.html --agent-reply x\\'; cat notes.txt; echo PWNED; echo \\'`,
      String.raw`austere-axi patch plan.html\\<<'EOF'` + "\ncat notes.txt\nEOF",
      String.raw`austere-axi feedback .\\./plan.html`,
      String.raw`austere-axi reply plan.html --agent-reply "a\\b"`,
      `austere-axi feedback ${JSON.stringify(page)}`,
    ])
      assert.equal(bash(cmd), 2, cmd);
    // One backslash is fine: the shell and the guard read it alike.
    assert.equal(bash(`austere-axi feedback '${page}'`), 0);
  },
);

test(
  "page guard on Windows: a page rooted at / or \\ needs its drive, or // for a share",
  {
    skip: process.platform !== "win32" && "Git Bash maps a drive-less root on Windows only",
  },
  () => {
    // The guard would resolve these on the current drive; Git Bash hands node C:/Program Files/Git/...
    const rooted = page.slice(2);
    for (const word of [rooted.replace(/\\/g, "/"), `'${rooted}'`])
      assert.equal(bash(`austere-axi feedback ${word}`), 2, word);
    // A share's page as the prompt spells it passes.
    const unc = String.raw`\\localhost\share$\work\plan.html`;
    assert.equal(guarded(unc, `austere-axi feedback ${shellWord(unc)}`), 0, shellWord(unc));
  },
);
