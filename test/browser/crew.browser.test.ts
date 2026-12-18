// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): the Cards view's rail over a firstmate home
// with a crew at work (test/crew-home.ts, recorded from firstmate's scripts). The intent is the Activity and Tasks
// panels, "show the activity and the agents it is managing": presence and every live crewmate under Tasks with its
// summary, and one line per event under Activity, followed until the reader scrolls up. A crewmate of Claude Code
// also says what it is doing now, from its own session. Set HUB_SHOTS to a folder to keep screenshots.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Locator, Page } from "playwright-core";
import type { CardAnswersResult } from "../../src/shared/hub-api.ts";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { crewHome } from "../crew-home.ts";
import { ownerHeaders } from "../owner.ts";
import { freePort } from "../port.ts";
import { waitForHealth } from "../health.ts";

const WORK = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-crew-browser-")));
const STATE = path.join(WORK, "state");
const CLI = path.resolve("src/cli/main.ts");
let home: string;
let port: number;
/** The crewmate's session file, as Claude Code would go on writing it. */
let sessionFile: string;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined;

before(async () => {
  if (process.platform === "win32") {
    skipReason = "firstmate's scripts are POSIX shell";
    return;
  }
  for (const f of ["austere.js", "chrome/shell.js"])
    if (!fs.existsSync(path.join("dist", f))) {
      skipReason = `dist/${f} missing; run npm run test:browser (it builds first)`;
      return;
    }
  const launched = await launchBrowser();
  if (!launched.browser) {
    skipReason = launched.reason;
    return;
  }
  browser = launched.browser;
  home = crewHome(path.join(WORK, "fm"));
  // The session a Claude Code crewmate leaves in its worktree, as Claude Code keeps it: in its projects folder, named
  // after the worktree's path (primary-read.ts's sessionDir).
  const session = path.join(
    WORK,
    "claude",
    "projects",
    path.resolve("/srv/fleet/wt/TRL-9").replace(/[^a-zA-Z0-9]/g, "-"),
  );
  fs.mkdirSync(session, { recursive: true });
  sessionFile = path.join(session, "session.jsonl");
  fs.copyFileSync(
    path.join(import.meta.dirname, "..", "fixtures", "firstmate", "crew-session", "session.jsonl"),
    sessionFile,
  );
  port = await freePort();
  const env = {
    ...process.env,
    AUSTERE_AXI_STATE_DIR: STATE,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_TAILSCALE: "1",
    AUSTERE_AXI_LINK_HOST: "127.0.0.1",
    AUSTERE_AXI_CLOUD_URL: "http://127.0.0.1:9",
    AUSTERE_AXI_NO_OPEN: "1",
    AUSTERE_AXI_CARD_POLL_MS: "100",
    AUSTERE_AXI_PULSE_MS: "200",
    OPENUI_TELEMETRY_DISABLED: "1",
    // The first mate's session is looked for here, never in the real ~/.claude.
    CLAUDE_CONFIG_DIR: path.join(WORK, "claude"),
  };
  const add = spawnSync(process.execPath, [CLI, "card", "firstmate", home], {
    env,
    encoding: "utf8",
  });
  assert.equal(add.status, 0, add.stdout + add.stderr);
  server = spawn(process.execPath, [CLI, "server", "--port", String(port)], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  await waitForHealth(port, server);
});

after(async () => {
  await browser?.close();
  if (server && server.exitCode === null) {
    const exited = new Promise((r) => server.once("exit", r));
    server.kill();
    await exited;
  }
  fs.rmSync(WORK, { recursive: true, force: true });
});

async function cardsTab(
  width: number,
  colorScheme: "light" | "dark" = "light",
): Promise<{ page: Page; problems: string[]; close(): Promise<void> }> {
  const context = await browser.newContext({
    viewport: { width, height: width > 500 ? 900 : 844 },
    colorScheme,
  });
  const [name, value] = ownerHeaders(STATE).cookie.split("=");
  await context.addCookies([{ name, value, url: `http://127.0.0.1:${port}` }]);
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console error: ${m.text()}`);
  });
  await page.goto(`http://127.0.0.1:${port}/?view=cards`);
  await page.locator(".cards-rail").waitFor();
  return { page, problems, close: () => context.close() };
}

const texts = async (l: Locator): Promise<string[]> =>
  (await l.allInnerTexts()).map((s) => s.replace(/\s+/g, " ").trim());

/** Keep a screenshot, when HUB_SHOTS names a folder. */
async function shot(page: Page, name: string): Promise<void> {
  if (!process.env.HUB_SHOTS) return;
  fs.mkdirSync(process.env.HUB_SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(process.env.HUB_SHOTS, `${name}.png`) });
}

