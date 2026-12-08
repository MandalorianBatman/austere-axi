import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import { health, serverAction } from "../src/cli/client.ts";
import type { ServerHealth } from "../src/cli/client.ts";
import { stateDirHolder } from "../src/cli/lock.ts";
import { hasActiveWork, openDatabase } from "../src/cli/hub.ts";
import {
  childEnv,
  defaultUnit,
  detectUnit,
  endProcessesScript,
  installedServiceFor,
  installService,
  isAncestor,
  launchdPlist,
  nodeWarning,
  npxWarning,
  parseLaunchctlList,
  parseProcessTasks,
  parsePsScript,
  parseSystemdShow,
  parseTaskInfo,
  restartCommand,
  restartHint,
  restartUnit,
  runsTheServer,
  serverPort,
  serverUnit,
  serviceStatus,
  stableNode,
  startInstalledService,
  systemdUnit,
  taskIsUsers,
  taskRunsLauncher,
  taskRunsTheServer,
  taskState,
  taskXml,
  uninstallService,
  unitInCgroup,
  windowsLauncher,
} from "../src/cli/service.ts";
import type {
  ProcessView,
  RunResult,
  ServiceContext,
  ServiceSpec,
  TaskProcess,
} from "../src/cli/service.ts";
import { format } from "../src/cli/output.ts";
import {
  launchdSettings,
  launcherSettings,
  systemdSettings,
  taskCommand,
  taskSettings,
  windowsWords,
} from "../src/cli/unit-file.ts";
import { freePort } from "./port.ts";

const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-service-"));
process.env.AUSTERE_AXI_STATE_DIR = STATE;
const HOMES: string[] = [];
const CHILDREN: ChildProcess[] = [];

after(async () => {
  for (const child of CHILDREN) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const exited = new Promise((r) => child.once("exit", r));
    child.kill();
    await exited;
  }
  for (const d of [STATE, ...HOMES]) fs.rmSync(d, { recursive: true, force: true });
});

const SPEC: ServiceSpec = {
  node: "/usr/bin/node",
  cli: "/usr/lib/node_modules/austere-axi/dist/cli.mjs",
  port: 4388,
  linkUrl: "https://austere.example.com",
};
const CLI = "/usr/lib/node_modules/austere-axi/dist/cli.mjs";

/**
 * A context over a temp HOME and a fake service manager that records what it was asked: no lock
 * holder, nothing on the port until the unit is started, then the unit's main process (pid 4242)
 * answers. The owner says yes to every question, which `asked` records.
 */
