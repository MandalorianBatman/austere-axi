// Run in Terminal on a card's step: the owner's terminal opens on this computer with a wrapper that shows the
// command and runs it after Return. Card text is only ever data: the command is written to a file that the
// wrapper reads, and no script or argument list is built from it. A run is a folder under the state dir
// (`terminal/<id>`), so a result that arrives while the server is down is read at its next start.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ownerSteps } from "../runtime/components/_card-parse.ts";
import { elementsOf } from "../shared/check-program.ts";
import { inlineProgram } from "./cards.ts";
import { parseArtifact } from "./check.ts";
import { findOnPath, systemProgram } from "./programs.ts";

/** A component of a card's body that holds an answer of the owner's own. */
const FIELDS = [
  "Form",
  "Input",
  "TextArea",
  "Select",
  "Slider",
  "DatePicker",
  "CheckBoxGroup",
  "RadioGroup",
  "SwitchGroup",
  "TradeoffChart",
  "PlanStrip",
  "OptionCards",
  "Chips",
  "Calendar",
  "EditableTable",
  "Button",
  "Buttons",
];

export interface CardSteps {
  /** The steps of every YourSteps of the body, each numbered in its own list; `command` is empty on a manual one. */
  steps: { step: number; command: string }[];
  /** The body asks something besides its steps. */
  asks: boolean;
}

/** A card body's steps, read by the parser that draws it, so a command is exactly the one the owner saw. */
export function cardSteps(program: string): CardSteps {
  const root = parseArtifact(
    `<script type="text/openui">\n${inlineProgram(program)}\n</script>`,
  )?.root;
  return {
    steps: elementsOf(root, "YourSteps").flatMap((list) =>
      ownerSteps((list.props as { steps?: unknown }).steps).map((s, i) => ({
        step: i + 1,
        command: s.command,
      })),
    ),
    asks: FIELDS.some((name) => elementsOf(root, name).length > 0),
  };
}

/** How to start a terminal that runs `script`. */
export type Launcher = (script: string) => { file: string; args: string[] };

/** How each terminal takes the program to run; the rest take `-e`. */
const TERMINAL_ARGS: Record<string, string[]> = {
  "gnome-terminal": ["--"],
  kgx: ["--"],
  ptyxis: ["--"],
  wezterm: ["start", "--"],
  kitty: [],
  foot: [],
};

/** The terminal of this computer, or null when there is none to open (no terminal program, or no screen). */
export function terminalLauncher(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): Launcher | null {
  if (platform === "darwin") return (script) => ({ file: "/usr/bin/open", args: [script] });
  if (platform === "win32") {
    const wt = windowsTerminal(env);
    if (!wt) return null;
    const shell = findOnPath("pwsh.exe", env, platform) ?? systemProgram("powershell.exe", env);
    return (script) => ({
      file: wt,
      // wt reads a bare `;` as the start of its next command.
      args: [shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script].map((a) =>
        a.replaceAll(";", "\\;"),
      ),
    });
  }
  const own = env.TERMINAL?.trim().split(/\s+/);
  if (own?.[0]) {
    const file = findOnPath(own[0], env, platform);
    if (file) {
      const run = TERMINAL_ARGS[path.basename(own[0])] ?? ["-e"];
      return (script) => ({ file, args: [...own.slice(1), ...run, script] });
    }
  }
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return null;
  for (const name of ["x-terminal-emulator", "gnome-terminal"]) {
    const file = findOnPath(name, env, platform);
    if (file) {
      const run = TERMINAL_ARGS[name] ?? ["-e"];
      return (script) => ({ file, args: [...run, script] });
    }
  }
  return null;
}

function windowsTerminal(env: NodeJS.ProcessEnv): string | null {
  const found = findOnPath("wt.exe", env, "win32");
  if (found) return found;
  if (!env.LOCALAPPDATA) return null;
  // The Store's app alias is a reparse point that `stat` cannot follow.
  const alias = path.join(env.LOCALAPPDATA, "Microsoft", "WindowsApps", "wt.exe");
  try {
    fs.lstatSync(alias);
    return alias;
  } catch {
    return null;
  }
}

// ── The wrapper ──
// Static text: nothing about a card is ever written into these.

