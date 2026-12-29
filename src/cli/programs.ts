// Which file a program name starts. Node on Windows looks for a bare name in the working directory
// before PATH (unless the environment sets NoDefaultCurrentDirectoryInExePath). The CLI runs inside
// project folders and the server it starts keeps that folder, so a `taskkill.exe` or a
// `tailscale.exe` in a repository would be started as the user. On Windows no program is therefore
// started by a bare name: one that ships with Windows is named under %SystemRoot%\System32
// (systemProgram), any other is found here in the directories PATH names by a full path
// (programFile). Nothing here spawns a process.
import fs from "node:fs";
import path from "node:path";

/**
 * A variable of `env`. Windows names have no case (`Path`, `ComSpec`; a POSIX shell hands down
 * `SYSTEMROOT`), which `process.env` knows and a copy of it does not: the keys are compared.
 */
function envVar(env: NodeJS.ProcessEnv, name: string): string | undefined {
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

/** Programs that ship with Windows, by the name the call sites use, and where each is under System32. */
const SYSTEM32 = {
  "conhost.exe": "conhost.exe",
  "powershell.exe": "WindowsPowerShell\\v1.0\\powershell.exe",
  "rundll32.exe": "rundll32.exe",
  schtasks: "schtasks.exe",
  taskkill: "taskkill.exe",
} as const;

export type SystemProgram = keyof typeof SYSTEM32;

/**
 * The full path of a program that ships with Windows: under `SystemRoot` (else `windir`), and
 * under `C:\Windows` when neither names a full path.
 */
export function systemProgram(name: SystemProgram, env: NodeJS.ProcessEnv = process.env): string {
  const root =
    [envVar(env, "SystemRoot"), envVar(env, "windir")].find(
      (dir) => dir && isFullWindowsPath(dir),
    ) ?? "C:\\Windows";
  return path.win32.join(root, "System32", SYSTEM32[name]);
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * The directories a bare name is looked up in on Windows: PATH's, in its order. Only an entry that
 * names its drive or share counts (quoted or not), so neither the working directory nor a folder
 * below it is ever searched.
 */
export function pathDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  return (envVar(env, "PATH") || "")
    .split(";")
    .map((dir) => dir.replace(/^"(.*)"$/, "$1"))
    .filter(isFullWindowsPath)
    .map((dir) => path.win32.resolve(dir));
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
  const tried = STARTED_DIRECTLY.some((e) => system.endsWith(e)) ? [""] : STARTED_DIRECTLY;
  for (const dir of pathDirs(env))
    for (const ext of tried) {
      const file = path.win32.join(dir, name + ext);
      if (isFile(file)) return file;
    }
  return null;
}

/**
 * Words as a command line for the user to paste into this platform's shell (the hints that name a
 * command to run). POSIX: single quotes where needed. Windows (cmd.exe, PowerShell): a word that needs it in double
 * quotes, an embedded `"` doubled and backslashes before the closing quote doubled, as the program's
 * argv parser reads them; neither shell groups single quotes.
 */
export function commandLine(
  words: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== "win32")
    return words
      .map((w) => (/^[A-Za-z0-9_./:=@%+,-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`))
      .join(" ");
  return words
    .map((w) =>
      /^[A-Za-z0-9_./:=@+,\\-]+$/.test(w)
        ? w
        : `"${w.replace(/"/g, '""').replace(/(\\+)$/, "$1$1")}"`,
    )
    .join(" ");
}
