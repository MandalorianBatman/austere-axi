// Which file a program name starts, read without starting it. Node on Windows looks for a bare
// name in the working directory before PATH, and the CLI and its server run in project folders: a
// `taskkill.exe` or a `tailscale.exe` in a repository would be started as the user. So every
// program started on Windows is named by a full path, and none of them comes from the working
// directory or from a relative PATH entry.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { tailscaleCandidates } from "../src/cli/net.ts";
import {
  commandLine,
  isFullWindowsPath,
  pathDirs,
  programFile,
  systemProgram,
} from "../src/cli/programs.ts";
import { commandRunner, ps } from "../src/cli/service.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const WIN: NodeJS.ProcessEnv = { SystemRoot: "C:\\Windows" };
const windows = process.platform === "win32";

test("a program that ships with Windows is named under SystemRoot's System32, whatever the working directory", () => {
  assert.equal(systemProgram("taskkill", WIN), "C:\\Windows\\System32\\taskkill.exe");
  assert.equal(systemProgram("schtasks", WIN), "C:\\Windows\\System32\\schtasks.exe");
  assert.equal(
    systemProgram("powershell.exe", WIN),
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  );
  assert.equal(
    systemProgram("taskkill", { windir: "D:\\WINNT" }),
    "D:\\WINNT\\System32\\taskkill.exe",
  );
  // A copy of the environment keeps the case its shell gave the name (Git Bash: SYSTEMROOT).
  assert.equal(
    systemProgram("taskkill", { SYSTEMROOT: "D:\\WINNT" }),
    "D:\\WINNT\\System32\\taskkill.exe",
  );
  assert.equal(systemProgram("taskkill", {}), "C:\\Windows\\System32\\taskkill.exe");
  // A value that is no full path would start from the working directory again: it is not used.
  for (const root of ["Windows", ".", ".\\Windows", "\\Windows", "C:Windows", ""])
    assert.equal(
      systemProgram("taskkill", { SystemRoot: root, windir: "E:\\Win" }),
      "E:\\Win\\System32\\taskkill.exe",
      root,
    );
  assert.equal(
    systemProgram("taskkill", { SystemRoot: "Windows" }),
    "C:\\Windows\\System32\\taskkill.exe",
  );
});

test("a full Windows path names its drive or share", () => {
  for (const full of ["C:\\x", "c:/x", "\\\\host\\share\\x", "\\\\?\\C:\\x"])
    assert.equal(isFullWindowsPath(full), true, full);
  for (const not of ["x", ".\\x", "..\\x", "\\x", "/x", "C:x", "C:", "", '"C:\\x"'])
    assert.equal(isFullWindowsPath(not), false, not);
  // A `\\host` with no share resolves on the working directory's drive (`C:\host`).
  for (const noShare of ["\\\\host", "//host", "\\\\host\\"])
    assert.equal(isFullWindowsPath(noShare), false, noShare);
  assert.deepEqual(pathDirs({ PATH: "\\\\host;C:\\ok" }), ["C:\\ok"]);
});

test("Windows has no ps: none is started there, and macOS asks the system's", () => {
  const started: string[] = [];
  const record = (file: string) => {
    started.push(file);
    return { status: 0, stdout: " 4242\n", stderr: "" };
  };
  assert.equal(ps(["-o", "ppid=", "-p", "4243"], "win32", record), null);
  assert.deepEqual(started, [], "a ps.exe in the working directory would be the one started");
  assert.equal(ps(["-o", "ppid=", "-p", "4243"], "darwin", record)?.stdout, " 4242\n");
  assert.deepEqual(started, ["ps"]);
});

test("Windows: a program that ships with it is started by its full path, whatever the case of the name", () => {
  assert.equal(programFile("schtasks", WIN, "win32"), "C:\\Windows\\System32\\schtasks.exe");
  assert.equal(programFile("SCHTASKS", WIN, "win32"), "C:\\Windows\\System32\\schtasks.exe");
  assert.equal(
    programFile("powershell.exe", WIN, "win32"),
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  );
});

test("commandLine quotes a hint for the platform's shell: single quotes on POSIX, double quotes on Windows", () => {
  const words = ["share", "/home/jane doe/plan.html", "--as", "it's"];
  assert.equal(commandLine(words, "linux"), `share '/home/jane doe/plan.html' --as 'it'\\''s'`);
  assert.equal(commandLine(words, "darwin"), commandLine(words, "linux"));
  assert.equal(
    commandLine(["C:\\my dir\\", 'say "hi"', "C:\\x\\y.html"], "win32"),
    `"C:\\my dir\\\\" "say ""hi""" C:\\x\\y.html`,
  );
});

test("the service commands start schtasks and PowerShell by their full path on Windows, and the name itself elsewhere", () => {
  const started: string[] = [];
  const record = (file: string) => {
    started.push(file);
    return { status: 0, stdout: "ok", stderr: "" };
  };
  const win = commandRunner(record, WIN, "win32");
  assert.deepEqual(win("schtasks", ["/Query"]), { code: 0, stdout: "ok", stderr: "" });
  win("powershell.exe", ["-NoProfile"]);
  // A name Windows does not ship and PATH does not hold starts nothing: it could not run.
  assert.deepEqual(win("launchctl", ["list"]), {
    code: null,
    stdout: "",
    stderr: "launchctl is not on PATH",
  });
  commandRunner(record, { PATH: "" }, "linux")("systemctl", ["--user", "show-environment"]);
  commandRunner(record, { PATH: "" }, "darwin")("launchctl", ["list"]);
  assert.deepEqual(started, [
    "C:\\Windows\\System32\\schtasks.exe",
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    "systemctl",
    "launchctl",
  ]);
});