function context(over: Partial<ServiceContext> = {}): {
  ctx: ServiceContext;
  calls: string[];
  asked: string[];
} {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "austere-home-"));
  HOMES.push(home);
  const calls: string[] = [];
  const asked: string[] = [];
  const ctx: ServiceContext = {
    platform: "linux",
    home,
    env: { USER: "ana" },
    run: (cmd, args): RunResult => {
      calls.push([cmd, ...args].join(" "));
      if (cmd === "loginctl") return { code: 0, stdout: "no\n", stderr: "" };
      if (args.includes("is-enabled")) return { code: 0, stdout: "enabled\n", stderr: "" };
      if (args.includes("is-active")) return { code: 0, stdout: "inactive\n", stderr: "" };
      if (args[1] === "show" && args[2] === "austere-axi.service")
        return { code: 0, stdout: "MainPID=4242\n", stderr: "" };
      if (cmd === "launchctl" && args[0] === "print" && args[1].includes("xyz.kasat.austere-axi"))
        return { code: 0, stdout: "\tpid = 4242\n", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
    isTTY: true,
    node: "/usr/bin/node",
    cli: CLI,
    stateDir: STATE,
    uid: 501,
    holder: async () => null,
    probe: async () =>
      calls.some((c) => c.includes("enable --now") || c.startsWith("launchctl bootstrap"))
        ? { stateDir: STATE, supervised: "systemd", pid: 4242 }
        : null,
    unitOf: () => null,
    isAncestor: (a, b) => a === b,
    confirm: async (q) => {
      asked.push(q);
      return true;
    },
    ...over,
  };
  return { ctx, calls, asked };
}

/** What changed the machine, without the questions asked of it. */
const changes = (calls: string[]): string[] =>
  calls.filter(
    (c) =>
      !/ show-environment$| show | is-active | is-enabled |^launchctl print |^loginctl /.test(c),
  );

const unitPath = (home: string): string =>
  path.join(home, ".config", "systemd", "user", "austere-axi.service");
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Text with the file schtasks read a task from under one name: each install's has a random one. */
const xmlNamed = (s: string): string =>
  s.replace(/austere-axi-task-[0-9a-f]{12}\.xml/g, "austere-axi-task.xml");
const xmlsNamed = (v: unknown): string[] => (v as string[]).map(xmlNamed);

test("the systemd unit runs the installed CLI with --persist, supervised, restarting on failure", () => {
  assert.equal(
    systemdUnit(SPEC),
    `# Written by \`austere-axi server install\`; \`austere-axi server uninstall\` removes it.
[Unit]
Description=austere-axi review server
StartLimitIntervalSec=120
StartLimitBurst=5

[Service]
ExecStart=/usr/bin/node /usr/lib/node_modules/austere-axi/dist/cli.mjs server --persist --port 4388
Environment=AUSTERE_AXI_LINK_URL=https://austere.example.com
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`,
  );
});

test("the systemd unit quotes paths with spaces and escapes specifiers", () => {
  const unit = systemdUnit({
    node: "/opt/my node/bin/node",
    cli: "/home/a/100%/cli.mjs",
    port: 5000,
    stateDir: "/home/a/state dir",
  });
  assert.match(
    unit,
    /^ExecStart="\/opt\/my node\/bin\/node" \/home\/a\/100%%\/cli\.mjs server --persist --port 5000$/m,
  );
  assert.match(unit, /^Environment="AUSTERE_AXI_STATE_DIR=\/home\/a\/state dir"$/m);
});

test("the launchd plist runs the same command, supervised, kept alive after a failure", () => {
  assert.equal(
    launchdPlist(SPEC, "/Users/ana/.austere-axi/server.log"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by \`austere-axi server install\`; \`austere-axi server uninstall\` removes it. -->
<plist version="1.0">
<dict>
  <key>Label</key><string>xyz.kasat.austere-axi</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/node</string>
    <string>/usr/lib/node_modules/austere-axi/dist/cli.mjs</string>
    <string>server</string>
    <string>--persist</string>
    <string>--port</string>
    <string>4388</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>AUSTERE_AXI_LINK_URL</key><string>https://austere.example.com</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardErrorPath</key><string>/Users/ana/.austere-axi/server.log</string>
</dict>
</plist>
`,
  );
});

test("install writes the unit under HOME, reloads systemd and enables it now", async () => {
  const { ctx, calls } = context();
  const r = await installService({ linkUrl: "https://austere.example.com/" }, ctx);
  assert.equal(r.status, "installed");
  assert.equal(r.unit, unitPath(ctx.home));
  assert.equal(
    fs.readFileSync(unitPath(ctx.home), "utf8"),
    systemdUnit({ ...SPEC, linkUrl: "https://austere.example.com", stateDir: STATE }),
  );
  assert.deepEqual(changes(calls), [
    "systemctl --user daemon-reload",
    "systemctl --user enable --now austere-axi.service",
  ]);
  assert.equal(calls[0], "systemctl --user show-environment", "the service manager is asked first");
  assert.deepEqual(r.ran, [
    "systemctl --user daemon-reload",
    "systemctl --user enable --now austere-axi.service",
  ]);
  assert.match(
    String(r.notes),
    /stops it when your last session ends \(you log out, or the last ssh connection closes\)\. Run `loginctl enable-linger` once/,
  );
  assert.equal(r.warnings, undefined);
  assert.equal(
    r.next,
    "austere-axi server status shows it; austere-axi server restart restarts it (after upgrading austere-axi, too); austere-axi server uninstall removes it.",
  );
});

test("installing over a running unit restarts it, so it picks up the settings just written", async () => {
  const { ctx, calls } = context({
    run: (cmd, args): RunResult => {
      calls.push([cmd, ...args].join(" "));
      if (args.includes("is-active")) return { code: 0, stdout: "active\n", stderr: "" };
      if (args.includes("is-enabled")) return { code: 0, stdout: "enabled\n", stderr: "" };
      if (args[1] === "show") return { code: 0, stdout: "MainPID=4242\n", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  const r = await installService({}, ctx);
  assert.ok(String(r.ran).includes("systemctl --user restart austere-axi.service"), String(r.ran));
});

test("install on macOS writes the plist and bootstraps it", async () => {
  const { ctx, calls } = context({ platform: "darwin" });
  const r = await installService({ port: 5000 }, ctx);
  const file = path.join(ctx.home, "Library", "LaunchAgents", "xyz.kasat.austere-axi.plist");
  assert.equal(r.unit, file);
  assert.match(fs.readFileSync(file, "utf8"), /<string>5000<\/string>/);
  assert.deepEqual(changes(calls), [
    "launchctl bootout gui/501/xyz.kasat.austere-axi",
    `launchctl bootstrap gui/501 ${file}`,
  ]);
  assert.equal(calls[0], "launchctl print gui/501", "launchd is asked first");
  assert.match(
    String(r.notes),
    /It listens on port 5000\. CLI commands on this state dir find it there: the server's server\.lock names its port, and the unit does while it is stopped\./,
  );
  // AUSTERE_AXI_PORT outranks both: the note says it points elsewhere.
  const { ctx: pinned } = context({
    platform: "darwin",
    env: { USER: "ana", AUSTERE_AXI_PORT: "4400" },
  });
  const p = await installService({ port: 5000 }, pinned);
  assert.match(
    String(p.notes),
    /AUSTERE_AXI_PORT=4400 sends CLI commands to another one: set it to 5000, or unset it/,
  );
});

test("a failed install leaves nothing behind: no systemd here, nothing is written and the next command is not stuck", async () => {
  // WSL without systemd, a container, a `su -` shell: systemctl is missing or has no user bus.
  for (const answer of [
    { code: null, stdout: "", stderr: "spawnSync systemctl ENOENT" },
    { code: 1, stdout: "", stderr: "Failed to connect to bus: No medium found" },
  ]) {
    const { ctx, calls, asked } = context({
      run: (cmd, args) => (calls.push([cmd, ...args].join(" ")), answer),
    });
    await assert.rejects(
      installService({ linkUrl: "https://austere.example.com" }, ctx),
      (err: Error) => {
        assert.match(err.message, /systemd's user manager does not answer here/);
        assert.ok(err.message.includes(answer.stderr), err.message);
        assert.match(err.message, /nothing was written/);
        // The manual way: the command to run at login, with its variable.
        assert.match(
          err.message,
          /\/usr\/bin\/node \/usr\/lib\/node_modules\/austere-axi\/dist\/cli\.mjs server --persist --port 4388` with AUSTERE_AXI_LINK_URL=https:\/\/austere\.example\.com/,
        );
        return true;
      },
    );
    assert.deepEqual(calls, ["systemctl --user show-environment"]);
    assert.deepEqual(asked, []);
    assert.equal(fs.existsSync(unitPath(ctx.home)), false);
    // With no unit on disk, the next CLI command starts its own server instead of failing on systemctl.
    assert.equal(startInstalledService(ctx, STATE, 4388), false);
  }
});

test("a failed install after the unit was written puts back what was there", async () => {
  // systemd answers, then refuses to enable: the unit it wrote goes again.
  const failing =
    (calls: string[]) =>
    (cmd: string, args: string[]): RunResult => {
      calls.push([cmd, ...args].join(" "));
      if (args.includes("enable"))
        return { code: 1, stdout: "", stderr: "Failed to enable unit: Unit file is masked." };
      return { code: 0, stdout: "", stderr: "" };
    };
  const calls: string[] = [];
  const { ctx } = context({ run: failing(calls) });
  await assert.rejects(
    installService({}, ctx),
    /enable --now austere-axi\.service` failed \(exit 1\): Failed to enable unit.*Nothing was changed: the unit it wrote was removed\. See why: journalctl --user -u austere-axi\.service/,
  );
  assert.equal(fs.existsSync(unitPath(ctx.home)), false);
  // Over an earlier unit of its own: that unit is back as it was, and no backup is left over.
  const again: string[] = [];
  const { ctx: over } = context({ run: failing(again) });
  const before = systemdUnit({ ...SPEC, port: 5000, stateDir: STATE });
  fs.mkdirSync(path.dirname(unitPath(over.home)), { recursive: true });
  fs.writeFileSync(unitPath(over.home), before);
  await assert.rejects(
    installService({ port: 6000 }, over),
    /Nothing was changed: the units it replaced are back/,
  );
  assert.equal(fs.readFileSync(unitPath(over.home), "utf8"), before);
  assert.deepEqual(fs.readdirSync(path.dirname(unitPath(over.home))), ["austere-axi.service"]);
});

test("install warns when the CLI runs from npx's cache", async () => {
  const npx = "/home/ana/.npm/_npx/1a2b3c/node_modules/austere-axi/dist/cli.mjs";
  assert.equal(npxWarning(CLI), null);
  assert.match(String(npxWarning(npx)), /npm install -g austere-axi/);
  assert.match(
    String(
      npxWarning(
        "C:\\Users\\ana\\AppData\\Local\\npm-cache\\_npx\\1a\\node_modules\\austere-axi\\dist\\cli.mjs",
      ),
    ),
    /npx's cache/,
  );
  const { ctx } = context({ cli: npx });
  const r = await installService({}, ctx);
  assert.match(String(r.warnings), /npm install -g austere-axi/);
});

test("install refuses without a terminal and changes nothing", async () => {
  const { ctx, calls } = context({ isTTY: false });
  await assert.rejects(
    installService({ port: 5000 }, ctx),
    /needs the user at a terminal.*`austere-axi server install --port 5000`/,
  );
  assert.equal(fs.existsSync(unitPath(ctx.home)), false);
  assert.deepEqual(calls, []);
});

test("the CLI refuses server install without a terminal", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "austere-home-"));
  HOMES.push(home);
  const r = spawnSync(process.execPath, ["src/cli/main.ts", "server", "install"], {
    env: { ...process.env, HOME: home, AUSTERE_AXI_STATE_DIR: STATE, XDG_CONFIG_HOME: "" },
    stdio: ["pipe", "pipe", "pipe"],
    input: "",
    encoding: "utf8",
  });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /needs the user at a terminal/);
  assert.equal(fs.existsSync(unitPath(home)), false);
  const bad = spawnSync(
    process.execPath,
    ["src/cli/main.ts", "server", "uninstall", "--link-url", "https://x.example"],
    { env: { ...process.env, HOME: home, AUSTERE_AXI_STATE_DIR: STATE }, encoding: "utf8" },
  );
  assert.equal(bad.status, 2);
});

test("Windows refuses without a terminal too: the rule is the owner's, on every platform", async () => {
  const { ctx, calls } = context({ platform: "win32", isTTY: false });
  await assert.rejects(installService({}, ctx), /needs the user at a terminal/);
  assert.deepEqual(calls, []);
});

const SID = "S-1-5-21-1004336348-1177238915-682003330-1001";
/** This user's own task, and the one older versions had the owner create by hand. */
const OWN = `\\austere-axi-${SID}`;
const LEGACY = "\\austere-axi";
const WIN_NODE = "C:\\Program Files\\nodejs\\node.exe";
const WIN_CLI = "C:\\Users\\ana\\AppData\\Roaming\\npm\\node_modules\\austere-axi\\dist\\cli.mjs";
const CONHOST = "C:\\Windows\\System32\\conhost.exe";

/** The task the old manual steps had the owner create: `schtasks /Create /SC ONLOGON /TN austere-axi /TR "..."`, as Task Scheduler stores it. */
const HAND_TASK_XML = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <URI>\\austere-axi</URI>
  </RegistrationInfo>
  <Actions Context="Author">
    <Exec>
      <Command>"${WIN_NODE}"</Command>
      <Arguments>${WIN_CLI} server --persist --port 5000</Arguments>
    </Exec>
  </Actions>
</Task>`;

/** The PowerShell script a call ran (powershellArgs encodes it). */
const psScript = (args: string[]): string =>
  Buffer.from(args[args.length - 1], "base64").toString("utf16le");
/** The PowerShell script a call ran, by what it asks. */
const psAsks = (args: string[]): string => {
  const script = psScript(args);
  if (script.includes(".Kill()")) return "powershell end-processes";
  return script.includes("GetRunningTasks")
    ? "powershell process-tasks"
    : script.includes("Get-AxiTask")
      ? "powershell task-info"
      : "powershell processes";
};

interface FakeTask {
  xml: string;
  state: number;
  enabled: boolean;
  pids: number[];
}

/**
 * A Windows machine whose Task Scheduler (asked through PowerShell, changed through schtasks)
 * holds this user's own task `task` and the legacy `\austere-axi` `legacy`, or nothing. /Create
 * registers the XML file it is handed, /Delete removes the task, /Run starts it (conhost, pid
 * 7000, with the launcher 7001 below it and the server 7002 below that), PowerShell's
 * Stop-Process ends a process asked for by pid and start time and every process below it (none
 * while `machine.denyEnd`, or `refuse` names its Stop-Process), /End only the task's own process.
 * Processes are known by pid and start time (`machine.procs`): a process asked about by both is
 * found only when both match. While a task runs, its server (its process + 2) holds server.lock and answers, and the
 * system says the task runs it. A command starting with `refuse` fails. `defaultDir`: the CLI
 * uses the default state dir, as a hand-written task does. `xmlStuck`: the file /Create reads
 * cannot be removed afterwards.
 */
function windowsMachine({
  task = null,
  legacy = null,
  refuse,
  defaultDir = false,
  xmlStuck = false,
  ...over
}: Partial<ServiceContext> & {
  task?: FakeTask | null;
  legacy?: FakeTask | null;
  refuse?: string;
  defaultDir?: boolean;
  xmlStuck?: boolean;
} = {}) {
  const key = (tn: string): string => (tn.startsWith("\\") ? tn : `\\${tn}`).toLowerCase();
  const tasks = new Map<string, { path: string; task: FakeTask }>();
  const put = (p: string, t: FakeTask | null): void => {
    if (t) tasks.set(key(p), { path: p, task: t });
    else tasks.delete(key(p));
  };
  put(OWN, task);
  put(LEGACY, legacy);
  /** The processes that run, by pid: when each started, and its parent (0: none). */
  const procs = new Map<number, { started: number; parent: number }>();
  let clock = 1000;
  /** A task's process, the launcher below it and the server below that. */
  const spawn = (p: number): void => {
    const started = (clock += 1000);
    procs.set(p, { started, parent: 0 });
    procs.set(p + 1, { started, parent: p });
    procs.set(p + 2, { started, parent: p + 1 });
  };
  const startOf = (p: number): number => procs.get(p)?.started ?? 0;
  /** A process and every one below it: a child started after its parent (a reused pid is no child). */
  const below = (pid: number): number[] => {
    const out = procs.has(pid) ? [pid] : [];
    for (let i = 0; i < out.length; i++)
      for (const [c, x] of procs)
        if (x.parent === out[i] && !out.includes(c) && x.started >= startOf(out[i])) out.push(c);
    return out;
  };
  for (const { task: t } of tasks.values()) for (const p of t.pids) spawn(p);
  const machine = {
    registered: [] as string[],
    procs,
    denyEnd: false,
    get task(): FakeTask | null {
      return tasks.get(key(OWN))?.task ?? null;
    },
    set task(t: FakeTask | null) {
      put(OWN, t);
    },
    get legacy(): FakeTask | null {
      return tasks.get(key(LEGACY))?.task ?? null;
    },
    set legacy(t: FakeTask | null) {
      put(LEGACY, t);
    },
  };
  const describe = (t: FakeTask | undefined) =>
    t
      ? {
          found: true,
          lastResult: 0,
          ...t,
          tree: t.pids.flatMap((p) =>
            below(p).map((x) => ({
              pid: x,
              name: x === p ? "conhost.exe" : "node.exe",
              started: startOf(x),
            })),
          ),
        }
      : { found: false, pids: [], tree: [] };
  /** The running task whose server answers. */
  const serving = (): { path: string; server: number } | null => {
    for (const { path: p, task: t } of tasks.values())
      if (t.pids.length && procs.has(t.pids[0] + 2)) return { path: p, server: t.pids[0] + 2 };
    return null;
  };
  const calls: string[] = [];
  const c: ReturnType<typeof context> = context({
    platform: "win32",
    node: WIN_NODE,
    cli: WIN_CLI,
    uid: null,
    env: { USERNAME: "ana", USERDOMAIN: "DESK" },
    run: (cmd, args): RunResult => {
      if (cmd === "powershell.exe") {
        const asks = psAsks(args);
        calls.push(asks);
        const script = psScript(args);
        if (asks === "powershell end-processes") {
          // Only a process that is still the one asked for (no start time: not known), then what is below it, oldest first.
          const failed: { pid: number; name: string; error: string }[] = [];
          const roots: number[] = [];
          for (const m of script.matchAll(/(\d+) = \[int64\](\d+)/g)) {
            const [pid, started] = [Number(m[1]), Number(m[2])];
            if (!procs.has(pid)) continue;
            if (started <= 0)
              failed.push({ pid, name: "node.exe", error: "its start time is not known" });
            else if (startOf(pid) === started) roots.push(pid);
          }
          const targets = [...new Set(roots.flatMap(below))].sort(
            (a, b) => startOf(a) - startOf(b) || a - b,
          );
          const found = targets.map((pid) => ({
            pid,
            name: pid % 10 ? "node.exe" : "conhost.exe",
            started: startOf(pid),
          }));
          for (const pid of targets) {
            const line = `Stop-Process -Force -Id ${pid}`;
            if (machine.denyEnd || (refuse && line.startsWith(refuse))) {
              failed.push({
                pid,
                name: pid % 10 ? "node.exe" : "conhost.exe",
                error: "Access is denied.",
              });
              continue;
            }
            procs.delete(pid);
            for (const { path: p, task: t } of tasks.values())
              if (t.pids.includes(pid)) put(p, { ...t, state: 3, pids: [] });
          }
          return { code: 0, stdout: JSON.stringify({ targets: found, failed }), stderr: "" };
        }
        if (asks === "powershell processes") {
          // Started 0: any start time; otherwise the same pid started at another time is another process.
          const live = [...script.matchAll(/(\d+) = \[int64\](\d+)/g)]
            .map((m) => ({ pid: Number(m[1]), started: Number(m[2]) }))
            .filter((w) => procs.has(w.pid) && (w.started === 0 || startOf(w.pid) === w.started))
            .map(({ pid }) => ({ pid, name: pid % 10 ? "node.exe" : "conhost.exe" }));
          return { code: 0, stdout: JSON.stringify(live), stderr: "" };
        }
        const explicit = /\$path = '((?:[^']|'')*)'\r?\n/.exec(script)?.[1]?.replace(/''/g, "'");
        const p = explicit ?? OWN;
        const info = {
          ...describe(tasks.get(key(p))?.task),
          user: SID,
          path: p,
          ...(explicit ? {} : { legacy: describe(tasks.get(key(LEGACY))?.task) }),
        };
        return { code: 0, stdout: JSON.stringify(info), stderr: "" };
      }
      const line = [cmd, ...args].join(" ");
      calls.push(line);
      if (refuse && line.startsWith(refuse))
        return { code: 1, stdout: "", stderr: "ERROR: Access is denied." };
      if (cmd === "schtasks") {
        const t = tasks.get(key(args[2]))?.task;
        if (args[0] === "/Create") {
          const xml = fs.readFileSync(args[4], "utf16le").replace(/^\ufeff/, "");
          machine.registered.push(xml);
          put(args[2], { xml, state: 3, enabled: true, pids: [] });
          if (xmlStuck) {
            fs.rmSync(args[4]);
            fs.mkdirSync(args[4]);
          }
        }
        if (args[0] === "/Delete") put(args[2], null);
        // Task Scheduler runs no task that is not registered, and no disabled one (SCHED_E_TASK_DISABLED).
        if (args[0] === "/Run" && !t)
          return {
            code: 1,
            stdout: "",
            stderr: "ERROR: The system cannot find the file specified.",
          };
        if (args[0] === "/Run" && t && !t.enabled)
          return { code: 1, stdout: "", stderr: "ERROR: The task is disabled." };
        if (args[0] === "/Run" && t && !t.pids.length) {
          // conhost is 7000, or the next free pid of 7010, 7020...
          let pid = 7000;
          while (procs.has(pid) || procs.has(pid + 1) || procs.has(pid + 2)) pid += 10;
          put(args[2], { ...t, state: 4, pids: [pid] });
          spawn(pid);
        }
        if (args[0] === "/End" && t) {
          t.pids.forEach((p) => procs.delete(p));
          put(args[2], { ...t, state: 3, pids: [] });
        }
      }
      return { code: 0, stdout: "SUCCESS", stderr: "" };
    },
    holder: async () => {
      const s = serving();
      return s ? { pid: s.server, port: 4388, serving: true } : null;
    },
    probe: async () => {
      const s = serving();
      return s ? { stateDir: c.ctx.stateDir, supervised: "schtasks", pid: s.server } : null;
    },
    unitOf: (pid) => {
      const s = serving();
      return s && s.server === pid ? { supervisor: "schtasks", unit: s.path } : null;
    },
    ...over,
  });
  if (defaultDir) c.ctx.stateDir = path.join(c.ctx.home, ".austere-axi");
  const launcher = path.join(
    c.ctx.home,
    "AppData",
    "Local",
    "austere-axi",
    "austere-axi-service.cjs",
  );
  return { ...c, calls, machine, launcher };
}

test("the Windows task runs node with the launcher at logon, hidden, as the user, with no time limit and on battery", () => {
  const launcher = "C:\\Users\\ana\\AppData\\Local\\austere-axi\\austere-axi-service.cjs";
  const xml = taskXml({
    task: OWN,
    conhost: CONHOST,
    node: WIN_NODE,
    launcher,
    home: "C:\\Users\\ana",
    user: SID,
  });
  assert.deepEqual(taskCommand(xml), [CONHOST, "--headless", WIN_NODE, launcher]);
  assert.equal(taskRunsLauncher(xml, launcher.toUpperCase()), true);
  assert.equal(taskRunsLauncher(HAND_TASK_XML, launcher), false);
  // The launcher where install puts it, run by node (through conhost, or not); naming it is not enough.
  const runs = (command: string, args: string): string =>
    HAND_TASK_XML.replace(/<Command>.*<\/Command>/, `<Command>${command}</Command>`).replace(
      /<Arguments>.*<\/Arguments>/,
      `<Arguments>${args}</Arguments>`,
    );
  assert.equal(taskRunsLauncher(runs(`"${WIN_NODE}"`, launcher), launcher), true);
  assert.equal(
    taskRunsLauncher(runs("conhost", `--headless node.exe ${launcher}`), launcher),
    true,
  );
  for (const [command, args] of [
    ["cmd.exe", `/c echo &quot;${launcher}&quot;`],
    ["cmd.exe", `/c node ${launcher}`],
    [CONHOST, `--headless cmd.exe ${launcher}`],
    [CONHOST, `${WIN_NODE} --headless ${launcher}`],
    [CONHOST, `--headless &quot;${WIN_NODE}&quot; ${launcher} --port 5000`],
    [`"${WIN_NODE}"`, `${launcher} extra`],
    [`"${WIN_NODE}"`, `-e x ${launcher}`],
  ])
    assert.equal(taskRunsLauncher(runs(command, args), launcher), false, `${command} ${args}`);
  // A task that runs a setup command first and the launcher second: install's check reads its
  // first action, uninstall's guard every action.
  const second = runs("cmd.exe", "/c echo setup").replace(
    /(<Exec>[\s\S]*?<\/Exec>)/,
    `$1<Exec><Command>"${WIN_NODE}"</Command><Arguments>${launcher}</Arguments></Exec>`,
  );
  assert.equal(taskRunsLauncher(second, launcher), false);
  assert.equal(taskRunsLauncher(second, launcher, true), true);
  assert.ok(
    xml.includes(
      `<Arguments>--headless &quot;C:\\Program Files\\nodejs\\node.exe&quot; ${launcher}</Arguments>`,
    ),
    xml,
  );
  for (const line of [
    "<Description>austere-axi review server. Written by `austere-axi server install`; `austere-axi server uninstall` removes it.</Description>",
    `<URI>${OWN}</URI>`,
    `<LogonTrigger>\r\n      <Enabled>true</Enabled>\r\n      <UserId>${SID}</UserId>`,
    `<UserId>${SID}</UserId>\r\n      <LogonType>InteractiveToken</LogonType>\r\n      <RunLevel>LeastPrivilege</RunLevel>`,
    "<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
    "<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
    "<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
    "<RestartOnFailure>\r\n      <Interval>PT1M</Interval>",
    "<WorkingDirectory>C:\\Users\\ana</WorkingDirectory>",
  ])
    assert.ok(xml.includes(line), line);
  // Nothing of the server's environment is in the task, the owner key least of all.
  assert.doesNotMatch(xml, /AUSTERE_AXI_|key/i);
});

test("the Windows launcher runs the CLI's server with its variables, and is read back as install reads a unit", () => {
  const text = windowsLauncher(
    {
      node: WIN_NODE,
      cli: WIN_CLI,
      port: 5000,
      linkUrl: "https://austere.example.com",
      stateDir: "C:\\Users\\ana\\state dir",
      env: [["HTTPS_PROXY", "http://proxy:3128"]],
    },
    "C:\\Users\\ana\\state dir\\server.log",
    "C:\\Users\\ana\\AppData\\Local\\austere-axi\\austere-axi-service.state.json",
  );
  assert.match(text, /^\/\/ Written by `austere-axi server install`/);
  assert.deepEqual(launcherSettings(text), {
    cli: WIN_CLI,
    node: WIN_NODE,
    port: 5000,
    stateDir: "C:\\Users\\ana\\state dir",
    linkUrl: "https://austere.example.com",
    kept: [{ section: "Service", line: "HTTPS_PROXY=http://proxy:3128" }],
    other: [],
  });
});

/**
 * Run a launcher over a stand-in server that records each run, then exits with what `exits`
 * says for that run (a number, or `[ms, code]` to run that long first). Returns the runs, the
 * launcher's exit status and its last state.
 */
function runLauncher(
  exits: string,
  timing?: { retryMs: number; windowMs: number },
): { runs: string[]; status: number | null; state: string; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "austere-launcher-"));
  HOMES.push(dir);
  const server = path.join(dir, "server.cjs");
  fs.writeFileSync(
    server,
    `const fs = require("node:fs");
const runs = ${JSON.stringify(path.join(dir, "runs.txt"))};
fs.appendFileSync(runs, process.argv.slice(2).join(" ") + " " + process.env.AUSTERE_AXI_STATE_DIR + "\\n");
process.stderr.write("server stderr\\n");
const n = fs.readFileSync(runs, "utf8").split("\\n").length - 2;
const exit = (${exits})(n);
if (Array.isArray(exit)) setTimeout(() => process.exit(exit[1]), exit[0]);
else process.exit(exit);
`,
  );
  const state = path.join(dir, "state.json");
  const launcher = path.join(dir, "austere-axi-service.cjs");
  fs.writeFileSync(
    launcher,
    windowsLauncher(
      { node: process.execPath, cli: server, port: 4999, stateDir: path.join(dir, "st ate") },
      path.join(dir, "server.log"),
      state,
      timing,
    ),
  );
  const r = spawnSync(process.execPath, [launcher], { encoding: "utf8", timeout: 30_000 });
  return {
    runs: fs.readFileSync(path.join(dir, "runs.txt"), "utf8").split("\n").filter(Boolean),
    status: r.status,
    state: (JSON.parse(fs.readFileSync(state, "utf8")) as { state: string }).state,
    dir,
  };
}

test("the Windows launcher starts the server again after a failure, and not after it stops on its own", () => {
  // Exits 3 the first time and 0 the next, 5 s apart as installed.
  const r = runLauncher("(n) => (n === 0 ? 3 : 0)");
  assert.equal(r.status, 0);
  const want = `server --persist --port 4999 ${path.join(r.dir, "st ate")}`;
  assert.deepEqual(r.runs, [want, want]);
  assert.equal(
    fs.readFileSync(path.join(r.dir, "server.log"), "utf8"),
    "server stderr\n".repeat(2),
  );
  assert.equal(r.state, "stopped");
});

test("the Windows launcher gives up after 5 failures within its window; failures before that window do not count", () => {
  const timing = { retryMs: 20, windowMs: 3000 };
  // Five quick failures: it stops trying, says so, and exits with the server's code. A wide window
  // here, so five node starts on a loaded machine still fall inside it.
  const quick = runLauncher("() => 3", { retryMs: 20, windowMs: 60_000 });
  assert.deepEqual([quick.runs.length, quick.status, quick.state], [5, 3, "gave up"]);
  // Four quick failures, then a fifth after the server ran longer than the window: the four are
  // forgotten, so it starts the server again (which then stops on its own).
  const late = runLauncher("(n) => (n < 4 ? 3 : n === 4 ? [3500, 3] : 0)", timing);
  assert.deepEqual([late.runs.length, late.status, late.state], [6, 0, "stopped"]);
});

test("a scheduled task's command is read as Windows splits it: a hand-written task, and Task Scheduler's own quoting", () => {
  assert.deepEqual(windowsWords('a "b c" d\\"e "f""g" h\\\\"i j" k\\l'), [
    "a",
    "b c",
    'd"e',
    'f"g',
    "h\\i j",
    "k\\l",
  ]);
  assert.deepEqual(taskSettings(HAND_TASK_XML), {
    cli: WIN_CLI,
    node: WIN_NODE,
    port: 5000,
    stateDir: null,
    linkUrl: null,
    kept: [],
    other: [],
  });
  // What Task Scheduler gave back for a vendor's task on Windows 11: the command in doubled quotes.
  assert.deepEqual(
    taskCommand(
      '<Actions Context="Author">\r\n    <Exec>\r\n      <Command>""C:\\WINDOWS\\System32\\Rtk.exe""</Command>\r\n      <Arguments>-background</Arguments>\r\n    </Exec>\r\n  </Actions>',
    ),
    ["C:\\WINDOWS\\System32\\Rtk.exe", "-background"],
  );
  // Task Scheduler allows an id on an action; the ExecutionTimeLimit setting is not an action.
  assert.equal(
    taskSettings(
      HAND_TASK_XML.replace("<Exec>", '<Exec id="server">').replace(
        "<Actions",
        "<Settings><ExecutionTimeLimit>PT0S</ExecutionTimeLimit></Settings><Actions",
      ),
    ).port,
    5000,
  );
  assert.deepEqual(taskCommand("<Task/>"), []);
});

test("install on Windows writes the launcher, registers this user's own task from its XML, runs it and waits for its server", async () => {
  const m = windowsMachine();
  const r = await installService({ port: 5000 }, m.ctx);
  const xmlFile = path.join(path.dirname(m.launcher), "austere-axi-task.xml");
  assert.equal(r.status, "installed");
  assert.equal(r.supervisor, "schtasks");
  assert.equal(r.unit, m.launcher);
  assert.equal(r.task, OWN);
  assert.equal(r.runs, `"${WIN_NODE}" ${WIN_CLI} server --persist --port 5000`);
  // schtasks reads the task from a file of this install's own, under a name no other file has.
  assert.match(String(r.ran), /[\\/]austere-axi-task-[0-9a-f]{12}\.xml /);
  assert.deepEqual(xmlsNamed(r.ran), [
    `schtasks /Create /TN ${OWN} /XML ${xmlFile} /F`,
    `schtasks /Run /TN ${OWN}`,
  ]);
  assert.equal(m.calls[0], "powershell task-info", "Task Scheduler is asked first");
  assert.deepEqual(
    m.calls.filter((c) => !c.startsWith("powershell")),
    r.ran,
  );
  assert.match(
    m.asked[0],
    new RegExp(
      `will write .*austere-axi-service\\.cjs and register the scheduled task ${escapeRegExp(OWN)}, which runs it at logon with no window:`,
    ),
  );
  assert.deepEqual(taskCommand(m.machine.registered[0]), [
    CONHOST,
    "--headless",
    WIN_NODE,
    m.launcher,
  ]);
  assert.ok(m.machine.registered[0].includes(`<UserId>${SID}</UserId>`));
  const settings = launcherSettings(fs.readFileSync(m.launcher, "utf8"));
  assert.deepEqual(
    [settings.node, settings.cli, settings.port, settings.stateDir],
    [WIN_NODE, WIN_CLI, 5000, STATE],
  );
  // The XML schtasks read is gone; the launcher is all that stays.
  assert.deepEqual(fs.readdirSync(path.dirname(m.launcher)), ["austere-axi-service.cjs"]);
  // CLI commands find the service from the launcher on disk, without asking Task Scheduler.
  assert.deepEqual(installedServiceFor(m.ctx, STATE, 5000), {
    supervisor: "schtasks",
    file: m.launcher,
  });
});

test("each Windows user has a task of their own: another user's austere-axi task is not in the way, and an earlier install's is moved", async () => {
  // Another user's \austere-axi (seen by an administrator, say) is theirs: left alone, no --adopt.
  const theirs = HAND_TASK_XML.replace(
    "</RegistrationInfo>",
    '</RegistrationInfo>\n  <Principals>\n    <Principal id="Author">\n      <UserId>S-1-5-21-1-2-3-1002</UserId>\n    </Principal>\n  </Principals>',
  );
  assert.equal(taskIsUsers(theirs, SID, { USERNAME: "ana" }), false);
  assert.equal(
    taskIsUsers(theirs.replace("S-1-5-21-1-2-3-1002", "DESK\\Ana"), SID, {
      USERNAME: "ana",
      USERDOMAIN: "DESK",
    }),
    true,
  );
  assert.equal(taskIsUsers(HAND_TASK_XML, SID, {}), true, "no user named: whoever registered it");
  // A group's task is not this user's, even with no user named.
  const group = theirs.replace(
    "<UserId>S-1-5-21-1-2-3-1002</UserId>",
    "<GroupId>S-1-5-32-545</GroupId>",
  );
  assert.equal(taskIsUsers(group, SID, { USERNAME: "ana" }), false);
  const grouped = windowsMachine({ legacy: { xml: group, state: 3, enabled: true, pids: [] } });
  assert.equal((await installService({ adopt: true }, grouped.ctx)).removed, undefined);
  assert.equal(grouped.machine.legacy?.xml, group);
  assert.ok(!grouped.calls.some((c) => c.includes(`/TN ${LEGACY} `)), grouped.calls.join("\n"));
  const other = { xml: theirs, state: 3, enabled: true, pids: [] };
  const m = windowsMachine({ legacy: other });
  const r = await installService({}, m.ctx);
  assert.equal(r.status, "installed");
  assert.equal(r.removed, undefined);
  assert.equal(m.machine.legacy?.xml, theirs);
  assert.ok(!m.calls.some((c) => c.includes(`/TN ${LEGACY} `)), m.calls.join("\n"));
  // The \austere-axi an earlier install registered, running: ended, and removed once the new one answers.
  const earlier = windowsMachine();
  await installService({}, earlier.ctx);
  earlier.machine.legacy = earlier.machine.task;
  earlier.machine.task = null;
  const moved = await installService({}, earlier.ctx);
  assert.deepEqual(xmlsNamed(moved.ran), [
    "Stop-Process -Force -Id 7000,7001,7002",
    `schtasks /End /TN ${LEGACY}`,
    `schtasks /Create /TN ${OWN} /XML ${path.join(path.dirname(earlier.launcher), "austere-axi-task.xml")} /F`,
    `schtasks /Run /TN ${OWN}`,
    `schtasks /Delete /TN ${LEGACY} /F`,
  ]);
  assert.deepEqual(moved.removed, [LEGACY]);
  assert.equal(earlier.machine.legacy, null);
  assert.match(
    earlier.asked[1],
    /ends and removes \\austere-axi, which an earlier `austere-axi server install` registered/,
  );
});

test("install on Windows warns when the CLI runs from npx's cache, and refuses without a terminal or Task Scheduler", async () => {
  const npx =
    "C:\\Users\\ana\\AppData\\Local\\npm-cache\\_npx\\1a\\node_modules\\austere-axi\\dist\\cli.mjs";
  const m = windowsMachine({ cli: npx });
  assert.match(String((await installService({}, m.ctx)).warnings), /npx's cache/);
  const tty = windowsMachine({ isTTY: false });
  await assert.rejects(installService({}, tty.ctx), /needs the user at a terminal/);
  assert.deepEqual(tty.calls, []);
  const none = windowsMachine();
  none.ctx.run = (cmd, args) => {
    none.calls.push([cmd, ...args].join(" "));
    return { code: 1, stdout: "", stderr: "Retrieving the COM class factory failed" };
  };
  await assert.rejects(
    installService({ linkUrl: "https://austere.example.com" }, none.ctx),
    (err: Error) => {
      assert.match(
        err.message,
        /Task Scheduler does not answer here \(asking it through powershell\.exe failed \(exit 1\): Retrieving the COM class factory failed\); nothing was written/,
      );
      assert.ok(
        err.message.includes(
          `\`"${WIN_NODE}" ${WIN_CLI} server --persist --port 4388\` with AUSTERE_AXI_LINK_URL=https://austere.example.com`,
        ),
        err.message,
      );
      return true;
    },
  );
  assert.equal(none.calls.length, 1);
  assert.equal(fs.existsSync(none.launcher), false);
});

