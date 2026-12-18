// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): a step's Copy button puts its
// command on the clipboard from inside the card's sandboxed frame, where the clipboard API is refused. And its
// Run in Terminal reaches the server from that frame, with a stand-in for $TERMINAL (Linux only). And a note on a
// step comes back from `card answer` naming the step.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { waitForHealth } from "../health.ts";
import { freePort } from "../port.ts";

const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-card-steps-"));
let port: number;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined;
let env: NodeJS.ProcessEnv;

before(async () => {
  for (const f of ["austere.js", "chrome/shell.js"]) {
    if (!fs.existsSync(path.join("dist", f))) {
      skipReason = `dist/${f} missing; run npm run test:browser (it builds first)`;
      return;
    }
  }
  const launched = await launchBrowser();
  if (!launched.browser) {
    skipReason = launched.reason;
    return;
  }
  browser = launched.browser;
  port = await freePort();
  env = {
    ...process.env,
    AUSTERE_AXI_STATE_DIR: STATE,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_TAILSCALE: "1",
    OPENUI_TELEMETRY_DISABLED: "1",
    SHELL: "/bin/sh",
    // Types Return into the wrapper, where the owner would.
    TERMINAL: path.join(STATE, "terminal.sh"),
  };
  delete env.FM_HOME;
  fs.writeFileSync(env.TERMINAL!, `#!/bin/sh\nprintf '\\n\\n' | /bin/sh "$2" >/dev/null 2>&1 &\n`, {
    mode: 0o755,
  });
  server = spawn(process.execPath, ["src/cli/main.ts", "server", "--port", String(port)], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  await waitForHealth(port, server);
});

after(async () => {
  await browser?.close();
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = new Promise((r) => server.once("exit", r));
    server.kill();
    await exited;
  }
  fs.rmSync(STATE, { recursive: true, force: true });
});

/** Posts a card with one step and opens it in the owner's hub. */
async function openStepCard(title: string, command: string) {
  const posted = spawnSync(
    process.execPath,
    // prettier-ignore
    ["src/cli/main.ts", "card", "post", "--title", title, "--action", "Done", "--body", "-"],
    {
      env,
      input: `root = Stack([steps])\nsteps = YourSteps([one])\none = YourStep("Run it", ${JSON.stringify(command)}, "It asks for your password.")\n`,
      encoding: "utf8",
    },
  );
  assert.equal(posted.status, 0, posted.stdout + posted.stderr);
  const id = /\b([a-f0-9]{12})\b/.exec(posted.stdout)![1];
  const login = spawnSync(process.execPath, ["src/cli/main.ts", "login"], {
    env: { ...env, AUSTERE_AXI_NO_OPEN: "1" },
    encoding: "utf8",
  });
  const code = /login=([\w-]+)/.exec(login.stdout)![1];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/?view=cards&login=${code}`);
  await page.locator("[data-card]", { hasText: title }).click({ position: { x: 20, y: 14 } });
  return { id, context, page, frame: page.frameLocator(".cf-body iframe") };
}

test("Copy on a card's step puts its command on the clipboard", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { context, page, frame } = await openStepCard(
    "Install ffmpeg",
    "sudo apt update\nsudo apt install ffmpeg",
  );
  try {
    // For the hub's own page, to read the clipboard back; the card's opaque frame gets neither.
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.evaluate(() => navigator.clipboard.writeText("before the click"));
    await frame.getByRole("button", { name: "Copy: command of step 1" }).click();
    // Chrome on Windows turns each line break into CRLF on the clipboard, whichever way a page copies.
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      process.platform === "win32"
        ? "sudo apt update\r\nsudo apt install ffmpeg"
        : "sudo apt update\nsudo apt install ffmpeg",
    );
  } finally {
    await context.close();
  }
});

test(
  "Run in Terminal on a card's step runs it and puts the result in the thread",
  { skip: process.platform !== "linux" && "the stand-in terminal is $TERMINAL, Linux only" },
  async (t) => {
    if (skipReason) return t.skip(skipReason);
    const { context, page, frame } = await openStepCard("Say hello", "echo hello-from-the-card");
    try {
      await frame.getByRole("button", { name: "Run in Terminal: command of step 1" }).click();
      const result = page.locator(".cf-msg.terminal");
      await result.waitFor({ timeout: 20_000 });
      assert.match(await result.innerText(), /Step 1 done: exit status 0\s+hello-from-the-card/);
      // The line that asked for Return goes once the result is in.
      await page.getByText("Press Return there").waitFor({ state: "detached", timeout: 5_000 });
    } finally {
      await context.close();
    }
  },
);

test("a note on a card's step comes back from card answer as step 1", async (t) => {
  // The austere-cards skill says an answer's notes name the part they are on, such as "step 1"; the
  // statement's own name was all that came back.
  if (skipReason) return t.skip(skipReason);
  const { id, context, page, frame } = await openStepCard("Sign in to the bank", "bank login");
  try {
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: /Annotate/ }).click();
    await frame.getByText("Run it").click();
    await page.keyboard.type("Use the staging account");
    await page.keyboard.press("Enter");
    await dialog.locator(".cf-notes li", { hasText: "Use the staging account" }).waitFor();
    await dialog.getByRole("button", { name: /Send now/ }).click();
    await dialog
      .locator(".cf-sent, .cf-thread", { hasText: /Sent|Taken/ })
      .first()
      .waitFor();
    const read = spawnSync(process.execPath, ["src/cli/main.ts", "card", "answer", id], {
      env: { ...env, AUSTERE_AXI_FORMAT: "json" },
      encoding: "utf8",
    });
    assert.equal(read.status, 0, read.stdout + read.stderr);
    const notes = (JSON.parse(read.stdout) as { notes?: { note: string; part?: string }[] }).notes;
    assert.deepEqual(
      notes?.map((n) => `${n.part}: ${n.note}`),
      ["step 1: Use the staging account"],
    );
  } finally {
    await context.close();
  }
});
