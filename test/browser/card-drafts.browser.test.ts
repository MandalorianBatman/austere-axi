// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): a draft card's placeholders fill in as it is
// patched, in the grid and focused, with no frame loading again; it cannot be answered until it is written; a draft
// that stopped says so and Done puts it away.
// Source: the task "Cards that fill in section by section while the agent writes" (realtime cards plan, part
// card-drafts).
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser, FrameLocator, Page } from "playwright-core";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { openDatabase } from "../../src/cli/hub.ts";
import { DRAFT_STALL_MS } from "../../src/shared/card-draft.ts";
import { waitForHealth } from "../health.ts";
import { freePort } from "../port.ts";
import { pressAway } from "./press-away.ts";

const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-card-drafts-"));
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
    AUSTERE_AXI_PULSE_MS: "300",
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

function card(args: string[], input: string): string {
  const r = spawnSync(process.execPath, ["src/cli/main.ts", "card", ...args], {
    env,
    input,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout;
}

/** Posts a draft with a button; returns its id. */
function draft(task: string): string {
  const out = card(
    // prettier-ignore
    ["post", "--draft", "--title", `Draft ${task}`, "--project", "live", "--task", task, "--action", "Ship", "--body", "-"],
    'root = Stack([intro, why, plan])\nintro = TextContent("Two sections follow.")\n',
  );
  return /^id: "?([a-f0-9]{12})"?$/m.exec(out)![1];
}

async function signedIn(): Promise<Page> {
  const login = spawnSync(process.execPath, ["src/cli/main.ts", "login"], {
    env: { ...env, AUSTERE_AXI_NO_OPEN: "1" },
    encoding: "utf8",
  });
  const code = /login=([\w-]+)/.exec(login.stdout)![1];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/?view=inbox&login=${code}`);
  return page;
}

/** The body's placeholders: the names the draft's root leaves unwritten, until their sections land. */
const unwritten = (frame: FrameLocator) =>
  frame
    .locator('.austere-node:is([data-oui-id="why"], [data-oui-id="plan"])')
    .filter({ hasNotText: /section landed/ });

/** How many times a card's page has been loaded into a frame so far. */
function loads(page: Page): () => number {
  let n = 0;
  page.on("framenavigated", (f) => {
    if (f !== page.mainFrame() && /\/hub\/card\/[a-f0-9]{12}(?:[/?#]|$)/.test(f.url())) n++;
  });
  return () => n;
}

test("placeholders fill in with no frame reload, and the card is answerable only once written", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const id = draft("fill");
  const page = await signedIn();
  try {
    const loaded = loads(page);
    const item = page.locator(`[data-card="${id}"]`);
    const grid = item.frameLocator(".cc-body iframe");
    await unwritten(grid).first().waitFor();
    assert.equal(await unwritten(grid).count(), 2);
    await item.getByText("Writing", { exact: true }).waitFor();
    assert.equal(await item.locator(".cc-dot").count(), 0, "not new while it is written");

    await item.locator(".cc-open").click();
    const dialog = page.getByRole("dialog");
    const body = dialog.frameLocator(".cf-body iframe");
    await unwritten(body).first().waitFor();
    // Intent (owner's review of the card): a loading block with no card around it and no text.
    const looks = await unwritten(body).evaluateAll((els) =>
      els.map((el) => ({
        text: (el as HTMLElement).innerText.trim(),
        border: getComputedStyle(el).borderTopStyle,
        lines: getComputedStyle(el).backgroundImage.split("linear-gradient(").length - 1,
      })),
    );
    assert.deepEqual(looks, [
      { text: "", border: "none", lines: 3 },
      { text: "", border: "none", lines: 3 },
    ]);
    await dialog.getByText("Writing", { exact: true }).waitFor();
    const ship = dialog.getByRole("button", { name: /^Ship/ });
    const sendNow = dialog.getByRole("button", { name: /Send now/ });
    const reply = dialog.getByRole("textbox");
    assert.ok(await ship.isDisabled());
    assert.ok(await sendNow.isDisabled());
    assert.ok(await reply.isDisabled());
    const before = loaded();
    // Intent: no answer is taken on a card being written; a note typed now would be dropped by the next patch.
    const select = () => body.getByText("Two sections follow.").click({ clickCount: 3 });
    const offer = body.locator(".austere-selbtn");
    await select();
    await page.waitForTimeout(300);
    assert.ok(await offer.isHidden(), "no note on a card being written");

    card(["patch", id, "--body", "-"], 'why = TextContent("First section landed.")\n');
    await body.getByText("First section landed.").waitFor({ timeout: 8000 });
    await grid.getByText("First section landed.").waitFor({ timeout: 8000 });
    assert.equal(await unwritten(body).count(), 1);
    assert.ok(await ship.isDisabled(), "still being written");

    card(["patch", id, "--body", "-"], 'plan = TextContent("Second section landed.")\n');
    await body.getByText("Second section landed.").waitFor({ timeout: 8000 });
    await grid.getByText("Second section landed.").waitFor({ timeout: 8000 });
    assert.equal(loaded(), before, "no frame loaded again");
    await dialog.getByText("Writing", { exact: true }).waitFor({ state: "detached" });
    await select();
    await offer.waitFor();
    await dialog.getByText("Writing", { exact: true }).waitFor({ state: "detached" });
    assert.ok(await ship.isEnabled());
    assert.ok(await reply.isEnabled());
    await ship.click();
    await sendNow.click();
    await dialog.getByText(/^Sent just now/).waitFor();
  } finally {
    await page.context().close();
  }
});

test("a note half typed when its card starts being written again is kept", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const id = draft("note");
  card(
    ["patch", id, "--body", "-"],
    'why = TextContent("First.")\nplan = TextContent("Second.")\n',
  );
  const page = await signedIn();
  try {
    await page.locator(`[data-card="${id}"] .cc-open`).click();
    const dialog = page.getByRole("dialog");
    const body = dialog.frameLocator(".cf-body iframe");
    await body.getByText("Two sections follow.").click({ clickCount: 3 });
    await body.locator(".austere-selbtn").click();
    await body.locator(".austere-pop textarea").fill("Shorter, please.");
    assert.equal(draft("note"), id, "posted again as the same card");
    const kept = dialog.getByRole("list", { name: "Your notes" }).getByText("Shorter, please.");
    await kept.waitFor({ timeout: 8000 });
    card(["patch", id, "--body", "-"], 'why = TextContent("First section landed.")\n');
    await body.getByText("First section landed.").waitFor({ timeout: 8000 });
    assert.ok(await kept.isVisible());
    // Closed before the last patch: the note is there on the finished card, and an ordinary repost still drops it.
    await pressAway(page, "Escape", () => dialog.waitFor({ state: "detached" }));
    const grid = page.locator(`[data-card="${id}"]`);
    card(["patch", id, "--body", "-"], 'plan = TextContent("Second section landed.")\n');
    await grid.getByText("Writing", { exact: true }).waitFor({ state: "detached", timeout: 8000 });
    await grid.locator(".cc-open").click();
    await kept.waitFor();
    await pressAway(page, "Escape", () => dialog.waitFor({ state: "detached" }));
    card(
      // prettier-ignore
      ["post", "--title", "Draft note", "--project", "live", "--task", "note", "--action", "Ship", "--body", "-"],
      'root = Stack([intro])\nintro = TextContent("Posted whole.")\n',
    );
    await grid
      .frameLocator(".cc-body iframe")
      .getByText("Posted whole.")
      .waitFor({ timeout: 8000 });
    await grid.locator(".cc-open").click();
    await body.getByText("Posted whole.").waitFor();
    assert.equal(await kept.count(), 0);
  } finally {
    await page.context().close();
  }
});

test("a draft not patched for half an hour says it stopped, and Done puts it away", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const id = draft("stalled");
  // The clock is stood in by aging the draft's own time.
  const db = await openDatabase(path.join(STATE, "hub.db"));
  db.prepare("UPDATE cards SET draft = json_set(draft, '$.at', ?) WHERE id = ?").run(
    Date.now() - DRAFT_STALL_MS,
    id,
  );
  db.close();
  const page = await signedIn();
  try {
    const item = page.locator(`[data-card="${id}"]`);
    await item.getByText("Stopped", { exact: true }).waitFor();
    await item.getByText("Stopped before it was finished").waitFor();
    await item.getByRole("button", { name: "Done" }).click();
    await item.getByText("Stopped", { exact: true }).waitFor({ state: "detached" });
    await item.getByText("Done", { exact: true }).waitFor();
  } finally {
    await page.context().close();
  }
});
