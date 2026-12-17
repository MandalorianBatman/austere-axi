// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): the hub shell in cloud mode
// (boot `mode: "cloud"`), against a stub of austere-cloud's `/hub/api` typed by src/shared/hub-api.ts. The hub's Pages rows
// with People, Notes and Expires, and its sidebar; the Pages and Shared views only (nothing a machine holds is asked for); the People
// dialog (grant, revoke, refusals); the account footer with Sign out; the empty states; a phone. Set CLOUD_HUB_SHOTS
// to a folder to keep screenshots.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import type {
  GrantResult,
  GrantsResponse,
  HubBoot,
  PagesResponse,
  ProjectsResponse,
  SearchResponse,
  SharedResponse,
  ShellPage,
  CloudUngrouped,
} from "../../src/shared/hub-api.ts";
import { freePort } from "../port.ts";

const DAY = 86_400_000;
const NOW = Date.now();
/** When a page expires, by the calendar the rows count in (the browser's zone is this process's): noon `n` days from
 * today, or for 0 halfway from now to midnight. */
const expiresIn = (n: number): number =>
  n === 0
    ? NOW + (new Date(NOW).setHours(24, 0, 0, 0) - NOW) / 2
    : new Date(NOW).setHours(24 * n + 12, 0, 0, 0);
const UNGROUPED: CloudUngrouped = "~ungrouped";
const ME = { email: "olga@example.com", name: "Olga Ruiz" };
let port: number;
let server: http.Server;
let browser: Browser;
let skipReason: string | undefined;
/** Every route the shell asked for, "METHOD /path". */
const asked: string[] = [];
let boot: HubBoot;
let owned: ShellPage[];
let grants: Map<string, { email: string; added_at: number }[]>;
let shared: SharedResponse;
// The theme switch's saves, and what the stub answers them.
const themeSaves: unknown[] = [];
let themeAnswer: { status: number; body: unknown } = { status: 200, body: { ok: true } };

function shellPage(
  id: string,
  title: string | null,
  project: string,
  rel: string,
  days: number,
  notes: number,
): ShellPage {
  const ungrouped = project === "";
  return {
    id,
    project_id: ungrouped ? UNGROUPED : project,
    project: ungrouped ? "Ungrouped" : project,
    rel_path: rel,
    title,
    updated_at: NOW,
    activity: NOW,
    open_id: id,
    copies: [],
    unanswered: 0,
    addressed: 0,
    held: 0,
    attach: "off",
    needs_you: false,
    changed: 0,
    failed: 0,
    waiting_on_agent: false,
    taker: null,
    run_active: false,
    group: "quiet",
    cloud: { expires_at: expiresIn(days), notes, people: grants.get(id)?.length ?? 0 },
  };
}

function seed(): void {
  boot = { version: "0.test", home: "", sep: "/", mode: "cloud", account: ME };
  grants = new Map([
    ["aaaa11112222", [{ email: "ana@example.com", added_at: NOW - 2 * DAY }]],
    ["cccc33334444", []],
  ]);
  owned = [
    shellPage("aaaa11112222", "Checkout plan", "shop", "docs/plan.html", 29, 4),
    shellPage("bbbb22223333", "Pricing review", "shop", "docs/pricing.html", 2, 0),
    shellPage("cccc33334444", null, "", "", 0, 1),
    // A public page, with the date the service gives it.
    {
      ...shellPage("eeee55556666", "Public guide", "shop", "docs/guide.html", 0, 0),
      cloud: { expires_at: Date.UTC(9999, 0, 1), notes: 0, people: 0, public: true },
    },
  ];
  shared = {
    pages: [
      {
        id: "dddd44445555",
        title: "Q3 rollout plan",
        owner: "Ana Ruiz",
        expires_at: expiresIn(12),
      },
    ],
  };
}

function projects(): ProjectsResponse {
  const by = new Map<string, ShellPage[]>();
  for (const p of owned) {
    const id = p.project_id ?? "";
    by.set(id, [...(by.get(id) ?? []), p]);
  }
  return {
    projects: [...by].map(([id, list]) => ({
      id,
      name: list[0].project ?? "",
      roots: [],
      same_as: null,
      pages: list.length,
      unanswered: 0,
      needs_you: 0,
    })),
  };
}

