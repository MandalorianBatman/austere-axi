// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH, and Node 24 for the First
// mate's core): the First mate's views against the stand-in model. A request written in the First
// mate tab ends as landed work, merged from its card in Cards; Tasks closes work; Settings shows it
// running. Set FIRST_MATE_SHOTS to a folder to keep screenshots.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import {
  ASK_TITLE,
  MERGE_TITLE,
  NOTE_FILE,
  startWorld,
  type World,
} from "../../scripts/lib/first-mate-world.ts";

let world: World;
let browser: Browser;
let page: Page;
let skipReason: string | undefined;
const problems: string[] = [];

before(async () => {
  if (Number(process.versions.node.split(".")[0]) < 24) {
    skipReason = "the First mate needs Node 24";
    return;
  }
  const launched = await launchBrowser();
  if (!launched.browser) {
    skipReason = launched.reason;
    return;
  }
  browser = launched.browser;
  world = await startWorld();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const [name, ...value] = world.cookie.split("=");
  await context.addCookies([{ name: name ?? "", value: value.join("="), url: world.origin }]);
  page = await context.newPage();
  page.on("pageerror", (e) => problems.push(e.message));
});

after(async () => {
  await browser?.close();
  await world?.close();
});

async function view(id: string): Promise<void> {
  await page.goto(`${world.origin}/?view=${id}`);
}

async function shot(name: string): Promise<void> {
  const dir = process.env.FIRST_MATE_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
}

async function ask(words: string): Promise<void> {
  await view("chat");
  const box = page.getByRole("textbox", { name: "Message to the First mate" });
  await box.fill(words);
  await box.press("Enter");
  await page.locator(".chat-turn.mate", { hasText: "under way" }).last().waitFor();
}

test("Settings shows the First mate running, with every section's chip in view", async (t) => {
  if (skipReason) return t.skip(skipReason);
  await view("settings");
  const section = page.locator("#set-first-mate");
  await section.getByText("Running", { exact: true }).waitFor();
  await section.getByRole("button", { name: "Turn off" }).waitFor();
  const cut = await page.locator(".set-nav").evaluate((nav) => nav.scrollWidth - nav.clientWidth);
  assert.ok(cut <= 0, `the section chips overflow by ${cut} px`);
  await shot("settings");
});

// Intent: the owner signs in to a subscription from Settings. The core loads each sign-in's code on
// demand, which its bundle has to carry. Codex, because its code is the core's own: a Claude sign-in
// runs the installed claude program, which opens a browser of its own.
test("a browser sign-in starts from Settings and offers its page", async (t) => {
  if (skipReason) return t.skip(skipReason);
  await view("settings");
  const row = page.locator(".core-list li", { hasText: "Codex" });
  await row.getByRole("button", { name: "Sign in" }).click();
  // The browser way: it only writes the page's address and waits, so nothing leaves this computer.
  await page.getByRole("combobox", { name: /login method/ }).selectOption("browser");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("link", { name: "Open the sign-in page" }).waitFor();
  await page.getByRole("button", { name: "Cancel sign-in" }).click();
});

test("a request in the First mate tab is merged from its card in Cards and reads done", async (t) => {
  if (skipReason) return t.skip(skipReason);
  await ask(`${world.spawnMarker} ${ASK_TITLE}`);
  await shot("chat");
  // A card that has not drawn waits off the grid, so nothing moves when it does.
  await page.addInitScript(() => {
    new MutationObserver(() => {
      for (const frame of document.querySelectorAll<HTMLIFrameElement>("iframe.core-frame"))
        // Written once: the write is itself a change this observer sees.
        if (
          !document.documentElement.dataset.early &&
          frame.style.opacity === "0" &&
          !frame.closest(".cc-cell.arriving")
        )
          document.documentElement.dataset.early = "true";
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
  await view("cards");
  const card = page.locator("article.core-card", {
    has: page.getByRole("heading", { name: MERGE_TITLE }),
  });
  await card.waitFor({ timeout: 90_000 });
  await card.locator(".core-risk").waitFor();
  assert.equal(await page.locator("html").getAttribute("data-early"), null, "placed undrawn");
  const waiting = page.getByRole("region", { name: "Waiting on you" });
  await waiting.getByRole("button", { name: MERGE_TITLE }).waitFor();
  await card.frameLocator("iframe").getByText("The project had no shakedown note.").waitFor();
  await shot("cards");
  assert.ok(!fs.existsSync(path.join(world.project, NOTE_FILE)), "nothing lands before the click");
  await card.locator("footer button.ink").click();
  await world.until("the work on main", () =>
    fs.existsSync(path.join(world.project, NOTE_FILE)) ? true : undefined,
  );
  await view("tasks");
  const row = page.locator(".core-board button", { hasText: ASK_TITLE });
  await row.getByText("Done", { exact: true }).waitFor();
});

test("Close in a task's record closes work in progress", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const title = "look over meterlab";
  await ask(`${world.spawnMarker} ${title}`);
  await view("tasks");
  await page.locator(".core-board button", { hasText: title }).click();
  const record = page.locator(".core-record");
  await record.getByRole("button", { name: "Stop" }).waitFor();
  // The board's count is read on its own, so it has to follow the task's start too.
  await page.getByText("1 working", { exact: true }).waitFor();
  await shot("record");
  await record.getByRole("button", { name: "Close", exact: true }).click();
  await record.locator(".core-meta", { hasText: /^Done/ }).waitFor();
});

test("nothing errored, and nothing reached for the core's maker", (t) => {
  if (skipReason) return t.skip(skipReason);
  assert.deepEqual(problems, []);
  assert.deepEqual(world.reached(), []);
});
