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

// Tall, so the last statement is below the card's visible part and a link to it has to scroll.
const FILLER = Array.from({ length: 14 }, (_, i) => `f${i} = TextContent("Filler line ${i}.")`);
const V1 = [
  `root = Stack([intro, ${FILLER.map((_, i) => `f${i}`).join(", ")}, last])`,
  'intro = TextContent("Ship on Friday?")',
  ...FILLER,
  'last = TextContent("Rollback plan: none.")',
].join("\n");
const V2 = V1.replace("Friday", "Thursday").replace("none", "revert the tag");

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
  const context = await browser.newContext({ viewport: { width: 900, height: 560 } });
  try {
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/?view=inbox&login=${code}`);
    await page.locator("[data-card]").click({ position: { x: 20, y: 14 } });
    const frame = page.getByRole("dialog", { name: "Ship?" }).frameLocator("iframe");
    await frame.getByText("Ship on Friday?").waitFor();
    assert.equal(await frame.locator(".austere-mark").count(), 0, "nothing changed yet");

    assert.equal(post(V2).status, 0);
    await frame.getByText("Ship on Thursday?").waitFor();
    // The chrome sends the outline with the new body: the two statements that changed, no others.
    await frame.locator(".austere-mark").nth(1).waitFor();
    assert.equal(await frame.locator(".austere-mark").count(), 2);
    // The same two statements change again while the card stays open: the outline stays, as after a load.
    assert.equal(
      post(V2.replace("Thursday", "Monday").replace("revert the tag", "revert")).status,
      0,
    );
    await frame.getByText("Ship on Monday?").waitFor();
    await new Promise((r) => setTimeout(r, 3000));
    assert.equal(
      await frame.locator(".austere-mark").count(),
      2,
      "still outlined after a second re-post",
    );
    const thread = page.getByRole("list", { name: "Thread" });
    await thread.getByText("Changed the text").first().waitFor();
    assert.match(await thread.innerText(), /Version 2/);

    // A link outlines only its statement and brings it into view in the card's own scroller.
    const body = page.getByRole("dialog", { name: "Ship?" }).locator(".cf-body");
    assert.equal(await body.evaluate((el) => el.scrollTop), 0);
    await thread.getByRole("button", { name: "last" }).last().click();
    await page.waitForFunction(
      () => document.querySelector<HTMLElement>(".cf-body")!.scrollTop > 100,
    );
    assert.equal(await frame.locator(".austere-mark").count(), 1);
  } finally {
    await context.close();
  }
});

test("a link to a statement inside a closed fold opens the fold and outlines it", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const folded = (why: string) =>
    [
      "root = Stack([intro, folds])",
      'intro = TextContent("Ship on Friday?")',
      'folds = Accordion([item], "closed")',
      'item = AccordionItem("why", "Why Friday", [reason])',
      `reason = TextContent("${why}")`,
    ].join("\n");
  const post = (body: string) =>
    cli(
      ["card", "post", "--title", "Folded?", "--task", "T-2", "--action", "Ship", "--body", "-"],
      body,
    );
  assert.equal(post(folded("Quiet week.")).status, 0);
  const login = spawnSync(process.execPath, ["src/cli/main.ts", "login"], {
    env: { ...env, AUSTERE_AXI_NO_OPEN: "1" },
    encoding: "utf8",
  });
  const code = /login=([\w-]+)/.exec(login.stdout)![1];
  const context = await browser.newContext({ viewport: { width: 900, height: 560 } });
  try {
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/?view=inbox&login=${code}`);
    await page
      .locator("[data-card]")
      .filter({ hasText: "Folded?" })
      .click({ position: { x: 20, y: 14 } });
    const frame = page.getByRole("dialog", { name: "Folded?" }).frameLocator("iframe");
    await frame.getByText("Ship on Friday?").waitFor();
    assert.equal(post(folded("Release freeze.")).status, 0);
    // The frame has loaded the new version (its text is in the page, still folded) before the link is pressed.
    await frame.getByText("Release freeze.").waitFor({ state: "attached" });
    const thread = page.getByRole("list", { name: "Thread" });
    await thread.getByRole("button", { name: "reason" }).click();
    await frame.getByText("Release freeze.").waitFor({ state: "visible" });
    await frame.locator(".austere-mark").first().waitFor();
    assert.equal(await frame.locator(".austere-mark").count(), 1);
  } finally {
    await context.close();
  }
});

test("a changed choice outlines its question, not the unchanged text beside it", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const body = (options: string) =>
    [
      "root = Stack([why, pick])",
      'why = TextContent("Ship on Friday?")',
      `pick = RadioGroup("when", [${options.split(",").map((_, i) => `o${i}`)}])`,
      ...options.split(",").map((o, i) => `o${i} = RadioItem("${o}", "", "${o}")`),
    ].join("\n");
  const post = (options: string) =>
    cli(
      ["card", "post", "--title", "Choose?", "--task", "T-3", "--action", "Ship", "--body", "-"],
      body(options),
    );
  assert.equal(post("Friday,Monday").status, 0);
  const login = spawnSync(process.execPath, ["src/cli/main.ts", "login"], {
    env: { ...env, AUSTERE_AXI_NO_OPEN: "1" },
    encoding: "utf8",
  });
  const code = /login=([\w-]+)/.exec(login.stdout)![1];
  const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
  try {
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/?view=inbox&login=${code}`);
    await page
      .locator("[data-card]")
      .filter({ hasText: "Choose?" })
      .click({ position: { x: 20, y: 14 } });
    const frame = page.getByRole("dialog", { name: "Choose?" }).frameLocator("iframe");
    await frame.getByText("Ship on Friday?").waitFor();
    assert.equal(post("Friday,Monday,Never").status, 0);
    await frame.getByText("Never", { exact: true }).waitFor();
    await frame.locator(".austere-mark").first().waitFor();
    // Only the question is outlined: the box sits inside the choice field, and the unchanged text has none.
    assert.equal(await frame.locator(".austere-mark").count(), 1);
    // Found and measured in one call: the page draws its outlines anew on each layout pass, so a handle to one
    // can point at an outline already removed, whose box is empty.
    const outlined = await frame.locator("html").evaluate(() => {
      const mark = document.querySelector(".austere-mark")!;
      const text = [...document.querySelectorAll("*")].find(
        (e) => !e.children.length && e.textContent === "Ship on Friday?",
      )!;
      return mark.getBoundingClientRect().top >= text.getBoundingClientRect().bottom - 1;
    });
    assert.ok(outlined, "the outline starts below the unchanged text");
  } finally {
    await context.close();
  }
});
