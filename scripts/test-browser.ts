// The browser suite, as `npm run test:browser` runs it after its build step.
// From Node 24, --test-timeout limits each test: one that hangs fails under its own name and the rest still run.
// Node 22 and 23 apply it to each test file as a whole, which would fail the longer files, so there it is left out.
import { spawnSync } from "node:child_process";

const major = Number(process.versions.node.split(".")[0]);
const perTest = major >= 24 ? ["--test-timeout=180000"] : [];
// The test runner expands the glob itself, the same way on every platform.
const run = spawnSync(process.execPath, ["--test", ...perTest, "test/browser/*.test.ts"], {
  stdio: "inherit",
});
process.exit(run.status ?? 1);
