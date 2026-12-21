// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): the Inbox as the owner's one list for what
// agents need. A card a Claude Code chat posted opens that chat at the card; a card no chat posted opens over the
// Inbox as before; a chip per chat narrows the Inbox to its cards. Intent: the top-bar-inbox part of the chats plan
// ("Inbox filters by chat and opens a chat at its card").
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import type { CardsResponse } from "../../src/shared/hub-api.ts";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { ownerHeaders } from "../owner.ts";
import { freePort } from "../port.ts";
import { waitForHealth } from "../health.ts";

const STATE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-inbox-browser-")));
const CONFIG = path.join(STATE, "claude");
const CLI = path.resolve("src/cli/main.ts");
let port: number;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined;
let env: NodeJS.ProcessEnv;
const ids: Record<string, string> = {};

function call<T>(method: string, route: string, body?: unknown): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const r = http.request(
    {
      host: "127.0.0.1",
      port,
      method,
      path: route,
      headers: {
        "content-type": "application/json",
        host: `127.0.0.1:${port}`,
        ...(route.startsWith("/api/")
          ? { "x-austere-key": ownerHeaders(STATE)["x-austere-key"] }
          : { cookie: ownerHeaders(STATE).cookie, origin: `http://127.0.0.1:${port}` }),
      },
    },
    (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve(JSON.parse(data) as T));
    },
  );
  r.on("error", reject);
  r.end(body === undefined ? undefined : JSON.stringify(body));
  return promise;
}

function cli(args: string[], input = "", extra: NodeJS.ProcessEnv = {}): string {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    env: { ...env, ...extra },
    input,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout;
}

/** A card posted as Claude Code's own session posts it (`session` ""): no chat. */
function post(title: string, session: string): string {
  const out = cli(["card", "post", "--title", title, "--action", "Yes"], "", {
    CLAUDE_CODE_SESSION_ID: session,
  });
  return /\b([a-f0-9]{12})\b/.exec(out)?.[1] ?? "";
}

/** The plugin's SessionStart hook for `session`, this test process standing in for Claude Code. */
function startChat(session: string): void {
  fs.writeFileSync(
    path.join(CONFIG, "sessions", `${process.pid}.json`),
    JSON.stringify({ pid: process.pid, sessionId: session, procStart: "134050000000000000" }),
  );
  cli(
    ["chat", "hook", "start"],
    JSON.stringify({
      session_id: session,
      transcript_path: path.join(CONFIG, "projects", "shop", `${session}.jsonl`),
      cwd: STATE,
      source: "startup",
    }),
    { CLAUDE_PID: String(process.pid) },
  );
}

before(async () => {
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
  port = await freePort();
  fs.mkdirSync(path.join(CONFIG, "sessions"), { recursive: true });
  env = {
    ...process.env,
    AUSTERE_AXI_STATE_DIR: STATE,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_TAILSCALE: "1",
    AUSTERE_AXI_NO_PR_STATUS: "1",
    AUSTERE_AXI_LINK_HOST: "127.0.0.1",
    AUSTERE_AXI_CLOUD_URL: "http://127.0.0.1:9",
    AUSTERE_AXI_NO_OPEN: "1",
    OPENUI_TELEMETRY_DISABLED: "1",
    CLAUDE_CONFIG_DIR: CONFIG,
  };
  startChat("chat-one");
  startChat("chat-two");
  ids.one = post("Which database for sessions?", "chat-one");
  ids.two = post("Ship the search page?", "chat-two");
  ids.loose = post("Release notes need a look", "");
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
  fs.rmSync(STATE, { recursive: true, force: true });
});

async function inbox(
  width: number,
): Promise<{ page: Page; problems: string[]; close(): Promise<void> }> {
  const context = await browser.newContext({
    viewport: { width, height: width > 500 ? 900 : 844 },
  });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console error: ${m.text()}`);
  });
  const { code } = await call<{ code: string }>("POST", "/api/login", {});
  await page.goto(`http://127.0.0.1:${port}/?view=inbox&login=${code}`);
  await page.locator(".cards-grid").first().waitFor();
  return { page, problems, close: () => context.close() };
}

