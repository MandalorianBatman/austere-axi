// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): the hub's Settings on a
// seeded state dir. Each section loads; a request is approved, a link made and a device revoked from the page;
// the default for new reviewers' notes is saved; a project is renamed; a reviewer gets 403 and another site's
// POST is refused. Set HUB_SHOTS to a folder to keep screenshots at 1280 and 390 px.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser, BrowserContext, Locator, Page } from "playwright-core";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { ownerKey } from "../../src/cli/invites.ts";
import { claimLink, ownerHeaders } from "../owner.ts";
import { freePort } from "../port.ts";
import { waitForHealth } from "../health.ts";

const STATE = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "austere-settings-browser-state-")),
);
const WORK = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "austere-settings-browser-work-")),
);
const CLI = path.resolve("src/cli/main.ts");
const KEY = ownerKey(STATE);
const SHOP = path.join(WORK, "shop");
let port: number;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined;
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

function writePage(file: string, title: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `<!doctype html><html><head><title>${title}</title><script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>
<body><script type="text/openui">
root = Stack([intro])
intro = TextContent("${title}")
</script></body></html>`,
  );
  return file;
}

async function shot(page: Page, name: string) {
  if (process.env.HUB_SHOTS)
    await page.screenshot({
      path: path.join(process.env.HUB_SHOTS, `${name}.png`),
      fullPage: true,
    });
}

/** A signed-in owner tab on Settings at `width`, collecting page errors; . */
async function ownerTab(
  width = 1280,
): Promise<{ page: Page; context: BrowserContext; problems: string[] }> {
  const context = await browser.newContext({
    viewport: { width, height: width > 500 ? 900 : 844 },
  });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console error: ${m.text()}`);
  });
  const { data } = await call<{ code: string }>("POST", "/api/login", {});
  await page.goto(`http://127.0.0.1:${port}/?view=settings&login=${data.code}`);
  await page.locator("h1", { hasText: "Settings" }).waitFor();
  return { page, context, problems };
}

const part = (page: Page, id: string) => page.locator(`#set-${id}`);
/** A device row by its name: `hasText` alone would also match another row whose address or time holds the letters. */
const device = (page: Page, name: string) =>
  page.locator("[data-device]").filter({
    has: page.locator(".row-title", { hasText: new RegExp(`^${name}$`) }),
  });

/** Choose an option of a shadcn select by the label of its trigger. */
async function choose(scope: Locator | Page, trigger: string, option: string | RegExp) {
  await scope.getByRole("combobox", { name: trigger }).click();
  const page = "page" in scope ? scope.page() : scope;
  await page.getByRole("option", { name: option }).click();
}

/** The in-page dialog that replaced confirm() and prompt(): fill the box when there is one, then take its submit button (named by the verb: Revoke, Block, Save...). */
async function answer(page: Page, text?: string) {
  const dialog = page.getByRole("dialog");
  if (text !== undefined) await dialog.getByRole("textbox").fill(text);
  await dialog.locator("button[type=submit]").click();
}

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
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    AUSTERE_AXI_STATE_DIR: STATE,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_TAILSCALE: "1",
    AUSTERE_AXI_LINK_HOST: "127.0.0.1",
    AUSTERE_AXI_CLOUD_URL: "http://127.0.0.1:9",
    AUSTERE_AXI_NO_OPEN: "1",
    OPENUI_TELEMETRY_DISABLED: "1",
    // These tests count the settings reads on a paused page clock; a pushed change would read in real time, outside it.
    AUSTERE_AXI_PULSE_MS: "0",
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

  fs.mkdirSync(path.join(SHOP, ".git"), { recursive: true });
  for (const [key, name] of [
    ["plan", "plan"],
    ["notes", "notes"],
  ]) {
    const r = await call<{ session: { id: string } }>("POST", "/api/open", {
      file: writePage(path.join(SHOP, "docs", `${name}.html`), `Checkout ${name}`),
    });
    ids[key] = r.data.session.id;
  }
  // A device (Ana, by link) and a browser asking for access (Bo).
  const shared = await call<{ link: string }>("POST", "/api/share", {
    file: path.join(SHOP, "docs", "plan.html"),
    name: "Ana",
  });
  ids.anaCookie = await claimLink(port, shared.data.link);
  assert.equal((await call("POST", "/api/share/requests", { on: true })).status, 200);
  // From another address than the owner's 127.0.0.1, as requests.test.ts asks.
  const { promise, resolve, reject } = Promise.withResolvers<number>();
  const ask = http.request(
    {
      host: "127.0.0.1",
      port,
      method: "POST",
      path: `/s/${ids.notes}/request`,
      localAddress: "127.0.0.2",
      headers: {
        host: `127.0.0.1:${port}`,
        origin: `http://127.0.0.1:${port}`,
        "content-type": "application/x-www-form-urlencoded",
        "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/120.0",
      },
    },
    (res) => resolve((res.resume(), res.statusCode ?? 0)),
  );
  ask.on("error", reject);
  ask.end(new URLSearchParams({ name: "Bo" }).toString());
  assert.ok((await promise) < 400, "Bo asks");
});

