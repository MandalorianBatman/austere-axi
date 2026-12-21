// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): the hub shell
// and its top bar, the owner's way between the hub and review pages, on a seeded state dir. The inbox
// groups pages by what they need; archive takes a row away; search opens a page at a part; a worktree
// chip opens its copy; the review header has a breadcrumb, a copy switcher, a quick switcher and
// "Next unanswered page"; a reviewer sees none of it. Set HUB_SHOTS to a folder to keep screenshots.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import type { Browser, BrowserContext, Locator, Page } from "playwright-core";
import type { CloudPage, CloudPagesResponse } from "../../src/shared/hub-api.ts";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { openDatabase } from "../../src/cli/hub.ts";
import { ownerKey } from "../../src/cli/invites.ts";
import { claimLink, ownerHeaders } from "../owner.ts";
import { freePort } from "../port.ts";
import { waitForHealth } from "../health.ts";

const STATE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-browser-state-")));
const WORK = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-browser-work-")));
const CLI = path.resolve("src/cli/main.ts");
const KEY = ownerKey(STATE);
const MAIN = path.join(WORK, "shop");
const FEAT = path.join(WORK, "shop-feat");
let port: number;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined;
let env: NodeJS.ProcessEnv;
const ids: Record<string, string> = {};

function call<T>(
  method: string,
  route: string,
  body?: unknown,
  headers: Record<string, string> = { "x-austere-key": KEY },
): Promise<{ status: number; data: T }> {
  const { promise, resolve, reject } = Promise.withResolvers<{ status: number; data: T }>();
  const r = http.request(
    {
      host: "127.0.0.1",
      port,
      method,
      path: route,
      headers: { "content-type": "application/json", host: `127.0.0.1:${port}`, ...headers },
    },
    (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          data: (data.startsWith("{") ? JSON.parse(data) : data) as T,
        }),
      );
    },
  );
  r.on("error", reject);
  r.end(body === undefined ? undefined : JSON.stringify(body));
  return promise;
}

/** As the owner's browser does: the cookie and a same-origin Origin. */
const asOwner = (): Record<string, string> => ({
  cookie: ownerHeaders(STATE).cookie,
  origin: `http://127.0.0.1:${port}`,
});

function cli(args: string[], input = ""): string {
  const r = spawnSync(process.execPath, [CLI, ...args], { env, input, encoding: "utf8" });
  assert.equal(r.status, 0, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout;
}

function writePage(file: string, title: string, text: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `<!doctype html><html><head><title>${title}</title><script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>
<body><script type="text/openui">
root = Stack([intro, detail])
intro = TextContent("${title}")
detail = TextContent("${text}")
</script></body></html>`,
  );
  return file;
}

async function open(file: string): Promise<string> {
  const r = await call<{ session: { id: string } }>("POST", "/api/open", { file });
  return r.data.session.id;
}

async function shot(page: Page, name: string) {
  if (process.env.HUB_SHOTS)
    await page.screenshot({
      path: path.join(process.env.HUB_SHOTS, `${name}.png`),
      fullPage: true,
    });
}

/** A signed-in owner tab at `width`, collecting page errors. */
async function ownerTab(
  width = 1280,
  /** Runs before the tab's first document loads (an init script, a route). */
  prepare?: (context: BrowserContext) => Promise<unknown>,
): Promise<{ page: Page; context: BrowserContext; problems: string[] }> {
  const context = await browser.newContext({
    viewport: { width, height: width > 500 ? 900 : 844 },
  });
  await prepare?.(context);
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console error: ${m.text()}`);
  });
  const { data } = await call<{ code: string }>("POST", "/api/login", {});
  await page.goto(`http://127.0.0.1:${port}/?view=inbox&login=${data.code}`);
  return { page, context, problems };
}

/** The breadcrumb's link to the hub, by the name it shows (a phone shows no breadcrumb). */
const crumbLink = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name });
/** A view's tab in the top bar, or its Settings gear. */
const barLink = (page: Page, view: string) => page.locator(`#topbar a[data-view="${view}"]`);
/** Opens a view from the top bar's menu (Pages, Notes, Runs), the way the owner does. */
const fromMenu = async (page: Page, view: string): Promise<void> => {
  await page.locator("#topbar .tb-menu").click();
  await page.locator(`[role="menu"] [data-view="${view}"]`).click();
};
// The pages that need the owner are in the cards' "Waiting on you" group; the other page groups are the Inbox's own.
const group = (page: Page, name: string) =>
  name === "Needs you"
    ? page.locator("section.cards-group", {
        has: page.locator("h2", { hasText: "Waiting on you" }),
      })
    : page.locator("section.inbox-group", { has: page.locator("h2", { hasText: name }) });
const rowTitles = async (page: Page, name: string): Promise<string[]> =>
  (await group(page, name).locator(".row-title").allInnerTexts()).map((t) => t.trim());