test("install on Windows refuses while a server Task Scheduler did not start holds server.lock", async () => {
  const m = windowsMachine({
    holder: async () => ({ pid: 4321, port: 4400, serving: true }),
  });
  await assert.rejects(
    installService({}, m.ctx),
    /a server not started by Task Scheduler \(pid 4321, port 4400\) holds .*server\.lock; run `\$env:AUSTERE_AXI_PORT=4400; austere-axi stop` first/,
  );
  assert.deepEqual(m.calls, ["powershell task-info"]);
  // A server another task runs is that task's: install does not take it over.
  const other = windowsMachine({
    holder: async () => ({ pid: 4321, port: 4388, serving: true }),
    unitOf: () => ({ supervisor: "schtasks", unit: "\\My server" }),
  });
  await assert.rejects(
    installService({}, other.ctx),
    /runs under the scheduled task \\My server, which `austere-axi server install` did not write.*`schtasks \/End \/TN "\\My server"`, `schtasks \/Change \/TN "\\My server" \/DISABLE`/,
  );
  assert.equal(fs.existsSync(other.launcher), false);
});

test("install on Windows replaces the hand-written austere-axi task only with --adopt, keeping its port and saving its definition", async () => {
  const hand = { xml: HAND_TASK_XML, state: 4, enabled: true, pids: [6000] };
  const m = windowsMachine({ legacy: hand, defaultDir: true });
  await assert.rejects(
    installService({}, m.ctx),
    /there is already a scheduled task \\austere-axi that `austere-axi server install` did not write \(it runs "C:\\Program Files\\nodejs\\node\.exe" .*cli\.mjs server --persist --port 5000\)\. `austere-axi server install --adopt` takes its place/,
  );
  assert.deepEqual(m.calls, ["powershell task-info"]);
  const r = await installService({ adopt: true }, m.ctx);
  const dir = path.dirname(m.launcher);
  const backup = path.join(dir, "austere-axi-task.xml.bak");
  assert.equal(r.status, "installed");
  assert.equal(r.port, 5000);
  assert.deepEqual(r.stopped, [LEGACY]);
  assert.deepEqual(r.removed, [LEGACY]);
  assert.deepEqual(r.backups, [backup]);
  assert.deepEqual(xmlsNamed(r.ran), [
    "Stop-Process -Force -Id 6000,6001,6002",
    `schtasks /End /TN ${LEGACY}`,
    `schtasks /Create /TN ${OWN} /XML ${path.join(dir, "austere-axi-task.xml")} /F`,
    `schtasks /Run /TN ${OWN}`,
    `schtasks /Delete /TN ${LEGACY} /F`,
  ]);
  assert.match(
    m.asked[0],
    /register the scheduled task \\austere-axi-S-[\s\S]*port: 5000\n[\s\S]*ends \\austere-axi and saves its definition to .*austere-axi-task\.xml\.bak, then removes it/,
  );
  assert.equal(fs.readFileSync(backup, "utf16le").replace(/^\ufeff/, ""), HAND_TASK_XML);
  assert.equal(m.machine.legacy, null);
});

test("a failed install on Windows puts back what was there", async () => {
  // Task Scheduler refuses the task: no task, no launcher, no folder left over.
  const refused = windowsMachine({ refuse: "schtasks /Create" });
  await assert.rejects(
    installService({}, refused.ctx),
    /`schtasks \/Create .*` failed \(exit 1\): ERROR: Access is denied\.\. Nothing was changed: no task was registered\. See why: .*server\.log/,
  );
  assert.equal(fs.existsSync(path.dirname(refused.launcher)), false);
  // It registers but will not run: the task goes again.
  const norun = windowsMachine({ refuse: "schtasks /Run" });
  await assert.rejects(
    installService({}, norun.ctx),
    /Nothing was changed: the task it registered was removed/,
  );
  assert.equal(norun.machine.task, null);
  assert.ok(norun.calls.includes(`schtasks /Delete /TN ${OWN} /F`));
  assert.equal(fs.existsSync(norun.launcher), false);
  // Over the owner's running task: it was not removed yet, and runs again.
  const hand = { xml: HAND_TASK_XML, state: 4, enabled: true, pids: [6000] };
  const over = windowsMachine({
    legacy: hand,
    refuse: `schtasks /Run /TN ${OWN}`,
    defaultDir: true,
  });
  await assert.rejects(
    installService({ adopt: true }, over.ctx),
    /Nothing was changed: the task it registered was removed/,
  );
  assert.equal(over.machine.task, null);
  assert.equal(over.machine.legacy?.xml, HAND_TASK_XML);
  assert.equal(over.calls.at(-1), `schtasks /Run /TN ${LEGACY}`);
  // The launcher, the saved definition and the folder they were in are gone.
  assert.equal(fs.existsSync(path.dirname(over.launcher)), false);
  // Its server never answers as the task's, and the task's processes cannot be ended: nothing is
  // deleted or replaced under a server that may still run.
  const stuck = windowsMachine({ unitOf: () => null });
  stuck.ctx.answerWaitMs = 300;
  stuck.machine.denyEnd = true;
  await assert.rejects(installService({}, stuck.ctx), /Nothing else was put back while it runs/);
  assert.ok(stuck.machine.task, "the task stays");
  assert.ok(fs.existsSync(stuck.launcher), "the launcher stays");
  assert.ok(!stuck.calls.some((c) => c.startsWith("schtasks /Delete")));
  // The same when Task Scheduler stops answering once the task runs: not knowing is not "nothing runs".
  const silent = windowsMachine({ unitOf: () => null });
  silent.ctx.answerWaitMs = 300;
  const silentRun = silent.ctx.run;
  silent.ctx.run = (cmd, args) =>
    cmd === "powershell.exe" && silent.calls.includes(`schtasks /Run /TN ${OWN}`)
      ? { code: 1, stdout: "", stderr: "Access is denied." }
      : silentRun(cmd, args);
  await assert.rejects(
    installService({}, silent.ctx),
    new RegExp(
      `whether the scheduled task ${escapeRegExp(OWN)} still runs could not be checked: Task Scheduler does not answer here .*Access is denied\\.\\)\\. Nothing else was put back while it runs`,
    ),
  );
  assert.ok(silent.machine.task, "the task stays");
  assert.ok(fs.existsSync(silent.launcher), "the launcher stays");
  assert.ok(!silent.calls.some((c) => c.startsWith("schtasks /Delete")));
  // The owner's saved definition cannot be removed: that is said, the rest is still put back.
  const kept = windowsMachine({
    legacy: { xml: HAND_TASK_XML, state: 4, enabled: true, pids: [6000] },
    refuse: `schtasks /Run /TN ${OWN}`,
    defaultDir: true,
  });
  const backup = path.join(path.dirname(kept.launcher), "austere-axi-task.xml.bak");
  const keptRun = kept.ctx.run;
  kept.ctx.run = (cmd, args) => {
    if (cmd === "schtasks" && args[0] === "/Run" && fs.statSync(backup).isFile()) {
      fs.rmSync(backup);
      fs.mkdirSync(backup);
    }
    return keptRun(cmd, args);
  };
  await assert.rejects(installService({ adopt: true }, kept.ctx), (err: Error) => {
    assert.match(
      err.message,
      /Access is denied\.\. Nothing was changed: the task it registered was removed\. .*austere-axi-task\.xml\.bak could not be removed \(.*\); delete it\. See why/,
    );
    return true;
  });
  assert.equal(kept.machine.task, null);
  assert.equal(fs.existsSync(kept.launcher), false, "the launcher it wrote is gone");
  assert.ok(fs.existsSync(backup), "the saved definition stays");
  assert.equal(kept.calls.at(-1), `schtasks /Run /TN ${LEGACY}`, "the owner's task runs again");
});

test("install on Windows counts a task Task Scheduler registered even when the file it read cannot be removed", async () => {
  // Registered, then refused to run: the task it registered still goes, and the file is named.
  const norun = windowsMachine({ xmlStuck: true, refuse: "schtasks /Run" });
  const xmlFile = path.join(path.dirname(norun.launcher), "austere-axi-task.xml");
  await assert.rejects(installService({}, norun.ctx), (err: Error) => {
    assert.match(err.message, /Nothing was changed: the task it registered was removed\./);
    assert.ok(xmlNamed(err.message).includes(`${xmlFile} could not be removed`), err.message);
    return true;
  });
  assert.equal(norun.machine.task, null);
  assert.ok(norun.calls.includes(`schtasks /Delete /TN ${OWN} /F`));
  // It runs: installed, with a note about the file.
  const ok = windowsMachine({ xmlStuck: true });
  const r = await installService({}, ok.ctx);
  assert.equal(r.status, "installed");
  assert.match(
    String(r.notes),
    /austere-axi-task-[0-9a-f]{12}\.xml could not be removed .*; delete it/,
  );
  // A file of the owner's beside the launcher, under any name install once used, is not touched.
  const theirs = windowsMachine();
  const dir = path.dirname(theirs.launcher);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "austere-axi-task.xml"), "mine");
  assert.equal((await installService({}, theirs.ctx)).status, "installed");
  assert.equal(fs.readFileSync(path.join(dir, "austere-axi-task.xml"), "utf8"), "mine");
  assert.deepEqual(fs.readdirSync(dir).sort(), ["austere-axi-service.cjs", "austere-axi-task.xml"]);
});

test("re-install on Windows ends the running task first, keeps the launcher's port and added variables, and backs it up", async () => {
  const m = windowsMachine();
  await installService({ port: 5000 }, m.ctx);
  const text = fs.readFileSync(m.launcher, "utf8");
  fs.writeFileSync(
    m.launcher,
    text.replace('"env":{', '"env":{"HTTPS_PROXY":"http://proxy:3128",'),
  );
  const r = await installService({ linkUrl: "https://austere.example.com" }, m.ctx);
  assert.equal(r.port, 5000);
  assert.deepEqual(r.kept, ["HTTPS_PROXY=http://proxy:3128"]);
  assert.deepEqual(r.backups, [`${m.launcher}.bak`]);
  assert.deepEqual((r.ran as string[]).slice(0, 2), [
    "Stop-Process -Force -Id 7000,7001,7002",
    `schtasks /End /TN ${OWN}`,
  ]);
  const now = launcherSettings(fs.readFileSync(m.launcher, "utf8"));
  assert.deepEqual(
    [now.port, now.linkUrl, now.kept.length],
    [5000, "https://austere.example.com", 1],
  );
  // Another state dir's CLI does not repoint it.
  const other = { ...m.ctx, stateDir: path.join(m.ctx.home, "elsewhere") };
  await assert.rejects(installService({}, other), /serves the state dir .* or add --force/);
});

test("uninstall on Windows ends the task's processes, deletes the task and removes the launcher; a task it did not write is left alone", async () => {
  const m = windowsMachine();
  assert.equal(uninstallService(m.ctx).status, "not installed");
  await installService({}, m.ctx);
  assert.throws(() => uninstallService({ ...m.ctx, isTTY: false }), /needs the user at a terminal/);
  m.calls.length = 0;
  const r = uninstallService(m.ctx);
  assert.equal(r.status, "uninstalled");
  assert.deepEqual(r.ran, [
    "Stop-Process -Force -Id 7000,7001,7002",
    `schtasks /End /TN ${OWN}`,
    `schtasks /Delete /TN ${OWN} /F`,
  ]);
  assert.equal(m.machine.task, null);
  assert.equal(fs.existsSync(path.dirname(m.launcher)), false);
  const hand = windowsMachine({
    legacy: { xml: HAND_TASK_XML, state: 4, enabled: true, pids: [6000] },
  });
  const left = uninstallService(hand.ctx);
  assert.equal(left.status, "not installed");
  assert.match(
    String(left.note),
    /\\austere-axi was not written by `austere-axi server install`; it was left alone/,
  );
  assert.deepEqual(hand.calls, ["powershell task-info"]);
});

test("uninstall on Windows removes nothing while the server it ran still runs; a process that already exited is fine", async () => {
  // Stop-Process is refused: /End ends conhost, the launcher and the server stay. Nothing goes.
  const m = windowsMachine();
  await installService({}, m.ctx);
  m.machine.denyEnd = true;
  assert.throws(
    () => uninstallService(m.ctx),
    (err: Error) => {
      assert.match(
        err.message,
        /did not stop: pid 7001 \(node\.exe\), pid 7002 \(node\.exe\) still run \(`Stop-Process -Force -Id 7000` \(conhost\.exe\) failed: Access is denied\.; `Stop-Process -Force -Id 7001` \(node\.exe\) failed: Access is denied\.; `Stop-Process -Force -Id 7002` \(node\.exe\) failed: Access is denied\.\)\. End them with `taskkill \/F \/PID 7001 \/PID 7002` or in Task Manager/,
      );
      assert.match(err.message, /Nothing was removed: the task and .* are still there/);
      return true;
    },
  );
  assert.ok(m.machine.task, "the task is still registered");
  assert.ok(fs.existsSync(m.launcher), "the launcher is still there");
  assert.ok(!m.calls.some((c) => c.startsWith("schtasks /Delete")));
  // Again: /End ended conhost, so the task says it runs nothing, but the server still runs. The
  // stop remembers it, by pid and start time, and still removes nothing.
  assert.equal(m.machine.task?.pids.length, 0, "the task runs nothing now");
  assert.throws(() => uninstallService(m.ctx), /did not stop: pid 7001 \(node\.exe\)/);
  assert.ok(m.machine.task, "still registered");
  const stopping = path.join(path.dirname(m.launcher), "austere-axi-service.stopping.json");
  assert.deepEqual(
    JSON.parse(fs.readFileSync(stopping, "utf8")).map((p: { task: string; pid: number }) => [
      p.task,
      p.pid,
    ]),
    [
      [OWN, 7001],
      [OWN, 7002],
    ],
  );
  // Meanwhile the server exited and another process got its pid: the same pid, another start time.
  m.machine.procs.set(7002, { started: 999_999, parent: 0 });
  // Once Stop-Process works, the next uninstall ends those processes first, then removes the task.
  m.machine.denyEnd = false;
  const done = uninstallService(m.ctx);
  assert.equal(done.status, "uninstalled");
  // The reused pid is not asked to end.
  assert.deepEqual(done.ran, ["Stop-Process -Force -Id 7001", `schtasks /Delete /TN ${OWN} /F`]);
  assert.ok(!m.machine.procs.has(7001), "the launcher that survived is ended");
  assert.equal(m.machine.procs.get(7002)?.started, 999_999, "and it still runs");
  assert.equal(m.machine.task, null);
  assert.equal(
    fs.existsSync(path.join(path.dirname(m.launcher), "austere-axi-service.stopping.json")),
    false,
  );
  // Stop-Process says the process is gone, and it is: that is a stop.
  const gone = windowsMachine();
  await installService({}, gone.ctx);
  const goneRun = gone.ctx.run;
  gone.ctx.run = (cmd, args) => {
    const out = goneRun(cmd, args);
    if (cmd !== "powershell.exe" || psAsks(args) !== "powershell end-processes") return out;
    const { targets } = JSON.parse(out.stdout) as { targets: TaskProcess[] };
    const failed = targets.map((p) => ({ ...p, error: `Cannot find a process ${p.pid}.` }));
    return { ...out, stdout: JSON.stringify({ targets, failed }) };
  };
  const r = uninstallService(gone.ctx);
  assert.equal(r.status, "uninstalled");
  assert.equal(gone.machine.task, null);
  assert.ok(gone.calls.includes("powershell processes"), "it looked");
  // Task Scheduler does not answer: whether the server runs is not known, and nothing goes.
  const silent = windowsMachine();
  await installService({}, silent.ctx);
  const silentRun = silent.ctx.run;
  silent.ctx.run = (cmd, args) =>
    cmd === "powershell.exe"
      ? { code: 1, stdout: "", stderr: "Access is denied." }
      : silentRun(cmd, args);
  silent.calls.length = 0;
  assert.throws(
    () => uninstallService(silent.ctx),
    /Task Scheduler does not answer here \(.*Access is denied\.\); nothing was removed: whether the task .* still runs the server could not be checked/,
  );
  assert.ok(fs.existsSync(silent.launcher), "the launcher stays");
  assert.ok(silent.machine.task, "the task stays");
  assert.deepEqual(silent.calls, [], "nothing ran");
});

test("what a stop could not end is ended by the next stop of that task, a re-install's too, and by no other task's", async () => {
  // A restart cannot end the task's processes; /End ends conhost, and the task runs nothing now.
  const m = windowsMachine();
  await installService({}, m.ctx);
  m.machine.denyEnd = true;
  assert.throws(
    () => restartUnit(m.ctx, { supervisor: "schtasks", unit: OWN }),
    /did not stop: pid 7001 \(node\.exe\), pid 7002 \(node\.exe\) still run/,
  );
  assert.equal(m.machine.task?.pids.length, 0);
  // A re-install ends them before it replaces the launcher they run, though the task runs nothing.
  m.machine.denyEnd = false;
  const r = await installService({}, m.ctx);
  assert.equal(r.status, "installed");
  assert.equal((r.ran as string[])[0], "Stop-Process -Force -Id 7001,7002");
  assert.ok(!(r.ran as string[]).includes(`schtasks /End /TN ${OWN}`), "no instance to end");
  const stopping = path.join(path.dirname(m.launcher), "austere-axi-service.stopping.json");
  assert.equal(fs.existsSync(stopping), false);

  // Another task's leftovers (a failed stop of \austere-axi left its launcher) are that task's.
  m.machine.procs.set(6001, { started: 5, parent: 0 });
  const legacyLeft = { task: LEGACY, pid: 6001, name: "node.exe", started: 5 };
  fs.writeFileSync(stopping, JSON.stringify([legacyLeft]));
  const own = restartUnit(m.ctx, { supervisor: "schtasks", unit: OWN });
  assert.equal(own[0], "Stop-Process -Force -Id 7000,7001,7002");
  assert.ok(!own.some((l) => l.includes("6001")), own.join("\n"));
  assert.ok(m.machine.procs.has(6001));
  assert.deepEqual(JSON.parse(fs.readFileSync(stopping, "utf8")), [legacyLeft]);
  // A stop of \austere-axi ends it (registered: Task Scheduler runs no task that is not).
  m.machine.legacy = { xml: HAND_TASK_XML, state: 3, enabled: true, pids: [] };
  assert.equal(
    restartUnit(m.ctx, { supervisor: "schtasks", unit: LEGACY })[0],
    "Stop-Process -Force -Id 6001",
  );
  assert.ok(!m.machine.procs.has(6001));
  assert.equal(fs.existsSync(stopping), false);

  // A re-install that fails starts again only a task whose running instance it ended.
  const idle = windowsMachine({ refuse: "schtasks /Run" });
  const lone = windowsMachine();
  await installService({}, lone.ctx);
  fs.mkdirSync(path.dirname(idle.launcher), { recursive: true });
  fs.copyFileSync(lone.launcher, idle.launcher);
  idle.machine.task = { ...(lone.machine.task as FakeTask), state: 3, pids: [] };
  await assert.rejects(installService({}, idle.ctx), /the task it replaced is back/);
  assert.equal(idle.calls.filter((c) => c.startsWith("schtasks /Run")).length, 1);
});

test("install stops what a task runs once the owner said yes: one started while they were asked too", async () => {
  const m = windowsMachine();
  await installService({}, m.ctx);
  // Stopped when install asks Task Scheduler about it.
  m.machine.task = { ...(m.machine.task as FakeTask), state: 3, pids: [] };
  m.machine.procs.clear();
  // Started from another terminal while the owner reads the plan.
  m.ctx.confirm = async (q) => {
    m.asked.push(q);
    m.ctx.run("schtasks", ["/Run", "/TN", OWN]);
    return true;
  };
  const r = await installService({ port: 5000 }, m.ctx);
  assert.equal(r.status, "installed");
  assert.deepEqual((r.ran as string[]).slice(0, 2), [
    "Stop-Process -Force -Id 7000,7001,7002",
    `schtasks /End /TN ${OWN}`,
  ]);
});

