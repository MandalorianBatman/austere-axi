// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): the owner's app on a seeded state dir. The home
// page's one list (its groups, the chat each page came from, the project filter, archive and undo, moving a page), search
// over the list and a review page, the review page's header and panel, and what an open tab does while nobody looks at it.
// A reviewer sees none of it. Set HUB_SHOTS to a folder to keep screenshots.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import type { Browser, BrowserContext, Locator, Page } from "playwright-core";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { ownerKey } from "../../src/cli/invites.ts";
import { claimLink, ownerHeaders } from "../owner.ts";
import { freePort } from "../port.ts";
import { waitForHealth } from "../health.ts";
import { noChat, workDir } from "../work.ts";

const STATE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-browser-state-")));
const WORK = workDir("hub-browser-");
/** Claude Code's own files, with one chat in them: the one that drafted the changed page. */
const CLAUDE = path.join(WORK, "claude");
const CHAT = "33333333-cccc-4ccc-8ccc-000000000003";
const CLI = path.resolve("src/cli/main.ts");
const KEY = ownerKey(STATE);
const MAIN = path.join(WORK, "shop");
const FEAT = path.join(WORK, "shop-feat");
/** Another name for this computer: over plain http the browser trusts it as little as a Tailscale address. */
const PLAIN_HOST = "austere.test";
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

function cli(args: string[], input = "", chat?: string): string {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    env: { ...env, ...(chat ? { CLAUDE_CODE_SESSION_ID: chat } : {}) },
    input,
    encoding: "utf8",
  });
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
  await page.goto(`http://127.0.0.1:${port}/?login=${data.code}`);
  return { page, context, problems };
}

/** The breadcrumb's link to the project's pages, by the name it shows (a phone shows no breadcrumb). */
const crumbLink = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name });
const group = (page: Page, name: string) =>
  page.locator(".list section", { has: page.locator("h2", { hasText: name }) });
const row = (page: Page, title: string) => page.locator(".page-row", { hasText: title });
/** Choose from the ⋯ menu of a page's row. */
async function rowCmd(page: Page, title: string, cmd: string): Promise<void> {
  await page.getByRole("button", { name: `More actions for ${title}` }).click();
  await page.locator(`${OPEN} [data-cmd="${cmd}"]`).click();
}
/** The owner has seen the page's version `rev`. */
const seen = async (id: string, rev = 1): Promise<void> =>
  assert.equal((await call("POST", `/s/${id}/viewed`, { rev }, asOwner())).status, 200);
const rowTitles = async (page: Page, name: string): Promise<string[]> =>
  (await group(page, name).locator(".row-title").allInnerTexts()).map((t) => t.trim());

const OPEN = '[role="menu"][data-slot="dropdown-menu-content"][data-state="open"]';

/** The names of the items an open menu offers, top to bottom. */
const menuCmds = (page: Page): Promise<string[]> =>
  page
    .locator(`${OPEN} [data-cmd]`)
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-cmd") ?? ""));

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