test("the Inbox has a chip per chat that posted a card; picking one narrows the cards, and the choice is in the address", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await inbox(1440);
  try {
    const all = (await call<CardsResponse>("GET", "/hub/api/cards")).groups.flatMap((g) => g.cards);
    assert.equal(all.length, 3);
    assert.equal(await page.locator("[data-card]").count(), 3);
    const chips = page.locator(".chat-chip");
    await chips.first().waitFor();
    assert.equal(await chips.count(), 2, "one chip for each chat that posted");
    await page.locator(`.chat-chip[data-chat="chat-two"]`).click();
    await page.waitForURL(/chat=chat-two/);
    assert.deepEqual(
      await page
        .locator("[data-card]")
        .evaluateAll((els) => els.map((e) => e.getAttribute("data-card"))),
      [ids.two],
    );
    assert.equal(
      await page.locator(`.chat-chip[data-chat="chat-two"]`).getAttribute("aria-pressed"),
      "true",
    );
    // Picking it again leaves the filter.
    await page.locator(`.chat-chip[data-chat="chat-two"]`).click();
    await page.waitForFunction(() => document.querySelectorAll("[data-card]").length === 3);
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("a card a chat posted opens that chat at the card; one no chat posted opens over the Inbox", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await inbox(1440);
  try {
    await page.locator(`[data-card="${ids.one}"] .cc-open`).click();
    await page.waitForURL(new RegExp(`view=chats&chat=chat-one&card=${ids.one}`));
    await page.locator(".chats-list").waitFor({ state: "attached" });
    assert.equal(
      await page.locator("#topbar [data-view=chats]").getAttribute("aria-current"),
      "page",
    );
    // The chat's card is open, showing its title, with the list of chats beside it.
    await page.locator(".cf-card, [role=dialog]").first().waitFor();
    assert.ok(await page.getByText("Which database for sessions?").first().isVisible());
    assert.equal(
      await page.locator(`.chats-list a[data-chat="chat-one"]`).getAttribute("aria-current"),
      "true",
    );

    await page.goto(`http://127.0.0.1:${port}/?view=inbox`);
    await page.locator(`[data-card="${ids.loose}"] .cc-open`).click();
    await page.locator(".cf-card, [role=dialog]").first().waitFor();
    assert.match(page.url(), /view=inbox/, "it stays in the Inbox");
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("a card opened in its chat from the Inbox counts as seen", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await inbox(1440);
  try {
    const seen = async () =>
      (await call<CardsResponse>("GET", "/hub/api/cards")).groups
        .flatMap((g) => g.cards)
        .find((c) => c.id === ids.two)?.seen_at;
    assert.equal(await seen(), null, "posted and not opened yet");
    const marked = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/hub/api/cards/seen" && r.request().method() === "POST",
    );
    await page.locator(`[data-card="${ids.two}"] .cc-open`).click();
    await page.waitForURL(new RegExp(`card=${ids.two}`));
    await marked;
    assert.notEqual(await seen(), null, "the card the chat opened is seen");
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("with a chat picked, the Inbox tab's own address leaves the chat, so a new-tab click opens the whole Inbox", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await inbox(1440);
  try {
    await page.locator(`.chat-chip[data-chat="chat-two"]`).click();
    await page.waitForURL(/chat=chat-two/);
    const href = await page.locator("#topbar a[data-view=inbox]").getAttribute("href");
    assert.ok(href && !href.includes("chat="), `no chat in ${href}`);
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("the Inbox tab counts the cards that wait on the owner", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await inbox(1440);
  try {
    const cards = (await call<CardsResponse>("GET", "/hub/api/cards")).groups
      .filter((g) => g.group !== "Sent" && g.group !== "Quiet")
      .flatMap((g) => g.cards);
    assert.ok(cards.length >= 3, "the three posted cards all wait on the owner");
    const tab = page.locator("#topbar a[data-view=inbox] .tb-count");
    await tab.waitFor();
    assert.equal(await tab.locator("[aria-hidden]").innerText(), String(cards.length));
    assert.equal(await tab.locator(".sr-only").innerText(), `${cards.length} items need you`);
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("on a phone the tab bar's Inbox count reads the same as the top bar's", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await inbox(390);
  try {
    const said = page.locator(".tabbar .sr-only");
    await said.first().waitFor({ state: "attached" });
    assert.equal(await said.first().innerText(), "3 items need you");
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("a failed read of the review pages shows the Inbox's error and a way to try again", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await inbox(1440);
  try {
    problems.length = 0;
    await page.route("**/hub/api/inbox**", (r) => r.fulfill({ status: 500, body: "{}" }));
    await page.goto(`http://127.0.0.1:${port}/?view=inbox`);
    await page.getByText("Could not load Inbox").waitFor();
    await page.getByRole("button", { name: "Try again" }).waitFor();
    await page.unroute("**/hub/api/inbox**");
    await page.getByRole("button", { name: "Try again" }).click();
    await page.locator(".cards-grid").first().waitFor();
  } finally {
    await close();
  }
});

test("a project in the address scopes the cards and the page rows; All clears it from the address, and a reload keeps it cleared", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const dir = (name: string): string => {
    const d = path.join(STATE, "projects", name);
    fs.mkdirSync(d, { recursive: true });
    cli(["project", "add", d, "--name", name]);
    return d;
  };
  const changedPage = async (folder: string, title: string): Promise<void> => {
    const file = path.join(folder, "page.html");
    fs.writeFileSync(
      file,
      `<!doctype html><html><head><title>${title}</title><script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>
<body><script type="text/openui">
root = Stack([intro, detail])
intro = TextContent("${title}")
detail = TextContent("first draft")
</script></body></html>`,
    );
    const opened = await call<{ session: { id: string } }>("POST", "/api/open", { file });
    await call("POST", `/s/${opened.session.id}/viewed`, { rev: 1 });
    cli(["patch", file], 'detail = TextContent("second draft, by the agent")\n');
  };
  await changedPage(dir("alpha"), "Alpha page");
  await changedPage(dir("beta"), "Beta page");
  cli(["card", "post", "--title", "Alpha card", "--action", "Yes", "--project", "alpha"]);
  cli(["card", "post", "--title", "Beta card", "--action", "Yes", "--project", "beta"]);
  const { page, problems, close } = await inbox(1440);
  try {
    const titles = () =>
      page
        .locator("[data-card]")
        .evaluateAll((els) =>
          els.map(
            (e) =>
              e.getAttribute("aria-label") ??
              e.querySelector("[aria-label]")?.getAttribute("aria-label") ??
              "",
          ),
        );
    await page.goto(`http://127.0.0.1:${port}/?view=inbox&project=alpha`);
    await page.locator(".row-title", { hasText: "Alpha page" }).waitFor();
    assert.equal(await page.locator(".row-title", { hasText: "Beta page" }).count(), 0);
    const shown = (await titles()).join("\n");
    assert.match(shown, /Alpha card/);
    assert.doesNotMatch(shown, /Beta card/);
    await page.locator(".fchip", { hasText: /^All$/ }).click();
    await page.waitForFunction(() => !location.search.includes("project="));
    await page.locator(".row-title", { hasText: "Beta page" }).waitFor();
    await page.reload();
    await page.locator(".row-title", { hasText: "Beta page" }).waitFor();
    assert.ok(!page.url().includes("project="), "still cleared after a reload");
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("page rows are held while a card is looked at: a page that starts to need the owner waits for the pointer to leave, and a kind chip still hides every row at once", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const folder = path.join(STATE, "held");
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "held.html");
  fs.writeFileSync(
    file,
    `<!doctype html><html><head><title>Held page</title><script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>
<body><script type="text/openui">
root = Stack([intro, detail])
intro = TextContent("Held page")
detail = TextContent("first draft")
</script></body></html>`,
  );
  const opened = await call<{ session: { id: string } }>("POST", "/api/open", { file });
  await call("POST", `/s/${opened.session.id}/viewed`, { rev: 1 });
  const { page, problems, close } = await inbox(1440);
  try {
    // Not needing the owner, the page is a Quiet row under the cards; needing them, a row in Waiting on you.
    const row = page
      .locator("section.cards-group", { has: page.locator("h2", { hasText: "Waiting on you" }) })
      .locator(".row-title", { hasText: "Held page" });
    await page.locator(`[data-card="${ids.one}"]`).hover();
    assert.equal(await row.count(), 0, "not waiting on the owner before the agent changes it");
    const read = page.waitForResponse((r) => r.url().includes("/hub/api/inbox") && r.ok());
    cli(["patch", file], 'detail = TextContent("second draft, by the agent")\n');
    await read;
    assert.equal(await row.count(), 0, "the page row waits while the card is looked at");
    await page.mouse.move(2, 2);
    await row.waitFor();
    // Looking at a card again, a kind chip the owner presses narrows to cards at once.
    await page.locator(`[data-card="${ids.one}"]`).hover();
    await page.locator(".fchip.k-decision").focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      () => document.querySelector(".fchip.k-decision")?.getAttribute("aria-pressed") === "true",
    );
    assert.equal(await row.count(), 0, "the kind chip hides the page rows during the hover");
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});