test("install replaces no task whose definition changed while the owner was asked", async () => {
  // Its own task, replaced by a hand-written one while the owner reads the plan.
  const m = windowsMachine();
  await installService({}, m.ctx);
  const launcher = fs.readFileSync(m.launcher, "utf8");
  m.calls.length = 0;
  m.ctx.confirm = async (q) => {
    m.asked.push(q);
    m.machine.task = { xml: HAND_TASK_XML, state: 3, enabled: true, pids: [] };
    return true;
  };
  await assert.rejects(
    installService({ port: 5000 }, m.ctx),
    new RegExp(
      `the scheduled task ${escapeRegExp(OWN)} was changed while you were asked.*Nothing was changed: no task was registered`,
    ),
  );
  assert.equal(m.machine.task?.xml, HAND_TASK_XML, "the owner's task stays");
  assert.ok(!m.calls.some((c) => /^schtasks \/(?:Create|End|Delete)/.test(c)), m.calls.join("\n"));
  assert.equal(fs.readFileSync(m.launcher, "utf8"), launcher, "the launcher stays");
  assert.deepEqual(fs.readdirSync(path.dirname(m.launcher)).sort(), ["austere-axi-service.cjs"]);
  // No task when asked, one registered at its path since: not replaced either.
  const fresh = windowsMachine({ task: null });
  fresh.ctx.confirm = async (q) => {
    fresh.asked.push(q);
    fresh.machine.task = { xml: HAND_TASK_XML, state: 3, enabled: true, pids: [] };
    return true;
  };
  await assert.rejects(installService({}, fresh.ctx), /was registered while you were asked/);
  assert.equal(fresh.machine.task?.xml, HAND_TASK_XML);
  assert.equal(fs.existsSync(fresh.launcher), false, "no launcher written");
});

test("install checks every task and the launcher before it stops any: a change found stops nothing", async () => {
  // The legacy task changes while the owner reads the plan: the running task is not stopped first.
  const m = windowsMachine();
  await installService({}, m.ctx);
  const own = m.machine.task as FakeTask;
  m.machine.legacy = { xml: own.xml, state: 3, enabled: true, pids: [] };
  m.calls.length = 0;
  m.ctx.confirm = async (q) => {
    m.asked.push(q);
    m.machine.legacy = { xml: `${own.xml}<!-- edited -->`, state: 3, enabled: true, pids: [] };
    return true;
  };
  await assert.rejects(
    installService({ port: 5000 }, m.ctx),
    new RegExp(`the scheduled task ${escapeRegExp(LEGACY)} was changed while you were asked`),
  );
  assert.ok(!m.calls.some((c) => /^(?:Stop-Process|schtasks \/End)/.test(c)), m.calls.join("\n"));
  assert.ok(m.machine.task?.pids.length, "the running task still runs");

  // The launcher is replaced while the owner reads the plan: not overwritten, nothing stopped.
  const l = windowsMachine();
  await installService({}, l.ctx);
  l.calls.length = 0;
  l.ctx.confirm = async (q) => {
    l.asked.push(q);
    fs.writeFileSync(l.launcher, "// the owner's own launcher\n");
    return true;
  };
  await assert.rejects(installService({ port: 5000 }, l.ctx), /was changed while you were asked/);
  assert.equal(fs.readFileSync(l.launcher, "utf8"), "// the owner's own launcher\n");
  assert.ok(!l.calls.some((c) => /^(?:Stop-Process|schtasks \/End)/.test(c)), l.calls.join("\n"));

  // None when asked, one written since: not overwritten either.
  const fresh = windowsMachine({ task: null });
  fresh.ctx.confirm = async (q) => {
    fresh.asked.push(q);
    fs.mkdirSync(path.dirname(fresh.launcher), { recursive: true });
    fs.writeFileSync(fresh.launcher, "// written meanwhile\n");
    return true;
  };
  await assert.rejects(installService({}, fresh.ctx), /was written while you were asked/);
  assert.equal(fs.readFileSync(fresh.launcher, "utf8"), "// written meanwhile\n");
});

test("a stop checks what it found below the task's processes too: one it could not end is not stopped", async () => {
  // Task Scheduler is asked before the launcher has started the server (7002): the stop finds it
  // below the launcher, and cannot end it.
  const m = windowsMachine({ refuse: "Stop-Process -Force -Id 7002" });
  await installService({}, m.ctx);
  const run = m.ctx.run;
  m.ctx.run = (cmd, args) => {
    const out = run(cmd, args);
    if (cmd !== "powershell.exe" || psAsks(args) !== "powershell task-info") return out;
    const info = JSON.parse(out.stdout) as { tree: TaskProcess[] };
    info.tree = info.tree.filter((p) => p.pid !== 7002);
    return { ...out, stdout: JSON.stringify(info) };
  };
  assert.throws(
    () => uninstallService(m.ctx),
    /did not stop: pid 7002 \(node\.exe\) still runs \(`Stop-Process -Force -Id 7002` \(node\.exe\) failed: Access is denied\.\)/,
  );
  assert.ok(m.machine.task, "the task is still registered");
  assert.ok(fs.existsSync(m.launcher), "and the launcher is there");
  const stopping = path.join(path.dirname(m.launcher), "austere-axi-service.stopping.json");
  assert.deepEqual(
    JSON.parse(fs.readFileSync(stopping, "utf8")).map((p: { pid: number }) => p.pid),
    [7002],
    "kept for the next stop",
  );
});

test("uninstall keeps the launcher while a task it did not write still runs it", async () => {
  const m = windowsMachine();
  await installService({}, m.ctx);
  // The owner edited the task's description: the marker is gone, the action is the same.
  const xml = (m.machine.task as FakeTask).xml.replace(/<Description>[\s\S]*?<\/Description>/, "");
  assert.notEqual(xml, (m.machine.task as FakeTask).xml);
  m.machine.task = { ...(m.machine.task as FakeTask), xml };
  m.calls.length = 0;
  assert.throws(
    () => uninstallService(m.ctx),
    new RegExp(
      `the scheduled task ${escapeRegExp(OWN)} runs .*austere-axi-service\\.cjs, but \`austere-axi server install\` did not write it; nothing was removed`,
    ),
  );
  assert.ok(fs.existsSync(m.launcher), "the launcher stays");
  assert.ok(m.machine.task, "and so does the task");
  assert.deepEqual(m.calls, ["powershell task-info"]);
});

test("uninstall keeps the launcher while a task it did not write runs it in a later action", async () => {
  const m = windowsMachine();
  await installService({}, m.ctx);
  // The owner edited the task: the marker is gone, and a setup command now runs before the launcher.
  const xml = (m.machine.task as FakeTask).xml
    .replace(/<Description>[\s\S]*?<\/Description>/, "")
    .replace(
      "<Exec>",
      "<Exec><Command>cmd.exe</Command><Arguments>/c echo setup</Arguments></Exec><Exec>",
    );
  assert.equal(taskRunsLauncher(xml, m.launcher), false, "its first action is not the launcher");
  m.machine.task = { ...(m.machine.task as FakeTask), xml };
  m.calls.length = 0;
  assert.throws(
    () => uninstallService(m.ctx),
    /runs .*austere-axi-service\.cjs, but `austere-axi server install` did not write it; nothing was removed/,
  );
  assert.ok(fs.existsSync(m.launcher), "the launcher stays");
  assert.ok(m.machine.task, "and so does the task");
});

test("the stop script counts a process still there 5 seconds after Kill() as one it could not end", () => {
  // Kill() returns before the process has exited: the script waits on the same handle. (Text only:
  // no process here outlives Kill(), so the branch is read, not run.)
  const script = endProcessesScript([{ pid: 7001, name: "node.exe", started: 1234 }]);
  const after = script.slice(script.indexOf("$h.Kill()"));
  assert.match(
    after,
    /^\$h\.Kill\(\)\r?\n(?:\s*#.*\r?\n)*\s*if \(-not \$h\.WaitForExit\(5000\)\) \{ \$failed \+= \[ordered\]@\{ pid = \$t\.pid;[^}]*error = 'it did not exit within 5 seconds of being ended' \} \}/,
  );
});

test("install acts on the machine as it is once the owner said yes, not as it was when they were asked", async () => {
  // The task runs when install asks about it. While the owner reads the plan its processes exit
  // and conhost's pid goes to an unrelated process (their editor): install ends nothing of it.
  const m = windowsMachine();
  await installService({}, m.ctx);
  m.ctx.confirm = async (q) => {
    m.asked.push(q);
    m.machine.task = { ...(m.machine.task as FakeTask), state: 3, pids: [] };
    m.machine.procs.clear();
    m.machine.procs.set(7000, { started: 50_000, parent: 0 });
    return true;
  };
  const r = await installService({ port: 5000 }, m.ctx);
  assert.equal(r.status, "installed");
  assert.deepEqual(
    (r.ran as string[]).filter((c) => !c.startsWith("schtasks /Create")),
    [`schtasks /Run /TN ${OWN}`],
  );
  assert.equal(m.machine.procs.get(7000)?.started, 50_000, "the editor still runs");
  assert.deepEqual(m.machine.task?.pids, [7010]);

  // A command that needs a server starts the task after install stopped it, before /Run, with the
  // launcher it read then: /Run would leave that instance be. It is stopped, and the new one answers.
  const late = windowsMachine();
  await installService({}, late.ctx);
  const run = late.ctx.run;
  let early = 0;
  late.ctx.run = (cmd, args) => {
    const out = run(cmd, args);
    if (cmd === "schtasks" && args[0] === "/Create" && !early) {
      run("schtasks", ["/Run", "/TN", OWN]);
      early = late.machine.procs.get(7000)?.started ?? 0;
    }
    return out;
  };
  const again = await installService({ linkUrl: "https://new.example.com" }, late.ctx);
  assert.equal(again.status, "installed");
  const ran = again.ran as string[];
  assert.deepEqual(ran.slice(ran.findIndex((c) => c.startsWith("schtasks /Create")) + 1), [
    "Stop-Process -Force -Id 7000,7001,7002",
    `schtasks /End /TN ${OWN}`,
    `schtasks /Run /TN ${OWN}`,
  ]);
  assert.ok(early > 0 && late.machine.procs.get(7000)?.started !== early, "a new instance runs");
});

test("a stop never keeps a process whose start time is not known: a later stop could end another process with its pid", async () => {
  const m = windowsMachine();
  await installService({}, m.ctx);
  const stopping = path.join(path.dirname(m.launcher), "austere-axi-service.stopping.json");
  const run = m.ctx.run;
  // Task Scheduler names the task's processes, but not when they started.
  m.ctx.run = (cmd, args) => {
    const out = run(cmd, args);
    if (cmd !== "powershell.exe" || psAsks(args) !== "powershell task-info") return out;
    const info = JSON.parse(out.stdout) as { tree: TaskProcess[] };
    info.tree = info.tree.map((p) => ({ ...p, started: 0 }));
    return { ...out, stdout: JSON.stringify(info) };
  };
  assert.throws(
    () => restartUnit(m.ctx, { supervisor: "schtasks", unit: OWN }),
    /did not stop: pid 7001 \(node\.exe\), pid 7002 \(node\.exe\) still run \(.*its start time is not known/,
  );
  assert.ok(m.machine.procs.has(7001), "not ended without its start time");
  assert.equal(fs.existsSync(stopping), false, "and not kept");
  // No tree at all (its process exited as it was asked about), and ending is refused: nothing is kept.
  m.machine.task = { ...(m.machine.task as FakeTask), state: 4, pids: [7000] };
  m.machine.denyEnd = true;
  m.ctx.run = (cmd, args) => {
    const out = run(cmd, args);
    if (cmd !== "powershell.exe" || psAsks(args) !== "powershell task-info") return out;
    return { ...out, stdout: JSON.stringify({ ...JSON.parse(out.stdout), tree: [] }) };
  };
  restartUnit(m.ctx, { supervisor: "schtasks", unit: OWN });
  assert.equal(fs.existsSync(stopping), false);
  // A record with no start time (an earlier version wrote those) is not a process to end.
  m.machine.denyEnd = false;
  m.ctx.run = run;
  m.machine.procs.set(6001, { started: 5, parent: 0 });
  fs.writeFileSync(
    stopping,
    JSON.stringify([{ task: OWN, pid: 6001, name: "node.exe", started: 0 }]),
  );
  const ran = restartUnit(m.ctx, { supervisor: "schtasks", unit: OWN });
  assert.ok(!ran.some((c) => c.includes("6001")), ran.join("\n"));
  assert.ok(m.machine.procs.has(6001));
});

test("a CLI on Windows does not start a disabled task, and says how to enable it", async () => {
  const m = windowsMachine();
  await installService({}, m.ctx);
  const enable = `Enable it with \`schtasks /Change /TN ${OWN} /ENABLE\`, then \`austere-axi server restart\` starts it; or \`austere-axi server uninstall\` removes the service.`;
  // Disabled while it runs: a restart would end it and could not start it again.
  m.machine.task = { ...(m.machine.task as FakeTask), enabled: false };
  m.calls.length = 0;
  assert.throws(
    () => startInstalledService(m.ctx, STATE, 4388, { restart: true }),
    (err: Error) => {
      assert.equal(
        err.message,
        `the installed service was not started: its scheduled task ${OWN} is disabled. ${enable}`,
      );
      return true;
    },
  );
  assert.throws(
    () => restartUnit(m.ctx, { supervisor: "schtasks", unit: OWN }),
    (err: Error) => err.message === `the scheduled task ${OWN} is disabled. ${enable}`,
  );
  assert.deepEqual(
    m.calls,
    ["powershell task-info", "powershell task-info"],
    "nothing ended or run",
  );
  assert.ok(m.machine.procs.has(7002), "its server still runs");
  // Stopped: not started either.
  m.machine.task = { ...(m.machine.task as FakeTask), state: 1, pids: [] };
  assert.throws(() => startInstalledService(m.ctx, STATE, 4388), /is disabled\. Enable it with/);
  assert.ok(!m.calls.some((c) => c.startsWith("schtasks")));
});

test("status on Windows: Task Scheduler's state and the launcher's, in the same words as the other platforms", async () => {
  assert.equal(taskState(4, "running"), "running");
  assert.equal(taskState(4, "waiting"), "failing to start");
  assert.equal(taskState(2, null), "starting");
  assert.equal(taskState(3, "gave up"), "failing to start");
  assert.equal(taskState(3, "stopped"), "stopped");
  assert.equal(taskState(1, null), "stopped");
  const m = windowsMachine();
  await installService({}, m.ctx);
  const server = {
    version: "0.28.0",
    pid: 7002,
    port: 4388,
    supervised: "schtasks" as const,
    unit: OWN,
  };
  const s = serviceStatus(m.ctx, server, "0.28.0");
  assert.deepEqual(
    [s.service, s.supervisor, s.unit, s.port, s.starts, s.server, s.next],
    [
      "running",
      "schtasks",
      m.launcher,
      4388,
      "at login",
      `v0.28.0, pid 7002, port 4388, run by ${OWN}`,
      undefined,
    ],
  );
  const stateFile = path.join(path.dirname(m.launcher), "austere-axi-service.state.json");
  // What the launcher of the instance that runs now (7001) said since it started counts. Its
  // start time is a FILETIME's (ms since 1601), the launcher's `at` Date.now()'s (ms since 1970).
  const launcherStarted = Date.now() + 11_644_473_600_000 - 60_000;
  m.machine.procs.set(7001, { started: launcherStarted, parent: 7000 });
  const said = (o: object): void =>
    fs.writeFileSync(stateFile, JSON.stringify({ code: 1, at: Date.now(), ...o }));
  said({ state: "waiting", pid: 7001 });
  assert.equal(serviceStatus(m.ctx, null, "0.28.0").service, "failing to start");
  assert.match(
    String(serviceStatus(m.ctx, null, "0.28.0").next),
    /It does not stay up\. See why: .*server\.log/,
  );
  // An earlier instance's launcher said it: another pid, the same pid before this one started, or no pid.
  said({ state: "waiting", pid: 6001 });
  assert.equal(serviceStatus(m.ctx, null, "0.28.0").service, "running");
  said({ state: "waiting", pid: 7001, at: launcherStarted - 11_644_473_600_000 - 1 });
  assert.equal(serviceStatus(m.ctx, null, "0.28.0").service, "running");
  said({ state: "waiting", pid: undefined });
  assert.equal(serviceStatus(m.ctx, null, "0.28.0").service, "running");
  // This instance's launcher waits to start the server again: a server that answers does not change that.
  said({ state: "waiting", pid: 7001 });
  assert.equal(serviceStatus(m.ctx, server, "0.28.0").service, "failing to start");
  m.machine.task = { ...(m.machine.task as FakeTask), state: 1, enabled: false, pids: [] };
  // The launcher gave up, then the owner disabled the task: server restart would refuse it, so enabling comes first.
  fs.writeFileSync(stateFile, JSON.stringify({ state: "gave up", code: 1 }));
  const gaveUp = serviceStatus(m.ctx, null, "0.28.0");
  assert.equal(gaveUp.service, "failing to start");
  assert.match(String(gaveUp.next), /see why: .*server\.log/);
  assert.match(
    String(gaveUp.next),
    new RegExp(
      `is disabled, so nothing starts it\\. Enable it with \`schtasks /Change /TN ${escapeRegExp(OWN)} /ENABLE\``,
    ),
  );
  fs.writeFileSync(stateFile, JSON.stringify({ state: "stopped", code: 0 }));
  const off = serviceStatus(m.ctx, null, "0.28.0");
  assert.deepEqual([off.service, off.starts], ["stopped", "not on its own (disabled)"]);
  // Nothing starts a disabled task, a command that needs a server included: the next step says how to enable it.
  assert.equal(
    off.next,
    `The scheduled task ${OWN} is disabled, so nothing starts it, a command that needs a server included. Enable it with \`schtasks /Change /TN ${OWN} /ENABLE\`, then \`austere-axi server restart\` starts it; or \`austere-axi server uninstall\` removes the service.`,
  );
  // An older server under the task is restarted with server restart.
  assert.match(
    String(serviceStatus(m.ctx, { ...server, version: "0.27.0" }, "0.28.0").next),
    /Restart it: austere-axi server restart/,
  );
  // A task that runs something else than the launcher (put back by hand) is not the launcher's.
  m.machine.task = { xml: HAND_TASK_XML, state: 3, enabled: true, pids: [] };
  const other = serviceStatus(m.ctx, null, "0.28.0");
  assert.match(
    String(other.service),
    new RegExp(
      `^not registered: the scheduled task ${escapeRegExp(OWN)} runs .*cli\\.mjs server --persist --port 5000, not the launcher$`,
    ),
  );
  assert.match(String(other.next), /`austere-axi server install` registers it again/);
  // Its own Enabled says nothing about the launcher: that one does not start at login.
  assert.equal(other.starts, "not on its own (not registered)");
  m.machine.task = null;
  const gone = serviceStatus(m.ctx, null, "0.28.0");
  assert.equal(gone.service, `not registered: the scheduled task ${OWN} is gone`);
  assert.equal(gone.starts, "not on its own (not registered)");
  assert.match(String(gone.next), /`austere-axi server install` registers it again/);
  m.ctx.run = () => ({ code: null, stdout: "", stderr: "spawnSync powershell.exe ENOENT" });
  const unknown = serviceStatus(m.ctx, null, "0.28.0");
  assert.deepEqual(
    [unknown.service, unknown.starts],
    ["unknown: Task Scheduler does not answer here", "unknown"],
  );
});

test("a CLI on Windows starts the installed task, and a restart ends its processes first", async () => {
  const m = windowsMachine();
  await installService({}, m.ctx);
  m.calls.length = 0;
  assert.equal(startInstalledService(m.ctx, STATE, 4388), true);
  assert.deepEqual(m.calls, ["powershell task-info", `schtasks /Run /TN ${OWN}`]);
  m.calls.length = 0;
  startInstalledService(m.ctx, STATE, 4388, { restart: true });
  assert.deepEqual(m.calls, [
    "powershell task-info",
    "powershell end-processes",
    `schtasks /End /TN ${OWN}`,
    `schtasks /Run /TN ${OWN}`,
  ]);
  assert.deepEqual(restartUnit(m.ctx, { supervisor: "schtasks", unit: OWN }), [
    "Stop-Process -Force -Id 7000,7001,7002",
    `schtasks /End /TN ${OWN}`,
    `schtasks /Run /TN ${OWN}`,
  ]);
  // A server that said it was supervised but not by which task: this user's own.
  assert.deepEqual(restartUnit(m.ctx, { supervisor: "schtasks", unit: defaultUnit("schtasks") }), [
    "Stop-Process -Force -Id 7000,7001,7002",
    `schtasks /End /TN ${OWN}`,
    `schtasks /Run /TN ${OWN}`,
  ]);
  assert.equal(restartHint({ supervisor: "schtasks", unit: OWN }), "austere-axi server restart");
  const refusing = windowsMachine({ refuse: "schtasks /Run" });
  fs.mkdirSync(path.dirname(refusing.launcher), { recursive: true });
  fs.copyFileSync(m.launcher, refusing.launcher);
  refusing.machine.task = {
    xml: taskXml({
      task: OWN,
      conhost: CONHOST,
      node: WIN_NODE,
      launcher: refusing.launcher,
      home: refusing.ctx.home,
      user: SID,
    }),
    state: 3,
    enabled: true,
    pids: [],
  };
  assert.throws(
    () => startInstalledService(refusing.ctx, STATE, 4388),
    new RegExp(
      `the installed service did not start: ERROR: Access is denied\\. \\(see why: schtasks /Query /TN ${escapeRegExp(OWN)} /V /FO LIST; remove it: austere-axi server uninstall\\)`,
    ),
  );
});

test("a CLI on Windows does not start a task that runs something else than the launcher, nor one that is gone", async () => {
  const m = windowsMachine();
  await installService({}, m.ctx);
  // The owner's task, put back by hand, runs its own command on its own port: the CLI would wait on the launcher's.
  m.machine.task = { xml: HAND_TASK_XML, state: 3, enabled: true, pids: [] };
  m.calls.length = 0;
  assert.throws(
    () => startInstalledService(m.ctx, STATE, 4388),
    new RegExp(
      `the installed service was not started: the scheduled task ${escapeRegExp(OWN)} runs .*cli\\.mjs server --persist --port 5000, not .*austere-axi-service\\.cjs\\. \`austere-axi server install\` registers it again`,
    ),
  );
  assert.deepEqual(m.calls, ["powershell task-info"]);
  m.machine.task = null;
  assert.throws(
    () => startInstalledService(m.ctx, STATE, 4388, { restart: true }),
    new RegExp(
      `its scheduled task ${escapeRegExp(OWN)} is not registered\\. \`austere-axi server install\` registers it again`,
    ),
  );
  assert.ok(!m.calls.some((c) => c.startsWith("schtasks")));
});

test("on Windows a server is the task's when a running task's process is among its parents and the task runs the austere server", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "austere-home-"));
  HOMES.push(home);
  const launcher = path.join(home, "austere-axi-service.cjs");
  fs.writeFileSync(
    launcher,
    windowsLauncher({ node: WIN_NODE, cli: WIN_CLI, port: 4388 }, "log", "state"),
  );
  const ours = taskXml({ task: OWN, conhost: CONHOST, node: WIN_NODE, launcher, home, user: SID });
  assert.equal(taskRunsTheServer(ours, WIN_CLI), true);
  assert.equal(taskRunsTheServer(HAND_TASK_XML, WIN_CLI), true);
  const terminal = HAND_TASK_XML.replace(
    /<Command>.*<\/Command>/,
    "<Command>wt.exe</Command>",
  ).replace(/<Arguments>.*<\/Arguments>/, "<Arguments>-w 0</Arguments>");
  assert.equal(taskRunsTheServer(terminal, WIN_CLI), false);
  const calls: string[] = [];
  const view = (
    chain: number[],
    jobs: { path: string; pid: number; xml: string }[],
  ): ProcessView => ({
    platform: "win32",
    uid: null,
    run: (cmd, args) => {
      calls.push(cmd === "powershell.exe" ? psAsks(args) : cmd);
      return { code: 0, stdout: JSON.stringify({ chain, jobs }), stderr: "" };
    },
    cgroup: () => null,
    script: () => WIN_CLI,
    ancestors: (pid) => [pid],
  });
  // server 7002, below the launcher 7001, below conhost 7000: the task's process.
  assert.deepEqual(
    serverUnit(7002, view([7002, 7001, 7000, 900], [{ path: OWN, pid: 7000, xml: ours }])),
    {
      supervisor: "schtasks",
      unit: OWN,
    },
  );
  assert.deepEqual(calls, ["powershell process-tasks"]);
  // A task written by hand under its own name counts too, and is named.
  assert.deepEqual(
    serverUnit(6000, view([6000, 900], [{ path: "\\My server", pid: 6000, xml: HAND_TASK_XML }])),
    {
      supervisor: "schtasks",
      unit: "\\My server",
    },
  );
  // A server started by hand in a terminal a task opened at logon is not that task's.
  assert.equal(
    serverUnit(7002, view([7002, 5000, 900], [{ path: "\\Terminal", pid: 5000, xml: terminal }])),
    null,
  );
  assert.equal(serverUnit(7002, view([7002, 900], [])), null);
  // PowerShell's JSON for one item is the item, not a list.
  assert.deepEqual(
    parseProcessTasks('{"chain":7002,"jobs":{"path":"\\\\x","pid":7000,"xml":null}}'),
    {
      chain: [7002],
      jobs: [{ path: "\\x", pid: 7000, xml: "" }],
    },
  );
  assert.equal(parseTaskInfo("not json"), null);
  assert.equal(parseTaskInfo('{"user":"S-1","found":false}'), null, "no path: not an answer");
  const info = parseTaskInfo(
    '{"found":true,"state":4,"enabled":true,"pids":7000,"tree":{"pid":7000,"name":"conhost.exe","started":12},"user":"S-1","path":"\\\\austere-axi-S-1","legacy":{"found":false,"pids":[],"tree":[]}}',
  );
  assert.deepEqual(
    [info?.path, info?.pids, info?.tree, info?.legacy?.found],
    ["\\austere-axi-S-1", [7000], [{ pid: 7000, name: "conhost.exe", started: 12 }], false],
  );
  // A Windows server asks Task Scheduler only when the launcher is there and it runs with
  // --persist, as the launcher and a hand-written task run it: every other start pays nothing.
  calls.length = 0;
  const local = fs.mkdtempSync(path.join(os.tmpdir(), "austere-local-"));
  HOMES.push(local);
  const asked = view([process.pid, 7001, 7000], [{ path: OWN, pid: 7000, xml: ours }]);
  assert.equal(detectUnit({ LOCALAPPDATA: local }, "win32", { persist: true, view: asked }), null);
  fs.mkdirSync(path.join(local, "austere-axi"));
  fs.copyFileSync(launcher, path.join(local, "austere-axi", "austere-axi-service.cjs"));
  assert.equal(detectUnit({ LOCALAPPDATA: local }, "win32", { view: asked }), null);
  assert.equal(detectUnit({ LOCALAPPDATA: local }, "win32", { persist: false, view: asked }), null);
  assert.deepEqual(calls, [], "a server a CLI starts does not ask");
  assert.deepEqual(detectUnit({ LOCALAPPDATA: local }, "win32", { persist: true, view: asked }), {
    supervisor: "schtasks",
    unit: OWN,
  });
  assert.deepEqual(calls, ["powershell process-tasks"]);
});

