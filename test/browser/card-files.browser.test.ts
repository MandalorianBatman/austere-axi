// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): the focused card lists the files of
// `card post --file` with Save and View, and the list leaves the answer buttons on screen.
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

const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-card-files-"));
const LOG = path.resolve("LICENSE");
const PDF = path.resolve("test/fixtures/cards/report.pdf");
const VIDEO = path.resolve("docs/demo.mp4");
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

test("the focused card saves and views its files", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const posted = spawnSync(
    process.execPath,
    // prettier-ignore
    ["src/cli/main.ts", "card", "post", "--title", "Ship the release?", "--action", "Ship", ...[LOG, PDF, VIDEO].flatMap((f) => ["--file", f]), "--body", "-"],
    {
      env,
      input: 'root = Stack([a])\na = TextContent("The run is attached.")\n',
      encoding: "utf8",
    },
  );
  assert.equal(posted.status, 0, posted.stdout + posted.stderr);
  const login = spawnSync(process.execPath, ["src/cli/main.ts", "login"], {
    env: { ...env, AUSTERE_AXI_NO_OPEN: "1" },
    encoding: "utf8",
  });
  const code = /login=([\w-]+)/.exec(login.stdout)![1];
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/?view=inbox&login=${code}`);
    await page.locator("[data-card]").click({ position: { x: 20, y: 14 } });
    const rows = page.getByRole("list", { name: "Files" }).getByRole("listitem");
    await rows.nth(2).waitFor();
    assert.deepEqual(await rows.allInnerTexts().then((all) => all.map((r) => r.split(/\s+/)[0])), [
      "LICENSE",
      "report.pdf",
      "demo.mp4",
    ]);
    // 13,924 bytes: the committed PDF, unlike the recorded demo, stays as it is.
    assert.match(await rows.nth(1).innerText(), /14 KB/);

    for (const [i, file] of [LOG, PDF, VIDEO].entries()) {
      const download = page.waitForEvent("download");
      await rows.nth(i).getByRole("link", { name: /^Save/ }).click();
      const saved = await download;
      assert.equal(saved.suggestedFilename(), path.basename(file));
      assert.ok(fs.readFileSync(await saved.path()).equals(fs.readFileSync(file)), file);
    }

    const view = async (i: number) => {
      const opening = context.waitForEvent("page");
      await rows.nth(i).getByRole("link", { name: /^View/ }).click();
      return opening;
    };
    const log = await view(0);
    await log.waitForLoadState();
    // A CRLF checkout (Windows) shows LF: the browser's parser reads every CRLF of a text file as LF. Save, above,
    // compares the bytes.
    const shown = fs.readFileSync(LOG, "utf8").replaceAll("\r\n", "\n");
    assert.equal(await log.locator("body").innerText(), shown);
    const video = await view(2);
    // Asked from out here: in its sandboxed document no script of the page runs, so none can poll.
    const width = () => video.evaluate(() => document.querySelector("video")?.videoWidth ?? 0);
    // As long as Playwright's own waits.
    for (const until = Date.now() + 30_000; !(await width()) && Date.now() < until;)
      await page.waitForTimeout(100);
    assert.ok((await width()) > 0, "the video did not load");
  } finally {
    await context.close();
  }
});

// A list that keeps its height on a short window pushes the buttons out of the card.
test("a short window keeps the answer buttons on screen under the most files a card takes", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const work = fs.mkdtempSync(path.join(STATE, "many-"));
  const files = Array.from({ length: 8 }, (_, i) => {
    const file = path.join(work, `run-${i + 1}.log`);
    fs.copyFileSync(LOG, file);
    return file;
  });
  const posted = spawnSync(
    process.execPath,
    // prettier-ignore
    ["src/cli/main.ts", "card", "post", "--title", "Ship all eight?", "--action", "Ship", ...files.flatMap((f) => ["--file", f]), "--body", "-"],
    {
      env,
      input: 'root = Stack([a])\na = TextContent("The runs are attached.")\n',
      encoding: "utf8",
    },
  );
  assert.equal(posted.status, 0, posted.stdout + posted.stderr);
  const login = spawnSync(process.execPath, ["src/cli/main.ts", "login"], {
    env: { ...env, AUSTERE_AXI_NO_OPEN: "1" },
    encoding: "utf8",
  });
  const code = /login=([\w-]+)/.exec(login.stdout)![1];
  const context = await browser.newContext({ viewport: { width: 1280, height: 600 } });
  try {
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/?view=inbox&login=${code}`);
    await page.getByRole("button", { name: "Ship all eight?" }).first().click();
    await page.locator(".cf-files").waitFor();
    // The body has said how tall it is, so the card has its final layout.
    await page.locator('.cf-body iframe:not([style*="height: 160px"])').waitFor();
    // Measured without clicking first: a click scrolls even a box that hides its overflow, which the owner cannot.
    const out = await page.evaluate(() => {
      const card = document.querySelector(".card-focus")!.getBoundingClientRect();
      return [...document.querySelectorAll(".card-focus .cf-row button")]
        .filter((b) => b.getBoundingClientRect().bottom > Math.min(card.bottom, innerHeight))
        .map((b) => b.textContent);
    });
    assert.deepEqual(out, []);
  } finally {
    await context.close();
  }
});
