// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): a step's Copy button puts its
// command on the clipboard from inside the card's sandboxed frame, where the clipboard API is refused.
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
  };
  delete env.FM_HOME;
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

test("Copy on a card's step puts its command on the clipboard", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const posted = spawnSync(
    process.execPath,
    ["src/cli/main.ts", "card", "post", "--title", "Install ffmpeg", "--body", "-"],
    {
      env,
      input:
        'root = Stack([steps])\nsteps = YourSteps([install])\ninstall = YourStep("Install ffmpeg", "sudo apt update\\nsudo apt install ffmpeg", "It asks for your password.")\n',
      encoding: "utf8",
    },
  );
  assert.equal(posted.status, 0, posted.stdout + posted.stderr);
  const login = spawnSync(process.execPath, ["src/cli/main.ts", "login"], {
    env: { ...env, AUSTERE_AXI_NO_OPEN: "1" },
    encoding: "utf8",
  });
  const code = /login=([\w-]+)/.exec(login.stdout)![1];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    // For the hub's own page, to read the clipboard back; the card's opaque frame gets neither.
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/?view=cards&login=${code}`);
    await page.locator("[data-card]").click({ position: { x: 20, y: 14 } });
    await page.evaluate(() => navigator.clipboard.writeText("before the click"));
    await page
      .frameLocator(".cf-body iframe")
      .getByRole("button", { name: "Copy: command of step 1" })
      .click();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      "sudo apt update\nsudo apt install ffmpeg",
    );
  } finally {
    await context.close();
  }
});