test("uninstall disables the unit and removes it", async () => {
  const { ctx, calls } = context();
  assert.equal(uninstallService(ctx).status, "not installed");
  await installService({}, ctx);
  calls.length = 0;
  const r = uninstallService(ctx);
  assert.equal(r.status, "uninstalled");
  assert.equal(fs.existsSync(unitPath(ctx.home)), false);
  assert.deepEqual(calls, [
    "systemctl --user disable --now austere-axi.service",
    "systemctl --user daemon-reload",
  ]);
});

/**
 * A machine with the unit `server install` writes for STATE, run by node at `<home>/bin/node`;
 * systemd's `show` answers `show`, loginctl says linger is `lingerValue`, launchctl print answers `print`.
 */
function statusMachine({
  show = "",
  lingerValue = "no",
  print = null,
  platform = "linux",
  node,
  stateDir = STATE,
}: {
  show?: string;
  lingerValue?: string;
  print?: string | null;
  platform?: NodeJS.Platform;
  node?: string;
  stateDir?: string;
} = {}) {
  const c = context({
    platform,
    run: (cmd, args): RunResult => {
      c.calls.push([cmd, ...args].join(" "));
      if (cmd === "loginctl") return { code: 0, stdout: `${lingerValue}\n`, stderr: "" };
      if (cmd === "systemctl" && args[1] === "show") return { code: 0, stdout: show, stderr: "" };
      if (cmd === "launchctl" && args[0] === "print")
        return print == null
          ? { code: 113, stdout: "", stderr: "Could not find service" }
          : { code: 0, stdout: print, stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  const bin = path.join(c.ctx.home, "bin", "node");
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(bin, "");
  const spec = { node: node ?? bin, cli: CLI, port: 4388, stateDir };
  const file =
    platform === "darwin"
      ? path.join(c.ctx.home, "Library", "LaunchAgents", "xyz.kasat.austere-axi.plist")
      : unitPath(c.ctx.home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    platform === "darwin" ? launchdPlist(spec, "/tmp/log") : systemdUnit(spec),
  );
  return c;
}

/**
 * What `server status` prints, with the temp HOME as `/HOME`, the state dir as `$STATE` and `/` for
 * a separator. The values are rewritten before format(), which escapes backslashes on Windows.
 */
const shown = (ctx: ServiceContext, out: object): string =>
  format(
    JSON.parse(
      JSON.stringify(out, (_k, v: unknown) =>
        typeof v === "string"
          ? v.replaceAll(STATE, "$STATE").replaceAll(ctx.home, "/HOME").replaceAll("\\", "/")
          : v,
      ),
    ) as object,
  );

const RUNNING = "ActiveState=active\nSubState=running\nUnitFileState=enabled\nMainPID=4242\n";
const SERVED = {
  version: "0.12.0",
  pid: 4242,
  port: 4388,
  supervised: "systemd" as const,
  unit: "austere-axi.service",
};

test("status snapshot: running, starts at login, linger off says what logout does", () => {
  const { ctx } = statusMachine({ show: RUNNING });
  assert.equal(
    shown(ctx, serviceStatus(ctx, SERVED, "0.12.0")),
    [
      "service: running",
      "supervisor: systemd",
      "unit: /HOME/.config/systemd/user/austere-axi.service",
      "port: 4388",
      "starts: at login",
      "linger: off",
      "server: v0.12.0, pid 4242, port 4388, run by austere-axi.service",
      'note: "linger is off: systemd starts the service when you log in and stops it when your last session ends (you log out, or the last ssh connection closes). Run `loginctl enable-linger` once to keep it running without a session and start it at boot."',
    ].join("\n"),
  );
});

test("status snapshot: a unit that restarts in a loop is failing to start, with linger on it starts at boot", () => {
  const { ctx } = statusMachine({
    show: "ActiveState=activating\nSubState=auto-restart\nUnitFileState=enabled\n",
    lingerValue: "yes",
  });
  assert.equal(
    shown(ctx, serviceStatus(ctx, null, "0.12.0")),
    [
      "service: failing to start",
      "supervisor: systemd",
      "unit: /HOME/.config/systemd/user/austere-axi.service",
      "port: 4388",
      "starts: at boot",
      "linger: on",
      "server: not running",
      'next: "It does not stay up. See why: journalctl --user -u austere-axi.service -n 50; then `austere-axi server restart`."',
    ].join("\n"),
  );
  // A unit that hit its start limit says the same; one that is only starting says so.
  const failed = statusMachine({
    show: "ActiveState=failed\nSubState=failed\nUnitFileState=enabled\n",
    lingerValue: "yes",
  }).ctx;
  assert.equal(serviceStatus(failed, null, "0.12.0").service, "failing to start");
  const starting = statusMachine({
    show: "ActiveState=activating\nSubState=start\nUnitFileState=enabled\n",
    lingerValue: "yes",
  }).ctx;
  assert.equal(serviceStatus(starting, null, "0.12.0").service, "starting");
});

test("status snapshot: stopped and disabled, and how to start it", () => {
  const { ctx } = statusMachine({
    show: "ActiveState=inactive\nSubState=dead\nUnitFileState=disabled\n",
    lingerValue: "yes",
  });
  assert.equal(
    shown(ctx, serviceStatus(ctx, null, "0.12.0")),
    [
      "service: stopped",
      "supervisor: systemd",
      "unit: /HOME/.config/systemd/user/austere-axi.service",
      "port: 4388",
      "starts: not on its own (disabled)",
      "linger: on",
      "server: not running",
      'next: "Start it: `austere-axi server restart` (the next command that needs a server starts it too)."',
    ].join("\n"),
  );
});

test("status: a supervised server on an older version is restarted with server restart", () => {
  const { ctx } = statusMachine({ show: RUNNING, lingerValue: "yes" });
  const s = serviceStatus(ctx, { ...SERVED, version: "0.0.1" }, "0.0.2");
  assert.equal(
    s.next,
    "The server runs v0.0.1 and this CLI is v0.0.2. Restart it: austere-axi server restart",
  );
  // A launchd agent whose label was not found is restarted by hand.
  const mac = statusMachine({ platform: "darwin", print: "\tstate = running\n\tpid = 4242\n" }).ctx;
  assert.match(
    String(
      serviceStatus(
        mac,
        { version: "0.0.1", pid: 4242, port: 4388, supervised: "launchd" },
        "0.0.2",
      ).next,
    ),
    /Restart it: launchctl kickstart -k gui\/501\/<launchd-label> \(`launchctl list` shows the label\)/,
  );
});

test("status snapshot: a unit for another state dir is named, and its state is not reported as this one's", () => {
  const { ctx, calls } = statusMachine({ show: RUNNING, stateDir: "/home/ana/.austere-axi" });
  calls.length = 0;
  assert.equal(
    shown(ctx, serviceStatus(ctx, null, "0.12.0")),
    [
      "service: not installed for this state dir",
      "supervisor: systemd",
      "unit: /HOME/.config/systemd/user/austere-axi.service",
      "server: not running",
      `note: "that unit serves ${path.resolve("/home/ana/.austere-axi").replaceAll("\\", "/")}, and this CLI uses $STATE; its state is not this state dir's."`,
    ].join("\n"),
  );
  assert.deepEqual(calls, [], "the real unit's state is not asked for");
});

test("status snapshot: launchd agent running, then failing after a failed exit", () => {
  const { ctx } = statusMachine({ platform: "darwin", print: "\tstate = running\n\tpid = 4242\n" });
  assert.equal(
    shown(
      ctx,
      serviceStatus(
        ctx,
        { ...SERVED, supervised: "launchd", unit: "xyz.kasat.austere-axi" },
        "0.12.0",
      ),
    ),
    [
      "service: running",
      "supervisor: launchd",
      "unit: /HOME/Library/LaunchAgents/xyz.kasat.austere-axi.plist",
      "port: 4388",
      "starts: at login",
      "server: v0.12.0, pid 4242, port 4388, run by xyz.kasat.austere-axi",
    ].join("\n"),
  );
  const failing = statusMachine({
    platform: "darwin",
    print: "\tstate = not running\n\tlast exit code = 1\n",
  }).ctx;
  assert.equal(serviceStatus(failing, null, "0.12.0").service, "failing to start");
  assert.equal(
    serviceStatus(
      statusMachine({ platform: "darwin", print: "\tstate = spawn scheduled\n" }).ctx,
      null,
      "0.12.0",
    ).service,
    "failing to start",
  );
  const unloaded = statusMachine({ platform: "darwin" }).ctx;
  assert.equal(serviceStatus(unloaded, null, "0.12.0").service, "stopped");
});

test("status warns when the unit runs node from a folder of one release, and when that node is gone", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "austere-node-"));
  HOMES.push(home);
  const versioned = path.join(home, "node-v24.22.3-linux-x64", "bin", "node");
  fs.mkdirSync(path.dirname(versioned), { recursive: true });
  fs.writeFileSync(versioned, "");
  const { ctx } = statusMachine({ show: RUNNING, lingerValue: "yes", node: versioned });
  assert.deepEqual(serviceStatus(ctx, SERVED, "0.12.0").warnings, [nodeWarning(versioned)]);
  const gone = statusMachine({
    show: RUNNING,
    lingerValue: "yes",
    node: "/opt/node-v24.0.0-linux-x64/bin/node",
  }).ctx;
  assert.deepEqual(serviceStatus(gone, SERVED, "0.12.0").warnings, [
    "the unit runs node from /opt/node-v24.0.0-linux-x64/bin/node, which is not there any more: the service cannot start. Run `austere-axi server install` again.",
  ]);
});

test("a CLI never replaces a supervised server; it says how to restart the unit", () => {
  const h = (over: Partial<ServerHealth>): ServerHealth => ({
    name: "austere-axi",
    version: "0.10.0",
    pid: 1,
    port: 4388,
    stateDir: STATE,
    listen: [],
    persist: true,
    ...over,
  });
  const noUnit = (): null => null;
  assert.deepEqual(serverAction(h({}), "0.10.0", noUnit), { action: "use" });
  assert.deepEqual(serverAction(h({}), "0.11.0", noUnit), { action: "replace" });
  assert.deepEqual(serverAction(h({ legacy: true }), "0.10.0", noUnit), { action: "replace" });
  assert.deepEqual(serverAction(h({ supervised: "systemd" }), "0.11.0", noUnit), {
    action: "restart-unit",
    unit: { supervisor: "systemd", unit: "austere-axi.service" },
  });
  // The unit's name comes from the server, so the hint restarts the unit that runs it.
  assert.deepEqual(
    serverAction(h({ supervised: "systemd", unit: "austere.service" }), "0.11.0", noUnit),
    { action: "restart-unit", unit: { supervisor: "systemd", unit: "austere.service" } },
  );
  assert.deepEqual(serverAction(h({ supervised: "launchd" }), "0.10.0", noUnit), { action: "use" });
  // A launchd server whose label the system would not name: never replaced, and no label is guessed.
  assert.deepEqual(serverAction(h({ supervised: "launchd" }), "0.11.0", noUnit), {
    action: "restart-unit",
    unit: { supervisor: "launchd", unit: "<launchd-label>" },
  });
  assert.equal(restartCommand("systemd"), "systemctl --user restart austere-axi.service");
  assert.equal(
    restartCommand("launchd", 501),
    "launchctl kickstart -k gui/501/xyz.kasat.austere-axi",
  );
  assert.equal(
    restartCommand("systemd", 501, "austere.service"),
    "systemctl --user restart austere.service",
  );
});

// What `systemctl --user show <unit> --property=ExecStart --property=MainPID` printed on Linux for a
// running hand-written unit (the old README's shape, a global install), paths renamed.
const HAND_WRITTEN_CLI = "/home/ana/.npm-global/lib/node_modules/austere-axi/dist/cli.mjs";
const HAND_WRITTEN_SHOW = `MainPID=4242
ExecStart={ path=/usr/bin/node ; argv[]=/usr/bin/node ${HAND_WRITTEN_CLI} server --port 4388 ; ignore_errors=no ; start_time=[Tue 2026-11-17 05:13:25 UTC] ; stop_time=[n/a] ; pid=4242 ; code=(null) ; status=0/0 }
`;
const UNIT_CGROUP =
  "0::/user.slice/user-1000.slice/user@1000.service/app.slice/austere-axi.service\n";

/** A machine where pid 4242 is the main process of the unit `show` describes, and 4243 is its child. */
function processView(over: Partial<ProcessView> = {}): ProcessView {
  return {
    platform: "linux",
    uid: 1000,
    run: (cmd, args) =>
      cmd === "systemctl" && args[1] === "show"
        ? { code: 0, stdout: HAND_WRITTEN_SHOW, stderr: "" }
        : { code: 1, stdout: "", stderr: "" },
    cgroup: () => UNIT_CGROUP,
    script: () => HAND_WRITTEN_CLI,
    ancestors: (pid) => (pid === 4243 ? [4243, 4242, 1] : [pid, 1]),
    ...over,
  };
}

test("the real systemctl show text of a hand-written unit names its command and main pid", () => {
  const job = parseSystemdShow(HAND_WRITTEN_SHOW);
  assert.equal(job.pid, 4242);
  assert.ok(runsTheServer(job.command, HAND_WRITTEN_CLI), job.command);
  assert.equal(unitInCgroup(UNIT_CGROUP), "austere-axi.service");
});

test("a server from before 0.12 that sits in a unit's cgroup is the unit's: restart it, never replace it", () => {
  // 0.10.4 does not report `supervised`; the system says a unit runs it.
  const old: ServerHealth = {
    name: "austere-axi",
    version: "0.10.4",
    pid: 4242,
    port: 4388,
    stateDir: STATE,
    listen: ["127.0.0.1"],
    persist: false,
  };
  assert.deepEqual(
    serverAction(old, "0.12.0", () => serverUnit(old.pid, processView())),
    { action: "restart-unit", unit: { supervisor: "systemd", unit: "austere-axi.service" } },
  );
  // Below the unit's main process (npx runs it so) counts too; the version does not matter.
  assert.deepEqual(
    serverAction({ ...old, pid: 4243, legacy: true }, "0.12.0", () =>
      serverUnit(4243, processView()),
    ),
    { action: "restart-unit", unit: { supervisor: "systemd", unit: "austere-axi.service" } },
  );
});

// `launchctl list` and `launchctl print gui/501/<label>` on macOS: the user's agents and what runs under them.
const LAUNCHCTL_LIST = `PID\tStatus\tLabel
-\t0\tcom.apple.Spotlight
812\t0\tapplication.com.apple.Terminal.1234.5678
901\t0\tcom.ana.review-server
-\t78\tcom.example.other
`;
const MAC_CLI = "/usr/local/lib/node_modules/austere-axi/dist/cli.mjs";
const printOf = (label: string, pid: number, program: string): string => `gui/501/${label} = {
\tactive count = 1
\tpath = /Users/ana/Library/LaunchAgents/${label}.plist
\tstate = running
\tprogram = ${program}
\targuments = {
\t\t${program}
\t\t${MAC_CLI}
\t\tserver
\t\t--persist
\t}
\tpid = ${pid}
}
`;

/** A Mac where agent com.ana.review-server (pid 901) runs the server; 902 is the server when node runs below it, 903 one started from Terminal (pid 812). */
function macView(over: Partial<ProcessView> = {}): ProcessView {
  return {
    platform: "darwin",
    uid: 501,
    run: (cmd, args) => {
      if (cmd !== "launchctl") return { code: 1, stdout: "", stderr: "" };
      if (args[0] === "list") return { code: 0, stdout: LAUNCHCTL_LIST, stderr: "" };
      if (args[1] === "gui/501/com.ana.review-server")
        return {
          code: 0,
          stdout: printOf("com.ana.review-server", 901, "/usr/local/bin/node"),
          stderr: "",
        };
      if (args[1] === "gui/501/application.com.apple.Terminal.1234.5678")
        return {
          code: 0,
          stdout:
            "gui/501/application.com.apple.Terminal = {\n\tprogram = /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal\n\tpid = 812\n}\n",
          stderr: "",
        };
      return { code: 113, stdout: "", stderr: "Could not find service" };
    },
    cgroup: () => null,
    script: () => MAC_CLI,
    ancestors: (pid) => (pid === 902 ? [902, 901, 1] : pid === 903 ? [903, 850, 812, 1] : [pid, 1]),
    ...over,
  };
}

test("launchctl list rows with a running pid name their label", () => {
  assert.deepEqual(parseLaunchctlList(LAUNCHCTL_LIST), [
    { pid: 812, label: "application.com.apple.Terminal.1234.5678" },
    { pid: 901, label: "com.ana.review-server" },
  ]);
});

test("parsePsScript extracts the script path and avoids space-split prefixes", () => {
  // Standard command line with node and script path.
  assert.equal(
    parsePsScript("/usr/local/bin/node /opt/austere-axi/dist/cli.mjs server --persist"),
    "/opt/austere-axi/dist/cli.mjs",
  );
  assert.equal(parsePsScript("node src/cli/main.ts server"), "src/cli/main.ts");
  // Quoted paths with spaces.
  assert.equal(
    parsePsScript('node "/Users/ana/My Apps/cli.mjs" server --persist'),
    "/Users/ana/My Apps/cli.mjs",
  );
  assert.equal(
    parsePsScript("node '/Users/ana/My Apps/cli.mjs' server"),
    "/Users/ana/My Apps/cli.mjs",
  );
  // Unquoted path with spaces cannot be safely separated from arguments; returns null to fall back to CLI_ENTRY.
  assert.equal(parsePsScript("node /Users/ana/My Apps/cli.mjs server"), null);
  // Non-script command or unrelated binary.
  assert.equal(parsePsScript("/usr/bin/tmux new -s session"), null);
});

test("a server under a launchd agent with its own label is the agent's: left alone, and the hint names that label", () => {
  // A 0.11 server (no `supervised` in its health) under a hand-written agent, as the first 0.12 CLI sees it.
  const old: ServerHealth = {
    name: "austere-axi",
    version: "0.11.0",
    pid: 902,
    port: 4388,
    stateDir: STATE,
    listen: ["127.0.0.1"],
    persist: true,
  };
  const plan = serverAction(old, "0.12.0", () => serverUnit(old.pid, macView()));
  assert.deepEqual(plan, {
    action: "restart-unit",
    unit: { supervisor: "launchd", unit: "com.ana.review-server" },
  });
  assert.equal(
    restartCommand("launchd", 501, "com.ana.review-server"),
    "launchctl kickstart -k gui/501/com.ana.review-server",
  );
  // The server is the agent's own main process (it execs, no wrapper): no `print` is needed.
  const exec = macView({
    ancestors: (pid) => [pid, 1],
    run: (cmd, args) =>
      args[0] === "list"
        ? { code: 0, stdout: "901\t0\tcom.ana.review-server\n", stderr: "" }
        : { code: 1, stdout: "", stderr: "" },
  });
  assert.deepEqual(serverUnit(901, exec), { supervisor: "launchd", unit: "com.ana.review-server" });
});

test("a server started by hand on a Mac is not an agent's, even below an app that launchd runs", () => {
  const stray: ServerHealth = {
    name: "austere-axi",
    version: "0.11.0",
    pid: 903,
    port: 4388,
    stateDir: STATE,
    listen: [],
    persist: false,
  };
  assert.equal(serverUnit(903, macView()), null);
  assert.deepEqual(
    serverAction(stray, "0.12.0", () => serverUnit(stray.pid, macView())),
    { action: "replace" },
  );
  // An agent that runs something else (a tmux) does not own the server below it.
  const tmux = macView({
    run: (cmd, args) =>
      args[0] === "list"
        ? { code: 0, stdout: "901\t0\tcom.ana.tmux\n", stderr: "" }
        : {
            code: 0,
            stdout:
              "gui/501/com.ana.tmux = {\n\tprogram = /opt/homebrew/bin/tmux\n\tpid = 901\n}\n",
            stderr: "",
          },
  });
  assert.equal(serverUnit(902, tmux), null);
  // launchctl cannot be asked: no answer, so the old rules apply.
  assert.equal(
    serverUnit(
      902,
      macView({ run: () => ({ code: null, stdout: "", stderr: "spawn launchctl ENOENT" }) }),
    ),
    null,
  );
});

test("a stray server in another service's cgroup is not that service's, and is replaced", () => {
  // An agent's CLI started the server, so it sits in the agent daemon's unit.
  const daemon = processView({
    cgroup: () =>
      "0::/user.slice/user-1000.slice/user@1000.service/app.slice/multica-host.service\n",
    run: () => ({
      code: 0,
      stdout:
        "ExecStart={ path=/usr/bin/node ; argv[]=/usr/bin/node /home/ana/multica/daemon/index.js ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=4000 ; code=(null) ; status=0/0 }\nMainPID=4000\n",
      stderr: "",
    }),
    ancestors: (pid) => [pid, 4000, 1],
  });
  assert.equal(serverUnit(4243, daemon), null);
  // The unit runs the server, but some other process: not this one.
  assert.equal(serverUnit(9999, processView()), null);
  // In no service at all (a login shell's scope).
  assert.equal(
    serverUnit(
      4243,
      processView({ cgroup: () => "0::/user.slice/user-1000.slice/session-3.scope\n" }),
    ),
    null,
  );
  const old: ServerHealth = {
    name: "austere-axi",
    version: "0.10.4",
    pid: 4243,
    port: 4388,
    stateDir: STATE,
    listen: [],
    persist: false,
  };
  assert.deepEqual(
    serverAction(old, "0.12.0", () => serverUnit(old.pid, daemon)),
    { action: "replace" },
  );
});

test("status names the pid and the fix when a server the service did not start holds its port", () => {
  const { ctx } = statusMachine({
    show: "ActiveState=failed\nSubState=failed\nUnitFileState=enabled\n",
    lingerValue: "yes",
  });
  const s = serviceStatus(ctx, { version: "0.12.0", pid: 3106419, port: 4388 }, "0.12.0");
  assert.equal(s.service, "failing to start");
  assert.equal(s.server, "v0.12.0, pid 3106419, port 4388, not run by a service");
  assert.equal(
    s.next,
    "the service cannot start: pid 3106419 holds port 4388 and was not started by the service. Run `austere-axi stop`.",
  );
  // The same server, run by the unit (what serverUnit found for one from before 0.12): no lock-out.
  const ok = serviceStatus(
    ctx,
    {
      version: "0.10.4",
      pid: 4242,
      port: 4388,
      supervised: "systemd",
      unit: "austere-axi.service",
    },
    "0.12.0",
  );
  assert.equal(
    ok.next,
    "The server runs v0.10.4 and this CLI is v0.12.0. Restart it: austere-axi server restart",
  );
});

/** Start a real server on this state dir; `env` adds to its environment. */
async function startServer(
  env: Record<string, string> = {},
): Promise<{ child: ChildProcess; port: number }> {
  const port = await freePort();
  const child = spawn(process.execPath, ["src/cli/main.ts", "server", "--port", String(port)], {
    env: {
      ...process.env,
      AUSTERE_AXI_STATE_DIR: STATE,
      AUSTERE_AXI_NO_TAILSCALE: "1",
      OPENUI_TELEMETRY_DISABLED: "1",
      ...env,
    },
    stdio: "ignore",
  });
  CHILDREN.push(child);
  for (let i = 0; i < 200; i++) {
    if (await health(port)) return { child, port };
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("server did not start");
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((r) => child.once("exit", r));
  child.kill();
  await exited;
}

test("install refuses while a server it did not start holds server.lock, and says to stop it first", async () => {
  const { child, port } = await startServer();
  try {
    const { ctx, calls } = context({ holder: stateDirHolder });
    await assert.rejects(installService({}, ctx), (err: Error) => {
      assert.match(
        err.message,
        new RegExp(`a server not started by systemd \\(pid ${child.pid}, port ${port}\\)`),
      );
      assert.match(
        err.message,
        new RegExp(`run \`AUSTERE_AXI_PORT=${port} austere-axi stop\` first`),
      );
      return true;
    });
    assert.equal(fs.existsSync(unitPath(ctx.home)), false);
    assert.deepEqual(changes(calls), []);
  } finally {
    await stop(child);
  }
});

test("a relative state dir is resolved, so the lock still names the running server", async () => {
  // The server, the CLI and the service may run from different folders; they have to mean
  // the same state dir, or the lock of a running server looks stale and install goes ahead.
  const relative = path.relative(process.cwd(), STATE);
  const port = await freePort();
  const child = spawn(process.execPath, ["src/cli/main.ts", "server", "--port", String(port)], {
    env: { ...process.env, AUSTERE_AXI_STATE_DIR: relative, AUSTERE_AXI_NO_TAILSCALE: "1" },
    stdio: "ignore",
  });
  CHILDREN.push(child);
  try {
    let up = false;
    for (let i = 0; i < 200 && !up; i++) {
      up = Boolean(await health(port));
      if (!up) await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(up, "the server did not start");
    // A lock older than a minute is only stale when the server does not answer for it; age
    // it, so the check has to prove the running server holds this state dir.
    const lockFile = path.join(STATE, "server.lock");
    const lock = JSON.parse(fs.readFileSync(lockFile, "utf8")) as { at: number };
    fs.writeFileSync(lockFile, JSON.stringify({ ...lock, at: Date.now() - 10 * 60_000 }));
    const holder = await stateDirHolder(STATE);
    assert.ok(holder, "the running server's lock was not found");
    assert.equal(holder.pid, child.pid);
    const { ctx } = context({ holder: stateDirHolder });
    await assert.rejects(installService({}, ctx), /without a supervisor|not started by systemd/);
  } finally {
    await stop(child);
  }
});

test("a supervised server says so in server.lock and /api/health, never idles out, and install restarts it", async () => {
  // The supervisor is what the system says; the test asks for it directly, because a test
  // machine has no unit that runs this server. It runs in its own process: a server that
  // shuts down exits, and that would end the test run.
  const port = await freePort();
  const script = path.join(STATE, "supervised-server.ts");
  // A file URL: a Windows path is not a valid module specifier.
  const serverModule = pathToFileURL(path.resolve("src/cli/server.ts")).href;
  fs.writeFileSync(
    script,
    `import { runServer } from ${JSON.stringify(serverModule)};\nawait runServer({ port: Number(process.env.TEST_PORT), unit: { supervisor: "systemd", unit: "austere-axi.service" } });\n`,
  );
  const child = spawn(process.execPath, [script], {
    env: {
      ...process.env,
      AUSTERE_AXI_STATE_DIR: STATE,
      AUSTERE_AXI_NO_TAILSCALE: "1",
      TEST_PORT: String(port),
    },
    stdio: "ignore",
  });
  CHILDREN.push(child);
  try {
    let up = false;
    for (let i = 0; i < 200 && !up; i++) {
      up = Boolean(await health(port));
      if (!up) await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(up, "the server did not start");
    const h = await health(port);
    assert.ok(h && !h.foreign);
    assert.equal(h.supervised, "systemd");
    assert.equal(h.unit, "austere-axi.service");
    assert.equal(h.persist, true);
    const lock = JSON.parse(fs.readFileSync(path.join(STATE, "server.lock"), "utf8"));
    assert.deepEqual([lock.supervised, lock.unit], ["systemd", "austere-axi.service"]);
    assert.equal((await stateDirHolder(STATE))?.unit, "austere-axi.service");
    const { ctx, calls } = context({ holder: stateDirHolder });
    const r = await installService({}, ctx);
    assert.equal(r.status, "installed");
    assert.ok(calls.includes("systemctl --user restart austere-axi.service"), calls.join("; "));
  } finally {
    await stop(child);
  }
});

test("an unsupervised server waits out the idle exit while a run is active or an agent is attached", async () => {
  // An agent is attached before the server starts: with a 200 ms idle exit, work marked after it
  // starts could come too late. (A run cannot come first: a restarted server interrupts it.)
  const db = await openDatabase(path.join(STATE, "hub.db"));
  db.exec("INSERT INTO attach_settings (scope, scope_id, state) VALUES ('page', 'p1', 'on')");
  assert.equal(hasActiveWork(db), true);
  const { child, port } = await startServer({ AUSTERE_AXI_IDLE_TIMEOUT_MS: "200" });
  try {
    // The server stays up over several idle intervals, without a request to keep it awake (a
    // health check would reset the idle timer on its own).
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(child.exitCode, null, "the server idle-exited while an agent was attached");
    assert.ok(await health(port));
    // The agent is detached and a run is active instead: still no idle exit. One transaction:
    // between two commits there is no work at all, and the server's check may land there.
    db.exec("BEGIN");
    db.exec("UPDATE attach_settings SET state = 'off'");
    db.exec("INSERT INTO runs (id, kind, status) VALUES ('r1', 'note', 'running')");
    db.exec("COMMIT");
    assert.equal(hasActiveWork(db), true);
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(child.exitCode, null, "the server idle-exited while a run was active");
    // Nothing is going on: now the idle exit may do its work.
    db.exec("UPDATE runs SET status = 'done'");
    assert.equal(hasActiveWork(db), false);
    const exited = new Promise((r) => child.once("exit", r));
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
    assert.notEqual(child.exitCode, null, "the server did not idle-exit when the work was done");
  } finally {
    db.close();
    await stop(child);
  }
});

test("install refuses to overwrite a unit it did not write, and uninstall leaves it alone", async () => {
  const { ctx } = context();
  const file = unitPath(ctx.home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    "[Unit]\nDescription=my own server\nEnvironment=AUSTERE_AXI_LINK_URL=https://mine.example\n",
  );
  await assert.rejects(
    installService({}, ctx),
    /did not write\. `austere-axi server install --adopt` takes its place/,
  );
  assert.match(fs.readFileSync(file, "utf8"), /my own server/);
  const r = uninstallService(ctx);
  assert.equal(r.status, "not installed");
  assert.match(String(r.note), /left alone/);
  assert.equal(fs.existsSync(file), true);
});

test("install refuses when something else already listens on the port", async () => {
  const { ctx } = context({ probe: async () => ({ foreign: true }) });
  await assert.rejects(installService({}, ctx), /already listens on port 4388/);
  assert.equal(fs.existsSync(unitPath(ctx.home)), false);
});

test("install fails when the service does not answer on its port, and takes the unit out again", async () => {
  const { ctx } = context({ probe: async () => null });
  await assert.rejects(
    installService({}, ctx),
    /did not answer on port 4388 within 15 s \(nothing answers\)\. Nothing was changed: the unit it wrote was removed/,
  );
  assert.equal(fs.existsSync(unitPath(ctx.home)), false);
});

test("a CLI starts the installed service instead of one of its own", () => {
  const { ctx, calls } = context();
  fs.mkdirSync(path.dirname(unitPath(ctx.home)), { recursive: true });
  fs.writeFileSync(unitPath(ctx.home), systemdUnit({ ...SPEC, stateDir: STATE }));
  assert.equal(startInstalledService(ctx, STATE, 4388), true);
  // A unit that hit its start limit while locked out starts again: reset first.
  assert.deepEqual(calls, [
    "systemctl --user reset-failed austere-axi.service",
    "systemctl --user start austere-axi.service",
  ]);
  // A unit for another state dir is another machine's business: leave it alone.
  const { ctx: other, calls: otherCalls } = context();
  fs.mkdirSync(path.dirname(unitPath(other.home)), { recursive: true });
  fs.writeFileSync(
    unitPath(other.home),
    systemdUnit({ ...SPEC, stateDir: "/home/ana/other-state" }),
  );
  assert.equal(startInstalledService(other, STATE, 4388), false);
  assert.deepEqual(otherCalls, []);
});

test("when the installed service does not start, the error says how to see why and how to remove it", () => {
  const { ctx } = context({
    run: (cmd, args) =>
      args.includes("start")
        ? { code: 1, stdout: "", stderr: "Job failed" }
        : { code: 0, stdout: "", stderr: "" },
  });
  fs.mkdirSync(path.dirname(unitPath(ctx.home)), { recursive: true });
  fs.writeFileSync(unitPath(ctx.home), systemdUnit({ ...SPEC, stateDir: STATE }));
  assert.throws(
    () => startInstalledService(ctx, STATE, 4388),
    (e: Error) => {
      assert.match(e.message, /Job failed/);
      assert.match(e.message, /systemctl --user status austere-axi\.service/);
      assert.match(e.message, /austere-axi server uninstall/);
      assert.doesNotMatch(e.message, /restart/);
      return true;
    },
  );
});

test("the installed unit's state dir and port are read as install reads them: quoting, %h, AUSTERE_AXI_PORT, XML escapes", () => {
  const write = (file: string, text: string): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  // A state dir with a space, the port from --port.
  const spaced = context().ctx;
  const dir = path.join(spaced.home, "My State");
  write(unitPath(spaced.home), systemdUnit({ ...SPEC, port: 5000, stateDir: dir }));
  assert.equal(serverPort(spaced, dir), 5000);
  assert.ok(installedServiceFor(spaced, dir, 5000));
  assert.equal(installedServiceFor(spaced, dir, 4388), null, "it serves another port");
  // A hand-written unit: %h, and the port in Environment= rather than on the command line.
  const env = context().ctx;
  write(
    unitPath(env.home),
    "[Service]\nExecStart=/usr/bin/node /opt/cli.mjs server --persist\nEnvironment=AUSTERE_AXI_PORT=5001 AUSTERE_AXI_STATE_DIR=%h/state\n",
  );
  assert.equal(serverPort(env, path.join(env.home, "state")), 5001);
  assert.equal(serverPort(env, STATE), 4388, "another state dir's unit");
  // A launchd agent whose state dir holds `&`: read unescaped, so it is this state dir's unit.
  const mac = context({ platform: "darwin" }).ctx;
  const amp = path.join(mac.home, "R&D");
  write(
    path.join(mac.home, "Library", "LaunchAgents", "xyz.kasat.austere-axi.plist"),
    launchdPlist({ ...SPEC, port: 5002, stateDir: amp }, "/tmp/server.log"),
  );
  assert.equal(serverPort(mac, amp), 5002);
  assert.ok(installedServiceFor(mac, amp, 5002));
  assert.notEqual(
    serviceStatus({ ...mac, stateDir: amp }, null, "0.12.0").service,
    "not installed for this state dir",
    "status reads it the same way",
  );
});

test("supervision is what the system says, not what a process claims", () => {
  // A variable cannot claim a supervisor: a CLI hands its environment to the server it
  // starts, and so does every shell.
  assert.equal(detectUnit({ AUSTERE_AXI_SUPERVISED: "systemd" }, "linux"), null);
  assert.equal(detectUnit({ INVOCATION_ID: "abc" }, "darwin"), null);
  assert.equal(
    childEnv({
      INVOCATION_ID: "abc",
      XPC_SERVICE_NAME: "x",
      AUSTERE_AXI_SUPERVISED: "systemd",
      PATH: "/bin",
    }).INVOCATION_ID,
    undefined,
  );
  assert.equal(
    childEnv({
      INVOCATION_ID: "abc",
      XPC_SERVICE_NAME: "x",
      AUSTERE_AXI_SUPERVISED: "systemd",
      PATH: "/bin",
    }).PATH,
    "/bin",
  );
});

test("server uninstall refuses without a terminal, like install does", () => {
  const { ctx: noTty, calls } = context({ isTTY: false });
  fs.mkdirSync(path.dirname(unitPath(noTty.home)), { recursive: true });
  fs.writeFileSync(unitPath(noTty.home), systemdUnit(SPEC));
  assert.throws(() => uninstallService(noTty), /needs the user at a terminal/);
  assert.deepEqual(calls, []);
  assert.equal(fs.existsSync(unitPath(noTty.home)), true);
});

test("uninstall removes the unit even when the service manager fails, and says so", () => {
  const { ctx } = context({
    run: (cmd, args): RunResult => {
      if (args.includes("disable"))
        return { code: 1, stdout: "", stderr: "Failed to connect to bus" };
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  fs.mkdirSync(path.dirname(unitPath(ctx.home)), { recursive: true });
  fs.writeFileSync(unitPath(ctx.home), systemdUnit({ ...SPEC, stateDir: STATE }));
  const r = uninstallService(ctx);
  assert.equal(fs.existsSync(unitPath(ctx.home)), false);
  assert.match(String(r.problems), /disable --now/);
});

test("a server below the unit's main process is supervised too, as npx runs it", () => {
  // The old guide's unit was `ExecStart=/usr/bin/env npx -y austere-axi server --persist`:
  // npx runs the server below the unit's main process, and that server is supervised.
  assert.equal(isAncestor(process.pid, process.pid), true);
  if (process.platform === "win32") return; // Windows has no cheap way to read a parent pid
  assert.equal(isAncestor(process.ppid, process.pid), true); // my parent is an ancestor of me
  assert.equal(isAncestor(process.pid, process.ppid), false); // and not the other way round
});

test("only a unit that runs the austere server counts as the server's unit", () => {
  const cli = "/home/ana/.npm-global/lib/node_modules/austere-axi/dist/cli.mjs";
  assert.equal(runsTheServer(`/usr/bin/node ${cli} server --persist --port 4388`, cli), true);
  assert.equal(
    runsTheServer(
      "/usr/bin/env npx -y austere-axi server --persist",
      "/home/ana/.npm/_npx/1a/node_modules/austere-axi/dist/cli.mjs",
    ),
    true,
  );
  assert.equal(runsTheServer("/usr/bin/node /home/ana/multica/daemon/index.js", cli), false);
  assert.equal(runsTheServer("/usr/bin/node /home/ana/other/cli.mjs serve", cli), false);
  // Another project's cli.mjs runs `server`: not ours, even when an austere server sits in its unit.
  assert.equal(runsTheServer("/usr/bin/node /home/ana/other/dist/cli.mjs server", cli), false);
  // A foreign unit referencing austere-axi only in an argument path is not ours.
  assert.equal(
    runsTheServer(
      "/usr/bin/node /home/ana/other/dist/cli.mjs server --config /home/ana/austere-axi/settings.json",
      cli,
    ),
    false,
  );
  // A dev checkout in a folder with any name: the unit runs this very script, so it is ours.
  const dev = "/home/ana/src/axi-fork/dist/cli.mjs";
  assert.equal(runsTheServer(`/usr/bin/node ${dev} server --persist --port 4388`, dev), true);
  assert.equal(runsTheServer("/usr/bin/node /home/ana/other/dist/cli.mjs server", dev), false);
});

// ── server install over what is already there ──

// The hand-written unit the old README taught, as one ran on a Linux host (paths renamed): a
// wait for Tailscale, the network, a link url, a port, Restart=always.
const HAND_WRITTEN_UNIT = `# ~/.config/systemd/user/austere-axi.service
# austere-axi review server and hub, written by hand.

[Unit]
Description=austere-axi review server and hub
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=simple
Environment=AUSTERE_AXI_PORT=4388
Environment=AUSTERE_AXI_NO_OPEN=1
Environment=AUSTERE_AXI_LINK_URL=https://austere.example.com
Environment=OPENUI_TELEMETRY_DISABLED=1
# The server binds the tailnet IP only if Tailscale is already up when it starts.
ExecStartPre=/home/ana/.config/systemd/user/austere-axi-wait-tailscale.sh 90
ExecStart=/usr/bin/node %h/.npm-global/lib/node_modules/austere-axi/dist/cli.mjs server --port 4388
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`;

/**
 * What `systemctl --user show <unit> --property=FragmentPath --property=UnitFileState
 * --property=ActiveState --property=MainPID` printed on Linux for that unit, disabled (paths renamed).
 */
const showText = (file: string, state = "disabled", active = "inactive", pid = 0): string =>
  `MainPID=${pid}\nActiveState=${active}\nFragmentPath=${file}\nUnitFileState=${state}\n`;

/**
 * A machine with a unit at `file` (the hand-written one by default) on the default state dir, whose
 * `show` says `before` until `server install` enables its own unit, which then runs as pid 4242.
 */
function machineWith(
  text: string | null,
  { before = "disabled inactive", failOn = "" }: { before?: string; failOn?: string } = {},
) {
  const c = context();
  const { ctx, calls } = c;
  ctx.stateDir = path.join(ctx.home, ".austere-axi");
  const started = (): boolean => calls.some((x) => x.endsWith("enable --now austere-axi.service"));
  const [state, active] = before.split(" ");
  ctx.run = (cmd, args): RunResult => {
    const line = [cmd, ...args].join(" ");
    calls.push(line);
    if (failOn && line.includes(failOn))
      return { code: 1, stdout: "", stderr: `${failOn}: failed` };
    if (args[1] === "show" && args[2] === "austere-axi.service")
      return {
        code: 0,
        stdout: started()
          ? showText(unitPath(ctx.home), "enabled", "active", 4242)
          : showText(unitPath(ctx.home), state, active),
        stderr: "",
      };
    if (args.includes("is-active"))
      return { code: 0, stdout: started() ? "active\n" : `${active}\n`, stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  ctx.probe = async () =>
    started() ? { stateDir: ctx.stateDir, supervised: "systemd", pid: 4242 } : null;
  if (text != null) {
    fs.mkdirSync(path.dirname(unitPath(ctx.home)), { recursive: true });
    fs.writeFileSync(unitPath(ctx.home), text);
  }
  return c;
}

test("a hand-written unit is read for what the new unit keeps: Environment=, ExecStartPre= and After= lines", () => {
  const s = systemdSettings(HAND_WRITTEN_UNIT);
  assert.equal(s.cli, "%h/.npm-global/lib/node_modules/austere-axi/dist/cli.mjs");
  assert.equal(s.port, 4388);
  assert.equal(s.linkUrl, "https://austere.example.com");
  assert.equal(s.stateDir, null);
  assert.deepEqual(s.kept, [
    { section: "Unit", line: "After=network-online.target docker.service" },
    { section: "Unit", line: "Wants=network-online.target" },
    { section: "Service", line: "Environment=AUSTERE_AXI_NO_OPEN=1" },
    { section: "Service", line: "Environment=OPENUI_TELEMETRY_DISABLED=1" },
    {
      section: "Service",
      line: "ExecStartPre=/home/ana/.config/systemd/user/austere-axi-wait-tailscale.sh 90",
    },
  ]);
  assert.deepEqual(s.other, [
    "Type=simple",
    "Restart=always",
    "RestartSec=5",
    "WantedBy=default.target",
  ]);
  // Several assignments on one line: the new unit's own variables leave it, the rest stays as written.
  const mixed = systemdSettings(
    '[Service]\nEnvironment="A=1 2" AUSTERE_AXI_STATE_DIR=/srv/austere B=2\nExecStart=/usr/bin/node "/opt/my axi/cli.mjs" server\n',
  );
  assert.deepEqual(mixed.kept, [{ section: "Service", line: 'Environment="A=1 2" B=2' }]);
  assert.equal(mixed.stateDir, "/srv/austere");
  assert.equal(mixed.cli, "/opt/my axi/cli.mjs");
  assert.equal(mixed.port, null);
  // `--port=n`, as the CLI reads it, is the unit's port too.
  assert.equal(
    systemdSettings(
      "[Service]\nExecStart=/usr/bin/npx -y austere-axi server --persist --port=5000\n",
    ).port,
    5000,
  );
  // The unit `server install` writes has nothing of its own to keep.
  assert.deepEqual(systemdSettings(systemdUnit({ ...SPEC, stateDir: STATE })).kept, []);
  assert.deepEqual(
    launchdSettings(
      launchdPlist(
        { ...SPEC, port: 5000, env: [["HTTPS_PROXY", "http://proxy:3128"]] },
        "/tmp/log",
      ),
    ),
    {
      cli: SPEC.cli,
      node: SPEC.node,
      port: 5000,
      stateDir: null,
      linkUrl: SPEC.linkUrl,
      kept: [{ section: "Service", line: "HTTPS_PROXY=http://proxy:3128" }],
      other: [],
    },
  );
});

test("install --adopt takes the place of a hand-written unit: shows what it keeps, asks, backs it up, stops and disables it", async () => {
  const refused = machineWith(HAND_WRITTEN_UNIT);
  await assert.rejects(
    installService({}, refused.ctx),
    /there is already a unit at .* that `austere-axi server install` did not write\. `austere-axi server install --adopt` takes its place/,
  );
  assert.equal(fs.readFileSync(unitPath(refused.ctx.home), "utf8"), HAND_WRITTEN_UNIT);
  assert.deepEqual(changes(refused.calls), []);

  const { ctx, calls, asked } = machineWith(HAND_WRITTEN_UNIT);
  const file = unitPath(ctx.home);
  const dropIn = path.join(`${file}.d`, "kept.conf");
  const r = await installService({ adopt: true }, ctx);
  assert.equal(r.status, "installed");
  // What the owner was asked: the command, the port, the state dir and the link url it runs
  // with, what it keeps where, what it leaves out, and what happens to the old unit.
  const question = asked[0];
  for (const line of [
    `ExecStart: /usr/bin/node ${CLI} server --persist --port 4388`,
    "  port: 4388\n",
    `  state dir: ${ctx.stateDir}\n`,
    "  link url: https://austere.example.com\n",
    `  keeps, in ${dropIn}:\n    After=network-online.target docker.service\n    Wants=network-online.target\n    Environment=AUSTERE_AXI_NO_OPEN=1\n    Environment=OPENUI_TELEMETRY_DISABLED=1\n    ExecStartPre=/home/ana/.config/systemd/user/austere-axi-wait-tailscale.sh 90\n`,
    "  does not keep (the backup has them):\n    Type=simple\n    Restart=always\n  stops",
    `  stops and disables austere-axi.service, and moves ${file} to ${file}.bak`,
  ]) {
    assert.ok(question.includes(line), `${JSON.stringify(line)} not in:\n${question}`);
  }
  assert.doesNotMatch(question, /WantedBy|RestartSec/); // the new unit has them too
  // The old unit is stopped and disabled before its file moves; then the new one starts.
  assert.deepEqual(changes(calls), [
    "systemctl --user disable --now austere-axi.service",
    "systemctl --user daemon-reload",
    "systemctl --user enable --now austere-axi.service",
  ]);
  assert.equal(fs.readFileSync(`${file}.bak`, "utf8"), HAND_WRITTEN_UNIT);
  assert.equal(
    fs.readFileSync(file, "utf8"),
    systemdUnit({ ...SPEC, linkUrl: "https://austere.example.com" }),
  );
  const kept = fs.readFileSync(dropIn, "utf8");
  assert.match(kept, /^# Written by `austere-axi server install`: what it kept of /);
  assert.match(
    kept,
    /\[Unit\]\nAfter=network-online\.target docker\.service\nWants=network-online\.target\n\n\[Service\]\nEnvironment=AUSTERE_AXI_NO_OPEN=1\nEnvironment=OPENUI_TELEMETRY_DISABLED=1\nExecStartPre=\/home\/ana\/\.config\/systemd\/user\/austere-axi-wait-tailscale\.sh 90\n$/,
  );
  assert.doesNotMatch(kept, /AUSTERE_AXI_(PORT|LINK_URL)/);
  assert.deepEqual(
    [r.kept_in, r.stopped, r.backups],
    [dropIn, ["austere-axi.service"], [`${file}.bak`]],
  );

  // Installed again while its server runs, nothing changes: no new backup, the drop-in as it was.
  ctx.holder = async () => ({
    pid: 4242,
    port: 4388,
    serving: true,
    supervised: "systemd",
    unit: "austere-axi.service",
  });
  asked.length = 0;
  const again = await installService({}, ctx);
  assert.equal(again.backups, undefined);
  assert.equal(fs.readFileSync(dropIn, "utf8"), kept);
  assert.doesNotMatch(asked[0], /keeps|backs up/);
  // Uninstall takes the drop-in with the unit; the backup of the owner's unit stays.
  const u = uninstallService(ctx);
  assert.equal(u.drop_in, dropIn);
  assert.equal(fs.existsSync(`${file}.d`), false);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["austere-axi.service.bak"]);
});

test("a failed adoption puts the owner's unit back, enabled and running as it was", async () => {
  const { ctx, calls } = machineWith(HAND_WRITTEN_UNIT, {
    before: "enabled active",
    failOn: "enable --now austere-axi.service",
  });
  const file = unitPath(ctx.home);
  await assert.rejects(
    installService({ adopt: true }, ctx),
    /enable --now austere-axi\.service` failed.*Nothing was changed: the units it replaced are back/,
  );
  assert.equal(fs.readFileSync(file, "utf8"), HAND_WRITTEN_UNIT);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["austere-axi.service"]);
  const after = changes(calls).slice(
    changes(calls).indexOf("systemctl --user enable --now austere-axi.service") + 1,
  );
  assert.deepEqual(after, [
    "systemctl --user disable --now austere-axi.service",
    "systemctl --user daemon-reload",
    "systemctl --user enable austere-axi.service",
    "systemctl --user start austere-axi.service",
  ]);
});

test("a server run by a hand-written unit under another name is that unit's: install says so, and --adopt takes it over", async () => {
  // A server from before 0.12: its lock names no supervisor; the system names the unit.
  const setup = (fragment: (home: string) => string) => {
    const c = machineWith(null);
    const { ctx } = c;
    const own = path.join(path.dirname(unitPath(ctx.home)), "austere.service");
    fs.mkdirSync(path.dirname(own), { recursive: true });
    fs.writeFileSync(own, HAND_WRITTEN_UNIT);
    ctx.holder = async () => ({ pid: 777, port: 4388, serving: true });
    ctx.unitOf = (pid) => (pid === 777 ? { supervisor: "systemd", unit: "austere.service" } : null);
    const base = ctx.run;
    const stopped = (): boolean =>
      c.calls.includes("systemctl --user disable --now austere.service");
    ctx.run = (cmd, args) =>
      args[1] === "show" && args[2] === "austere.service"
        ? (c.calls.push([cmd, ...args].join(" ")),
          { code: 0, stdout: showText(fragment(ctx.home), "enabled", "active", 777), stderr: "" })
        : base(cmd, args);
    const probe = ctx.probe;
    ctx.probe = async (port) =>
      (await probe(port)) ??
      (stopped() ? null : { stateDir: ctx.stateDir, supervised: undefined, pid: 777 });
    return { ...c, own };
  };
  const { ctx, calls, own } = setup((home) =>
    path.join(home, ".config", "systemd", "user", "austere.service"),
  );
  await assert.rejects(installService({}, ctx), (err: Error) => {
    assert.match(
      err.message,
      /the server here \(pid 777\) runs under austere\.service \(.*austere\.service\), which `austere-axi server install` did not write\. `austere-axi server install --adopt` takes its place/,
    );
    assert.doesNotMatch(err.message, /not started by|austere-axi stop/);
    return true;
  });
  const r = await installService({ adopt: true }, ctx);
  assert.equal(r.status, "installed");
  assert.deepEqual(r.stopped, ["austere.service"]);
  assert.equal(fs.readFileSync(`${own}.bak`, "utf8"), HAND_WRITTEN_UNIT);
  assert.equal(fs.existsSync(own), false);
  assert.ok(
    calls.indexOf("systemctl --user disable --now austere.service") <
      calls.indexOf("systemctl --user enable --now austere-axi.service"),
  );
  // A unit outside the user's unit folder is not this command's to move.
  const elsewhere = setup(() => "/etc/systemd/user/austere.service");
  await assert.rejects(
    installService({ adopt: true }, elsewhere.ctx),
    /runs under austere\.service \(\/etc\/systemd\/user\/austere\.service\).*cannot take over.*`systemctl --user disable --now austere\.service`/,
  );
  assert.deepEqual(changes(elsewhere.calls), []);
});

test("install asks first, with what it will run; no changes nothing", async () => {
  const { ctx, calls, asked } = context();
  ctx.confirm = async (q) => (asked.push(q), false);
  const r = await installService({ port: 5000, linkUrl: "https://austere.example.com" }, ctx);
  assert.deepEqual(r, {
    status: "cancelled",
    unit: unitPath(ctx.home),
    note: "nothing was changed",
  });
  assert.match(
    asked[0],
    new RegExp(
      `will write ${escapeRegExp(unitPath(ctx.home))}:\\n  ExecStart: /usr/bin/node ${escapeRegExp(CLI)} server --persist --port 5000\\n  port: 5000\\n  state dir: ${escapeRegExp(STATE)}\\n  link url: https://austere.example.com\\nGo ahead\\?$`,
    ),
  );
  assert.deepEqual(changes(calls), []);
  assert.equal(fs.existsSync(unitPath(ctx.home)), false);
});

test("re-install keeps the unit's port, link url and hand edits, and backs up the unit it replaces", async () => {
  const { ctx, asked } = context();
  const file = unitPath(ctx.home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // The owner added a wait to the generated unit and made it restart always.
  const edited = systemdUnit({ ...SPEC, port: 5000, stateDir: STATE }).replace(
    "Restart=on-failure",
    "ExecStartPre=/bin/sleep 5\nRestart=always",
  );
  fs.writeFileSync(file, edited);
  ctx.probe = async () =>
    asked.length ? { stateDir: STATE, supervised: "systemd", pid: 4242 } : null;
  const r = await installService({}, ctx);
  assert.equal(r.port, 5000);
  assert.equal(r.link_url, SPEC.linkUrl);
  assert.match(asked[0], /  port: 5000\n/);
  assert.match(
    asked[0],
    /keeps, in .*kept\.conf:\n    ExecStartPre=\/bin\/sleep 5\n  does not keep \(the backup has them\):\n    Restart=always\n  backs up the unit it replaces to .*austere-axi\.service\.bak\n/,
  );
  assert.equal(fs.readFileSync(`${file}.bak`, "utf8"), edited);
  assert.match(
    fs.readFileSync(path.join(`${file}.d`, "kept.conf"), "utf8"),
    /\[Service\]\nExecStartPre=\/bin\/sleep 5\n$/,
  );
  // A new port is shown against the old one; an earlier backup is never overwritten.
  asked.length = 0;
  await installService({ port: 6000 }, ctx);
  assert.match(asked[0], /  port: 6000 \(was 5000\)\n/);
  assert.equal(fs.readFileSync(`${file}.bak`, "utf8"), edited);
  assert.ok(fs.existsSync(`${file}.bak.1`));
});

test("install and uninstall refuse a unit of another state dir or another CLI unless --force", async () => {
  // The owner's unit; then a CLI from a checkout, on its own state dir, runs install and uninstall.
  const { ctx, calls } = context();
  const file = unitPath(ctx.home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const ownersState = path.resolve("/home/ana/.austere-axi");
  const owners = systemdUnit({ ...SPEC, stateDir: ownersState });
  fs.writeFileSync(file, owners);
  const checkout = "/home/ana/src/austere-axi/src/cli/main.ts";
  ctx.cli = checkout;
  await assert.rejects(
    installService({ port: 5000 }, ctx),
    new RegExp(
      `${escapeRegExp(file)} serves the state dir ${escapeRegExp(ownersState)}, and this CLI uses ${escapeRegExp(STATE)}\\. .*add --force`,
    ),
  );
  assert.throws(
    () => uninstallService(ctx),
    new RegExp(
      `serves the state dir ${escapeRegExp(ownersState)}.*add --force to remove it anyway`,
    ),
  );
  assert.equal(fs.readFileSync(file, "utf8"), owners);
  // Same state dir, another CLI: refused too.
  fs.writeFileSync(file, systemdUnit({ ...SPEC, stateDir: STATE }));
  await assert.rejects(
    installService({}, ctx),
    new RegExp(`runs ${escapeRegExp(CLI)}, and this CLI is ${escapeRegExp(checkout)}`),
  );
  assert.throws(
    () => uninstallService(ctx),
    new RegExp(`runs ${escapeRegExp(CLI)}, and this CLI is ${escapeRegExp(checkout)}`),
  );
  assert.deepEqual(changes(calls), []);
  // --force: the owner meant it.
  const r = await installService({ force: true }, ctx);
  assert.equal(r.status, "installed");
  assert.match(
    fs.readFileSync(file, "utf8"),
    new RegExp(`ExecStart=/usr/bin/node ${escapeRegExp(checkout)} server`),
  );
  fs.writeFileSync(file, owners);
  assert.equal(uninstallService(ctx, { force: true }).status, "uninstalled");
  // A unit npx's cache runs is not another CLI's: the npx warning says to install for good and run install again.
  const { ctx: moved, asked } = context();
  fs.mkdirSync(path.dirname(unitPath(moved.home)), { recursive: true });
  const npx = "/home/ana/.npm/_npx/1a2b3c/node_modules/austere-axi/dist/cli.mjs";
  fs.writeFileSync(unitPath(moved.home), systemdUnit({ ...SPEC, cli: npx, stateDir: STATE }));
  assert.equal((await installService({}, moved)).status, "installed");
  assert.match(
    asked[0],
    new RegExp(
      `ExecStart: /usr/bin/node ${escapeRegExp(CLI)} server --persist --port 4388 \\(was ${escapeRegExp(npx)}\\)`,
    ),
  );
});

test("installed means the unit's own process answers, not a server another unit runs", async () => {
  // A server of another state dir already on the port: refused before anything is written.
  const taken = context({
    probe: async () => ({ stateDir: "/home/ana/other", supervised: "systemd", pid: 5 }),
  });
  await assert.rejects(
    installService({}, taken.ctx),
    /already listens on port 4388 \(an austere-axi server for \/home\/ana\/other\)/,
  );
  assert.deepEqual(changes(taken.calls), []);
  // After the start, pid 999 answers while the unit's main process is 4242: not installed.
  let started = false;
  const { ctx } = context({
    probe: async () => (started ? { stateDir: STATE, supervised: "systemd", pid: 999 } : null),
  });
  const base = ctx.run;
  ctx.run = (cmd, args) => {
    if (args.includes("enable")) started = true;
    return base(cmd, args);
  };
  await assert.rejects(
    installService({}, ctx),
    /did not answer on port 4388 within 15 s \(pid 999 answers, and the service's process is pid 4242\)\. Nothing was changed/,
  );
  assert.equal(fs.existsSync(unitPath(ctx.home)), false);
});

test("launchd: --adopt keeps the agent's own variables in the new one", async () => {
  const { ctx, calls, asked } = context({ platform: "darwin" });
  const file = path.join(ctx.home, "Library", "LaunchAgents", "xyz.kasat.austere-axi.plist");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const mine = launchdPlist(
    { ...SPEC, stateDir: STATE, env: [["HTTPS_PROXY", "http://proxy:3128"]] },
    "/tmp/log",
  ).replace(/<!-- Written by[^\n]*\n/, "");
  fs.writeFileSync(file, mine);
  await assert.rejects(
    installService({}, ctx),
    /did not write\. `austere-axi server install --adopt` takes its place: it shows what it keeps of it \(its environment variables\)/,
  );
  const r = await installService({ adopt: true }, ctx);
  assert.equal(r.status, "installed");
  assert.match(asked[0], /keeps, in its environment:\n    HTTPS_PROXY=http:\/\/proxy:3128\n/);
  assert.match(
    fs.readFileSync(file, "utf8"),
    /<key>HTTPS_PROXY<\/key><string>http:\/\/proxy:3128<\/string>/,
  );
  assert.equal(fs.readFileSync(`${file}.bak`, "utf8"), mine);
  assert.deepEqual(changes(calls).slice(0, 1), ["launchctl bootout gui/501/xyz.kasat.austere-axi"]);
});

test("a node from a folder of one release is warned about, and a link to it without a version is run instead", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "austere-node-"));
  HOMES.push(home);
  const release = path.join(home, "node-v24.22.3-linux-x64", "bin", "node");
  fs.mkdirSync(path.dirname(release), { recursive: true });
  fs.writeFileSync(release, "");
  assert.equal(nodeWarning("/usr/bin/node"), null);
  assert.equal(nodeWarning("/opt/homebrew/bin/node"), null);
  for (const versioned of [
    release,
    "/home/ana/.nvm/versions/node/v24.1.0/bin/node",
    "/opt/homebrew/Cellar/node/24.1.0/bin/node",
  ]) {
    assert.match(
      String(nodeWarning(versioned)),
      /a folder of one Node release; a Node update or `nvm uninstall` removes it, and the service then stops starting/,
      versioned,
    );
  }
  // No link: the node it runs on, warned about.
  assert.equal(stableNode(release, { PATH: "" }), release);
  assert.equal(stableNode("/usr/bin/node", { PATH: "" }), "/usr/bin/node");
  const { ctx } = context({ node: release });
  const r = await installService({}, ctx);
  assert.deepEqual(r.warnings, [nodeWarning(release)]);
  if (process.platform === "win32") return; // symlinks need rights a Windows runner may not have
  // A link on PATH that leads to it, as Homebrew's or a hand-made one does: the unit runs the link.
  const links = path.join(home, "links");
  fs.mkdirSync(links);
  fs.symlinkSync(release, path.join(links, "node"));
  assert.equal(
    stableNode(release, { PATH: ["relative/bin", links].join(path.delimiter) }),
    path.join(links, "node"),
  );
  assert.equal(nodeWarning(path.join(links, "node")), null);
  // A link that lasts one shell session (fnm's multishell folder, XDG_RUNTIME_DIR) is passed over for a lasting one.
  const multishell = path.join(home, "run", "fnm_multishells", "4123_1700000000000", "bin");
  fs.mkdirSync(multishell, { recursive: true });
  fs.symlinkSync(release, path.join(multishell, "node"));
  assert.equal(
    stableNode(release, { PATH: [multishell, links].join(path.delimiter) }),
    path.join(links, "node"),
  );
  const runtime = path.join(home, "xdg-runtime");
  fs.mkdirSync(path.join(runtime, "bin"), { recursive: true });
  fs.symlinkSync(release, path.join(runtime, "bin", "node"));
  assert.equal(
    stableNode(release, { PATH: path.join(runtime, "bin"), XDG_RUNTIME_DIR: runtime }),
    release,
  );
  // A CLI that nvm installed beside one release goes with it, whatever node runs it.
  assert.match(
    String(
      nodeWarning(
        "/usr/bin/node",
        "/home/ana/.nvm/versions/node/v24.1.0/lib/node_modules/austere-axi/dist/cli.mjs",
      ),
    ),
    /installed in a folder of one Node release/,
  );
  assert.equal(nodeWarning("/usr/bin/node", CLI), null);
});

test("a link url with shell syntax in its host is refused, and a command echoed for the owner to paste is quoted", async () => {
  // WHATWG URL accepts `$(…)`, backticks and `&` in a host; PowerShell would run them inside "…".
  for (const url of [
    "https://a$(id).example.com",
    "https://a`id`.example.com",
    "https://a&b.example.com",
  ]) {
    await assert.rejects(
      installService({ linkUrl: url }, context({ isTTY: false }).ctx),
      /--link-url is not a url: .*host may hold only letters, digits, dots, hyphens and underscores/,
      url,
    );
  }
  const { ctx } = context({ isTTY: false });
  await assert.rejects(
    installService({ linkUrl: "https://austere_1.example.com:8443", port: 5000 }, ctx),
    (e: Error) => {
      assert.ok(
        e.message.includes(
          "Ask the user to run `austere-axi server install --port 5000 --link-url https://austere_1.example.com:8443` themselves.",
        ),
        e.message,
      );
      return true;
    },
  );
  // A path with a space or a quote, in the command to run at login by hand.
  const odd = context({
    cli: "/opt/ana's axi/cli.mjs",
    run: () => ({ code: 1, stdout: "", stderr: "Failed to connect to bus" }),
  }).ctx;
  await assert.rejects(installService({}, odd), (e: Error) => {
    assert.ok(
      e.message.includes(
        `\`/usr/bin/node '/opt/ana'\\''s axi/cli.mjs' server --persist --port 4388\``,
      ),
      e.message,
    );
    return true;
  });
});

test("CLI commands find the server on the port in server.lock, then on the installed unit's port", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "austere-port-"));
  HOMES.push(dir);
  const { ctx } = context();
  const lock = path.join(dir, "server.lock");
  assert.equal(serverPort(ctx, dir), 4388);
  // A unit installed for this state dir on another port.
  fs.mkdirSync(path.dirname(unitPath(ctx.home)), { recursive: true });
  fs.writeFileSync(unitPath(ctx.home), systemdUnit({ ...SPEC, port: 5000, stateDir: dir }));
  assert.equal(serverPort(ctx, dir), 5000);
  // ...but not for another state dir.
  assert.equal(serverPort(ctx, STATE), 4388);
  // A live server's lock names its port: it wins over the unit.
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, port: 5100, at: Date.now() }));
  assert.equal(serverPort(ctx, dir), 5100);
  // A dead holder's lock, or a command's lock without a port, does not count.
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid as number;
  fs.writeFileSync(lock, JSON.stringify({ pid: dead, port: 5100, at: Date.now() }));
  assert.equal(serverPort(ctx, dir), 5000);
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }));
  assert.equal(serverPort(ctx, dir), 5000);
  // AUSTERE_AXI_PORT outranks both.
  assert.equal(serverPort({ ...ctx, env: { AUSTERE_AXI_PORT: "4400" } }, dir), 4400);
});

