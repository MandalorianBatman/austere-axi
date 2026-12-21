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

/** The MCP server name `--permission-prompt-tool` names: `mcp__<server>__<tool>`. Apart from "austere" so an owner's own entry is left alone. */
export const CHAT_MCP_SERVER = "austere_hub";
/** Just over the longest a permission card is held open (an hour). */
export const CHAT_MCP_TIMEOUT_MS = 65 * 60_000;
export const CHAT_PERMISSION_TOOL = `mcp__${CHAT_MCP_SERVER}__chat_permission`;

export interface ChatRun {
  /** The chat's id, which is its Claude Code session id. */
  id: string;
  /** False on the chat's first start (`--session-id` mints the session); true after (`--resume`). */
  resume: boolean;
  model?: string | null;
  place: "worktree" | "folder" | "readonly";
  /** `ask`: no Agent tool, so Claude Code starts no subagent of its own. */
  subchats: "agent" | "ask";
  /** What the chat's Claude Code runs to reach austere-axi: the node binary and the CLI entry. */
  node: string;
  cli: string;
  /** The state folder the hooks and the permission tool must use, when it is not the default. */
  stateDir?: string;
  /** Files holding `chatMcpConfig` and `chatHookSettings`: a shell shim re-reads inline JSON, so it goes by path. */
  mcpFile: string;
  settingsFile: string;
}

/** A path as bash reads it in a hook command: Claude Code runs hooks through bash, Git Bash on Windows. */
const bashPath = (p: string) => `'${p.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`;

/** The hooks of the plugin (hooks/hooks.json), as a `--settings` value: a hub chat needs no plugin install. */
export function chatHookSettings(node: string, cli: string): object {
  // The plugin's own copies of these hooks, when it is installed too, find AUSTERE_HUB_CHAT without this and stand
  // aside: one copy hands the chat its context.
  const own = "AUSTERE_HUB_HOOK=1 ";
  const run = (event: string) =>
    `o=$(${own}${bashPath(node)} ${bashPath(cli)} chat hook ${event} 2>/dev/null) && printf '%s' "$o"; exit 0`;
  const cmd = (event: string, timeout: number) => ({
    hooks: [{ type: "command", shell: "bash", command: run(event), timeout }],
  });
  return {
    hooks: {
      SessionStart: [cmd("start", 2)],
      UserPromptSubmit: [cmd("prompt", 2)],
      Stop: [
        {
          hooks: [
            {
              type: "command",
              shell: "bash",
              command: `${own}${bashPath(node)} ${bashPath(cli)} chat hook stop || exit 0`,
              timeout: 10,
            },
          ],
        },
      ],
    },
  };
}

/**
 * The MCP server that answers permission asks. A card can wait on the owner for an hour, and Claude Code aborts a tool
 * call that stays silent for longer than the server's timeout (milliseconds), which MCP_TOOL_TIMEOUT does not change.
 */
export function chatMcpConfig(c: Pick<ChatRun, "id" | "node" | "cli" | "stateDir">): object {
  return {
    mcpServers: {
      [CHAT_MCP_SERVER]: {
        command: c.node,
        args: [c.cli, "mcp"],
        timeout: CHAT_MCP_TIMEOUT_MS,
        env: {
          AUSTERE_HUB_CHAT: c.id,
          ...(c.stateDir ? { AUSTERE_AXI_STATE_DIR: c.stateDir } : {}),
        },
      },
    },
  };
}

/**
 * The arguments of one long-lived chat process: the owner's turns arrive as stream-json lines on stdin, and
 * thinking and tool calls leave as partial messages on stdout. Every ask for a tool goes to the hub as a card through
 * `--permission-prompt-tool` (austere-axi's own MCP server), and no permission mode skips them.
 */
export function claudeChatArgs(c: ChatRun): string[] {
  const args = [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    c.resume ? "--resume" : "--session-id",
    c.id,
    "--permission-prompt-tool",
    CHAT_PERMISSION_TOOL,
    "--mcp-config",
    c.mcpFile,
    "--settings",
    c.settingsFile,
  ];
  if (c.model) args.push("--model", c.model);
  // Plan mode reads and plans but edits nothing; every other chat asks per tool.
  args.push("--permission-mode", c.place === "readonly" ? "plan" : "default");
  // AskUserQuestion has no way to carry an answer here; Claude asks in words instead. Read only also withholds every
  // way to write, and ExitPlanMode, which would leave plan mode once approved. The subagent tool is "Agent" since
  // Claude Code 2.1.63 and was "Task" before.
  const off = ["AskUserQuestion"];
  if (c.place === "readonly") off.push("Edit", "Write", "NotebookEdit", "ExitPlanMode");
  if (c.subchats === "ask") off.push("Agent", "Task");
  args.push("--disallowedTools", ...off);
  return args;
}