const keys = (page: Page, list: string): Promise<string[]> =>
  page.locator(`.tgroup[aria-label="${list}"] .tkey`).allInnerTexts();

/** How far the Activity list is from its end, and from its top. */
const scrolled = (page: Page): Promise<{ top: number; toEnd: number }> =>
  page.locator(".activity-scroll").evaluate((el) => ({
    top: el.scrollTop,
    toEnd: el.scrollHeight - el.scrollTop - el.clientHeight,
  }));

function report(text: string): void {
  fs.appendFileSync(
    path.join(home, "state", "fleet-ledger.jsonl"),
    `${JSON.stringify({ v: 1, ts: Math.floor(Date.now() / 1000), event: "task.status", task: "TRL-9", state: "working", key: null, text })}\n`,
  );
}

test("Tasks: the first mate's presence, every live crewmate not waiting on you, and its summary", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await cardsTab(1440);
  await page.locator(".crew-presence", { hasText: "first mate ready" }).waitFor();
  await page.locator(".trow.crew").nth(2).waitFor();
  assert.deepEqual(await keys(page, "Working"), ["fix-login", "LDG-14", "TRL-9"]);
  assert.deepEqual((await keys(page, "Waiting on you")).sort(), ["LDG-22", "flaky-ci", "pick-db"]);
  const row = page.locator(".trow.crew", { hasText: "fix-login" });
  assert.match((await texts(row))[0], /^fix-login Fix the login redirect bug reproduced \d+\w$/);
  await row.hover();
  const summary = page.locator('[data-slot="tooltip-content"] .crew-sum');
  await summary.waitFor();
  const said = (await texts(summary))[0];
  for (const part of [
    /fix-login Working/,
    /Task Fix the login redirect/,
    /Project webapp/,
    /Now bug reproduced \d+\w/,
    /Agent claude · opus/,
    /Pull request #7/,
    /Since \d+\w/,
  ])
    assert.match(said, part);
  await page.mouse.move(2, 2);
  await summary.waitFor({ state: "detached" });
  // By keyboard: the row before it, then Tab onto it.
  await page.locator('.tgroup[aria-label="Waiting on you"] .trow').last().focus();
  await page.keyboard.press("Tab");
  await summary.waitFor();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").locator(".cf-title", { hasText: "bug reproduced" }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  // A search narrows the Tasks panel with the cards; a crewmate waiting on you never turns up as working. Activity
  // keeps every line, and each key still opens its card.
  const keyed = await page.locator(".aline button.tkey").count();
  await page.locator(".cards-search").fill("dropped bills");
  await page.locator('.tgroup[aria-label="Waiting on you"] .trow').first().waitFor({
    state: "detached",
  });
  assert.deepEqual(await keys(page, "Working"), ["LDG-14"]);
  assert.equal(await page.locator(".aline button.tkey").count(), keyed);
  await page.locator(".aline button.tkey", { hasText: "fix-login" }).first().click();
  await page.getByRole("dialog").locator(".cf-title", { hasText: "bug reproduced" }).waitFor();
  assert.deepEqual(problems, []);
  await close();
});

test("Tasks: a Claude Code crewmate's own session gives its row a live line and its summary the model it used", async (t) => {
  if (skipReason) return t.skip(skipReason);
  for (const scheme of ["light", "dark"] as const) {
    const { page, problems, close } = await cardsTab(1440, scheme);
    const row = page.locator(".trow.crew", { hasText: "TRL-9" });
    await row.waitFor();
    // Its newest tool call, as one line, in place of the report it wrote before it.
    assert.match((await texts(row))[0], /^TRL-9 Calendar sync Read: firstmate\.ts \d+\w$/);
    await shot(page, `crew-rail-${scheme}`);
    await row.hover();
    const summary = page.locator('[data-slot="tooltip-content"] .crew-sum');
    await summary.waitFor();
    const said = (await texts(summary))[0];
    for (const part of [
      /TRL-9 Working/,
      /Now Read: firstmate\.ts \d+\w/,
      /Report rebasing on main \d+\w/,
      /Agent claude-opus-5-5/,
    ])
      assert.match(said, part);
    await shot(page, `crew-summary-${scheme}`);
    await page.mouse.move(2, 2);
    await summary.waitFor({ state: "detached" });
    assert.deepEqual(problems, []);
    await close();
  }
});