test("restartUnit resets and restarts the unit that runs the server; an unknown launchd label is the owner's to restart", () => {
  const { ctx, calls } = context();
  assert.deepEqual(restartUnit(ctx, { supervisor: "systemd", unit: "austere.service" }), [
    "systemctl --user reset-failed austere.service",
    "systemctl --user restart austere.service",
  ]);
  const mac = context({ platform: "darwin" });
  assert.deepEqual(restartUnit(mac.ctx, { supervisor: "launchd", unit: "com.ana.austere" }), [
    "launchctl kickstart -k gui/501/com.ana.austere",
  ]);
  assert.throws(
    () => restartUnit(mac.ctx, { supervisor: "launchd", unit: "<launchd-label>" }),
    /`launchctl list` shows it/,
  );
  const refusing = context({
    run: (cmd, args) =>
      args.includes("restart")
        ? { code: 1, stdout: "", stderr: "Job failed" }
        : { code: 0, stdout: "", stderr: "" },
  });
  assert.throws(
    () => restartUnit(refusing.ctx, { supervisor: "systemd", unit: "austere-axi.service" }),
    /Job failed.*see why: systemctl --user status austere-axi\.service/,
  );
  assert.equal(
    restartHint({ supervisor: "systemd", unit: "austere.service" }),
    "austere-axi server restart",
  );
  assert.equal(calls.length, 2);
});