before(async () => {
  for (const f of ["austere.js", "chrome/chrome.js", "chrome/shell.js"]) {
    if (!fs.existsSync(path.join("dist", f))) {
      skipReason = `dist/${f} missing; run npm run test:browser (it builds first)`;
      return;
    }
  }
  const launched = await launchBrowser([`--host-resolver-rules=MAP ${PLAIN_HOST} 127.0.0.1`]);
  if (!launched.browser) {
    skipReason = launched.reason;
    return;
  }
  browser = launched.browser;
  port = await freePort();
  env = {
    ...noChat(),
    CLAUDE_CONFIG_DIR: CLAUDE,
    AUSTERE_AXI_STATE_DIR: STATE,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_TAILSCALE: "1",
    AUSTERE_AXI_LINK_HOST: "127.0.0.1",
    AUSTERE_AXI_NO_OPEN: "1",
    AUSTERE_AXI_ALLOWED_HOSTS: PLAIN_HOST,
    OPENUI_TELEMETRY_DISABLED: "1",
  };
  const chat = path.join(CLAUDE, "projects", "-shop", `${CHAT}.jsonl`);
  fs.mkdirSync(path.dirname(chat), { recursive: true });
  fs.writeFileSync(
    chat,
    [
      { type: "user", cwd: MAIN, message: { role: "user", content: "Draft the changes" } },
      { type: "custom-title", customTitle: "Tidy the checkout" },
    ]
      .map((line) => `${JSON.stringify(line)}\n`)
      .join(""),
  );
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
  // The owner saw every page's first revision; the agent patched one of them overnight.
  for (const id of Object.values(ids)) await seen(id);
  cli(
    ["patch", path.join(MAIN, "docs", "changed.html")],
    'detail = TextContent("second draft, by the agent")\n',
    CHAT,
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

test("the list: what needs the owner, what waits for an agent, the rest by day; a chat's name shows its pages, a project its own; Copy command copies the one that reopens the chat", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  try {
    await group(page, "Needs you").waitFor();
    assert.deepEqual(await page.locator(".list h2").allInnerTexts(), [
      "Needs you 1",
      "Waiting for an agent 2",
      "Today 1",
    ]);
    assert.deepEqual(await rowTitles(page, "Needs you"), ["Changed page"]);
    assert.deepEqual((await rowTitles(page, "Waiting for an agent")).sort(), [
      "Checkout plan",
      "Waiting page",
    ]);
    assert.deepEqual(await rowTitles(page, "Today"), ["Quiet page"]);
    // The row: status, page, chat, project, last change.
    const changed = row(page, "Changed page");
    assert.equal(await changed.locator(".row-status").innerText(), "Changed");
    assert.equal(await changed.locator(".row-chat").innerText(), "Tidy the checkout");
    assert.equal(await changed.locator(".row-agent").innerText(), "Claude Code · shop");
    assert.equal(await changed.locator(".row-project").innerText(), "shop");
    assert.match(await changed.locator("time").innerText(), /^(now|\dm)$/);
    assert.match(await row(page, "Quiet page").innerText(), /Unknown chat/);
    assert.equal(
      await row(page, "Quiet page")
        .getByRole("button", { name: /Copy command/ })
        .count(),
      0,
    );
    await shot(page, "list-1280");

    // Copy command, by keyboard: the command is on the clipboard, and nothing was sent anywhere.
    const reopen = changed.getByRole("button", { name: /^Copy command.*Tidy the checkout/ });
    await reopen.focus();
    await page.keyboard.press("Enter");
    await page
      .locator("[data-sonner-toast]", { hasText: "Copied. Paste it in a terminal." })
      .waitFor();
    const command = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(command.includes(MAIN) && command.endsWith(`claude --resume ${CHAT}`), command);
    assert.ok(await reopen.evaluate((b) => document.activeElement === b), "focus stays on it");

    // The chat's name shows only its pages; the chip brings every chat back.
    await changed.getByRole("link", { name: "Tidy the checkout" }).click();
    await page.waitForURL(/\/\?chat=/);
    assert.deepEqual(await page.locator(".row-title").allInnerTexts(), ["Changed page"]);
    await page.getByRole("link", { name: /Chat: Tidy the checkout/ }).click();
    await group(page, "Waiting for an agent").waitFor();

    // The project filter is in the address, so Back undoes it.
    await page.getByRole("combobox", { name: "Project" }).click();
    await page.getByRole("option", { name: "No project" }).click();
    await page.waitForURL("**/?project=none");
    await page.getByText("No page matches.").waitFor();
    await page.goBack();
    await group(page, "Needs you").waitFor();

    // The addresses of the screens before the one list lead to it.
    for (const old of ["/pages", "/notes", "/inbox", "/projects", "/?view=inbox", "/?view=notes"]) {
      await page.goto(`http://127.0.0.1:${port}${old}`);
      await page.locator(".list h1", { hasText: "Pages" }).waitFor();
    }
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("archive and Undo by keyboard; the Archived list brings a page back; the ⋯ menu opens the copy in another worktree", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    const more = page.getByRole("button", { name: "More actions for Quiet page" });
    await more.focus();
    await page.keyboard.press("Enter");
    await page.locator(OPEN).waitFor();
    assert.deepEqual(await menuCmds(page), ["open", "copy-link", "share", "move", "archive"]);
    const focused = (cmd: string) =>
      page.waitForFunction((c) => document.activeElement?.getAttribute("data-cmd") === c, cmd);
    await focused("open");
    await page.keyboard.press("End");
    await focused("archive");
    await page.keyboard.press("Enter");
    await row(page, "Quiet page").waitFor({ state: "detached" });
    // The row went with the focus it had: the list has it, not the top of the document.
    await page.waitForFunction(() => document.activeElement?.id === "content");
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" }).click();
    await row(page, "Quiet page").waitFor();

    await rowCmd(page, "Quiet page", "archive");
    await row(page, "Quiet page").waitFor({ state: "detached" });
    await page.getByRole("link", { name: "Archived", exact: true }).click();
    await page.locator("h1", { hasText: "Archived pages" }).waitFor();
    await row(page, "Quiet page").waitFor();
    assert.deepEqual(await page.locator(".row-title").allInnerTexts(), ["Quiet page"]);
    await rowCmd(page, "Quiet page", "unarchive");
    await page.getByText("Nothing is archived.").waitFor();
    await page.getByRole("link", { name: "Back to open pages" }).click();
    await row(page, "Quiet page").waitFor();

    // One row for the page in two worktrees: its link opens the copy with the notes, the menu the other one.
    const plan = row(page, "Checkout plan");
    assert.equal(await plan.count(), 1);
    assert.ok((await plan.locator(".row-title").getAttribute("href"))?.endsWith(ids.planFeat));
    await rowCmd(page, "Checkout plan", "open-copy");
    await page.getByRole("menuitem", { name: "main" }).click();
    await page.waitForURL(`**/s/${ids.plan}`);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("search from the list: a page by its title, by its chat's name, and text inside a page, which opens outlined", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    await group(page, "Needs you").waitFor();
    const button = page.getByRole("button", { name: "Search pages and chats" });
    await button.click();
    const dialog = page.getByRole("dialog", { name: "Search" });
    const field = dialog.getByRole("combobox");
    await field.fill("tidy the");
    const byChat = dialog.getByRole("option", { name: /Changed page/ }).first();
    await byChat.waitFor();
    assert.match(await byChat.innerText(), /Tidy the checkout/);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(() => !!document.activeElement?.matches(".search-btn"));

    // From Settings, "All pages" is the same document: the search must not stay over the list.
    await page.getByRole("link", { name: /^Settings/ }).click();
    await page.locator("h1", { hasText: "Settings" }).waitFor();
    await button.click();
    await dialog.getByRole("link", { name: "All pages" }).click();
    await dialog.waitFor({ state: "detached" });
    await group(page, "Needs you").waitFor();

    await page.keyboard.press("Control+k");
    await field.fill("steady");
    await dialog.getByRole("option", { name: /steady as she goes/ }).waitFor();
    await shot(page, "search-1280");
    await page.keyboard.press("Enter");
    await page.waitForURL(`**/s/${ids.waiting}`);
    // The part is outlined in the frame, and the fragment is gone from the address bar.
    const frame = page.frameLocator(".frame");
    await frame.locator('[data-oui-id="detail"]').waitFor();
    await frame.locator(".austere-mark").first().waitFor({ state: "attached" });
    assert.equal(new URL(page.url()).hash, "");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("a refresh keeps focus and scroll; one page's Undo keeps another's", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    const more = page.getByRole("button", { name: "More actions for Waiting page" });
    await more.focus();
    await page.evaluate(() => {
      (window as Window & { __row?: Element | null }).__row = document.activeElement;
      document.body.style.minHeight = "4000px";
      window.scrollTo(0, 300);
    });
    const read = page.waitForResponse((r) => r.url().endsWith("/hub/api/pages"));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await read;
    await page.waitForTimeout(100);
    assert.deepEqual(
      await page.evaluate(() => ({
        same: document.activeElement === (window as Window & { __row?: Element | null }).__row,
        y: Math.round(window.scrollY),
      })),
      { same: true, y: 300 },
    );

    // Archive one page, start its slow Undo, archive another meanwhile. The second Undo stays.
    await rowCmd(page, "Quiet page", "archive");
    const toast = (title: string) =>
      page.locator("[data-sonner-toast]", { hasText: `Archived “${title}”` });
    await toast("Quiet page").waitFor();
    const undone = Promise.withResolvers<void>();
    await page.route("**/hub/api/page/*/unarchive", async (route) => {
      await undone.promise;
      await route.continue();
    });
    await toast("Quiet page").getByRole("button", { name: "Undo" }).click();
    await rowCmd(page, "Waiting page", "archive");
    await toast("Waiting page").waitFor();
    undone.resolve();
    await row(page, "Quiet page").waitFor();
    await toast("Waiting page").getByRole("button", { name: "Undo" }).click();
    await row(page, "Waiting page").waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("a phone: nothing scrolls sideways, every text field is 16 px so iOS does not zoom, what is pressed is 44 px, search fits", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab(390);
  let fields = 0;
  try {
    for (const url of ["/", "/?archived=1", "/?view=settings", `/s/${ids.waiting}`]) {
      await page.goto(`http://127.0.0.1:${port}${url}`);
      await page
        .locator(url.startsWith("/s/") ? ".panel-toggle" : url === "/" ? ".page-row" : "h1")
        .first()
        .waitFor();
      if (url.startsWith("/s/")) await page.click(".panel-toggle");
      else {
        // The search opens over the list, as wide as the phone allows, and closes.
        await page.locator(".search-btn").click();
        await page.getByRole("dialog", { name: "Search" }).waitFor();
      }
      await page.locator("input:visible, textarea:visible").first().waitFor();
      const found = await page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        return {
          over: document.documentElement.scrollWidth - width,
          small: [...document.querySelectorAll("input:not([type=hidden]), textarea")]
            .filter((e) => e.getBoundingClientRect().width > 0)
            .map((e) => parseFloat(getComputedStyle(e).fontSize)),
        };
      });
      fields += found.small.length;
      assert.ok(found.over <= 0, `${url} scrolls ${found.over}px sideways`);
      assert.deepEqual(
        found.small.filter((px) => px < 16),
        [],
        `fields under 16 px on ${url}`,
      );
      await page.keyboard.press("Escape");
    }
    assert.ok(fields >= 4, "the test found the fields");
    await page.goto(`http://127.0.0.1:${port}/`);
    await row(page, "Changed page").waitFor();
    const small = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          ".list .page-row :is(a.row-title, button), .top :is(a, button)",
        ),
      ]
        .map((e) => ({ name: e.textContent, height: Math.round(e.getBoundingClientRect().height) }))
        .filter((e) => e.height < 44),
    );
    assert.deepEqual(small, []);
    await shot(page, "list-390");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("Copy command on a plain http address that is not localhost: it copies, and when the browser refuses it shows the command, selected", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab(390);
  // The tests after this one need the changed page unseen.
  await context.route("**/viewed", (route) => route.fulfill({ json: {} }));
  const { data } = await call<{ code: string }>("POST", "/api/login", {});
  const base = `http://${PLAIN_HOST}:${port}`;
  /** What was copied: the browser gives no clipboard to read here. */
  const copied = (): Promise<string | undefined> =>
    page.evaluate(() => (window as Window & { __copied?: string }).__copied);
  await context.addInitScript(() => {
    document.addEventListener("copy", () => {
      const from = document.activeElement;
      (window as Window & { __copied?: string }).__copied =
        from instanceof HTMLTextAreaElement ? from.value : String(document.getSelection());
    });
  });
  const works = async (button: Locator, said: Locator): Promise<void> => {
    assert.deepEqual(await page.evaluate(() => [isSecureContext, typeof navigator.clipboard]), [
      false,
      "undefined",
    ]);
    await button.click();
    await said.waitFor();
    const command = await copied();
    assert.ok(command && command.endsWith(`claude --resume ${CHAT}`), command ?? "nothing copied");
    await page.evaluate(() => (document.execCommand = () => false));
    await button.click();
    const dialog = page.getByRole("dialog", { name: "Copy the command" });
    const field = dialog.getByRole("textbox");
    assert.equal(await field.inputValue(), command);
    assert.deepEqual(
      await field.evaluate((f) => {
        const { selectionStart, selectionEnd } = f as HTMLTextAreaElement;
        return [selectionStart, selectionEnd];
      }),
      [0, command.length],
      "selected",
    );
    const box = await dialog.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390, "it fits a phone");
    await dialog.getByRole("button", { name: "Done" }).click();
    await dialog.waitFor({ state: "detached" });
  };
  try {
    await page.goto(`${base}/?login=${data.code}`);
    const name = /^Copy command.*Tidy the checkout/;
    await works(
      row(page, "Changed page").getByRole("button", { name }),
      page.locator("[data-sonner-toast]", { hasText: "Copied. Paste it in a terminal." }),
    );
    await page.goto(`${base}/s/${ids.changed}`);
    await page.locator(".panel-toggle").click();
    await page.getByRole("button", { name: /^Details/ }).click();
    // What tells untitled chats apart is at the end of the name: it is not cut off.
    const cut = await page.locator(".prop-chat a > span").evaluate((name) => {
      name.textContent = "Untitled chat, 26 Dec 2025 02:30";
      return name.scrollHeight > name.clientHeight + 1 || name.scrollWidth > name.clientWidth;
    });
    assert.equal(cut, false);
    await works(
      page.getByRole("button", { name }),
      page.getByRole("status").getByText("Copied. Paste it in a terminal."),
    );
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("move a page to another project, and one in no repository into a project: Move to project… on the row and on the review page, with Undo", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const DOCK = path.join(WORK, "dock");
  fs.mkdirSync(path.join(DOCK, ".git"), { recursive: true });
  fs.writeFileSync(path.join(DOCK, ".git", "HEAD"), "ref: refs/heads/main\n");
  await seen(await open(writePage(path.join(DOCK, "docs", "d1.html"), "Dock page", "of dock")));
  // The system's temporary folder is in no repository (WORK is in this one's).
  const loose = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-hub-loose-")));
  const id = await open(writePage(path.join(loose, "scratch.html"), "Loose scratch", "no repo"));
  await seen(id);
  const { page, context, problems } = await ownerTab();
  const project = (title: string, name: string) =>
    row(page, title).locator(".row-project", { hasText: name });
  const moveTo = async (name: string): Promise<void> => {
    await page.locator(`${OPEN} [data-cmd="move"]`).press("ArrowRight");
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  try {
    assert.equal(await row(page, "Loose scratch").locator(".row-project").innerText(), "");
    assert.equal(await projectOf(id), null);
    await page.getByRole("button", { name: "More actions for Loose scratch" }).click();
    await moveTo("dock");
    await page
      .locator("[data-sonner-toast]", { hasText: "Moved “Loose scratch” to dock" })
      .waitFor();
    await project("Loose scratch", "dock").waitFor();
    // The project's own list has it now.
    await page.getByRole("combobox", { name: "Project" }).click();
    await page.getByRole("option", { name: "dock" }).click();
    await page.waitForURL(/\?project=/);
    assert.deepEqual((await page.locator(".row-title").allInnerTexts()).sort(), [
      "Dock page",
      "Loose scratch",
    ]);
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" }).click();
    await row(page, "Loose scratch").waitFor({ state: "detached" });
    assert.equal(await projectOf(id), null);

    // A project that is not there yet, by its name; Undo takes it away again.
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.getByRole("button", { name: "More actions for Loose scratch" }).click();
    await moveTo("New project…");
    const ask = page.getByRole("dialog", { name: "New project" });
    await ask.getByRole("textbox").fill("Trips");
    await page.keyboard.press("Enter");
    await project("Loose scratch", "Trips").waitFor();
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute("aria-label")),
      "More actions for Loose scratch",
      "focus is back on the menu's button",
    );
    // The last page out takes the project along; Undo brings both back.
    await page.getByRole("button", { name: "More actions for Loose scratch" }).click();
    await moveTo("dock");
    await project("Loose scratch", "dock").waitFor();
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" }).click();
    await project("Loose scratch", "Trips").waitFor();
    await page.getByRole("combobox", { name: "Project" }).click();
    await page.getByRole("option", { name: "Trips" }).click();
    await page.waitForURL(/\?project=/);
    assert.deepEqual(await page.locator(".row-title").allInnerTexts(), ["Loose scratch"]);
    await page.getByRole("button", { name: "More actions for Loose scratch" }).click();
    await moveTo("No project");
    await row(page, "Loose scratch").waitFor({ state: "detached" });
    assert.equal(await projectOf(id), null);

    // No project crumb before the title of a page without one; the ⋯ menu there moves it too.
    await page.goto(`http://127.0.0.1:${port}/s/${id}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    assert.equal(await crumbLink(page, "shop").count(), 0);
    await page.click(".menu-btn");
    await moveTo("dock");
    await page.locator(".banner", { hasText: "Moved “Loose scratch” to dock" }).waitFor();
    assert.ok(await projectOf(id));
    await crumbLink(page, "dock").waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
    // Out of the way of the tests after this one, which count.
    await call("POST", `/hub/api/page/${id}/archive`, {}, asOwner());
    fs.rmSync(loose, { recursive: true, force: true });
  }
});

test("review header: back to the list, the project's pages, copy switcher keeps the path, Ctrl+K opens another page, next unanswered", async (t) => {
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
    const switcher = page.getByRole("dialog", { name: "Search" });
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
    assert.equal(await focused(), "Search pages, chats and text");
    await page.keyboard.press("Tab");
    assert.equal(await focused(), "All pages");
    await page.keyboard.press("Tab");
    assert.equal(await focused(), "Search pages, chats and text");
    await switcher.getByRole("combobox").fill("Waiting");
    await options.filter({ hasText: "Waiting page" }).first().waitFor();
    await shot(page, "quick-switcher-1280");
    await page.keyboard.press("Enter");
    await page.waitForURL(`**/s/${ids.waiting}`);

    // Next unanswered: the next page of the list with notes no agent answered, at the copy that has them.
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await page.click(".menu-btn");
    await page.click('[data-cmd="next-unanswered"]');
    await page.waitForURL(`**/s/${ids.planFeat}`);

    // The breadcrumb goes to the project's pages; the arrow to all of them.
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await crumb.click();
    await page.waitForURL(/\/\?.*project=/);
    await page.locator(".list h1").waitFor();
    assert.equal(
      (await page.getByRole("combobox", { name: "Project" }).innerText()).trim(),
      "shop",
    );
    await page.goBack();
    await page.getByRole("link", { name: "All pages" }).click();
    await page.waitForURL(`http://127.0.0.1:${port}/`);
    await group(page, "Needs you").waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("the search gives focus back where it was: a button, the frame, the ⋯ menu", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    await page.goto(`http://127.0.0.1:${port}/s/${ids.plan}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    const switcher = page.getByRole("dialog", { name: "Search" });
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
    assert.deepEqual(hubRequests, [], "nothing asked of the owner's lists");
    for (const sel of [
      '[aria-label="Breadcrumb"]',
      '[aria-label^="Worktree copy: "]',
      ".panel-top",
      ".panel-divider",
      ".agent-dot",
      ".bar-nav",
      '[data-cmd="goto"]',
      '[data-cmd="next-unanswered"]',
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
      "/hub/api/pages",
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
        "/hub/api/pages",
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
        .locator(".bar .agent-dot, .bar .share-btn, .bar .hist-btn, .bar .goto-btn")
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
      "Chat",
      "Agent",
      "Updated",
      "Versions",
    ]);
    await page.waitForFunction(() => document.querySelector(".prop-text")?.textContent === "shop");
    assert.equal(await value("Agent"), "Nobody");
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
    assert.deepEqual(await rows.locator(".prop-label").allInnerTexts(), [
      "Status",
      "Project",
      "Chat",
    ]);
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
    assert.equal(await phone.page.locator(".panel .agent-dot").count(), 0);
    // Both folded, the divider is a line only: nothing to drag or focus until a fold is open.
    assert.equal(await phone.page.locator('.panel [role="separator"]').count(), 0);
    assert.equal(await phone.page.locator(".panel-divider[data-static]").count(), 1);
    await shot(phone.page, "review-panel-390");
    await props.click();
    await phone.page.locator(".panel .agent-dot").waitFor();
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

test("Share section: named links with Copy and Revoke, the page as one file, Share… in the menus", async (t) => {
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
  const { page, context, problems } = await ownerTab();
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  try {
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

    // The page as one file: a download that carries no server address.
    const saved = page.waitForEvent("download");
    await share.locator('[data-share="export"]').click();
    const file = await saved;
    assert.match(file.suggestedFilename(), /^sharing.*\.html$/);
    const text = fs.readFileSync(await file.path(), "utf8");
    assert.match(text, /to be shared/);
    assert.doesNotMatch(text, /127\.0\.0\.1/);
    // The ⋯ menu has Share… after Copy link.
    await page.click(".menu-btn");
    await page.locator(`${OPEN} [data-cmd="goto"]`).waitFor();
    const cmds = await menuCmds(page);
    assert.equal(cmds.indexOf("share"), cmds.indexOf("copy-link") + 1);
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

    // The list's row menu: Share… opens the page with the Share section in view.
    await page.goto(`http://127.0.0.1:${port}/`);
    await rowCmd(page, "Sharing page", "share");
    await page.waitForURL(`**/s/${id}`);
    await page.waitForFunction(() => document.activeElement?.id === "panel-share");
    assert.equal(new URL(page.url()).hash, "", "the fragment is dropped");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("review ⋯ → Share… brings the Share section into view (panel closed, and a phone)", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const id = await open(
    writePage(path.join(MAIN, "docs", "anchors.html"), "Anchors page", "anchored"),
  );
  const { page, context, problems } = await ownerTab();
  const phone = await ownerTab(390);
  try {
    await page.goto(`http://127.0.0.1:${port}/s/${id}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    // Panel collapsed first.
    await page.click(".panel-toggle");
    assert.equal(await page.locator(".panel-toggle").getAttribute("aria-expanded"), "false");
    await page.click(".menu-btn");
    await page.locator(`${OPEN} [data-cmd="share"]`).click();
    await page.waitForFunction(() => document.activeElement?.id === "panel-share");
    assert.equal(await page.locator(".panel-toggle").getAttribute("aria-expanded"), "true");

    // A phone: Share… opens the sheet with the section focused.
    await phone.page.goto(`http://127.0.0.1:${port}/s/${id}`);
    await phone.page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await phone.page.click(".menu-btn");
    await phone.page.locator(`${OPEN} [data-cmd="share"]`).click();
    await phone.page.waitForFunction(() => document.activeElement?.id === "panel-share");
    assert.ok(await phone.page.locator("#panel-share").isVisible());
    assert.deepEqual(problems, []);
  } finally {
    await phone.context.close();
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
    await seen(id);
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
    else if (route === "/hub/api/pages") reads.push(route);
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
    assert.match(await page.title(), /^\(\d+\) Pages · austere-axi$/);
    assert.equal(
      await group(page, "Needs you").locator(".page-row").count(),
      base,
      "as many as the list has under Needs you, a page with no project among them",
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
      predicate: (r) => new URL(r.url()).pathname === "/hub/api/pages",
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
    await page.route("**/hub/api/pages", (route) => route.abort());
    const failedOnce = page.waitForEvent("requestfailed", {
      predicate: (r) => new URL(r.url()).pathname === "/hub/api/pages",
    });
    await heldNote("h", "while a read of the lists failed");
    await failedOnce;
    await page.unroute("**/hub/api/pages");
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
    await page.getByRole("link", { name: "All pages" }).click();
    await row(page, "Watch C").locator(".row-title").click();
    await page.waitForURL(`**/s/${made.c}`);
    await page.frameLocator(".frame").locator('[data-oui-id="intro"]').waitFor();
    await heldNote("c", "while the owner looked at the page");
    await waitForCount(page, base + 4);
    assert.match(await page.title(), /^\(\d+\) Watch C · austere$/, "a page's title counts too");
    assert.equal((await raised()).length, 3, "none for the page on screen");

    // The owner's own change: archiving page A and undoing it brings it back to Needs you, with no notification, also
    // after the pulse has seen the writes.
    await page.getByRole("link", { name: "All pages" }).click();
    await rowCmd(page, "Watch A", "archive");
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
    });
    await context.route("**/hub/api/pulse", async (route) => {
      if (held) asksHeld++;
      await held;
      await route.fulfill({ json: { tick: tickNow, run: "t" } });
      answers++;
    });
    await context.route("**/hub/api/pages", (route) => {
      if (!failing) return route.continue();
      failed++;
      return route.abort();
    });
  });
  let release = (): void => {};
  try {
    await group(page, "Needs you").locator(".row-title", { hasText: "Watch R1" }).waitFor();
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
      predicate: (r) => new URL(r.url()).pathname === "/hub/api/pages",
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
    const reads = { settings: 0, pages: 0 };
    page.on("request", (r) => {
      const route = new URL(r.url()).pathname;
      if (route === "/hub/api/settings") reads.settings++;
      else if (route === "/hub/api/pages") reads.pages++;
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
      () => reads.settings > before.settings && reads.pages > before.pages,
      10_000,
      () =>
        `reads after the first answer: ${JSON.stringify(reads)}, from ${JSON.stringify(before)}`,
    );
    await page.waitForTimeout(1000);
    assert.deepEqual(
      reads,
      { settings: before.settings + 1, pages: before.pages + 1 },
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
    assert.match(await page.title(), /Settings · austere-axi$/);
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
  // A server of its own: it idles out after 6 s without use, and its tabs ask the pulse every 200 ms.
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
  let child = start({ AUSTERE_AXI_IDLE_TIMEOUT_MS: "6000" });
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
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((r) => child.once("exit", r));
      child.kill();
      await gone;
    }
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
