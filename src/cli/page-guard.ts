// The guard of a run limited to the page (the `page` profile, D3 in .agents/agent-loop-v2.md).
// Claude Code approves read-only shell commands (`cat`, `head`, `ls`) on its own, whatever the
// permission mode and allow rules say, so flags alone do not keep such a run to the page. This
// hook does: Claude Code asks it before every tool call, and it refuses (exit 2, the reason on
// stderr for the model) anything but `austere-axi feedback|patch|reply` on the run's own page,
// with flags that read no other file.
import fs from "node:fs";
import path from "node:path";

const BT = "`";

/**
 * The hook's source: a CommonJS script that reads the PreToolUse event on stdin, with the run's
 * pages (base64url JSON) as its argument. Allowed: the Bash tool running one command line split
 * as the shell would (outside quotes no separator, pipe, redirect, substitution, subshell or
 * brace, comment (`#`), glob (`*`, `?`, `[`) or tilde; in double quotes no `$` or backtick), whose
 * words are `austere-axi`, one of `feedback`, `patch`, `reply`, the page, and only that command's
 * flags in FLAGS. `patch` may take its statements from a here-document whose delimiter is quoted
 * (the shell expands nothing in it), ending the command.
 */
export const PAGE_GUARD_SOURCE = String.raw`"use strict";
// Written by austere-axi for runs limited to the page. Regenerated on every such run.
const path = require("node:path");
// Each command's flags, as the CLI accepts them: those that take a value, and switches. Nothing
// that reads a file (--agent-reply-file, --from).
const FLAGS = {
  feedback: { value: [], switch: ["peek"] },
  patch: { value: [], switch: [] },
  reply: { value: ["cursor", "agent-reply"], switch: [] },
};
const COMMANDS = Object.keys(FLAGS);
// Outside quotes: separators, pipes, redirects, expansions, subshells and braces, and what the
// shell would turn into other words: # starts a comment that hides the lines after it, * ? [
// glob into other paths, ~ is a home directory.
const SPECIAL = "${BT}$;&|<>(){}#*?[~\n\r";
let pages = [];
try {
  pages = JSON.parse(Buffer.from(process.argv[2] || "", "base64url").toString("utf8"));
} catch {
  // no pages: nothing is allowed
}
// The page as one shell word, as the run's prompt gives it (shellWord in agent-prompt.ts).
function sh(file) {
  const p = process.platform === "win32" ? file.replace(/\\/g, "/") : file;
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(p) ? p : "'" + p.replace(/'/g, "'\\''") + "'";
}
const REASON =
  "This run may only run, one per call: austere-axi feedback|patch|reply " +
  (pages[0] ? sh(pages[0]) : "<the page>") +
  " (feedback may add --peek; reply takes --cursor and --agent-reply); patch reads its statements " +
  "from a here-document with a quoted delimiter (<<'EOF'). Quote any text. No ;, |, &, redirects, " +
  "$ or backtick expansion, #, globs, ~, or other files. Name the page as given here: no .. or >. " +
  (process.platform === "win32"
    ? "No two backslashes in a row anywhere (write / in paths); a full path starts with its drive (C:/...) or //. "
    : "") +
  "No CR anywhere.";
// One command line into words, as the shell splits it; null when it holds anything else.
function words(s) {
  const out = [];
  let word = null;
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
    } else if (quote === '"') {
      // The shell drops a backslash-newline here; refuse it rather than guess the word.
      if (c === "\\" && (s[i + 1] === "\n" || s[i + 1] === "\r")) return null;
      if (c === "\\" && i + 1 < s.length && "\\\"$${BT}".includes(s[i + 1])) word += s[++i];
      else if (c === '"') quote = null;
      else if (c === "$" || c === "${BT}") return null;
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      word = word === null ? "" : word;
    } else if (c === " " || c === "\t") {
      if (word !== null) out.push(word);
      word = null;
    } else if (c === "\\") {
      if (i + 1 >= s.length || s[i + 1] === "\n") return null;
      word = (word === null ? "" : word) + s[++i];
    } else if (SPECIAL.includes(c)) return null;
    else word = (word === null ? "" : word) + c;
  }
  if (quote !== null) return null;
  if (word !== null) out.push(word);
  return out;
}
const same = (a, b) =>
  process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
function onPage(arg, cwd) {
  const full = path.resolve(cwd || process.cwd(), arg);
  return pages.some((p) => same(path.resolve(p), full));
}
function allowed(event) {
  if (!event || event.tool_name !== "Bash") return false;
  const command = event.tool_input && event.tool_input.command;
  // A CR anywhere: Git Bash drops it, so the shell would end a here-document or read a word
  // where the guard does not.
  if (typeof command !== "string" || command.includes("\r")) return false;
  // Two backslashes in a row on Windows: Git Bash rebuilds its argv from the Windows command
  // line and halves such runs before bash parses them, so a \ the guard reads as one escaped
  // backslash reaches bash as one that escapes the next character.
  if (process.platform === "win32" && command.includes("\\\\")) return false;
  // Not trim(): the shell reads other whitespace (\v, NBSP, ...) as part of a word.
  let line = command.replace(/^[ \t\n]+|[ \t\n]+$/g, "");
  let heredoc = false;
  const doc = /^([^\n]*?)[ \t]*<<(-?)[ \t]*(['"])([A-Za-z_][A-Za-z0-9_]*)\3[ \t]*\n([\s\S]*)$/.exec(line);
  if (doc) {
    const body = doc[5].split("\n");
    // The shell strips leading tabs from the delimiter line after <<- only: after <<, a
    // tab-indented EOF is a line of the body.
    const end = body.findIndex((l) => (doc[2] ? l.replace(/^\t+/, "") : l) === doc[4]);
    if (end < 0 || body.slice(end + 1).some((l) => !/^[ \t]*$/.test(l))) return false;
    line = doc[1];
    heredoc = true;
  }
  const w = words(line);
  if (!w || w[0] !== "austere-axi" || !COMMANDS.includes(w[1])) return false;
  if (heredoc && w[1] !== "patch") return false;
  const flags = FLAGS[w[1]];
  let file = 0;
  for (let i = 2; i < w.length; i++) {
    const a = w[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = a.slice(2, eq < 0 ? undefined : eq);
      if (flags.value.includes(name)) {
        if (eq < 0 && ++i >= w.length) return false;
      } else if (!(flags.switch.includes(name) && eq < 0)) return false;
    } else if (a.startsWith("-")) return false;
    // The page as it is spelled: no line break, no > (Claude Code rewrites >nul in the command
    // after this hook), and no .. segment, so nothing that rewrites the word can climb out of it.
    else if (++file > 1 || /[\n\r>]/.test(a) || /(^|[\\/])\.\.([\\/]|$)/.test(a)) return false;
    // On Windows, a page rooted at / or \ with no drive: the guard would read it on the current
    // drive, but Git Bash hands node its own root (C:/Program Files/Git/...). A drive (C:/...)
    // or a //server/share path names the same file to both.
    else if (process.platform === "win32" && /^[\\/]/.test(a) && !a.startsWith("//")) return false;
    else if (!onPage(a, event.cwd)) return false;
  }
  return file === 1;
}
// Fail closed: Claude Code blocks a call only on exit 2, so every error ends in a refusal.
function refuse() {
  try {
    process.stderr.write(REASON + "\n");
  } finally {
    process.exit(2);
  }
}
process.on("uncaughtException", refuse);
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("error", refuse);
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  let ok = false;
  try {
    ok = allowed(JSON.parse(input)) === true;
  } catch {
    // unreadable, or the check failed: refuse
  }
  if (ok) process.exit(0);
  refuse();
});
`;

/**
 * Write the guard into `dir` and return the hook command that runs it for `pages` (the run's page
 * files). Forward slashes: cmd and Git Bash both read them. The pages travel as one base64url
 * argument, so no path needs quoting inside the command.
 */
export function writePageGuard(
  dir: string,
  pages: readonly string[],
  node: string = process.execPath,
): string {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "page-guard.cjs");
  // Runs share this file, and a hook may start while another launch writes it: a half-written
  // guard would not refuse anything. So it is replaced whole (rename), and only when it differs.
  let current: string | null = null;
  try {
    current = fs.readFileSync(file, "utf8");
  } catch {
    // none yet
  }
  if (current !== PAGE_GUARD_SOURCE) {
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, PAGE_GUARD_SOURCE, { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  const slash = (p: string) => p.replace(/\\/g, "/");
  const arg = Buffer.from(JSON.stringify(pages), "utf8").toString("base64url");
  return `"${slash(node)}" "${slash(file)}" ${arg}`;
}
