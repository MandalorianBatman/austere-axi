// What tests that run the CLI share.
// `workDir`: a scratch folder outside the system's temporary folder: a repository in there is a project of the owner's list, one in
// the temporary folder never is (projects.ts, temporary).
import fs from "node:fs";
import path from "node:path";

export function workDir(prefix: string): string {
  const dev = path.resolve(".dev");
  fs.mkdirSync(dev, { recursive: true });
  return fs.realpathSync(fs.mkdtempSync(path.join(dev, prefix)));
}

/** The process's environment without the agent chat the tests may be run from: the CLI signs no page with it. */
export function noChat(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const v of [
    "PI_SESSION_ID",
    "PI_SESSION_FILE",
    "COPILOT_AGENT_SESSION_ID",
    "OPENCODE_SESSION_ID",
    "DSH_SESSION_ID",
    "CLAUDE_CODE_SESSION_ID",
    "CODEX_THREAD_ID",
  ])
    delete env[v];
  return env;
}
