// Claude Code (2.1.333 observed, docs/cli.md "Adapters"): print mode with the prompt on stdin,
// `--output-format stream-json --verbose` so every line carries the session id and the last is the
// result. `new` mints the id (`--session-id`); `same` is `--resume`, `fork` adds `--fork-session`.
// A resume runs in the session's own folder: Claude Code keeps sessions per project directory.
// A resume of a session open elsewhere would write into it, so such a `same` run forks it
// (`forksOpen`); the fork's new id is in the output.
import crypto from "node:crypto";
import { OK, jsonLine, lines, requireMode, requireSession, str } from "./types.ts";
import type {
  Adapter,
  BuildInput,
  BuiltCommand,
  Capabilities,
  RunOutput,
  RunResult,
} from "./types.ts";

const capabilities: Capabilities = { same: OK, fork: OK, new: OK, model: OK, maxCost: OK };

function build(input: BuildInput): BuiltCommand {
  requireMode("claude", capabilities, input.mode);
  const args = ["-p", "--output-format", "stream-json", "--verbose"];
  let sessionId: string | undefined;
  if (input.mode === "new") {
    sessionId = (input.mintId ?? crypto.randomUUID)();
    args.push("--session-id", sessionId);
  } else {
    args.push("--resume", requireSession("claude", input));
    if (input.mode === "fork") args.push("--fork-session");
  }
  if (input.model) args.push("--model", input.model);
  if (input.limits.maxCost !== undefined)
    args.push("--max-budget-usd", String(input.limits.maxCost));
  args.push(...input.extraArgs);
  const cwd = input.mode !== "new" && input.sessionCwd ? input.sessionCwd : input.cwd;
  const built: BuiltCommand = { bin: "claude", args, env: {}, stdinFile: input.promptFile, cwd };
  if (sessionId) built.sessionId = sessionId;
  return built;
}

/**
 * The session the run wrote to: the `result` line's `session_id`, else the `system`/`init` line's.
 * A minted id counts only once the output names it (as Copilot, A18). `error_max_budget_usd` is the cost cap.
 */
function readResult(out: RunOutput): RunResult {
  const result: RunResult = {};
  let id: string | undefined;
  let subtype: string | undefined;
  for (const line of lines(out.stdout)) {
    const l = jsonLine(line);
    if (!l) continue;
    if (l.type === "result") {
      id = str(l.session_id) ?? id;
      subtype = str(l.subtype);
    } else if (!id && l.type === "system" && l.subtype === "init") id = str(l.session_id);
  }
  if (id) result.sessionId = id;
  if (subtype === "error_max_budget_usd") result.reason = "cost_cap";
  return result;
}

export const claude: Adapter = {
  id: "claude",
  bin: "claude",
  capabilities,
  // Only the Bash tool and no MCP server; dontAsk denies what no rule allows. Claude Code still
  // approves read-only shell commands (`cat`) by itself, so the PreToolUse hook is what keeps the
  // run to austere-axi's own commands (src/cli/page-guard.ts). The hook stays on even where the
  // owner's settings turn hooks off, and a hook that cannot run refuses the call (onFailure).
  pageOnly: (guard) => [
    "--permission-mode",
    "dontAsk",
    "--tools",
    "Bash",
    "--allowedTools",
    "Bash(austere-axi:*)",
    "--strict-mcp-config",
    "--settings",
    JSON.stringify({
      disableAllHooks: false,
      hooks: {
        PreToolUse: [
          { matcher: "*", hooks: [{ type: "command", command: guard, onFailure: "block" }] },
        ],
      },
    }),
    // Not saved to disk: a later `claude -c` in that folder would continue the hosted text with
    // the owner's full tools (the run is recorded nowhere either: an isolated run).
    "--no-session-persistence",
  ],
  // `onFailure: "block"` came in 2.1.295; before it, a guard that cannot start lets the call through.
  pageOnlyMinVersion: "2.1.295",
  // Resuming a session open elsewhere runs a turn in that same session (observed, 2.1.333), and
  // fails for a running background session: a run forks such a session instead.
  forksOpen: true,
  build,
  readResult,
};