// Keys typed before the prompt are thrown away, so a Return meant for another window starts nothing.
// The old settings come back by name, not by `stty -g`: uutils' stty (Ubuntu's default) rejects its own `-g` text, which
// left the terminal reading nothing, so the window closed at once.
const SH_RUN = `#!/bin/sh
# austere-axi: shows the command in ./command and runs it after Return.
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1
cd -- "$HOME" 2>/dev/null
printf 'austere-axi: a card asks to run this command on this computer:\\n\\n'
cat -- "$dir/command"
printf '\\n\\n'
if [ -t 0 ]; then
  stty -icanon min 0 time 0
  dd bs=4096 count=64 >/dev/null 2>&1
  stty icanon min 1 time 0
fi
printf 'Press Return to run it. Type anything else, or close this window, to cancel. '
IFS= read -r answer || exit 130
# Only a bare Return runs it: someone who types n to decline has not agreed.
if [ -n "$answer" ]; then
  printf 'Cancelled: nothing was run.\\nPress Return to close this window. '
  read -r answer
  exit 130
fi
printf '\\n'
AUSTERE_RUN_DIR=$dir
AUSTERE_SHELL=\${SHELL:-/bin/sh}
export AUSTERE_RUN_DIR AUSTERE_SHELL
# script gives the command a terminal of its own, so it can still ask for a password, and keeps the output.
if command -v script >/dev/null 2>&1; then
  case $(uname) in
    Darwin) script -q "$dir/output" /bin/sh "$dir/inner.sh" ;;
    *) SHELL=/bin/sh script -q -f -c '/bin/sh "$AUSTERE_RUN_DIR/inner.sh"' "$dir/output" ;;
  esac
else
  /bin/sh "$dir/inner.sh" 2>&1 | tee "$dir/output"
fi
# The status is handed over only now, when the output is all written.
if [ -f "$dir/status.tmp" ]; then
  code=$(cat "$dir/status.tmp")
  mv "$dir/status.tmp" "$dir/status"
  printf '\\nExit status %s. The card shows it.\\n' "$code"
fi
printf 'Press Return to close this window. '
read -r answer
`;

// -e stops at the first line that fails, so a later line cannot turn a failure into exit status 0.
const SH_INNER = `# Ctrl+C stops the command, not this script, which still records the status.
trap ':' INT
shell=$AUSTERE_SHELL
case \${shell##*/} in
  sh | bash | zsh | dash | ksh) ;;
  *) shell=/bin/sh ;;
esac
# pipefail, so a failed download piped into a shell is not status 0. An older sh lacks it: bash then.
pipes() { "$1" -c 'set -o pipefail' >/dev/null 2>&1; }
if ! pipes "$shell" && command -v bash >/dev/null 2>&1; then shell=bash; fi
if pipes "$shell"; then
  "$shell" -e -o pipefail "$AUSTERE_RUN_DIR/command"
else
  printf 'No shell here supports pipefail, so a failed stage of a pipeline could not be told from success. Nothing was run.\\n'
  false
fi
printf '%s' "$?" >"$AUSTERE_RUN_DIR/status.tmp"
`;

const PS_RUN = `# austere-axi: shows the command in .\\command and runs it after Return.
$dir = $PSScriptRoot
Set-Location $HOME
$command = [IO.File]::ReadAllText((Join-Path $dir 'command'))
Write-Host 'austere-axi: a card asks to run this command on this computer:'
Write-Host ''
Write-Host $command
Write-Host ''
if (-not [Console]::IsInputRedirected) { while ([Console]::KeyAvailable) { [void][Console]::ReadKey($true) } }
Write-Host -NoNewline 'Press Return to run it. Type anything else, or close this window, to cancel. '
$answer = [Console]::ReadLine()
if ($null -eq $answer) { exit 130 }
# Only a bare Return runs it: someone who types n to decline has not agreed.
if ($answer.Length -gt 0) {
  Write-Host 'Cancelled: nothing was run.'
  Write-Host -NoNewline 'Press Return to close this window. '
  [void][Console]::ReadLine()
  exit 130
}
Write-Host ''
# A child process, so an \`exit\` in the command does not end this window.
& (Get-Process -Id $PID).Path -NoProfile -ExecutionPolicy Bypass -File (Join-Path $dir 'inner.ps1')
$code = $LASTEXITCODE
[IO.File]::WriteAllText((Join-Path $dir 'status.tmp'), "$code")
Move-Item -Force (Join-Path $dir 'status.tmp') (Join-Path $dir 'status')
Write-Host ''
Write-Host "Exit status $code. The card shows it."
Write-Host -NoNewline 'Press Return to close this window. '
[void][Console]::ReadLine()
`;

