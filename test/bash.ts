import { execFileSync } from "node:child_process";
import path from "node:path";

/** The bash Claude Code runs hooks with: Git Bash on Windows, where `bash` on PATH may be WSL's. */
export function bash(): string {
  if (process.platform !== "win32") return "bash";
  const core = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();
  return path.resolve(core, "../../..", "bin", "bash.exe");
}
