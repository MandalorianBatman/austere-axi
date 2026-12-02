// Codex CLI (0.142.3 observed, docs/cli.md "Adapters"): `codex exec --json` with the prompt on stdin
// (`-` as the prompt argument), `--skip-git-repo-check` because a page's folder need not be a
// repository. `same` is `codex exec resume <id>`; `exec` has no fork. The session id is the
// `thread.started` event's `thread_id`. Codex names no session in its tool calls' environment, so
// only runs the dispatcher started register a Codex session. No spending cap flag.
import { OK, jsonLine, lines, requireMode, requireSession, str } from "./types.ts";
import type {
  Adapter,
  BuildInput,
  BuiltCommand,
  Capabilities,
  RunOutput,
  RunResult,
} from "./types.ts";

export const CODEX_NO_FORK = "codex exec has no fork (only the interactive `codex fork`)";

const capabilities: Capabilities = {
  same: OK,
  fork: { ok: false, reason: CODEX_NO_FORK },
  new: OK,
  model: OK,
  maxCost: { ok: false, reason: "codex exec has no spending cap" },
};

function build(input: BuildInput): BuiltCommand {
  requireMode("codex", capabilities, input.mode);
  const args = ["exec"];
  if (input.mode === "same") args.push("resume", requireSession("codex", input));
  args.push("--json", "--skip-git-repo-check");
  if (input.model) args.push("--model", input.model);
  args.push(...input.extraArgs, "-");
  return { bin: "codex", args, env: {}, stdinFile: input.promptFile, cwd: input.cwd };
}

/** The first `thread.started` event's `thread_id`. */
function readResult(out: RunOutput): RunResult {
  for (const line of lines(out.stdout)) {
    const l = jsonLine(line);
    if (l?.type === "thread.started") {
      const id = str(l.thread_id);
      if (id) return { sessionId: id };
    }
  }
  return {};
}

export const codex: Adapter = { id: "codex", bin: "codex", capabilities, build, readResult };
