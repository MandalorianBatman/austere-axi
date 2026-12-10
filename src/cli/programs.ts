// Which file a program name starts. Node on Windows looks for a bare name in the working directory
// before PATH (unless the environment sets NoDefaultCurrentDirectoryInExePath). The CLI runs inside
// project folders and the server it starts keeps that folder, so a `taskkill.exe` or a
// `tailscale.exe` in a repository would be started as the user. On Windows no program is therefore
// started by a bare name: one that ships with Windows is named under %SystemRoot%\System32
// (systemProgram), any other is found here in the directories PATH names by a full path
// (findOnPath, programFile). Nothing here spawns a process.
import fs from "node:fs";
import path from "node:path";

/** A program and its arguments, as handed to spawn. */
export interface ProgramCommand {
  cmd: string;
  args: string[];
}

/**
 * A variable of `env`. Windows names have no case (`Path`, `ComSpec`; a POSIX shell hands down
 * `SYSTEMROOT`), which `process.env` knows and a copy of it does not: the keys are compared.
 */
function envVar(env: NodeJS.ProcessEnv, name: string, windows: boolean): string | undefined {
  if (!windows) return env[name];
  const upper = name.toUpperCase();
  return Object.entries(env).find(([k]) => k.toUpperCase() === upper)?.[1];
}

/**
 * Whether a Windows path names its drive or share (`C:\x`, `\\host\share\x`): `x`, `.\x`, `\x`,
 * `C:x` and a `\\host` with no share start from the working directory, or from its drive.
 */
export function isFullWindowsPath(file: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/])/.test(file);
}

/**
 * `env` for a child that needs nothing from the working directory. On Windows it carries
 * NoDefaultCurrentDirectoryInExePath, which switches the lookup there off, in cmd.exe as in Node:
 * an npm `.cmd` shim starts a bare `node`, and cmd.exe would take one from its working directory
 * first. Everything the child starts inherits it, so it is for a question (`--version`), not for
 * a run, whose agent works in the project's folder with the owner's environment.
 */
export function withoutCwdLookup(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  return platform === "win32" ? { ...env, NoDefaultCurrentDirectoryInExePath: "1" } : env;
}

/** Programs that ship with Windows, by the name the call sites use, and where each is under System32. */
const SYSTEM32 = {
  "cmd.exe": "cmd.exe",
  "conhost.exe": "conhost.exe",
  "powershell.exe": "WindowsPowerShell\\v1.0\\powershell.exe",
  "rundll32.exe": "rundll32.exe",
  schtasks: "schtasks.exe",
  taskkill: "taskkill.exe",
  tasklist: "tasklist.exe",
} as const;

export type SystemProgram = keyof typeof SYSTEM32;

/**
 * The full path of a program that ships with Windows: under `SystemRoot` (else `windir`), and
 * under `C:\Windows` when neither names a full path.
 */
export function systemProgram(name: SystemProgram, env: NodeJS.ProcessEnv = process.env): string {
  const root =
    [envVar(env, "SystemRoot", true), envVar(env, "windir", true)].find(
      (dir) => dir && isFullWindowsPath(dir),
    ) ?? "C:\\Windows";
  return path.win32.join(root, "System32", SYSTEM32[name]);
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
 * The directories a bare name is looked up in: PATH's, in its order, as absolute paths. A relative
 * entry is relative to `cwd`. Not on Windows: there only an entry that names its drive or share
 * counts (quoted or not), so neither the working directory nor a folder below it is ever searched.
 */
export function pathDirs(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  cwd = process.cwd(),
): string[] {
  const windows = platform === "win32";
  const entries = (envVar(env, "PATH", windows) || "").split(windows ? ";" : ":").filter(Boolean);
  if (!windows) return entries.map((dir) => path.posix.resolve(cwd, dir));
  return entries
    .map((dir) => dir.replace(/^"(.*)"$/, "$1"))
    .filter(isFullWindowsPath)
    .map((dir) => path.win32.resolve(dir));
}

/**
 * `bin` as an absolute path, or null: a path with a separator is taken as is (relative to `cwd`),
 * a bare name is looked up in `pathDirs`. On Windows only a name with one of `exts` counts
 * (PATHEXT's when not given), and one that already has one is taken as written.
 */
function find(
  bin: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  cwd: string,
  exts?: readonly string[],
): string | null {
  const windows = platform === "win32";
  const p = windows ? path.win32 : path.posix;
  let tried: readonly string[] = [""];
  if (windows) {
    const known =
      exts ?? (envVar(env, "PATHEXT", true) || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
    tried = known.some((e) => bin.toLowerCase().endsWith(e.toLowerCase())) ? [""] : known;
  }
  const written = bin.includes("/") || (windows && bin.includes("\\"));
  const bases = written
    ? [p.resolve(cwd, bin)]
    : pathDirs(env, platform, cwd).map((dir) => p.join(dir, bin));
  for (const base of bases) {
    // A PATH directory that holds none of the names is skipped without a stat per name.
    const names = written ? null : namesIn(p.dirname(base));
    if (names && !tried.some((e) => names.has((p.basename(base) + e).toLowerCase()))) continue;
    const hit = tried.map((e) => base + e).find((f) => isExecutable(f, windows));
    if (hit) return hit;
  }
  return null;
}

/**
 * Where `bin` would run from, as an absolute path: a path with a separator is taken as is
 * (relative to `cwd`), a bare name is looked up in `PATH`, whose relative entries are relative to
 * `cwd` too (a run spawns in another directory, so the hit must not depend on its own). On Windows
 * a relative entry is skipped (`pathDirs`), and only names with a `PATHEXT` extension count: npm
 * puts an extensionless sh script beside each `.cmd` shim, which Windows cannot run. Null when not
 * found.
 */
export function findOnPath(
  bin: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  cwd = process.cwd(),
): string | null {
  return find(bin, env, platform, cwd);
}

/** What Windows starts without a shell, in the order it tries them for a name with neither. */
const STARTED_DIRECTLY = [".com", ".exe"];

/**
 * The file to hand spawn for the program `name`. Anywhere but Windows that is `name` itself, which
 * the system looks up in PATH. On Windows it is always a full path, since Node would look for a
 * bare name in the working directory first: a program that ships with Windows is `systemProgram`'s,
 * any other is found in `pathDirs` as a `.com` or `.exe`, and a path counts only when it names its
 * drive or share. Null when there is none: the caller starts nothing.
 */
export function programFile(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (platform !== "win32") return name;
  const system = name.toLowerCase();
  if (Object.hasOwn(SYSTEM32, system)) return systemProgram(system as SystemProgram, env);
  if (/[\\/]/.test(name)) return isFullWindowsPath(name) ? name : null;
  return find(name, env, platform, "", STARTED_DIRECTLY);
}