before(async () => {
  for (const f of ["austere.js", "chrome/chrome.js", "chrome/shell.js"]) {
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
    AUSTERE_AXI_LINK_HOST: "127.0.0.1",
    AUSTERE_AXI_CLOUD_URL: "http://127.0.0.1:9",
    AUSTERE_AXI_NO_OPEN: "1",
    OPENUI_TELEMETRY_DISABLED: "1",
  };
  for (const name of [
    "PI_SESSION_ID",
    "PI_SESSION_FILE",
    "COPILOT_AGENT_SESSION_ID",
    "CLAUDE_CODE_SESSION_ID",
    "DSH_SESSION_ID",
  ])
    delete env[name];
  server = spawn(process.execPath, [CLI, "server", "--port", String(port)], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  await waitForHealth(port, server);

  // A repository on main and its worktree on feat, laid out as git does it (never run here).
  const gitdir = path.join(MAIN, ".git", "worktrees", "shop-feat");
  fs.mkdirSync(gitdir, { recursive: true });
  fs.writeFileSync(path.join(MAIN, ".git", "HEAD"), "ref: refs/heads/main\n");
  fs.writeFileSync(path.join(gitdir, "commondir"), "../..\n");
  fs.writeFileSync(path.join(gitdir, "HEAD"), "ref: refs/heads/feat\n");
  fs.writeFileSync(path.join(gitdir, "gitdir"), path.join(FEAT, ".git") + "\n");
  fs.mkdirSync(FEAT, { recursive: true });
  fs.writeFileSync(path.join(FEAT, ".git"), `gitdir: ${gitdir}\n`);

  ids.plan = await open(
    writePage(path.join(MAIN, "docs", "plan.html"), "Checkout plan", "two steps"),
  );
  ids.planFeat = await open(
    writePage(path.join(FEAT, "docs", "plan.html"), "Checkout plan", "three steps on feat"),
  );
  ids.quiet = await open(
    writePage(path.join(MAIN, "docs", "quiet.html"), "Quiet page", "nothing to do"),
  );
  ids.waiting = await open(
    writePage(path.join(MAIN, "docs", "waiting.html"), "Waiting page", "steady as she goes"),
  );
  ids.changed = await open(
    writePage(path.join(MAIN, "docs", "changed.html"), "Changed page", "first draft"),
  );
  // The owner saw the first revision; the agent patched it overnight.
  assert.equal((await call("POST", `/s/${ids.changed}/viewed`, { rev: 1 }, asOwner())).status, 200);
  cli(
    ["patch", path.join(MAIN, "docs", "changed.html")],
    'detail = TextContent("second draft, by the agent")\n',
  );
  // Unanswered notes: on the waiting page, and on the feat copy of the plan.
  for (const id of [ids.waiting, ids.planFeat]) {
    assert.equal(
      (
        await call(
          "POST",
          `/s/${id}/send`,
          {
            items: [
              { kind: "annotation", target: "detail", component: "TextContent", note: "say more" },
            ],
          },
          asOwner(),
        )
      ).status,
      200,
    );
  }
});

after(async () => {
  await browser?.close();
  if (server && server.exitCode === null) {
    const exited = new Promise((r) => server.once("exit", r));
    server.kill();
    await exited;
  }
  fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test("the inbox: needs you, waiting on agent, quiet; archive and undo; the ⋯ menu opens a copy; keyboard", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    await group(page, "Quiet").waitFor();
    assert.deepEqual(
      await rowTitles(page, "Needs you"),
      ["Changed page"],
      "the page the agent changed since the owner looked",
    );
    assert.deepEqual((await rowTitles(page, "Waiting on agent")).sort(), [
      "Checkout plan",
      "Waiting page",
    ]);
    assert.deepEqual(await rowTitles(page, "Quiet"), ["Quiet page"]);
    // A kind or a search narrows the Inbox to cards: no page row stays, in any group.
    const chip = page.locator(".fchip.k-attention");
    await chip.click();
    await group(page, "Quiet").waitFor({ state: "detached" });
    assert.equal(await page.locator(".prow, .row .row-title").count(), 0);
    await chip.click();
    await group(page, "Quiet").waitFor();
    await page.locator(".cards-search").fill("no card has these words");
    await group(page, "Quiet").waitFor({ state: "detached" });
    await page.locator(".cards-search").fill("");
    await group(page, "Quiet").waitFor();
    const needs = group(page, "Needs you").locator(".row").first();
    assert.match(await needs.locator(".why").innerText(), /Changed since you looked: 1 revision/);
    const waiting = group(page, "Waiting on agent").locator(".row", { hasText: "Waiting page" });
    assert.match(
      await waiting.locator(".why").innerText(),
      /1 unanswered note · nobody is taking them/,
    );
    assert.equal(
      await waiting.getByRole("link", { name: "Turn agent on" }).getAttribute("href"),
      `/hub/open/${ids.waiting}?attach=1`,
    );
    assert.match(await waiting.locator(".previews").innerText(), /say more/);
    await shot(page, "hub-inbox-1280");

    // Archive joins the row on hover and keeps the time; it takes the row away, Undo brings it back.
    const quietRow = group(page, "Quiet").locator(".row", { hasText: "Quiet page" });
    const archiveQuiet = quietRow.getByRole("button", { name: "Archive Quiet page" });
    assert.equal(await archiveQuiet.isVisible(), false, "Archive waits for hover");
    await quietRow.hover();
    assert.equal(
      await quietRow.locator(".when").evaluate((el) => getComputedStyle(el).visibility),
      "visible",
      "the time stays on hover",
    );
    assert.equal(
      await quietRow.locator(".row-menu-btn").evaluate((el) => getComputedStyle(el).opacity),
      "0",
      "no ⋯ on hover: the row's menu opens on right-click",
    );
    await archiveQuiet.click();
    await page.locator("[data-sonner-toast]", { hasText: "Archived “Quiet page”" }).waitFor();
    // The view is read again after the archive: wait for that, not for the status line.
    await group(page, "Quiet")
      .locator(".row-title", { hasText: "Quiet page" })
      .waitFor({ state: "detached" });
    const listed = await call<{ pages: { title: string }[] }>(
      "GET",
      "/hub/api/pages",
      undefined,
      asOwner(),
    );
    assert.ok(!listed.data.pages.some((p) => p.title === "Quiet page"), "archived in hub.db");
    // A failed Undo keeps the button beside the error; the retry brings the row back.
    await page.route("**/hub/api/page/*/unarchive", (route) => route.abort(), { times: 1 });
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" }).click();
    await page.locator("[data-sonner-toast]", { hasText: "Could not undo." }).waitFor();
    // The browser logs the aborted request it was told to fail: expected, not a page error.
    problems.splice(
      0,
      problems.length,
      ...problems.filter((p) => !p.includes("Failed to load resource")),
    );
    // The toast that first said "Archived" may still be fading out: take the one that carries the error.
    await page
      .locator("[data-sonner-toast]", { hasText: "Could not undo." })
      .getByRole("button", { name: "Undo" })
      .click();
    await group(page, "Quiet").locator(".row-title", { hasText: "Quiet page" }).waitFor();

    // Keyboard: a tab of the top bar takes focus, Enter opens its view, focus is visible.
    // Toasts still fading out hold or drop focus (the Undo button leaves with its toast): let them go first.
    await page.locator("[data-sonner-toast]").first().waitFor({ state: "detached" });
    await barLink(page, "chats").click();
    await page.waitForURL(/view=chats/);
    await barLink(page, "inbox").focus();
    // A key press makes the focus ring a keyboard one.
    await page.keyboard.press("Tab");
    assert.notEqual(
      await page.evaluate(() => (document.activeElement as HTMLElement).dataset.view),
      "inbox",
      "Tab moves focus off the link",
    );
    await page.keyboard.press("Shift+Tab");
    assert.equal(
      await page.evaluate(() => (document.activeElement as HTMLElement).dataset.view),
      "inbox",
    );
    assert.notEqual(
      await page.evaluate(() => getComputedStyle(document.activeElement as Element).outlineStyle),
      "none",
      "focus is visible",
    );
    await page.keyboard.press("Enter");
    await page.waitForURL(/view=inbox/);
    await page.locator("h1", { hasText: "Inbox" }).waitFor();
    await fromMenu(page, "pages");
    await page.locator("h1", { hasText: "Pages" }).waitFor();
    assert.match(page.url(), /view=pages/);

    // A copy opens from the row's ⋯ menu; the chips are gone.
    const plan = page.locator(".row", { hasText: "Checkout plan" });
    assert.equal(await plan.locator(".chip").count(), 0);
    await plan.locator(".row-menu-btn").click();
    await page.locator(OPEN).waitFor();
    const openHref = await page.locator(`${OPEN} [data-cmd="open"]`).getAttribute("href");
    const other = [ids.plan, ids.planFeat].find((id) => `/hub/open/${id}` !== openHref);
    await page.getByRole("menuitem", { name: "Open a copy" }).hover();
    await page.locator('[role="menu"] a:not([data-cmd])').first().click();
    await page.waitForURL(`**/s/${other}`);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

// The local hub's navigation is one 48px bar in place of a left sidebar: the mark, the Chats and Inbox tabs, search, the
// theme switch, the Settings gear and the menu of Pages, Notes and Runs.
test("top bar: the mark and the two tabs open their views, the Inbox tab counts the pages that need the owner and the gear the people waiting, the menu opens Pages, Notes and Runs, Ctrl+K focuses the search; no sidebar", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab(1280, async (context) => {
    await context.route("**/hub/api/people/requests", (route) =>
      route.fulfill({
        json: { waiting: [{ id: "a" }, { id: "b" }], blocked: [], switch: { on: false } },
      }),
    );
  });
  const bar = page.locator("#topbar");
  const count = async (view: string): Promise<string[]> => [
    (await barLink(page, view).locator('.tb-count [aria-hidden="true"]').innerText()).trim(),
    (await barLink(page, view).locator(".tb-count .sr-only").innerText()).trim(),
  ];
  try {
    await group(page, "Quiet").waitFor();
    assert.equal(await page.locator('[data-slot="sidebar-wrapper"], #side').count(), 0);
    assert.equal(Math.round((await bar.boundingBox())!.height), 48);
    assert.deepEqual(
      (await bar.locator("nav .label").allInnerTexts()).map((s) => s.trim()),
      ["Chats", "Inbox"],
    );
    // Left to right: the mark, the tabs, the search box, the theme switch, the gear, the menu.
    const lefts = await Promise.all(
      [".tb-brand", ".tb-tabs", ".tb-search", ".theme-switch", ".tb-settings", ".tb-menu"].map(
        async (sel) => (await bar.locator(sel).boundingBox())!.x,
      ),
    );
    assert.deepEqual(
      lefts,
      [...lefts].sort((a, b) => a - b),
    );
    // The view's tab names it: the heading is for screen readers.
    const heading = page.getByRole("heading", { level: 1, name: "Inbox" });
    assert.ok((await heading.boundingBox())!.width <= 1, "no visible title under the bar");
    assert.equal(await barLink(page, "inbox").getAttribute("aria-current"), "page");
    const needs = await group(page, "Needs you").locator(".row").count();
    await barLink(page, "inbox").locator(".tb-count").waitFor();
    assert.deepEqual(await count("inbox"), [
      String(needs),
      `${needs} ${needs === 1 ? "item needs" : "items need"} you`,
    ]);
    assert.deepEqual(await count("settings"), ["2", "2 people ask for access"]);
    await shot(page, "hub-topbar-1280");
    // Settings draws each request whole: from here it reads the real answer.
    await page.context().unroute("**/hub/api/people/requests");

    for (const [view, title] of [
      ["settings", "Settings"],
      ["chats", "Chats"],
      ["inbox", "Inbox"],
    ]) {
      await barLink(page, view).click();
      await page.getByRole("heading", { level: 1, name: title }).waitFor({ state: "attached" });
      assert.match(page.url(), new RegExp(`view=${view}`));
      assert.equal(await bar.locator('[aria-current="page"]').getAttribute("data-view"), view);
    }
    // Pages, Notes and Runs are in the menu, not tabs.
    assert.equal(await bar.locator('a[data-view="pages"], a[data-view="notes"]').count(), 0);
    for (const [view, title] of [
      ["pages", "Pages"],
      ["notes", "Notes"],
      ["runs", "Runs"],
    ]) {
      await bar.locator(".tb-menu").click();
      const item = page.locator(`[role="menu"] [data-view="${view}"]`);
      assert.equal((await item.innerText()).trim(), title);
      await item.click();
      await page.locator("h1", { hasText: title }).first().waitFor({ state: "attached" });
      assert.match(page.url(), new RegExp(`view=${view}`));
      assert.equal(await bar.locator(".tb-menu").getAttribute("data-active"), "true");
    }
    await barLink(page, "inbox").click();
    await group(page, "Quiet").waitFor();
    await bar.locator(".tb-brand").click();
    await page.waitForURL(/view=inbox/);

    await page.keyboard.press("Control+k");
    await page.waitForFunction(() => !!document.activeElement?.matches("#topbar .search input"));
    await page.keyboard.type("steady");
    await page.waitForURL(/view=search/);

    // A narrower window drops words, never a way in: every view keeps a named link and the box stays usable.
    await page.goto(`http://127.0.0.1:${port}/?view=inbox`);
    for (const width of [800, 600, 481]) {
      await page.setViewportSize({ width, height: 800 });
      for (const name of [/^austere-axi$/, /^Chats/, /^Inbox/, /^Settings/])
        assert.ok(await bar.getByRole("link", { name }).isVisible(), `${name} at ${width}px`);
      assert.ok(await bar.getByRole("button", { name: /^Menu/ }).isVisible(), `Menu at ${width}px`);
      const box = (await bar.locator(".search input").boundingBox())!;
      assert.ok(box.width >= 120, `the search box at ${width}px: ${box.width}px`);
      const gear = (await bar.locator(".tb-settings").boundingBox())!;
      assert.ok(gear.x + gear.width <= width, `the gear is in the window at ${width}px`);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        0,
        `no sideways scroll at ${width}px`,
      );
    }

    // A long view scrolls inside its card: the wheel reaches its end, and the document itself stays put.
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.goto(`http://127.0.0.1:${port}/?view=settings`);
    await page.locator("#set-about").waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight),
      0,
      "the document does not scroll",
    );
    await page.mouse.move(640, 300);
    await page.mouse.wheel(0, 20_000);
    await page.waitForFunction(
      () =>
        document.querySelector("#set-about")!.getBoundingClientRect().bottom <= window.innerHeight,
      undefined,
      { timeout: 5000 },
    );
    assert.equal((await bar.boundingBox())!.y, 0, "the bar stays");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

/** The page menu while it is open (a closed one lingers for its exit animation). */
const OPEN = '[role="menu"][data-slot="dropdown-menu-content"][data-state="open"]';

/** The names of the items an open menu offers, top to bottom. */
const menuCmds = (page: Page): Promise<string[]> =>
  page
    .locator(`${OPEN} [data-cmd]`)
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-cmd") ?? ""));

test("Pages row ⋯ menu: hover swaps the time for it, click and right-click open the same menu, the keyboard works", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: `http://127.0.0.1:${port}`,
  });
  const rows = pageRows(page);
  const toast = (text: string) => page.locator("[data-sonner-toast]", { hasText: text });
  const style = (loc: ReturnType<Page["locator"]>, prop: "opacity" | "visibility") =>
    loc.evaluate((el, p) => getComputedStyle(el)[p], prop);
  try {
    await page.goto(`http://127.0.0.1:${port}/?view=pages`);
    const plan = rows.filter({ hasText: "Checkout plan" });
    await plan.waitFor();
    // At rest the time shows; hovering swaps it for the ⋯ button.
    assert.equal(await style(plan.locator(".row-menu-btn"), "opacity"), "0");
    assert.equal(await style(plan.locator(".when"), "visibility"), "visible");
    await plan.hover();
    assert.equal(await style(plan.locator(".row-menu-btn"), "opacity"), "1");
    assert.equal(await style(plan.locator(".when"), "visibility"), "hidden");

    // Click: the items that apply, in the full order. The plan has a copy in another worktree.
    await plan.locator(".row-menu-btn").click();
    await page.locator(OPEN).waitFor();
    assert.deepEqual(await menuCmds(page), [
      "open",
      "open-copy",
      "copy-link",
      "share",
      "publish",
      "move",
      "pin",
      "copy-path",
      "archive",
    ]);
    await page.getByRole("menuitem", { name: "Open a copy" }).hover();
    // The submenu lists the other copy, not the one Open reaches.
    const openHref = await page.locator(`${OPEN} [data-cmd="open"]`).getAttribute("href");
    const other = [ids.plan, ids.planFeat].find((id) => `/hub/open/${id}` !== openHref);
    const links = page.locator('[role="menu"] a:not([data-cmd])');
    await links.first().waitFor();
    assert.deepEqual(await links.evaluateAll((as) => as.map((a) => a.getAttribute("href"))), [
      `/hub/open/${other}`,
    ]);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.locator(OPEN).waitFor({ state: "detached" });
    // Escape gives focus back to the button (after the menu's exit animation).
    await page.waitForFunction(() => document.activeElement?.matches(".prow .row-menu-btn"));

    // Keyboard: Enter opens it, the arrow keys walk the items, Enter takes one.
    await page.keyboard.press("Enter");
    await page.locator(OPEN).waitFor();
    // Opened by the keyboard, the first item has focus; each arrow key moves it on.
    const focused = (): Promise<string | null> =>
      page.evaluate(() => document.activeElement?.getAttribute("data-cmd") ?? null);
    await page.waitForFunction(() => document.activeElement?.getAttribute("data-cmd") === "open");
    for (const next of ["open-copy", "copy-link"]) {
      await page.keyboard.press("ArrowDown");
      await page.waitForFunction(
        (cmd) => document.activeElement?.getAttribute("data-cmd") === cmd,
        next,
      );
    }
    assert.equal(await focused(), "copy-link");
    await page.keyboard.press("Enter");
    await toast("Link is copied.").waitFor();
    assert.match(
      await page.evaluate(() => navigator.clipboard.readText()),
      new RegExp(`^http://127\\.0\\.0\\.1:${port}/hub/open/[\\w-]+$`),
    );

    // Right-click opens the same menu; a page with one copy has no "Open a copy".
    const quiet = rows.filter({ hasText: "Quiet page" });
    await quiet.click({ button: "right" });
    await page.locator(OPEN).waitFor();
    assert.deepEqual(await menuCmds(page), [
      "open",
      "copy-link",
      "share",
      "publish",
      "move",
      "pin",
      "copy-path",
      "archive",
    ]);
    await page.locator(`${OPEN} [data-cmd="copy-path"]`).click();
    await toast("File path is copied.").waitFor();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      path.join(MAIN, "docs", "quiet.html"),
    );

    // Archive from the menu takes the row away; Undo brings it back.
    await quiet.click({ button: "right" });
    await page.locator(`${OPEN} [data-cmd="archive"]`).click();
    await toast("Archived “Quiet page”").waitFor();
    await quiet.waitFor({ state: "detached" });
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" }).click();
    await quiet.waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("review page: ⋯ menu has the page's items in order", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    await page.goto(`http://127.0.0.1:${port}/s/${ids.plan}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await page.click(".menu-btn");
    await page.locator(`${OPEN} [data-cmd="goto"]`).waitFor();
    const header = await menuCmds(page);
    assert.deepEqual(
      header.slice(0, 8),
      ["open-copy", "copy-link", "share", "publish", "move", "pin", "copy-path", "archive"],
      "the page's items come first, in the one order",
    );
    assert.ok(header.indexOf("goto") > header.indexOf("archive"), "this page's commands follow");
    await page.keyboard.press("Escape");

    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("search finds a part and opens its page there; the hub remembers its last view", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    await page.locator(".search input").fill("steady");
    await page
      .locator("section", { has: page.locator("h2", { hasText: "Parts" }) })
      .locator(".part")
      .first()
      .waitFor();
    const hit = page.locator(".part a").first();
    assert.match(await hit.innerText(), /Waiting page · detail[\s\S]*steady as she goes/);
    await shot(page, "hub-search-1280");
    await hit.click();
    await page.waitForURL(`**/s/${ids.waiting}`);
    // The part is outlined in the frame, and the fragment is gone from the address bar.
    const frame = page.frameLocator(".frame");
    await frame.locator('[data-oui-id="detail"]').waitFor();
    await (await page.$(".frame"))!.contentFrame().then((f) => f!.waitForSelector(".austere-mark"));
    assert.equal(new URL(page.url()).hash, "");

    // Runs, then back to the hub with no view named: the hub opens on Runs.
    await page.goto(`http://127.0.0.1:${port}/?view=runs`);
    await page.locator("h1", { hasText: "Runs" }).waitFor();
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.locator("h1", { hasText: "Runs" }).waitFor();
    await page.goto(`http://127.0.0.1:${port}/?view=inbox`);
    await page.locator("h1", { hasText: "Inbox" }).waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

/** The rows of the Pages list. */
const pageRows = (page: Page) => page.locator('ul[aria-label="Pages"] > li');

test("Pages: one list by last activity; each row has the status icon, title, unanswered notes, project and time; ⋯ on hover, right-click too", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    await page.goto(`http://127.0.0.1:${port}/?view=pages`);
    await pageRows(page).first().waitFor();
    const api = await call<{ pages: { id: string; title: string; activity: number }[] }>(
      "GET",
      "/hub/api/pages",
      undefined,
      asOwner(),
    );
    const newestFirst = [...api.data.pages]
      .sort((a, b) => b.activity - a.activity || (a.id < b.id ? -1 : 1))
      .map((p) => p.title);
    assert.deepEqual(
      (await pageRows(page).locator(".row-title").allInnerTexts()).map((s) => s.trim()),
      newestFirst,
      "newest activity first, whatever the group or project",
    );
    assert.equal(await page.locator(".proj-row").count(), 0, "no grouping by project");
    const gap = await page.evaluate(() => {
      const tabs = document.querySelector('[role="tablist"]')!.getBoundingClientRect();
      const list = document.querySelector('ul[aria-label="Pages"]')!.getBoundingClientRect();
      return list.top - tabs.bottom;
    });
    assert.ok(gap >= 16, `space between the tabs and the list: ${gap}px`);
    assert.equal(await page.locator(".chip").count(), 0, "the copy chips are not on the row");
    assert.match(
      await page.getByRole("tab", { name: /Everything/ }).innerText(),
      /Everything\s+\d+/,
    );
    await shot(page, "hub-pages-list-1280");

    const waiting = pageRows(page).filter({ hasText: "Waiting page" });
    assert.equal(
      await waiting.locator('[role="img"]').first().getAttribute("aria-label"),
      "Waiting on the agent: nobody is taking the notes",
      "the icon says why, on hover",
    );
    assert.equal(
      await waiting.locator(".row-title").getAttribute("title"),
      path.join(MAIN, "docs", "waiting.html"),
      "the title shows the file path on hover",
    );
    assert.equal((await waiting.locator(".t-count").innerText()).trim().split(/\s/)[0], "1");
    assert.equal((await waiting.locator(".row-project").innerText()).trim(), "shop");
    assert.ok((await waiting.locator(".when").innerText()).trim(), "the time");
    const quiet = pageRows(page).filter({ hasText: "Quiet page" });
    assert.equal(await quiet.locator(".t-count").count(), 0, "no count without unanswered notes");

    // ⋯ shows on hover; right-click opens the same menu.
    const opacity = (row: typeof quiet) =>
      row.locator(".row-menu-btn").evaluate((el) => getComputedStyle(el).opacity);
    assert.equal(await opacity(quiet), "0");
    await quiet.hover();
    assert.equal(await opacity(quiet), "1");
    await quiet.click({ button: "right" });
    await page.locator(OPEN).waitFor();
    assert.deepEqual(await menuCmds(page), [
      "open",
      "copy-link",
      "share",
      "publish",
      "move",
      "pin",
      "copy-path",
      "archive",
    ]);
    await page.keyboard.press("Escape");
    await page.locator(OPEN).waitFor({ state: "detached" });
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("Pages on a phone: the title has the row; project and time sit on a second line", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab(390);
  try {
    await page.goto(`http://127.0.0.1:${port}/?view=pages`);
    const row = pageRows(page).filter({ hasText: "Waiting page" });
    await row.waitFor();
    const box = (sel: string) => row.locator(sel).first().boundingBox();
    const [title, project, time, rowBox] = await Promise.all([
      box(".row-title"),
      box(".row-project"),
      box(".when"),
      row.boundingBox(),
    ]);
    assert.ok(title && project && time && rowBox);
    assert.ok(title.width > rowBox.width * 0.6, `the title has the row: ${title.width}px`);
    assert.ok(project.y >= title.y + title.height - 1, "the project is below the title");
    assert.ok(Math.abs(time.y - project.y) < 4, "the time shares the project's line");
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    assert.ok(over <= 0, `no sideways scroll (${over}px)`);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("Pages, Archived: a row's menu brings the page back", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  assert.equal(
    (await call("POST", `/hub/api/page/${ids.quiet}/archive`, {}, asOwner())).status,
    200,
  );
  try {
    await page.goto(`http://127.0.0.1:${port}/?view=pages&archived=1`);
    const quiet = pageRows(page).filter({ hasText: "Quiet page" });
    await quiet.waitFor();
    await quiet.click({ button: "right" });
    await page.locator(OPEN).waitFor();
    assert.deepEqual(await menuCmds(page), ["open", "copy-link", "move", "copy-path", "unarchive"]);
    await page.locator(`${OPEN} [data-cmd="unarchive"]`).click();
    await page.locator("[data-sonner-toast]", { hasText: "Unarchived “Quiet page”" }).waitFor();
    await quiet.waitFor({ state: "detached" });
    assert.deepEqual(problems, []);
  } finally {
    await call("POST", `/hub/api/page/${ids.quiet}/unarchive`, {}, asOwner());
    await context.close();
  }
});

test("review header: breadcrumb to the hub, copy switcher keeps the path, Ctrl+K opens another page, next unanswered", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    await page.goto(`http://127.0.0.1:${port}/s/${ids.quiet}`);
    await crumbLink(page, "shop").waitFor();
    await page.goto(`http://127.0.0.1:${port}/s/${ids.plan}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    const crumb = crumbLink(page, "shop");
    await crumb.waitFor();
    assert.equal(await crumb.innerText(), "shop", "the breadcrumb names the project");
    // The ⋯ menu lists the other worktree's copy; the open one is not offered.
    await page.click(".menu-btn");
    await page.click('[data-cmd="open-copy"]');
    assert.deepEqual(await page.getByRole("menuitem", { name: "feat" }).allInnerTexts(), ["feat"]);
    await shot(page, "review-header-1280");
    await page.getByRole("menuitem", { name: "feat" }).click();
    await page.waitForURL(`**/s/${ids.planFeat}`);
    const a = await call<{ rel_path: string }>(
      "GET",
      `/hub/api/page/${ids.plan}`,
      undefined,
      asOwner(),
    );
    const b = await call<{ rel_path: string }>(
      "GET",
      `/hub/api/page/${ids.planFeat}`,
      undefined,
      asOwner(),
    );
    assert.equal(b.data.rel_path, a.data.rel_path);

    // Ctrl+K, pressed with the artifact frame focused (the frame hands it to the chrome): pages opened lately first
    // (one entry a page, whichever copy); type to find another page, Enter opens it.
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await page
      .frameLocator(".frame")
      .locator("body")
      .click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("Control+k");
    const switcher = page.getByRole("dialog", { name: "Go to page" });
    await switcher.waitFor();
    const options = switcher.getByRole("option");
    await options.first().waitFor();
    assert.equal(await options.count(), 1, "the page opened before; this page is left out");
    assert.match(await options.first().innerText(), /Quiet page/);
    // A modal: Tab stays in it, and reaches its one link.
    const focused = (): Promise<string | undefined> =>
      page.evaluate(
        () =>
          document.activeElement?.textContent?.trim() ||
          document.activeElement?.getAttribute("aria-label") ||
          "",
      );
    assert.equal(await focused(), "Search pages and parts");
    await page.keyboard.press("Tab");
    assert.equal(await focused(), "Open the hub");
    await page.keyboard.press("Tab");
    assert.equal(await focused(), "Search pages and parts");
    await switcher.getByRole("combobox").fill("Waiting");
    await options.filter({ hasText: "Waiting page" }).first().waitFor();
    await shot(page, "quick-switcher-1280");
    await page.keyboard.press("Enter");
    await page.waitForURL(`**/s/${ids.waiting}`);

    // Next unanswered: the next page in the inbox with notes no agent answered, at the copy that has them.
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await page.click(".menu-btn");
    await page.click('[data-cmd="next-unanswered"]');
    await page.waitForURL(`**/s/${ids.planFeat}`);

    // The breadcrumb goes back to the hub, filtered to the project.
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await crumb.click();
    await page.waitForURL(/\/\?.*project=/);
    await page.locator(".content h1").waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("the quick switcher gives focus back where it was: a button, the frame, the ⋯ menu", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    await page.goto(`http://127.0.0.1:${port}/s/${ids.plan}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    const switcher = page.getByRole("dialog", { name: "Go to page" });
    const active = () =>
      page.evaluate(
        () =>
          document.activeElement?.getAttribute("aria-label") ||
          document.activeElement?.className ||
          document.activeElement?.tagName,
      );
    const roundTrip = async (open: () => Promise<void>): Promise<string | undefined> => {
      await open();
      await switcher.waitFor();
      await page.keyboard.press("Escape");
      await switcher.waitFor({ state: "detached" });
      // Focus comes back a tick after the dialog has gone.
      await page.waitForFunction(() => document.activeElement !== document.body);
      return active();
    };

    // A button.
    await page.locator(".panel-toggle").focus();
    assert.match(
      String(await roundTrip(() => page.keyboard.press("Control+k"))),
      /Toggle the review panel/,
    );

    // The frame.
    await page
      .frameLocator(".frame")
      .locator("body")
      .click({ position: { x: 5, y: 5 } });
    assert.equal(
      await page.evaluate(() => document.activeElement?.tagName),
      "IFRAME",
      "focus is in the frame",
    );
    await roundTrip(() => page.keyboard.press("Control+k"));
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "IFRAME");

    // The ⋯ menu's Go to page…: focus returns to the ⋯ button the menu had given it back to.
    const opened = async () => {
      await page.click(".menu-btn");
      await page.click('[data-cmd="goto"]');
    };
    assert.equal(await roundTrip(opened), "More");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("review page under the top bar: no tab is current, the skip link comes first, the card fits under the bar, and the tabs and search lead into the hub", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    for (const width of [1280, 1024, 700]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`http://127.0.0.1:${port}/s/${ids.plan}`);
      await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
      const [bar, card] = await Promise.all(
        ["#topbar", ".app"].map(async (sel) => (await page.locator(sel).boundingBox())!),
      );
      assert.equal(bar.width, width, `the bar spans the window at ${width}px`);
      assert.ok(card.y >= bar.y + bar.height, `the page is under the bar at ${width}px`);
      assert.ok(card.y + card.height <= 800, `and ends in the window at ${width}px`);
      assert.ok(card.width >= width - 16, `the page has the window's width at ${width}px`);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    assert.equal(await page.locator('[data-slot="sidebar-wrapper"], #side').count(), 0);
    assert.equal(await page.locator('#topbar [aria-current="page"]').count(), 0);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Tab");
    assert.ok(
      await page.evaluate(() => document.activeElement?.classList.contains("skip-link")),
      "the skip link is the first Tab stop",
    );
    await shot(page, "review-topbar-1280");

    await fromMenu(page, "pages");
    await pageRows(page).first().waitFor();
    await page.goto(`http://127.0.0.1:${port}/s/${ids.plan}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await page.locator("#topbar .search input").fill("steady");
    await page.waitForURL(/view=search/);
    await page.locator(".part").first().waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("a reviewer's page shows none of it, and the hub refuses the reviewer", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const made = await call<{ link: string }>("POST", "/api/share", {
    file: path.join(MAIN, "docs", "waiting.html"),
    name: "Ana",
  });
  const cookie = await claimLink(port, made.data.link);
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  try {
    const [name, value] = cookie.split("=");
    await context.addCookies([{ name, value, domain: "127.0.0.1", path: "/" }]);
    const page = await context.newPage();
    const hubRequests: string[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname.startsWith("/hub/")) hubRequests.push(r.url());
    });
    await page.goto(`http://127.0.0.1:${port}/s/${ids.waiting}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await page.waitForLoadState("networkidle");
    assert.deepEqual(hubRequests, [], "no hub request");
    for (const sel of [
      '[aria-label="Breadcrumb"]',
      '[aria-label^="Worktree copy: "]',
      ".panel-top",
      ".panel-divider",
      ".attach-pill",
      '[aria-label="Go to page (Ctrl K)"]',
      '[data-cmd="goto"]',
      '[data-cmd="next-unanswered"]',
      "#topbar",
      ".bar-home",
      ".bar-search",
      '[data-slot="sidebar-wrapper"]',
      ".side-toggle",
    ])
      assert.equal(await page.locator(sel).count(), 0, sel);
    // The ⋯ menu offers a reviewer only what they can use: never the file path, sharing or archiving.
    await page.click(".menu-btn");
    await page.locator(`${OPEN} [data-cmd="reload"]`).waitFor();
    assert.deepEqual(await menuCmds(page), ["reload"]);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+k");
    assert.equal(await page.getByRole("dialog").count(), 0);
    for (const route of [
      "/",
      "/hub/api/inbox",
      "/hub/api/search?q=steady",
      `/hub/api/page/${ids.waiting}`,
    ]) {
      assert.equal(
        (await page.request.get(`http://127.0.0.1:${port}${route}`)).status(),
        403,
        route,
      );
    }
  } finally {
    await context.close();
  }
});

test("phone width: no top bar; a view's header opens the search box; the review header has the mark and search in the breadcrumb's place", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab(390);
  try {
    await group(page, "Quiet").waitFor();
    const bar = page.locator("#topbar");
    assert.equal(await bar.isVisible(), false, "the tab bar at the foot has the views");
    // With no drawer button before it, the view's title starts where the list's headings do.
    const textLeft = (l: Locator): Promise<number> =>
      l.evaluate((el) => {
        const r = document.createRange();
        r.selectNodeContents(el);
        return Math.round(r.getBoundingClientRect().x);
      });
    assert.equal(
      await textLeft(page.locator(".view-h h1")),
      await textLeft(group(page, "Quiet").locator("h2")),
    );
    // A row nobody takes ends its one line with Turn agent on, in place of the step button (PhoneInbox).
    const waiting = group(page, "Waiting on agent").locator(".row", { hasText: "Waiting page" });
    assert.match(
      await waiting.locator(".pv").innerText(),
      /^Nobody is taking them · Turn agent on$/,
    );
    assert.equal(
      await waiting
        .locator(".pv")
        .getByRole("link", { name: "Turn agent on" })
        .getAttribute("href"),
      `/hub/open/${ids.waiting}?attach=1`,
    );
    assert.equal(await waiting.locator(".next").isVisible(), false, "no step button under it");
    await shot(page, "hub-inbox-390");

    // The header's button shows the box over it, with the keyboard in it; left empty, it goes.
    const open = page.locator(".view-h").getByRole("button", { name: "Search pages and parts" });
    await open.click();
    await page.waitForFunction(() => !!document.activeElement?.matches("#topbar .search input"));
    assert.equal(Math.round((await bar.boundingBox())!.width), 390);
    await page.keyboard.press("Escape");
    await bar.waitFor({ state: "hidden" });
    await open.click();
    await page.keyboard.type("steady");
    await page.waitForURL(/view=search/);
    await page.locator(".part").first().waitFor();
    assert.ok(await bar.isVisible(), "the box stays while searching");
    await page.locator("nav.tabbar").getByRole("link", { name: /Inbox/ }).click();
    await bar.waitFor({ state: "hidden" });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    assert.ok(overflow <= 0, `no sideways scroll (${overflow}px)`);

    await page.goto(`http://127.0.0.1:${port}/s/${ids.plan}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await page.locator('.bar nav[aria-label="Breadcrumb"] a[href^="/?project="]').waitFor({
      state: "attached",
    });
    assert.equal(
      await page.locator('.bar nav[aria-label="Breadcrumb"]').isVisible(),
      false,
      "no breadcrumb on a phone",
    );
    assert.equal(await bar.isVisible(), false, "nothing over the page's header");
    // PhoneReview: the way home, search, the title, ⋯ and the panel toggle.
    const header = await page.evaluate(() =>
      [".bar-home", ".bar-search", ".title", ".menu-btn", ".panel-toggle"].map((s) => {
        const r = document.querySelector(`.bar ${s}`)!.getBoundingClientRect();
        return { s, x: Math.round(r.x), w: Math.round(r.width) };
      }),
    );
    assert.deepEqual(
      header.map((b) => b.s),
      [...header].sort((a, b) => a.x - b.x).map((b) => b.s),
      `in that order: ${JSON.stringify(header)}`,
    );
    for (const b of header.filter((b) => b.s !== ".title"))
      assert.equal(b.w, 44, `${b.s} is a 44px target`);
    await page.click(".bar-search");
    await page.getByRole("dialog", { name: "Go to page" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await shot(page, "review-header-390");
    await page.click(".bar-home");
    await page.waitForURL(/view=inbox/);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("a refresh keeps focus and scroll; a slow answer to an older request never replaces a newer view", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    await group(page, "Quiet").waitFor();
    // The tab coming back reads the inbox again: the row the owner stands on is the same element after it.
    const button = page.getByRole("button", { name: "Archive Waiting page" });
    // Archive is in the row on hover or focus.
    await page.locator(".irow", { hasText: "Waiting page" }).hover();
    await button.focus();
    await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>("button[aria-label='Archive Waiting page']")!;
      (window as unknown as { __row: HTMLElement }).__row = row;
      document.body.style.minHeight = "4000px";
      window.scrollTo(0, 300);
    });
    const read = page.waitForResponse((r) => r.url().includes("/hub/api/inbox"));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await read;
    await page.waitForTimeout(100);
    assert.deepEqual(
      await page.evaluate(() => ({
        same: document.activeElement === (window as unknown as { __row: HTMLElement }).__row,
        y: Math.round(window.scrollY),
      })),
      { same: true, y: 300 },
    );

    // Pages → Everything is slow, Archived is quick: the last choice wins, whatever order the answers come in.
    await fromMenu(page, "pages");
    await page.getByRole("tablist", { name: "Which pages" }).waitFor();
    await page.route(
      (url) => url.pathname === "/hub/api/pages" && url.searchParams.get("view") === "all",
      async (route) => {
        await new Promise((r) => setTimeout(r, 700));
        await route.continue();
      },
    );
    await page.getByRole("tab", { name: /Everything/ }).click();
    await page.getByRole("tab", { name: /Archived/ }).click();
    await page.waitForTimeout(1200);
    assert.equal(
      (await page.locator("[role=tab][data-state=active]").innerText()).trim().split(/\s+/)[0],
      "Archived",
    );
    assert.match(page.url(), /archived=1/);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

// The hosted chrome's CSP, as austere-cloud's shell sends it (src/serve.ts `shell()`, read off the Worker's real
// answer): only the hash differs, because the boot script is the page's own. Nothing allows eval or inline script; style-src
// allows 'unsafe-inline', which is what Radix (popper, portals) and Sonner need for their inline `style`.
const HOSTED_CSP = (hashes: string[]): string =>
  `default-src 'none'; script-src 'self' ${hashes.map((h) => `'sha256-${h}'`).join(" ")}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src data:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;

/** Serves the page at `where` with that CSP (the page's inline scripts allowed by hash, as the shell does); reports violations. */
async function underHostedCsp(
  context: BrowserContext,
  where: (pathname: string) => boolean,
): Promise<{ page: Page; problems: string[] }> {
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console error: ${m.text()}`);
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) =>
      console.error(`CSP ${e.violatedDirective}: ${e.blockedURI} ${e.sample}`),
    );
  });
  await page.route(
    (url) => where(url.pathname),
    async (route) => {
      if (route.request().resourceType() !== "document") return route.continue();
      const res = await route.fetch();
      const body = await res.text();
      const hashes = [...body.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(
        (m) => createHash("sha256").update(m[1]).digest("base64"),
      );
      await route.fulfill({
        response: res,
        body,
        headers: {
          ...res.headers(),
          "content-security-policy": HOSTED_CSP(hashes),
        },
      });
    },
  );
  return { page, problems };
}

test("the hub under the hosted chrome's CSP: toast, select, tabs and tooltips draw with no violation", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  const { page, problems } = await underHostedCsp(context, (p) => p === "/");
  try {
    const { data } = await call<{ code: string }>("POST", "/api/login", {});
    await page.goto(`http://127.0.0.1:${port}/?view=notes&login=${data.code}`);
    await page.getByRole("combobox", { name: "Status" }).click();
    await page.getByRole("option", { name: "Unanswered" }).click();
    await page.getByRole("button", { name: "Filter" }).click();
    await page.waitForURL(/status=unanswered/);
    await fromMenu(page, "pages");
    await page.getByRole("tab", { name: /Everything/ }).click();
    await pageRows(page).filter({ hasText: "Quiet page" }).click({ button: "right" });
    await page.locator(`${OPEN} [data-cmd="archive"]`).click();
    await page.locator("[data-sonner-toast]", { hasText: "Archived “Quiet page”" }).waitFor();
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" }).click();
    await page
      .locator("[data-sonner-toast]", { hasText: "Archived “Quiet page”" })
      .waitFor({ state: "detached" });
    // The Inbox row's archive icon has a tooltip.
    await page.goto(`http://127.0.0.1:${port}/?view=inbox`);
    await page.locator(".irow", { hasText: "Quiet page" }).hover();
    await page.getByRole("button", { name: /^Archive Quiet page/ }).hover();
    await page.getByRole("tooltip").first().waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("the review page under the hosted chrome's CSP: ⋯ menu, Share dialog, top bar and phone switcher draw in place, no violation", async (t) => {
  if (skipReason) return t.skip(skipReason);
  for (const width of [1280, 390]) {
    const { data } = await call<{ code: string }>("POST", "/api/login", {});
    const context = await browser.newContext({
      viewport: { width, height: width > 500 ? 900 : 844 },
    });
    const { page, problems } = await underHostedCsp(context, (p) => p === `/s/${ids.plan}`);
    try {
      await page.goto(`http://127.0.0.1:${port}/?view=inbox&login=${data.code}`);
      await page.goto(`http://127.0.0.1:${port}/s/${ids.plan}`);
      await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
      const view = page.viewportSize()!;
      /** Popper's inline transform put the content beside its trigger, not at the page's corner (where CSS alone leaves it). */
      const nearTrigger = async (trigger: string, content: string): Promise<void> => {
        const t = (await page.locator(trigger).boundingBox())!;
        const c = (await page.locator(content).boundingBox())!;
        assert.ok(
          c.y >= t.y + t.height - 8 && c.y < t.y + t.height + 40,
          `${content} sits under ${trigger}: ${JSON.stringify({ t, c })}`,
        );
        assert.ok(
          c.x >= 0 && c.x + c.width <= view.width + 1,
          `${content} is on screen: ${JSON.stringify(c)}`,
        );
      };
      // The ⋯ menu.
      await page.click(".menu-btn");
      await page.getByRole("menu").waitFor();
      await nearTrigger(".menu-btn", '[role="menu"]');
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });

      if (width > 500) {
        // The Share dialog (owner's, local server).
        await page.click('[data-share="new-link"]');
        const dialog = page.getByRole("dialog", {
          name: "Share with one person",
        });
        await dialog.waitFor();
        const box = (await dialog.boundingBox())!;
        assert.ok(Math.abs(box.x + box.width / 2 - view.width / 2) < 2, "the dialog is centred");
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        await page.locator("#topbar").waitFor();
      } else {
        await page.getByRole("button", { name: "Search pages and parts" }).click();
        const switcher = page.getByRole("dialog", { name: "Go to page" });
        await switcher.waitFor();
        // This tab has visited no other page, so there is nothing recent: a search fills the list.
        await switcher.getByRole("combobox").fill("Quiet");
        await switcher.getByRole("option").first().waitFor();
        await page.keyboard.press("Escape");
        await switcher.waitFor({ state: "detached" });
      }
      assert.deepEqual(problems, [], `at ${width}px`);
    } finally {
      await context.close();
    }
  }
});

test("phone: every text field is at least 16 px, so iOS does not zoom on focus", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context } = await ownerTab(390);
  let seen = 0;
  try {
    for (const url of ["/?view=notes", "/?view=settings", `/s/${ids.waiting}`]) {
      await page.goto(`http://127.0.0.1:${port}${url}`);
      await page.waitForTimeout(1200);
      if (url.startsWith("/s/")) await page.click(".panel-toggle");
      await page.locator("input:visible, textarea:visible").first().waitFor();
      const fields = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("input:not([type=hidden]), textarea")]
          .filter((e) => e.getBoundingClientRect().width > 0)
          .map((e) => ({
            el: `${e.tagName.toLowerCase()}#${e.id || e.className}`.slice(0, 50),
            px: parseFloat(getComputedStyle(e).fontSize),
          })),
      );
      seen += fields.length;
      assert.deepEqual(
        fields.filter((f) => f.px < 16),
        [],
        `fields under 16 px on ${url}`,
      );
    }
    assert.ok(seen >= 3, "the test found the fields");
  } finally {
    await context.close();
  }
});

test("phone: Pages does not scroll sideways, a dialog returns focus", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab(390);
  try {
    await page.goto(`http://127.0.0.1:${port}/?view=pages`);
    await page.getByRole("tablist", { name: "Which pages" }).waitFor();
    const wide = () =>
      page.evaluate(() => {
        const w = document.documentElement.clientWidth;
        const el = [...document.querySelectorAll("body *")].find(
          (e) =>
            e.getBoundingClientRect().right > w + 1 && getComputedStyle(e).position !== "fixed",
        );
        return {
          over: document.documentElement.scrollWidth - w,
          el: el ? `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)}` : "",
        };
      });
    const w = await wide();
    assert.ok(w.over <= 0, `no sideways scroll on Pages (${w.over}px): ${w.el}`);
    // The tabs control a panel that exists.
    const panel = await page.getByRole("tab", { selected: true }).getAttribute("aria-controls");
    assert.equal(
      await page.locator(`[id="${panel}"]`).count(),
      1,
      "aria-controls points at a panel",
    );

    // Dialog: Esc gives focus back to the button that asked.
    await page.goto(`http://127.0.0.1:${port}/?view=settings`);
    const rename = page.getByRole("button", { name: "Rename shop" });
    await rename.waitFor();
    await rename.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await page.waitForFunction(
      () => document.activeElement?.getAttribute("aria-label") === "Rename shop",
    );
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("Pages: the three filter tabs sit on one line, at desktop and tablet width", async (t) => {
  if (skipReason) return t.skip(skipReason);
  for (const width of [1280, 768]) {
    const { page, context, problems } = await ownerTab(width);
    try {
      await page.goto(`http://127.0.0.1:${port}/?view=pages`);
      await page.getByRole("tablist", { name: "Which pages" }).waitFor();
      const ys = await page
        .getByRole("tab")
        .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
      await shot(page, `hub-pages-${width}`);
      assert.equal(ys.length, 3);
      assert.equal(new Set(ys).size, 1, `tabs share one y at ${width}px: ${ys}`);
      assert.deepEqual(problems, []);
    } finally {
      await context.close();
    }
  }
});

test("Pages: the column header sits over its columns, also from 481 to 767px where each row's ⋯ is always shown", async (t) => {
  if (skipReason) return t.skip(skipReason);
  for (const width of [600, 700, 1280]) {
    const { page, context, problems } = await ownerTab(width);
    try {
      await page.goto(`http://127.0.0.1:${port}/?view=pages`);
      await page.locator(".pages-list .prow .when").first().waitFor();
      const off = await page.evaluate(() => {
        const box = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
        return [
          Math.round(box(".colh .pj-cell").left - box(".pages-list .prow .pj-cell").left),
          Math.round(box(".colh .c-tm").right - box(".pages-list .prow .when").right),
        ];
      });
      assert.deepEqual(off, [0, 0], `${width}px: Project and Updated off their columns`);
      assert.deepEqual(problems, []);
    } finally {
      await context.close();
    }
  }
});

test("stale reads: choosing the shown tab again wins; a search typed before a click does not replace the view; one Undo keeps another's", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    // Pages: Everything (slow), then Open again before it answers. The last choice is what shows.
    await page.goto(`http://127.0.0.1:${port}/?view=pages`);
    await page.getByRole("tablist", { name: "Which pages" }).waitFor();
    await page.route(
      (url) => url.pathname === "/hub/api/pages" && url.searchParams.get("view") === "all",
      async (route) => {
        await new Promise((r) => setTimeout(r, 700));
        await route.continue();
      },
    );
    await page.getByRole("tab", { name: /Everything/ }).click();
    await page.getByRole("tab", { name: /Open/ }).click();
    await page.waitForTimeout(1200);
    assert.equal(
      (await page.locator("[role=tab][data-state=active]").innerText()).trim().split(/\s+/)[0],
      "Open",
    );
    assert.doesNotMatch(page.url(), /all=1/);

    // Search: type, then click Pages inside the 200 ms pause. Pages stays.
    await page.goto(`http://127.0.0.1:${port}/?view=inbox`);
    await group(page, "Quiet").waitFor();
    await page.getByRole("searchbox", { name: "Search pages and parts" }).fill("plan");
    await fromMenu(page, "pages");
    await page.waitForTimeout(600);
    assert.match(page.url(), /view=pages/);
    assert.doesNotMatch(page.url(), /view=search/);

    // Undo: archive one page, start its slow Undo, archive another meanwhile. The second Undo stays.
    await page.goto(`http://127.0.0.1:${port}/?view=inbox`);
    await group(page, "Quiet").waitFor();
    await page.locator(".irow", { hasText: "Quiet page" }).hover();
    await page.getByRole("button", { name: "Archive Quiet page" }).click();
    await page.locator("[data-sonner-toast]", { hasText: "Archived “Quiet page”" }).waitFor();
    await page.route("**/hub/api/page/*/unarchive", async (route) => {
      await new Promise((r) => setTimeout(r, 700));
      await route.continue();
    });
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" }).click();
    await page.locator(".irow", { hasText: "Waiting page" }).hover();
    await page.getByRole("button", { name: "Archive Waiting page" }).click();
    await page.locator("[data-sonner-toast]", { hasText: "Archived “Waiting page”" }).waitFor();
    await page.waitForTimeout(1200);
    assert.ok(
      await page
        .locator("[data-sonner-toast]", { hasText: "Archived “Waiting page”" })
        .getByRole("button", { name: "Undo" })
        .isVisible(),
      "the second page's Undo is still there",
    );
    // Put the state back for the tests after this one.
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" }).click();
    await page.getByRole("link", { name: "Waiting page" }).first().waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("a page outside git has no project: inbox and Pages show it bare, the breadcrumb is just the page", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const file = writePage(path.join(WORK, "loose", "scratch.html"), "Loose scratch", "no repo here");
  const id = await open(file);
  const { page, context, problems } = await ownerTab();
  try {
    const hub = await call<{
      pages: { open_id: string; project_id: string | null; project: string | null }[];
    }>("GET", "/hub/api/pages", undefined, asOwner());
    const mine = hub.data.pages.find((p) => p.open_id === id);
    assert.deepEqual([mine?.project_id, mine?.project], [null, null]);

    // Inbox: the row has no project label (not "null", not the folder name).
    const row = page.locator(".row", { hasText: "Loose scratch" });
    await row.waitFor();
    assert.equal(await row.locator(".row-project").count(), 0, "no project label");
    assert.ok(!/null|undefined/.test(await row.innerText()), await row.innerText());

    // Pages: one list, no "No project" group and no project label on the row.
    await fromMenu(page, "pages");
    await page.locator("h1", { hasText: "Pages" }).waitFor();
    const loose = pageRows(page).filter({ hasText: "Loose scratch" });
    await loose.waitFor();
    assert.equal(await loose.locator(".row-project").count(), 0);
    assert.equal(await page.getByRole("heading", { name: "No project" }).count(), 0);

    // The project filter: a row's project narrows the list to it (the page with none drops out); the header's picker
    // ("All projects") undoes it.
    await pageRows(page)
      .filter({ hasText: "Waiting page" })
      .getByRole("link", { name: "shop" })
      .click();
    await page.waitForURL(/project=/);
    await loose.waitFor({ state: "detached" });
    assert.deepEqual(
      (await pageRows(page).locator(".row-title").allInnerTexts()).map((s) => s.trim()).sort(),
      ["Changed page", "Checkout plan", "Quiet page", "Waiting page"],
    );
    await page.locator(".view-h .filter").click();
    await page.getByRole("menuitemradio", { name: "All projects" }).click();
    await loose.waitFor();

    // Review: no project crumb on desktop.
    await page.goto(`http://127.0.0.1:${port}/s/${id}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    assert.equal(await page.getByRole("heading", { level: 1, name: "Loose scratch" }).count(), 1);
    assert.equal(
      await crumbLink(page, "Hub").isVisible(),
      false,
      "no crumb link above phone width",
    );
    assert.equal(await crumbLink(page, "shop").count(), 0);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

// These run last: they add a second project (`big`, 7 pages) to the seeded state.
const BIG = path.join(WORK, "big");

/** Narrows Pages to a project, or to "All projects", from the header's picker, which one press opens. */
async function pickProject(page: Page, name: string): Promise<void> {
  const picker = page.locator(".view-h .filter");
  await picker.click();
  // Before the item: a menu that just closed keeps its items in the page while it fades out, and they still take a click.
  assert.equal(await picker.getAttribute("aria-expanded"), "true", "one press opens the picker");
  await page.getByRole("menuitemradio", { name }).click();
  if (name === "All projects") await page.waitForURL((u) => !u.search.includes("project="));
  else await page.waitForURL(/project=/);
}

// Pages' project filter is the way to one project's pages. A bug fixed: right after a pick, a press on the picker opened
// its menu and shut it in the same moment, so changing the filter twice in a row took two presses.
test("Pages' project filter lists each project, narrows the list to one, and opens with one press right after a pick", async (t) => {
  if (skipReason) return t.skip(skipReason);
  fs.mkdirSync(path.join(BIG, ".git"), { recursive: true });
  fs.writeFileSync(path.join(BIG, ".git", "HEAD"), "ref: refs/heads/main\n");
  for (let i = 1; i <= 7; i++)
    await open(writePage(path.join(BIG, "docs", `p${i}.html`), `Big page ${i}`, `page ${i}`));
  const { page, context, problems } = await ownerTab();
  try {
    await page.goto(`http://127.0.0.1:${port}/?view=pages`);
    // A closing menu fades out for 10s here, not 150ms, so the second pick's press lands during the fade on any machine,
    // as a quick press does.
    await page.addStyleTag({
      content:
        '[data-slot="dropdown-menu-content"][data-state="closed"] { animation-duration: 10s !important; }',
    });
    await pageRows(page).filter({ hasText: "Big page 7" }).waitFor();
    await pickProject(page, "big");
    await pageRows(page).filter({ hasText: "Quiet page" }).waitFor({ state: "detached" });
    assert.equal(await pageRows(page).count(), 7, "every open page of the project");
    assert.equal(
      await page.locator('[role="menu"][data-state="closed"]').count(),
      1,
      "the menu of the first pick is still fading out",
    );
    await pickProject(page, "All projects");
    await pageRows(page).filter({ hasText: "Quiet page" }).waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("the top bar and the phone's tab bar hold Chats and Inbox, then Settings and a menu with Pages, Notes and Runs; the links of the old Cards and Mothership views land on Inbox and Chats", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab(1440);
  try {
    await barLink(page, "inbox").waitFor();
    assert.deepEqual(
      (await page.locator("#topbar .tb-tab .label").allInnerTexts()).map((s) => s.trim()),
      ["Chats", "Inbox"],
      "two tabs at 1440",
    );
    for (const [old, now] of [
      ["cards", "inbox"],
      ["chat", "chats"],
    ]) {
      await page.goto(`http://127.0.0.1:${port}/?view=${old}`);
      await page.waitForURL(`**/?view=${now}`).catch(() => undefined);
      await page
        .getByRole("heading", { level: 1, name: now === "inbox" ? "Inbox" : "Chats" })
        .waitFor({
          state: "attached",
        });
      assert.equal(await barLink(page, now).getAttribute("aria-current"), "page");
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.route("**/hub/api/people/requests", (route) =>
      route.fulfill({
        json: { waiting: [{ id: "a" }, { id: "b" }], blocked: [], switch: { on: false } },
      }),
    );
    await page.goto(`http://127.0.0.1:${port}/?view=inbox`);
    const bar = page.getByRole("navigation", { name: "Views" });
    await bar.waitFor();
    assert.deepEqual(
      (await bar.getByRole("link").allInnerTexts()).map((s) => s.trim().split("\n")[0]),
      ["Chats", "Inbox", "Settings"],
      "the phone's tab bar",
    );
    // The count comes with the (mocked) requests answer, a moment after the bar.
    await bar
      .locator("a[data-view=settings] .count")
      .waitFor({ timeout: 5_000 })
      .catch(() => undefined);
    assert.equal(
      await bar.locator("a[data-view=settings] .count").count(),
      1,
      "the count stays on Settings",
    );
    await shot(page, "hub-tabbar-390");
    await bar.getByRole("button", { name: /Menu/ }).click();
    await page.locator('[role="menu"] [data-view="pages"]').click();
    await page.locator("h1", { hasText: "Pages" }).waitFor();
    for (const view of ["notes", "runs"]) {
      await page.goto(`http://127.0.0.1:${port}/?view=${view}`);
      assert.equal(
        await page.locator("h1").first().innerText(),
        view === "notes" ? "Notes" : "Runs",
        `${view} opens from its link`,
      );
    }
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

// Pinned pages come first on Pages' Open tab, where the owner reorders them by drag or Alt+Arrow.
test("Pages' Pinned group: the pinned pages come first in the owner's order, drag and keyboard reorder survive a reload and a project filter, and it goes when nothing is pinned", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const pin = (id: string) => call("POST", `/hub/api/page/${id}/pin`, {}, asOwner());
  assert.equal((await pin(ids.quiet)).status, 200);
  assert.equal((await pin(ids.waiting)).status, 200);
  const { page, context, problems } = await ownerTab();
  const group_ = page.getByRole("region", { name: /^Pinned/ });
  const pinned = page.locator('ul[aria-label="Pinned pages"] > li');
  const titles = async (): Promise<string[]> =>
    (await pinned.locator(".row-title").allInnerTexts()).map((x) => x.trim());
  const others = async (): Promise<string[]> =>
    (await pageRows(page).locator(".row-title").allInnerTexts()).map((x) => x.trim());
  const visit = async (): Promise<void> => {
    await page.goto(`http://127.0.0.1:${port}/?view=pages`);
    await pinned.first().waitFor();
  };
  try {
    await visit();
    assert.deepEqual(await titles(), ["Quiet page", "Waiting page"]);
    assert.ok(
      (await group_.boundingBox())!.y < (await pageRows(page).first().boundingBox())!.y,
      "above the rest",
    );
    assert.equal(
      (await others()).some((t) => ["Quiet page", "Waiting page"].includes(t)),
      false,
      "listed once",
    );
    await page.getByRole("region", { name: /^Other pages/ }).waitFor();

    // The menu offers Unpin on a pinned page and Pin on the others; Pin adds the page last.
    await pinned.filter({ hasText: "Quiet page" }).click({ button: "right" });
    assert.ok((await menuCmds(page)).includes("unpin"));
    await page.keyboard.press("Escape");
    await pageRows(page).filter({ hasText: "Changed page" }).click({ button: "right" });
    await page.locator(`${OPEN} [data-cmd="pin"]`).click();
    await pinned.filter({ hasText: "Changed page" }).waitFor();
    assert.deepEqual(await titles(), ["Quiet page", "Waiting page", "Changed page"]);

    // Drag the last row onto the first; the order is kept through a reload.
    // Held over the first row, the dragged one looks lifted until the drop.
    const lifted = page.locator('ul[aria-label="Pinned pages"] [data-lifted] .row-title');
    await pinned.nth(2).hover();
    await page.mouse.down();
    await pinned.nth(0).hover();
    await pinned.nth(0).hover();
    await lifted.waitFor();
    assert.equal(await lifted.textContent(), "Changed page");
    await page.mouse.up();
    await lifted.waitFor({ state: "detached" });
    await page.waitForFunction(
      () =>
        document.querySelector('ul[aria-label="Pinned pages"] .row-title')?.textContent ===
        "Changed page",
    );
    assert.deepEqual(await titles(), ["Changed page", "Quiet page", "Waiting page"]);
    await visit();
    assert.deepEqual(await titles(), ["Changed page", "Quiet page", "Waiting page"]);

    // Alt+ArrowDown moves the focused row down one and keeps focus on it.
    await pinned.nth(0).locator(".row-title").focus();
    await page.keyboard.press("Alt+ArrowDown");
    await page.waitForFunction(
      () =>
        document.activeElement?.textContent === "Changed page" &&
        document.activeElement.closest("li")?.previousElementSibling,
    );
    assert.deepEqual(await titles(), ["Quiet page", "Changed page", "Waiting page"]);
    const live = group_.locator("[role=status][aria-live=polite]");
    assert.equal(await live.innerText(), "Moved Changed page to position 2 of 3");
    await visit();
    assert.deepEqual(await titles(), ["Quiet page", "Changed page", "Waiting page"]);

    // Two quick reorders while the first save is held on a slow link: the newer order stays, the late answer does not
    // bring the old one back.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let saves = 0;
    await page.route("**/hub/api/pins/order", async (route) => {
      if (++saves === 1) await held;
      await route.continue();
    });
    await pinned.nth(0).locator(".row-title").focus();
    await page.keyboard.press("Alt+ArrowDown");
    await page.waitForFunction(() => document.activeElement?.closest("li")?.previousElementSibling);
    await page.keyboard.press("Alt+ArrowDown");
    await page.waitForFunction(() => !document.activeElement?.closest("li")?.nextElementSibling);
    assert.deepEqual(await titles(), ["Changed page", "Waiting page", "Quiet page"]);
    // The tab comes back while the first save is held: the pins are read again, the local order stays.
    const early = page.waitForResponse((r) => r.url().includes("/hub/api/sidebar"));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await early;
    await page.waitForTimeout(100);
    assert.deepEqual(await titles(), ["Changed page", "Waiting page", "Quiet page"]);
    const lastSave = page.waitForResponse(
      (r) => r.url().includes("/hub/api/pins/order") && saves === 2,
    );
    const lastRead = page.waitForResponse((r) => r.url().includes("/hub/api/sidebar"));
    release();
    await lastSave;
    await lastRead;
    assert.equal(saves, 2, "one save at a time, the newest order last");
    await page.unroute("**/hub/api/pins/order");
    await visit();
    assert.deepEqual(await titles(), ["Changed page", "Waiting page", "Quiet page"]);

    // A project filter shows its own pins; a move among them leaves the hidden one in its place.
    const big = (await others()).find((t) => t.startsWith("Big page"))!;
    await pageRows(page).filter({ hasText: big }).click({ button: "right" });
    await page.locator(`${OPEN} [data-cmd="pin"]`).click();
    await pinned.filter({ hasText: big }).waitFor();
    // Order now: Changed, Waiting, Quiet, big. Put big second, so a shop move has to step over it.
    await pinned.nth(3).dragTo(pinned.nth(1));
    await page.waitForFunction(
      (name) =>
        document.querySelectorAll('ul[aria-label="Pinned pages"] .row-title')[1]?.textContent ===
        name,
      big,
    );
    await pickProject(page, "shop");
    await pinned.filter({ hasText: big }).waitFor({ state: "detached" });
    assert.deepEqual(await titles(), ["Changed page", "Waiting page", "Quiet page"]);
    const saved = page.waitForResponse((r) => r.url().includes("/hub/api/pins/order"));
    await pinned.nth(0).locator(".row-title").focus();
    await page.keyboard.press("Alt+ArrowDown");
    await saved;
    await visit();
    assert.deepEqual(await titles(), ["Waiting page", big, "Changed page", "Quiet page"]);

    // Only the Open tab has the group.
    await page.getByRole("tab", { name: /Everything/ }).click();
    await group_.waitFor({ state: "detached" });
    assert.ok((await others()).includes("Quiet page"));
    await page.getByRole("tab", { name: /Open/ }).click();
    await pinned.first().waitFor();

    // Unpin everything: the group is gone, the pages are all in the one list.
    for (const name of ["Waiting page", big, "Changed page", "Quiet page"]) {
      await pinned.filter({ hasText: name }).click({ button: "right" });
      await page.locator(`${OPEN} [data-cmd="unpin"]`).click();
      await pinned.filter({ hasText: name }).waitFor({ state: "detached" });
    }
    assert.equal(await group_.count(), 0);
    assert.equal(await page.getByRole("region", { name: /^Other pages/ }).count(), 0);
    assert.ok((await others()).includes("Quiet page"));
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

/** A page's project in the hub's data. */
const projectOf = async (id: string): Promise<string | null | undefined> =>
  (
    await call<{ pages: { open_id: string; project_id: string | null }[] }>(
      "GET",
      "/hub/api/pages",
      undefined,
      asOwner(),
    )
  ).data.pages.find((p) => p.open_id === id)?.project_id;

test("move a page: Move to project… in the ⋯ menu lists every project and No project, on a Pages row and on the review page, with Undo", async (t) => {
  if (skipReason) return t.skip(skipReason);
  // Its own project, so this test needs no other.
  const DOCK = path.join(WORK, "dock");
  fs.mkdirSync(path.join(DOCK, ".git"), { recursive: true });
  fs.writeFileSync(path.join(DOCK, ".git", "HEAD"), "ref: refs/heads/main\n");
  await open(writePage(path.join(DOCK, "docs", "d1.html"), "Dock page", "a page of dock"));
  const { page, context, problems } = await ownerTab();
  const projectIs = async (want: string | null, id = ids.quiet): Promise<void> => {
    for (let i = 0; i < 60 && (await projectOf(id)) !== want; i++) await page.waitForTimeout(50);
    assert.equal(await projectOf(id), want);
  };
  const toast = (text: string) => page.locator("[data-sonner-toast]", { hasText: text });
  const undo = () => page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" });
  const choices = page.locator('[role="menu"] [data-project]');
  const moveMenu = async (row: ReturnType<typeof pageRows>): Promise<void> => {
    await row.click({ button: "right" });
    await page.locator(`${OPEN} [data-cmd="move"]`).hover();
    await choices.first().waitFor();
  };
  try {
    const shop = (
      await call<{ projects: { id: string; name: string }[] }>(
        "GET",
        "/hub/api/projects",
        undefined,
        asOwner(),
      )
    ).data.projects;
    const shopId = shop.find((p) => p.name === "shop")!.id;
    const dockId = shop.find((p) => p.name === "dock")!.id;
    await projectIs(shopId);

    await page.goto(`http://127.0.0.1:${port}/?view=pages`);
    const row = pageRows(page).filter({ hasText: "Quiet page" });
    await row.waitFor();
    await moveMenu(row);
    // Every project and "No project"; the page's own project is not offered.
    assert.deepEqual(
      await choices.evaluateAll((els) =>
        els.map((e) => [
          e.textContent?.replace(" (current)", ""),
          e.getAttribute("data-project"),
          e.getAttribute("aria-current") === "true" && e.hasAttribute("data-disabled"),
          e.textContent?.includes("(current)"),
        ]),
      ),
      [
        ...shop.map((p) => [p.name, p.id, p.id === shopId, p.id === shopId]),
        ["No project", "", false, false],
      ],
    );
    await page.locator(`[role="menu"] [data-project="${dockId}"]`).click();
    await toast("Moved “Quiet page” to dock").waitFor();
    await projectIs(dockId);
    await row.locator(".row-project", { hasText: "dock" }).waitFor();
    // Undo puts it back where the folder rules had it.
    await undo().click();
    await row.locator(".row-project", { hasText: "shop" }).waitFor();
    await projectIs(shopId);

    // A page with no title is named by its file.
    const bare = path.join(DOCK, "docs", "bare.html");
    fs.writeFileSync(bare, "<!doctype html><body><p>no title here</p></body>");
    const bareId = await open(bare);
    // A page whose file has no <title> is registered with none: clear the one the open session gave it.
    const db = new DatabaseSync(path.join(STATE, "hub.db"));
    db.prepare("UPDATE artifacts SET title = NULL WHERE file = ?").run(bare);
    db.close();
    await page.reload();
    const bareRow = pageRows(page).filter({ hasText: "bare.html" });
    await bareRow.waitFor();
    await moveMenu(bareRow);
    await page.locator(`[role="menu"] [data-project="${shopId}"]`).click();
    await toast("Moved “bare.html” to shop").waitFor();
    await projectIs(shopId, bareId);

    // The review page's ⋯ menu (owner) has it too, moving the open page.
    await page.goto(`http://127.0.0.1:${port}/s/${ids.quiet}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await page.click(".menu-btn");
    await page.locator(`${OPEN} [data-cmd="move"]`).hover();
    await page.locator('[role="menu"] [data-project=""]').click();
    await page.locator(".banner", { hasText: "Moved “Quiet page” to No project" }).waitFor();
    await projectIs(null);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("review panel: the owner's rows above the notes, a divider and a collapse that are remembered, Versions and its back arrow, Move and the archived rows; a phone folds them", async (t) => {
  if (skipReason) return t.skip(skipReason);
  // Its own page, and a second project to move it to.
  const PANEL = path.join(WORK, "panelproj");
  fs.mkdirSync(path.join(PANEL, ".git"), { recursive: true });
  fs.writeFileSync(path.join(PANEL, ".git", "HEAD"), "ref: refs/heads/main\n");
  await open(writePage(path.join(PANEL, "docs", "p1.html"), "Other page", "a page of panelproj"));
  const id = await open(
    writePage(path.join(MAIN, "docs", "panel.html"), "Panel page", "lives in the panel"),
  );
  const { page, context, problems } = await ownerTab();
  const rows = page.locator(".panel-top");
  const banner = (text: string) => page.locator(".banner", { hasText: text });
  const value = async (name: string) =>
    (
      await rows
        .locator(".prop", {
          has: page.locator(".prop-label", { hasText: new RegExp(`^${name}$`) }),
        })
        .locator(".prop-value")
        .innerText()
    ).trim();
  const split = async () =>
    Number(await page.locator(".panel-divider").getAttribute("aria-valuenow"));
  try {
    const projects = (
      await call<{ projects: { id: string; name: string }[] }>(
        "GET",
        "/hub/api/projects",
        undefined,
        asOwner(),
      )
    ).data.projects;
    const otherId = projects.find((p) => p.name === "panelproj")!.id;
    await page.goto(`http://127.0.0.1:${port}/s/${id}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();

    // The top bar: breadcrumb, Changes, presence, ⋯, the panel toggle; Agent, Share and History have left it.
    await page.waitForFunction(() =>
      /shop\s*›\s*Panel page/.test(document.querySelector(".bar-title")!.textContent!),
    );
    assert.equal(
      await page
        .locator(".bar .attach-pill, .bar .share-btn, .bar .hist-btn, .bar .goto-btn")
        .count(),
      0,
    );
    assert.deepEqual(
      await page.evaluate(() =>
        [".bar-title", ".changes", ".presence", ".menu-btn", ".panel-toggle"].map((s) =>
          document
            .querySelector(s)!
            .compareDocumentPosition(document.querySelector(".panel-toggle")!),
        ),
      ),
      [4, 4, 4, 4, 0],
      "in that order",
    );

    // The owner's rows.
    assert.deepEqual(await rows.locator(".prop-label").allInnerTexts(), [
      "Project",
      "Agent",
      "Updated",
      "Versions",
    ]);
    await page.waitForFunction(() => document.querySelector(".prop-text")?.textContent === "shop");
    assert.equal(await rows.locator(".attach-pill").innerText(), "Nobody");
    assert.match(await rows.locator("time").innerText(), /^(just now|\d+ min ago|\d+ h ago)$/);
    assert.ok(await rows.locator("time").getAttribute("title"), "the exact time on hover");
    assert.match(await value("Versions"), /^\d+ · History$/);
    // Pin and Archive are the ⋯ menu's, not the rows'.
    assert.equal(await rows.locator('[data-prop="pin"], [data-prop="archive"]').count(), 0);
    // The divider has a grip; until it is dragged the rows take the height they need.
    assert.equal(await page.evaluate(() => localStorage.getItem("austere:panel-split")), null);
    // The notes sit below the rows.
    const top = (await rows.boundingBox())!;
    const log = (await page.locator(".panel-bottom").boundingBox())!;
    assert.ok(top.y + top.height <= log.y + 1, "the notes are below the rows");
    await shot(page, "review-panel-1280");

    // The divider: a drag and the arrow keys move it; the height is kept over a reload.
    const before = await split();
    const bar = (await page.locator(".panel-divider").boundingBox())!;
    await page.mouse.move(bar.x + bar.width / 2, bar.y + 0.5);
    await page.mouse.down();
    await page.mouse.move(bar.x + bar.width / 2, bar.y + 60, { steps: 4 });
    await page.mouse.up();
    assert.ok((await split()) >= before + 55, `dragged: ${before} -> ${await split()}`);
    const dragged = await split();
    await page.locator(".panel-divider").focus();
    await page.keyboard.press("ArrowUp");
    const moved = await split();
    assert.equal(moved, dragged - 16, "an arrow key moves it 16px");
    await page.reload();
    await page.locator(".panel-divider").waitFor();
    assert.equal(await split(), moved, "the height is remembered");

    // Collapse: the page has the full width; kept over a reload; the toggle brings the panel back.
    await page.click(".panel-toggle");
    await page.locator(".panel").waitFor({ state: "hidden" });
    const wide = await page
      .locator("iframe.frame")
      .evaluate((el) => el.getBoundingClientRect().width);
    await page.reload();
    await page.locator("iframe.frame").waitFor();
    assert.equal(await page.locator(".panel").isVisible(), false, "collapsed after a reload");
    assert.equal(await page.locator(".panel-toggle").getAttribute("aria-expanded"), "false");
    assert.equal(
      await page.locator("iframe.frame").evaluate((el) => el.getBoundingClientRect().width),
      wide,
    );
    await page.click(".panel-toggle");
    await page.locator(".panel").waitFor({ state: "visible" });

    // Versions opens History in the bottom part; the back arrow returns the notes. The rows stay.
    await page.click(".prop-versions");
    await page.locator(".hist-pick").first().waitFor();
    assert.equal(await page.locator(".panel-bottom .log").isVisible(), false);
    assert.equal(await rows.isVisible(), true);
    await page.click('.hist-close[aria-label="Back to the notes"]');
    await page.locator(".hist").waitFor({ state: "hidden" });
    assert.equal(await page.locator(".panel-bottom .log").isVisible(), true);

    // Move: the page goes to the other project, and the row says so.
    await page.click(".prop-move");
    await page.locator(`[role="menu"] [data-project="${otherId}"]`).click();
    await banner("Moved “Panel page” to panelproj").waitFor();
    await page.waitForFunction(
      () => document.querySelector(".prop-text")?.textContent === "panelproj",
    );
    assert.equal(await projectOf(id), otherId);

    // Archive (from the ⋯ menu): the rows show the status and Unarchive; the lock note takes the composer's place.
    await page.click(".menu-btn");
    await page.locator(`${OPEN} [data-cmd="archive"]`).click();
    await page.click('[data-archive="this"]');
    await rows.locator('[data-prop="unarchive"]').waitFor();
    assert.equal(await value("Status"), "Archived");
    assert.deepEqual(await rows.locator(".prop-label").allInnerTexts(), ["Status", "Project"]);
    assert.equal(await page.locator("#panel-share").count(), 0);
    assert.equal(await page.locator(".composer textarea").isDisabled(), true);
    assert.equal(await page.locator(".composer").isVisible(), false);
    await page.locator(".locknote").waitFor();
    await rows.locator('[data-prop="unarchive"]').click();
    await page.locator(".composer textarea:not([disabled])").waitFor();
    assert.equal(await page.locator(".locknote").count(), 0);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }

  // A phone: the panel opens over the page, the rows above the notes.
  const phone = await ownerTab(390);
  try {
    await phone.page.goto(`http://127.0.0.1:${port}/s/${id}`);
    await phone.page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await phone.page.locator(".panel-toggle").click();
    await phone.page.locator(".panel .panel-top").waitFor();
    await phone.page.waitForFunction(
      () =>
        Math.abs(
          document.querySelector(".panel")!.getBoundingClientRect().bottom - window.innerHeight,
        ) < 1,
    );
    const [a, b] = await phone.page.evaluate(() => {
      const top = document.querySelector(".panel-top")!.getBoundingClientRect();
      const bottom = document.querySelector(".panel-bottom")!.getBoundingClientRect();
      return [
        { y: top.y, height: top.height },
        { y: bottom.y, height: bottom.height },
      ];
    });
    assert.ok(a.y + a.height <= b.y + 1, "the rows are above the notes");
    // Details and Share start folded, each one row with a summary; a tap unfolds one.
    const props = phone.page.locator('.fold-row[aria-controls="fold-props"]');
    assert.equal(await props.getAttribute("aria-expanded"), "false");
    // The version is the summary's kept end (never cut short): its own box, so innerText breaks before it.
    assert.match(await props.innerText(), /Details\s+panelproj · Nobody\s+· v\d+/);
    assert.equal(await phone.page.locator(".panel .attach-pill").count(), 0);
    // Both folded, the divider is a line only: nothing to drag or focus until a fold is open.
    assert.equal(await phone.page.locator('.panel [role="separator"]').count(), 0);
    assert.equal(await phone.page.locator(".panel-divider[data-static]").count(), 1);
    await shot(phone.page, "review-panel-390");
    await props.click();
    await phone.page.locator(".panel .attach-pill").waitFor();
    await phone.page.locator('.panel-divider[role="separator"]').waitFor();
    assert.equal(await props.getAttribute("aria-expanded"), "true");
    // The bar's panel toggle opened the sheet, and shows it open.
    assert.equal(
      await phone.page.locator(".bar .panel-toggle").getAttribute("aria-expanded"),
      "true",
    );
    assert.deepEqual(phone.problems, []);
  } finally {
    await phone.context.close();
  }
});

test("a menu that closed takes no focus back from what was opened since: ⋯ pressed just as the panel's Move menu goes stays open", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const id = await open(
    writePage(path.join(MAIN, "docs", "menus.html"), "Menus page", "two menus in a row"),
  );
  const { page, context, problems } = await ownerTab();
  try {
    await page.goto(`http://127.0.0.1:${port}/s/${id}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await page.click(".prop-move");
    // A busy page: a closed menu gives its focus back in a zero-delay timer, so a press can come before it.
    await page.evaluate(() => {
      const real = window.setTimeout;
      window.setTimeout = ((run: () => void, ms?: number) =>
        real(run, ms || 1000)) as typeof setTimeout;
    });
    await page.locator('[role="menu"] [data-project=""]').click();
    await page.locator('[role="menu"]').waitFor({ state: "detached" });
    await page.click(".menu-btn");
    await page.locator(`${OPEN} [data-cmd="archive"]`).waitFor();
    // Timers run in order: after this one, the closed menu's has run.
    await page.evaluate(() => new Promise<void>((done) => setTimeout(done, 0)));
    assert.equal(await page.locator(`${OPEN} [data-cmd="archive"]`).count(), 1, "⋯ is still open");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("Share section: named links with Copy and Revoke, Publish locked while Hosted pages is off, Share… and Publish in the menus, the Settings switch", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const id = await open(
    writePage(path.join(MAIN, "docs", "sharing.html"), "Sharing page", "to be shared"),
  );
  const made = await call<{ id: string; name: string }>(
    "POST",
    "/hub/api/people/share",
    { page: id, name: "Ana" },
    asOwner(),
  );
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const hosted = (on: boolean) => call("POST", "/hub/api/settings/hosted-pages", { on }, asOwner());
  const { page, context, problems } = await ownerTab();
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  try {
    // No cloud account here: Hosted pages starts off.
    assert.equal((await hosted(false)).status, 200);
    await page.goto(`http://127.0.0.1:${port}/s/${id}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    const share = page.locator("#panel-share");
    await share.waitFor();
    // The named link is listed with Copy and Revoke; New link is there.
    const row = share.locator('[data-share-row="link"]', { hasText: "Ana" });
    await row.waitFor();
    await row.getByRole("button", { name: /^Copy/ }).click();
    await page.locator(".banner", { hasText: "copied" }).waitFor();
    assert.match(
      await page.evaluate(() => navigator.clipboard.readText()),
      /^http:\/\/127\.0\.0\.1:\d+\//,
    );
    await share.locator('[data-share="new-link"]').waitFor();

    // Publish is grey with a lock; its tooltip names the switch; a click does nothing.
    const publish = share.locator('[data-prop="publish"]');
    await publish.waitFor();
    assert.equal(await publish.getAttribute("aria-disabled"), "true");
    assert.equal(await publish.locator("svg").count(), 1, "a lock");
    // Reached by the keyboard, it shows its tooltip, which names the switch.
    await publish.focus();
    await page.locator('[role="tooltip"]').first().waitFor();
    assert.match(
      await page.locator('[role="tooltip"]').first().innerText(),
      /Settings.*Hosted pages/,
    );
    // The tip sits 6px under the button: no arrow adds its own room.
    const tipGap = await page.evaluate(
      () =>
        document.querySelector("[data-radix-popper-content-wrapper]")!.getBoundingClientRect().top -
        document.querySelector('[data-prop="publish"]')!.getBoundingClientRect().bottom,
    );
    assert.ok(Math.abs(tipGap - 6) <= 1, `tip gap ${tipGap}`);
    await page.keyboard.press("Escape");
    await publish.click({ force: true });
    assert.equal(await page.getByRole("dialog").count(), 0);
    // The ⋯ menu: Share… and Publish in their places, Publish locked.
    await page.click(".menu-btn");
    await page.locator(`${OPEN} [data-cmd="goto"]`).waitFor();
    const cmds = await menuCmds(page);
    assert.equal(cmds.indexOf("share"), cmds.indexOf("copy-link") + 1);
    assert.equal(cmds.indexOf("publish"), cmds.indexOf("share") + 1);
    const item = page.locator(`${OPEN} [data-cmd="publish"]`);
    assert.equal(await item.getAttribute("data-locked"), "true");
    // The reason is visible in the item, not only a title.
    assert.match(await item.innerText(), /Settings.*Hosted pages/);
    await page.keyboard.press("Escape");

    // Revoke stops the link.
    await row.getByRole("button", { name: /^Revoke/ }).click();
    await row.waitFor({ state: "detached" });
    const people = await call<{ links: { id: string }[] }>(
      "GET",
      "/hub/api/people",
      undefined,
      asOwner(),
    );
    assert.ok(!people.data.links.some((l) => l.id === made.data.id));

    // The hub's row menu: Publish is locked there too; Share… opens the page with the Share section in view.
    await page.goto(`http://127.0.0.1:${port}/?view=pages`);
    const hubRow = pageRows(page).filter({ hasText: "Sharing page" });
    await hubRow.click({ button: "right" });
    await page.locator(OPEN).waitFor();
    assert.equal(
      await page.locator(`${OPEN} [data-cmd="publish"]`).getAttribute("data-locked"),
      "true",
    );
    await page.locator(`${OPEN} [data-cmd="share"]`).click();
    await page.waitForURL(`**/s/${id}`);
    await page.waitForFunction(() => document.activeElement?.id === "panel-share");
    assert.equal(new URL(page.url()).hash, "", "the fragment is dropped");

    // Settings: the Hosted pages switch unlocks Publish everywhere.
    await page.goto(`http://127.0.0.1:${port}/?view=settings`);
    const sw = page.locator("#set-hosted-pages");
    await sw.waitFor();
    assert.equal(await sw.getAttribute("aria-checked"), "false");
    await sw.click();
    await page.waitForFunction(
      () => document.querySelector("#set-hosted-pages")?.getAttribute("aria-checked") === "true",
    );
    await page.goto(`http://127.0.0.1:${port}/s/${id}`);
    const unlocked = page.locator('#panel-share [data-prop="publish"]:not([data-locked])');
    await unlocked.waitFor();
    await unlocked.click();
    const dialog = page.getByRole("dialog", { name: "Publish a hosted link" });
    await dialog.waitFor();
    await dialog.getByLabel("Invite people").fill("Ben");
    await dialog.getByLabel("Invites last").selectOption("7d");
    await dialog.getByRole("button", { name: "Publish", exact: true }).click();
    // Cloud features are off on this server: the refusal is shown, nothing is published.
    await dialog.getByRole("alert").waitFor();
    assert.equal(await dialog.getByRole("button", { name: "Copy hosted link" }).count(), 0);
    await page.keyboard.press("Escape");
    assert.deepEqual(
      problems.filter((p) => !/409|502/.test(p)),
      [],
    );
  } finally {
    await hosted(false);
    await context.close();
  }
});

test("review ⋯ → Share… brings the Share section into view (panel closed, and a phone); #publish opens the form only when Hosted pages is on", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const id = await open(
    writePage(path.join(MAIN, "docs", "anchors.html"), "Anchors page", "anchored"),
  );
  const hosted = (on: boolean) => call("POST", "/hub/api/settings/hosted-pages", { on }, asOwner());
  const { page, context, problems } = await ownerTab();
  const phone = await ownerTab(390);
  try {
    assert.equal((await hosted(false)).status, 200);
    await page.goto(`http://127.0.0.1:${port}/s/${id}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    // Panel collapsed first.
    await page.click(".panel-toggle");
    assert.equal(await page.locator(".panel-toggle").getAttribute("aria-expanded"), "false");
    await page.click(".menu-btn");
    await page.locator(`${OPEN} [data-cmd="share"]`).click();
    await page.waitForFunction(() => document.activeElement?.id === "panel-share");
    assert.equal(await page.locator(".panel-toggle").getAttribute("aria-expanded"), "true");

    // #publish while Hosted pages is off: nothing opens.
    await page.goto(`http://127.0.0.1:${port}/s/${id}#publish`);
    await page.locator("#panel-share").waitFor();
    await page.waitForTimeout(500);
    assert.equal(await page.getByRole("dialog").count(), 0);
    // On: the form opens, and the fragment is gone.
    assert.equal((await hosted(true)).status, 200);
    await page.goto(`http://127.0.0.1:${port}/s/${id}#publish`);
    await page.getByRole("dialog", { name: "Publish a hosted link" }).waitFor();
    assert.equal(new URL(page.url()).hash, "");

    // A phone: Share… opens the sheet with the section focused.
    await phone.page.goto(`http://127.0.0.1:${port}/s/${id}`);
    await phone.page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await phone.page.click(".menu-btn");
    await phone.page.locator(`${OPEN} [data-cmd="share"]`).click();
    await phone.page.waitForFunction(() => document.activeElement?.id === "panel-share");
    assert.ok(await phone.page.locator("#panel-share").isVisible());
    assert.deepEqual(problems, []);
  } finally {
    await hosted(false);
    await phone.context.close();
    await context.close();
  }
});

test("Publish form: auto-release is off and explained while attach is on for the page", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const id = await open(
    writePage(path.join(MAIN, "docs", "attached-pub.html"), "Attached pub", "attach on"),
  );
  const hosted = (on: boolean) => call("POST", "/hub/api/settings/hosted-pages", { on }, asOwner());
  const { page, context } = await ownerTab();
  try {
    assert.equal((await hosted(true)).status, 200);
    const on = await call("POST", `/s/${id}/attach`, { state: "on" }, asOwner());
    assert.equal(on.status, 200, JSON.stringify(on.data));
    await page.goto(`http://127.0.0.1:${port}/s/${id}#publish`);
    const dialog = page.getByRole("dialog", { name: "Publish a hosted link" });
    await dialog.waitFor();
    const auto = dialog.getByRole("checkbox", { name: "Send their notes straight to the agent" });
    await auto.waitFor();
    // Off from the start (the page's attach state may not be known yet), and explained once it is.
    assert.equal(await auto.isDisabled(), true);
    await dialog.getByText(/Attach is on for this page/).waitFor();
    assert.equal(await auto.isDisabled(), true);
  } finally {
    await call("POST", `/s/${id}/attach`, { state: "off" }, asOwner());
    await hosted(false);
    await context.close();
  }
});

test("Publish form: Public takes a name instead of invites, and their notes always wait", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const id = await open(
    writePage(path.join(MAIN, "docs", "public-pub.html"), "Public pub", "published, public"),
  );
  const hosted = (on: boolean) => call("POST", "/hub/api/settings/hosted-pages", { on }, asOwner());
  const { page, context } = await ownerTab();
  const url = "https://pages.example/read/one";
  try {
    assert.equal((await hosted(true)).status, 200);
    let sent: unknown;
    let answer: object = { public: true, public_error: null, unlisted: true };
    await page.route("**/hub/api/page/*/publish", (route) => {
      sent = route.request().postDataJSON();
      return route.fulfill({ json: { ok: true, url, invites: [], ...answer } });
    });
    // Published and public: the panel's mode line and link say so.
    await page.route("**/hub/api/page/*/hosted", (route) =>
      route.fulfill({
        json: {
          hosted: {
            id: "one",
            url,
            public: true,
            unlisted: true,
            auto: false,
            presence: false,
            invites: [],
          },
          hosted_pages: true,
          signed_in: true,
        },
      }),
    );
    await page.goto(`http://127.0.0.1:${port}/s/${id}#publish`);
    const dialog = page.getByRole("dialog", { name: "Publish a hosted link" });
    await dialog.waitFor();
    await dialog.getByText("It stops being public if you publish it this way.").waitFor();
    const auto = dialog.getByRole("checkbox", { name: "Send their notes straight to the agent" });
    await page.waitForFunction(
      () => !document.querySelector<HTMLInputElement>("#pub-auto")!.disabled,
    );
    await auto.check();
    await dialog.getByLabel("Invite people").fill("Ben");
    await dialog.getByText(/and read it\. People sign in to write notes\./).waitFor();
    await dialog.getByRole("radio", { name: "Public" }).check();
    assert.equal(await auto.isChecked(), false);
    assert.equal(await auto.isDisabled(), true);
    assert.equal(await dialog.getByLabel("Invite people").count(), 0);
    assert.equal(await dialog.getByText("It stops being public").count(), 0);
    await dialog.getByLabel("Name shown on the page").fill("Ana");
    await dialog.getByRole("button", { name: "Publish", exact: true }).click();
    const done = page.getByRole("dialog", { name: "Published" });
    assert.equal(await done.getByLabel("Hosted link").inputValue(), url);
    assert.deepEqual(sent, { public: true, byline: "Ana" });
    await done.getByText("Anyone with this link can read the page.").waitFor();
    await done.getByRole("button", { name: "Done" }).click();
    const share = page.locator("#panel-share");
    assert.match(await share.locator('[data-share-row="mode"]').innerText(), /^Public · /);
    assert.match(
      await share.locator('[data-share-row="hosted"]').innerText(),
      /pages\.example\/read\/one/,
    );
    // Not made public: the form says so, and not that anyone can read the page.
    answer = { public: false, public_error: "published but not public", unlisted: false };
    await share.getByRole("button", { name: "Invite" }).click();
    await dialog.getByRole("radio", { name: "Public" }).check();
    await dialog.getByRole("button", { name: "Publish", exact: true }).click();
    await done.getByText("published but not public").waitFor();
    assert.equal(await done.getByText("Anyone with this link").count(), 0);
  } finally {
    await hosted(false);
    await context.close();
  }
});

test("Publish form: 409 published_attach_on is a success with the link; 409 attach_on stays an error", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const id = await open(
    writePage(path.join(MAIN, "docs", "raced-pub.html"), "Raced pub", "published, attach on"),
  );
  const hosted = (on: boolean) => call("POST", "/hub/api/settings/hosted-pages", { on }, asOwner());
  const { page, context } = await ownerTab();
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const url = "https://pages.example/p/raced";
  try {
    assert.equal((await hosted(true)).status, 200);
    const publishWith = async (body: object) => {
      await page.route(
        "**/hub/api/page/*/publish",
        (route) =>
          route.fulfill({
            status: 409,
            contentType: "application/json",
            body: JSON.stringify(body),
          }),
        { times: 1 },
      );
      await page.goto(`http://127.0.0.1:${port}/s/${id}#publish`);
      const dialog = page.getByRole("dialog", { name: "Publish a hosted link" });
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Publish", exact: true }).click();
    };
    await publishWith({
      error: "Attach is now on.",
      code: "published_attach_on",
      url,
    });
    // The title becomes "Published" once it worked.
    const dialog = page.getByRole("dialog", { name: "Published" });
    await dialog.getByRole("button", { name: "Copy hosted link" }).click();
    assert.equal(await dialog.getByLabel("Hosted link").inputValue(), url);
    assert.match(await dialog.getByRole("status").innerText(), /Attach is now on/);
    assert.equal(await dialog.getByRole("alert").count(), 0);
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), url);
    await page.keyboard.press("Escape");

    await publishWith({ error: "Attach is on.", code: "attach_on" });
    const refused = page.getByRole("dialog", { name: "Publish a hosted link" });
    await refused.getByRole("alert").waitFor();
    assert.equal(await refused.getByRole("button", { name: "Copy hosted link" }).count(), 0);
  } finally {
    await hosted(false);
    await context.close();
  }
});

// ── the account's pages on austere cloud, in the local hub's lists ──

test("On austere cloud: the account's cloud pages under Pages; a row opens the service in a new tab; quiet when cloud is off, signed out or not reached", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  const CLOUD = "https://cloud.example";
  const DAY = 86_400_000;
  const cloudPage = (n: number, more: Partial<CloudPage> = {}): CloudPage => ({
    id: String(n).repeat(22),
    title: `Cloud page ${n}`,
    url: `${CLOUD}/p/${String(n).repeat(22)}`,
    expires_at: Date.now() + (n + 9) * DAY,
    public: false,
    ...more,
  });
  const answer = (
    state: CloudPagesResponse["state"],
    pages: CloudPage[] = [],
  ): CloudPagesResponse => ({
    state,
    service: CLOUD,
    account: state === "ok" || state === "unreachable" ? "ana@example.com" : null,
    pages,
  });
  let now = answer("off");
  /** "23 Dec 2026" for the day `days` from now, as the browser (in this process's time zone) writes it. */
  const expiryDate = (days: number): string => {
    const d = new Date(Date.now() + days * DAY);
    const month = d.toLocaleString("en", { month: "short" });
    return `${d.getDate()} ${month} ${d.getFullYear()}`;
  };
  const list = page.locator(".cloud-group");
  /** The hub reads its lists again, as it does when the owner comes back to the tab. */
  const readAgain = async (): Promise<void> => {
    const read = page.waitForResponse("**/hub/api/cloud/pages");
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await read;
  };
  try {
    // This server has cloud features off (the default): its own answer draws no group.
    const own = await call<CloudPagesResponse>("GET", "/hub/api/cloud/pages", undefined, asOwner());
    assert.equal(own.data.state, "off");
    await page.goto(`http://127.0.0.1:${port}/?view=pages`);
    await pageRows(page).first().waitFor();
    await readAgain();
    assert.equal(await list.count(), 0);

    // From here the route's answer is this test's; the service itself is a blank page.
    await page.route("**/hub/api/cloud/pages", (r) => r.fulfill({ json: now }));
    await context.route(`${CLOUD}/**`, (r) =>
      r.fulfill({ contentType: "text/html", body: "<title>austere cloud</title>" }),
    );
    const localRows = await pageRows(page).count();
    now = answer("ok", [
      cloudPage(1, { expires_at: Date.now() + 2 * DAY }),
      cloudPage(2, { public: true, expires_at: null }),
      cloudPage(3, { title: null }),
      ...[4, 5, 6].map((n) => cloudPage(n)),
      // Longer than any row.
      cloudPage(7, { title: "A plan with a very long title ".repeat(5).trim() }),
    ]);
    await readAgain();

    // Pages: the group ends the list, with each page's expiry; the local rows are as they were.
    await list.waitFor();
    assert.equal(
      (await list.locator("h2").innerText()).replace(/\s+/g, " ").trim(),
      "On austere cloud 7",
    );
    assert.match(await list.locator(".hint").innerText(), /Not on this computer.*ana@example\.com/);
    const cloudRows = list.locator("li.cloud-only");
    assert.equal(await cloudRows.count(), 7);
    assert.equal(await pageRows(page).count(), localRows, "the local list has no cloud row");
    assert.match(await cloudRows.nth(0).locator(".when").innerText(), /in 2 days/);
    assert.ok(
      await cloudRows
        .nth(0)
        .locator(".when")
        .evaluate((el) => el.classList.contains("soon")),
      "an expiry within 3 days is marked",
    );
    assert.match(await cloudRows.nth(1).innerText(), /Public/);
    assert.match(await cloudRows.nth(1).locator(".when").innerText(), /never/);
    assert.match(await cloudRows.nth(3).locator(".when").innerText(), /in 13 days/);
    // The header names the last cell, over it: an expiry is not an Updated time.
    const label = list.locator(".grp-h .c-exp");
    assert.equal((await label.innerText()).trim(), "Expires");
    const rightOf = async (l: typeof label): Promise<number> => {
      const box = (await l.boundingBox())!;
      return Math.round(box.x + box.width);
    };
    assert.ok(
      Math.abs((await rightOf(label)) - (await rightOf(cloudRows.nth(3).locator(".when")))) <= 1,
      "the label ends where the cells end",
    );
    // A title longer than its row is cut, and nothing scrolls sideways.
    const fits = (p: Page): Promise<boolean> =>
      p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    assert.ok(await fits(page), "no sideways scroll");
    assert.ok(
      await cloudRows
        .nth(6)
        .locator(".row-title")
        .evaluate((el) => el.scrollWidth > el.clientWidth),
      "the long title is cut with an ellipsis",
    );
    // A phone has no headers: each cell says what its date is, and the long title still fits the screen.
    const phone = await ownerTab(390);
    try {
      await phone.page.route("**/hub/api/cloud/pages", (r) => r.fulfill({ json: now }));
      await phone.page.goto(`http://127.0.0.1:${port}/?view=pages`);
      const phoneRows = phone.page.locator(".cloud-group li.cloud-only");
      await phoneRows.nth(6).waitFor();
      assert.ok(await fits(phone.page), "no sideways scroll on a phone");
      assert.equal(
        (await phoneRows.nth(3).locator(".when").innerText()).replace(/\s+/g, " ").trim(),
        "Expires in 13 days",
      );
      assert.equal((await phoneRows.nth(1).locator(".when").innerText()).trim(), "Does not expire");
      assert.equal(await phone.page.locator(".cloud-group .grp-h .c-exp").isVisible(), false);
      assert.deepEqual(phone.problems, []);
    } finally {
      await phone.context.close();
    }
    // Hover keeps the expiry: the row has no ⋯ to take its place.
    await cloudRows.nth(3).hover();
    assert.ok(await cloudRows.nth(3).locator(".when").isVisible());
    assert.equal(await cloudRows.nth(3).locator(".row-menu-btn").count(), 0);
    assert.ok(
      await page.evaluate(
        () =>
          document.querySelector(".cloud-group")!.getBoundingClientRect().top >=
          document.querySelector('ul[aria-label="Pages"]')!.getBoundingClientRect().bottom,
      ),
      "under the local pages",
    );

    // A link out, never a frame: a new tab, with no way back to this one.
    for (const a of await cloudRows.locator(".row-title").all()) {
      assert.equal(await a.getAttribute("target"), "_blank");
      assert.match((await a.getAttribute("rel")) ?? "", /noopener/);
      assert.match((await a.getAttribute("href")) ?? "", /^https:\/\/cloud\.example\/p\/\d{22}$/);
    }

    // A click opens the service in a new tab; the hub stays where it is and frames nothing of it.
    const hubUrl = page.url();
    const [tab] = await Promise.all([
      context.waitForEvent("page"),
      cloudRows.nth(3).locator(".row-title").click(),
    ]);
    await tab.waitForLoadState();
    assert.equal(tab.url(), `${CLOUD}/p/${"4".repeat(22)}`);
    assert.equal(await tab.evaluate(() => window.opener), null);
    await tab.close();
    assert.equal(page.url(), hubUrl);
    assert.equal(await page.locator(`iframe[src^="${CLOUD}"]`).count(), 0);
    // The archived pages, and one project's, are local lists: no cloud group under them.
    await page.getByRole("tab", { name: /Archived/ }).click();
    await list.waitFor({ state: "detached" });
    await page.getByRole("tab", { name: /Open/ }).click();
    await list.waitFor();
    await pickProject(page, "shop");
    await list.waitFor({ state: "detached" });
    await pickProject(page, "All projects");
    await list.waitFor();

    // The service did not answer: one plain line, and no row.
    now = answer("unreachable");
    await readAgain();
    await list.getByText("Could not reach austere cloud.").waitFor();
    assert.equal(await cloudRows.count(), 0);
    assert.equal(await list.locator("h2 .n").count(), 0, "no count of what is not known");
    assert.equal(await pageRows(page).count(), localRows, "the local list is as it was");

    // Signed out, or switched off: no group at all. Signed in with nothing but local pages: none either.
    for (const state of ["signed_out", "off", "ok"] as const) {
      now = answer(state);
      await readAgain();
      await list.waitFor({ state: "detached" });
      now = answer("ok", [cloudPage(1)]);
      await readAgain();
      await list.waitFor();
    }

    // The hub's own lists do not wait for the answer.
    await page.unroute("**/hub/api/cloud/pages");
    let release = (): void => {};
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/hub/api/cloud/pages", async (r) => {
      await held;
      await r.fulfill({ json: answer("ok", [cloudPage(8)]) });
    });
    await page.reload();
    await pageRows(page).first().waitFor();
    assert.equal(await list.count(), 0, "not drawn yet");
    release();
    await list.getByText("Cloud page 8").waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

/** What the fake `Notification` of the watch tests records (see `watching`). */
interface Raised {
  title: string;
  tag: string;
  body: string;
}
type WatchWindow = Window & {
  __raised: (Raised & { onclick: (() => void) | null })[];
  /** How often the page asked the browser for its permission. */
  __asked: number;
  /** What the page put on the app's icon: a count, or 0 when it cleared it. */
  __badges: number[];
  __sameDocument?: boolean;
};

/**
 * Before a tab's first document: the pulse every 150 ms (or `pulse` ms) instead of every 5 s, and a browser whose
 * notifications and app badge are recorded instead of shown. `stream: "down"` gives the tab an events stream that
 * ends at once and is not retried within the test, so the app asks the pulse, which the test can answer itself. `permission` is what the browser starts with, `answer`
 * what it says when asked, `on` whether the owner had switched notifications on in this browser. `run`, when given,
 * is the server run the document says it came from.
 */
function watching(
  context: BrowserContext,
  opts: {
    permission: string;
    answer: string;
    on: boolean;
    pulse?: number;
    run?: string;
    stream?: "down";
  },
): Promise<unknown> {
  const down =
    opts.stream &&
    context.route("**/hub/api/events", (route) =>
      route.fulfill({ contentType: "text/event-stream", body: "retry: 600000\n\n" }),
    );
  const scripted = context.addInitScript(({ permission, answer, on, pulse, run }) => {
    // The server writes the boot object: this keeps all of it but the interval (and the run, when given).
    let boot: object | undefined;
    Object.defineProperty(window, "__AUSTERE_HUB__", {
      configurable: true,
      get: () => boot,
      set: (v: object) => {
        boot = { ...v, pulse: pulse ?? 150, ...(run === undefined ? {} : { run }) };
      },
    });
    const w = window as unknown as WatchWindow;
    w.__raised = [];
    w.__asked = 0;
    w.__badges = [];
    class FakeNotification {
      static permission = permission;
      static requestPermission(): Promise<string> {
        w.__asked++;
        FakeNotification.permission = answer;
        return Promise.resolve(answer);
      }
      title: string;
      tag: string;
      body: string;
      onclick: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor(title: string, options: { tag?: string; body?: string } = {}) {
        this.title = title;
        this.tag = options.tag ?? "";
        this.body = options.body ?? "";
        w.__raised.push(this);
      }
      close(): void {}
    }
    Object.defineProperty(window, "Notification", { configurable: true, value: FakeNotification });
    Object.defineProperty(Navigator.prototype, "setAppBadge", {
      configurable: true,
      value: (n?: number): Promise<void> => {
        w.__badges.push(n ?? -1);
        return Promise.resolve();
      },
    });
    Object.defineProperty(Navigator.prototype, "clearAppBadge", {
      configurable: true,
      value: (): Promise<void> => {
        w.__badges.push(0);
        return Promise.resolve();
      },
    });
    try {
      if (on) localStorage.setItem("austere:hub:notify", "true");
    } catch {
      // a document without storage (about:blank, the sandboxed frame)
    }
  }, opts);
  return Promise.all([down, scripted]);
}

/** Pages of their own for a watch test, each with a teammate whose notes wait for the owner: a note makes its page need them. */
async function watched(
  names: string[],
): Promise<{ ids: Record<string, string>; heldNote(name: string, text: string): Promise<void> }> {
  const made: Record<string, { id: string; cookie: string }> = {};
  for (const name of names) {
    const file = writePage(
      path.join(MAIN, "docs", `watch-${name}.html`),
      `Watch ${name.toUpperCase()}`,
      "watched",
    );
    const id = await open(file);
    const link = await call<{ link: string }>("POST", "/api/share", {
      file,
      name: "Wren",
      auto: false,
    });
    assert.equal(link.status, 200, JSON.stringify(link.data));
    made[name] = { id, cookie: await claimLink(port, link.data.link) };
  }
  return {
    ids: Object.fromEntries(Object.entries(made).map(([name, m]) => [name, m.id])),
    heldNote: async (name, text) => {
      const r = await call(
        "POST",
        `/s/${made[name].id}/send`,
        { items: [{ kind: "message", text }] },
        { cookie: made[name].cookie, origin: `http://127.0.0.1:${port}` },
      );
      assert.equal(r.status, 200, JSON.stringify(r.data));
    },
  };
}

/**
 * Wait until `done()` holds, looking every 20 ms; fail after `ms`, so a stalled count ends the test. `what` says what was
 * awaited, read when the wait fails so its counts are the last ones.
 */
async function until(
  page: Page,
  done: () => boolean,
  ms: number,
  what: () => string,
): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what()}`);
    await page.waitForTimeout(20);
  }
}

const raisedIn = (page: Page): Promise<Raised[]> =>
  page.evaluate(() =>
    (window as unknown as WatchWindow).__raised.map(({ title, tag, body }) => ({
      title,
      tag,
      body,
    })),
  );
/** The count the tab's title starts with; 0 when it has none. */
const countIn = async (page: Page): Promise<number> =>
  Number(/^\((\d+)\) /.exec(await page.title())?.[1] ?? 0);
const waitForCount = (page: Page, n: number): Promise<unknown> =>
  page.waitForFunction((want) => document.title.startsWith(`(${want}) `), n);
const showTab = (page: Page, state: "hidden" | "visible"): Promise<void> =>
  page.evaluate((value) => {
    Object.defineProperty(document, "visibilityState", { value, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);

test("the hub follows changes while its tab is hidden: the list and the title's count move, and a notification is raised only for a need that is new, never on the first load, for the page on screen or after the owner's own change", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { ids: made, heldNote } = await watched(["a", "b", "c", "d", "e", "h"]);
  // Page A needs the owner before the hub is opened.
  await heldNote("a", "before the tab opened");
  // So does page E, twice over: the agent changed it since the owner looked, and a note is held.
  assert.equal((await call("POST", `/s/${made.e}/viewed`, { rev: 1 }, asOwner())).status, 200);
  cli(["patch", path.join(MAIN, "docs", "watch-e.html")], 'detail = TextContent("changed")\n');
  await heldNote("e", "held beside the change");

  const { page, context, problems } = await ownerTab(1280, (context) =>
    watching(context, { permission: "granted", answer: "granted", on: true }),
  );
  const raised = (): Promise<Raised[]> => raisedIn(page);
  const pulses: string[] = [];
  const reads: string[] = [];
  page.on("request", (r) => {
    const route = new URL(r.url()).pathname;
    if (route === "/hub/api/pulse") pulses.push(route);
    else if (route === "/hub/api/sidebar") reads.push(route);
  });
  /** A read of the lists that began after `from` has landed. */
  const readSince = async (from: number): Promise<void> => {
    while (reads.length <= from) await page.waitForTimeout(50);
    await page.waitForTimeout(300);
  };
  try {
    // The first load: pages A and E already need the owner. The count says so; no notification does.
    await group(page, "Needs you").locator(".row-title", { hasText: "Watch A" }).waitFor();
    const base = await countIn(page);
    assert.ok(base >= 2, `the title counts the pages that need the owner: ${await page.title()}`);
    assert.match(await page.title(), /^\(\d+\) Inbox · austere-axi hub$/);
    assert.equal(
      Number.parseInt(await barLink(page, "inbox").locator(".tb-count").innerText(), 10),
      base,
      "the same number as on the Inbox tab",
    );
    assert.equal(
      await group(page, "Needs you").locator(".row").count(),
      base,
      "and as many as the inbox lists under Needs you, a page with no project among them",
    );
    assert.equal(
      (await page.evaluate(() => (window as unknown as WatchWindow).__badges)).at(-1),
      base,
      "on the app's icon too, where the browser has one",
    );

    // The tab goes to the background. Nothing changes: it asks the pulse, and reads no list.
    await page.evaluate(() => {
      (window as unknown as WatchWindow).__sameDocument = true;
    });
    await showTab(page, "hidden");
    // Reads still on their way from the load land first.
    for (let seen = -1; seen !== reads.length; await page.waitForTimeout(500)) seen = reads.length;
    pulses.length = 0;
    reads.length = 0;
    while (pulses.length < 4) await page.waitForTimeout(50);
    assert.deepEqual(reads, [], "nothing changed: the lists are not read again");
    assert.deepEqual(await raised(), [], "no notification on the first load");

    // A note arrives on page B while the tab is hidden: the list and the count follow, and one notification is raised.
    await heldNote("b", "while the tab was hidden");
    await group(page, "Needs you").locator(".row-title", { hasText: "Watch B" }).waitFor();
    await waitForCount(page, base + 1);
    assert.equal(await page.evaluate(() => document.visibilityState), "hidden");
    const [told, ...more] = await raised();
    assert.deepEqual(more, [], "one notification");
    assert.deepEqual(
      [told.title, told.body],
      ["Watch B", "A note is held for you to release."],
      "it names the page and says why",
    );
    assert.match(told.tag, /^austere-hub:[a-f0-9]{12}$/, "one per page: a newer one replaces it");
    assert.equal(
      (await page.evaluate(() => (window as unknown as WatchWindow).__badges)).at(-1),
      base + 1,
    );

    // In another tab the owner looks at page E's new revision. Its held note, there all along, is no news.
    let from = reads.length;
    assert.equal((await call("POST", `/s/${made.e}/viewed`, { rev: 2 }, asOwner())).status, 200);
    await readSince(from);
    assert.equal(await countIn(page), base + 1, "page E still needs the owner, for its note");
    assert.equal(
      (await raised()).length,
      1,
      "a need that went away makes no news of the one that stays",
    );

    // The owner glances at the tab while the server cannot be reached: that read fails. What arrives afterwards, with
    // the tab in the background again, is still news.
    await page.route("**/hub/api/**", (route) => route.abort());
    const failedRead = page.waitForEvent("requestfailed", {
      predicate: (r) => new URL(r.url()).pathname === "/hub/api/sidebar",
    });
    await showTab(page, "visible");
    await failedRead;
    await showTab(page, "hidden");
    await page.unroute("**/hub/api/**");
    await heldNote("d", "after a read that failed");
    await page.waitForFunction(() => (window as unknown as WatchWindow).__raised.length === 2);
    assert.equal((await raised())[1].title, "Watch D");
    await waitForCount(page, base + 2);

    // A read the pulse asked for fails once, and nothing changes after it: the next answers of the pulse have the lists
    // read again, so the news is late, not lost.
    await page.route("**/hub/api/sidebar", (route) => route.abort());
    const failedOnce = page.waitForEvent("requestfailed", {
      predicate: (r) => new URL(r.url()).pathname === "/hub/api/sidebar",
    });
    await heldNote("h", "while a read of the lists failed");
    await failedOnce;
    await page.unroute("**/hub/api/sidebar");
    await page.waitForFunction(() => (window as unknown as WatchWindow).__raised.length === 3);
    assert.equal((await raised())[2].title, "Watch H");
    await waitForCount(page, base + 3);
    // The browser logs the requests it was told to fail: expected, not a page error.
    problems.splice(
      0,
      problems.length,
      ...problems.filter((p) => !p.includes("Failed to load resource")),
    );

    // A click on the first notification opens its page in the app: no new document.
    await page.evaluate(() => (window as unknown as WatchWindow).__raised[0].onclick?.());
    await page.waitForURL(`**/s/${made.b}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    assert.equal(
      await page.evaluate(() => (window as unknown as WatchWindow).__sameDocument),
      true,
      "opened inside the app",
    );

    // The owner is back and looks at page C: a note on it moves the count, with no notification.
    await showTab(page, "visible");
    await page.keyboard.press("Control+k");
    await page.getByRole("dialog", { name: "Go to page" }).getByRole("combobox").fill("Watch C");
    // The page itself comes first; its parts match the words too.
    await page.locator('[cmdk-item][data-value^="page:"]', { hasText: "Watch C" }).waitFor();
    await page.keyboard.press("Enter");
    await page.waitForURL(`**/s/${made.c}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await heldNote("c", "while the owner looked at the page");
    await waitForCount(page, base + 4);
    assert.match(await page.title(), /^\(\d+\) Watch C · austere$/, "a page's title counts too");
    assert.equal((await raised()).length, 3, "none for the page on screen");

    // The owner's own change: archiving page A and undoing it brings it back to Needs you, with no notification, also
    // after the pulse has seen the writes.
    await barLink(page, "inbox").click();
    await page.waitForURL(/view=inbox/);
    const rowA = group(page, "Needs you").locator(".row", { hasText: "Watch A" });
    await rowA.hover();
    await rowA.getByRole("button", { name: "Archive Watch A" }).click();
    await group(page, "Needs you")
      .locator(".row-title", { hasText: "Watch A" })
      .waitFor({ state: "detached" });
    await waitForCount(page, base + 3);
    from = reads.length;
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" }).click();
    await group(page, "Needs you").locator(".row-title", { hasText: "Watch A" }).waitFor();
    await waitForCount(page, base + 4);
    await readSince(from);
    // Several of the server's checks of its stream, for a pulse the writes may have moved. The tab is on screen with
    // the stream up, so it asks no more; without one it would ask every 150 ms.
    const asks = pulses.length;
    await page.waitForTimeout(1000);
    assert.equal(pulses.length, asks, "no ask while the stream is up");
    assert.equal((await raised()).length, 3, "none for what the owner did themselves");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("a read of the lists that worked gives the next failure all its tries, even after one that used them up", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { heldNote } = await watched(["r1", "r2", "r3"]);
  await heldNote("r1", "before the tab opened");
  // The pulse says what the test says, every 40 ms, and waits while it is held. The read of the lists fails on demand.
  let tickNow = "t.1";
  let held: Promise<void> | null = null;
  let asksHeld = 0;
  let answers = 0;
  let failing = false;
  let failed = 0;
  const { page, context, problems } = await ownerTab(1280, async (context) => {
    // The document names the run the fake pulse answers with: its first answer is no restart.
    await watching(context, {
      permission: "granted",
      answer: "granted",
      on: false,
      pulse: 40,
      run: "t",
      stream: "down",
    });
    await context.route("**/hub/api/pulse", async (route) => {
      if (held) asksHeld++;
      await held;
      await route.fulfill({ json: { tick: tickNow, run: "t" } });
      answers++;
    });
    await context.route("**/hub/api/sidebar", (route) => {
      if (!failing) return route.continue();
      failed++;
      return route.abort();
    });
  });
  let release = (): void => {};
  try {
    await group(page, "Needs you").locator(".row-title", { hasText: "Watch R1" }).waitFor();
    // The inbox and the lists are read apart: the count is the lists'.
    await page.waitForFunction(() => /^\(\d+\) /.test(document.title));
    const base = await countIn(page);
    assert.ok(base >= 1, await page.title());

    // A change whose read fails, and every try after it fails too: six, at the 1st, 3rd, 7th, 15th, 31st and 63rd
    // answer. Then no more, however long the pulse keeps answering: each try is use.
    failing = true;
    tickNow = "t.2";
    await until(
      page,
      () => failed >= 7,
      60_000,
      () => `seven failed reads (${failed} so far)`,
    );
    const since = answers;
    await until(
      page,
      () => answers >= since + 70,
      60_000,
      () => `70 more answers of the pulse (${answers - since} so far)`,
    );
    assert.equal(failed, 7, "the change's read and six tries, no more");

    // While the pulse waits for its answer, the owner comes back to the tab and that read works: the failure is over.
    held = new Promise<void>((r) => (release = r));
    await until(
      page,
      () => asksHeld > 0,
      10_000,
      () => "an ask of the pulse to wait",
    );
    failing = false;
    await heldNote("r2", "read by the owner's look");
    await showTab(page, "visible");
    await waitForCount(page, base + 1);
    // The owner's next read fails, still before the pulse answers again: a failure of its own.
    failing = true;
    const failedAgain = page.waitForEvent("requestfailed", {
      predicate: (r) => new URL(r.url()).pathname === "/hub/api/sidebar",
    });
    await showTab(page, "visible");
    await failedAgain;
    // The page takes the failure in when the browser reports it; this is time to spare for a slow machine. (An answer
    // let through before it would see the read that worked, and would prove nothing.)
    await page.waitForTimeout(1000);
    failing = false;
    await heldNote("r3", "while the pulse waited");

    // The pulse answers, with nothing new. This failure has all its tries: the lists are read at once, not left as
    // they were because the one before used its tries up.
    release();
    await page.waitForFunction((want) => document.title.startsWith(`(${want}) `), base + 2, {
      timeout: 5000,
    });
    // The browser logs the requests the test aborted (net::ERR_FAILED): expected, not a page error.
    assert.deepEqual(
      problems.filter((p) => !p.includes("Failed to load resource: net::ERR_FAILED")),
      [],
    );
  } finally {
    release();
    await context.close();
  }
});

test("a restart before the pulse's first answer is still a restart: Settings and the lists are read again, once", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { heldNote } = await watched(["s1"]);
  await heldNote("s1", "so that the title has a count");
  // The document says it came from another run of the server: it restarted before the pulse first answered. That
  // answer waits until what the document shows has been read, as it would have been from the server that went away.
  let release = (): void => {};
  const gate = new Promise<void>((r) => (release = r));
  const { page, context, problems } = await ownerTab(1280, async (context) => {
    await watching(context, {
      permission: "granted",
      answer: "granted",
      on: false,
      run: "an-earlier-run",
      stream: "down",
    });
    await context.route("**/hub/api/pulse", async (route) => {
      await gate;
      // An ask of a document the test has left is gone: nothing to answer.
      await route.continue().catch(() => {});
    });
  });
  try {
    const reads = { settings: 0, sidebar: 0 };
    page.on("request", (r) => {
      const route = new URL(r.url()).pathname;
      if (route === "/hub/api/settings") reads.settings++;
      else if (route === "/hub/api/sidebar") reads.sidebar++;
    });
    await page.goto(`http://127.0.0.1:${port}/?view=settings`);
    // Settings is drawn from its read, and the lists have landed (the title counts the pages that need the owner).
    await page.locator("#set-notify").waitFor();
    await page.waitForFunction(() => /^\(\d+\) /.test(document.title));
    const before = { ...reads };

    // The first answer names this server's run: Settings and the lists are read again, once each.
    release();
    await until(
      page,
      () => reads.settings > before.settings && reads.sidebar > before.sidebar,
      10_000,
      () =>
        `reads after the first answer: ${JSON.stringify(reads)}, from ${JSON.stringify(before)}`,
    );
    await page.waitForTimeout(1000);
    assert.deepEqual(
      reads,
      { settings: before.settings + 1, sidebar: before.sidebar + 1 },
      "one read each, and none at the answers after it",
    );
    assert.deepEqual(problems, []);
  } finally {
    release();
    await context.close();
  }
});

test("Settings → Notifications: off until the owner switches it on, the browser is asked only from that click, and a no leaves it blocked; Settings follows a restart, not a change", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { heldNote } = await watched(["f", "g"]);
  const state = (page: Page): Promise<{ asked: number; kept: string | null }> =>
    page.evaluate(() => ({
      asked: (window as unknown as WatchWindow).__asked,
      kept: localStorage.getItem("austere:hub:notify"),
    }));
  // A browser that was never asked. The restart below is one the test makes the pulse tell of.
  const { page, context, problems } = await ownerTab(1280, (context) =>
    watching(context, { permission: "default", answer: "granted", on: false, stream: "down" }),
  );
  try {
    await page.goto(`http://127.0.0.1:${port}/?view=settings`);
    const toggle = page.locator("#set-notify");
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"), "false", "off by default");
    assert.match(await page.locator("#set-notify-state").innerText(), /^Off\. When on, /);
    assert.match(await page.title(), /Settings · austere-axi hub$/);
    const base = await countIn(page);
    const settingsReads: string[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/hub/api/settings") settingsReads.push(r.url());
    });

    // Off: a page that starts to need the owner moves the count and raises nothing, and the browser is not asked.
    await heldNote("f", "while notifications were off");
    await waitForCount(page, base + 1);
    assert.deepEqual(await raisedIn(page), []);
    assert.deepEqual(
      settingsReads,
      [],
      "a change elsewhere does not read Settings again under the owner's hands",
    );
    assert.deepEqual(await state(page), { asked: 0, kept: null }, "no question before the click");

    // The click asks the browser, once. Allowed: the switch is on, and this browser keeps it.
    await toggle.click();
    await page.locator("[data-sonner-toast]", { hasText: "Notifications are on" }).waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    assert.match(await page.locator("#set-notify-state").innerText(), /^On: /);
    assert.deepEqual(await state(page), { asked: 1, kept: "true" });
    await heldNote("g", "after the switch went on");
    await page.waitForFunction(() => (window as unknown as WatchWindow).__raised.length === 1);
    assert.equal((await raisedIn(page))[0].title, "Watch G");

    // Off again: kept, with no question.
    await toggle.click();
    await page.locator("[data-sonner-toast]", { hasText: "Notifications are off" }).waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    assert.deepEqual(await state(page), { asked: 1, kept: "false" });

    // The server restarts (the pulse names another run): Settings is read again, since its version and the service's
    // line are another server's now.
    assert.deepEqual(settingsReads, [], "still none before the restart");
    const reread = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/hub/api/settings" && r.ok(),
    );
    await page.route("**/hub/api/pulse", (route) =>
      route.fulfill({ json: { tick: "another-run.1", run: "another-run" } }),
    );
    await reread;
    await page.waitForTimeout(600);
    assert.equal(settingsReads.length, 1, "one read for the restart, not one at every answer");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }

  // A browser that says no: the switch stays off, says the browser blocks it, and cannot be switched.
  const refusing = await ownerTab(1280, (context) =>
    watching(context, { permission: "default", answer: "denied", on: false }),
  );
  try {
    await refusing.page.goto(`http://127.0.0.1:${port}/?view=settings`);
    const toggle = refusing.page.locator("#set-notify");
    await toggle.click();
    await refusing.page.locator("#set-notify-state", { hasText: "Blocked: " }).waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    assert.equal(await toggle.isDisabled(), true);
    assert.deepEqual(await state(refusing.page), { asked: 1, kept: "false" });
    assert.deepEqual(refusing.problems, []);
  } finally {
    await refusing.context.close();
  }
});

// The task's intent: a failed read of the lists keeps its tries while the stream, which says nothing between changes,
// is up.
test("while the events stream is up, a read of the lists that failed is tried again with nothing new to hear", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { heldNote } = await watched(["su0", "su"]);
  // So that the title has a count, which the lists' read draws.
  await heldNote("su0", "before the tab opened");
  const { page, context, problems } = await ownerTab(1280, (context) =>
    watching(context, { permission: "granted", answer: "granted", on: false }),
  );
  let asks = 0;
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/hub/api/pulse") asks++;
  });
  try {
    await page.waitForFunction(() => /^\(\d+\) /.test(document.title));
    // What the load's own reads write has been heard.
    await page.waitForTimeout(1000);
    const base = await countIn(page);
    const asked = asks;
    await page.route("**/hub/api/sidebar", (route) => route.abort());
    const failed = page.waitForEvent("requestfailed", {
      predicate: (r) => new URL(r.url()).pathname === "/hub/api/sidebar",
    });
    await heldNote("su", "while the stream was up");
    await failed;
    // Every pulse the note's writes move has been heard by now, and its read has failed.
    await page.waitForTimeout(1000);
    assert.equal(await countIn(page), base, "no read of the lists has worked yet");
    await page.unroute("**/hub/api/sidebar");
    await waitForCount(page, base + 1);
    assert.equal(asks, asked, "the stream was up: the app asked no pulse");
    assert.deepEqual(
      problems.filter((p) => !p.includes("Failed to load resource: net::ERR_FAILED")),
      [],
    );
  } finally {
    await context.close();
  }
});

// The task's intent: the hub on screen holds the server's stream; a hidden tab or a review page holds none, since a
// browser has six connections to one address and each review page's tab already holds one.
test("the hub holds its events stream only while it is on screen, and reads what it missed when it is again", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { ids: made, heldNote } = await watched(["ev", "away"]);
  await heldNote("ev", "before the tab opened");
  type Streams = Window & { __streams: EventSource[] };
  const { page, context, problems } = await ownerTab(1280, (context) =>
    context.addInitScript(() => {
      const w = window as unknown as Streams;
      w.__streams = [];
      window.EventSource = class extends EventSource {
        constructor(url: string | URL, options?: EventSourceInit) {
          super(url, options);
          if (String(url) === "/hub/api/events") w.__streams.push(this);
        }
      };
    }),
  );
  const open = (): Promise<number> =>
    page.evaluate(
      () =>
        (window as unknown as Streams).__streams.filter((s) => s.readyState !== EventSource.CLOSED)
          .length,
    );
  const streams = (want: number): Promise<unknown> =>
    page.waitForFunction(
      (n) =>
        (window as unknown as Streams).__streams.filter((s) => s.readyState !== EventSource.CLOSED)
          .length === n,
      want,
      { timeout: 5000 },
    );
  try {
    await group(page, "Needs you").locator(".row-title", { hasText: "Watch EV" }).waitFor();
    await streams(1);
    await showTab(page, "hidden");
    assert.equal(await open(), 0, "a hidden tab holds no stream");
    // Sooner than the tab's first ask, 5 seconds after it hid: showing it is what reads.
    await heldNote("away", "while the tab was hidden");
    await showTab(page, "visible");
    await group(page, "Needs you")
      .locator(".row-title", { hasText: "Watch AWAY" })
      .waitFor({ timeout: 3000 });
    assert.equal(await open(), 1);
    // A review page in the same app: its own stream is its one connection.
    await group(page, "Needs you").locator(".row-title", { hasText: "Watch EV" }).click();
    await page.waitForURL(`**/s/${made.ev}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await streams(0);
    await barLink(page, "inbox").click();
    await page.waitForURL(/view=inbox/);
    await streams(1);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("an open hub tab lets the server idle out, says nothing while it is gone, and reads its lists again once it is back", async (t) => {
  if (skipReason) return t.skip(skipReason);
  // A server of its own: it idles out after 1.5 s without use, and its tabs ask the pulse every 200 ms.
  const state = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-idle-state-")));
  const idlePort = await freePort();
  const key = ownerKey(state);
  const start = (extra: Record<string, string>): ChildProcess =>
    spawn(process.execPath, [CLI, "server", "--port", String(idlePort)], {
      env: {
        ...env,
        AUSTERE_AXI_STATE_DIR: state,
        AUSTERE_AXI_PORT: String(idlePort),
        AUSTERE_AXI_PULSE_MS: "200",
        ...extra,
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
  const asCli = async <T>(route: string, body: unknown): Promise<T> => {
    const r = await fetch(`http://127.0.0.1:${idlePort}${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-austere-key": key },
      body: JSON.stringify(body),
    });
    assert.equal(r.status, 200, route);
    return (await r.json()) as T;
  };
  // An agent is attached somewhere until the tab has drawn its lists, so a slow machine cannot let the server idle
  // out before that (a health probe is not use). Then the test detaches it, and only requests keep the server up.
  const db = await openDatabase(path.join(state, "hub.db"));
  db.exec("INSERT INTO attach_settings (scope, scope_id, state) VALUES ('page', 'p1', 'on')");
  let child = start({ AUSTERE_AXI_IDLE_TIMEOUT_MS: "1500" });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    await waitForHealth(idlePort, child);
    await asCli("/api/open", {
      file: writePage(path.join(WORK, "idle", "first.html"), "First page", "before"),
    });
    const page = await context.newPage();
    const failed: string[] = [];
    page.on("pageerror", (e) => failed.push(`pageerror: ${e.message}`));
    const { code } = await asCli<{ code: string }>("/api/login", {});
    await page.goto(`http://127.0.0.1:${idlePort}/?view=inbox&login=${code}`);
    await page.locator(".row-title", { hasText: "First page" }).waitFor();

    // The tab stays open, holding the server's stream; with no work left, the server stops all the same.
    const asked: number[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/hub/api/pulse") asked.push(Date.now());
    });
    const exited = new Promise((r) => child.once("exit", r));
    db.exec("UPDATE attach_settings SET state = 'off'");
    await Promise.race([exited, new Promise((r) => setTimeout(r, 30_000))]);
    assert.notEqual(child.exitCode, null, "the server did not idle out while a hub tab was open");
    // With the server gone the tab keeps its lists, shows no error, and asks the pulse less and less often.
    asked.length = 0;
    await page.waitForTimeout(4000);
    assert.ok(asked.length >= 1 && asked.length <= 8, `backing off: ${asked.length} asks in 4 s`);
    assert.equal(await page.locator(".row-title", { hasText: "First page" }).count(), 1);
    assert.equal(await page.getByRole("alert").count(), 0, "no error while the server is stopped");

    // The server is back, with a page the tab has not seen: the next ask finds another tick, and the list follows.
    const streamBack = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/hub/api/events" && r.ok(),
      { timeout: 30_000 },
    );
    child = start({ AUSTERE_AXI_PERSIST: "1" });
    await waitForHealth(idlePort, child);
    await asCli("/api/open", {
      file: writePage(path.join(WORK, "idle", "second.html"), "Second page", "after"),
    });
    await page.locator(".row-title", { hasText: "Second page" }).waitFor({ timeout: 20_000 });
    // And the tab is back on the stream.
    await streamBack;
    assert.deepEqual(failed, []);
  } finally {
    await context.close();
    db.close();
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((r) => child.once("exit", r));
      child.kill();
      await gone;
    }
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