test("server restart replaces a server no unit runs; the CLI then finds it by server.lock", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "austere-home-"));
  HOMES.push(home);
  const { child, port } = await startServer({ HOME: home });
  // A runner's own AUSTERE_AXI_PORT would hide the lookup through server.lock.
  const { AUSTERE_AXI_PORT: _runnerPort, ...base } = process.env;
  const env = {
    ...base,
    HOME: home,
    AUSTERE_AXI_STATE_DIR: STATE,
    AUSTERE_AXI_NO_TAILSCALE: "1",
    OPENUI_TELEMETRY_DISABLED: "1",
  };
  let replacement: number | null = null;
  try {
    const before = await health(port);
    assert.ok(before && !before.foreign);
    const r = spawnSync(process.execPath, ["src/cli/main.ts", "server", "restart"], {
      env: { ...env, AUSTERE_AXI_PORT: String(port) },
      encoding: "utf8",
      timeout: 60_000,
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^status: restarted$/m);
    assert.match(r.stdout, new RegExp(`^was: v\\S+, pid ${before.pid}$`, "m"));
    // This process's pooled connection went to the old server: the first ask after it may fail.
    let after = await health(port);
    for (let i = 0; i < 20 && !after; i++) after = await health(port);
    assert.ok(after && !after.foreign);
    replacement = after.pid;
    assert.notEqual(after.pid, before.pid);
    assert.match(
      r.stdout,
      new RegExp(`^server: v\\S+, pid ${after.pid}, port ${port}, not run by a service$`, "m"),
    );
    // Without AUSTERE_AXI_PORT the CLI reads the port from server.lock, and stops the server there.
    const stopped = spawnSync(process.execPath, ["src/cli/main.ts", "stop"], {
      env,
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.match(
      stopped.stdout,
      new RegExp(`^status: stopped\\nport: ${port}$`, "m"),
      stopped.stdout + stopped.stderr,
    );
    // A real process exits on its own schedule: wait for its port to close.
    for (let i = 0; i < 100 && (await health(port)); i++)
      await new Promise((res) => setTimeout(res, 100));
    assert.equal(await health(port), null);
  } finally {
    await stop(child);
    // The detached replacement: stopped above, or still up when an assertion failed first.
    await retire(replacement ?? lockPid(), child.pid);
  }
});

/** The pid in STATE's server.lock, or null. */
function lockPid(): number | null {
  let lock: unknown;
  try {
    lock = JSON.parse(fs.readFileSync(path.join(STATE, "server.lock"), "utf8"));
  } catch {
    return null;
  }
  return lock && typeof lock === "object" && "pid" in lock && typeof lock.pid === "number"
    ? lock.pid
    : null;
}

/**
 * Wait for a detached server to exit, and kill it when it has not within 5 s. Until it exits it
 * holds files in STATE (hub.db, server.log), and Windows then refuses to remove the folder.
 */
async function retire(pid: number | null, keep?: number): Promise<void> {
  if (pid == null || pid === keep) return;
  const alive = (): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  // A real process exits on its own schedule: poll until it has.
  for (let i = 0; i < 50 && alive(); i++) await new Promise((res) => setTimeout(res, 100));
  if (!alive()) return;
  try {
    process.kill(pid);
  } catch (err) {
    // It exited between the check and the kill.
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }
  for (let i = 0; i < 50 && alive(); i++) await new Promise((res) => setTimeout(res, 100));
}

/** Run the CLI without blocking this process (a fake server here has to answer it). */
function runCli(
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const { promise, resolve } = Promise.withResolvers<{
    code: number | null;
    stdout: string;
    stderr: string;
  }>();
  const child = spawn(process.execPath, ["src/cli/main.ts", ...args], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d: Buffer) => (stdout += d));
  child.stderr.on("data", (d: Buffer) => (stderr += d));
  child.on("close", (code) => resolve({ code, stdout, stderr }));
  return promise;
}

