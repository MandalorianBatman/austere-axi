// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): the hub shell
// and the owner's way between the hub and review pages, on a seeded state dir. The inbox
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
import type { Browser, BrowserContext, Page } from "playwright-core";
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

/** The breadcrumb's link to the hub, by the name it shows (a phone shows no breadcrumb: the hub is in the drawer). */
const crumbLink = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name });
const group = (page: Page, name: string) =>
  page.locator("section.inbox-group", { has: page.locator("h2", { hasText: name }) });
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
    // The sidebar: the project and its pages.
    assert.equal((await page.locator(".proj-link").innerText()).trim(), "shop");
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

    // Keyboard: a link of the sidebar takes focus, Enter opens its view, focus is visible.
    // Toasts still fading out hold or drop focus (the Undo button leaves with its toast): let them go first.
    await page.locator("[data-sonner-toast]").first().waitFor({ state: "detached" });
    await page.locator(".all-pages a").focus();
    // A key press makes the focus ring a keyboard one.
    await page.keyboard.press("Tab");
    assert.notEqual(
      await page.evaluate(() => (document.activeElement as HTMLElement).dataset.view),
      "pages",
      "Tab moves focus off the link",
    );
    await page.keyboard.press("Shift+Tab");
    assert.equal(
      await page.evaluate(() => (document.activeElement as HTMLElement).dataset.view),
      "pages",
    );
    assert.notEqual(
      await page.evaluate(() => getComputedStyle(document.activeElement as Element).outlineStyle),
      "none",
      "focus is visible",
    );
    await page.keyboard.press("Enter");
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

