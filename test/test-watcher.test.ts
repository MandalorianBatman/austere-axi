// scripts/test-unit.ts, the runner behind `npm test`. Source of every intent here: the approved goal "npm test never
// sits silent for hours: a test file that hangs is named, with the test it was in, then ended with its whole process
// tree, and the run fails within minutes with the other files finished".
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const RUNNER = path.resolve(import.meta.dirname, "..", "scripts", "test-unit.ts");
const MAJOR = Number(process.versions.node.split(".")[0]);

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("a hung test file is named, ended with the child it waits on, and fails the run; the others finish", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "austere-watcher-"));
  try {
    const pidFile = path.join(dir, "child.pid");
    fs.writeFileSync(
      path.join(dir, "fine.test.ts"),
      `import { test } from "node:test";\ntest("quick one", () => {});\n`,
    );
    // A request that nothing answers, as in a test that waits on a server's reply.
    fs.writeFileSync(
      path.join(dir, "answer.test.ts"),
      `import http from "node:http";
import { test } from "node:test";
test("before the wait", () => {});
test("waits for an answer", async () => {
  const server = http.createServer(() => {}).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  await new Promise((r) => http.get({ host: "127.0.0.1", port: (server.address() as { port: number }).port }, r));
});
`,
    );
    // A command that never ends: its process is a grandchild of the runner, and must not outlive the file.
    fs.writeFileSync(
      path.join(dir, "command.test.ts"),
      `import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { test } from "node:test";
test("waits on a command", () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
  spawnSync(process.execPath, ["-e", "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)"]);
});
`,
    );
    const env: NodeJS.ProcessEnv = { ...process.env, AUSTERE_AXI_TEST_SILENCE_MS: "4000" };
    // The runner of this file sets these for its own children: a nested run would report into it.
    delete env.NODE_TEST_CONTEXT;
    const began = Date.now();
    const run = spawnSync(
      process.execPath,
      [RUNNER, "fine.test.ts", "answer.test.ts", "command.test.ts"],
      { cwd: dir, env, encoding: "utf8", timeout: 90_000 },
    );
    const told = `${run.stderr}\n${run.stdout}`;
    assert.notEqual(run.status, 0, told);
    assert.ok(Date.now() - began < 60_000, `${Date.now() - began} ms`);
    assert.match(run.stderr, /STUCK: answer\.test\.ts did nothing for 4 s/, told);
    assert.match(run.stderr, /STUCK: command\.test\.ts did nothing for 4 s/, told);
    // Node 22 and 23 report a file's events only when it ends, so there the file is named and not its test.
    if (MAJOR >= 24) assert.match(run.stderr, /in "waits for an answer"/, told);
    assert.match(run.stdout, /quick one/, told);
    const child = Number(fs.readFileSync(pidFile, "utf8"));
    assert.ok(child > 0 && !alive(child), `the command's process ${child} is still running`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