// A crewmate's summary is read whole on a phone and in a narrow window too, where the rail is the window's full width.
test("Tasks: on a phone and in a narrow window a crewmate's summary opens wholly inside the window", async (t) => {
  if (skipReason) return t.skip(skipReason);
  for (const width of [390, 900]) {
    const { page, problems, close } = await cardsTab(width);
    try {
      if (width < 768) await page.locator(".cards-rail summary", { hasText: "Tasks" }).click();
      const row = page.locator(".trow.crew", { hasText: "fix-login" });
      // The rail is under the grid. Scrolled to first, as a reader would: a tooltip closes when its row scrolls, and
      // the scroll's event comes a frame after it.
      await row.scrollIntoViewIfNeeded();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
      await row.focus();
      const summary = page.locator('[data-slot="tooltip-content"]');
      await summary.locator(".crew-sum").waitFor();
      // Measured where its entrance ends, not part way through.
      await summary.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
      const box = (await summary.boundingBox())!;
      const height = page.viewportSize()!.height;
      const at = `${width}px: x ${box.x}..${box.x + box.width}, y ${box.y}..${box.y + box.height}`;
      assert.ok(box.x >= 0 && box.x + box.width <= width, `across the window (${at})`);
      assert.ok(box.y >= 0 && box.y + box.height <= height, `down the window (${at})`);
      assert.deepEqual(problems, []);
    } finally {
      await close();
    }
  }
});

// Under its row, a summary lies over the next rows: the pointer still reads the next one and comes straight back, and a
// click still opens it.
test("Tasks: in a narrow window the pointer goes from a crewmate's summary to the next row's, and a click opens it", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await cardsTab(900);
  try {
    const title = (task: string) => page.locator(".trow.crew", { hasText: task }).locator(".ttl");
    const summary = (task: string) =>
      page.locator('[data-slot="tooltip-content"] .crew-sum', { hasText: task });
    // In the middle of the window, so the summary opens under its row (over the next) and not above it.
    await title("fix-login").evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    const at = async (task: string): Promise<[number, number]> => {
      const b = (await title(task).boundingBox())!;
      return [b.x + 8, b.y + b.height / 2];
    };
    // One move each, as a quick flick of the mouse lands, onto the words a reader points at.
    await page.mouse.move(...(await at("fix-login")));
    await summary("fix-login").waitFor();
    await page.mouse.move(...(await at("LDG-14")));
    await summary("LDG-14").waitFor();
    await page.mouse.move(...(await at("fix-login")));
    await summary("fix-login").waitFor();
    await page.mouse.click(...(await at("LDG-14")));
    await page.getByRole("dialog").locator(".cf-title", { hasText: "dropped bills" }).waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("Tasks: the open view follows a crewmate's next tool call without a reload", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const recorded = fs.readFileSync(sessionFile);
  const { page, problems, close } = await cardsTab(1440);
  try {
    const row = page.locator(".trow.crew", { hasText: "TRL-9" });
    await row.filter({ hasText: "Read: firstmate.ts" }).waitFor();
    await row.hover();
    const summary = page.locator('[data-slot="tooltip-content"] .crew-sum');
    await summary.waitFor();
    fs.appendFileSync(
      sessionFile,
      `${JSON.stringify({
        type: "assistant",
        uuid: "u-next",
        timestamp: "2026-12-15T22:54:00.000Z",
        message: {
          role: "assistant",
          model: "claude-opus-5-5",
          content: [{ type: "tool_use", id: "t-next", name: "Grep", input: { pattern: "poller" } }],
        },
      })}\n`,
    );
    // The server pushes the pulse to the hub: the row and its open summary change under the reader.
    await row.filter({ hasText: "Grep: poller" }).waitFor({ timeout: 20_000 });
    await summary.filter({ hasText: "Grep: poller" }).waitFor({ timeout: 20_000 });
    assert.deepEqual(problems, []);
  } finally {
    fs.writeFileSync(sessionFile, recorded);
    await close();
  }
});

test("Activity: lines oldest first, followed until scrolled up, read whole, narrowed by project, keys open cards", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await cardsTab(1440);
  const lines = page.locator(".aline");
  await lines.nth(15).waitFor();
  const all = await texts(lines);
  assert.match(all[0], /^fix-login Started · claude opus · webapp /);
  assert.match(all.at(-1)!, /^LDG-22 Cleaned up /);
  assert.ok((await scrolled(page)).toEnd < 8, "opens at the newest line");
  // The newest line is on screen before anything is scrolled: the rail ends inside the view.
  const ends = await page.evaluate(() => {
    const end = (s: string): number => document.querySelector(s)!.getBoundingClientRect().bottom;
    return { rail: end(".cards-rail"), view: end(".top-shell > .main") };
  });
  assert.ok(ends.rail <= ends.view, `the rail ends inside the view (${ends.rail} <= ${ends.view})`);
  const words = "rebased, and now running the whole test suite once more before the push";
  report(words);
  await lines.filter({ hasText: words }).waitFor();
  assert.ok((await scrolled(page)).toEnd < 8, "a new line is followed");
  const tall = await page.locator(".activity-scroll").evaluate((el) => el.clientHeight);
  await page.setViewportSize({ width: 1440, height: 650 });
  await page.waitForFunction(
    (was) => {
      const el = document.querySelector(".activity-scroll")!;
      return el.clientHeight < was && el.scrollHeight - el.scrollTop - el.clientHeight < 8;
    },
    tall,
    { timeout: 5000 },
  );
  // Cut to one line at rest; whole under the pointer and on focus.
  const long = lines.filter({ hasText: words });
  const height = async () => (await long.boundingBox())!.height;
  await page.mouse.move(2, 2);
  const short = await height();
  await long.hover();
  assert.ok((await height()) > short, "whole under the pointer");
  await page.mouse.move(2, 2);
  await long.getByRole("button", { name: "TRL-9" }).focus();
  assert.ok((await height()) > short, "whole on focus");
  await page.locator(".activity-scroll").evaluate((el) => (el.scrollTop = 0));
  await page.waitForFunction(() => document.querySelector(".activity-scroll")!.scrollTop === 0);
  report("pushed");
  await lines.filter({ hasText: "pushed" }).waitFor();
  assert.equal((await scrolled(page)).top, 0, "a reader scrolled up is not moved");
  await page.locator(".cards-bar").getByRole("button", { name: "shop", exact: true }).click();
  assert.deepEqual(
    (await texts(lines)).map((l) => l.split(" ")[0]),
    ["pick-db", "pick-db", "pick-db"],
  );
  await lines.first().getByRole("button", { name: "pick-db" }).click();
  await page.getByRole("dialog").locator(".cf-title", { hasText: "Postgres or SQLite" }).waitFor();
  assert.deepEqual(problems, []);
  await close();
});