// One statement at a time, so the first that fails ends the run. A program's own stderr lines arrive as
// NativeCommandError records and are not failures: its exit code says that. Each statement is dot-sourced as a
// script block, never Invoke-Expression, which drops a native program's stderr in Windows PowerShell 5.1. It runs
// in this scope so variables carry on, so the names the wrapper still reads after a statement runs are prefixed:
// a command assigning $austereLog or $austereFailed is not likely, one assigning $log or $failed is.
const PS_INNER = `$ErrorActionPreference = 'Continue'
$utf8 = New-Object System.Text.UTF8Encoding $false
$austereLog = New-Object System.IO.StreamWriter((Join-Path $PSScriptRoot 'output'), $false, $utf8)
$austereLog.AutoFlush = $true
function Out-Austere { process { Write-Host $_; $austereLog.WriteLine($_) } }
$text = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'command'))
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseInput($text, [ref]$tokens, [ref]$errors)
if ($errors.Count) { $errors | ForEach-Object { $_.Message } | Out-Austere; exit 1 }
# Only the statements of the script body run below; a param or begin block would be skipped and still end in exit 0.
if ($ast.ParamBlock -or $ast.BeginBlock -or $ast.ProcessBlock -or $ast.DynamicParamBlock -or $ast.CleanBlock) {
  'A param, begin, process, dynamicparam or clean block cannot be run here. Nothing was run.' | Out-Austere
  exit 1
}
foreach ($statement in $ast.EndBlock.Statements) {
  $global:LASTEXITCODE = 0
  $script:austereFailed = $false
  try {
    . ([scriptblock]::Create($statement.Extent.Text)) 2>&1 | ForEach-Object {
      if ($_ -is [System.Management.Automation.ErrorRecord]) {
        if ($_.FullyQualifiedErrorId -notlike 'NativeCommandError*') { $script:austereFailed = $true }
        "$_"
      } else { $_ }
    } | Out-String -Stream | Out-Austere
  } catch {
    "$_" | Out-Austere
    $script:austereFailed = $true
  }
  if ($global:LASTEXITCODE -ne 0) { exit $global:LASTEXITCODE }
  if ($script:austereFailed) { exit 1 }
}
exit 0
`;

/** What a run was asked for. */
export interface RunAsked {
  card: string;
  /** The card's \`updated_at\` the owner clicked on. */
  version: number;
  command: string;
  /** The step's number in its list, from 1. */
  step: number;
}

export interface Run extends RunAsked {
  dir: string;
  at: number;
}

export interface FinishedRun extends Run {
  status: number;
  output: string;
}

const runsDir = (state: string): string => path.join(state, "terminal");

/** A new run's folder: the command, the wrapper for \`platform\` and what was asked. Returns the script to open. */
export function writeRun(
  state: string,
  asked: RunAsked,
  platform: NodeJS.Platform = process.platform,
  at = Date.now(),
): { dir: string; script: string } {
  const dir = path.join(runsDir(state), crypto.randomBytes(6).toString("hex"));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const write = (name: string, text: string, mode = 0o600) =>
    fs.writeFileSync(path.join(dir, name), text, { mode });
  write("run.json", JSON.stringify({ ...asked, at }));
  write("command", asked.command);
  if (platform === "win32") {
    write("run.ps1", PS_RUN);
    write("inner.ps1", PS_INNER);
    return { dir, script: path.join(dir, "run.ps1") };
  }
  // Terminal opens a .command file and runs it.
  const name = platform === "darwin" ? "run.command" : "run.sh";
  write(name, SH_RUN, 0o700);
  write("inner.sh", SH_INNER);
  return { dir, script: path.join(dir, name) };
}

/** How long a terminal that cannot start has to say so. */
const START_MS = 1000;

/** Opens the terminal; rejects when it does not start, or ends at once with a failure. */
export function openTerminal(launcher: Launcher, script: string): Promise<void> {
  const { file, args } = launcher(script);
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: true, stdio: "ignore", cwd: os.homedir() });
    const timer = setTimeout(resolve, START_MS);
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(new Error(`could not start ${path.basename(file)}: ${err.message}`));
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (code)
        reject(new Error(`${path.basename(file)} could not open a window (exit status ${code})`));
      else resolve();
    });
    child.unref();
  });
}

export const MAX_OUTPUT_LINES = 200;
const MAX_OUTPUT_CHARS = 32_000;
/** As much of a long log as is read: its last lines are all that is kept. */
const MAX_LOG_BYTES = 1024 * 1024;

/**
 * Operating-system-command sequences (ESC ] ... BEL or ESC \\) cut out. One scan forward: a regex retries every
 * unterminated opener against the whole rest of the log, which a long run of them turns quadratic.
 */
function withoutOsc(text: string): string {
  let out = "";
  let pos = 0;
  let bel = -2;
  let st = -2;
  for (;;) {
    const open = text.indexOf("\x1b]", pos);
    if (open < 0) break;
    // -1 is remembered: no terminator is left in the rest of the text for any later opener either.
    if (bel !== -1 && bel < open + 2) bel = text.indexOf("\x07", open + 2);
    if (st !== -1 && st < open + 2) st = text.indexOf("\x1b\\", open + 2);
    if (bel < 0 && st < 0) break;
    const useBel = st < 0 || (bel >= 0 && bel < st);
    out += text.slice(pos, open);
    pos = useBel ? bel + 1 : st + 2;
  }
  return out + text.slice(pos);
}

