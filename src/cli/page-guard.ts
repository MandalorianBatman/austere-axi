// The guard of a run limited to the page (the `page` profile, D3 in .agents/agent-loop-v2.md).
// Claude Code approves read-only shell commands (`cat`, `head`, `ls`) on its own, whatever the
// permission mode and allow rules say, so flags alone do not keep such a run to austere-axi's own
// commands. This hook does: Claude Code asks it before every tool call, and it refuses (exit 2,
// the reason on stderr for the model) anything that is not one plain `austere-axi …` command.
import fs from "node:fs";
import path from "node:path";

const BT = "`";

/**
 * The hook's source: a CommonJS script that reads the PreToolUse event on stdin. Allowed: the Bash
 * tool running `austere-axi` with arguments, read left to right as the shell does: outside quotes
 * no command separator, pipe, redirect, substitution, subshell or brace; in double quotes no `$`
 * or backtick; every quote closed. Anything else, and any other tool, is refused.
 */
export const PAGE_GUARD_SOURCE = String.raw`"use strict";
// Written by austere-axi for runs limited to the page. Regenerated on every such run.
const REASON =
  "This run may only run austere-axi's own commands (feedback, patch, reply), one per call, " +
  "without ;, |, &, redirects or $ and backtick expansion. Put text in single quotes.";
const SPECIAL = "${BT}$;&|<>(){}\n\r";
function plain(s) {
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote === "'") {
      if (c === "'") quote = null;
    } else if (quote === '"') {
      if (c === "\\") i++;
      else if (c === '"') quote = null;
      else if (c === "$" || c === "${BT}") return false;
    } else if (c === "'" || c === '"') quote = c;
    else if (c === "\\") i++;
    else if (SPECIAL.includes(c)) return false;
  }
  return quote === null;
}
function allowed(event) {
  if (!event || event.tool_name !== "Bash") return false;
  const command = event.tool_input && event.tool_input.command;
  if (typeof command !== "string") return false;
  const s = command.trim();
  return /^austere-axi(\s|$)/.test(s) && plain(s);
}
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  let event = null;
  try {
    event = JSON.parse(input);
  } catch {
    // unreadable: refuse
  }
  if (allowed(event)) process.exit(0);
  process.stderr.write(REASON + "\n");
  process.exit(2);
});
`;

/** Write the guard into `dir` and return the hook command that runs it (forward slashes: cmd and Git Bash read them). */
export function writePageGuard(dir: string, node: string = process.execPath): string {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "page-guard.cjs");
  fs.writeFileSync(file, PAGE_GUARD_SOURCE, { mode: 0o600 });
  const slash = (p: string) => p.replace(/\\/g, "/");
  return `"${slash(node)}" "${slash(file)}"`;
}