test("server restart replaces a server from before the health proof, and says what ran before", async () => {
  // A pre-0.12 server: health without a proof. It stops when asked, as an old server does.
  const port = await freePort();
  let asked = false;
  const legacy = http.createServer((req, res) => {
    if (req.url?.startsWith("/api/health")) {
      res.setHeader("content-type", "application/json");
      return res.end(
        JSON.stringify({
          name: "austere-axi",
          version: "0.9.0",
          pid: process.pid,
          port,
          stateDir: STATE,
          listen: ["127.0.0.1"],
        }),
      );
    }
    if (req.url === "/api/shutdown") {
      asked = true;
      res.end("{}");
      legacy.close();
      legacy.closeAllConnections();
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  const { promise: listening, resolve } = Promise.withResolvers<void>();
  legacy.listen(port, "127.0.0.1", () => resolve());
  await listening;
  const env = {
    ...process.env,
    AUSTERE_AXI_STATE_DIR: STATE,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_TAILSCALE: "1",
    OPENUI_TELEMETRY_DISABLED: "1",
  };
  try {
    const r = await runCli(["server", "restart"], env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(asked, "the old server was asked to stop");
    assert.match(r.stdout, /^status: restarted$/m);
    assert.match(r.stdout, new RegExp(`^was: v0\\.9\\.0, pid ${process.pid}$`, "m"));
    assert.match(
      r.stdout,
      new RegExp(`^server: v\\S+, pid \\d+, port ${port}, not run by a service$`, "m"),
    );
  } finally {
    legacy.close();
    // The replacement is detached: stop it and wait until it has exited and let go of STATE.
    const pid = lockPid();
    await runCli(["stop"], env);
    for (let i = 0; i < 50 && (await health(port)); i++)
      await new Promise((res) => setTimeout(res, 100));
    await retire(pid, process.pid);
  }
});

test("status says unknown when launchctl cannot run, and a state dir in another case is the same on macOS", () => {
  const { ctx } = statusMachine({ platform: "darwin", print: "\tstate = running\n" });
  ctx.run = () => ({ code: null, stdout: "", stderr: "spawnSync launchctl ENOENT" });
  const s = serviceStatus(ctx, null, "0.12.0");
  assert.equal(s.service, "unknown: launchctl could not run here");
  assert.equal(s.starts, "unknown");
  // macOS ignores case by default: the unit's .../State is this CLI's .../STATE too.
  const mac = context({ platform: "darwin" }).ctx;
  fs.mkdirSync(path.join(mac.home, "Library", "LaunchAgents"), { recursive: true });
  fs.writeFileSync(
    path.join(mac.home, "Library", "LaunchAgents", "xyz.kasat.austere-axi.plist"),
    launchdPlist({ ...SPEC, port: 5003, stateDir: path.join(mac.home, "State") }, "/tmp/log"),
  );
  assert.equal(serverPort(mac, path.join(mac.home, "STATE")), 5003);
  assert.equal(serverPort(mac, path.join(mac.home, "Other")), 4388);
});

test("status says unknown, not stopped or disabled, when systemd's user manager does not answer", () => {
  const { ctx } = statusMachine({ lingerValue: "yes" });
  ctx.run = (cmd, args) =>
    cmd === "systemctl" && args[1] === "show"
      ? { code: 1, stdout: "", stderr: "Failed to connect to bus: No medium found" }
      : { code: 0, stdout: "yes\n", stderr: "" };
  const s = serviceStatus(ctx, null, "0.12.0");
  assert.equal(s.service, "unknown: systemd's user manager does not answer here");
  assert.equal(s.starts, "unknown");
  assert.equal(s.next, undefined);
});

test("status on a server a unit of another name runs points at restart and --adopt, not at a fresh install", () => {
  const { ctx } = context();
  const s = serviceStatus(
    ctx,
    { version: "0.12.0", pid: 4242, port: 4388, supervised: "systemd", unit: "austere.service" },
    "0.12.0",
  );
  assert.equal(s.service, "not installed");
  assert.equal(
    s.next,
    "It runs under austere.service, a unit `austere-axi server install` did not write; `austere-axi server restart` restarts it, `austere-axi server install --adopt` takes its place.",
  );
  assert.equal(
    serviceStatus(ctx, null, "0.12.0").next,
    "austere-axi server install sets it up (at a terminal).",
  );
});

test("a restart with the installed unit active but silent restarts it; a start would do nothing", () => {
  const { ctx, calls } = context();
  fs.mkdirSync(path.dirname(unitPath(ctx.home)), { recursive: true });
  fs.writeFileSync(unitPath(ctx.home), systemdUnit({ ...SPEC, stateDir: STATE }));
  assert.equal(startInstalledService(ctx, STATE, 4388, { restart: true }), true);
  assert.deepEqual(calls, [
    "systemctl --user reset-failed austere-axi.service",
    "systemctl --user restart austere-axi.service",
  ]);
});

test(
  "the server listens on Tailscale's address when Tailscale comes up after it, and moves when the address changes",
  { skip: process.platform !== "linux" && "127.0.0.2 is loopback only on Linux" },
  async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "austere-tailscale-"));
    HOMES.push(dir);
    const ipFile = path.join(dir, "ip");
    // Tailscale down: `status --json` says so (a CLI that fails would send detection on to a real one).
    fs.writeFileSync(
      path.join(dir, "tailscale"),
      `#!/bin/sh\nif [ -f "${ipFile}" ]; then printf '{"BackendState":"Running","Self":{"TailscaleIPs":["%s"],"DNSName":""}}' "$(cat "${ipFile}")"; else printf '{"BackendState":"Stopped"}'; fi\n`,
      { mode: 0o755 },
    );
    const accepts = (host: string, port: number): Promise<boolean> => {
      const { promise, resolve } = Promise.withResolvers<boolean>();
      const socket = net.connect({ host, port });
      socket.once("connect", () => resolve(true));
      socket.once("error", () => resolve(false));
      return promise.finally(() => socket.destroy());
    };
    // The server re-checks on its own timer in another process: poll for what it does, up to 5 s.
    const until = async (check: () => Promise<boolean>): Promise<boolean> => {
      for (let i = 0; i < 50; i++) {
        if (await check()) return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      return false;
    };
    const { child, port } = await startServer({
      PATH: `${dir}${path.delimiter}${process.env.PATH}`,
      AUSTERE_AXI_NO_TAILSCALE: "",
      AUSTERE_AXI_TAILNET_CHECK_MS: "100",
    });
    try {
      assert.equal(await accepts("127.0.0.2", port), false);
      fs.writeFileSync(ipFile, "127.0.0.2");
      assert.ok(
        await until(() => accepts("127.0.0.2", port)),
        "listens on the address Tailscale came up with",
      );
      fs.writeFileSync(ipFile, "127.0.0.3");
      assert.ok(await until(() => accepts("127.0.0.3", port)), "listens on the new address");
      assert.ok(
        await until(async () => !(await accepts("127.0.0.2", port))),
        "lets go of the old one",
      );
    } finally {
      await stop(child);
    }
  },
);
