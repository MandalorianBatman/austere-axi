// The `similar:` line of a first open: it names pages of the project that read alike.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { freePort } from "./port.ts";

interface CliResult {
  code: number | null;
  out: string;
}

const PORT = await freePort();
const STATE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-similar-state-")));
const WORK = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-similar-work-")));
const ENV: NodeJS.ProcessEnv = {
  ...process.env,
  AUSTERE_AXI_STATE_DIR: STATE,
  AUSTERE_AXI_PORT: String(PORT),
  AUSTERE_AXI_NO_TAILSCALE: "1",
  AUSTERE_AXI_NO_OPEN: "1",
  AUSTERE_AXI_PERSIST: "1",
  OPENUI_TELEMETRY_DISABLED: "1",
};
for (const name of [
  "PI_SESSION_ID",
  "PI_SESSION_FILE",
  "COPILOT_AGENT_SESSION_ID",
  "CLAUDE_CODE_SESSION_ID",
  "DSH_SESSION_ID",
])
  delete ENV[name];

function cli(args: string[]): Promise<CliResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.resolve("src/cli/main.ts"), ...args], {
      env: ENV,
      cwd: WORK,
    });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.stdin.end();
    child.on("close", (code) => resolve({ code, out }));
  });
}

const html = (
  program: string,
  title: string,
) => `<!doctype html><html><head><title>${title}</title><script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>
<body><script type="text/openui">
${program}
</script></body></html>
`;
const write = (name: string, program: string, title = name): string => {
  const file = path.join(WORK, `${name}.html`);
  fs.writeFileSync(file, html(program, title));
  return file;
};

before(() => {
  fs.mkdirSync(path.join(WORK, ".git"), { recursive: true });
});

after(async () => {
  await cli(["stop"]);
  fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test("the first open of a page lists pages of its project that read alike; a re-open and an unrelated page do not", async () => {
  write(
    "alike-a",
    `root = Stack([head])\nhead = Card([CardHeader("Session storage migration")])`,
    "Session storage migration",
  );
  assert.equal((await cli([path.join(WORK, "alike-a.html")])).code, 0);
  write(
    "alike-b",
    `root = Stack([head])\nhead = Card([CardHeader("Billing export")])`,
    "Billing export",
  );
  const unrelated = await cli([path.join(WORK, "alike-b.html")]);
  assert.doesNotMatch(unrelated.out, /similar:/);

  const second = write(
    "alike-c",
    `root = Stack([head])\nhead = Card([CardHeader("Moving sessions: migration notes")])`,
    "Session migration, take two",
  );
  const first = await cli([second]);
  assert.match(
    first.out,
    /similar:\n\s+- title: Session storage migration\n\s+file: [^\n]*alike-a\.html[^\n]*\n\s+age: \d+[smhd]/,
  );
  assert.doesNotMatch(first.out, /alike-b/);
  assert.match(first.out, /similar_note: [^\n]*find <words>[^\n]*show <page> <statement> --deps/);
  assert.doesNotMatch((await cli([second])).out, /similar:/, "not on a re-open");
});
