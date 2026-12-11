// `server install|uninstall|status`: the server as a per-user service, so pages always have one.
// systemd on Linux, launchd on macOS, a Task Scheduler task on Windows; elsewhere the owner gets
// the steps to do it by hand. A server a supervisor runs never idles out, records its supervisor
// in server.lock and /api/health, and is never replaced by a newer CLI (that CLI prints how to
// restart the unit instead).
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { commandLine } from "./adapters/config.ts";
import { parseLinkUrl } from "./net.ts";
import { lockedPort, stateDirHolder } from "./lock.ts";
import type { LockHolder } from "./lock.ts";
import { CLI_ENTRY, REAL_PORT, canonicalFile, stateDir } from "./paths.ts";
import { programFile, systemProgram } from "./programs.ts";
import {
  launchdSettings,
  launcherConfig,
  launcherSettings,
  systemdSettings,
  taskCommand,
  taskCommands,
  taskSettings,
} from "./unit-file.ts";
import type { KeptLine, UnitSettings } from "./unit-file.ts";

/** The service manager that runs a server: `schtasks` is Windows' Task Scheduler. */
export type Supervisor = "systemd" | "launchd" | "schtasks";

/** A supervisor as the owner knows it. */
export const supervisorName = (s: Supervisor): string => (s === "schtasks" ? "Task Scheduler" : s);

export const SYSTEMD_UNIT = "austere-axi.service";
/** The line every unit carries (the Windows task in its description), so the command knows a unit is its own. */
export const UNIT_MARKER = "Written by `austere-axi server install`";
export const LAUNCHD_LABEL = "xyz.kasat.austere-axi";
/**
 * The Windows scheduled task, in the root folder, which every user of the machine shares: one per
 * user, named with the user's SID (`\austere-axi-S-1-5-21-…`), so each user can install their own.
 */
export const taskPath = (sid: string): string => `\\austere-axi-${sid}`;
/** The task as the owner reads it in a hint, where its SID is not known. */
export const USER_TASK = taskPath("<your SID>");
/** The task older versions told the owner to create by hand (`schtasks /Create /TN austere-axi`), and early builds of `server install` registered. */
export const LEGACY_TASK_PATH = "\\austere-axi";
/** The script the task runs (in %LOCALAPPDATA%\austere-axi), and the file it says what it is doing in. */
export const LAUNCHER = "austere-axi-service.cjs";
const LAUNCHER_STATE = "austere-axi-service.state.json";
/** Milliseconds from 1601-01-01 (FILETIME's epoch, which a process's `started` counts from) to 1970-01-01 (Date.now()'s). */
const FILETIME_UNIX_EPOCH_MS = 11_644_473_600_000;
/** The processes a stop could not end (pid and start time), beside the launcher, for the next stop. */
const STOPPING = "austere-axi-service.stopping.json";
/** Stands in a restart hint for the label of a launchd agent that runs the server but could not be found (`launchctl list` shows it). */
export const UNKNOWN_LAUNCHD_LABEL = "<launchd-label>";
const BIN = "austere-axi";

/**
 * The unit this process runs under, or null when nobody runs it.
 *
 * The evidence is the system's own, and it is checked: the unit that owns this process's
 * cgroup runs a main process, and this process is it or a child of it. A unit whose command
 * is `npx -y austere-axi server --persist` runs the server below its main process, and that
 * server is supervised too. A variable a process sets for itself proves nothing (a CLI hands
 * its environment to the server it starts, and so does every shell), so the answer is: does
 * the unit run this process? The unit's name goes in server.lock and /api/health, so a hint
 * to restart it names the unit that runs it, not the one `server install` writes.
 */
export function detectUnit(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  { persist = false, view }: { persist?: boolean; view?: ProcessView } = {},
): ServerUnit | null {
  // Windows: asking Task Scheduler takes PowerShell a second or so (up to its 30 s timeout),
  // which a server pays before it listens. Only a machine with the launcher `server install`
  // writes has a task to ask about, and only a server that persists (--persist, or
  // AUSTERE_AXI_PERSIST=1, which equals it) can be the task's:
  // the launcher runs it so (every version of it), and so did the task older versions told the
  // owner to create by hand. A server a CLI starts for a command does not pay.
  if (platform === "win32") {
    if (!persist) return null;
    const launcher = unitFile({ platform, home: os.homedir(), env })?.file;
    return launcher && fs.existsSync(launcher)
      ? serverUnit(process.pid, view ?? thisMachine())
      : null;
  }
  const job =
    platform === "linux"
      ? systemdJob()
      : platform === "darwin"
        ? launchdJob(env.XPC_SERVICE_NAME)
        : null;
  // A unit that runs something else is not our server's, even when this process sits in it.
  if (!job || !runsTheServer(job.command) || job.pid == null) return null;
  return isAncestor(job.pid, process.pid) ? { supervisor: job.supervisor, unit: job.unit } : null;
}

/** A job a service manager runs: its name, its command line and its main pid. */
interface Job {
  supervisor: Supervisor;
  unit: string;
  command: string;
  pid: number | null;
}

const positivePid = (s: string | undefined): number | null => {
  const n = Number(s);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** The systemd unit that owns this process's cgroup, as systemd describes it (one `systemctl show`). */
function systemdJob(): Job | null {
  const unit = systemdUnitName();
  if (!unit) return null;
  const r = spawnSync(
    "systemctl",
    ["--user", "show", unit, "--property=ExecStart", "--property=MainPID"],
    { encoding: "utf8", timeout: 5000 },
  );
  return { supervisor: "systemd", unit, ...parseSystemdShow(r.stdout || "") };
}

/** A unit's command line and main pid, out of `systemctl show --property=ExecStart --property=MainPID`. */
export function parseSystemdShow(text: string): { command: string; pid: number | null } {
  const prop = (key: string): string | undefined =>
    new RegExp(`^${key}=(.*)$`, "m").exec(text)?.[1];
  return { command: prop("ExecStart") ?? "", pid: positivePid(prop("MainPID")) };
}

/** The launchd job named `label`, as launchd describes it (one `launchctl print`). */
function launchdJob(label: string | undefined): Job | null {
  if (!label) return null;
  const r = spawnSync("launchctl", ["print", `gui/${os.userInfo().uid}/${label}`], {
    encoding: "utf8",
    timeout: 5000,
  });
  const text = r.stdout || "";
  return {
    supervisor: "launchd",
    unit: label,
    command: text,
    pid: positivePid(/\bpid = (\d+)/.exec(text)?.[1]),
  };
}

const BIN_COMMAND = /(?:^|[\s"'])(?:[^\s"']*[/\\])?austere-axi(?:\.[a-zA-Z0-9]+)?(?:[\s"']|$)/;

/**
 * Whether a command line is the austere server: `server` run by a command that names
 * austere-axi as its executable or package, or runs the very script this process runs
 * (a dev checkout, whatever its folder is called). Another project's `cli.mjs server`
 * or a command mentioning austere-axi only in a flag argument is neither.
 */
export function runsTheServer(command: string, cli: string = CLI_ENTRY): boolean {
  return (
    (BIN_COMMAND.test(command) || command.includes(cli)) &&
    /(^|[\s"'])server([\s"']|$)/.test(command)
  );
}

/** `pid` and its parents, nearest first (up to 20 generations; the chain ends at pid 1 or the last parent we can see). */
export function ancestors(pid: number): number[] {
  const chain: number[] = [];
  let current = pid;
  for (let i = 0; i < 20; i++) {
    chain.push(current);
    if (current <= 1) break;
    const parent = parentPid(current);
    if (parent == null || parent === current) break;
    current = parent;
  }
  return chain;
}

/** Whether `ancestor` is `pid` itself or one of its parents. */
export function isAncestor(ancestor: number, pid: number): boolean {
  return ancestors(pid).includes(ancestor);
}

/** `spawnSync` as `ps` and a Runner call it; a test passes its own and reads the file it was handed. */
type Start = (
  file: string,
  args: string[],
  timeout: number,
) => Pick<SpawnSyncReturns<string>, "status" | "stdout" | "stderr" | "error">;

const startSync: Start = (file, args, timeout) =>
  spawnSync(file, args, { encoding: "utf8", timeout, windowsHide: true });

/**
 * What `ps` answers for these arguments, or null on Windows. Windows has no `ps`: a program of
 * that name there is not the system's, and Node would take one from the working directory first,
 * so none is started (taskUnit asks PowerShell about processes).
 */
export function ps(
  args: string[],
  platform: NodeJS.Platform = process.platform,
  start: Start = startSync,
): ReturnType<Start> | null {
  return platform === "win32" ? null : start("ps", args, 5000);
}

/** The parent of a process, or null when it has none we can see. */
export function parentPid(pid: number): number | null {
  try {
    // Linux: /proc/<pid>/stat, whose second field is the command in parentheses.
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    return positivePid(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
  } catch {
    // Not Linux (or the process is gone): ask the system.
    return positivePid((ps(["-o", "ppid=", "-p", String(pid)])?.stdout || "").trim());
  }
}

/** The systemd unit that owns this process, from its cgroup. */
export function systemdUnitName(): string | null {
  try {
    return unitInCgroup(fs.readFileSync("/proc/self/cgroup", "utf8"));
  } catch {
    return null;
  }
}

/** The service a `/proc/<pid>/cgroup` text puts its process in, or null. */
export function unitInCgroup(cgroup: string): string | null {
  const units = [...cgroup.matchAll(/\/([^/\s]+\.service)(?=\/|\s|$)/g)].map((m) => m[1]);
  // The session's own unit (user@1000.service) is not a service that runs a server.
  return units.filter((u) => !/^user@/.test(u)).pop() ?? null;
}

/** A unit that runs a server: its service manager and its name (a systemd unit, a launchd label). */
export interface ServerUnit {
  supervisor: Supervisor;
  unit: string;
}

/** What serverUnit reads about other processes; tests pass their own. */
export interface ProcessView {
  platform: NodeJS.Platform;
  uid: number | null;
  run: Runner;
  /** `/proc/<pid>/cgroup`, or null where there is none. */
  cgroup: (pid: number) => string | null;
  /** The script a process runs (its argv[1]), or null when it cannot be read. */
  script: (pid: number) => string | null;
  /** `pid` and its parents, nearest first (`ancestors`). */
  ancestors: (pid: number) => number[];
}

const readProc = (pid: number, file: string): string | null => {
  try {
    return fs.readFileSync(`/proc/${pid}/${file}`, "utf8");
  } catch {
    return null;
  }
};

/**
 * Where there is no /proc (macOS): parse the script path from a `ps -o args=` line, or null when the full path
 * cannot be established reliably (for example paths containing spaces without quotes). Servers with space-containing
 * paths that differ from CLI_ENTRY may not be detected.
 */
export function parsePsScript(line: string): string | null {
  const trimmed = line.trim();
  const quoted =
    /^\S+\s+"([^"]+)"\s+server\b/.exec(trimmed) ?? /^\S+\s+'([^']+)'\s+server\b/.exec(trimmed);
  if (quoted) return quoted[1];
  const simple = /^\S+\s+(\S+)\s+server\b/.exec(trimmed);
  if (simple && (/\.[mc]?[jt]s$/.test(simple[1]) || simple[1].includes("austere-axi"))) {
    return simple[1];
  }
  return null;
}

function psScript(pid: number): string | null {
  const r = ps(["-o", "args=", "-p", String(pid)]);
  if (!r || r.status !== 0 || !r.stdout) return null;
  return parsePsScript(r.stdout);
}

/** This machine, as serverUnit sees it. */
export function thisMachine(): ProcessView {
  return {
    platform: process.platform,
    uid: process.getuid?.() ?? null,
    run: runCommand,
    cgroup: (pid) => readProc(pid, "cgroup"),
    script: (pid) => readProc(pid, "cmdline")?.split("\0")[1] || psScript(pid),
    ancestors,
  };
}

/**
 * The unit that runs the server with process id `pid`, or null when none does. It asks the
 * system, not the server: a server from before 0.12 does not report `supervised`, and a CLI
 * that replaced it would lock its unit out. On Linux the pid's cgroup names
 * the unit; the unit counts when it runs the austere server (runsTheServer, with the script
 * that pid runs) and its main process is that pid or an ancestor of it. On macOS it is the
 * launchd agent whose main process is that pid or an ancestor of it, whatever its label (a
 * hand-written agent has its own): `launchctl list` names the agents with a running pid, and
 * the one found has to run the austere server (launchdUnit).
 */
export function serverUnit(pid: number, view: ProcessView = thisMachine()): ServerUnit | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (view.platform === "linux") {
    const cgroup = view.cgroup(pid);
    const unit = cgroup ? unitInCgroup(cgroup) : null;
    if (!unit) return null;
    const r = view.run("systemctl", [
      "--user",
      "show",
      unit,
      "--property=ExecStart",
      "--property=MainPID",
    ]);
    if (r.code !== 0) return null;
    const job = parseSystemdShow(r.stdout);
    if (
      job.pid == null ||
      !runsTheServer(job.command, view.script(pid) ?? CLI_ENTRY) ||
      !view.ancestors(pid).includes(job.pid)
    )
      return null;
    return { supervisor: "systemd", unit };
  }
  if (view.platform === "darwin") {
    return launchdUnit(pid, view);
  }
  if (view.platform === "win32") {
    return taskUnit(pid, view);
  }
  return null;
}

/** The arguments that run a PowerShell script: encoded, so no quoting of the script's own text is involved. */
export function powershellArgs(script: string): string[] {
  return [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-EncodedCommand",
    Buffer.from(script, "utf16le").toString("base64"),
  ];
}

/** The head of every PowerShell script: UTF-8 out (paths are not ASCII everywhere), no progress records on stderr, and stop at the first error. */
const PS_HEAD =
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8\n$ProgressPreference = 'SilentlyContinue'\n$ErrorActionPreference = 'Stop'\n";

/** A PowerShell string literal. */
const psString = (s: string): string => `'${s.replace(/'/g, "''")}'`;

/**
 * The script that answers for a process: its chain of parents, nearest first (a parent started
 * after its child is a reused pid, and ends the chain), and the running scheduled tasks whose
 * process (EnginePID: for an Exec action, the process the task started) is in it, with their XML.
 */
export function processTasksScript(pid: number): string {
  return `${PS_HEAD}$procs = @{}
foreach ($x in Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate) { $procs[[int]$x.ProcessId] = $x }
$chain = @(); $p = ${Math.trunc(pid)}
for ($i = 0; $i -lt 20 -and $procs.ContainsKey($p); $i++) {
  $chain += $p; $me = $procs[$p]; $q = [int]$me.ParentProcessId
  if ($q -eq $p -or -not $procs.ContainsKey($q) -or $procs[$q].CreationDate -gt $me.CreationDate) { break }
  $p = $q
}
$s = New-Object -ComObject Schedule.Service; $s.Connect(); $root = $s.GetFolder('\\')
$jobs = @(foreach ($r in $s.GetRunningTasks(1)) { if ($chain -contains [int]$r.EnginePID) { $x = $null; try { $x = $root.GetTask($r.Path).Xml } catch {}; [pscustomobject]@{ path = [string]$r.Path; pid = [int]$r.EnginePID; xml = $x } } })
ConvertTo-Json -Compress -Depth 4 -InputObject ([pscustomobject]@{ chain = $chain; jobs = $jobs })
`;
}

/** A running scheduled task: its path, the process it started and its XML. */
export interface TaskJob {
  path: string;
  pid: number;
  xml: string;
}

/** PowerShell's JSON for a list: one item comes out bare, none as null. */
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null ? [] : [v]);

/** The answer of processTasksScript, or null when it is not one. */
export function parseProcessTasks(text: string): { chain: number[]; jobs: TaskJob[] } | null {
  let o: unknown;
  try {
    o = JSON.parse(text.trim());
  } catch {
    return null;
  }
  if (!o || typeof o !== "object") return null;
  const r = o as { chain?: unknown; jobs?: unknown };
  const chain = listOf(r.chain)
    .map((p) => positivePid(String(p)))
    .filter((p): p is number => p != null);
  const jobs: TaskJob[] = [];
  for (const j of listOf(r.jobs)) {
    if (!j || typeof j !== "object") continue;
    const { path: p, pid, xml } = j as { path?: unknown; pid?: unknown; xml?: unknown };
    const n = positivePid(String(pid));
    if (typeof p === "string" && n != null) jobs.push({ path: p, pid: n, xml: String(xml ?? "") });
  }
  return { chain, jobs };
}

/**
 * Whether a scheduled task runs the austere server: its command does (one written by hand,
 * `node ...\austere-axi\dist\cli.mjs server --persist`), or it runs the launcher `server
 * install` writes and that launcher's command does.
 */