test("Windows: a program that does not ship with it is found in PATH's full-path directories, or not started", () => {
  // No such program anywhere in PATH: nothing to start, and never the bare name.
  assert.equal(programFile("tailscale", { PATH: "" }, "win32"), null);
  assert.equal(programFile("tailscale", {}, "win32"), null);
  assert.deepEqual(tailscaleCandidates({ PATH: "" }, "win32"), []);
  assert.deepEqual(tailscaleCandidates({ Path: ".;bin;..\\tools" }, "win32"), []);
  // A path is taken only when it names its drive or share.
  assert.equal(programFile("C:\\Tools\\x.exe", {}, "win32"), "C:\\Tools\\x.exe");
  for (const relative of [
    ".\\tailscale.exe",
    "bin\\tailscale.exe",
    "\\tailscale.exe",
    "/usr/bin/tailscale",
  ])
    assert.equal(programFile(relative, { PATH: "" }, "win32"), null, relative);
});

test("PATH's directories: on Windows only those named by a full path, so never the working directory or a folder below it", () => {
  const env = {
    Path: [
      ".",
      "",
      "bin",
      ".\\node_modules\\.bin",
      "..\\tools",
      "C:\\Tools",
      '"C:\\Program Files\\Tailscale"',
      "\\rooted",
      "C:relative",
      "\\\\srv\\share\\bin",
      "D:/unix/style/",
    ].join(";"),
  };
  assert.deepEqual(pathDirs(env), [
    "C:\\Tools",
    "C:\\Program Files\\Tailscale",
    "\\\\srv\\share\\bin",
    "D:\\unix\\style",
  ]);
  assert.deepEqual(pathDirs({ PATH: "" }), []);
  assert.deepEqual(pathDirs({}), []);
});

test("macOS and Linux: a program name goes to the system as it is, which looks it up in PATH", () => {
  for (const platform of ["linux", "darwin"] as const) {
    for (const name of ["systemctl", "launchctl", "loginctl", "tailscale", "/usr/bin/tailscale"])
      assert.equal(programFile(name, { PATH: "" }, platform), name);
    assert.deepEqual(tailscaleCandidates({ PATH: "" }, platform), [
      "tailscale",
      "/usr/bin/tailscale",
      "/usr/local/bin/tailscale",
      "/opt/homebrew/bin/tailscale",
      "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    ]);
  }
});

test(
  "Windows: a program planted in the working directory is not the one found, by its name or through a relative PATH entry",
  { skip: !windows && "the lookup reads Windows paths from the file system" },
  () => {
    const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-planted-")));
    const installed = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-installed-")));
    try {
      fs.mkdirSync(path.join(project, "bin"));
      for (const dir of [project, path.join(project, "bin")])
        for (const name of ["tailscale.exe", "tailscale.com"])
          fs.writeFileSync(path.join(dir, name), "");
      const here = (PATH: string): NodeJS.ProcessEnv => ({ ...WIN, PATH });

      // Only the planted copies exist: nothing is found, whatever names the working directory.
      for (const PATH of ["", ".", "bin", ".\\bin", `.;bin;${path.relative(os.tmpdir(), project)}`])
        assert.deepEqual(tailscaleCandidates(here(PATH), "win32"), [], PATH);

      // Installed where PATH names a full path: that one, though the planted copy comes first in PATH.
      fs.writeFileSync(path.join(installed, "tailscale.exe"), "");
      const env = here(`.;bin;"${installed}"`);
      assert.deepEqual(
        tailscaleCandidates(env, "win32").map((f) => f.toLowerCase()),
        [path.join(installed, "tailscale.exe").toLowerCase()],
      );
      // What Windows cannot start without a shell is no tailscale: a `.cmd` of that name is passed over.
      fs.rmSync(path.join(installed, "tailscale.exe"));
      fs.writeFileSync(path.join(installed, "tailscale.cmd"), "");
      assert.deepEqual(tailscaleCandidates(env, "win32"), []);
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
      fs.rmSync(installed, { recursive: true, force: true });
    }
  },
);

/** Every `.ts` file under `dir`. */
function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const file = path.join(dir, e.name);
    return e.isDirectory() ? sources(file) : /\.tsx?$/.test(e.name) ? [file] : [];
  });
}

test("no child process in src/cli is started by a program name written in the call, except the ones only macOS and Linux run", () => {
  // `ps`, `systemctl` and `launchctl` are reached on their own platforms only (caller.ts asks `ps`
  // on macOS and the BSDs; service.ts's own `ps` starts nothing on Windows, tested above).
  // Anything else goes through programs.ts.
  const POSIX_ONLY = new Set(["ps", "systemctl", "launchctl"]);
  // `\)?` also takes a call through a wrapper: `promisify(execFile)("gh", ...)`.
  const CALL =
    /(?<![.\w])(spawn|spawnSync|execFile|execFileSync|exec|execSync)\)?\(\s*(["'`])(.*?)\2/g;
  const found: string[] = [];
  for (const file of sources(path.join(ROOT, "src", "cli"))) {
    const text = fs.readFileSync(file, "utf8");
    if (!text.includes("node:child_process")) continue;
    for (const m of text.matchAll(CALL))
      if (!POSIX_ONLY.has(m[3]))
        found.push(`${path.relative(ROOT, file)}: ${m[1]}(${m[2]}${m[3]}${m[2]}`);
  }
  assert.deepEqual(
    found,
    [],
    "name the program with systemProgram or programFile (src/cli/programs.ts): Node on Windows looks for a bare name in the working directory first",
  );
});