test("sidebar Inbox: 29px rows with a status icon, the unseen dot, Show N more, and the archive button", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  const rows = page.locator(".inbox-side .inbox-row");
  const icon = (row: ReturnType<Page["locator"]>) => row.locator('[role="img"]').first();
  try {
    // The seeded server: needs-you first, then waiting, then quiet.
    await rows.first().waitFor();
    const titles = (await rows.locator("a > span.truncate").allInnerTexts()).map((x) => x.trim());
    assert.equal(titles[0], "Changed page", "needs you first");
    assert.equal(titles.at(-1), "Quiet page", "quiet last");
    assert.deepEqual([...titles].sort(), [
      "Changed page",
      "Checkout plan",
      "Quiet page",
      "Waiting page",
    ]);
    const changed = rows.filter({ hasText: "Changed page" });
    assert.equal(await icon(changed).getAttribute("aria-label"), "Changed since you looked");
    assert.equal(await changed.locator(".unseen").count(), 1, "a version the owner has not opened");
    const quiet = rows.filter({ hasText: "Quiet page" });
    assert.equal(await icon(quiet).getAttribute("aria-label"), "Nothing for you to do");
    assert.equal(await quiet.locator(".unseen").count(), 0);
    assert.equal(
      await page.locator(".inbox-side .show-more").count(),
      0,
      "everything fits: no Show N more",
    );
    const boxes = await Promise.all(
      (await rows.all()).map(async (r) => (await r.boundingBox())?.y ?? 0),
    );
    for (let i = 1; i < boxes.length; i++)
      assert.ok(Math.abs(boxes[i] - boxes[i - 1] - 29) < 0.6, `rows sit 29px apart: ${boxes}`);
    assert.equal(
      Math.round((await icon(changed).boundingBox())?.width ?? 0),
      16,
      "a 16px status icon",
    );

    // Fourteen pages, ten rows: every icon state, then the links.
    const row = (n: number, over: object) => ({
      id: `p${n}`,
      open_id: `p${n}`,
      title: `Row ${n} with a title long enough that it has to be cut short by an ellipsis`,
      rel_path: `docs/p${n}.html`,
      project_id: "x",
      project: "shop",
      activity: Date.now() - n * 3_600_000,
      group: "quiet",
      reason: "quiet",
      failed: false,
      run_active: false,
      unseen_version: false,
      ...over,
    });
    const mocked = [
      row(0, { group: "needs_you", reason: "failed_run", failed: true }),
      row(1, { group: "needs_you", reason: "changed" }),
      row(2, { group: "waiting_on_agent", reason: "listening", run_active: true }),
      row(3, { group: "waiting_on_agent", reason: "nobody" }),
      ...[4, 5, 6, 7, 8, 9].map((n) => row(n, {})),
    ];
    await page.route("**/hub/api/sidebar", (route) =>
      route.fulfill({ json: { inbox: { rows: mocked, total: 14 } } }),
    );
    await page.goto(`http://127.0.0.1:${port}/?view=notes`);
    await rows.nth(9).waitFor();
    assert.equal(await rows.count(), 10);
    assert.deepEqual(
      await Promise.all([0, 1, 2, 3, 4].map((i) => icon(rows.nth(i)).getAttribute("aria-label"))),
      [
        "The last run failed",
        "Changed since you looked",
        "Waiting on the agent: it is listening",
        "Waiting on the agent: nobody is taking the notes",
        "Nothing for you to do",
      ],
    );
    assert.equal(
      await rows.nth(2).locator("svg.animate-spin").count(),
      1,
      "a run: a spinning ring",
    );
    assert.equal(await rows.nth(0).locator("svg.animate-spin").count(), 0);
    const title = rows.first().locator("span.truncate");
    assert.ok(
      await title.evaluate((el) => el.scrollWidth > el.clientWidth),
      "a long title is cut short, on one line",
    );
    assert.equal(await rows.first().locator("time").innerText(), "now");
    assert.equal(await rows.nth(1).locator("time").innerText(), "1h");
    assert.match(await page.locator(".inbox-side").getByText("need you").innerText(), /need you/);
    await shot(page, "hub-sidebar-inbox-1280");

    // With a project selected the links still go to every project: N counts them all.
    await page.goto(`http://127.0.0.1:${port}/?view=notes&project=shop`);
    await rows.nth(9).waitFor();
    await page.locator(".inbox-side .show-more", { hasText: "Show 4 more" }).click();
    await page.locator("h1", { hasText: "Inbox" }).waitFor();
    assert.match(page.url(), /view=inbox/);
    assert.doesNotMatch(page.url(), /project=/);
    await page.goto(`http://127.0.0.1:${port}/?view=notes&project=shop`);
    await page.getByRole("link", { name: "Archived pages" }).click();
    await page.locator("h1", { hasText: "Pages" }).waitFor();
    assert.match(page.url(), /view=pages/);
    assert.match(page.url(), /archived=1/);
    assert.doesNotMatch(page.url(), /project=/);
    problems.splice(0, problems.length, ...problems.filter((p) => !p.includes("Failed to load")));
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

test("sidebar row ⋯ menu: hover swaps the time for it, click and right-click open the same menu, the keyboard works", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: `http://127.0.0.1:${port}`,
  });
  const rows = page.locator(".inbox-side .inbox-row");
  const toast = (text: string) => page.locator("[data-sonner-toast]", { hasText: text });
  const style = (loc: ReturnType<Page["locator"]>, prop: "opacity" | "visibility") =>
    loc.evaluate((el, p) => getComputedStyle(el)[p], prop);
  try {
    const plan = rows.filter({ hasText: "Checkout plan" });
    await plan.waitFor();
    // At rest the time shows; hovering swaps it for the ⋯ button.
    assert.equal(await style(plan.locator(".row-menu-btn"), "opacity"), "0");
    assert.equal(await style(plan.locator("time"), "visibility"), "visible");
    await plan.hover();
    assert.equal(await style(plan.locator(".row-menu-btn"), "opacity"), "1");
    assert.equal(await style(plan.locator("time"), "visibility"), "hidden");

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
    await page.waitForFunction(() => document.activeElement?.matches(".inbox-row .row-menu-btn"));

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

test("review page: ⋯ menu has the page's items in order; a sidebar row there has the same menu, with Undo", async (t) => {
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

    // The sidebar, open on a wide screen, has a row for another page: the same menu. The sidebar is the app's, on the
    // hub and on a page alike: its Undo is in the app's toast (the page's own menu speaks in the page's banner).
    const quiet = page.locator('[data-slot="sidebar"] .inbox-side .inbox-row', {
      hasText: "Quiet page",
    });
    await quiet.click({ button: "right" });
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
    await page.locator(`${OPEN} [data-cmd="archive"]`).click();
    const toast = page.locator("[data-sonner-toast]", { hasText: "Archived “Quiet page”" });
    await toast.waitFor();
    await quiet.waitFor({ state: "detached" });
    await toast.getByRole("button", { name: "Undo" }).click();
    await quiet.waitFor();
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

test("review page: the projects sidebar starts open, marks this page, collapses, stays collapsed, and is shared with the hub", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    await page.goto(`http://127.0.0.1:${port}/s/${ids.plan}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    const side = page.locator('[data-slot="sidebar"]');
    // The bar's toggle is there while the sidebar is folded; open, the sidebar's own header folds it.
    const trigger = page.getByRole("button", {
      name: /Toggle the projects sidebar/,
    });
    const collapse = side.getByRole("button", { name: "Collapse sidebar" });
    // With no saved choice a wide screen starts with the sidebar open, as the hub does.
    await side.locator(".proj-pages").getByRole("link", { name: "Waiting page" }).waitFor();
    assert.equal(await side.getAttribute("data-state"), "expanded");
    assert.equal(await page.evaluate(() => localStorage.getItem("austere:sidebar-open")), null);
    assert.ok(await side.locator(".inbox-side .inbox-row").count(), "the Inbox lists pages");
    assert.equal(
      await side.getByRole("link", { name: "Archived pages" }).getAttribute("href"),
      "/?view=pages&archived=1",
    );
    const tabStops = async (n: number): Promise<{ skip: boolean; inSidebar: boolean }[]> => {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const stops = [];
      for (let i = 0; i < n; i++) {
        await page.keyboard.press("Tab");
        stops.push(
          await page.evaluate(() => ({
            skip: !!document.activeElement?.classList.contains("skip-link"),
            inSidebar: !!document.activeElement?.closest('[data-slot="sidebar-container"]'),
          })),
        );
      }
      return stops;
    };
    let stops = await tabStops(1);
    assert.equal(stops[0].skip, true, "the skip link is the first Tab stop with the sidebar open");
    assert.match(
      await side.locator('.proj-pages a[aria-current="page"]').innerText(),
      /Checkout plan/,
      "this page is marked",
    );
    await shot(page, "review-sidebar-1280");

    // Wide: the sidebar pushes the page, and the artifact frame takes the room back.
    const width = (): Promise<number> =>
      page.locator(".frame").evaluate((f) => f.getBoundingClientRect().width);
    const open = await width();
    assert.equal(await trigger.count(), 0, "one toggle while the sidebar is open: its own");
    await collapse.click();
    await page
      .locator('[data-slot="sidebar"][data-state="collapsed"]')
      .waitFor({ state: "attached" });
    // Focus follows the fold to the bar's toggle, where the page starts.
    await page.waitForFunction(() => document.activeElement?.matches(".bar .side-toggle"));
    const pad = await page.evaluate(
      () =>
        document.querySelector(".bar .side-toggle")!.getBoundingClientRect().left -
        document.querySelector(".app")!.getBoundingClientRect().left,
    );
    assert.ok(pad > 0 && pad <= 9, `the toggle sits 8px into the card (${pad})`);
    await page.waitForFunction(
      (w) => document.querySelector<HTMLElement>(".frame")!.getBoundingClientRect().width > w + 200,
      open,
    );
    assert.equal(await page.evaluate(() => localStorage.getItem("austere:sidebar-open")), "false");
    await shot(page, "review-sidebar-collapsed-1280");

    // The choice holds across a reload, and on the hub.
    await page.reload();
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await page
      .locator('[data-slot="sidebar"][data-state="collapsed"]')
      .waitFor({ state: "attached" });
    // Folded, it is off screen and takes no Tab stop; the skip link is the first stop.
    stops = await tabStops(14);
    assert.equal(stops[0].skip, true, "the skip link is the first Tab stop");
    assert.equal(
      stops.some((s) => s.inSidebar),
      false,
      "no Tab stop in the folded sidebar",
    );
    await page.goto(`http://127.0.0.1:${port}/?view=inbox`);
    await page
      .locator('[data-slot="sidebar"][data-state="collapsed"]')
      .waitFor({ state: "attached" });
    await page.goto(`http://127.0.0.1:${port}/s/${ids.plan}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();

    // Ctrl+B, with the frame focused (the frame hands the key over), opens it again; Ctrl+B on the page closes it.
    await page
      .frameLocator(".frame")
      .locator("body")
      .click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("Control+b");
    await page
      .locator('[data-slot="sidebar"][data-state="expanded"]')
      .waitFor({ state: "attached" });
    await page.keyboard.press("Control+b");
    await page
      .locator('[data-slot="sidebar"][data-state="collapsed"]')
      .waitFor({ state: "attached" });
    await trigger.click();
    await page
      .locator('[data-slot="sidebar"][data-state="expanded"]')
      .waitFor({ state: "attached" });
    // The bar's toggle goes as the sidebar opens: the focus it had goes to the sidebar's fold button, and back.
    await page.waitForFunction(() =>
      document.activeElement?.matches('[data-slot="sidebar-container"] .side-collapse'),
    );
    await page.keyboard.press("Enter");
    await page
      .locator('[data-slot="sidebar"][data-state="collapsed"]')
      .waitFor({ state: "attached" });
    await page.waitForFunction(() => document.activeElement?.matches(".bar .side-toggle"));
    await page.keyboard.press("Control+b");
    await page
      .locator('[data-slot="sidebar"][data-state="expanded"]')
      .waitFor({ state: "attached" });
    await page.waitForFunction(() =>
      document.activeElement?.matches('[data-slot="sidebar-container"] .side-collapse'),
    );
    await page.keyboard.press("Enter");
    await page
      .locator('[data-slot="sidebar"][data-state="collapsed"]')
      .waitFor({ state: "attached" });
    await page.waitForFunction(() => document.activeElement?.matches(".bar .side-toggle"));
    await trigger.press("Enter");
    await page
      .locator('[data-slot="sidebar"][data-state="expanded"]')
      .waitFor({ state: "attached" });
    await page.waitForFunction(() =>
      document.activeElement?.matches('[data-slot="sidebar-container"] .side-collapse'),
    );
    assert.equal(
      await page.evaluate(() => document.cookie.includes("sidebar_state")),
      false,
      "no shadcn cookie",
    );

    // Another page opens from the list.
    await side.locator(".proj-pages").getByRole("link", { name: "Waiting page" }).click();
    await page.waitForURL(`**/s/${ids.waiting}`);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("review page at 1024 px: the sidebar is a sheet over the page, not a column; the hub keeps its column", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab(1024);
  try {
    // Saved open on both pages: the review page still has no room for a column.
    await page.evaluate(() => localStorage.setItem("austere:sidebar-open", "true"));
    await page.reload();
    await page.locator('[data-slot="sidebar-gap"]').waitFor({ state: "attached" });
    await page.goto(`http://127.0.0.1:${port}/s/${ids.plan}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    assert.equal(await page.locator('[data-slot="sidebar-gap"]').count(), 0, "no column");
    const frame = (): Promise<number> =>
      page.locator(".frame").evaluate((f) => f.getBoundingClientRect().width);
    const before = await frame();
    await page.getByRole("button", { name: /Toggle the projects sidebar/ }).click();
    const sheet = page.locator('[data-sidebar="sidebar"][data-mobile="true"]');
    await sheet.locator(".proj-pages").getByRole("link", { name: "Waiting page" }).waitFor();
    assert.equal(await frame(), before, "the page keeps its width under the sheet");
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("review page, phone width: the sidebar is a sheet with a scrim; Escape closes it", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab(390);
  try {
    await page.goto(`http://127.0.0.1:${port}/s/${ids.plan}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    const sheet = page.locator('[data-sidebar="sidebar"][data-mobile="true"]');
    assert.equal(await sheet.count(), 0, "starts closed whatever the saved choice");
    const trigger = page.getByRole("button", { name: /Toggle the projects sidebar/ });
    await trigger.focus();
    await page.keyboard.press("Enter");
    await sheet.waitFor();
    await sheet.locator(".proj-pages").getByRole("link", { name: "Waiting page" }).waitFor();
    assert.equal(await page.locator('[data-slot="sheet-overlay"]').count(), 1, "a scrim");
    await shot(page, "review-sidebar-390");
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    // Keyboard: focus goes back to the trigger the sheet was opened from, not to <body>.
    await page.waitForFunction(() => document.activeElement?.matches('[data-sidebar="trigger"]'));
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
    assert.deepEqual(hubRequests, [], "no sidebar request");
    for (const sel of [
      '[aria-label="Breadcrumb"]',
      '[aria-label^="Worktree copy: "]',
      ".panel-top",
      ".panel-divider",
      ".attach-pill",
      '[aria-label="Go to page (Ctrl K)"]',
      '[data-cmd="goto"]',
      '[data-cmd="next-unanswered"]',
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
    await page.keyboard.press("Control+b");
    assert.equal(await page.getByRole("dialog").count(), 0, "no sidebar sheet either");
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

test("phone width: the sidebar is a drawer; the review header leaves the breadcrumb to it", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab(390);
  try {
    await group(page, "Quiet").waitFor();
    const drawer = page.locator('[data-sidebar="sidebar"][data-mobile="true"]');
    assert.equal(await drawer.count(), 0, "the drawer starts closed");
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
    await page.click(".side-toggle");
    await drawer.waitFor();
    await shot(page, "hub-sidebar-390");
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    assert.ok(overflow <= 0, `no sideways scroll (${overflow}px)`);

    await page.goto(`http://127.0.0.1:${port}/s/${ids.plan}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    // PhoneReview: the menu button, the title, ⋯ and the panel toggle; the hub is in the drawer.
    await page.locator('.bar nav[aria-label="Breadcrumb"] a[href^="/?project="]').waitFor({
      state: "attached",
    });
    assert.equal(
      await page.locator('.bar nav[aria-label="Breadcrumb"]').isVisible(),
      false,
      "no breadcrumb on a phone",
    );
    const bar = await page.evaluate(() =>
      [".bar .side-toggle", ".bar .title", ".bar .menu-btn", ".bar .panel-toggle"].map((s) => {
        const r = document.querySelector(s)!.getBoundingClientRect();
        return { s, x: Math.round(r.x), w: Math.round(r.width) };
      }),
    );
    assert.deepEqual(
      bar.map((b) => b.s),
      [...bar].sort((a, b) => a.x - b.x).map((b) => b.s),
      `in that order: ${JSON.stringify(bar)}`,
    );
    for (const b of [bar[0], bar[2], bar[3]]) assert.equal(b.w, 44, `${b.s} is a 44px target`);
    await page.click(".bar .side-toggle");
    const drawer2 = page.locator('[data-sidebar="sidebar"][data-mobile="true"]');
    await drawer2.waitFor();
    assert.ok(
      await drawer2.locator('a[href^="/?"][href*="project="]').count(),
      "the drawer leads to the hub",
    );
    await page.keyboard.press("Escape");
    await drawer2.waitFor({ state: "detached" });
    await shot(page, "review-header-390");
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
    await page.locator(".all-pages a").click();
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
    await page.getByRole("link", { name: "Pages" }).first().click();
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

test("the review page under the hosted chrome's CSP: ⋯ menu, Share dialog, sidebar and its sheet draw in place, no violation", async (t) => {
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
        // The sidebar, wide: open from the start; it collapses and opens again, the page follows.
        const side = page.locator('[data-slot="sidebar"]');
        const toggle = page.getByRole("button", { name: /Toggle the projects sidebar/ });
        await side.locator(".proj-pages").getByRole("link", { name: "Waiting page" }).waitFor();
        await side.getByRole("button", { name: "Collapse sidebar" }).click();
        await page
          .locator('[data-slot="sidebar"][data-state="collapsed"]')
          .waitFor({ state: "attached" });
        await toggle.click();
        await page
          .locator('[data-slot="sidebar"][data-state="expanded"]')
          .waitFor({ state: "attached" });
        await side.locator(".proj-pages").getByRole("link", { name: "Waiting page" }).waitFor();
      } else {
        // The sidebar, narrow: a sheet at the left edge, full height, over a scrim.
        await page.getByRole("button", { name: /Toggle the projects sidebar/ }).click();
        const sheet = page.locator('[data-sidebar="sidebar"][data-mobile="true"]');
        await sheet.locator(".proj-pages").getByRole("link", { name: "Waiting page" }).waitFor();
        await page.waitForFunction(
          () => document.querySelector('[data-mobile="true"]')!.getBoundingClientRect().x === 0,
        );
        const box = (await sheet.boundingBox())!;
        assert.ok(
          box.x === 0 && box.height >= view.height - 1,
          `the sheet is at the edge: ${JSON.stringify(box)}`,
        );
        await page.keyboard.press("Escape");
        await sheet.waitFor({ state: "detached" });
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

test("phone: Pages does not scroll sideways, the drawer closes after a pick, a dialog returns focus", async (t) => {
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

    // Drawer: open it, pick Notes; the URL moves and the sheet closes.
    await page.click(".side-toggle");
    const drawer = page.locator('[data-sidebar="sidebar"][data-mobile="true"]');
    await drawer.waitFor();
    // The views live in the tab bar on a phone: the drawer's own links are the projects.
    await drawer.locator(".proj-link").click();
    await page.waitForURL(/project=/);
    await drawer.waitFor({ state: "detached" });
    const onToggle = () =>
      page.evaluate(() => document.activeElement?.classList.contains("side-toggle"));
    await page.waitForFunction(() => document.activeElement?.classList.contains("side-toggle"));
    // Esc: focus goes back to the toggle once the sheet is gone.
    await page.click(".side-toggle");
    await drawer.waitFor();
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.classList.contains("side-toggle"));
    // Keyboard pick: focus the "All" link in the drawer, Enter.
    await page.keyboard.press("Enter");
    await drawer.waitFor();
    await drawer.locator(".all-projects").focus();
    await page.keyboard.press("Enter");
    await page.waitForURL((u) => !u.search.includes("project="));
    await drawer.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.classList.contains("side-toggle"));
    assert.ok(await onToggle());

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
    await page.locator(".all-pages a").click();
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

test("a page outside git has no project: inbox and Pages show it bare, the sidebar never lists it, the breadcrumb is just the page", async (t) => {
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

    // The sidebar lists only the git project.
    assert.deepEqual(
      (await page.locator(".proj-link").allInnerTexts()).map((s) => s.trim()),
      ["shop"],
    );

    // Pages: one list, no "No project" group and no project label on the row.
    await page.locator(".all-pages a").click();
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

// The hub redesign's sidebar below the Inbox (RLM-522): Projects, All pages, the footer, folding, the phone's tabs.
// These run last: they add a second project (`big`, 7 pages) to the seeded state.
const BIG = path.join(WORK, "big");
const SECTIONS = "austere:hub:closed-sections";
const CLOSED = "austere:hub:closed-projects";

/** Two people wait for access (the count on Settings), whatever the seeded state says. */
async function twoWaiting(page: Page): Promise<void> {
  await page.route("**/hub/api/people/requests", (route) =>
    route.fulfill({
      json: { waiting: [{ id: "a" }, { id: "b" }], blocked: [], switch: { on: false } },
    }),
  );
}
const proj = (page: Page, name: string) =>
  page.locator(".proj", { has: page.locator(".proj-link", { hasText: new RegExp(`^${name}$`) }) });
const local = (page: Page, key: string) =>
  page
    .evaluate((k) => localStorage.getItem(k), key)
    .then((v) => (v == null ? null : JSON.parse(v)));

test("sidebar Projects: the open-page count, 5 pages then Load more, the fold is remembered, All N projects ends the list", async (t) => {
  if (skipReason) return t.skip(skipReason);
  fs.mkdirSync(path.join(BIG, ".git"), { recursive: true });
  fs.writeFileSync(path.join(BIG, ".git", "HEAD"), "ref: refs/heads/main\n");
  for (let i = 1; i <= 7; i++)
    await open(writePage(path.join(BIG, "docs", `p${i}.html`), `Big page ${i}`, `page ${i}`));
  const { page, context, problems } = await ownerTab();
  try {
    await page.locator(".proj-link", { hasText: "big" }).waitFor();
    assert.deepEqual(
      (await page.locator(".proj-link").allInnerTexts()).map((s) => s.trim()),
      ["big", "shop"],
      "the project with the newest activity first",
    );
    const big = proj(page, "big");
    const count = async (p: ReturnType<typeof proj>) =>
      (await p.locator('.proj-count [aria-hidden="true"]').innerText()).trim();
    assert.equal(await count(big), "7");
    assert.equal(await count(proj(page, "shop")), "4");

    // 5 rows in the standard layout, then Load more; shop has 4 pages and no Load more.
    const rows = big.locator(".proj-pages .inbox-row");
    assert.equal(await rows.count(), 5);
    assert.equal(await proj(page, "shop").getByRole("button", { name: "Load more" }).count(), 0);
    const [a, b] = await rows.evaluateAll((els) =>
      els.slice(0, 2).map((e) => e.getBoundingClientRect().top),
    );
    assert.equal(b - a, 29, "rows sit 29px apart");
    assert.ok(await rows.first().locator("svg").first().isVisible(), "a status icon");
    assert.ok(await rows.first().locator("time").isVisible(), "the time at the right");

    // A failed Load more says so and can be retried; the next 5 are added to the 5.
    await page.route("**/hub/api/sidebar/project/*", (route) => route.abort(), { times: 1 });
    await big.getByRole("button", { name: "Load more" }).click();
    await big.getByRole("button", { name: /Could not load/ }).waitFor();
    problems.splice(
      0,
      problems.length,
      ...problems.filter((p) => !p.includes("Failed to load resource")),
    );
    await big.getByRole("button", { name: /Retry/ }).click();
    await rows.nth(6).waitFor();
    assert.equal(await rows.count(), 7);
    assert.equal(await big.getByRole("button", { name: "Load more" }).count(), 0, "the last run");
    assert.equal(
      await count(big),
      "7",
      "the count is the project's open pages, not the rows shown",
    );

    // The fold is kept per project, across a reload.
    await big.getByRole("button", { name: "Hide the pages of big" }).click();
    assert.equal(await big.locator(".proj-pages").count(), 0);
    assert.equal(await proj(page, "shop").locator(".proj-pages").count(), 1, "shop stays open");
    assert.equal((await local(page, CLOSED)).length, 1);
    await page.reload();
    await page.locator(".proj-link", { hasText: "big" }).waitFor();
    assert.equal(
      await big
        .getByRole("button", { name: "Show the pages of big" })
        .getAttribute("aria-expanded"),
      "false",
      "still folded after a reload",
    );
    assert.equal(await proj(page, "shop").locator(".proj-pages").count(), 1);
    await big.getByRole("button", { name: "Show the pages of big" }).click();
    assert.equal(await big.locator(".proj-pages .inbox-row").count(), 5, "open again, from 5");
    assert.deepEqual(await local(page, CLOSED), []);

    // "All N projects" is the last entry and opens Pages with no project narrowed.
    const last = page.locator(".projects > li").last();
    assert.match((await last.innerText()).trim(), /^All 2 projects$/);
    await shot(page, "hub-sidebar-projects-1280");
    await last.getByRole("link").click();
    await page.locator("h1", { hasText: "Pages" }).waitFor();
    assert.match(page.url(), /view=pages/);
    assert.doesNotMatch(page.url(), /project=/);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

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

test("sidebar: the All pages row counts the open pages and opens Pages", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    const row = page.locator(".all-pages");
    await row.waitFor();
    const { data } = await call<{ inbox: { total: number } }>(
      "GET",
      "/hub/api/sidebar",
      undefined,
      asOwner(),
    );
    assert.ok(data.inbox.total >= 11, "the seeded state has pages to count");
    await row.getByText(String(data.inbox.total), { exact: true }).waitFor();
    assert.match(await row.innerText(), /All pages/);
    await row.getByRole("link").click();
    await page.locator("h1", { hasText: "Pages" }).waitFor();
    assert.match(page.url(), /view=pages/);
    assert.equal(await row.locator("a").getAttribute("aria-current"), "page");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("sidebar footer: the Settings gear shows the pending access requests and stays put while the sidebar scrolls", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    await twoWaiting(page);
    await page.reload();
    const foot = page.locator(".settings-foot");
    await foot.waitFor();
    assert.equal((await foot.locator('.count [aria-hidden="true"]').innerText()).trim(), "2");
    assert.match(await foot.locator(".count .sr-only").innerText(), /2 people ask for access/);
    assert.ok(await foot.locator("a svg").isVisible(), "the gear");

    // A short window: the lists overflow, the footer does not move.
    await page.setViewportSize({ width: 1280, height: 420 });
    const content = page.locator('[data-sidebar="content"]');
    const footTop = async () => Math.round((await foot.boundingBox())!.y);
    const before = await footTop();
    assert.ok(before + 20 < 420, "the footer is in the window");
    await content.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    assert.ok((await content.evaluate((el) => el.scrollTop)) > 0, "the sidebar's lists scrolled");
    assert.equal(await footTop(), before, "the footer stayed");
    await shot(page, "hub-sidebar-footer-1280");

    // Settings reads the real requests, not this test's two.
    await page.unroute("**/hub/api/people/requests");
    await foot.getByRole("link").click();
    await page.locator("h1", { hasText: "Settings" }).waitFor();
    assert.match(page.url(), /view=settings/);
    assert.equal(await foot.locator("a").getAttribute("aria-current"), "page");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("sidebar: the Inbox and Projects sections collapse and each remembers its state", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    await page.locator(".inbox-side .inbox-row").first().waitFor();
    await page.locator(".proj").first().waitFor();

    await page.getByRole("button", { name: "Hide Inbox" }).click();
    assert.equal(await page.locator(".inbox-side .inbox-row").count(), 0);
    assert.ok(await page.locator(".proj").first().isVisible(), "Projects is not folded with it");
    assert.deepEqual(await local(page, SECTIONS), ["inbox"]);

    await page.getByRole("button", { name: "Hide Projects" }).click();
    assert.equal(await page.locator(".proj").count(), 0);
    assert.equal(await page.locator(".all-projects").count(), 0);
    assert.deepEqual(await local(page, SECTIONS), ["inbox", "projects"]);
    assert.equal(
      await page.getByRole("button", { name: "Show Projects" }).getAttribute("aria-expanded"),
      "false",
    );
    // The label and its archive link stay; the footer and All pages are not sections.
    assert.ok(await page.locator(".inbox-side .archive-link").isVisible());
    assert.ok(await page.locator(".all-pages").isVisible());

    await page.reload();
    await page.locator(".all-pages").waitFor();
    assert.equal(await page.locator(".inbox-side .inbox-row").count(), 0, "Inbox still folded");
    assert.equal(await page.locator(".proj").count(), 0, "Projects still folded");

    await page.getByRole("button", { name: "Show Inbox" }).click();
    await page.locator(".inbox-side .inbox-row").first().waitFor();
    assert.equal(await page.locator(".proj").count(), 0, "Projects stays folded");
    await page.getByRole("button", { name: "Show Projects" }).click();
    await page.locator(".proj").first().waitFor();
    assert.deepEqual(await local(page, SECTIONS), []);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("Notes and Runs have no link in the sidebar or the phone's tab bar, but their links still open; the tab bar is Inbox, Pages, Settings", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab(1280);
  try {
    await page.locator(".all-pages").waitFor();
    assert.equal(
      await page
        .locator(
          '[data-slot="sidebar"] a[data-view="notes"], [data-slot="sidebar"] a[data-view="runs"]',
        )
        .count(),
      0,
      "not in the sidebar",
    );
    for (const view of ["notes", "runs"]) {
      await page.goto(`http://127.0.0.1:${port}/?view=${view}`);
      // The title may start with the count of pages that need the owner: "(2) Notes · austere-axi hub".
      await page.waitForFunction(
        (v) =>
          document.title
            .replace(/^\(\d+\) /, "")
            .toLowerCase()
            .startsWith(v),
        view,
      );
      assert.equal(
        await page.locator("h1").first().innerText(),
        view === "notes" ? "Notes" : "Runs",
        `${view} opens from its link`,
      );
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await twoWaiting(page);
    await page.goto(`http://127.0.0.1:${port}/?view=inbox`);
    const bar = page.getByRole("navigation", { name: "Views" });
    await bar.waitFor();
    assert.deepEqual(
      (await bar.getByRole("link").allInnerTexts()).map((s) => s.trim().split("\n")[0]),
      ["Inbox", "Pages", "Settings"],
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
    await bar.getByRole("link", { name: /Pages/ }).click();
    await page.locator("h1", { hasText: "Pages" }).waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("sidebar Load more: after the tab is hidden and shown again, the first rows show their new status and the extra rows stay", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    const big = proj(page, "big");
    const rows = big.locator(".proj-pages .inbox-row");
    await rows.nth(4).waitFor();
    assert.equal(await rows.count(), 5);
    await big.getByRole("button", { name: "Load more" }).click();
    await rows.nth(6).waitFor();

    // A first-5 row changes on the server meanwhile: an unanswered note makes the page wait on the agent.
    const first = rows.first().locator("a");
    const statusOf = () => first.locator('[role="img"]').first().getAttribute("aria-label");
    const before = await statusOf();
    assert.equal(before, "Nothing for you to do");
    const openId = (await first.getAttribute("href"))!.split("/").pop()!;
    const sent = await call(
      "POST",
      `/s/${openId}/send`,
      {
        items: [{ kind: "annotation", target: "detail", component: "TextContent", note: "again" }],
      },
      asOwner(),
    );
    assert.equal(sent.status, 200);

    // Hide the tab, show it again: the sidebar is read again, the 7 rows stay.
    const read = page.waitForResponse((r) => r.url().endsWith("/hub/api/sidebar"));
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await read;
    await page.waitForTimeout(200);
    assert.equal(await rows.count(), 7, "Load more's rows survive a refresh");
    assert.match(
      (await statusOf()) ?? "",
      /^Waiting on the agent/,
      "the head row shows the new status",
    );
    assert.equal(await big.getByRole("button", { name: "Load more" }).count(), 0);

    // All pages is active on its own, not beside a narrowed project.
    await page.locator(".all-pages").getByRole("link").click();
    assert.equal(await page.locator(".all-pages a").getAttribute("aria-current"), "page");
    await big.locator(".proj-link").click();
    await page.waitForURL(/project=/);
    assert.equal(await page.locator(".all-pages a").getAttribute("aria-current"), null);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("sidebar Pinned: pin from the ⋯ menu, drag and keyboard reorder survive a reload, it folds, and it hides when empty", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const pin = (id: string) => call("POST", `/hub/api/page/${id}/pin`, {}, asOwner());
  assert.equal((await pin(ids.quiet)).status, 200);
  assert.equal((await pin(ids.waiting)).status, 200);
  const { page, context, problems } = await ownerTab();
  const pinned = page.locator(".pinned-side .inbox-row");
  const titles = async (): Promise<string[]> =>
    (await pinned.locator("a span.truncate").allInnerTexts()).map((x) => x.trim());
  try {
    // Between the Inbox and the Projects; the page is still in the Inbox and in its project.
    await pinned.first().waitFor();
    assert.deepEqual(await titles(), ["Quiet page", "Waiting page"]);
    const top = async (sel: string): Promise<number> =>
      (await page.locator(sel).first().boundingBox())!.y;
    const [inboxY, pinnedY, projY] = [
      await top(".inbox-side"),
      await top(".pinned-side"),
      await top(".proj"),
    ];
    assert.ok(inboxY < pinnedY && pinnedY < projY, `${inboxY} ${pinnedY} ${projY}`);
    assert.ok(await proj(page, "shop").locator("a", { hasText: "Quiet page" }).count());

    // The menu offers Unpin on a pinned page and Pin on the others; Pin adds the page last.
    await pinned.filter({ hasText: "Quiet page" }).click({ button: "right" });
    assert.ok((await menuCmds(page)).includes("unpin"));
    await page.keyboard.press("Escape");
    const plan = page.locator(".inbox-side .inbox-row", { hasText: "Checkout plan" });
    await plan.click({ button: "right" });
    await page.locator(`${OPEN} [data-cmd="pin"]`).click();
    await pinned.filter({ hasText: "Checkout plan" }).waitFor();
    assert.deepEqual(await titles(), ["Quiet page", "Waiting page", "Checkout plan"]);
    // The page just pinned is still in the Inbox (a row the seed cannot push out: the test clicked it there).
    assert.ok(await page.locator(".inbox-side .inbox-row", { hasText: "Checkout plan" }).count());

    // Drag the last row onto the first; the order is kept through a reload.
    await pinned.nth(2).locator("a").dragTo(pinned.nth(0).locator("a"));
    await page.waitForFunction(
      () =>
        document.querySelector(".pinned-side .inbox-row a span.truncate")?.textContent ===
        "Checkout plan",
    );
    assert.deepEqual(await titles(), ["Checkout plan", "Quiet page", "Waiting page"]);
    await page.reload();
    await pinned.first().waitFor();
    assert.deepEqual(await titles(), ["Checkout plan", "Quiet page", "Waiting page"]);

    // Alt+ArrowDown moves the focused row down one and keeps focus on it.
    await pinned.nth(0).locator("a").focus();
    await page.keyboard.press("Alt+ArrowDown");
    await page.waitForFunction(
      () =>
        document.activeElement?.textContent?.includes("Checkout plan") &&
        document.activeElement.closest(".inbox-row")?.previousElementSibling,
    );
    assert.deepEqual(await titles(), ["Quiet page", "Checkout plan", "Waiting page"]);
    // The move was announced in the section's one polite live region.
    const live = page.locator(".pinned-side [role=status][aria-live=polite]");
    assert.equal(await live.count(), 1);
    assert.equal(await live.innerText(), "Moved Checkout plan to position 2 of 3");
    await page.reload();
    await pinned.first().waitFor();
    assert.deepEqual(await titles(), ["Quiet page", "Checkout plan", "Waiting page"]);

    // Two quick reorders while the first save is held on a slow link: the newer order stays, the late answer does not bring the old one back.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let saves = 0;
    await page.route("**/hub/api/pins/order", async (route) => {
      if (++saves === 1) await held;
      await route.continue();
    });
    await pinned.nth(0).locator("a").focus();
    await page.keyboard.press("Alt+ArrowDown");
    await page.waitForFunction(
      () => document.activeElement?.closest(".inbox-row")?.previousElementSibling,
    );
    await page.keyboard.press("Alt+ArrowDown");
    await page.waitForFunction(
      () => !document.activeElement?.closest(".inbox-row")?.nextElementSibling,
    );
    assert.deepEqual(await titles(), ["Checkout plan", "Waiting page", "Quiet page"]);
    assert.equal(await live.innerText(), "Moved Quiet page to position 3 of 3");
    // The tab comes back while the first save is held: the sidebar is read again, the local order stays.
    const early = page.waitForResponse((r) => r.url().includes("/hub/api/sidebar"));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await early;
    await page.waitForTimeout(100);
    assert.deepEqual(await titles(), ["Checkout plan", "Waiting page", "Quiet page"]);
    const lastSave = page.waitForResponse(
      (r) => r.url().includes("/hub/api/pins/order") && saves === 2,
    );
    const lastRead = page.waitForResponse((r) => r.url().includes("/hub/api/sidebar"));
    release();
    await lastSave;
    await lastRead;
    assert.equal(saves, 2, "one save at a time, the newest order last");
    assert.deepEqual(await titles(), ["Checkout plan", "Waiting page", "Quiet page"]);
    await page.unroute("**/hub/api/pins/order");
    await page.reload();
    await pinned.first().waitFor();
    assert.deepEqual(await titles(), ["Checkout plan", "Waiting page", "Quiet page"]);

    // It folds like the other sections and remembers it.
    await page.getByRole("button", { name: "Hide Pinned" }).click();
    assert.equal(await pinned.count(), 0);
    assert.deepEqual(await local(page, SECTIONS), ["pinned"]);
    await page.getByRole("button", { name: "Show Pinned" }).click();
    await pinned.first().waitFor();

    // Unpin everything: the section is gone, the pages are still listed.
    for (const name of ["Quiet page", "Checkout plan", "Waiting page"]) {
      await pinned.filter({ hasText: name }).click({ button: "right" });
      await page.locator(`${OPEN} [data-cmd="unpin"]`).click();
      await pinned.filter({ hasText: name }).waitFor({ state: "detached" });
    }
    assert.equal(await page.locator(".pinned-side").count(), 0);
    assert.ok(await page.locator(".inbox-side .inbox-row", { hasText: "Checkout plan" }).count());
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

test("move a page: drag a row onto a project (it lights up, the page moves, Undo), and Move to project… in the ⋯ menu", async (t) => {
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
  const moves: string[] = [];
  page.on("request", (r) => r.url().includes("/move") && moves.push(r.url()));
  const toast = (text: string) => page.locator("[data-sonner-toast]", { hasText: text });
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

    // A row of the Inbox view drags onto a project of the sidebar: the project lights up while the page is over it.
    const row = page.locator(".page-row", { hasText: "Quiet page" });
    await row.waitFor();
    const dock = proj(page, "dock");
    const box = async (loc: ReturnType<typeof proj>) =>
      (await loc.locator(".proj-link").boundingBox())!;
    await row.scrollIntoViewIfNeeded();
    const from = (await row.boundingBox())!;
    await dock.locator(".proj-link").scrollIntoViewIfNeeded();
    const to = await box(dock);
    await page.mouse.move(from.x + 40, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 10, from.y + from.height / 2 + 10, { steps: 3 });
    await page.mouse.move(to.x + 20, to.y + to.height / 2, { steps: 8 });
    await page.mouse.move(to.x + 24, to.y + to.height / 2, { steps: 3 });
    await dock.and(page.locator('[data-drop="over"]')).waitFor();
    assert.equal(
      await page.locator('[data-drop="over"]').count(),
      1,
      "only the project it is over",
    );
    await page.mouse.up();
    await toast("Moved “Quiet page” to dock").waitFor();
    assert.equal(
      await page.locator('[data-drop="over"]').count(),
      0,
      "the highlight ends with the drop",
    );
    await projectIs(dockId);
    // The page is in dock now: the Inbox row says so.
    await row.locator(".row-project", { hasText: "dock" }).waitFor();

    // Undo puts it back where the folder rules had it.
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" }).click();
    await row.locator(".row-project", { hasText: "shop" }).waitFor();
    await projectIs(shopId);

    // Dropped on the project it is already in: no highlight, no request, no toast.
    await toast("Moved “Quiet page”").waitFor({ state: "detached" });
    moves.length = 0;
    const shopRow = proj(page, "shop").locator(".inbox-row", { hasText: "Quiet page" });
    await shopRow.dragTo(proj(page, "shop").locator(".proj-link"));
    await page.waitForTimeout(300);
    assert.deepEqual(moves, [], "a drop on its own project sends no move");
    assert.equal(await toast("Moved").count(), 0);
    await projectIs(shopId);

    // A sidebar row drags too.
    const side = proj(page, "shop").locator(".inbox-row", { hasText: "Quiet page" });
    await side.dragTo(dock.locator(".proj-link"));
    await toast("Moved “Quiet page” to dock").waitFor();
    await projectIs(dockId);

    // A pinned row drags onto a project too.
    assert.equal(
      (await call("POST", `/hub/api/page/${ids.waiting}/pin`, {}, asOwner())).status,
      200,
    );
    await page.reload();
    const pinnedRow = page.locator(".pinned-side .inbox-row", { hasText: "Waiting page" });
    await pinnedRow.waitFor();
    await pinnedRow.dragTo(dock.locator(".proj-link"));
    await toast("Moved “Waiting page” to dock").waitFor();
    await projectIs(dockId, ids.waiting);
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" }).click();
    await projectIs(shopId, ids.waiting);
    await call("POST", `/hub/api/page/${ids.waiting}/unpin`, {}, asOwner());

    // A page that needs the owner stays in the Inbox after it moves.
    await page.reload();
    const needs = page.locator(".inbox-side .inbox-row", { hasText: "Changed page" });
    await needs.waitFor();
    await needs.dragTo(dock.locator(".proj-link"));
    await toast("Moved “Changed page” to dock").waitFor();
    await projectIs(dockId, ids.changed);
    await dock.locator(".inbox-row", { hasText: "Changed page" }).waitFor();
    assert.equal(await needs.count(), 1, "still in the Inbox");
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" }).click();
    await projectIs(shopId, ids.changed);

    // A page with no title drags too; the toast names it by its file.
    const bare = path.join(DOCK, "docs", "bare.html");
    fs.writeFileSync(bare, "<!doctype html><body><p>no title here</p></body>");
    const bareId = await open(bare);
    // A page whose file has no <title> is registered with none: clear the one the open session gave it.
    const db = new DatabaseSync(path.join(STATE, "hub.db"));
    db.prepare("UPDATE artifacts SET title = NULL WHERE file = ?").run(bare);
    db.close();
    await page.reload();
    // From the Inbox view, as the first drag above, with mouse steps (dragTo gave up in CI).
    const bareRow = page.locator(".page-row", { hasText: "bare.html" });
    await bareRow.waitFor();
    const shopLink = proj(page, "shop").locator(".proj-link");
    await bareRow.scrollIntoViewIfNeeded();
    await shopLink.scrollIntoViewIfNeeded();
    // After the reload the lists still settle as the sidebar's data lands; a box read too early can put the mouse on
    // a neighbouring row, one already in shop, and a drop on its own project is no move. Measure once they hold still.
    const steady = async (loc: typeof bareRow) => {
      let last = "";
      for (let i = 0; i < 20; i++) {
        const now = JSON.stringify(await loc.boundingBox());
        if (now === last) break;
        last = now;
        await page.waitForTimeout(100);
      }
      return (await loc.boundingBox())!;
    };
    const src = await steady(bareRow);
    const dst = await steady(shopLink);
    await page.mouse.move(src.x + 40, src.y + src.height / 2);
    await page.mouse.down();
    await page.mouse.move(src.x + 10, src.y + src.height / 2 + 10, { steps: 3 });
    await page.mouse.move(dst.x + 20, dst.y + dst.height / 2, { steps: 8 });
    await page.mouse.move(dst.x + 24, dst.y + dst.height / 2, { steps: 3 });
    await proj(page, "shop").and(page.locator('[data-drop="over"]')).waitFor();
    await page.mouse.up();
    await toast("Moved “bare.html” to shop").waitFor();
    await projectIs(shopId, bareId);

    // Something that is not a page is not taken.
    moves.length = 0;
    await page.evaluate(() => {
      const target = document.querySelector(".proj-link");
      const data = new DataTransfer();
      data.setData("text/plain", "hello");
      target?.dispatchEvent(
        new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }),
      );
    });
    assert.deepEqual(moves, []);

    // The ⋯ menu: Move to project… lists every project and "No project"; the page's own project is not offered.
    const quiet = dock.locator(".inbox-row", { hasText: "Quiet page" });
    await quiet.waitFor();
    await quiet.click({ button: "right" });
    await page.locator(OPEN).waitFor();
    await page.locator(`${OPEN} [data-cmd="move"]`).hover();
    const choices = page.locator('[role="menu"] [data-project]');
    await choices.first().waitFor();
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
        ...shop.map((p) => [p.name, p.id, p.id === dockId, p.id === dockId]),
        ["No project", "", false, false],
      ],
    );
    await page.locator('[role="menu"] [data-project=""]').click();
    await toast("Moved “Quiet page” to No project").waitFor();
    await projectIs(null);
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" }).click();
    await projectIs(dockId);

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

test("On austere cloud: the account's cloud pages under the sidebar's lists and under Pages; a row opens the service in a new tab; quiet when cloud is off, signed out or not reached", async (t) => {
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
  const side = page.locator("#side");
  const section = side.getByRole("group", { name: "On austere cloud" });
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
    assert.equal(await section.count(), 0);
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

    // The sidebar: its own section under All pages, 5 rows of 29px, then the rest on request.
    await section.waitFor();
    const rows = section.locator(".cloud-page a");
    assert.equal(await rows.count(), 5);
    assert.deepEqual(
      (await rows.locator(".truncate").allInnerTexts()).map((s) => s.trim()),
      ["Cloud page 1", "Cloud page 2", "Untitled page", "Cloud page 4", "Cloud page 5"],
    );
    assert.equal(Math.round((await rows.first().boundingBox())!.height), 29);
    const below = await page.evaluate(() => {
      const top = (sel: string): number => document.querySelector(sel)!.getBoundingClientRect().top;
      return top("#side .cloud-side") > top("#side .all-pages");
    });
    assert.ok(below, "under the local lists");
    // A link out, never a frame: a new tab, with no way back to this one.
    for (const a of await rows.all()) {
      assert.equal(await a.getAttribute("target"), "_blank");
      assert.match((await a.getAttribute("rel")) ?? "", /noopener/);
      assert.match((await a.getAttribute("href")) ?? "", /^https:\/\/cloud\.example\/p\/\d{22}$/);
    }
    assert.match(await rows.first().innerText(), /opens on austere cloud, in a new tab/);
    // No status and no count: the service tells nothing of unread notes.
    assert.equal(await section.locator('[role="img"]').count(), 0);
    assert.equal(await section.locator(".unseen").count(), 0);
    assert.equal(await rows.nth(0).getAttribute("title"), `Expires ${expiryDate(2)}`);
    assert.equal(await rows.nth(1).getAttribute("title"), "Public: does not expire");
    // The rest on request, from the keyboard: the button goes, and the first row it brought has the focus.
    await section.getByRole("button", { name: "Show 2 more" }).focus();
    await page.keyboard.press("Enter");
    await rows.nth(6).waitFor();
    assert.equal(await rows.count(), 7);
    await page.waitForFunction(
      () => document.activeElement?.textContent?.startsWith("Cloud page 6") === true,
    );
    assert.equal(await section.getByRole("button", { name: /^Show \d/ }).count(), 0);
    await shot(page, "hub-cloud-pages-1280");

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
    // A title longer than its row is cut, in both places, and nothing scrolls sideways.
    const fits = (p: Page): Promise<boolean> =>
      p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    assert.ok(await fits(page), "no sideways scroll");
    for (const title of [cloudRows.nth(6).locator(".row-title"), rows.nth(6).locator(".truncate")])
      assert.ok(
        await title.evaluate((el) => el.scrollWidth > el.clientWidth),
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
    const [sideTab] = await Promise.all([context.waitForEvent("page"), rows.nth(4).click()]);
    await sideTab.waitForLoadState();
    assert.equal(sideTab.url(), `${CLOUD}/p/${"5".repeat(22)}`);
    await sideTab.close();
    assert.equal(page.url(), hubUrl);

    // The archived pages, and one project's, are local lists: no cloud group under them.
    await page.getByRole("tab", { name: /Archived/ }).click();
    await list.waitFor({ state: "detached" });
    await page.getByRole("tab", { name: /Open/ }).click();
    await list.waitFor();
    await proj(page, "shop").locator(".proj-link").click();
    await page.waitForURL(/project=/);
    await list.waitFor({ state: "detached" });
    await section.waitFor();
    await page.locator(".all-pages a").click();
    await list.waitFor();

    // The section folds, and stays folded.
    await page.getByRole("button", { name: "Hide On austere cloud" }).click();
    assert.equal(await rows.count(), 0);
    assert.deepEqual(await local(page, SECTIONS), ["cloud"]);
    await page.reload();
    await page.getByRole("button", { name: "Show On austere cloud" }).waitFor();
    assert.equal(await rows.count(), 0);
    await page.getByRole("button", { name: "Show On austere cloud" }).click();
    await rows.first().waitFor();

    // The service did not answer: one plain line in each place, and no row.
    now = answer("unreachable");
    await readAgain();
    await section.getByText("Could not reach austere cloud.").waitFor();
    assert.equal(await rows.count(), 0);
    await list.getByText("Could not reach austere cloud.").waitFor();
    assert.equal(await cloudRows.count(), 0);
    assert.equal(await list.locator("h2 .n").count(), 0, "no count of what is not known");
    assert.equal(await pageRows(page).count(), localRows, "the local list is as it was");

    // Signed out, or switched off: no group at all. Signed in with nothing but local pages: none either.
    for (const state of ["signed_out", "off", "ok"] as const) {
      now = answer(state);
      await readAgain();
      await section.waitFor({ state: "detached" });
      assert.equal(await list.count(), 0, state);
      now = answer("ok", [cloudPage(1)]);
      await readAgain();
      await section.waitFor();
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
    await page.locator(".proj").first().waitFor();
    await pageRows(page).first().waitFor();
    assert.equal(await section.count(), 0, "not drawn yet");
    release();
    await section.getByText("Cloud page 8").waitFor();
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
 * notifications and app badge are recorded instead of shown. `permission` is what the browser starts with, `answer`
 * what it says when asked, `on` whether the owner had switched notifications on in this browser. `run`, when given,
 * is the server run the document says it came from.
 */
function watching(
  context: BrowserContext,
  opts: { permission: string; answer: string; on: boolean; pulse?: number; run?: string },
): Promise<unknown> {
  return context.addInitScript(({ permission, answer, on, pulse, run }) => {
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
      Number.parseInt(await page.locator(".inbox-link + span").innerText(), 10),
      base,
      "the same number as beside Inbox in the sidebar",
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
    await page.locator(`[data-slot="sidebar"] a[href$="/${made.c}"]`).first().click();
    await page.waitForURL(`**/s/${made.c}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await heldNote("c", "while the owner looked at the page");
    await waitForCount(page, base + 4);
    assert.match(await page.title(), /^\(\d+\) Watch C · austere$/, "a page's title counts too");
    assert.equal((await raised()).length, 3, "none for the page on screen");

    // The owner's own change: archiving page A and undoing it brings it back to Needs you, with no notification, also
    // after the pulse has seen the writes.
    await page.locator(".inbox-link").click();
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
    pulses.length = 0;
    while (pulses.length < 4) await page.waitForTimeout(50);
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
  // The pulse says what the test says, every 40 ms, and waits while it is held. The sidebar's read fails on demand.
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
  // A browser that was never asked.
  const { page, context, problems } = await ownerTab(1280, (context) =>
    watching(context, { permission: "default", answer: "granted", on: false }),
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

    // The tab stays open and keeps asking; with no work left, the server stops all the same.
    const asked: number[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/hub/api/pulse") asked.push(Date.now());
    });
    const exited = new Promise((r) => child.once("exit", r));
    db.exec("UPDATE attach_settings SET state = 'off'");
    await Promise.race([exited, new Promise((r) => setTimeout(r, 30_000))]);
    assert.notEqual(child.exitCode, null, "the server did not idle out while a hub tab was open");
    assert.ok(asked.length >= 3, `the tab asked the pulse meanwhile: ${asked.length} times`);

    // With the server gone the tab keeps its lists, shows no error, and asks less and less often.
    asked.length = 0;
    await page.waitForTimeout(4000);
    assert.ok(asked.length >= 1 && asked.length <= 8, `backing off: ${asked.length} asks in 4 s`);
    assert.equal(await page.locator(".row-title", { hasText: "First page" }).count(), 1);
    assert.equal(await page.getByRole("alert").count(), 0, "no error while the server is stopped");

    // The server is back, with a page the tab has not seen: the next ask finds another tick, and the list follows.
    child = start({ AUSTERE_AXI_PERSIST: "1" });
    await waitForHealth(idlePort, child);
    await asCli("/api/open", {
      file: writePage(path.join(WORK, "idle", "second.html"), "Second page", "after"),
    });
    await page.locator(".row-title", { hasText: "Second page" }).waitFor({ timeout: 20_000 });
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