export function taskRunsTheServer(xml: string, cli: string = CLI_ENTRY): boolean {
  const argv = taskCommand(xml);
  if (runsTheServer(commandLine(argv, "win32"), cli)) return true;
  return argv.some((a) => {
    if (!/\.c?js$/i.test(a)) return false;
    let text: string;
    try {
      text = fs.readFileSync(a, "utf8");
    } catch {
      return false;
    }
    const config = text.includes(UNIT_MARKER) ? launcherConfig(text) : null;
    return !!config && runsTheServer(commandLine(config.argv, "win32"), cli);
  });
}

/**
 * The scheduled task that runs the process `pid`: nearest first, a running task whose process
 * is `pid` or one of its parents, and that runs the austere server. One PowerShell call asks
 * Task Scheduler and the process table both.
 */
function taskUnit(pid: number, view: ProcessView): ServerUnit | null {
  const r = view.run("powershell.exe", powershellArgs(processTasksScript(pid)));
  if (r.code !== 0) return null;
  const seen = parseProcessTasks(r.stdout);
  if (!seen) return null;
  for (const p of seen.chain)
    for (const job of seen.jobs.filter((j) => j.pid === p))
      if (taskRunsTheServer(job.xml, view.script(pid) ?? CLI_ENTRY))
        return { supervisor: "schtasks", unit: job.path };
  return null;
}

/** A process a running task started, or one below it: `started` (when it started, in ms of a FILETIME: exact in a double) tells it from a later process with its pid. */
export interface TaskProcess {
  pid: number;
  name: string;
  started: number;
}

/** One scheduled task as Task Scheduler describes it. */
export interface TaskState {
  found: boolean;
  /** TASK_STATE: 1 disabled, 2 queued, 3 ready, 4 running. */
  state?: number;
  enabled?: boolean;
  lastResult?: number;
  xml?: string;
  /** The processes its running instances started. */
  pids: number[];
  /** Those processes and every process below them (the launcher, the server). */
  tree: TaskProcess[];
}

/** The task asked about, who asks, and (when it is this user's own task) the legacy `\austere-axi`. */
export interface TaskInfo extends TaskState {
  /** The SID of the user the script ran as: the task's principal and its logon trigger. */
  user: string;
  /** The task's path: this user's own (taskPath), unless another one was asked about. */
  path: string;
  legacy?: TaskState;
}

/**
 * PowerShell that adds to `$in` (a table of pids) every process below them, from `$all` (every
 * process) and `$by` (the same, by pid): a child started before its parent is a reused pid's, and
 * no child of it.
 */
const GROW_TREE = `for ($round = 0; $round -lt 20; $round++) {
  $more = $false
  foreach ($x in $all) {
    $p = [int]$x.ProcessId; $q = [int]$x.ParentProcessId
    if ($p -ne $q -and -not $in.ContainsKey($p) -and $in.ContainsKey($q) -and $x.CreationDate -and $by[$q].CreationDate -and $x.CreationDate -ge $by[$q].CreationDate) { $in[$p] = $true; $more = $true }
  }
  if (-not $more) { break }
}`;

/**
 * The script that describes a task (one PowerShell call), as JSON: the one at `task`, or this
 * user's own (taskPath of their SID) and the legacy `\austere-axi`. A running task's processes
 * come with every process below them (a child started before its parent is a reused pid).
 */
export function taskInfoScript(task?: string): string {
  return `${PS_HEAD}$s = New-Object -ComObject Schedule.Service; $s.Connect(); $root = $s.GetFolder('\\')
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
function Get-AxiTask($name) {
  $t = $null
  try { $t = $root.GetTask($name) } catch {}
  if (-not $t) { return [ordered]@{ found = $false; pids = @(); tree = @() } }
  $o = [ordered]@{ found = $true; state = [int]$t.State; enabled = [bool]$t.Enabled; lastResult = [int64]$t.LastTaskResult; xml = [string]$t.Xml }
  $o.pids = @(foreach ($i in $t.GetInstances(0)) { [int]$i.EnginePID })
  $o.tree = @()
  if ($o.pids.Count) {
    $all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate)
    $by = @{}; foreach ($x in $all) { $by[[int]$x.ProcessId] = $x }
    $in = @{}; foreach ($p in $o.pids) { if ($by.ContainsKey($p)) { $in[$p] = $true } }
    ${GROW_TREE}
    $o.tree = @(foreach ($p in $in.Keys) { $x = $by[$p]; [ordered]@{ pid = $p; name = [string]$x.Name; started = $(if ($x.CreationDate) { [int64][Math]::Floor($x.CreationDate.ToFileTimeUtc() / 10000) } else { 0 }) } })
  }
  return $o
}
${task == null ? "$path = '\\austere-axi-' + $user" : `$path = ${psString(task)}`}
$o = Get-AxiTask $path
$o.user = $user; $o.path = $path
${task == null ? `$o.legacy = Get-AxiTask ${psString(LEGACY_TASK_PATH)}\n` : ""}ConvertTo-Json -Compress -Depth 6 -InputObject ([pscustomobject]$o)
`;
}

const pidsOf = (v: unknown): number[] =>
  listOf(v)
    .map((p) => positivePid(String(p)))
    .filter((p): p is number => p != null);

/** The processes in a script's answer: `{ pid, name, started }` each. */
function processesOf(v: unknown): TaskProcess[] {
  const out: TaskProcess[] = [];
  for (const x of listOf(v)) {
    if (!x || typeof x !== "object") continue;
    const { pid, name, started } = x as { pid?: unknown; name?: unknown; started?: unknown };
    const n = positivePid(String(pid));
    if (n != null)
      out.push({
        pid: n,
        name: typeof name === "string" ? name : "",
        started: typeof started === "number" ? started : 0,
      });
  }
  return out;
}

function taskStateOf(r: Record<string, unknown>): TaskState | null {
  if (typeof r.found !== "boolean") return null;
  const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);
  return {
    found: r.found,
    state: num(r.state),
    enabled: typeof r.enabled === "boolean" ? r.enabled : undefined,
    lastResult: num(r.lastResult),
    xml: typeof r.xml === "string" ? r.xml : undefined,
    pids: pidsOf(r.pids),
    tree: processesOf(r.tree),
  };
}

/** The answer of taskInfoScript, or null when it is not one. */
export function parseTaskInfo(text: string): TaskInfo | null {
  let o: unknown;
  try {
    o = JSON.parse(text.trim());
  } catch {
    return null;
  }
  if (!o || typeof o !== "object") return null;
  const r = o as Record<string, unknown>;
  const own = taskStateOf(r);
  if (!own || typeof r.path !== "string" || !r.path) return null;
  const legacy =
    r.legacy && typeof r.legacy === "object"
      ? taskStateOf(r.legacy as Record<string, unknown>)
      : null;
  return {
    ...own,
    user: typeof r.user === "string" ? r.user : "",
    path: r.path,
    legacy: legacy ?? undefined,
  };
}

/** The script that says which of `procs` still run (the same pid, started at the same time), as JSON. */
export function liveProcessesScript(procs: TaskProcess[]): string {
  const want = procs
    .map((p) => `${Math.trunc(p.pid)} = [int64]${Math.trunc(p.started)}`)
    .join("; ");
  return `${PS_HEAD}$want = @{ ${want} }
$live = @(foreach ($x in Get-CimInstance Win32_Process -Property ProcessId,Name,CreationDate) { $p = [int]$x.ProcessId; if ($want.ContainsKey($p) -and ($want[$p] -eq 0 -or ($x.CreationDate -and [int64][Math]::Floor($x.CreationDate.ToFileTimeUtc() / 10000) -eq $want[$p]))) { [ordered]@{ pid = $p; name = [string]$x.Name } } })
ConvertTo-Json -Compress -Depth 3 -InputObject $live
`;
}

/** Which of `procs` still run; null when PowerShell does not say. */
function liveProcesses(
  ctx: Pick<ServiceContext, "run">,
  procs: TaskProcess[],
): TaskProcess[] | null {
  if (!procs.length) return [];
  const r = ctx.run("powershell.exe", powershellArgs(liveProcessesScript(procs)));
  if (r.code !== 0) return null;
  try {
    return processesOf(JSON.parse(r.stdout.trim() || "[]"));
  } catch {
    return null;
  }
}

/**
 * The script that ends each of `procs` that still runs as itself (the same pid, started at the
 * same time), and every process below it as the processes are now (GROW_TREE), oldest first so
 * a launcher is gone before its server, as JSON: `targets`, the processes it set out to end
 * (`{ pid, name, started }`, those found below them included), and `failed`, those it could not
 * end, with why. A process whose start time is not known is not ended: it may be another process
 * with the same pid, and is said as one it could not end.
 *
 * Each is ended through a handle to it, opened before its start time is checked through that
 * same handle: while the handle is open its pid goes to no other process, so the process ended is
 * the one checked. One that exited before the handle was opened, or whose pid has since gone to a
 * process started at another time, has stopped.
 */
export function endProcessesScript(procs: TaskProcess[]): string {
  const want = procs
    .map((p) => `${Math.trunc(p.pid)} = [int64]${Math.trunc(p.started)}`)
    .join("; ");
  return `${PS_HEAD}$want = @{ ${want} }
$all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate)
$by = @{}; foreach ($x in $all) { $by[[int]$x.ProcessId] = $x }
$failed = @(); $in = @{}
function Get-AxiStart($d) { [int64][Math]::Floor($d.ToFileTimeUtc() / 10000) }
foreach ($w in @($want.Keys)) {
  $x = $by[[int]$w]
  if (-not $x) { continue }
  if ($want[$w] -le 0 -or -not $x.CreationDate) { $failed += [ordered]@{ pid = [int]$w; name = [string]$x.Name; started = 0; error = 'its start time is not known, so it was not ended' } }
  elseif ((Get-AxiStart $x.CreationDate) -eq $want[$w]) { $in[[int]$w] = $true }
}
${GROW_TREE}
function Get-AxiBatch { @(foreach ($p in @($in.Keys | Sort-Object { $by[$_].CreationDate }, { $_ })) { [ordered]@{ pid = [int]$p; name = [string]$by[$p].Name; started = (Get-AxiStart $by[$p].CreationDate) } }) }
$batch = @(Get-AxiBatch)
$targets = @(); $ended = @{}
# Ended in passes: what the ended processes started while the stop ran (the launcher restarting
# its server) is found by its parent and start time in a fresh list, and ended too.
for ($pass = 0; $pass -lt 5 -and $batch.Count; $pass++) {
  foreach ($t in $batch) {
    $ended[[int]$t.pid] = [int64]$t.started
    $h = $null
    try { $h = [System.Diagnostics.Process]::GetProcessById($t.pid) } catch { continue }
    try {
      $null = $h.Handle
      if ((Get-AxiStart $h.StartTime) -ne $t.started) { continue }
      $h.Kill()
      # Kill() returns before the process has exited: wait on the same handle, then count it failed.
      if (-not $h.WaitForExit(5000)) { $failed += [ordered]@{ pid = $t.pid; name = $t.name; started = $t.started; error = 'it did not exit within 5 seconds of being ended' } }
    } catch {
      $why = $_.Exception.Message; $gone = $false
      try { $gone = $h.HasExited } catch {}
      if (-not $gone) {
        $y = Get-CimInstance Win32_Process -Filter "ProcessId = $($t.pid)" -Property CreationDate -ErrorAction SilentlyContinue
        $gone = -not ($y -and $y.CreationDate -and (Get-AxiStart $y.CreationDate) -eq $t.started)
      }
      if (-not $gone) { $failed += [ordered]@{ pid = $t.pid; name = $t.name; started = $t.started; error = $why } }
    } finally { $h.Dispose() }
  }
  $targets += $batch
  $all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate)
  $by = @{}; foreach ($x in $all) { $by[[int]$x.ProcessId] = $x }
  $in = @{}
  foreach ($x in $all) {
    $p = [int]$x.ProcessId; $q = [int]$x.ParentProcessId
    if ($p -eq $q -or $ended.ContainsKey($p) -or -not $ended.ContainsKey($q) -or -not $x.CreationDate) { continue }
    if ($by[$q] -and $by[$q].CreationDate -and (Get-AxiStart $by[$q].CreationDate) -ne $ended[$q]) { continue }
    if ((Get-AxiStart $x.CreationDate) -ge $ended[$q]) { $in[$p] = $true }
  }
${GROW_TREE}
  $batch = @(Get-AxiBatch)
}
foreach ($t in $batch) { $failed += [ordered]@{ pid = $t.pid; name = $t.name; started = $t.started; error = 'it was started again while the stop ran' } }
$targets += $batch
ConvertTo-Json -Compress -Depth 3 -InputObject ([pscustomobject]@{ targets = @($targets); failed = @($failed) })
`;
}

/**
 * End `procs` and what runs below them, each only while it is still the process it was
 * (endProcessesScript), in one PowerShell call: never a pid that has since gone to another
 * process, and never through a parent link a reused pid left. `ran` gets the Stop-Process it
 * amounts to. Returns what could not be ended, in words (none when all of it ended or had
 * exited), and `targets`: what it set out to end, those it found below `procs` included.
 */
function endProcesses(
  ctx: Pick<ServiceContext, "run">,
  ran: string[],
  procs: TaskProcess[],
): { refused: string[]; targets: TaskProcess[] } {
  if (!procs.length) return { refused: [], targets: [] };
  const r = ctx.run("powershell.exe", powershellArgs(endProcessesScript(procs)));
  let answer: { targets?: unknown; failed?: unknown } | null = null;
  try {
    const o: unknown = r.code === 0 ? JSON.parse(r.stdout.trim()) : null;
    if (o && typeof o === "object") answer = o;
  } catch {
    // no answer: said below
  }
  if (!answer) {
    const asked = procs.map((p) => p.pid);
    ran.push(`Stop-Process -Force -Id ${asked.join(",")}`);
    return {
      refused: [
        `ending pid ${asked.join(", ")} through powershell.exe ${r.code == null ? "could not run" : r.code === 0 ? "gave no answer" : `failed (exit ${r.code})`}: ${commandOutput(r)}`,
      ],
      targets: [],
    };
  }
  const targets = processesOf(answer.targets);
  if (targets.length) ran.push(`Stop-Process -Force -Id ${targets.map((p) => p.pid).join(",")}`);
  const refused = listOf(answer.failed).flatMap((x): string[] => {
    const [p] = processesOf([x]);
    if (!p) return [];
    const why = (x as { error?: unknown }).error;
    return [
      `\`Stop-Process -Force -Id ${p.pid}\`${p.name ? ` (${p.name})` : ""} failed: ${typeof why === "string" && why ? why.trim() : "no reason given"}`,
    ];
  });
  return { refused, targets };
}

/**
 * Whether a task's principal is this user: its SID or name, or no principal named at all (Task
 * Scheduler then runs it as whoever registered it). A group's principal is not this user's.
 */
export function taskIsUsers(xml: string, sid: string, env: NodeJS.ProcessEnv): boolean {
  const principal = /<Principal\b[^>]*>([\s\S]*?)<\/Principal>/.exec(xml)?.[1] ?? "";
  const id = /<UserId>([\s\S]*?)<\/UserId>/.exec(principal)?.[1]?.trim().toLowerCase();
  if (!id) return !/<GroupId>/.test(principal);
  const name = (env.USERNAME ?? "").toLowerCase();
  const mine = [sid.toLowerCase(), name, `${(env.USERDOMAIN ?? "").toLowerCase()}\\${name}`];
  return mine.filter((m) => m && m !== "\\").includes(id);
}

const isProgram = (file: string, name: string): boolean =>
  new RegExp(`^${name}(?:\\.exe)?$`, "i").test(path.win32.basename(file));

/**
 * Whether a task runs `launcher` (the file `server install` writes) as install registers it:
 * `conhost --headless <node> <launcher>`, or node with the launcher and nothing else. Its first
 * action only, as install registers it; `anyAction` looks at every action (what uninstall must
 * not take a launcher from).
 */
export function taskRunsLauncher(xml: string, launcher: string, anyAction = false): boolean {
  if (anyAction) return taskCommands(xml).some((words) => runsLauncher(words, launcher));
  return runsLauncher(taskCommand(xml), launcher);
}

function runsLauncher(words: string[], launcher: string): boolean {
  const same = (a: string): boolean =>
    path.win32.normalize(a).toLowerCase() === path.win32.normalize(launcher).toLowerCase();
  if (words.length === 4)
    return (
      isProgram(words[0], "conhost") &&
      words[1] === "--headless" &&
      isProgram(words[2], "node") &&
      same(words[3])
    );
  return words.length === 2 && isProgram(words[0], "node") && same(words[1]);
}