after(async () => {
  await browser?.close();
  if (server && server.exitCode === null) {
    const exited = once(server, "exit");
    server.kill();
    await exited;
  }
  fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test("settings: every section loads; a request is approved; a link is made; the default for notes is saved", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    // The sections draw once the settings are read: wait for them, not only for the heading.
    for (const id of ["people", "network", "review", "cloud", "projects", "about"]) {
      await part(page, id).waitFor();
      assert.ok(await part(page, id).isVisible(), id);
    }
    assert.equal(
      (
        await page
          .locator("#topbar .tb-settings")
          .locator('.tb-count [aria-hidden="true"]')
          .innerText()
      ).trim(),
      "1",
      "one person waits",
    );
    // Network: this computer, the address to share, always on, Tailscale names and the local-network switch.
    const net = part(page, "network");
    assert.match(
      await net.locator('[data-kind="this_computer"]').innerText(),
      new RegExp(`http://127\\.0\\.0\\.1:${port}`),
    );
    assert.match(
      await net.locator(".share-addr").innerText(),
      new RegExp(`http://127\\.0\\.0\\.1:${port}[\\s\\S]*AUSTERE_AXI_LINK_HOST`),
    );
    assert.match(
      await net.locator("[data-always]").innerText(),
      /stops after 30 minutes without use[\s\S]*server install/,
    );
    assert.equal(
      await net.locator('[data-slot="tailscale-identity"] form').count(),
      1,
      "a Tailscale login can be let in",
    );
    // Tailscale is a row title over its state, not a small label over a value.
    assert.match(
      await net.locator('[data-slot="tailscale"] .set-switch-text').innerText(),
      /^Tailscale\s+Off: not running here\.$/,
    );
    const lan = net.locator('[data-slot="local-network"]');
    const lanSwitch = lan.getByRole("switch");
    assert.equal(await lanSwitch.isChecked(), false, "the local network is off by default");
    assert.match(
      await lan.innerText(),
      /Listen on the local network, for reviewers only: off/,
      "one row: the state in its meta line",
    );
    if (await lanSwitch.isEnabled()) {
      // Turning it on asks first, with the warning; Cancel leaves it off and nothing listens.
      await lanSwitch.click();
      const ask = page.getByRole("dialog", { name: "Listen on the local network?" });
      await ask.waitFor();
      assert.match(
        await ask.innerText(),
        /Traffic on this network is not encrypted\. Others on the same network could read pages, notes and reviewers' access\./,
      );
      await ask.getByRole("button", { name: "Cancel" }).click();
      await ask.waitFor({ state: "detached" });
      await page.waitForFunction(
        () => document.querySelector("#set-lan")?.getAttribute("aria-checked") === "false",
      );
      await page.waitForFunction(() => document.activeElement?.id === "set-lan");
      const read = await call<{ network: { lan: { address: string | null } } }>(
        "GET",
        "/hub/api/settings",
        undefined,
        { cookie: ownerHeaders(STATE).cookie, origin: `http://127.0.0.1:${port}` },
      );
      assert.equal(read.data.network.lan.address, null, "cancelled: the server does not listen");
    } else
      assert.match(
        await lan.innerText(),
        /on no local network/,
        "no local-network address: it says so",
      );
    // The folder is shown under ~ when it is in the home folder (a temp dir is, on Windows); its title is the full path.
    const home = os.homedir();
    const shown = STATE.startsWith(home + path.sep) ? `~${STATE.slice(home.length)}` : STATE;
    assert.match(
      await part(page, "about").innerText(),
      new RegExp(`State folder\\s+${shown.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
    );
    assert.equal(
      await part(page, "about").locator("dl.facts code").getAttribute("title"),
      STATE,
      "the state folder",
    );
    await shot(page, "settings-1280");

    // People: Bo waits, as one row under the head (no part heading, no empty lines); approve for the project.
    const people = part(page, "people");
    assert.deepEqual(
      await people.locator("h3").allInnerTexts(),
      ["Devices with access · 1"],
      "only the lists that have rows are headed",
    );
    assert.doesNotMatch(await people.innerText(), /Nobody is asking|None yet|· 0/);
    assert.equal(await people.locator(".new-link").count(), 0, "the New link form starts closed");
    const bo = page.locator("[data-request]", { hasText: "Bo" });
    assert.match(await bo.innerText(), /Bo asks for access\s*Request/);
    // Deny, then Approve at the right; Block is in the row's ⋯ menu.
    assert.deepEqual(
      await bo
        .locator(".set-actions [data-slot=button]")
        .evaluateAll((els) => els.map((e) => e.getAttribute("aria-label"))),
      ["More for Bo", "Deny Bo", "Approve Bo"],
    );
    await bo.getByRole("button", { name: "More for Bo" }).click();
    await page.getByRole("menuitem", { name: "Block Bo" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("menu").waitFor({ state: "detached" });
    // Approve asks what Bo reaches and where the notes go, then approves.
    await bo.getByRole("button", { name: "Approve" }).click();
    const letIn = page.getByRole("dialog", { name: "Let Bo in" });
    await letIn.waitFor();
    // The selects are named by their visible labels (the popover itself is named for Bo).
    await choose(letIn, "They can review", "Every page in shop");
    await letIn.getByRole("button", { name: "Approve" }).click();
    await page.locator("[data-sonner-toast]", { hasText: "Bo is in: project shop" }).waitFor();
    await device(page, "Bo").waitFor();
    assert.equal(
      await page.locator("#topbar .tb-settings .tb-count").count(),
      0,
      "nobody waits now",
    );

    // A new link from Settings: New link opens the form (focus in its Name), and once the link is made the form
    // closes and the link is listed under the links nobody has opened.
    const newLink = people.getByRole("button", { name: "New link" });
    assert.equal(await newLink.getAttribute("aria-expanded"), "false");
    await newLink.click();
    assert.equal(await newLink.getAttribute("aria-expanded"), "true");
    await page.waitForFunction(
      () => document.activeElement?.matches(".new-link input[name=name]") ?? false,
    );
    await page.locator(".new-link input[name=name]").fill("Cy");
    await choose(page.locator(".new-link"), "Page", /Checkout plan/);
    await page.locator(".new-link").getByRole("button", { name: "Create link" }).click();
    await page.locator("[data-sonner-toast]", { hasText: "Link for Cy" }).waitFor();
    await page.locator("[data-link]", { hasText: "Cy" }).waitFor();
    await page.locator(".new-link").waitFor({ state: "detached" });
    assert.equal(await newLink.getAttribute("aria-expanded"), "false");

    // Review defaults: straight to the agent, then a share that does not say takes it.
    await part(page, "review").getByLabel("Send notes straight to the agent").check();
    await page.locator("[data-sonner-toast]", { hasText: "go straight to the agent" }).waitFor();
    const made = await call<{ auto: boolean }>("POST", "/api/share", {
      file: path.join(SHOP, "docs", "plan.html"),
      name: "Di",
    });
    assert.equal(made.data.auto, true, "the default applies");
    const held = await call<{ auto: boolean }>("POST", "/api/share", {
      file: path.join(SHOP, "docs", "plan.html"),
      name: "Ed",
      auto: false,
    });
    assert.equal(held.data.auto, false, "a share that says keeps its own");

    // Hosted pages: the card is named for it; its switch publishes from the browser, with the note why it starts off.
    const hostedCard = part(page, "cloud");
    assert.equal(await hostedCard.locator("h2").innerText(), "Hosted pages");
    assert.match(
      await hostedCard.locator('[data-slot="hosted-pages"]').innerText(),
      /Publish from the browser\s+Off: Publish is locked in the panel and in every page menu\. Publishing from the CLI still works\./,
    );
    assert.match(
      await hostedCard.locator(".set-info").innerText(),
      /hasn't published a page yet, so the switch starts off/,
    );
    // As the board's card, it ends with that note: Cloud features is About's, with this machine's other facts.
    assert.equal(await hostedCard.locator('[data-slot="cloud"]').count(), 0);
    // Cloud: off by default; the switch turns it on and off, and settings.json follows.
    const cloudSwitch = part(page, "about").locator('[data-slot="cloud"]').getByRole("switch");
    assert.equal(await cloudSwitch.isChecked(), false, "cloud features are off by default");
    assert.match(await part(page, "about").innerText(), /Off: only local features work/);
    await cloudSwitch.check();
    await page.locator("[data-sonner-toast]", { hasText: "Cloud features are on" }).waitFor();
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(STATE, "settings.json"), "utf8")), {
      cloud: true,
    });
    // The toast comes as the save lands, a moment before the switch takes clicks again (it ignores them while busy).
    await page.waitForFunction(() => !document.querySelector("#set-cloud-on[aria-busy]"));
    await part(page, "about").locator('[data-slot="cloud"]').getByRole("switch").uncheck();
    await page.locator("[data-sonner-toast]", { hasText: "Cloud features are off" }).waitFor();
    assert.equal((await call<{ on: boolean }>("GET", "/api/settings/cloud")).data.on, false);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("settings: a read from before a switch's save does not put the switch back", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    const cloud = page.getByRole("switch", { name: "Cloud features" });
    const state = page.locator("#set-cloud-state");
    await cloud.waitFor();
    // The read that follows the first save is answered by the server at once, and reaches the page when the test says.
    const read = Promise.withResolvers<void>();
    await page.route("**/hub/api/settings", async (route) => {
      const response = await route.fetch();
      await read.promise;
      await route.fulfill({ response });
    });
    await cloud.check();
    await page.waitForFunction(() => !document.querySelector("#set-cloud-on[aria-busy]"));
    // Off again before that read is here; this save waits too, so the read (cloud on) lands while it runs.
    const save = Promise.withResolvers<void>();
    await page.route("**/hub/api/settings/cloud", async (route) => {
      await save.promise;
      await route.continue();
    });
    await cloud.uncheck();
    read.resolve();
    await state.filter({ hasText: "On: talks to" }).waitFor();
    assert.equal(await cloud.isChecked(), false, "the switch keeps what the owner chose last");
    save.resolve();
    await state.filter({ hasText: "Off: only local features" }).waitFor();
    assert.equal(await cloud.isChecked(), false, "and the server has it");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("settings: revoke a device, rename a project; a reviewer gets 403; another site's POST is refused", async (t) => {
  if (skipReason) return t.skip(skipReason);
  // One more device (Kim) and one unopened link (Jo) of this test's own, so the focus checks below hold whatever the
  // first test left.
  const plan = path.join(SHOP, "docs", "plan.html");
  const kim = await call<{ link: string }>("POST", "/api/share", { file: plan, name: "Kim" });
  await claimLink(port, kim.data.link);
  assert.equal((await call("POST", "/api/share", { file: plan, name: "Jo" })).status, 200);
  const { page, context, problems } = await ownerTab(1280);
  try {
    const ana = device(page, "Ana");
    await ana.getByRole("button", { name: "Revoke Ana" }).click();
    await answer(page);
    await page.locator("[data-sonner-toast]", { hasText: "Revoked Ana" }).waitFor();
    await device(page, "Ana").waitFor({ state: "detached" });
    assert.equal(
      (await call("GET", `/s/${ids.plan}`, undefined, { cookie: ids.anaCookie })).status,
      403,
      "Ana is cut off",
    );
    // The last device and the last unopened link take their Part (and its heading) with them: focus lands on the
    // card's heading, never on <body>.
    const people = part(page, "people");
    const gone = (row: string, n: number) =>
      page.waitForFunction(
        ([sel, left]) => document.querySelectorAll(`#set-people ${sel}`).length === left,
        [row, n] as const,
      );
    const devices = people.locator("[data-device]");
    for (let left = await devices.count(); left > 0; left--) {
      await devices
        .first()
        .getByRole("button", { name: /^Revoke / })
        .click();
      await answer(page);
      await gone("[data-device]", left - 1);
    }
    await page.waitForFunction(() => document.activeElement?.id === "set-people-h");
    const links = people.locator("[data-link]");
    for (let left = await links.count(); left > 0; left--) {
      await links
        .first()
        .getByRole("button", { name: /^Cancel link for / })
        .click();
      await gone("[data-link]", left - 1);
    }
    await page.waitForFunction(() => document.activeElement?.id === "set-people-h");
    assert.deepEqual(await people.locator("h3").allInnerTexts(), [], "no empty Parts are left");

    // A project row: its name over its folder, "N open" at the right; no footer while no page is missing.
    const shop = part(page, "projects").locator("[data-project]", { hasText: "shop" });
    assert.match(await shop.innerText(), /^shop\s+.*shop\s+2 open$/);
    assert.equal(await part(page, "projects").locator(".set-foot").count(), 0);
    await part(page, "projects").getByRole("button", { name: "Rename shop" }).click();
    await answer(page, "storefront");
    await page.locator("[data-sonner-toast]", { hasText: "Renamed shop to storefront." }).waitFor();
    // The new name reaches the app's other lists: Pages' project filter offers it.
    await page.locator("#topbar .tb-menu").click();
    await page.locator('[role="menu"] [data-view="pages"]').click();
    await page.locator(".view-h .filter").click();
    await page.getByRole("menuitemradio", { name: /storefront/ }).waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }

  // A reviewer's device: refused, page and API.
  const shared = await call<{ link: string }>("POST", "/api/share", {
    file: path.join(SHOP, "docs", "plan.html"),
    name: "Fy",
  });
  const cookie = await claimLink(port, shared.data.link);
  const reviewer = { cookie, origin: `http://127.0.0.1:${port}` };
  for (const route of [
    "/?view=settings",
    "/hub/api/settings",
    "/hub/api/people",
    "/hub/api/people/requests",
  ])
    assert.equal((await call("GET", route, undefined, reviewer)).status, 403, route);
  for (const route of [
    "/hub/api/settings/review",
    "/hub/api/settings/cloud",
    "/hub/api/people/share",
    "/hub/api/projects/archive-missing",
  ])
    assert.equal(
      (await call("POST", route, { auto: true, on: true }, reviewer)).status,
      403,
      route,
    );
  // The owner's cookie from another site's page: refused.
  const foreign = { cookie: ownerHeaders(STATE).cookie, origin: "https://evil.example" };
  for (const route of [
    "/hub/api/settings/review",
    "/hub/api/settings/cloud",
    "/hub/api/people/share",
    "/hub/api/projects/archive-missing",
  ])
    assert.equal((await call("POST", route, { auto: true, on: true }, foreign)).status, 403, route);
  assert.equal((await call("GET", "/hub/api/settings", undefined, foreign)).status, 403);
});

test("settings at phone width: one column, no sideways scroll", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab(390);
  try {
    await part(page, "about").waitFor();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    // The element sticking out, for the failure message.
    const wide = await page.evaluate(() => {
      const el = [...document.querySelectorAll(".content *")].find(
        (e) => e.getBoundingClientRect().right > document.documentElement.clientWidth,
      );
      return el
        ? `${el.tagName.toLowerCase()}.${el.className} "${(el.textContent || "").slice(0, 40)}"`
        : "";
    });
    assert.ok(overflow <= 0, `no sideways scroll (${overflow}px): ${wide}`);
    await shot(page, "settings-390");
    await page.locator(".set-nav a", { hasText: "Network" }).click();
    // The card lands just under the top bar, which stays at the top.
    await page.waitForFunction(() => {
      const top = document.getElementById("set-network")!.getBoundingClientRect().top;
      const bar = document.querySelector(".view-h")!.getBoundingClientRect().bottom;
      return top >= bar && top - bar < 40;
    });
    assert.match(page.url(), /view=settings$/, "the jump leaves the address as it is");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("the page's Share with the default auto and attach on: untouched it holds the notes; choosing auto again is refused", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const owner = { cookie: ownerHeaders(STATE).cookie, origin: `http://127.0.0.1:${port}` };
  const file = writePage(path.join(SHOP, "docs", "attached.html"), "Attached page");
  const id = (await call<{ session: { id: string } }>("POST", "/api/open", { file })).data.session
    .id;
  assert.equal((await call("POST", "/api/share/default", { auto: true })).status, 200);
  const on = await call("POST", `/s/${id}/attach`, { state: "on" }, owner);
  assert.equal(on.status, 200, JSON.stringify(on.data));
  const { page, context, problems } = await ownerTab();
  const share = async (name: string) => {
    await page.goto(`http://127.0.0.1:${port}/s/${id}`);
    await page.waitForSelector(".composer textarea");
    await page.click('[data-share="new-link"]');
    await page.waitForSelector("[role=dialog].share");
    assert.ok(
      await page.locator('[role=dialog].share [role=radio][value="auto"]').isChecked(),
      "the dialog starts at the default",
    );
    await page.fill("[role=dialog].share input[name=name]", name);
  };
  try {
    await share("Gil");
    await page.click("[role=dialog].share button[type=submit]");
    await page.locator("[role=dialog].share", { hasText: "Their notes wait for you." }).waitFor();

    await share("Hal");
    await page
      .locator("[role=dialog].share label", { hasText: "Send notes straight to the agent" })
      .click();
    await page.click("[role=dialog].share button[type=submit]");
    await page.locator("[role=dialog].share .share-error[role=alert]").waitFor();
    assert.match(
      await page.locator("[role=dialog].share .share-error[role=alert]").innerText(),
      /attach/i,
    );
    assert.deepEqual(
      problems.filter((p) => !/409/.test(p)),
      [],
    );
  } finally {
    await context.close();
    await call("POST", "/api/share/default", { auto: false });
  }
});

test("settings forms: a bad entry says why beside the field, Enter submits, the button waits for the answer", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    const newLink = part(page, "people").getByRole("button", { name: "New link" });
    await newLink.click();
    const form = page.locator(".new-link");
    // Empty name: no request, a message under the field.
    let asked = 0;
    await page.route("**/hub/api/people/share", async (route) => {
      asked++;
      await new Promise((r) => setTimeout(r, 400));
      await route.continue();
    });
    await form.getByRole("button", { name: "Create link" }).click();
    await form.getByText("Enter their name.").waitFor();
    assert.equal(asked, 0, "nothing sent while the form is invalid");
    // Keyboard: type a name, Enter. The button is off and says so until the server answers.
    await form.getByLabel("Name").fill("Gus");
    await form.getByLabel("Name").press("Enter");
    await form.getByRole("button", { name: "Creating…" }).waitFor();
    assert.ok(await form.getByRole("button", { name: "Creating…" }).isDisabled());
    await page.locator("[data-sonner-toast]", { hasText: "Link for Gus" }).waitFor();
    await page.locator("[data-link]", { hasText: "Gus" }).waitFor();
    assert.equal(asked, 1);
    // The form closes and focus goes back to New link; opened again, it starts over.
    await form.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "New link");
    await newLink.click();
    assert.equal(await form.getByLabel("Name").inputValue(), "", "the form starts over");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("settings: a switch the server refused goes back, with an error toast; untouched notes fields follow a new default", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    const cloud = part(page, "about").locator('[data-slot="cloud"]').getByRole("switch");
    assert.equal(await cloud.isChecked(), false);
    await page.route("**/hub/api/settings/cloud", (route) => route.abort(), { times: 1 });
    await cloud.click();
    await page.locator("[data-sonner-toast]", { hasText: "Could not reach austere-axi" }).waitFor();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-slot="cloud"] [role=switch]')
          ?.getAttribute("aria-checked") === "false",
    );
    assert.equal((await call<{ on: boolean }>("GET", "/api/settings/cloud")).data.on, false);
    // It can be tried again.
    assert.ok(await cloud.isEnabled());
    // Focus stays on the switch during the POST and after it, and Space works again.
    await page.route(
      "**/hub/api/settings/cloud",
      async (route) => {
        await new Promise((r) => setTimeout(r, 500));
        await route.continue();
      },
      { times: 1 },
    );
    const focused = () =>
      page.evaluate(() => document.activeElement?.getAttribute("role") === "switch");
    await cloud.focus();
    await page.keyboard.press("Space");
    await page.waitForFunction(
      () =>
        document.querySelector('[data-slot="cloud"] [role=switch]')?.getAttribute("aria-busy") ===
        "true",
    );
    assert.ok(await focused(), "focus stays on the switch during the POST");
    await page.locator("[data-sonner-toast]", { hasText: "Cloud features are on" }).waitFor();
    await page.waitForFunction(
      () => !document.querySelector('[data-slot="cloud"] [role=switch]')?.hasAttribute("aria-busy"),
    );
    assert.ok(await focused(), "focus stays on the switch after it");
    await page.keyboard.press("Space");
    await page.locator("[data-sonner-toast]", { hasText: "Cloud features are off" }).waitFor();
    assert.equal(await cloud.isChecked(), false, "a second Space toggles again");
    // The browser logs the request it was told to fail: expected.
    problems.splice(0, problems.length, ...problems.filter((p) => !p.includes("Failed to load")));

    // The saved default moves to auto: the new-link form, not touched, shows it too.
    await part(page, "people").getByRole("button", { name: "New link" }).click();
    const notes = page.locator(".new-link").getByRole("combobox", { name: "Their notes" });
    assert.match(await notes.innerText(), /Hold notes/);
    await part(page, "review").getByLabel("Send notes straight to the agent").check();
    await page.locator("[data-sonner-toast]", { hasText: "go straight to the agent" }).waitFor();
    await page.waitForFunction(() =>
      /Send notes straight/.test(
        document.querySelector('.new-link [role=combobox][aria-label="Their notes"]')
          ?.textContent ?? "",
      ),
    );
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

/**
 * Settings with the notes default on hold and the page's clock stopped, so a choice is saved when the test says.
 * Every settings read is answered by the server at once and reaches the page at `land()`.
 */
async function notesDefault() {
  assert.equal((await call("POST", "/api/share/default", { auto: false })).status, 200);
  const tab = await ownerTab();
  const { page } = tab;
  // The new-link form, not touched, follows the settings last read: it says when a read has landed.
  await part(page, "people").getByRole("button", { name: "New link" }).click();
  const form = page.locator(".new-link").getByRole("combobox", { name: "Their notes" });
  await form.filter({ hasText: "Hold notes" }).waitFor();
  let gate = Promise.withResolvers<void>();
  let open = false;
  await page.route("**/hub/api/settings", async (route) => {
    const response = await route.fetch();
    if (!open) await gate.promise;
    await route.fulfill({ response });
  });
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  const pause = () => page.clock.runFor(400);
  return {
    ...tab,
    hold: part(page, "review").getByLabel("Hold notes for me"),
    auto: part(page, "review").getByLabel("Send notes straight to the agent"),
    stored: async () =>
      (await call<{ auto: boolean }>("GET", "/api/share/default")).data.auto ? "auto" : "hold",
    pause,
    /** The pause ends and the server takes the choice: the page reads the settings again. */
    saved: async () => {
      const read = page.waitForRequest("**/hub/api/settings");
      await pause();
      await read;
    },
    /**
     * Let the reads through until the page shows the one that says `says`. A save starts the top bar's read at once
     * and the view's after a render, so that one can come to the route later, under load after this is called.
     */
    land: async (says: string) => {
      open = true;
      gate.resolve();
      await form.filter({ hasText: says }).waitFor();
      open = false;
      gate = Promise.withResolvers<void>();
    },
    /** The server's answer to a save of this choice. */
    answered: (choice: "auto" | "hold") =>
      page.waitForResponse(
        (r) =>
          r.url().endsWith("/hub/api/settings/review") &&
          r.request().postDataJSON().auto === (choice === "auto"),
      ),
  };
}

test("settings: the notes default chosen last is the one shown and saved, though a read from before it is late", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems, hold, auto, stored, saved, land } = await notesDefault();
  try {
    // The read after the first save lands while the second choice waits for its own.
    await auto.check();
    await saved();
    await hold.check();
    await land("Send notes straight");
    assert.ok(await hold.isChecked(), "the read does not change the choice");
    await saved();
    assert.equal(await stored(), "hold");
    await land("Hold notes");
    assert.ok(await hold.isChecked());
    // It is not here at all when the second choice is saved.
    await auto.check();
    await saved();
    await hold.check();
    await saved();
    assert.equal(await stored(), "hold", "the second choice is sent too");
    assert.ok(await hold.isChecked());
    assert.deepEqual(problems, []);
  } finally {
    // A settings read may still be held, or on its way to the server.
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await context.close();
  }
});

