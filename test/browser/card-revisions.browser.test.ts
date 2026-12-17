// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): a card posted again after the owner saw it
// outlines the statements that changed and says so in its thread, with links to them.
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

const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-card-revisions-"));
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

const V1 =
  'root = Stack([intro, note])\nintro = TextContent("Ship on Friday?")\nnote = TextContent("Nothing else changed.")\n';
const V2 = V1.replace("Friday", "Thursday");

const cli = (args: string[], input?: string) =>
  spawnSync(process.execPath, ["src/cli/main.ts", ...args], { env, input, encoding: "utf8" });

test("a card posted again outlines what changed since it was seen and names it in the thread", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const post = (body: string) =>
    cli(
      ["card", "post", "--title", "Ship?", "--task", "T-1", "--action", "Ship", "--body", "-"],
      body,
    );
  assert.equal(post(V1).status, 0);
  const login = spawnSync(process.execPath, ["src/cli/main.ts", "login"], {
    env: { ...env, AUSTERE_AXI_NO_OPEN: "1" },
    encoding: "utf8",
  });
  const code = /login=([\w-]+)/.exec(login.stdout)![1];
  const context = await browser.newContext({ viewport: { width: 900, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/?view=cards&login=${code}`);
    await page.locator("[data-card]").click({ position: { x: 20, y: 14 } });
    const frame = page.getByRole("dialog", { name: "Ship?" }).frameLocator("iframe");
    await frame.getByText("Ship on Friday?").waitFor();
    assert.equal(await frame.locator(".austere-mark").count(), 0, "nothing changed yet");

    assert.equal(post(V2).status, 0);
    await frame.getByText("Ship on Thursday?").waitFor();
    // The page sends "ready" and the chrome answers with the outline: only the statement that changed.
    await frame.locator(".austere-mark").first().waitFor();
    assert.equal(await frame.locator(".austere-mark").count(), 1);
    const thread = page.getByRole("list", { name: "Thread" });
    await thread.getByText("Changed the text").waitFor();
    assert.match(await thread.innerText(), /Version 2/);
    await thread.getByRole("button", { name: "intro" }).click();
    assert.equal(await frame.locator(".austere-mark").count(), 1);
  } finally {
    await context.close();
  }
});