/** The `[pid, label]` rows of `launchctl list` that have a running pid (its columns: PID, last exit status, label). */
export function parseLaunchctlList(text: string): { pid: number; label: string }[] {
  const rows: { pid: number; label: string }[] = [];
  for (const line of text.split("\n")) {
    const m = /^(\d+)\s+\S+\s+(\S+)\s*$/.exec(line);
    if (m) rows.push({ pid: Number(m[1]), label: m[2] });
  }
  return rows;
}

/**
 * The launchd agent that runs the process `pid`, whatever its label. Nearest first, a job
 * whose main process is `pid` itself is the agent's; one whose main process is an ancestor
 * counts when its command runs the austere server (`npx -y austere-axi server` runs it below
 * its main process). An app (Terminal) or an agent that runs something else, a tmux say, is
 * not the server's even when the server sits below it.
 */
function launchdUnit(pid: number, view: ProcessView): ServerUnit | null {
  if (view.uid == null) return null;
  const list = view.run("launchctl", ["list"]);
  if (list.code !== 0) return null;
  const jobs = parseLaunchctlList(list.stdout);
  for (const p of view.ancestors(pid)) {
    if (p <= 1) break;
    for (const { label } of jobs.filter((j) => j.pid === p)) {
      if (p === pid) return { supervisor: "launchd", unit: label };
      const r = view.run("launchctl", ["print", `gui/${view.uid}/${label}`]);
      if (r.code !== 0 || positivePid(/\bpid = (\d+)/.exec(r.stdout)?.[1]) !== p) continue;
      if (runsTheServer(r.stdout, view.script(pid) ?? CLI_ENTRY))
        return { supervisor: "launchd", unit: label };
    }
  }
  return null;
}

/** The environment a CLI hands to the server it starts, without the service manager's job markers. */
export function childEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const { INVOCATION_ID, XPC_SERVICE_NAME, ...rest } = env;
  return rest;
}

/**
 * The unit a supervised server runs under when it did not say which: the one `server install`
 * writes, except a launchd agent's, which may carry any label (the hint does not guess one).
 */
export function defaultUnit(s: Supervisor): string {
  return s === "systemd" ? SYSTEMD_UNIT : s === "schtasks" ? USER_TASK : UNKNOWN_LAUNCHD_LABEL;
}

/** The command that restarts the server under `s`; `unit` names a unit `server install` did not write. */
export function restartCommand(
  s: Supervisor,
  uid: number | null = process.getuid?.() ?? null,
  unit?: string,
): string {
  // Task Scheduler's End stops the process it started, not the server below it: the CLI does both.
  if (s === "schtasks") return `${BIN} server restart`;
  return s === "systemd"
    ? `systemctl --user restart ${unit ?? SYSTEMD_UNIT}`
    : `launchctl kickstart -k gui/${uid ?? "$(id -u)"}/${unit ?? LAUNCHD_LABEL}`;
}

/**
 * What the owner runs to restart the server under `unit`: `server restart`, which finds the unit
 * itself. A launchd agent whose label could not be found is restarted by hand.
 */
export function restartHint(
  unit: ServerUnit,
  uid: number | null = process.getuid?.() ?? null,
): string {
  return unit.unit === UNKNOWN_LAUNCHD_LABEL
    ? `${restartCommand(unit.supervisor, uid, unit.unit)} (\`launchctl list\` shows the label)`
    : `${BIN} server restart`;
}

/**
 * Restart the unit that runs the server, or start it when it is stopped. systemd first forgets a
 * unit's failures, or a unit that hit its start limit would refuse. Returns the commands it ran;
 * throws when the service manager refuses, with how to see why.
 */
export function restartUnit(ctx: ServiceContext, unit: ServerUnit): string[] {
  if (unit.unit === UNKNOWN_LAUNCHD_LABEL)
    throw new Error(
      `launchd runs the server under a label this CLI could not find. \`launchctl list\` shows it; restart it with ${restartCommand("launchd", ctx.uid, unit.unit)}`,
    );
  const ran: string[] = [];
  if (unit.supervisor === "systemd") {
    runRecorded(ctx, ran, "systemctl", ["--user", "reset-failed", unit.unit]);
    const { failure } = runRecorded(ctx, ran, "systemctl", ["--user", "restart", unit.unit]);
    if (failure) throw new Error(`${failure} (see why: systemctl --user status ${unit.unit})`);
  } else if (unit.supervisor === "schtasks") {
    // The task `server install` registers, when the server did not say which: this user's.
    const asked = queryTask(ctx, unit.unit === USER_TASK ? undefined : unit.unit);
    if (!asked.info) throw new Error(`Task Scheduler does not answer here (${asked.error})`);
    const task = asked.info.path;
    // Task Scheduler would refuse to run it again: it is not stopped.
    if (asked.info.enabled === false)
      throw new Error(`the scheduled task ${task} is disabled. ${enableTask(task)}`);
    stopTask(ctx, ran, task, asked.info);
    const { failure } = runRecorded(ctx, ran, "schtasks", ["/Run", "/TN", task]);
    if (failure) throw new Error(`${failure} (see why: ${statusCommand("schtasks", null, task)})`);
  } else {
    const { failure } = runRecorded(ctx, ran, "launchctl", [
      "kickstart",
      "-k",
      `gui/${ctx.uid ?? 0}/${unit.unit}`,
    ]);
    if (failure)
      throw new Error(`${failure} (see why: launchctl print gui/${ctx.uid ?? 0}/${unit.unit})`);
  }
  return ran;
}

/**
 * What the owner reads when a server the service did not start holds its port: the unit
 * cannot start (it fails, or loops until its start limit) until that server stops.
 */
export function lockedOutNote(pid: number, port: number): string {
  return `the service cannot start: pid ${pid} holds port ${port} and was not started by the service. Run \`${BIN} stop\`.`;
}

/** The command that shows the state of the server's unit under `s` (on Windows, the task at `task`), and why it failed. */
export function statusCommand(
  s: Supervisor,
  uid: number | null = process.getuid?.() ?? null,
  task: string = USER_TASK,
): string {
  if (s === "schtasks")
    return commandLine(["schtasks", "/Query", "/TN", task, "/V", "/FO", "LIST"], "win32");
  return s === "systemd"
    ? `systemctl --user status ${SYSTEMD_UNIT}`
    : `launchctl print gui/${uid ?? "$(id -u)"}/${LAUNCHD_LABEL}`;
}

/** What the unit runs. */
export interface ServiceSpec {
  /** Absolute path of node. */
  node: string;
  /** Absolute path of the CLI script. */
  cli: string;
  port: number;
  linkUrl?: string;
  /** AUSTERE_AXI_STATE_DIR when the installing CLI has one set. */
  stateDir?: string;
  /** Variables kept from the agent it replaces (launchd; systemd keeps them in a drop-in). */
  env?: [string, string][];
}

function serverArgs(spec: ServiceSpec): string[] {
  return [spec.node, spec.cli, "server", "--persist", "--port", String(spec.port)];
}

function serverEnv(spec: ServiceSpec): [string, string][] {
  // The supervisor is not named here: the server asks the system who runs it (detectUnit).
  const env: [string, string][] = [];
  if (spec.linkUrl) env.push(["AUSTERE_AXI_LINK_URL", spec.linkUrl]);
  if (spec.stateDir) env.push(["AUSTERE_AXI_STATE_DIR", spec.stateDir]);
  return [...env, ...(spec.env ?? [])];
}

