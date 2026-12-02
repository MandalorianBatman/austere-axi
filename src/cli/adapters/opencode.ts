// OpenCode (1.17.13 observed, docs/cli.md "Adapters"): `opencode run --format json` with the
// prompt on stdin (it reads a piped stdin as the message). `same` is `-s <id>`, `fork` adds
// `--fork`; `new` lets OpenCode make the session, named by every JSON event's `sessionID`. It
// exits 0 on a failed turn (an `error` event), so the reply decides, as for every harness. No
// spending cap flag, and no way to limit a run to the CLI's own commands from the command line.
import { OK, jsonLine, lines, requireMode, requireSession, str } from "./types.ts";
import type {
  Adapter,
  BuildInput,
  BuiltCommand,
  Capabilities,
  RunOutput,
  RunResult,
} from "./types.ts";

const capabilities: Capabilities = {
  same: OK,
  fork: OK,
  new: OK,
  model: OK,
  maxCost: { ok: false, reason: "opencode run has no spending cap" },
};

function build(input: BuildInput): BuiltCommand {
  requireMode("opencode", capabilities, input.mode);
  const args = ["run", "--format", "json"];
  if (input.mode !== "new") args.push("--session", requireSession("opencode", input));
  if (input.mode === "fork") args.push("--fork");
  if (input.model) args.push("--model", input.model);
  args.push(...input.extraArgs);
  const cwd = input.mode !== "new" && input.sessionCwd ? input.sessionCwd : input.cwd;
  return { bin: "opencode", args, env: {}, stdinFile: input.promptFile, cwd };
}

/** The session of the run: the last JSON event's `sessionID` (a fork names the new one). */
function readResult(out: RunOutput): RunResult {
  let id: string | undefined;
  for (const line of lines(out.stdout)) id = str(jsonLine(line)?.sessionID) ?? id;
  return id ? { sessionId: id } : {};
}

export const opencode: Adapter = {
  id: "opencode",
  bin: "opencode",
  capabilities,
  build,
  readResult,
};