test("a phone: the panels folded under the grid, a row keeps its second line, a tap opens the card", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await cardsTab(390);
  assert.equal(await page.locator(".cards-rail details[open]").count(), 0);
  await page.locator(".cards-rail summary", { hasText: "Activity" }).click();
  await page.locator(".aline").nth(15).waitFor();
  assert.ok((await scrolled(page)).toEnd < 8, "opened at the newest line");
  await page.locator(".cards-rail summary", { hasText: "Tasks" }).click();
  const row = page.locator(".trow.crew", { hasText: "LDG-14" });
  assert.match((await texts(row))[0], /dropped bills from part 1/);
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(width <= 390, `no sideways scroll (${width})`);
  await row.click();
  await page.getByRole("dialog").locator(".cf-title", { hasText: "dropped bills" }).waitFor();
  assert.deepEqual(problems, []);
  await close();
});

// Last: it answers a card, which the server the tests share keeps.
test("a card opened from Activity during a search that hides it still sends its answer", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await cardsTab(1440);
  await page.locator(".cards-search").fill("dropped bills");
  await page.locator('.tgroup[aria-label="Waiting on you"] .trow').first().waitFor({
    state: "detached",
  });
  await page.locator(".aline button.tkey", { hasText: "pick-db" }).first().click();
  const open = page.getByRole("dialog");
  await open.getByRole("textbox").fill("Postgres.");
  const sent = page.waitForResponse(/\/hub\/api\/cards\/answers$/, { timeout: 5000 });
  await open.getByRole("button", { name: /Send now/ }).click();
  const { results } = (await (await sent).json()) as CardAnswersResult;
  assert.deepEqual(
    results.map((r) => r.sent),
    [true],
  );
  assert.deepEqual(problems, []);
  await close();
});
