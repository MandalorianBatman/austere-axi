// The unit suite, as `npm test` runs it: `node --test` with its usual report on stdout and, on stderr, a second reporter
// (scripts/test-watcher.ts) that names and ends a test file that hangs, so the run fails within minutes.
// From Node 24, --test-timeout limits each test: one that only waits fails under its own name, with the file's other
// tests still run. Node 22 and 23 apply it to a file as a whole, which would fail the longer files, so there it is left out.
// There is no retry: a hang is a failure to find the cause of.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const major = Number(process.versions.node.split(".")[0]);
const perTest = major >= 24 ? ["--test-timeout=120000"] : [];
const files = process.argv.length > 2 ? process.argv.slice(2) : ["test/*.test.ts"];
// A URL: a Windows path with a drive letter is not a loadable module name.
const watcher = pathToFileURL(path.join(import.meta.dirname, "test-watcher.ts")).href;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "austere-test-unit-"));
const stuck = path.join(dir, "stuck");
// The test runner expands the glob itself, the same way on every platform.
const run = spawnSync(
  process.execPath,
  [
    "--test",
    ...perTest,
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    `--test-reporter=${watcher}`,
    "--test-reporter-destination=stderr",
    ...files,
  ],
  { stdio: "inherit", env: { ...process.env, AUSTERE_AXI_TEST_STUCK_FILE: stuck } },
);
// The watcher ended a file: fail the run even if the runner counted that file as passed.
const ended = fs.existsSync(stuck);
fs.rmSync(dir, { recursive: true, force: true });
process.exit(ended ? 1 : (run.status ?? 1));