/** Quote a systemd value that has spaces, quotes, backslashes or `;`; `%` is always a specifier. */
function systemdQuote(s: string): string {
  const v = s.replace(/%/g, "%%");
  return /[\s"'\\;]/.test(v) ? `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : v;
}

/**
 * The systemd user unit. The start limit ends a lock-out (another server holds the port or the
 * state dir) in `failed` instead of a restart every few seconds for ever: 5 failed starts, 5 s
 * apart, fit in the 2 minutes.
 */
export function systemdUnit(spec: ServiceSpec): string {
  return [
    `# Written by \`${BIN} server install\`; \`${BIN} server uninstall\` removes it.`,
    "[Unit]",
    "Description=austere-axi review server",
    "StartLimitIntervalSec=120",
    "StartLimitBurst=5",
    "",
    "[Service]",
    // `$` is a variable in ExecStart, not in Environment=.
    `ExecStart=${serverArgs(spec)
      .map((a) => systemdQuote(a.replace(/\$/g, "$$$$")))
      .join(" ")}`,
    ...serverEnv(spec).map(([k, v]) => `Environment=${systemdQuote(`${k}=${v}`)}`),
    "Restart=on-failure",
    "RestartSec=5",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

const xml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The launchd agent. Its stderr goes to `log` (the server's own log, for a crash before it can write there). */
export function launchdPlist(spec: ServiceSpec, log: string): string {
  const str = (s: string): string => `<string>${xml(s)}</string>`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    `<!-- Written by \`${BIN} server install\`; \`${BIN} server uninstall\` removes it. -->`,
    '<plist version="1.0">',
    "<dict>",
    `  <key>Label</key>${str(LAUNCHD_LABEL)}`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...serverArgs(spec).map((a) => `    ${str(a)}`),
    "  </array>",
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    ...serverEnv(spec).map(([k, v]) => `    <key>${xml(k)}</key>${str(v)}`),
    "  </dict>",
    "  <key>RunAtLoad</key><true/>",
    "  <key>KeepAlive</key>",
    "  <dict><key>SuccessfulExit</key><false/></dict>",
    `  <key>StandardErrorPath</key>${str(log)}`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

/**
 * The script the Windows task runs. Task Scheduler restarts a task only when it fails to launch,
 * not when its program exits with an error, and it ends only the process it started: so this
 * script, run by node, runs the server and is what restarts it. 5 s after the server fails it
 * starts it again; after 5 failures within 2 minutes it gives up, as the systemd unit does. A
 * server that stops on its own (`austere-axi stop`) exits 0 and is not started again. Its state
 * goes to `state`, with its pid and the time (so `server status` tells this launcher's record from
 * an earlier one's), for `server status`: conhost, which hides the window, exits 0 whatever node does,
 * so the task's last result says nothing. The server's stderr goes to `log`.
 */
export function windowsLauncher(
  spec: ServiceSpec,
  log: string,
  state: string,
  { retryMs = 5000, windowMs = 120_000 }: { retryMs?: number; windowMs?: number } = {},
): string {
  const config = { argv: serverArgs(spec), env: Object.fromEntries(serverEnv(spec)), log, state };
  return [
    `// ${UNIT_MARKER}; \`${BIN} server uninstall\` removes it.`,
    "// The scheduled task `server install` registers runs it at logon, with no window. It runs the",
    "// server and starts it again 5 s after it fails; after 5 failures within 2 minutes it gives up.",
    "// A server that stops on its own exits 0 and is not started again.",
    '"use strict";',
    `const config = ${JSON.stringify(config)};`,
    'const { spawn } = require("node:child_process");',
    'const fs = require("node:fs");',
    'const path = require("node:path");',
    // When the server failed, within the window before its latest failure: a server that ran for
    // minutes before it failed does not count its earlier quick failures against it.
    "const failures = [];",
    "const say = (state, code) => {",
    "  try {",
    '    fs.writeFileSync(config.state, JSON.stringify({ state, code, pid: process.pid, at: Date.now() }) + "\\n");',
    "  } catch {}",
    "};",
    "const start = () => {",
    '  let err = "ignore";',
    "  try {",
    "    fs.mkdirSync(path.dirname(config.log), { recursive: true });",
    '    err = fs.openSync(config.log, "a");',
    "  } catch {}",
    "  let ended = false;",
    "  const end = (code) => {",
    "    if (ended) return;",
    "    ended = true;",
    "    if (code === 0) {",
    '      say("stopped", 0);',
    "      process.exit(0);",
    "    }",
    "    const now = Date.now();",
    "    failures.push(now);",
    `    while (now - failures[0] > ${Math.trunc(windowMs)}) failures.shift();`,
    "    if (failures.length >= 5) {",
    '      say("gave up", code);',
    "      process.exit(code);",
    "    }",
    '    say("waiting", code);',
    `    setTimeout(start, ${Math.trunc(retryMs)});`,
    "  };",
    "  const child = spawn(config.argv[0], config.argv.slice(1), {",
    "    env: { ...process.env, ...config.env },",
    '    stdio: ["ignore", "ignore", err],',
    "    windowsHide: true,",
    "  });",
    '  if (typeof err === "number") fs.closeSync(err);',
    '  child.on("error", () => end(1));',
    '  child.on("exit", (code) => end(code ?? 1));',
    '  say("running", null);',
    "};",
    "start();",
    "",
  ].join("\n");
}

/** What the Windows task runs: conhost with no window (`--headless`), and in it node with the launcher. */
export interface TaskSpec {
  /** Its path (taskPath). */
  task: string;
  /** conhost.exe. */
  conhost: string;
  node: string;
  launcher: string;
  /** The folder it runs in: the user's home. */
  home: string;
  /** The SID (or DOMAIN\name) of the user it runs as, at whose logon it starts. */
  user: string;
}

/** The task's command line, quoted for Windows. */
export function taskArguments(t: TaskSpec): string {
  return commandLine(["--headless", t.node, t.launcher], "win32");
}

/**
 * The Task Scheduler task: at the user's logon, as that user with least privilege, hidden (conhost
 * `--headless` gives node a console with no window), on battery too, with no time limit, one
 * instance at a time. Task Scheduler starts it again when it fails to launch; the launcher restarts
 * the server when the server fails. The logon trigger names the user: a trigger for any user would
 * need an administrator.
 */
export function taskXml(t: TaskSpec): string {
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    "  <RegistrationInfo>",
    `    <Description>austere-axi review server. ${xml(UNIT_MARKER)}; \`${BIN} server uninstall\` removes it.</Description>`,
    `    <URI>${xml(t.task)}</URI>`,
    "  </RegistrationInfo>",
    "  <Triggers>",
    "    <LogonTrigger>",
    "      <Enabled>true</Enabled>",
    `      <UserId>${xml(t.user)}</UserId>`,
    "    </LogonTrigger>",
    "  </Triggers>",
    "  <Principals>",
    '    <Principal id="Author">',
    `      <UserId>${xml(t.user)}</UserId>`,
    "      <LogonType>InteractiveToken</LogonType>",
    "      <RunLevel>LeastPrivilege</RunLevel>",
    "    </Principal>",
    "  </Principals>",
    "  <Settings>",
    "    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
    "    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
    "    <AllowHardTerminate>true</AllowHardTerminate>",
    "    <StartWhenAvailable>false</StartWhenAvailable>",
    "    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>",
    "    <IdleSettings>",
    "      <StopOnIdleEnd>false</StopOnIdleEnd>",
    "      <RestartOnIdle>false</RestartOnIdle>",
    "    </IdleSettings>",
    "    <AllowStartOnDemand>true</AllowStartOnDemand>",
    "    <Enabled>true</Enabled>",
    "    <Hidden>false</Hidden>",
    "    <RunOnlyIfIdle>false</RunOnlyIfIdle>",
    "    <WakeToRun>false</WakeToRun>",
    "    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
    "    <Priority>5</Priority>",
    "    <RestartOnFailure>",
    "      <Interval>PT1M</Interval>",
    "      <Count>3</Count>",
    "    </RestartOnFailure>",
    "  </Settings>",
    '  <Actions Context="Author">',
    "    <Exec>",
    `      <Command>${xml(t.conhost)}</Command>`,
    `      <Arguments>${xml(taskArguments(t))}</Arguments>`,
    `      <WorkingDirectory>${xml(t.home)}</WorkingDirectory>`,
    "    </Exec>",
    "  </Actions>",
    "</Task>",
    "",
  ].join("\r\n");
}

/** The warning for a CLI run from npx's cache: npm may clear or replace that path, and the unit would stop starting. */
export function npxWarning(cli: string): string | null {
  if (!/[\\/]_npx[\\/]/.test(cli)) return null;
  return `this CLI runs from npx's cache (${cli}), which npm may clear or replace; the service would then fail to start. Install it for good with \`npm install -g ${BIN}\`, then run \`${BIN} server install\` again.`;
}

/** A folder of one Node release in a path: nvm's `v24.1.0`, a tarball's `node-v24.22.3-linux-x64`, Homebrew's `Cellar/node/24.1.0`. */
const NODE_RELEASE = /[\\/](?:node-)?v?\d+\.\d+\.\d+[^\\/]*[\\/]/;

/**
 * The node a unit should run. `node` when its path names no release; else a `node` on PATH (or in
 * /usr/local/bin, /usr/bin, /opt/homebrew/bin) whose path names none and that resolves to the
 * same file, as Homebrew's or a hand-made link does: an update moves the link, not the unit.
 * `node` itself when there is no such link. A link in a folder that lasts one session (fnm's
 * `fnm_multishells`, anything under XDG_RUNTIME_DIR) is not one: it is gone after logout, sooner
 * than the release folder.
 */
export function stableNode(node: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!NODE_RELEASE.test(node)) return node;
  let real: string;
  try {
    real = fs.realpathSync(node);
  } catch {
    return node;
  }
  const runtime =
    env.XDG_RUNTIME_DIR && path.isAbsolute(env.XDG_RUNTIME_DIR)
      ? path.resolve(env.XDG_RUNTIME_DIR) + path.sep
      : null;
  for (const dir of [
    ...(env.PATH ?? "").split(path.delimiter),
    "/usr/local/bin",
    "/usr/bin",
    "/opt/homebrew/bin",
  ]) {
    // Windows' is node.exe (nvm-windows links C:\Program Files\nodejs to the release in use).
    for (const name of ["node", "node.exe"]) {
      const candidate = path.join(dir, name);
      if (
        !path.isAbsolute(dir) ||
        NODE_RELEASE.test(candidate) ||
        /[\\/]fnm_multishells[\\/]/.test(candidate) ||
        (runtime && candidate.startsWith(runtime))
      )
        continue;
      try {
        if (fs.realpathSync(candidate) === real) return candidate;
      } catch {
        // no node there
      }
    }
  }
  return node;
}

/**
 * The warning for a unit that runs node, or the CLI, from a folder of one Node release (nvm keeps
 * global packages there too): the next Node update removes it, and the service stops starting.
 */
export function nodeWarning(node: string, cli = ""): string | null {
  if (NODE_RELEASE.test(node)) {
    return `the service runs node from ${node}, a folder of one Node release; a Node update or \`nvm uninstall\` removes it, and the service then stops starting. Make node reachable at a path without a version (a system package, Homebrew's /opt/homebrew/bin/node, or a link on PATH that you move with each update), then run \`${BIN} server install\` again: it runs such a link when it leads to the node it runs on.`;
  }
  if (NODE_RELEASE.test(cli)) {
    return `the service runs ${cli}, installed in a folder of one Node release (nvm keeps global packages per release); a Node update or \`nvm uninstall\` removes it, and the service then stops starting. Install ${BIN} with a node outside such a folder, then run \`${BIN} server install\` again.`;
  }
  return null;
}

/** What a service is doing, in the words `server status` prints. */
export type ServiceState = "running" | "starting" | "failing to start" | "stopped";

/** systemd's ActiveState and SubState in those words: `activating (auto-restart)` and `failed` are a unit that does not stay up. */
export function systemdState(active: string, sub: string): ServiceState | null {
  if (active === "active" || active === "reloading") return "running";
  if (active === "activating") return sub === "auto-restart" ? "failing to start" : "starting";
  if (active === "failed") return "failing to start";
  if (active === "inactive" || active === "deactivating") return "stopped";
  return null;
}

/** `launchctl print` of the agent in those words; null is an agent that is not loaded. A throttled restart, or a stop after a failed exit, is failing to start. */
export function launchdState(print: string | null): ServiceState {
  if (print == null) return "stopped";
  const state = /^\s*state = (.+)$/m.exec(print)?.[1]?.trim();
  if (state === "running") return "running";
  if (
    state === "spawn scheduled" ||
    Number(/^\s*last exit code = (\d+)/m.exec(print)?.[1] ?? 0) !== 0
  )
    return "failing to start";
  return "stopped";
}

/** What linger off means for the service, in `server install` and `server status`. */
const LINGER_OFF =
  "linger is off: systemd starts the service when you log in and stops it when your last session ends (you log out, or the last ssh connection closes). Run `loginctl enable-linger` once to keep it running without a session and start it at boot.";

/** Whether systemd keeps this user's services running without a session (`loginctl enable-linger`); null when loginctl does not say. */
function linger(ctx: ServiceContext): boolean | null {
  const r = ctx.run("loginctl", [
    "show-user",
    ctx.env.USER || os.userInfo().username,
    "--property=Linger",
    "--value",
  ]);
  const value = r.stdout.trim();
  return r.code === 0 && (value === "yes" || value === "no") ? value === "yes" : null;
}

export interface RunResult {
  /** Exit code; null when the command could not run. */
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs a service manager command (systemctl, launchctl, loginctl, schtasks, powershell.exe); tests pass a fake. */
export type Runner = (cmd: string, args: string[]) => RunResult;

/**
 * A Runner that starts `cmd` as `programFile` names it: on Windows schtasks and powershell.exe by
 * their full path under System32, never by a bare name, which Node would look for in the working
 * directory first (a CLI command runs in a project's folder). A program that is nowhere could not run.
 */
export function commandRunner(
  start: Start = startSync,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Runner {
  return (cmd, args) => {
    const file = programFile(cmd, env, platform);
    if (!file) return { code: null, stdout: "", stderr: `${cmd} is not on PATH` };
    const r = start(file, args, 30_000);
    return {
      code: r.error ? null : r.status,
      stdout: r.stdout ?? "",
      stderr: r.stderr || (r.error ? r.error.message : ""),
    };
  };
}

export const runCommand: Runner = commandRunner();

/** What a probe says about a port: is a server there, and whose. */
export interface PortProbe {
  /** A listener that is not an austere-axi server. */
  foreign?: boolean;
  /** The state dir the server on that port uses. */
  stateDir?: string;
  /** The supervisor that runs it, when one does. */
  supervised?: Supervisor;
  /** The pid of the server that answered. */
  pid?: number;
}

/** Everything install, uninstall and status read from the machine, so tests can supply their own. */
export interface ServiceContext {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  run: Runner;
  isTTY: boolean;
  node: string;
  cli: string;
  stateDir: string;
  uid: number | null;
  /** Who holds the state dir's server.lock (stateDirHolder in lock.ts). */
  holder: (dir: string) => Promise<LockHolder | null>;
  /** What answers on a port, if anything. */
  probe: (port: number) => Promise<PortProbe | null>;
  /** The unit that runs the server with this pid, as the system says (serverUnit). */
  unitOf: (pid: number) => ServerUnit | null;
  /** Whether `ancestor` is `pid` itself or one of its parents (isAncestor). */
  isAncestor: (ancestor: number, pid: number) => boolean;
  /** Ask the owner at the terminal; only a yes counts. */
  confirm: (question: string) => Promise<boolean>;
  /** How long install waits for the new service to answer, in ms (15 s when not given); tests shorten it. */
  answerWaitMs?: number;
}

export interface InstallOptions {
  port?: number;
  linkUrl?: string;
  /** Take the place of a unit `server install` did not write, keeping what it can of it. */
  adopt?: boolean;
  /** Go ahead when the unit it replaces runs another CLI or another state dir. */
  force?: boolean;
}

/** Where the unit goes; null on a platform with no supported service manager. */
export function unitFile(
  ctx: Pick<ServiceContext, "platform" | "home" | "env">,
): { supervisor: Supervisor; file: string } | null {
  if (ctx.platform === "darwin")
    return {
      supervisor: "launchd",
      file: path.join(ctx.home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`),
    };
  if (ctx.platform === "linux") {
    const config =
      ctx.env.XDG_CONFIG_HOME && path.isAbsolute(ctx.env.XDG_CONFIG_HOME)
        ? ctx.env.XDG_CONFIG_HOME
        : path.join(ctx.home, ".config");
    return { supervisor: "systemd", file: path.join(config, "systemd", "user", SYSTEMD_UNIT) };
  }
  if (ctx.platform === "win32") {
    // The launcher stands for the unit file: CLI commands read its port and state dir from disk,
    // without asking Task Scheduler. Local, not roaming: it names this machine's node.
    const local =
      ctx.env.LOCALAPPDATA && path.isAbsolute(ctx.env.LOCALAPPDATA)
        ? ctx.env.LOCALAPPDATA
        : path.join(ctx.home, "AppData", "Local");
    return { supervisor: "schtasks", file: path.join(local, BIN, LAUNCHER) };
  }
  return null;
}

/** The port CLI commands look for the server on when AUSTERE_AXI_PORT is all there is (serverPort, over ctx.env). */
function defaultPort(env: NodeJS.ProcessEnv): number {
  const p = Number(env.AUSTERE_AXI_PORT);
  return Number.isInteger(p) && p > 0 && p < 65536 ? p : REAL_PORT;
}

/** The install command to run again, quoted for this platform's shell: a link url can hold `&` or `;`. */
function installCommand(o: InstallOptions, platform: NodeJS.Platform): string {
  const words = [
    BIN,
    "server",
    "install",
    ...(o.port ? ["--port", String(o.port)] : []),
    ...(o.linkUrl ? ["--link-url", o.linkUrl] : []),
    ...(o.adopt ? ["--adopt"] : []),
    ...(o.force ? ["--force"] : []),
  ];
  return commandLine(words, platform);
}

/** launchd's name for the agent, in the user's GUI domain. */
function launchdTarget(uid: number | null): string {
  return `gui/${uid ?? 0}/${LAUNCHD_LABEL}`;
}

/** What a failed command said, for an error message. */
function commandOutput(r: RunResult): string {
  return (r.stderr || r.stdout).trim() || "no output";
}

/** Run a service manager command and record it in `ran`. `failure` says what went wrong, or is null. */
function runRecorded(
  ctx: ServiceContext,
  ran: string[],
  cmd: string,
  args: string[],
): { result: RunResult; failure: string | null } {
  const result = ctx.run(cmd, args);
  const line = [cmd, ...args].join(" ");
  ran.push(line);
  const failure =
    result.code === 0
      ? null
      : `\`${line}\` failed${result.code == null ? "" : ` (exit ${result.code})`}: ${commandOutput(result)}`;
  return { result, failure };
}

/** runRecorded, and throw when the command fails. */
function runChecked(ctx: ServiceContext, ran: string[], cmd: string, args: string[]): RunResult {
  const { result, failure } = runRecorded(ctx, ran, cmd, args);
  if (failure) throw new Error(failure);
  return result;
}

/** The drop-in, beside the systemd unit, that holds what it kept of the unit it replaced. */
const KEPT_CONF = "kept.conf";

/** A unit file the new one takes the place of. */
interface Replaced {
  /** Its name: a systemd unit, or the launchd label. */
  name: string;
  file: string;
  text: string;
  ours: boolean;
  settings: UnitSettings;
}

/** A free name beside `file` for its backup: `.bak`, then `.bak.1` and on, none of `taken`. A backup is never overwritten. */
function backupName(file: string, taken: (string | null)[] = []): string {
  for (let i = 0; ; i++) {
    const name = i ? `${file}.bak.${i}` : `${file}.bak`;
    if (!fs.existsSync(name) && !taken.includes(name)) return name;
  }
}

/** A systemd user unit's file, state and main pid, out of one `systemctl --user show`; `answered` is false when systemd said nothing. */
function systemdUnitInfo(
  ctx: ServiceContext,
  unit: string,
): {
  answered: boolean;
  file: string | null;
  enabled: boolean;
  active: boolean;
  state: string;
  sub: string;
  pid: number | null;
} {
  const r = ctx.run("systemctl", [
    "--user",
    "show",
    unit,
    "--property=FragmentPath",
    "--property=UnitFileState",
    "--property=ActiveState",
    "--property=SubState",
    "--property=MainPID",
  ]);
  const prop = (key: string): string =>
    new RegExp(`^${key}=(.*)$`, "m").exec(r.stdout)?.[1]?.trim() ?? "";
  return {
    answered: r.code === 0 && prop("ActiveState") !== "",
    file: prop("FragmentPath") || null,
    enabled: prop("UnitFileState").startsWith("enabled"),
    active: ["active", "activating", "reloading"].includes(prop("ActiveState")),
    state: prop("ActiveState"),
    sub: prop("SubState"),
    pid: positivePid(prop("MainPID")),
  };
}

/** The state dir a unit's settings name (systemd's `%h` read as the home folder), or the default one. */
function unitSettingsStateDir(s: UnitSettings, home: string): string {
  return path.resolve(s.stateDir?.replace(/%h/g, home) ?? path.join(home, ".austere-axi"));
}

/**
 * Why a unit belongs to another hub or another CLI than this one, or null. A service pointed at
 * another state dir serves another hub; a CLI from a checkout would run the owner's service from it.
 * A unit that runs from npx's cache is not another CLI's: npxWarning tells the owner to install for
 * good and run `server install` again.
 */
function otherOwner(
  s: UnitSettings,
  file: string,
  ctx: ServiceContext,
  checkCli: boolean,
): string | null {
  const dir = unitSettingsStateDir(s, ctx.home);
  const mine = path.resolve(ctx.stateDir);
  if (dir !== mine) return `${file} serves the state dir ${dir}, and this CLI uses ${mine}`;
  if (checkCli && s.cli && !npxWarning(s.cli) && path.resolve(s.cli) !== path.resolve(ctx.cli))
    return `${file} runs ${s.cli}, and this CLI is ${ctx.cli}`;
  return null;
}

/** Why the service manager cannot be reached from here, or null when it can. */
function managerUnreachable(ctx: ServiceContext, supervisor: Supervisor): string | null {
  const cmd = supervisor === "systemd" ? "systemctl" : "launchctl";
  const args =
    supervisor === "systemd" ? ["--user", "show-environment"] : ["print", `gui/${ctx.uid}`];
  const r = ctx.run(cmd, args);
  if (r.code === 0) return null;
  return `\`${[cmd, ...args].join(" ")}\` ${r.code == null ? "could not run" : `failed (exit ${r.code})`}: ${commandOutput(r)}`;
}

/** The kept lines as drop-in sections. */
function dropInSections(kept: KeptLine[]): string[] {
  return (["Unit", "Service"] as const).flatMap((section) => {
    const lines = kept.filter((k) => k.section === section).map((k) => k.line);
    return lines.length ? ["", `[${section}]`, ...lines] : [];
  });
}

/** Remove the kept drop-in, and its folder when nothing else is in it. */
function removeDropIn(file: string): void {
  fs.rmSync(file, { force: true });
  try {
    fs.rmdirSync(path.dirname(file));
  } catch {
    // other drop-ins are in it: they stay
  }
}

/**
 * Wait for the service's own server to answer on `port`: the server that answers has to be the
 * unit's main process (or below it, as under npx) on this state dir, not one another unit runs.
 * Returns null when it does, or what answered instead.
 */
async function serviceAnswer(
  ctx: ServiceContext,
  supervisor: Supervisor,
  port: number,
  stateDir: string,
  task: string = USER_TASK,
): Promise<string | null> {
  let seen = "nothing answers";
  // Asking Task Scheduler takes a second: the 15 s are a deadline, not a count of tries.
  const deadline = Date.now() + (ctx.answerWaitMs ?? 15_000);
  for (let i = 0; i < 150 && Date.now() < deadline; i++) {
    const answer = await ctx.probe(port);
    if (answer?.foreign) seen = "something that is not austere-axi answers";
    else if (answer?.pid != null && supervisor === "schtasks") {
      // The task's process is conhost, two parents above the server: ask who runs the server.
      const unit = ctx.unitOf(answer.pid);
      if (
        unit?.supervisor === "schtasks" &&
        unit.unit.toLowerCase() === task.toLowerCase() &&
        answer.stateDir != null &&
        path.resolve(answer.stateDir) === stateDir
      )
        return null;
      seen = `pid ${answer.pid} answers, and ${unit ? `it runs under ${unit.unit}` : `the task ${task} does not run it`}`;
    } else if (answer?.pid != null) {
      const main =
        supervisor === "systemd"
          ? systemdUnitInfo(ctx, SYSTEMD_UNIT).pid
          : positivePid(
              /\bpid = (\d+)/.exec(
                ctx.run("launchctl", ["print", launchdTarget(ctx.uid)]).stdout,
              )?.[1],
            );
      if (
        main != null &&
        ctx.isAncestor(main, answer.pid) &&
        answer.stateDir != null &&
        path.resolve(answer.stateDir) === stateDir
      )
        return null;
      seen = `pid ${answer.pid} answers, and ${main == null ? "the service runs no process" : `the service's process is pid ${main}`}`;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return seen;
}

/**
 * Who holds the state dir's server.lock, and the unit that runs it as the system says: a server
 * from before 0.12 does not say, and one under a hand-written unit is not "a server not started
 * by systemd". Throws when a server no service runs holds it: the service could not start.
 */
async function lockHolder(
  ctx: ServiceContext,
  stateDir: string,
  name: string,
  o: InstallOptions,
  supervisor: Supervisor,
): Promise<{ holder: LockHolder | null; holderUnit: ServerUnit | null }> {
  const holder = await ctx.holder(stateDir);
  const holderUnit = holder
    ? (ctx.unitOf(holder.pid) ??
      (holder.supervised ? { supervisor: holder.supervised, unit: holder.unit ?? name } : null))
    : null;
  if (holder && !holderUnit) {
    const where = holder.port ? `, port ${holder.port}` : "";
    const other = holder.port && holder.port !== defaultPort(ctx.env);
    const stop = !other
      ? `${BIN} stop`
      : ctx.platform === "win32"
        ? `$env:AUSTERE_AXI_PORT=${holder.port}; ${BIN} stop`
        : `AUSTERE_AXI_PORT=${holder.port} ${BIN} stop`;
    // A server that is still starting does not answer `stop` yet: say to wait for it.
    const advice = holder.serving
      ? `run \`${stop}\` first, then \`${installCommand(o, ctx.platform)}\` again`
      : `it is still starting; wait a moment, then run \`${installCommand(o, ctx.platform)}\` again (a server that keeps the lock for good is stopped with \`${stop}\`)`;
    throw new Error(
      `a server not started by ${supervisorName(supervisor)} (pid ${holder.pid}${where}) holds ${path.join(stateDir, "server.lock")}; ${advice}`,
    );
  }
  return { holder, holderUnit };
}

/**
 * The service has to be able to take its port: only the server it replaces may answer there.
 * Anything else would leave the unit restarting in a loop while install said "installed".
 */
async function refuseTakenPort(
  ctx: ServiceContext,
  o: InstallOptions,
  port: number,
  holder: LockHolder | null,
  stateDir: string,
): Promise<void> {
  const onPort = await ctx.probe(port);
  if (onPort && !(holder && !onPort.foreign && onPort.pid === holder.pid)) {
    const whose = onPort.foreign
      ? " that is not an austere-axi server"
      : onPort.stateDir && path.resolve(onPort.stateDir) !== stateDir
        ? ` (an austere-axi server for ${onPort.stateDir})`
        : "";
    throw new Error(
      `something already listens on port ${port}${whose}; the service could not take it. Stop it, or install on another port: \`${installCommand({ ...o, port: port + 1 }, ctx.platform)}\``,
    );
  }
}

/**
 * Write the unit for this machine's service manager and start it, or change nothing. Refuses
 * without a terminal (it configures a command to run), when the service manager does not answer,
 * while a server no service runs holds the state dir, over a unit it did not write unless told to
 * adopt it, and over a unit of another CLI or state dir unless forced. It shows what it will do
 * and asks. A failure on the way puts back what was there. On Windows it registers a scheduled
 * task (installTask); where there is no service manager it returns the steps to do by hand.
 */
export async function installService(
  o: InstallOptions,
  ctx: ServiceContext,
): Promise<Record<string, unknown>> {
  let optionLink: string | undefined;
  if (o.linkUrl) {
    try {
      optionLink = parseLinkUrl(o.linkUrl)?.base;
    } catch (err) {
      throw new Error(`--link-url is not a url: ${o.linkUrl} (${(err as Error).message})`);
    }
  }
  // The service runs from its own working folder (the user's home), so a relative state dir
  // would point it at a different database than the CLI that installed it. Absolute, or nothing:
  // the unit names the state dir whenever it is not the default, so the two always mean the same.
  const stateDir = path.resolve(ctx.stateDir);
  const unitStateDirSetting =
    ctx.env.AUSTERE_AXI_STATE_DIR || stateDir !== path.join(ctx.home, ".austere-axi")
      ? stateDir
      : undefined;
  // The node the unit runs: a link without a version when one leads to this node (stableNode).
  const node = stableNode(ctx.node, ctx.env);
  const specFor = (
    port: number,
    linkUrl: string | undefined,
    env?: [string, string][],
  ): ServiceSpec => ({ node, cli: ctx.cli, port, linkUrl, stateDir: unitStateDirSetting, env });
  const warnings = [npxWarning(ctx.cli), nodeWarning(node, ctx.cli)].filter(
    (w): w is string => w != null,
  );
  const target = unitFile(ctx);
  // The terminal rule comes first on every platform: `server install` configures what runs on
  // this machine, so it is the owner's decision everywhere, Windows included (design note,
  // Security). Where it only prints steps, the refusal is the same.
  if (!ctx.isTTY) {
    throw new Error(
      `server install needs the user at a terminal and changes nothing here. Ask the user to run \`${installCommand(o, ctx.platform)}\` themselves.`,
    );
  }
  if (!target)
    return manualSteps(specFor(o.port ?? defaultPort(ctx.env), optionLink), ctx, warnings);
  if (target.supervisor === "schtasks")
    return installTask(o, ctx, { file: target.file, stateDir, optionLink, specFor, warnings });
  const systemd = target.supervisor === "systemd";
  if (!systemd && ctx.uid == null) throw new Error("no user id to install the launchd agent for");
  // Nothing is written until the service manager answers. A unit it cannot load would stay on
  // disk, and every later command would try to start it (WSL without systemd, a container, `su`).
  const unreachable = managerUnreachable(ctx, target.supervisor);
  if (unreachable) {
    const spec = specFor(o.port ?? defaultPort(ctx.env), optionLink);
    const vars = serverEnv(spec).map(([k, v]) => `${k}=${v}`);
    const by = `\`${commandLine(serverArgs(spec), ctx.platform)}\`${vars.length ? ` with ${commandLine(vars, ctx.platform)}` : ""}`;
    throw new Error(
      systemd
        ? `systemd's user manager does not answer here (${unreachable}); nothing was written. A shell from \`su\` or \`sudo\`, a container, or WSL without systemd has none. Log in as this user (a desktop session or ssh) and run \`${installCommand(o, ctx.platform)}\` again, or have your service manager run ${by} at login.`
        : `launchd's session for user ${ctx.uid} does not answer (${unreachable}); nothing was written. Run \`${installCommand(o, ctx.platform)}\` from a terminal in that user's desktop session, or run ${by} at login some other way.`,
    );
  }
  const name = systemd ? SYSTEMD_UNIT : LAUNCHD_LABEL;
  const settingsOf = systemd ? systemdSettings : launchdSettings;
  const replaced: Replaced[] = [];
  if (fs.existsSync(target.file)) {
    const text = fs.readFileSync(target.file, "utf8");
    replaced.push({
      name,
      file: target.file,
      text,
      ours: text.includes(UNIT_MARKER),
      settings: settingsOf(text),
    });
  }
  const { holder, holderUnit } = await lockHolder(ctx, stateDir, name, o, target.supervisor);
  if (holder && holderUnit && holderUnit.unit !== name) {
    // A unit under another name runs it, one the owner wrote. It is taken over only from the
    // folder the new unit goes in: a unit elsewhere (/etc, a link) is not this command's to move.
    const file = systemd ? systemdUnitInfo(ctx, holderUnit.unit).file : null;
    if (!file || path.dirname(file) !== path.dirname(target.file) || !fs.existsSync(file)) {
      const stop = systemd
        ? `systemctl --user disable --now ${holderUnit.unit}`
        : `launchctl bootout gui/${ctx.uid}/${holderUnit.unit}`;
      throw new Error(
        `the server here (pid ${holder.pid}) runs under ${holderUnit.unit}${file ? ` (${file})` : ""}, which \`${BIN} server install\` did not write and cannot take over from ${path.dirname(target.file)}. Stop and disable it yourself (\`${stop}\`), then run \`${installCommand(o, ctx.platform)}\` again.`,
      );
    }
    const text = fs.readFileSync(file, "utf8");
    replaced.push({
      name: holderUnit.unit,
      file,
      text,
      ours: false,
      settings: systemdSettings(text),
    });
  }
  const foreign = replaced.filter((r) => !r.ours);
  // A unit this command did not write belongs to the owner: it may carry settings (a proxy url,
  // a wait for the network) only they know about. It is replaced only when they say so.
  if (foreign.length && !o.adopt) {
    const r = foreign[0];
    const what =
      r.file === target.file
        ? `there is already a unit at ${r.file} that \`${BIN} server install\` did not write`
        : `the server here (pid ${holder?.pid}) runs under ${r.name} (${r.file}), which \`${BIN} server install\` did not write`;
    const keeps = systemd
      ? "its Environment=, EnvironmentFile=, ExecStartPre=, ExecStartPost=, After=, Wants= and Requires= lines, in a drop-in"
      : "its environment variables";
    throw new Error(
      `${what}. \`${installCommand({ ...o, adopt: true }, ctx.platform)}\` takes its place: it shows what it keeps of it (${keeps}) and asks, then backs it up beside it, stops and disables it, and installs its own.`,
    );
  }
  if (!o.force) {
    for (const r of replaced) {
      const other = otherOwner(r.settings, r.file, ctx, r.ours);
      if (other)
        throw new Error(
          `${other}. Run \`${BIN} server install\` from the CLI and with the state dir the service uses, or add --force to make the service run this CLI on ${stateDir}.`,
        );
    }
  }
  // What the options say, else what the unit it replaces said: a re-install keeps its port and link url.
  const before = (replaced.find((r) => r.ours) ?? replaced[0])?.settings;
  const port = o.port ?? before?.port ?? defaultPort(ctx.env);
  const linkUrl = optionLink ?? before?.linkUrl ?? undefined;
  await refuseTakenPort(ctx, o, port, holder, stateDir);
  // What the new unit keeps of the ones it replaces (an edit to its own unit too): systemd in a
  // drop-in, which a later install leaves alone; launchd in the agent's environment.
  const kept: KeptLine[] = [];
  for (const k of replaced.flatMap((r) => r.settings.kept))
    if (!kept.some((x) => x.section === k.section && x.line === k.line)) kept.push(k);
  const dropIn = path.join(`${target.file}.d`, KEPT_CONF);
  const dropInBefore = systemd && fs.existsSync(dropIn) ? fs.readFileSync(dropIn, "utf8") : null;
  const inDropIn = dropInBefore ? systemdSettings(dropInBefore).kept : [];
  const toKeep = systemd
    ? kept.filter((k) => !inDropIn.some((x) => x.section === k.section && x.line === k.line))
    : kept;
  const keptEnv = systemd
    ? undefined
    : kept.map((k): [string, string] => [
        k.line.slice(0, k.line.indexOf("=")),
        k.line.slice(k.line.indexOf("=") + 1),
      ]);
  const spec = specFor(port, linkUrl, keptEnv);
  const text = systemd ? systemdUnit(spec) : launchdPlist(spec, path.join(stateDir, "server.log"));
  const newLines = new Set(text.split("\n"));
  const dropped = [...new Set(replaced.flatMap((r) => r.settings.other))].filter(
    (l) => !newLines.has(l),
  );
  const backups = new Map(
    replaced.filter((r) => !r.ours || r.text !== text).map((r) => [r.file, backupName(r.file)]),
  );
  const otherDropIns =
    systemd && fs.existsSync(path.dirname(dropIn))
      ? fs.readdirSync(path.dirname(dropIn)).filter((f) => f.endsWith(".conf") && f !== KEPT_CONF)
      : [];

  const was = <T>(now: T, then: T | null | undefined): string =>
    then != null && then !== now ? ` (was ${then})` : "";
  const plan = [
    `${BIN} server install will ${replaced.some((r) => r.file === target.file) ? "replace" : "write"} ${target.file}:`,
    `  ${systemd ? "ExecStart" : "ProgramArguments"}: ${serverArgs(spec).join(" ")}${before?.cli && before.cli !== spec.cli ? ` (was ${before.cli})` : ""}`,
    `  port: ${port}${was(port, before?.port)}`,
    `  state dir: ${stateDir}${was(stateDir, before && unitSettingsStateDir(before, ctx.home))}`,
    `  link url: ${linkUrl ?? "none"}${was(linkUrl ?? "none", before?.linkUrl)}`,
    ...(toKeep.length
      ? [
          `  keeps, ${systemd ? `in ${dropIn}` : "in its environment"}:`,
          ...toKeep.map((k) => `    ${k.line}`),
        ]
      : []),
    ...(dropped.length
      ? ["  does not keep (the backup has them):", ...dropped.map((l) => `    ${l}`)]
      : []),
    ...foreign.map(
      (r) => `  stops and disables ${r.name}, and moves ${r.file} to ${backups.get(r.file)}`,
    ),
    ...replaced
      .filter((r) => r.ours && backups.has(r.file))
      .map((r) => `  backs up the unit it replaces to ${backups.get(r.file)}`),
    ...(otherDropIns.length
      ? [`  drop-ins in ${path.dirname(dropIn)} that still apply: ${otherDropIns.join(", ")}`]
      : []),
  ];
  if (!(await ctx.confirm(`${plan.join("\n")}\nGo ahead?`)))
    return { status: "cancelled", unit: target.file, note: "nothing was changed" };

  const ran: string[] = [];
  const notes: string[] = [];
  // Every file change, undone last to first when a later step fails.
  const undo: (() => void)[] = [];
  const stopped: { name: string; enabled: boolean; active: boolean }[] = [];
  const ownBefore = replaced.find((r) => r.ours && r.file === target.file) ?? null;
  const ownState = systemd && ownBefore ? systemdUnitInfo(ctx, name) : null;
  const loadedBefore =
    !systemd && ctx.run("launchctl", ["print", launchdTarget(ctx.uid)]).code === 0;
  let started = false;
  /** Put back what was there; returns what could not be put back. */
  const rollback = (): string[] => {
    const problems: string[] = [];
    const attempt = (cmd: string, args: string[]): void => {
      const { failure } = runRecorded(ctx, ran, cmd, args);
      if (failure) problems.push(failure);
    };
    if (started && systemd && !ownState?.enabled)
      attempt("systemctl", ["--user", "disable", "--now", SYSTEMD_UNIT]);
    if (started && !systemd)
      runRecorded(ctx, ran, "launchctl", ["bootout", launchdTarget(ctx.uid)]);
    for (const step of undo.reverse()) {
      try {
        step();
      } catch (err) {
        problems.push((err as Error).message);
      }
    }
    if (systemd && (started || stopped.length)) {
      attempt("systemctl", ["--user", "daemon-reload"]);
      // Its own unit was enabled before: it runs again as it was, or stays stopped.
      if (started && ownState?.enabled)
        attempt("systemctl", ["--user", ownState.active ? "restart" : "stop", SYSTEMD_UNIT]);
      for (const s of stopped) {
        if (s.enabled) attempt("systemctl", ["--user", "enable", s.name]);
        if (s.active) attempt("systemctl", ["--user", "start", s.name]);
      }
    }
    if (!systemd && loadedBefore && fs.existsSync(target.file))
      attempt("launchctl", ["bootstrap", `gui/${ctx.uid}`, target.file]);
    return problems;
  };
  try {
    for (const r of foreign) {
      if (systemd) {
        const info = systemdUnitInfo(ctx, r.name);
        runChecked(ctx, ran, "systemctl", ["--user", "disable", "--now", r.name]);
        stopped.push({ name: r.name, enabled: info.enabled, active: info.active });
      } else {
        bootoutAgent(ctx, ran);
      }
      const backup = backups.get(r.file) as string;
      fs.renameSync(r.file, backup);
      undo.push(() => fs.renameSync(backup, r.file));
    }
    const ownBackup = ownBefore && backups.get(ownBefore.file);
    if (ownBackup) {
      fs.copyFileSync(target.file, ownBackup);
      undo.push(() => fs.rmSync(ownBackup, { force: true }));
    }
    if (systemd && toKeep.length) {
      fs.mkdirSync(path.dirname(dropIn), { recursive: true });
      const sources = replaced.filter((r) => r.settings.kept.length).map((r) => r.file);
      const body =
        dropInBefore ??
        `# ${UNIT_MARKER}: what it kept of ${sources.join(", ")}; \`${BIN} server uninstall\` removes it.\n`;
      fs.writeFileSync(dropIn, [body.trimEnd(), ...dropInSections(toKeep), ""].join("\n"), {
        mode: 0o644,
      });
      undo.push(() =>
        dropInBefore == null ? removeDropIn(dropIn) : fs.writeFileSync(dropIn, dropInBefore),
      );
    }
    fs.mkdirSync(path.dirname(target.file), { recursive: true });
    fs.writeFileSync(target.file, text, { mode: 0o644 });
    undo.push(() =>
      ownBefore
        ? fs.writeFileSync(target.file, ownBefore.text)
        : fs.rmSync(target.file, { force: true }),
    );
    if (systemd) {
      runChecked(ctx, ran, "systemctl", ["--user", "daemon-reload"]);
      // A unit that is already running keeps the settings it was started with, so it has to
      // restart to pick up what was just written (a new port, a new state dir).
      const active =
        ctx.run("systemctl", ["--user", "is-active", SYSTEMD_UNIT]).stdout.trim() === "active";
      started = true;
      runChecked(ctx, ran, "systemctl", ["--user", "enable", "--now", SYSTEMD_UNIT]);
      if (active || holderUnit?.unit === name)
        runChecked(ctx, ran, "systemctl", ["--user", "restart", SYSTEMD_UNIT]);
      if (linger(ctx) === false) notes.push(LINGER_OFF);
    } else {
      // Unload an earlier copy (it may not be loaded: ignore the answer), then load this one; RunAtLoad starts it.
      runRecorded(ctx, ran, "launchctl", ["bootout", launchdTarget(ctx.uid)]);
      started = true;
      runChecked(ctx, ran, "launchctl", ["bootstrap", `gui/${ctx.uid}`, target.file]);
    }
    // The service has to answer: a unit that dies at once (a port taken, a bad path) would
    // restart in a loop while install said "installed".
    const seen = await serviceAnswer(ctx, target.supervisor, port, stateDir);
    if (seen) throw new Error(`the service did not answer on port ${port} within 15 s (${seen})`);
  } catch (err) {
    const problems = rollback();
    const why = systemd
      ? `journalctl --user -u ${SYSTEMD_UNIT} -n 50`
      : path.join(stateDir, "server.log");
    const after = problems.length
      ? `Putting back what was there failed too: ${problems.join("; ")}.`
      : `Nothing was changed: ${replaced.length ? "the units it replaced are back" : "the unit it wrote was removed"}.`;
    throw new Error(`${(err as Error).message}. ${after} See why: ${why}`);
  }
  const note = portNote(ctx, port);
  if (note) notes.push(note);
  return {
    status: "installed",
    supervisor: target.supervisor,
    unit: target.file,
    runs: serverArgs(spec).join(" "),
    port,
    link_url: linkUrl,
    kept: toKeep.length ? toKeep.map((k) => k.line) : undefined,
    kept_in: systemd && toKeep.length ? dropIn : undefined,
    stopped: foreign.length ? foreign.map((r) => r.name) : undefined,
    backups: backups.size ? [...backups.values()] : undefined,
    ran,
    warnings: warnings.length ? warnings : undefined,
    notes: notes.length ? notes : undefined,
    next: `${BIN} server status shows it; ${BIN} server restart restarts it (after upgrading ${BIN}, too); ${BIN} server uninstall removes it.`,
  };
}

/** What install says when the service listens on a port CLI commands would not look on first. */
function portNote(ctx: ServiceContext, port: number): string | null {
  if (port === defaultPort(ctx.env)) return null;
  return ctx.env.AUSTERE_AXI_PORT
    ? `It listens on port ${port}, and AUSTERE_AXI_PORT=${ctx.env.AUSTERE_AXI_PORT} sends CLI commands to another one: set it to ${port}, or unset it.`
    : `It listens on port ${port}. CLI commands on this state dir find it there: the server's server.lock names its port, and the unit does while it is stopped.`;
}

/** Any platform without systemd, launchd or Task Scheduler: what to do by hand. Changes nothing. */
function manualSteps(
  spec: ServiceSpec,
  ctx: ServiceContext,
  warnings: string[],
): Record<string, unknown> {
  return {
    status: "manual",
    platform: ctx.platform,
    steps: [
      `Run \`${commandLine(serverArgs(spec), ctx.platform)}\` at login with your service manager${spec.linkUrl ? `, with ${commandLine([`AUSTERE_AXI_LINK_URL=${spec.linkUrl}`], ctx.platform)}` : ""}.`,
    ],
    warnings: warnings.length ? warnings : undefined,
    note: `${BIN} installs a service on Linux (systemd), macOS (launchd) and Windows (Task Scheduler) only. Started this way the server is not supervised: a newer CLI replaces it, and keeps --persist.`,
  };
}

/** The name a saved task definition is backed up under (`.bak`, then `.bak.1`), beside the launcher. */
const TASK_XML = "austere-axi-task.xml";

/** Write a task's XML where schtasks reads it: UTF-16 with a byte order mark, as its declaration says. */
function writeTaskXml(file: string, text: string, flag = "w"): void {
  fs.writeFileSync(file, `\ufeff${text}`, { encoding: "utf16le", flag });
}

/** Replace `file` with `text` whole or not at all: written beside it, then renamed over it. */
function replaceFile(file: string, text: string): void {
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { flag: "wx" });
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // the write failed already; that is the error to report
    }
    throw err;
  }
}

/**
 * Hand `xml` to `schtasks /Create /XML` for `task`, from a file of its own beside the launcher
 * (`austere-axi-task-<random>.xml`) that only this call creates and removes. Returns why Task
 * Scheduler refused it, or null; a file that could not be removed goes to `leftovers`: what Task
 * Scheduler did is what counts.
 */
function registerTask(
  ctx: ServiceContext,
  ran: string[],
  leftovers: string[],
  dir: string,
  task: string,
  xml: string,
): string | null {
  const file = path.join(dir, `austere-axi-task-${randomBytes(6).toString("hex")}.xml`);
  try {
    writeTaskXml(file, xml, "wx");
  } catch (err) {
    // A file already there is not this call's: it stays.
    if ((err as NodeJS.ErrnoException).code !== "EEXIST")
      try {
        fs.rmSync(file, { force: true });
      } catch {
        // the write failed already; that is the error to report
      }
    throw err;
  }
  const { failure } = runRecorded(ctx, ran, "schtasks", [
    "/Create",
    "/TN",
    task,
    "/XML",
    file,
    "/F",
  ]);
  try {
    fs.rmSync(file, { force: true });
  } catch (err) {
    leftovers.push(`${file} could not be removed (${(err as Error).message}); delete it`);
  }
  return failure;
}

/** Ask Task Scheduler about the task at `task`, or this user's own and the legacy one; `error` says why it could not be asked. */
function queryTask(
  ctx: Pick<ServiceContext, "run">,
  task?: string,
): { info: TaskInfo; error?: undefined } | { info?: undefined; error: string } {
  const r = ctx.run("powershell.exe", powershellArgs(taskInfoScript(task)));
  const info = r.code === 0 ? parseTaskInfo(r.stdout) : null;
  if (info) return { info };
  return {
    error:
      r.code == null
        ? `powershell.exe could not run: ${commandOutput(r)}`
        : `asking it through powershell.exe ${r.code === 0 ? "gave no answer" : `failed (exit ${r.code})`}: ${commandOutput(r)}`,
  };
}

/**
 * End the task's processes, then the task. Task Scheduler's End stops only the process it
 * started (conhost); the launcher and the server below it would keep running and keep the port.
 * The processes are those of `known`, the task as the caller just asked for it, or else of the
 * task asked about now (a Task Scheduler that does not answer is an error, never "nothing
 * runs"), and each is ended only while it is still that process, with what runs below it then
 * (endProcesses): a pid the task's process left behind, or a parent link a reused pid left, ends
 * nothing else. When one cannot be ended, they are looked for again: one that already exited is
 * fine, one that still runs is an error that names it and says how to end it, and nothing is to
 * be removed or started after it. Returns whether the task ran an instance that it ended.
 *
 * `definition`, when given, is the task's XML as the owner was shown it (null: no task): a task
 * asked about now whose definition is another is not stopped, and that is an error.
 *
 * What a stop could not end is kept beside the launcher (STOPPING), with the task it belongs to:
 * once /End has ended conhost, the task says it runs nothing, but the server it started may run
 * on. The next stop of that task ends those too (the same pid started at the same time, never a
 * reused pid) before it says it stopped; a stop of another task leaves them alone. A process
 * whose start time is not known is named, never kept: a later stop could not tell it from
 * another process with its pid.
 */
/**
 * The scheduled task `task` as Task Scheduler has it now (its XML, null when it is not
 * registered), which must still be `definition`, what the owner was shown; else it throws.
 */
function checkDefinition(ctx: ServiceContext, task: string, definition: string | null): TaskState {
  const asked = queryTask(ctx, task);
  if (!asked.info)
    throw new Error(
      `whether the scheduled task ${task} still runs could not be checked: Task Scheduler does not answer here (${asked.error})`,
    );
  const now = asked.info.found ? (asked.info.xml ?? "") : null;
  if (now !== definition)
    throw new Error(
      `the scheduled task ${task} ${definition == null ? "was registered" : now == null ? "was removed" : "was changed"} while you were asked, so it is not what you said yes to. Run \`${BIN} server install\` again to see what it does now`,
    );
  return asked.info;
}

function stopTask(
  ctx: ServiceContext,
  ran: string[],
  task: string,
  known?: Pick<TaskState, "pids" | "tree">,
  definition?: string | null,
): boolean {
  let t = known;
  if (!t) {
    if (definition !== undefined) t = checkDefinition(ctx, task, definition);
    else {
      const asked = queryTask(ctx, task);
      if (!asked.info)
        throw new Error(
          `whether the scheduled task ${task} still runs could not be checked: Task Scheduler does not answer here (${asked.error})`,
        );
      t = asked.info;
    }
  }
  const file = stoppingFile(ctx);
  const records = file ? readStopping(file) : [];
  const ofTask = (r: Pending): boolean => r.task.toLowerCase() === task.toLowerCase();
  const others = records.filter((r) => !ofTask(r));
  const left: TaskProcess[] = records
    .filter(ofTask)
    .map(({ pid, name, started }) => ({ pid, name, started }));
  if (!t.pids.length && !left.length) return false;
  // What the task runs now first: of two records of one pid, the earlier one has exited.
  const procs = [...t.tree, ...left].filter(
    (p, i, all) => all.findIndex((q) => q.pid === p.pid) === i,
  );
  const { refused, targets } = endProcesses(ctx, ran, procs);
  // What it set out to end includes what it found below them since the task was asked about (a
  // server the launcher started meanwhile): those are checked and kept too. Of one pid, what it
  // found now (its start time known) counts.
  const watched = [...targets, ...procs].filter(
    (p, i, all) => all.findIndex((q) => q.pid === p.pid) === i,
  );
  // A task whose process has ended says it is not running: that is fine.
  if (t.pids.length) runRecorded(ctx, ran, "schtasks", ["/End", "/TN", task]);
  const forget = (): boolean => {
    try {
      if (file && left.length) writeStopping(file, others);
    } catch {
      // what stays is checked by pid and start time: a later stop ends nothing else
    }
    return t.pids.length > 0;
  };
  if (!refused.length) return forget();
  const still = liveProcesses(ctx, watched);
  if (still && !still.length) return forget();
  // Kept with their start times and their task, so the next stop of it knows them, and only them.
  if (file) {
    const keep = watched.filter(
      (p) => p.started > 0 && (!still || still.some((s) => s.pid === p.pid)),
    );
    try {
      writeStopping(file, [...others, ...keep.map((p) => ({ ...p, task }))]);
    } catch {
      // the error below still names them
    }
  }
  const named = (still ?? watched).map((p) => `pid ${p.pid}${p.name ? ` (${p.name})` : ""}`);
  const end = `\`taskkill /F ${(still ?? watched).map((p) => `/PID ${p.pid}`).join(" ")}\``;
  throw new Error(
    still
      ? `the scheduled task ${task} did not stop: ${named.join(", ")} still ${still.length > 1 ? "run" : "runs"} (${refused.join("; ")}). End ${still.length > 1 ? "them" : "it"} with ${end} or in Task Manager, then try again`
      : `the scheduled task ${task} may not have stopped: ${refused.join("; ")}, and whether ${named.join(", ")} still run could not be checked. End what still runs with ${end} or in Task Manager, then try again`,
  );
}

/** A process a stop could not end, and the task whose stop it was. */
interface Pending extends TaskProcess {
  task: string;
}

/** Where a stop keeps the processes it could not end: beside the launcher. */
function stoppingFile(ctx: Pick<ServiceContext, "platform" | "home" | "env">): string | null {
  const launcher = unitFile({ platform: ctx.platform, home: ctx.home, env: ctx.env })?.file;
  return launcher ? path.join(path.dirname(launcher), STOPPING) : null;
}

function readStopping(file: string): Pending[] {
  let o: unknown;
  try {
    o = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  return listOf(o).flatMap((x): Pending[] => {
    const task = x && typeof x === "object" ? (x as { task?: unknown }).task : null;
    const [p] = processesOf([x]);
    // One with no start time (an earlier version kept those) could be any process with its pid.
    return typeof task === "string" && task && p && p.started > 0 ? [{ ...p, task }] : [];
  });
}

/** Keep `records`; none left removes the file. */
function writeStopping(file: string, records: Pending[]): void {
  if (!records.length) return fs.rmSync(file, { force: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(records) + "\n");
}

/**
 * What the launcher last said it was doing (`running`, `waiting`, `gave up`, `stopped`), or null.
 * `running`: the processes of the task's instance that runs now. Then only that instance's
 * launcher counts: the record's pid is one of them and was written after that process started
 * (an earlier launcher with the same pid wrote before it). A record of an earlier instance says
 * nothing about this one: null.
 */
function launcherState(launcher: string, running?: TaskProcess[]): string | null {
  let o: unknown;
  try {
    o = JSON.parse(fs.readFileSync(path.join(path.dirname(launcher), LAUNCHER_STATE), "utf8"));
  } catch {
    return null;
  }
  if (!o || typeof o !== "object") return null;
  const { state, pid, at } = o as { state?: unknown; pid?: unknown; at?: unknown };
  if (typeof state !== "string") return null;
  // `at` is the launcher's Date.now() (ms since 1970); `started` counts ms since 1601 (FILETIME).
  if (
    running &&
    !running.some(
      (p) => p.pid === pid && typeof at === "number" && at + FILETIME_UNIX_EPOCH_MS >= p.started,
    )
  )
    return null;
  return state;
}

/**
 * A task in `server status`'s words: Task Scheduler's state (4 running, 2 queued, 1 disabled,
 * 3 ready), and the launcher's, since conhost exits 0 whatever the server does: a launcher that
 * waits to start the server again, or gave up, is failing to start.
 */
export function taskState(state: number | undefined, launcher: string | null): ServiceState {
  if (state === 4) return launcher === "waiting" ? "failing to start" : "running";
  if (state === 2) return "starting";
  return launcher === "gave up" ? "failing to start" : "stopped";
}

/** What installTask gets from installService: the launcher's path and what every platform works out first. */
interface TaskInstall {
  file: string;
  stateDir: string;
  optionLink: string | undefined;
  specFor: (port: number, linkUrl: string | undefined, env?: [string, string][]) => ServiceSpec;
  warnings: string[];
}

/** A scheduled task `server install` finds before it registers its own. */
interface OldTask {
  path: string;
  xml: string;
  ours: boolean;
  /** Where its definition is saved, for one it did not write. */
  backup: string | null;
}

/**
 * Windows: write the launcher and register the scheduled task that runs it (this user's own,
 * taskPath), then start it, or change nothing. The same refusals as the other platforms: Task
 * Scheduler has to answer, no server the task does not run may hold the state dir, a task it did
 * not write is replaced only with --adopt (its definition is saved beside the launcher), one of
 * another CLI or state dir only with --force. The legacy `\austere-axi`, when it runs as this
 * user, is one it replaces too: ended, and removed once the new task's server answers. A failure
 * on the way puts back what was there.
 */
async function installTask(
  o: InstallOptions,
  ctx: ServiceContext,
  { file, stateDir, optionLink, specFor, warnings }: TaskInstall,
): Promise<Record<string, unknown>> {
  const asked = queryTask(ctx);
  if (!asked.info) {
    const spec = specFor(o.port ?? defaultPort(ctx.env), optionLink);
    const vars = serverEnv(spec).map(([k, v]) => `${k}=${v}`);
    throw new Error(
      `Task Scheduler does not answer here (${asked.error}); nothing was written. Run \`${installCommand(o, ctx.platform)}\` from a terminal in your own desktop session, or run \`${commandLine(serverArgs(spec), "win32")}\`${vars.length ? ` with ${vars.join(", ")}` : ""} at logon some other way.`,
    );
  }
  const info = asked.info;
  const task = info.path;
  const dir = path.dirname(file);
  const launcherBefore = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  const launcherOurs = launcherBefore == null || launcherBefore.includes(UNIT_MARKER);
  // Another user's `\austere-axi` (when this user may see it at all) is theirs, not in the way.
  const old = (t: TaskState | undefined, at: string): OldTask | null =>
    t?.found && (at === task || taskIsUsers(t.xml ?? "", info.user, ctx.env))
      ? {
          path: at,
          xml: t.xml ?? "",
          ours: (t.xml ?? "").includes(UNIT_MARKER),
          backup: null,
        }
      : null;
  const taskBefore = old(info, task);
  const legacyBefore = old(info.legacy, LEGACY_TASK_PATH);
  const olds = [taskBefore, legacyBefore].filter((t): t is OldTask => t != null);
  const { holder, holderUnit } = await lockHolder(ctx, stateDir, task, o, "schtasks");
  if (
    holder &&
    holderUnit &&
    ![task, ...olds.map((t) => t.path)].some(
      (p) => p.toLowerCase() === holderUnit.unit.toLowerCase(),
    )
  ) {
    throw new Error(
      `the server here (pid ${holder.pid}) runs under the scheduled task ${holderUnit.unit}, which \`${BIN} server install\` did not write and does not take over. End and disable it yourself (\`${commandLine(["schtasks", "/End", "/TN", holderUnit.unit], "win32")}\`, \`${commandLine(["schtasks", "/Change", "/TN", holderUnit.unit, "/DISABLE"], "win32")}\`, and \`${BIN} stop\` if the server still runs), then run \`${installCommand(o, ctx.platform)}\` again.`,
    );
  }
  // A task (or a file at the launcher's path) this command did not write is the owner's: it is
  // replaced only when they say so.
  const foreign = olds.filter((t) => !t.ours);
  if ((foreign.length || !launcherOurs) && !o.adopt) {
    const what = foreign.length
      ? `there is already a scheduled task ${foreign[0].path} that \`${BIN} server install\` did not write (it runs ${commandLine(taskCommand(foreign[0].xml), "win32") || "nothing it can read"})`
      : `there is already a file at ${file} that \`${BIN} server install\` did not write`;
    throw new Error(
      `${what}. \`${installCommand({ ...o, adopt: true }, ctx.platform)}\` takes its place: it shows what it keeps of it (its port) and asks, then saves it beside the launcher, ends it, and installs its own.`,
    );
  }
  const own = launcherBefore != null && launcherOurs ? launcherSettings(launcherBefore) : null;
  const adopted = foreign.length ? taskSettings(foreign[0].xml) : null;
  if (!o.force) {
    const other =
      (own && otherOwner(own, file, ctx, true)) ??
      (adopted && otherOwner(adopted, foreign[0].path, ctx, false));
    if (other)
      throw new Error(
        `${other}. Run \`${BIN} server install\` from the CLI and with the state dir the service uses, or add --force to make the service run this CLI on ${stateDir}.`,
      );
  }
  // What the options say, else what it replaces said: a re-install keeps its port and link url.
  const before = own ?? adopted;
  const port = o.port ?? before?.port ?? defaultPort(ctx.env);
  const linkUrl = optionLink ?? before?.linkUrl ?? undefined;
  await refuseTakenPort(ctx, o, port, holder, stateDir);
  // The variables the owner added to the launcher stay in it.
  const kept = own?.kept ?? [];
  const spec = specFor(
    port,
    linkUrl,
    kept.map((k): [string, string] => [
      k.line.slice(0, k.line.indexOf("=")),
      k.line.slice(k.line.indexOf("=") + 1),
    ]),
  );
  const log = path.join(stateDir, "server.log");
  const text = windowsLauncher(spec, log, path.join(dir, LAUNCHER_STATE));
  const user = info.user || [ctx.env.USERDOMAIN, ctx.env.USERNAME].filter(Boolean).join("\\");
  if (!user) throw new Error("no user to register the scheduled task for; nothing was written");
  const definition = taskXml({
    task,
    conhost: systemProgram("conhost.exe", ctx.env),
    node: spec.node,
    launcher: file,
    home: ctx.home,
    user,
  });
  const launcherBackup =
    launcherBefore != null && launcherBefore !== text ? backupName(file) : null;
  for (const t of foreign)
    t.backup = backupName(path.join(dir, TASK_XML), [
      launcherBackup,
      ...foreign.map((f) => f.backup),
    ]);

  const was = <T>(now: T, then: T | null | undefined): string =>
    then != null && then !== now ? ` (was ${then})` : "";
  const plan = [
    `${BIN} server install will ${launcherBefore == null ? "write" : "replace"} ${file} and ${taskBefore ? "replace" : "register"} the scheduled task ${task}, which runs it at logon with no window:`,
    `  runs: ${commandLine(serverArgs(spec), "win32")}${before?.cli && before.cli !== spec.cli ? ` (was ${before.cli})` : ""}`,
    `  port: ${port}${was(port, before?.port)}`,
    `  state dir: ${stateDir}${was(stateDir, before && unitSettingsStateDir(before, ctx.home))}`,
    `  link url: ${linkUrl ?? "none"}${was(linkUrl ?? "none", before?.linkUrl)}`,
    ...(kept.length ? ["  keeps, in its environment:", ...kept.map((k) => `    ${k.line}`)] : []),
    ...foreign.map(
      (t) =>
        `  ends ${t.path} and saves its definition to ${t.backup}${t.path === task ? "" : ", then removes it"}`,
    ),
    ...(legacyBefore?.ours
      ? [
          `  ends and removes ${LEGACY_TASK_PATH}, which an earlier \`${BIN} server install\` registered`,
        ]
      : []),
    ...(launcherBackup ? [`  backs up the launcher it replaces to ${launcherBackup}`] : []),
  ];
  if (!(await ctx.confirm(`${plan.join("\n")}\nGo ahead?`)))
    return { status: "cancelled", unit: file, note: "nothing was changed" };

  const ran: string[] = [];
  const undo: (() => void)[] = [];
  /** What could not be cleaned up and did no harm: said, not a failure. */
  const leftovers: string[] = [];
  const stopped: OldTask[] = [];
  let registered = false;
  let started = false;
  const register = (xml: string): string | null =>
    registerTask(ctx, ran, leftovers, dir, task, xml);
  /** Put back what was there; returns what could not be put back. */
  const rollback = (): string[] => {
    const problems: string[] = [];
    const attempt = (args: string[]): void => {
      const { failure } = runRecorded(ctx, ran, "schtasks", args);
      if (failure) problems.push(failure);
    };
    if (started) {
      try {
        stopTask(ctx, ran, task);
      } catch (err) {
        // Its server may run on: replacing the task or the launcher under it would leave a server
        // nothing knows about. Everything stays as it is now, for the owner to end it first.
        problems.push(
          `${(err as Error).message}. Nothing else was put back while it runs: end it, then run \`server install\` or \`server uninstall\` again`,
        );
        return problems;
      }
    }
    if (registered && !taskBefore) attempt(["/Delete", "/TN", task, "/F"]);
    if (registered && taskBefore) {
      try {
        const failure = register(taskBefore.xml);
        if (failure) problems.push(failure);
      } catch (err) {
        problems.push((err as Error).message);
      }
    }
    // The saved definition of the owner's task stays when their task could not be put back. One
    // that cannot be removed is said, and the rest is still put back.
    if (!problems.length)
      for (const t of foreign) {
        if (!t.backup) continue;
        try {
          fs.rmSync(t.backup, { force: true });
        } catch (err) {
          leftovers.push(`${t.backup} could not be removed (${(err as Error).message}); delete it`);
        }
      }
    for (const step of undo.reverse()) {
      try {
        step();
      } catch (err) {
        problems.push((err as Error).message);
      }
    }
    // The tasks it ended run again as they were.
    for (const t of stopped) attempt(["/Run", "/TN", t.path]);
    return problems;
  };
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      undo.push(() => {
        if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
      });
    }
    for (const t of foreign) if (t.backup) writeTaskXml(t.backup, t.xml);
    /** Whether the launcher at `file` is the one that was there: its backup goes only then. */
    let launcherIntact = true;
    if (launcherBackup) {
      fs.copyFileSync(file, launcherBackup);
      undo.push(() => {
        if (!launcherIntact)
          throw new Error(
            `the launcher it replaced is saved at ${launcherBackup}: copy it back to ${file}`,
          );
        fs.rmSync(launcherBackup, { force: true });
      });
    }
    // What the tasks run now goes first: it would keep the port, and run the launcher being
    // replaced. Each is asked about again (one may have started while the owner was asked), and
    // what an earlier stop of it could not end goes too, even when it runs nothing now. Only a
    // task whose running instance this ended is started again on a rollback. A task whose
    // definition changed while the owner was asked, or one registered since at the task's path,
    // is not what they said yes to: nothing goes ahead.
    // Every task and the launcher are checked before the first stop, so a change found later
    // stops nothing; each task is asked about again as it is stopped, for what it runs then.
    for (const t of olds) checkDefinition(ctx, t.path, t.xml);
    if (!taskBefore) checkDefinition(ctx, task, null);
    const launcherNow = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
    if (launcherNow !== launcherBefore)
      throw new Error(
        `${file} was ${launcherBefore == null ? "written" : launcherNow == null ? "removed" : "changed"} while you were asked, so it is not what you said yes to. Run \`${BIN} server install\` again to see what it does now`,
      );
    for (const t of olds) if (stopTask(ctx, ran, t.path, undefined, t.xml)) stopped.push(t);
    if (!taskBefore) stopTask(ctx, ran, task, undefined, null);
    // Whole or not at all: a write that fails half way leaves the launcher that was there.
    replaceFile(file, text);
    launcherIntact = false;
    undo.push(() => {
      if (launcherBefore == null) fs.rmSync(file, { force: true });
      else replaceFile(file, launcherBefore);
      launcherIntact = true;
    });
    const failure = register(definition);
    if (failure) throw new Error(failure);
    registered = true;
    started = true;
    // A CLI that needed a server may have started the task since it was stopped above: that
    // instance runs what the launcher said then, and /Run would leave it be (one instance at a
    // time). It is stopped, so that the server the answer comes from is the new launcher's.
    stopTask(ctx, ran, task);
    runChecked(ctx, ran, "schtasks", ["/Run", "/TN", task]);
    // The service has to answer: a server that dies at once (a port taken, a bad path) would
    // restart in a loop while install said "installed".
    const seen = await serviceAnswer(ctx, "schtasks", port, stateDir, task);
    if (seen) throw new Error(`the service did not answer on port ${port} within 15 s (${seen})`);
    // Last, so that nothing after it can fail: the legacy task would start a second server at logon.
    if (legacyBefore) runChecked(ctx, ran, "schtasks", ["/Delete", "/TN", LEGACY_TASK_PATH, "/F"]);
  } catch (err) {
    const problems = rollback();
    const after = problems.length
      ? `Putting back what was there failed too: ${problems.join("; ")}.`
      : `Nothing was changed: ${!registered ? "no task was registered" : taskBefore ? "the task it replaced is back" : "the task it registered was removed"}.`;
    const left = leftovers.length ? ` ${leftovers.join("; ")}.` : "";
    throw new Error(`${(err as Error).message}. ${after}${left} See why: ${log}`);
  }
  const notes = [portNote(ctx, port), ...leftovers].filter((n): n is string => n != null);
  const backups = [launcherBackup, ...foreign.map((t) => t.backup)].filter(
    (b): b is string => b != null,
  );
  return {
    status: "installed",
    supervisor: "schtasks",
    unit: file,
    task,
    runs: commandLine(serverArgs(spec), "win32"),
    port,
    link_url: linkUrl,
    kept: kept.length ? kept.map((k) => k.line) : undefined,
    stopped: foreign.length ? foreign.map((t) => t.path) : undefined,
    removed: legacyBefore ? [LEGACY_TASK_PATH] : undefined,
    backups: backups.length ? backups : undefined,
    ran,
    warnings: warnings.length ? warnings : undefined,
    notes: notes.length ? notes : undefined,
    next: `${BIN} server status shows it; ${BIN} server restart restarts it (after upgrading ${BIN}, too); ${BIN} server uninstall removes it.`,
  };
}

/**
 * Windows: end the task's processes, delete the task and remove the launcher, and the legacy
 * `\austere-axi` an earlier `server install` registered. A task or a launcher it did not write is
 * left alone; one of another CLI or state dir only goes with --force. Nothing goes while a process
 * the task ran still runs: the server would keep running with no task behind it.
 */
function uninstallTask(ctx: ServiceContext, file: string, force: boolean): Record<string, unknown> {
  const asked = queryTask(ctx);
  const info = asked.info;
  const launcher = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  const task = info?.path ?? USER_TASK;
  const taskOurs = !!info?.found && (info.xml ?? "").includes(UNIT_MARKER);
  const legacy =
    info?.legacy?.found && taskIsUsers(info.legacy.xml ?? "", info.user, ctx.env)
      ? info.legacy
      : null;
  const legacyOurs = !!legacy && (legacy.xml ?? "").includes(UNIT_MARKER);
  if (launcher != null && !launcher.includes(UNIT_MARKER))
    return {
      status: "not installed",
      unit: file,
      note: `that file was not written by \`${BIN} server install\`; it was left alone`,
    };
  if (launcher == null && !taskOurs && !legacyOurs) {
    const theirs = info?.found ? task : legacy ? LEGACY_TASK_PATH : null;
    return theirs
      ? {
          status: "not installed",
          unit: file,
          task: theirs,
          note: `the scheduled task ${theirs} was not written by \`${BIN} server install\`; it was left alone`,
        }
      : { status: "not installed", unit: file };
  }
  // Taking a service away is the owner's decision, like setting one up (design note, Security).
  if (!ctx.isTTY) {
    throw new Error(
      `server uninstall needs the user at a terminal: it stops a service and removes its unit. Ask the user to run \`${BIN} server uninstall\` themselves.`,
    );
  }
  if (!force && launcher != null) {
    const other = otherOwner(launcherSettings(launcher), file, ctx, true);
    if (other)
      throw new Error(
        `${other}. Run \`${BIN} server uninstall\` from the CLI and with the state dir the service uses, or add --force to remove it anyway.`,
      );
  }
  // No answer: whether the task still runs the server is not known, and the launcher is how the
  // CLI finds that server. Nothing goes.
  if (!info)
    throw new Error(
      `Task Scheduler does not answer here (${asked.error}); nothing was removed: whether the task ${USER_TASK} still runs the server could not be checked. Run \`${BIN} server uninstall\` again from a terminal in your own desktop session, or remove it yourself: \`${BIN} stop\`, \`${commandLine(["schtasks", "/Delete", "/TN", USER_TASK, "/F"], "win32")}\` (\`whoami /user\` shows your SID), then delete ${file}.`,
    );
  // A task it did not write (its description edited, say) that still runs the launcher stays, and
  // so does the launcher: without it the task would start nothing at logon.
  const theirs = [
    info.found && !taskOurs ? { path: task, xml: info.xml ?? "" } : null,
    legacy && !legacyOurs ? { path: LEGACY_TASK_PATH, xml: legacy.xml ?? "" } : null,
  ].find((t) => t != null && launcher != null && taskRunsLauncher(t.xml, file, true));
  if (theirs)
    throw new Error(
      `the scheduled task ${theirs.path} runs ${file}, but \`${BIN} server install\` did not write it; nothing was removed. End and delete that task yourself (\`${commandLine(["schtasks", "/End", "/TN", theirs.path], "win32")}\`, \`${BIN} stop\` if the server still runs, \`${commandLine(["schtasks", "/Delete", "/TN", theirs.path, "/F"], "win32")}\`), or let \`${BIN} server install --adopt\` take it over, then run \`${BIN} server uninstall\` again.`,
    );
  const ran: string[] = [];
  const problems: string[] = [];
  const ours = [
    taskOurs ? { path: task, state: info } : null,
    legacyOurs && legacy ? { path: LEGACY_TASK_PATH, state: legacy } : null,
  ].filter((t): t is { path: string; state: TaskState } => t != null);
  try {
    for (const t of ours) stopTask(ctx, ran, t.path, t.state);
  } catch (err) {
    throw new Error(
      `${(err as Error).message}. Nothing was removed: the task and ${file} are still there; run \`${BIN} server uninstall\` again once it has stopped.`,
    );
  }
  for (const t of ours) {
    const { failure } = runRecorded(ctx, ran, "schtasks", ["/Delete", "/TN", t.path, "/F"]);
    if (failure) problems.push(failure);
  }
  fs.rmSync(file, { force: true });
  fs.rmSync(path.join(path.dirname(file), LAUNCHER_STATE), { force: true });
  try {
    fs.rmdirSync(path.dirname(file));
  } catch {
    // other files are in it (a backup): they stay
  }
  return {
    status: problems.length ? "removed with errors" : "uninstalled",
    supervisor: "schtasks",
    unit: file,
    task: taskOurs ? task : undefined,
    removed: legacyOurs ? [LEGACY_TASK_PATH] : undefined,
    ran,
    problems: problems.length ? problems : undefined,
  };
}

/**
 * Unload the launchd agent. An agent that is not loaded is fine; any other failure is not:
 * the file must not go while the agent is still loaded, or the server keeps running with no
 * unit behind it.
 */
function bootoutAgent(ctx: ServiceContext, ran: string[]): void {
  const { result, failure } = runRecorded(ctx, ran, "launchctl", [
    "bootout",
    launchdTarget(ctx.uid),
  ]);
  if (failure && !/Could not find service|No such process|not loaded/i.test(result.stderr))
    throw new Error(failure);
}

/**
 * Stop the service and remove its unit, and the drop-in install wrote beside it. Refuses a unit
 * that runs another CLI or another state dir unless forced: a checkout must not take the owner's
 * service away.
 */
export function uninstallService(
  ctx: ServiceContext,
  { force = false }: { force?: boolean } = {},
): Record<string, unknown> {
  const target = unitFile(ctx);
  if (!target) {
    return {
      status: "manual",
      platform: ctx.platform,
      steps: ["Remove the entry you added to your service manager."],
    };
  }
  if (target.supervisor === "schtasks") return uninstallTask(ctx, target.file, force);
  if (!fs.existsSync(target.file)) return { status: "not installed", unit: target.file };
  if (!isOurUnit(target.file)) {
    // A unit the owner wrote is theirs: it may carry settings only they know about.
    return {
      status: "not installed",
      unit: target.file,
      note: `that unit was not written by \`${BIN} server install\`; it was left alone`,
    };
  }
  // Taking a service away is the owner's decision, like setting one up (design note, Security).
  if (!ctx.isTTY) {
    throw new Error(
      `server uninstall needs the user at a terminal: it stops a service and removes its unit. Ask the user to run \`${BIN} server uninstall\` themselves.`,
    );
  }
  const systemd = target.supervisor === "systemd";
  if (!force) {
    const text = fs.readFileSync(target.file, "utf8");
    const other = otherOwner(
      systemd ? systemdSettings(text) : launchdSettings(text),
      target.file,
      ctx,
      true,
    );
    if (other)
      throw new Error(
        `${other}. Run \`${BIN} server uninstall\` from the CLI and with the state dir the service uses, or add --force to remove it anyway.`,
      );
  }
  const ran: string[] = [];
  const problems: string[] = [];
  const dropIn = path.join(`${target.file}.d`, KEPT_CONF);
  const ownDropIn = systemd && isOurUnit(dropIn);
  if (systemd) {
    // The unit goes either way: a service manager that fails must not leave a file that
    // starts the server again at the next login.
    const disable = runRecorded(ctx, ran, "systemctl", [
      "--user",
      "disable",
      "--now",
      SYSTEMD_UNIT,
    ]).failure;
    fs.rmSync(target.file, { force: true });
    if (ownDropIn) removeDropIn(dropIn);
    const reload = runRecorded(ctx, ran, "systemctl", ["--user", "daemon-reload"]).failure;
    problems.push(...[disable, reload].filter((p): p is string => p != null));
  } else {
    // The agent has to be gone before the file goes, or the server keeps running with no unit.
    bootoutAgent(ctx, ran);
    fs.rmSync(target.file, { force: true });
  }
  return {
    status: problems.length ? "removed with errors" : "uninstalled",
    supervisor: target.supervisor,
    unit: target.file,
    drop_in: ownDropIn ? dropIn : undefined,
    ran,
    problems: problems.length ? problems : undefined,
  };
}

/** The running server, as status reports it (client.ts ServerHealth, narrowed). */
export interface RunningServer {
  version: string;
  pid: number;
  port: number;
  /** The supervisor that runs it: what the server says, or what serverUnit found. */
  supervised?: Supervisor;
  /** The unit's name, when serverUnit found it. */
  unit?: string;
}

/** This machine, as the service commands see it. `confirm` asks the owner; without it, install asks and hears no. */
export function serviceContext(
  probe: (port: number) => Promise<PortProbe | null>,
  confirm: (question: string) => Promise<boolean> = async () => false,
): ServiceContext {
  return {
    platform: process.platform,
    home: os.homedir(),
    env: process.env,
    run: runCommand,
    isTTY: !!process.stdin.isTTY,
    node: process.execPath,
    cli: CLI_ENTRY,
    stateDir: stateDir(),
    uid: process.getuid?.() ?? null,
    holder: stateDirHolder,
    probe,
    unitOf: (pid) => serverUnit(pid),
    isAncestor,
    confirm,
  };
}

/** Whether a unit file is the one this command wrote. */
export function isOurUnit(file: string): boolean {
  try {
    return fs.readFileSync(file, "utf8").includes(UNIT_MARKER);
  } catch {
    return false;
  }
}

/**
 * What the installed unit runs with, read by the same parsers install uses (systemd's quoting and
 * `%h`, launchd's XML escapes; the port from `--port` or `AUSTERE_AXI_PORT`), and its state dir.
 */
function installedSettings(
  target: { supervisor: Supervisor; file: string },
  home: string,
): UnitSettings & { dir: string } {
  const settings = (
    target.supervisor === "systemd"
      ? systemdSettings
      : target.supervisor === "schtasks"
        ? launcherSettings
        : launchdSettings
  )(fs.readFileSync(target.file, "utf8"));
  return { ...settings, dir: unitSettingsStateDir(settings, home) };
}

/**
 * Whether two paths name the same state dir: the same real path (a link, `..`), or on macOS and
 * Windows, whose file systems ignore case by default, the same path in another case.
 */
function sameDir(a: string, b: string, platform: NodeJS.Platform): boolean {
  const [x, y] = [canonicalFile(a), canonicalFile(b)];
  return (
    x === y ||
    ((platform === "darwin" || platform === "win32") && x.toLowerCase() === y.toLowerCase())
  );
}

/** The installed service, when it is the one for this state dir and port (a unit that names no port is taken for any). */
export function installedServiceFor(
  ctx: Pick<ServiceContext, "platform" | "home" | "env">,
  dir: string,
  port: number,
): { supervisor: Supervisor; file: string } | null {
  const target = unitFile(ctx);
  if (!target || !fs.existsSync(target.file)) return null;
  const s = installedSettings(target, ctx.home);
  if (!sameDir(s.dir, dir, ctx.platform)) return null; // another state dir's service
  if (s.port != null && s.port !== port) return null; // it serves another port
  return target;
}

/**
 * The port CLI commands find this state dir's server on: AUSTERE_AXI_PORT when it is set; else
 * the port in server.lock while the server that wrote it lives; else the port of the service
 * installed for this state dir (`server install --port n`), so a stopped service is started
 * where it listens; else 4388.
 */
export function serverPort(
  ctx: Pick<ServiceContext, "platform" | "home" | "env"> = {
    platform: process.platform,
    home: os.homedir(),
    env: process.env,
  },
  dir: string = stateDir(),
): number {
  if (ctx.env.AUSTERE_AXI_PORT) return defaultPort(ctx.env);
  const locked = lockedPort(dir);
  if (locked != null) return locked;
  const target = unitFile(ctx);
  if (!target || !fs.existsSync(target.file)) return REAL_PORT;
  const s = installedSettings(target, ctx.home);
  return sameDir(s.dir, dir, ctx.platform) ? (s.port ?? REAL_PORT) : REAL_PORT;
}

/**
 * Start the installed service, when it is the one for this state dir and this port. A CLI
 * that starts its own server instead would take the port and the state dir away from the
 * unit, and the unit could never come back. `restart` restarts a unit that is already
 * active (its server does not answer), which a start would leave as it is. Returns whether a
 * service was started.
 */
export function startInstalledService(
  ctx: ServiceContext,
  dir: string,
  port: number,
  { restart = false }: { restart?: boolean } = {},
): boolean {
  const target = installedServiceFor(ctx, dir, port);
  if (!target) return false;
  if (target.supervisor === "schtasks") return startTask(ctx, target.file, restart);
  // A unit that hit its start limit (it was locked out) refuses to start until it is reset.
  if (target.supervisor === "systemd")
    ctx.run("systemctl", ["--user", "reset-failed", SYSTEMD_UNIT]);
  const r =
    target.supervisor === "systemd"
      ? ctx.run("systemctl", ["--user", restart ? "restart" : "start", SYSTEMD_UNIT])
      : ctx.run("launchctl", ["kickstart", "-k", launchdTarget(ctx.uid)]);
  if (r.code !== 0)
    throw new Error(
      `the installed service did not start: ${commandOutput(r)} (see why: ${statusCommand(target.supervisor, ctx.uid)}; remove it: ${BIN} server uninstall)`,
    );
  return true;
}

/** What the owner runs about a disabled task: enable it and start it, or remove the service. */
function enableTask(task: string): string {
  return `Enable it with \`${commandLine(["schtasks", "/Change", "/TN", task, "/ENABLE"], "win32")}\`, then \`${BIN} server restart\` starts it; or \`${BIN} server uninstall\` removes the service.`;
}

/**
 * Windows: start this user's task, which runs `launcher`. The launcher is where CLI commands
 * read the service's port; a task that runs something else (the owner's task put back by hand,
 * or changed) would start a server elsewhere while the CLI waits on that port, so it is not
 * started, and the error says so, as one that is not registered. A disabled task is not started
 * either: Task Scheduler would refuse it.
 */
function startTask(ctx: ServiceContext, launcher: string, restart: boolean): boolean {
  const asked = queryTask(ctx);
  const remove = `remove it: ${BIN} server uninstall`;
  if (!asked.info)
    throw new Error(
      `the installed service did not start: Task Scheduler does not answer here (${asked.error}); ${remove}`,
    );
  const info = asked.info;
  const again = `\`${BIN} server install\` registers it again (at a terminal; --adopt over a task it did not write), \`${BIN} server uninstall\` removes the launcher`;
  if (!info.found)
    throw new Error(
      `the installed service did not start: its scheduled task ${info.path} is not registered. ${again}.`,
    );
  if (!taskRunsLauncher(info.xml ?? "", launcher))
    throw new Error(
      `the installed service was not started: the scheduled task ${info.path} runs ${commandLine(taskCommand(info.xml ?? ""), "win32") || "nothing it can read"}, not ${launcher}. ${again}.`,
    );
  // Task Scheduler refuses to run a disabled task. A server of the CLI's own would hold the port
  // and the state dir when the task is enabled again, so none starts: the owner decides.
  if (info.enabled === false)
    throw new Error(
      `the installed service was not started: its scheduled task ${info.path} is disabled. ${enableTask(info.path)}`,
    );
  // A running task ignores /Run (one instance at a time): a restart ends it first.
  if (restart) stopTask(ctx, [], info.path, info);
  const r = ctx.run("schtasks", ["/Run", "/TN", info.path]);
  if (r.code !== 0)
    throw new Error(
      `the installed service did not start: ${commandOutput(r)} (see why: ${statusCommand("schtasks", ctx.uid, info.path)}; ${remove})`,
    );
  return true;
}

/**
 * The service for this state dir in plain words: what it does (running, starting, failing to
 * start, stopped), whether it starts at login and, under systemd, whether it outlives the
 * owner's last session (linger); and which server answers. A unit that serves another state
 * dir is named, and its state is not reported as this one's.
 */
export function serviceStatus(
  ctx: ServiceContext,
  server: RunningServer | null,
  version: string,
): Record<string, unknown> {
  const target = unitFile(ctx);
  const answering = server
    ? `v${server.version}, pid ${server.pid}, port ${server.port}, ${server.supervised ? `run by ${server.unit ?? server.supervised}` : "not run by a service"}`
    : "not running";
  if (!target)
    return {
      service: "unknown: no supported service manager here",
      platform: ctx.platform,
      server: answering,
    };
  const unit = { supervisor: target.supervisor, unit: target.file };
  if (!fs.existsSync(target.file)) {
    // A unit the owner wrote may run it under another name: say so, not "install one".
    const next = server?.supervised
      ? `It runs under ${server.unit ?? server.supervised}, a unit \`${BIN} server install\` did not write; \`${BIN} server restart\` restarts it, \`${BIN} server install --adopt\` takes its place.`
      : `${BIN} server install sets it up (at a terminal).`;
    return { service: "not installed", ...unit, server: answering, next };
  }
  const dir = path.resolve(ctx.stateDir);
  const settings = installedSettings(target, ctx.home);
  if (!sameDir(settings.dir, dir, ctx.platform)) {
    return {
      service: "not installed for this state dir",
      ...unit,
      server: answering,
      note: `that unit serves ${settings.dir}, and this CLI uses ${dir}; its state is not this state dir's.`,
    };
  }
  const systemd = target.supervisor === "systemd";
  const port = settings.port ?? REAL_PORT;
  let state: string;
  let enabled: boolean | null = true; // a launchd agent in LaunchAgents loads at login
  let off = "not on its own (disabled)";
  let lingers: boolean | null | undefined;
  /** Windows: the task that runs the launcher, when it is disabled (Task Scheduler runs it no more). */
  let disabledTask: string | null = null;
  if (systemd) {
    const info = systemdUnitInfo(ctx, SYSTEMD_UNIT);
    // No answer (a `su` shell, a container): nothing is known, not "stopped" or "disabled".
    state = info.answered
      ? (systemdState(info.state, info.sub) ?? `unknown (systemd says ${info.state})`)
      : "unknown: systemd's user manager does not answer here";
    enabled = info.answered ? info.enabled : null;
    lingers = linger(ctx);
  } else if (target.supervisor === "schtasks") {
    const { info } = queryTask(ctx);
    // No answer: nothing is known, not "stopped". A launcher whose task is gone, or whose task
    // runs something else, starts nothing at login, whatever that task's own Enabled says.
    const runsIt = !!info?.found && taskRunsLauncher(info.xml ?? "", target.file);
    state = !info
      ? "unknown: Task Scheduler does not answer here"
      : !info.found
        ? `not registered: the scheduled task ${info.path} is gone`
        : !runsIt
          ? `not registered: the scheduled task ${info.path} runs ${commandLine(taskCommand(info.xml ?? ""), "win32") || "nothing it can read"}, not the launcher`
          : // While it runs, only what this instance's launcher said counts.
            taskState(
              info.state,
              launcherState(target.file, info.state === 4 ? info.tree : undefined),
            );
    enabled = !info ? null : runsIt ? (info.enabled ?? null) : false;
    if (info && !runsIt) off = "not on its own (not registered)";
    if (info && runsIt && info.enabled === false) disabledTask = info.path;
  } else {
    const r = ctx.run("launchctl", ["print", launchdTarget(ctx.uid)]);
    // launchctl that could not run says nothing about the agent: not "stopped".
    state =
      r.code == null
        ? "unknown: launchctl could not run here"
        : launchdState(r.code === 0 ? r.stdout : null);
    if (r.code == null) enabled = null;
  }
  const node = settings.node;
  const warnings = [
    node && path.isAbsolute(node) && !fs.existsSync(node)
      ? `the unit runs node from ${node}, which is not there any more: the service cannot start. Run \`${BIN} server install\` again.`
      : nodeWarning(node ?? "", settings.cli ?? ""),
    settings.cli ? npxWarning(settings.cli) : null,
  ].filter((w): w is string => w != null);
  const why = systemd ? `journalctl --user -u ${SYSTEMD_UNIT} -n 50` : path.join(dir, "server.log");
  let next: string | undefined;
  if (server && !server.supervised && server.port === port) {
    // The installed service's port is taken by a server it did not start: it fails until that one stops.
    next = lockedOutNote(server.pid, server.port);
  } else if (server?.supervised && server.version !== version) {
    next = `The server runs v${server.version} and this CLI is v${version}. Restart it: ${restartHint({ supervisor: server.supervised, unit: server.unit ?? defaultUnit(server.supervised) }, ctx.uid)}`;
  } else if (state.startsWith("not registered")) {
    next = `\`${BIN} server install\` registers it again (at a terminal; --adopt over a task it did not write); \`${BIN} server uninstall\` removes the launcher.`;
  } else if (state === "failing to start" && disabledTask) {
    // server restart refuses a disabled task: enabling it comes first.
    next = `It does not stay up (see why: ${why}), and the scheduled task ${disabledTask} is disabled, so nothing starts it. ${enableTask(disabledTask)}`;
  } else if (state === "failing to start") {
    next = `It does not stay up. See why: ${why}; then \`${BIN} server restart\`.`;
  } else if (!server && state === "running") {
    next = `The unit runs, but no server answers on port ${port}. See why: ${why}`;
  } else if (!server && disabledTask) {
    next = `The scheduled task ${disabledTask} is disabled, so nothing starts it, a command that needs a server included. ${enableTask(disabledTask)}`;
  } else if (!server && state === "stopped") {
    next = `Start it: \`${BIN} server restart\` (the next command that needs a server starts it too).`;
  }
  return {
    service: state,
    ...unit,
    port,
    starts: enabled === null ? "unknown" : !enabled ? off : lingers ? "at boot" : "at login",
    linger:
      lingers === undefined ? undefined : lingers === null ? "unknown" : lingers ? "on" : "off",
    server: answering,
    warnings: warnings.length ? warnings : undefined,
    note: lingers === false ? LINGER_OFF : undefined,
    next,
  };
}