function send(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  type = "application/json",
): void {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function grantsOf(id: string): GrantsResponse {
  return { owner: ME.email, grants: grants.get(id) ?? [], limit: 100 };
}

function route(req: http.IncomingMessage, res: http.ServerResponse, body: string): void {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
  asked.push(`${req.method} ${url.pathname}`);
  const p = url.pathname;
  if (p === "/favicon.ico") return send(res, 204, "");
  if (p === "/") {
    return send(
      res,
      200,
      `<!doctype html><html lang="en" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>austere cloud</title>
<link rel="stylesheet" href="/__austere/chrome/shell.css"><script>window.__AUSTERE_HUB__=${JSON.stringify(boot)}</script>
<script src="/__austere/chrome/shell.js" defer></script></head><body></body></html>`,
      "text/html",
    );
  }
  const asset = /^\/__austere\/chrome\/(shell\.(?:js|css))$/.exec(p);
  if (asset) {
    const type = asset[1].endsWith(".js") ? "text/javascript" : "text/css";
    return send(res, 200, fs.readFileSync(path_(asset[1])), type);
  }
  if (p === "/hub/api/projects") return send(res, 200, projects());
  if (p === "/hub/api/pages") {
    const want = url.searchParams.get("project") ?? "";
    const list = want ? owned.filter((x) => x.project_id === want || x.project === want) : owned;
    const out: PagesResponse = {
      view: "open",
      project: want
        ? { id: list[0]?.project_id ?? "", name: list[0]?.project ?? want, ref: want }
        : null,
      pages: list,
      counts: { open: list.length, everything: list.length, archived: 0, checked: 0 },
    };
    return send(res, 200, out);
  }
  if (p === "/hub/api/shared") return send(res, 200, shared);
  if (p === "/hub/api/settings/appearance" && req.method === "POST") {
    themeSaves.push(JSON.parse(body || "{}"));
    return send(res, themeAnswer.status, themeAnswer.body);
  }
  if (p === "/hub/api/search") {
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const out: SearchResponse = {
      q,
      pages: owned.filter((x) => (x.title ?? "").toLowerCase().includes(q)),
      parts: [],
    };
    return send(res, 200, out);
  }
  const g = /^\/hub\/api\/pages\/([^/]+)\/grants(\/remove)?$/.exec(p);
  if (g) {
    if (!owned.some((x) => x.id === g[1])) return send(res, 404, { error: "page not found" });
    if (req.method === "GET") return send(res, 200, grantsOf(g[1]));
    const email = String((JSON.parse(body || "{}") as { email?: unknown }).email ?? "");
    if (!/^[^\s@]+@[^\s@]+$/.test(email))
      return send(res, 400, { error: "email must be an email address" });
    const list = grants.get(g[1]) ?? [];
    let status: GrantResult["status"];
    if (g[2]) {
      grants.set(
        g[1],
        list.filter((x) => x.email !== email),
      );
      status = "revoked";
    } else if (list.some((x) => x.email === email)) status = "exists";
    else {
      grants.set(g[1], [...list, { email, added_at: Date.now() }]);
      status = "granted";
    }
    for (const x of owned) if (x.cloud) x.cloud.people = grants.get(x.id)?.length ?? 0;
    return send(res, 200, { ...grantsOf(g[1]), status } satisfies GrantResult);
  }
  send(res, 404, { error: "not found" });
}

const path_ = (f: string): string => path.join("dist", "chrome", f);

before(async () => {
  for (const f of ["chrome/shell.js", "chrome/shell.css"]) {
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
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => route(req, res, body));
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
});

after(async () => {
  await browser?.close();
  server?.close();
});

async function tab(
  width = 1280,
  setup?: () => void,
  touch = false,
): Promise<{ page: Page; context: BrowserContext; problems: string[] }> {
  seed();
  setup?.();
  asked.length = 0;
  const context = await browser.newContext({
    viewport: { width, height: width > 500 ? 900 : 844 },
    // The rows count expiry days in the browser's zone; the stub's dates are in this process's (expiresIn).
    timezoneId: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(touch ? { hasTouch: true, isMobile: true } : {}),
  });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console error: ${m.text()}`);
  });
  await page.goto(`http://127.0.0.1:${port}/`);
  await page
    .locator("h1", { hasText: "Pages" })
    .waitFor({ timeout: 10_000 })
    .catch(async (err: Error) => {
      throw new Error(
        `${err.message}\n${problems.join("\n")}\n${(await page.locator("body").innerText()).slice(0, 400)}`,
      );
    });
  return { page, context, problems };
}

async function shot(page: Page, name: string, fullPage = true): Promise<void> {
  if (process.env.CLOUD_HUB_SHOTS) {
    // A dialog fades in.
    if (!fullPage) await page.waitForTimeout(500);
    await page.screenshot({
      path: path.join(process.env.CLOUD_HUB_SHOTS, `${name}.png`),
      fullPage,
    });
  }
}

const noHScroll = (page: Page): Promise<number> =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

// As long as the service's public link: its host, /read/ and a 22-character page id. The stub's host is shorter.
const SERVICE_LINK = "austere.blundertech.com/read/Xq7Rk2mWp0LfT9vB3nHs1A";
// A host long enough that the link wraps in the dialog at any width.
const LONG_LINK =
  "pages.reviews.a-much-longer-company-name.example.com/read/Xq7Rk2mWp0LfT9vB3nHs1A";

/**
 * The open People dialog's public link and its Copy: the dialog's width, the lines the link takes, both heights, and
 * how far the dialog scrolls sideways. `text` stands in for the link (the box's text only; Copy still copies the real
 * one).
 */
function publicLinkFit(
  page: Page,
  text?: string,
): Promise<{ dialog: number; lines: number; link: number; copy: number; over: number }> {
  return page.evaluate((text) => {
    const d = document.querySelector<HTMLElement>("[role=dialog]")!;
    const code = d.querySelector<HTMLElement>(".public-url")!;
    if (text !== undefined) code.textContent = text;
    const copy = d.querySelector<HTMLElement>("button[aria-label='Copy public link']")!;
    const range = document.createRange();
    range.selectNodeContents(code);
    return {
      dialog: d.getBoundingClientRect().width,
      lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size,
      link: code.getBoundingClientRect().height,
      copy: copy.getBoundingClientRect().height,
      over: d.scrollWidth - d.clientWidth,
    };
  }, text);
}

test("the hub's rows and sidebar, with People, Notes and Expires; Pages and Shared only; links go to /p/<id>; nothing a machine holds is asked for", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await tab();
  try {
    const side = page.getByRole("complementary", { name: "Sidebar" });
    // The account's projects, then the pages shared with it, as a page's own sidebar lists them; that group opens Shared.
    await side.locator(".proj-link", { hasText: "Shared with you" }).waitFor();
    assert.deepEqual(
      (await side.locator(".proj-link").allInnerTexts()).map((x) => x.trim()),
      ["shop", "Ungrouped", "Shared with you"],
    );
    assert.equal(
      await side.locator(".proj-link", { hasText: "Shared with you" }).getAttribute("href"),
      "/?view=shared",
    );
    assert.deepEqual(
      (await side.getByRole("list", { name: "Views" }).getByRole("link").allInnerTexts()).map((x) =>
        x.trim(),
      ),
      ["Pages", "Shared"],
      "no Inbox, Notes, Runs or Settings",
    );
    // The sidebar as the hub draws it: each project's page count, each page with its status icon and time, and
    // "All projects" under them. No ⋯ there, and nothing to drag onto a project.
    assert.deepEqual(await side.locator(".proj-count [aria-hidden]").allInnerTexts(), [
      "3",
      "1",
      "1",
    ]);
    assert.equal(
      await side.getByRole("link", { name: /Q3 rollout plan/ }).getAttribute("href"),
      "/p/dddd44445555",
    );
    const sideRow = side.getByRole("link", { name: /Pricing review/ });
    assert.equal(await sideRow.getAttribute("href"), "/p/bbbb22223333");
    assert.equal(await sideRow.locator("time").innerText(), "now");
    assert.equal(await sideRow.getByRole("img", { name: "Nothing for you to do" }).count(), 1);
    assert.equal(await side.getByRole("link", { name: /Untitled page/ }).count(), 1);
    assert.equal(
      await side.getByRole("link", { name: "All projects" }).getAttribute("href"),
      "/?view=pages",
    );
    assert.equal(await side.locator(".row-menu-btn").count(), 0);
    assert.equal(await page.locator('[draggable="true"]').count(), 0);
    assert.equal(
      await page
        .locator(".cloud-row")
        .getByRole("link", { name: "Checkout plan" })
        .getAttribute("href"),
      "/p/aaaa11112222",
    );
    // The hub's Pages rows, under its column header: Project, then People, Notes and Expires where the hub has
    // Updated. Expires is short, the date on hover, amber from 3 days out.
    assert.match(
      await page.locator(".colh").innerText(),
      /^Page\s+Project\s+People\s+Notes\s+Expires$/,
    );
    const row = page.locator(".cloud-row", { hasText: "Pricing review" });
    assert.equal(await row.locator(".pj-cell").innerText(), "shop");
    assert.equal(
      await row.getByRole("button", { name: "People who can open Pricing review: 0" }).count(),
      1,
    );
    assert.equal(await row.locator(".c-notes").textContent(), "–No notes");
    assert.equal(await row.locator(".when").textContent(), "Expires in 2 days");
    assert.match((await row.locator(".when").getAttribute("class")) ?? "", /\bsoon\b/);
    const untitled = page.locator(".cloud-row", { hasText: "Untitled page" });
    assert.equal(await untitled.locator(".when").textContent(), "Expires today");
    assert.equal(await untitled.locator(".pj-cell").innerText(), "", "Ungrouped: no Project cell");
    const checkout = page.locator(".cloud-row", { hasText: "Checkout plan" });
    assert.equal(await checkout.locator(".c-notes").textContent(), "4 notes");
    assert.equal(await checkout.locator(".when").textContent(), "Expires in 29 days");
    assert.match(
      (await checkout.locator(".when").getAttribute("title")) ?? "",
      /^Expires \d{1,2} [A-Z][a-z]{2} \d{4}$/,
    );
    assert.doesNotMatch((await checkout.locator(".when").getAttribute("class")) ?? "", /\bsoon\b/);
    // A row's ⋯: Open, Copy link and People… only (no Move to project…, nothing a machine holds), then the expiry
    // date, which the ⋯ hides on hover.
    await row.hover();
    await row.getByRole("button", { name: "More actions for Pricing review" }).click();
    const menu = page.getByRole("menu");
    assert.deepEqual(
      (await menu.getByRole("menuitem").allInnerTexts()).map((x) => x.split("\n")[0].trim()),
      ["Open", "Copy link", "People…"],
    );
    assert.equal(
      await menu.getByRole("menuitem", { name: /Open/ }).getAttribute("href"),
      "/p/bbbb22223333",
    );
    assert.equal(
      await menu.locator(".menu-note").innerText(),
      await row.locator(".when").getAttribute("title"),
    );
    // Copy link copies the page's address on this origin, and a toast says so.
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: `http://127.0.0.1:${port}`,
    });
    await menu.getByRole("menuitem", { name: /Copy link/ }).click();
    await menu.waitFor({ state: "detached" });
    await page.locator("[data-sonner-toast]", { hasText: "Link is copied." }).waitFor();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      `http://127.0.0.1:${port}/p/bbbb22223333`,
    );
    // A public page: People says so (its accounts are for when it is invite-only), Expires says it never does (the
    // service's year-9999 date is no count of days), and its ⋯ copies the link to share, /read/<id>. Its review page
    // is still Open.
    const publicRow = page.locator(".cloud-row", { hasText: "Public guide" });
    const publicPeople = publicRow.getByRole("button", {
      name: "Public. People who can open Public guide when it is invite-only: 0",
    });
    assert.equal(await publicPeople.innerText(), "Public");
    assert.equal(await page.locator(".pages-list").getByText("Public", { exact: true }).count(), 1);
    const never = publicRow.locator(".when");
    assert.equal(await never.textContent(), "Does not expirenever");
    assert.equal(await never.getAttribute("title"), "Does not expire");
    assert.doesNotMatch((await never.getAttribute("class")) ?? "", /\bsoon\b/);
    assert.equal(await publicRow.locator("time").count(), 0);
    await publicRow.hover();
    await publicRow.getByRole("button", { name: "More actions for Public guide" }).click();
    const publicMenu = page.getByRole("menu");
    assert.deepEqual(
      (await publicMenu.getByRole("menuitem").allInnerTexts()).map((x) => x.split("\n")[0].trim()),
      ["Open", "Copy public link", "People…"],
    );
    assert.equal(
      await publicMenu.getByRole("menuitem", { name: /Open/ }).getAttribute("href"),
      "/p/eeee55556666",
    );
    assert.equal(await publicMenu.locator(".menu-note").innerText(), "Does not expire");
    await publicMenu.getByRole("menuitem", { name: /Copy public link/ }).click();
    await publicMenu.waitFor({ state: "detached" });
    await page.locator("[data-sonner-toast]", { hasText: "Public link is copied." }).waitFor();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      `http://127.0.0.1:${port}/read/eeee55556666`,
    );
    // Account footer: who, and Sign out as a form POST.
    const foot = side.locator(".account");
    assert.match(await foot.innerText(), /Olga Ruiz\s+olga@example\.com/);
    assert.equal(await foot.locator("form").getAttribute("action"), "/auth/logout");
    assert.equal((await foot.locator("form").getAttribute("method"))?.toLowerCase(), "post");
    const local = asked.filter((r) =>
      /\/hub\/api\/(inbox|notes|runs|settings|people|page\/)/.test(r),
    );
    assert.deepEqual(local, [], "no local-only route is read");
    assert.equal(await noHScroll(page), 0);
    await shot(page, "cloud-pages-1280");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("a project link narrows to its pages; search reads titles", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await tab();
  try {
    await page
      .getByRole("complementary", { name: "Sidebar" })
      .locator(".proj-link", { hasText: "Ungrouped" })
      .click();
    await page.getByText("1 page in Ungrouped").waitFor();
    assert.equal(await page.locator(".cloud-row").count(), 1);
    // The header's project picker names it; it lists every project and All projects.
    const picker = page.locator(".view-h .filter");
    assert.equal((await picker.innerText()).trim(), "Ungrouped");
    await picker.click();
    assert.deepEqual(
      (await page.getByRole("menuitemradio").allInnerTexts()).map((x) => x.trim()),
      ["All projects", "shop", "Ungrouped"],
    );
    await page.getByRole("menuitemradio", { name: "All projects" }).click();
    await page.getByText("4 pages in 2 projects").waitFor();
    await page.getByRole("searchbox").fill("pricing");
    // While the answer loads the h1 says Search alone; the answer's query shows in it once the answer is drawn.
    await page.locator("h1 q", { hasText: "pricing" }).waitFor();
    assert.deepEqual(await page.locator(".row-title").allInnerTexts(), ["Pricing review"]);
    assert.equal(await page.locator(".view-h .summary").innerText(), "1 page");
    // Pages is the one view by project: a result's project opens it, narrowed.
    await page.locator(".cloud-row .pj-cell").getByRole("link", { name: "shop" }).click();
    await page.locator("h1", { hasText: "Pages" }).waitFor();
    await page.getByText("3 pages in shop").waitFor();
    // From Shared, the sidebar's All projects and a project open Pages too.
    const side = page.getByRole("complementary", { name: "Sidebar" });
    await side.getByRole("link", { name: "Shared", exact: true }).click();
    await page.locator("h1", { hasText: "Shared with you" }).waitFor();
    // Shared is not by project: the project Pages was narrowed to is not the current one there.
    assert.equal(await side.locator(".proj-link[aria-current]").count(), 0);
    await side.getByRole("link", { name: "All projects" }).click();
    await page.getByText("4 pages in 2 projects").waitFor();
    assert.equal(new URL(page.url()).searchParams.get("project") ?? "", "");
    await side.getByRole("link", { name: "Shared", exact: true }).click();
    await page.locator("h1", { hasText: "Shared with you" }).waitFor();
    await side.locator(".proj-link", { hasText: "shop" }).click();
    await page.getByText("3 pages in shop").waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("the sidebar lists a project's first 5 pages, then Show N more, which opens Pages by that project", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await tab();
  try {
    for (let i = 0; i < 6; i++)
      owned.push(shellPage(`ffff0000000${i}`, `Extra page ${i}`, "shop", `docs/x${i}.html`, 9, 0));
    await page.reload();
    const side = page.getByRole("complementary", { name: "Sidebar" });
    const shop = side.locator(".proj", { has: page.locator(".proj-link", { hasText: "shop" }) });
    await shop.locator(".more-pages").waitFor();
    assert.equal(await shop.locator(".proj-count [aria-hidden]").innerText(), "9");
    assert.equal(await shop.locator(".inbox-row").count(), 5);
    const more = shop.getByRole("link", { name: "Show 4 more" });
    assert.equal(await more.getAttribute("href"), "/?view=pages&project=shop");
    await more.click();
    await page.getByText("9 pages in shop").waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("a page titled only with spaces is named by its file, in the list and the sidebar alike", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await tab(1280, () => {
    owned.push(shellPage("gggg77778888", "   ", "shop", "docs/blank.html", 9, 0));
  });
  try {
    const row = page.locator('.cloud-row[data-page="gggg77778888"]');
    assert.equal(await row.locator(".row-title").innerText(), "blank.html");
    const side = page.getByRole("complementary", { name: "Sidebar" });
    assert.equal(
      await side.locator(".inbox-row", { hasText: "blank.html" }).count(),
      1,
      "the sidebar's row has the same name",
    );
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("People: grant, an existing email, a bad email, revoke; the table's count follows", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await tab();
  try {
    const row = page.locator(".cloud-row", { hasText: "Pricing review" });
    await row.getByRole("button", { name: /People who can open Pricing review/ }).click();
    const dialog = page.getByRole("dialog", { name: "People" });
    await dialog.getByText("No accounts granted.").waitFor();
    assert.equal(await dialog.getByRole("row", { name: /olga@example\.com Owner/ }).count(), 1);
    assert.match(
      await dialog.innerText(),
      /Invite links you make with the CLI are not listed here\./,
    );
    const email = dialog.getByLabel("Grant access by email");
    assert.equal(await email.getAttribute("autocomplete"), "off");
    await email.fill("Bo@Example.com");
    await dialog.getByRole("button", { name: "Grant" }).click();
    await dialog
      .getByRole("status")
      .filter({ hasText: "Access granted. They open the page after they sign in with that email." })
      .waitFor();
    await dialog.getByRole("button", { name: "Revoke access for bo@example.com" }).waitFor();
    await email.fill("bo@example.com");
    await dialog.getByRole("button", { name: "Grant" }).click();
    await dialog
      .getByRole("status")
      .filter({ hasText: "That email already has access." })
      .waitFor();
    await email.fill("not an email");
    await dialog.getByRole("button", { name: "Grant" }).click();
    await dialog
      .getByRole("alert")
      .filter({ hasText: "Enter an email address, like name@example.com." })
      .waitFor();
    assert.equal(await email.getAttribute("aria-invalid"), "true");
    await shot(page, "cloud-people-1280", false);
    await dialog.getByRole("button", { name: "Revoke access for bo@example.com" }).click();
    await dialog
      .getByRole("status")
      .filter({ hasText: "Access revoked. Any tab they have open on this page loses access now." })
      .waitFor();
    assert.equal(await dialog.getByRole("button", { name: /^Revoke access/ }).count(), 0);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    // Focus goes back to the People button.
    await page.waitForFunction(
      () =>
        document.activeElement
          ?.getAttribute("aria-label")
          ?.startsWith("People who can open Pricing review"),
      null,
      {
        timeout: 5000,
      },
    );
    // The row's ⋯ has People… too (on a phone the button is a bare count): the same dialog, by keyboard, and focus
    // goes back to the ⋯, the menu item having gone.
    await row.hover();
    await row.getByRole("button", { name: "More actions for Pricing review" }).click();
    await page.getByRole("menuitem", { name: "People…" }).focus();
    await page.keyboard.press("Enter");
    await dialog.getByText("No accounts granted.").waitFor();
    await page.waitForFunction(() => !!document.activeElement?.closest("[role=dialog]"), null, {
      timeout: 5000,
    });
    await dialog.getByLabel("Grant access by email").fill("cy@example.com");
    await dialog.getByRole("button", { name: "Grant" }).click();
    await dialog.getByRole("button", { name: "Revoke access for cy@example.com" }).waitFor();
    await dialog.getByRole("button", { name: "Revoke access for cy@example.com" }).click();
    await dialog.getByText("No accounts granted.").waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute("aria-label") === "More actions for Pricing review",
      null,
      { timeout: 5000 },
    );
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).pointerEvents), "auto");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("People of a public page: anyone can open it, its link to copy, and the accounts are for when it is invite-only", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await tab();
  try {
    await page
      .locator(".cloud-row", { hasText: "Public guide" })
      .getByRole("button", {
        name: /^Public\. People who can open Public guide when it is invite-only/,
      })
      .click();
    const dialog = page.getByRole("dialog", { name: "People" });
    await dialog.getByText("No accounts granted.").waitFor();
    assert.match(
      await dialog.innerText(),
      /Public guide is public: anyone can find it and read it at this link\.\s+127\.0\.0\.1:\d+\/read\/eeee55556666\s+Copy\s+When it is invite-only, these accounts can open it:/,
    );
    // Copy says so in the dialog: the modal hides the page's toasts from screen readers.
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: `http://127.0.0.1:${port}`,
    });
    await dialog.getByRole("button", { name: "Copy public link" }).click();
    await dialog
      .getByRole("status")
      .filter({ hasText: /^Public link is copied\.$/ })
      .waitFor();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      `http://127.0.0.1:${port}/read/eeee55556666`,
    );
    await dialog.getByLabel("Grant access by email").fill("bo@example.com");
    await dialog.getByRole("button", { name: "Grant" }).click();
    await dialog
      .getByRole("status")
      .filter({ hasText: /^Access granted\.$/ })
      .waitFor();
    await dialog.getByRole("button", { name: "Revoke access for bo@example.com" }).click();
    await dialog
      .getByRole("status")
      .filter({ hasText: /^Access revoked\.$/ })
      .waitFor();
    await shot(page, "cloud-people-public-1280", false);
    // At desktop the dialog is wider than the hub's others (--dialog-w-people), for the service's link on one line
    // beside Copy, the two 32px tall. A longer link wraps, and Copy grows with it.
    for (const [text, lines] of [
      [undefined, 1],
      [SERVICE_LINK, 1],
      [LONG_LINK, 2],
    ] as const) {
      const fit = await publicLinkFit(page, text);
      const at = text ?? "the stub's link";
      assert.equal(fit.dialog, 520, at);
      assert.equal(fit.lines, lines, `${at}: lines`);
      assert.equal(fit.over, 0, `${at}: the dialog scrolls sideways`);
      assert.ok(Math.abs(fit.link - fit.copy) < 1, `${at}: link ${fit.link}px, Copy ${fit.copy}px`);
      if (lines === 1) assert.equal(Math.round(fit.copy), 32, at);
      else assert.ok(fit.copy > 32, `${at}: Copy ${fit.copy}px beside a wrapped link`);
    }
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("a page at the grant limit says so", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context } = await tab();
  try {
    grants.set(
      "bbbb22223333",
      Array.from({ length: 100 }, (_, i) => ({ email: `u${i}@example.com`, added_at: NOW })),
    );
    // The stub refuses the 101st the way the Worker does (a 400); the dialog explains it.
    await page.route("**/hub/api/pages/bbbb22223333/grants", async (r) => {
      if (r.request().method() === "POST")
        return r.fulfill({ status: 400, json: { error: "a page may have at most 100 grants" } });
      return r.continue();
    });
    await page
      .locator(".cloud-row", { hasText: "Pricing review" })
      .getByRole("button", { name: /People/ })
      .click();
    const dialog = page.getByRole("dialog", { name: "People" });
    await dialog.getByRole("button", { name: "Revoke access for u99@example.com" }).waitFor();
    await dialog.getByLabel("Grant access by email").fill("late@example.com");
    await dialog.getByRole("button", { name: "Grant" }).click();
    await dialog
      .getByRole("alert")
      .filter({ hasText: "This page has 100 grants, the most it can have. Revoke one first." })
      .waitFor();
  } finally {
    await context.close();
  }
});

test("Shared with you: title, owner, expiry; its empty text names the account", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await tab();
  try {
    await page
      .getByRole("complementary", { name: "Sidebar" })
      .getByRole("link", { name: "Shared", exact: true })
      .click();
    await page.locator("h1", { hasText: "Shared with you" }).waitFor();
    assert.match(await page.locator(".colh").innerText(), /^Page\s+Owner\s+Expires$/);
    const row = page.locator(".cloud-row", { hasText: "Q3 rollout plan" });
    assert.equal(await row.locator(".pj-cell").textContent(), "Owner Ana Ruiz");
    assert.equal(await row.locator(".when").textContent(), "Expires in 12 days");
    assert.equal(
      await row.getByRole("link", { name: "Q3 rollout plan" }).getAttribute("href"),
      "/p/dddd44445555",
    );
    // Tomorrow by the calendar, whatever the hour; an owner the service does not know is "–", as an empty Notes cell
    // is, and on two lines that row is as tall as one with an owner.
    shared.pages.push(
      { id: "ffff77778888", title: "Launch checklist", owner: null, expires_at: expiresIn(1) },
      // A public page shared with the account: the service sends its year-9999 date, and no flag.
      {
        id: "abab12121212",
        title: "Open handbook",
        owner: "Ben Ode",
        expires_at: Date.UTC(9999, 0, 1),
      },
    );
    await page.reload();
    const next = page.locator(".cloud-row", { hasText: "Launch checklist" });
    assert.equal(await next.locator(".when").textContent(), "Expires tomorrow");
    assert.match((await next.locator(".when").getAttribute("class")) ?? "", /\bsoon\b/);
    assert.equal(await next.locator(".pj-cell").textContent(), "–Owner unknown");
    // The ring keeps the hub's row shape; it says nothing of someone else's page.
    assert.equal(await row.locator(".status").getAttribute("aria-hidden"), "true");
    // It never expires: no count of days, and its ⋯ says so. Someone else's page has no People….
    const lasting = page.locator(".cloud-row", { hasText: "Open handbook" });
    assert.equal(await lasting.locator(".when").textContent(), "Does not expirenever");
    await lasting.hover();
    await lasting.getByRole("button", { name: "More actions for Open handbook" }).click();
    assert.deepEqual(
      (await page.getByRole("menu").getByRole("menuitem").allInnerTexts()).map((x) =>
        x.split("\n")[0].trim(),
      ),
      ["Open", "Copy link"],
    );
    assert.equal(await page.getByRole("menu").locator(".menu-note").innerText(), "Does not expire");
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 520, height: 800 });
    await page.waitForTimeout(100);
    const heights = await page
      .locator(".cloud-row")
      .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
    assert.ok(heights[0] > 44, "two lines at 520px");
    assert.deepEqual(new Set(heights).size, 1, `Shared rows of different heights: ${heights}`);
    shared.pages = [];
    await page.reload();
    await page
      .getByText(
        "Nothing shared with you yet. When an owner grants olga@example.com, the page shows up here.",
      )
      .waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("no pages: the empty state shows the login and publish commands and the install guide", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await tab();
  try {
    owned = [];
    await page.reload();
    await page.getByRole("heading", { name: "No pages yet." }).waitFor();
    assert.match(
      await page.locator("#content").innerText(),
      /Pages you publish while the CLI is signed in as olga@example\.com show up here\./,
    );
    assert.deepEqual(await page.locator(".cloud-empty code").allInnerTexts(), [
      "austere-axi cloud login",
      "austere-axi publish <file>",
    ]);
    assert.match(
      (await page
        .getByRole("link", { name: "New to austere-axi? Install guide" })
        .getAttribute("href")) ?? "",
      /docs\/install\.md$/,
    );
    await shot(page, "cloud-empty-1280");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("a row keeps its title readable at every width: one line where it fits, else two", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await tab();
  try {
    owned.push(
      shellPage(
        "ffff66667777",
        "A page title long enough to need most of a row on any window",
        "shop",
        "docs/long.html",
        5,
        12,
      ),
    );
    await page.reload();
    await page.locator(".cloud-row").first().waitFor();
    const long = page.locator('.cloud-row[data-page="ffff66667777"]');
    // 768 to 1000: the sidebar is open beside the list; 481 to 767: a drawer, but not yet a phone.
    for (const width of [481, 520, 600, 631, 640, 700, 711, 712, 768, 800, 900, 961, 962, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(100);
      // The long row hovered: below 768px its ⋯ shows anyway; from 768px hover brings it in the expiry's place.
      await long.locator(".row-title").hover();
      const m = await page.evaluate(() => {
        const rows = [...document.querySelectorAll<HTMLElement>(".cloud-row")];
        const list = document
          .querySelector<HTMLElement>(".cloud-list")!
          .getBoundingClientRect().width;
        const box = (sel: string): DOMRect =>
          document
            .querySelector(`.cloud-row[data-page="ffff66667777"] ${sel}`)!
            .getBoundingClientRect();
        const dots = box(".row-menu-btn");
        const glyph = box(".row-menu-btn svg");
        const when = box(".when");
        const title = box(".row-title");
        return {
          list,
          // The long row's title and expiry against its ⋯: how far each ends left of the ⋯'s box (a negative number
          // runs under it), and how far the ⋯'s glyph is from the expiry's middle, and below the title's line.
          clear: [Math.round(dots.left - title.right), Math.round(dots.left - when.right)],
          offExpiry: Math.round((glyph.top + glyph.bottom) / 2 - (when.top + when.bottom) / 2),
          belowTitle: Math.round(dots.top - title.bottom),
          // The narrowest title the row cut short (one shown whole is as wide as it needs).
          narrowest: Math.min(
            ...rows.map((r) => {
              const t = r.querySelector<HTMLElement>(".row-title")!;
              return t.scrollWidth > t.clientWidth + 1 ? t.getBoundingClientRect().width : Infinity;
            }),
          ),
          twoLines: rows.every((r) => r.getBoundingClientRect().height > 44),
          oneLine: rows.every((r) => r.getBoundingClientRect().height < 44),
          over: rows.filter((r) => r.scrollWidth > r.clientWidth + 1).length,
          head: getComputedStyle(document.querySelector(".cloud-colh")!).display !== "none",
          // Two lines: how far each second line starts from its title (an Ungrouped page's too).
          under: rows.map(
            (r) =>
              r.querySelector(".l2")!.getBoundingClientRect().left -
              r.querySelector(".row-title")!.getBoundingClientRect().left,
          ),
          // How far each People button (a public page's says Public, wider than a count) ends before its Notes.
          peopleClear: rows.flatMap((r) => {
            const notes = r.querySelector(".c-notes")!.getBoundingClientRect();
            if (!notes.width) return [];
            return [
              Math.round(
                notes.left - r.querySelector(".people-btn")!.getBoundingClientRect().right,
              ),
            ];
          }),
          // One line: how far each column header is from its column, at its right edge.
          heads: ["pj-cell", "c-people", "c-notes", "c-exp"].map((c) => {
            const head = document.querySelector(`.cloud-colh .${c}`)!.getBoundingClientRect();
            const cell = document
              .querySelector(`.cloud-row .${c === "c-exp" ? "when" : c}`)!
              .getBoundingClientRect();
            return Math.round(head.right - cell.right);
          }),
        };
      });
      const at = `${width}px (list ${m.list}px)`;
      assert.equal(m.over, 0, `${at}: a row overflows`);
      assert.ok(m.narrowest >= 200, `${at}: a title is cut to ${m.narrowest}px`);
      assert.ok(m.peopleClear.length, `${at}: no People and Notes to measure`);
      for (const c of m.peopleClear) assert.ok(c >= 4, `${at}: People ends ${c}px before Notes`);
      if (m.list < 680) {
        assert.ok(m.twoLines, `${at}: rows should take two lines`);
        assert.equal(m.head, false, `${at}: no column header over two-line rows`);
        for (const d of m.under)
          assert.ok(Math.abs(d) <= 1, `${at}: a second line is ${d}px off its title`);
        if (width < 768) {
          // The ⋯ is always there: both lines end before it.
          for (const c of m.clear) assert.ok(c >= 0, `${at}: title, expiry ${m.clear} under the ⋯`);
        } else {
          // Hovered, the ⋯ is on the second line where the expiry was, the title's line left whole.
          assert.ok(
            m.belowTitle >= 0,
            `${at}: the ⋯ is ${m.belowTitle}px up into the title's line`,
          );
          assert.ok(Math.abs(m.offExpiry) <= 1, `${at}: the ⋯ is ${m.offExpiry}px off the expiry`);
        }
      } else {
        assert.ok(m.oneLine, `${at}: rows should take one line`);
        assert.equal(m.head, true, `${at}: the column header`);
        assert.deepEqual(m.heads, [0, 0, 0, 0], `${at}: header columns off their cells`);
        assert.ok(Math.abs(m.offExpiry) <= 1, `${at}: the ⋯ is ${m.offExpiry}px off the expiry`);
      }
    }
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("below 640px a row opens its page wherever it is touched, and every control the cloud mode adds is 44px to touch", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context } = await tab(390, undefined, true);
  // While <html data-taps> is set, a click is noted on it (the row it fell in) and goes no further.
  await context.addInitScript(() => {
    document.addEventListener(
      "click",
      (ev) => {
        const root = document.documentElement;
        if (root.dataset.taps === undefined) return;
        const row = (ev.target as Element).closest("li");
        root.dataset.taps += `${row?.getAttribute("data-page") ?? "none"} `;
        ev.preventDefault();
        ev.stopPropagation();
      },
      true,
    );
  });
  await page.reload();
  await page.locator(".cloud-row").first().waitFor();
  try {
    const high = async (sel: string, name: string) => {
      const boxes = await page
        .locator(sel)
        .evaluateAll((els) =>
          els
            .filter((e) => (e as HTMLElement).offsetParent !== null)
            .map((e) => e.getBoundingClientRect().height),
        );
      assert.ok(boxes.length, `${name}: none found`);
      for (const h of boxes) assert.ok(h >= 43.5, `${name} is ${h}px`);
    };
    // A row is under 80px, and every point of it (1px in from its edges, where a neighbour's fractional edge meets it)
    // is one of its own controls: the title, whose link is the whole row, or the project, People or the ⋯ above it;
    // never another row's. The ⋯ is 44px square, its glyph centred 22px in from the row's right edge (the hub's is
    // 20px); the project and People take 44px through their middle.
    const rowTargets = async (view: string, width: number) => {
      const at = `${view} at ${width}px`;
      await high(".cloud-row .row-menu-btn", `${at}: ⋯`);
      const rows = await page.locator(".cloud-row").evaluateAll((els) =>
        els.map((e) => {
          const row = e.getBoundingClientRect();
          const dots = e.querySelector(".row-menu-btn")!.getBoundingClientRect();
          const hit = (x: number, y: number) => document.elementFromPoint(x, y);
          const CONTROL = ".row-title, .row-project a, .people-btn, .row-menu-btn";
          const off: string[] = [];
          for (let y = row.top + 1; y <= row.bottom - 1; y += 2)
            for (let x = row.left + 1; x <= row.right - 1; x += 6) {
              const h = hit(x, y);
              // Off screen, under the tab bar, or a rounded corner of the row (the list's): no row's to take.
              if (!h?.closest("li")) continue;
              if (h.closest("li") !== e || !h.closest(CONTROL))
                off.push(`${Math.round(x)},${Math.round(y)} ${h.className}`);
            }
          // Through a control's middle, 21px each way: still that control.
          const reach = (sel: string, across: boolean): string => {
            const c = e.querySelector(sel);
            if (!c) return "";
            const b = c.getBoundingClientRect();
            const [cx, cy] = [(b.left + b.right) / 2, (b.top + b.bottom) / 2];
            const points = [-21, 21].flatMap((d) => [
              [cx, cy + d],
              ...(across ? [[cx + d, cy]] : []),
            ]);
            return points
              .filter(([x, y]) => hit(x, y)?.closest(sel) !== c)
              .map(([x, y]) => `${sel} ${Math.round(x)},${Math.round(y)}`)
              .join("; ");
          };
          return {
            id: e.getAttribute("data-page") ?? "",
            top: row.top,
            bottom: row.bottom,
            left: row.left,
            right: row.right,
            h: row.height,
            w: dots.width,
            fromRight: row.right - (dots.left + dots.right) / 2,
            off: off.slice(0, 4).join(" | "),
            reach: [reach(".row-project a", false), reach(".people-btn", true)]
              .filter(Boolean)
              .join("; "),
          };
        }),
      );
      for (const r of rows) {
        assert.ok(r.h < 80, `${at}: a row is ${r.h}px`);
        assert.ok(r.w >= 43.5, `${at}: the ⋯ is ${r.w}px wide`);
        assert.ok(Math.abs(r.fromRight - 22) <= 1, `${at}: the ⋯ is ${r.fromRight}px in`);
        assert.equal(r.off, "", `${at}: points of row ${r.id} that are not its controls'`);
        assert.equal(r.reach, "", `${at}: a 44px reach of row ${r.id} is not its control's`);
      }
      // Real taps, which the browser moves onto the nearest link when they land on none: near each of the first two
      // rows' top and bottom edges, at its start, middle and end, the tapped row's control takes them.
      await page.evaluate(() => (document.documentElement.dataset.taps = ""));
      for (const r of rows.slice(0, 2))
        for (const x of [r.left + 30, (r.left + r.right) / 2, r.right - 60])
          for (const y of [r.top + 2, r.bottom - 2, r.bottom - 5, r.bottom - 8]) {
            await page.evaluate(() => (document.documentElement.dataset.taps = ""));
            await page.touchscreen.tap(x, y);
            const got = await page.evaluate(() => document.documentElement.dataset.taps?.trim());
            assert.equal(
              got,
              r.id,
              `${at}: a tap at ${Math.round(x)},${Math.round(y)} in row ${r.id}`,
            );
          }
      await page.evaluate(() => delete document.documentElement.dataset.taps);
    };
    for (const width of [390, 600]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(100);
      await rowTargets("Pages", width);
      await page.goto(new URL("/?view=shared", page.url()).href);
      await page.locator(".cloud-row", { hasText: "Q3 rollout plan" }).waitFor();
      await rowTargets("Shared", width);
      await page.goto(new URL("/?view=pages", page.url()).href);
      await page.locator(".cloud-row", { hasText: "Checkout plan" }).waitFor();
      // The header's project picker, drawn at 28px, reaches 44px (a phone's header has none).
      if (width > 480) {
        const reach = await page.locator(".view-h .filter").evaluate((f) => {
          const b = f.getBoundingClientRect();
          const x = (b.left + b.right) / 2;
          return [b.top - 7.5, b.bottom + 7.5]
            .map((y) => [y, document.elementFromPoint(x, y)] as const)
            .filter(([, h]) => h?.closest(".filter") !== f)
            .map(([y, h]) => `${y} is ${h?.tagName}.${h?.className} (filter ${b.top}-${b.bottom})`)
            .join("; ");
        });
        assert.equal(reach, "", `the project picker's reach at ${width}px`);
      }
    }
    await page.setViewportSize({ width: 390, height: 800 });
    await page.waitForTimeout(100);
    await page.getByRole("button", { name: "Toggle the sidebar" }).click();
    await high(".account-out", "Sign out");
    await page.keyboard.press("Escape");
    await page
      .locator(".cloud-row", { hasText: "Checkout plan" })
      .getByRole("button", { name: /People/ })
      .click();
    const dialog = page.getByRole("dialog", { name: "People" });
    await dialog.getByLabel("Grant access by email").waitFor();
    // The dialog zooms in; measure once it has settled.
    await page.waitForTimeout(500);
    await high("[role=dialog] .people-close", "Close");
    await high("[role=dialog] input", "Grant input");
    await high("[role=dialog] button[type=submit]", "Grant");
    await high("[role=dialog] td button", "Revoke");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    // A public page's dialog has its link, and Copy.
    await page
      .locator(".cloud-row", { hasText: "Public guide" })
      .getByRole("button", { name: /^Public\./ })
      .click();
    await dialog.getByRole("button", { name: "Copy public link" }).waitFor();
    await page.waitForTimeout(500);
    await high("[role=dialog] button[aria-label='Copy public link']", "Copy public link");
    // The link wraps inside the dialog, which keeps to the screen (its grid column would take the link's length),
    // and its box is as tall as Copy.
    const fit = await page.evaluate(() => {
      const d = document.querySelector<HTMLElement>("[role=dialog]")!;
      const url = d.querySelector(".public-url")!.getBoundingClientRect();
      const copy = d
        .querySelector("button[aria-label='Copy public link']")!
        .getBoundingClientRect();
      return {
        over: d.scrollWidth - d.clientWidth,
        right: Math.max(
          ...[...d.querySelectorAll("button, input, p, table")].map(
            (e) => e.getBoundingClientRect().right,
          ),
        ),
        dialogRight: d.getBoundingClientRect().right,
        heights: [url.height, copy.height],
      };
    });
    assert.equal(fit.over, 0, "the dialog does not scroll sideways");
    assert.ok(
      fit.right <= fit.dialogRight,
      `a control ends at ${fit.right}, past ${fit.dialogRight}`,
    );
    assert.ok(Math.abs(fit.heights[0] - fit.heights[1]) < 1, `link and Copy: ${fit.heights}`);
    // The service's link, and a longer one: they wrap, with Copy as tall as the link and never under 44px.
    for (const text of [SERVICE_LINK, LONG_LINK]) {
      const f = await publicLinkFit(page, text);
      assert.ok(f.lines >= 2, `${text}: ${f.lines} line(s) at 390px`);
      assert.equal(f.over, 0, `${text}: the dialog scrolls sideways`);
      assert.ok(Math.abs(f.link - f.copy) < 1, `${text}: link ${f.link}px, Copy ${f.copy}px`);
      assert.ok(f.copy >= 44, `${text}: Copy ${f.copy}px`);
    }
    await page.keyboard.press("Escape");
    shared.pages = [];
    owned = [];
    await page.goto(page.url().replace("view=shared", "view=pages"));
    await page.getByRole("heading", { name: "No pages yet." }).waitFor();
    await high(".cloud-empty a", "Install guide link");
  } finally {
    await context.close();
  }
});

test("a phone: a two-tab bar, the account in the drawer, no sideways scroll", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await tab(390);
  try {
    const bar = page.getByRole("navigation", { name: "Views" }).last();
    assert.deepEqual(
      (await bar.getByRole("link").allInnerTexts()).map((x) => x.trim()),
      ["Pages", "Shared"],
    );
    // Shared's tab has the person the sidebar's Shared link has, not the Pages icon. (The drawer
    // hides its Views list on a phone, so the link is found by its view, not its role.)
    const sharedTab = await bar.locator('[data-view="shared"] svg').innerHTML();
    const pagesTab = await bar.locator('[data-view="pages"] svg').innerHTML();
    await page.getByRole("button", { name: "Toggle the sidebar" }).click();
    const sideShared = await page
      .getByRole("dialog", { name: "Sidebar" })
      .locator('a[data-view="shared"] svg')
      .innerHTML();
    await page.keyboard.press("Escape");
    assert.equal(sharedTab, sideShared);
    assert.notEqual(sharedTab, pagesTab);
    assert.equal(await noHScroll(page), 0);
    await shot(page, "cloud-pages-390");
    await page.getByRole("button", { name: "Toggle the sidebar" }).click();
    await page.getByRole("button", { name: "Sign out" }).waitFor();
    await shot(page, "cloud-drawer-390");
    await page.keyboard.press("Escape");
    await page
      .locator(".cloud-row", { hasText: "Checkout plan" })
      .getByRole("button", { name: /People/ })
      .click();
    const dialog = page.getByRole("dialog", { name: "People" });
    await dialog.getByRole("button", { name: /Revoke access for ana@example.com/ }).waitFor();
    assert.equal(await noHScroll(page), 0);
    await shot(page, "cloud-people-390", false);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("the theme switch: absent where the boot names no theme; where it does, it saves to the service, puts the theme back when refused, and is 44px on a phone", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const switchIn = (page: Page) =>
    page.getByRole("complementary", { name: "Sidebar" }).locator(".theme-switch");
  // A service that keeps no theme (an older austere-cloud): its boot names none, and there is no switch.
  const older = await tab();
  try {
    await older.page.getByRole("complementary", { name: "Sidebar" }).locator(".brand").waitFor();
    assert.equal(await switchIn(older.page).count(), 0);
  } finally {
    await older.context.close();
  }

  const { page, context, problems } = await tab(1280, () => {
    boot = { ...boot, theme: "dark" };
  });
  try {
    const toLight = switchIn(page);
    assert.equal(await toLight.getAttribute("aria-label"), "Switch to the light theme");
    themeSaves.length = 0;
    await toLight.click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
    for (let i = 0; i < 100 && !themeSaves.length; i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(themeSaves, [{ theme: "light" }], "saved to the service's own route");

    // Refused: the kept theme comes back and the toast gives the service's reason.
    themeAnswer = { status: 503, body: { error: "try again in a minute" } };
    await switchIn(page).click();
    await page
      .locator("[data-sonner-toast]", {
        hasText: "Could not keep the theme. try again in a minute",
      })
      .waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
    assert.deepEqual(
      problems.filter((p) => !/503/.test(p)),
      [],
      "nothing but the refused request in the console",
    );
  } finally {
    themeAnswer = { status: 200, body: { ok: true } };
    await context.close();
  }

  // A phone: the switch heads the drawer with the close button, each a 44px target.
  const phone = await tab(390, () => {
    boot = { ...boot, theme: "dark" };
  });
  try {
    await phone.page.getByRole("button", { name: "Toggle the sidebar" }).click();
    for (const name of [/Switch to the (light|dark) theme/, /Close the sidebar/]) {
      const box = await phone.page.getByRole("button", { name }).boundingBox();
      assert.ok(box && box.height >= 43.5 && box.width >= 43.5, `${name}: ${JSON.stringify(box)}`);
    }
  } finally {
    await phone.context.close();
  }
});