test("settings: the notes default chosen while a save runs, or just before leaving, is saved; a refused one goes back", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems, hold, auto, stored, pause, saved, answered } =
    await notesDefault();
  try {
    const save = Promise.withResolvers<void>();
    await page.route(
      "**/hub/api/settings/review",
      async (route) => {
        await save.promise;
        await route.continue();
      },
      { times: 1 },
    );
    await auto.check();
    await pause();
    await hold.check();
    await pause();
    const second = answered("hold");
    save.resolve();
    await second;
    assert.equal(await stored(), "hold", "the choice made during the save follows it");
    assert.ok(await hold.isChecked());

    await page.route("**/hub/api/settings/review", (route) => route.abort(), { times: 1 });
    await auto.check();
    await pause();
    await page.waitForFunction(
      () => document.querySelector("#set-mode-hold")?.getAttribute("aria-checked") === "true",
    );
    await auto.check();
    await saved();
    assert.equal(await stored(), "auto", "it can be chosen again");

    // A save that fails while later choices wait: the last one is sent, though it is the choice that failed.
    const failing = Promise.withResolvers<void>();
    await page.route(
      "**/hub/api/settings/review",
      async (route) => {
        await failing.promise;
        await route.abort();
      },
      { times: 1 },
    );
    await hold.check();
    await pause();
    await auto.check();
    await pause();
    await hold.check();
    await pause();
    const retried = answered("hold");
    failing.resolve();
    await retried;
    assert.equal(await stored(), "hold", "the last choice is sent after the failed one");
    assert.ok(await hold.isChecked());
    // The browser logs the requests it was told to fail: expected.
    problems.splice(0, problems.length, ...problems.filter((p) => !p.includes("Failed to load")));

    const left = answered("auto");
    await auto.check();
    await page.locator("#topbar .tb-menu").click();
    await page.locator('[role="menu"] [data-view="pages"]').click();
    await left;
    assert.equal(await stored(), "auto", "leaving inside the pause saves the choice");
    assert.deepEqual(problems, []);
  } finally {
    // A settings read may still be held, or on its way to the server.
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await context.close();
  }
});

test("settings: always on under Windows' Task Scheduler says so, and offers no install command", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab();
  try {
    // As the server reports a scheduled task that runs it (`server install` on Windows).
    await context.route("**/hub/api/settings", async (route) => {
      const res = await route.fetch();
      const data = (await res.json()) as { network: { always_on: Record<string, unknown> } };
      data.network.always_on = { mode: "service", supervisor: "schtasks", unit: "austere-axi" };
      await route.fulfill({ response: res, json: data });
    });
    await page.reload();
    await page.locator("h1", { hasText: "Settings" }).waitFor();
    const always = part(page, "network").locator('[data-always="service"]');
    await always.waitFor();
    assert.match(
      await always.innerText(),
      /On: Task Scheduler starts it when you sign in \(austere-axi\), and its launcher starts it again when it fails \(up to 5 times in 2 minutes\)\./,
    );
    assert.doesNotMatch(await always.innerText(), /server install/);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});
