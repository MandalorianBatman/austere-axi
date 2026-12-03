// The adapter registry and what each adapter can do on this machine: an adapter whose binary is
// not on PATH can do nothing, and says why. Nothing here spawns a process.
import fs from "node:fs";
import path from "node:path";
import { claude } from "./claude.ts";
import { codex } from "./codex.ts";
import { commandAdapter } from "./command.ts";
import { copilot } from "./copilot.ts";
import { omp } from "./omp.ts";
import { opencode } from "./opencode.ts";
import { isHarness, isLegacyCommand } from "./config.ts";
import type { AdaptersConfig } from "./config.ts";
import type { Adapter, Capabilities, Capability, HarnessId } from "./types.ts";

export const ADAPTERS: Record<HarnessId, Adapter> = { omp, copilot, claude, codex, opencode };

/**
 * A harness adapter, or the `command` adapter of that name from adapters.json; null when there is
 * none. A command set under a name that later became a harness still runs as set.
 */
export function adapterFor(name: string, cfg: AdaptersConfig): Adapter | null {
  if (isLegacyCommand(name, cfg)) return commandAdapter(name, cfg.commands[name]);
  if (isHarness(name)) return ADAPTERS[name];
  return Object.hasOwn(cfg.commands, name) ? commandAdapter(name, cfg.commands[name]) : null;
}

function isExecutable(file: string, windows: boolean): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (!windows) fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The names in a PATH directory, in lower case, or null when it cannot be read. A lookup is otherwise a stat for every
 * directory and every PATHEXT, for each harness on each Agent pill read: hundreds of blocking calls on the server's one
 * thread. The names only rule a directory out (a stat still decides a hit), so lower case is safe on any file system.
 * One stat of the directory says whether it is still the one read, unchanged.
 */
const listings = new Map<string, { id: string; read: number; names: Set<string> | null }>();
function namesIn(dir: string): Set<string> | null {
  let id = "";
  let changed = Infinity;
  try {
    const st = fs.statSync(dir);
    // A symlinked PATH entry (Nix and Guix profiles) can turn into another directory with the same mtime: device and
    // inode say which directory it is, ctime (which nothing can set back) that it is unchanged.
    id = `${st.dev}:${st.ino}:${st.mtimeMs}:${st.ctimeMs}`;
    changed = Math.max(st.mtimeMs, st.ctimeMs);
  } catch {
    // gone or unreadable: no names
  }
  const kept = listings.get(dir);
  // File times are coarse (about 15 ms on Windows): a listing read within 2 s of the directory's last change may have
  // missed a second change stamped with the same time, so it is read again.
  if (kept && kept.id === id && kept.read - changed > 2000) return kept.names;
  let names: Set<string> | null = null;
  try {
    names = new Set(fs.readdirSync(dir).map((n) => n.toLowerCase()));
  } catch {
    // unreadable: every name is checked as before
  }
  listings.set(dir, { id, read: Date.now(), names });
  return names;
}

/**
 * Where `bin` would run from, as an absolute path: a path with a separator is taken as is
 * (relative to `cwd`), a bare name is looked up in `PATH`, whose relative entries are relative to
 * `cwd` too (a run spawns in another directory, so the hit must not depend on its own). On Windows
 * only names with a `PATHEXT` extension count: npm puts an extensionless sh script beside each
 * `.cmd` shim, which Windows cannot run. Null when not found.
 */
export function findOnPath(
  bin: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  cwd = process.cwd(),
): string | null {
  const windows = platform === "win32";
  const p = windows ? path.win32 : path.posix;
  // Windows environments name it Path; look the variable up without regard to case there.
  const get = (name: string) =>
    windows ? Object.entries(env).find(([k]) => k.toUpperCase() === name)?.[1] : env[name];
  let exts = [""];
  if (windows) {
    const pathext = (get("PATHEXT") || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
    // A name that already has one (`omp.cmd`) is taken as written.
    exts = pathext.some((e) => bin.toLowerCase().endsWith(e.toLowerCase())) ? [""] : pathext;
  }
  const written = bin.includes("/") || (windows && bin.includes("\\"));
  const bases = written
    ? [p.resolve(cwd, bin)]
    : (get("PATH") || "")
        .split(windows ? ";" : ":")
        .filter(Boolean)
        .map((dir) => p.resolve(cwd, dir, bin));
  for (const base of bases) {
    // A PATH directory that holds none of the names is skipped without a stat per name.
    const names = written ? null : namesIn(p.dirname(base));
    if (names && !exts.some((e) => names.has((p.basename(base) + e).toLowerCase()))) continue;
    const hit = exts.map((e) => base + e).find((f) => isExecutable(f, windows));
    if (hit) return hit;
  }
  return null;
}

// cmd.exe's metacharacters, and the space (it ends a word); a caret before one makes it literal.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

/**
 * One argument for a batch file run by `cmd.exe /d /s /c "…"`: quoted for the program's argv
 * parser (backslashes before a quote and at the end doubled, quotes escaped), then every cmd.exe
 * metacharacter, the quotes included, caret-escaped so cmd passes it on literally.
 */
export function cmdQuoteArg(arg: string): string {
  const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
  return quoted.replace(CMD_META, "^$1");
}

/** What to spawn for `bin` and `args`, and whether Node must pass the arguments verbatim. */
export interface SpawnSpec {
  file: string;
  args: string[];
  windowsVerbatimArguments: boolean;
}

/**
 * How to spawn `bin`: as is, except a `.cmd` or `.bat` on Windows (an npm shim), which Node
 * refuses to spawn without a shell. That goes through `cmd.exe /d /s /c` with a command line
 * quoted by `cmdQuoteArg`; stdin (the prompt) passes through cmd.exe to the batch file.
 */
export function spawnSpec(
  bin: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): SpawnSpec {
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(bin))
    return { file: bin, args: [...args], windowsVerbatimArguments: false };
  const comspec =
    Object.entries(env).find(([k]) => k.toUpperCase() === "COMSPEC")?.[1] || "cmd.exe";
  // The batch file's own path is caret-escaped, not quoted.
  const line = [bin.replace(CMD_META, "^$1"), ...args.map(cmdQuoteArg)].join(" ");
  return { file: comspec, args: ["/d", "/s", "/c", `"${line}"`], windowsVerbatimArguments: true };
}

/** The adapter's capabilities here: all off, naming the binary, when it is not on PATH. */
export function capabilitiesOf(
  adapter: Adapter,
  env: NodeJS.ProcessEnv = process.env,
): Capabilities {
  if (findOnPath(adapter.bin, env)) return adapter.capabilities;
  const missing: Capability = { ok: false, reason: `${adapter.bin} not found on PATH` };
  return { same: missing, fork: missing, new: missing, model: missing, maxCost: missing };
}