/** A terminal's log as plain text: no escape sequences, a line redrawn with \\r as it ended, the last 200 lines. */
export function plainOutput(log: string): string {
  const lines = withoutOsc(log)
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[ -/]*[0-~]/g, "")
    .split("\n")
    .map((line) => {
      const drawn = line.replace(/\r+$/, "");
      return drawn.slice(drawn.lastIndexOf("\r") + 1);
    })
    .map((line) => {
      let out = "";
      for (const ch of line) {
        if (ch === "\b") out = out.slice(0, -1);
        else if (ch === "\t" || ch >= " ") out += ch;
      }
      return out;
    });
  // The header and trailer util-linux's script writes around what ran.
  if (lines[0]?.startsWith("Script started on ")) lines.shift();
  let first = 0;
  while (first < lines.length && !lines[first].trim()) first++;
  lines.splice(0, first);
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  if (lines.at(-1)?.startsWith("Script done on ")) lines.pop();
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  const text = lines.slice(-MAX_OUTPUT_LINES).join("\n");
  return text.slice(-MAX_OUTPUT_CHARS);
}

function readTail(file: string): string {
  try {
    const fd = fs.openSync(file, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const buf = Buffer.alloc(Math.min(size, MAX_LOG_BYTES));
      fs.readSync(fd, buf, 0, buf.length, size - buf.length);
      return buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}

function readRun(dir: string): Run | null {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(dir, "run.json"), "utf8")) as Run;
    return { ...r, dir };
  } catch {
    return null;
  }
}

function runs(state: string): Run[] {
  let names: string[];
  try {
    names = fs.readdirSync(runsDir(state));
  } catch {
    return [];
  }
  return names.flatMap((n) => readRun(path.join(runsDir(state), n)) ?? []);
}

/** A run is forgotten after this long, finished or not. */
const KEEP_MS = 24 * 60 * 60 * 1000;

/** The runs that have ended since the last call, each given once; old runs are removed. */
export function takeFinished(state: string, now = Date.now()): FinishedRun[] {
  return [...claimFinished(state, now)];
}

/**
 * Like `takeFinished`, but a run is claimed only when the caller asks for it, so one still waiting in the folder
 * when the server stops is found again at the next start, not lost with the runs claimed before it.
 */
export function* claimFinished(state: string, now = Date.now()): Generator<FinishedRun> {
  for (const run of runs(state)) {
    const file = (name: string) => path.join(run.dir, name);
    let status: number | null = null;
    try {
      // The rename claims the result: a second reader finds no file.
      fs.renameSync(file("status"), file("result"));
      status = Number(fs.readFileSync(file("result"), "utf8").trim());
    } catch {
      // not ended yet
    }
    if (status !== null && Number.isInteger(status)) {
      const output = plainOutput(readTail(file("output")));
      // The output is not kept once read: it may hold what the owner would not keep twice.
      fs.rmSync(file("output"), { force: true });
      yield { ...run, status, output };
    } else if (now - run.at > KEEP_MS) fs.rmSync(run.dir, { recursive: true, force: true });
  }
}

/**
 * Whether the commands in `ran` are every step a card's body shows, and the body asks nothing else. A body with no
 * step has nothing run for it: a result from an earlier body must not answer it, which a card that `onePerPr` lent
 * another's body can meet when that body is replaced and its own version has not moved.
 */
export function stepsAllRan(body: string, ran: ReadonlySet<string>): boolean {
  const { steps, asks } = cardSteps(body);
  // One run cannot speak for two steps with the same command, which may be meant for two computers.
  const distinct = new Set(steps.map((s) => s.command)).size === steps.length;
  return (
    !asks && distinct && steps.length > 0 && steps.every((s) => s.command && ran.has(s.command))
  );
}

/** When the newest run still waiting for its result was opened, or null when none is. */
export function newestPending(state: string): number | null {
  const at = runs(state)
    .filter((r) => !fs.existsSync(path.join(r.dir, "result")))
    .map((r) => r.at);
  return at.length ? Math.max(...at) : null;
}

/** The commands that have ended with status 0 on this version of a card. */
export function succeededCommands(state: string, card: string, version: number): Set<string> {
  const out = new Set<string>();
  for (const r of runs(state)) {
    if (r.card !== card || r.version !== version) continue;
    try {
      if (fs.readFileSync(path.join(r.dir, "result"), "utf8").trim() === "0") out.add(r.command);
    } catch {
      // still waiting
    }
  }
  return out;
}
