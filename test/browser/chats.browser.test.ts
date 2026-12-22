// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): the hub's Chats view on a recorded Claude
// Code session (test/fixtures/chats, recorded by Claude Code, its times moved to end a minute ago) and the cards and
// pages that session's hooks and commands made. The ask: the chat list with status dots and subagents nested under
// their parent; the chat read from its record with replies as markdown, thinking and tool calls folded, cards inline
// with the one that waits open; Everything / Cards only; an answered card folds to Sent and the next one that waits
// opens with no flash; the ticket's facts above the summary page in the review frame, tabs for the chat's other
// pages; a subagent read only; no composer on a recorded chat; a phone stepping list, chat, ticket. Set CHATS_SHOTS to a folder to keep
// screenshots (1440x900 and 390x844, light and dark).
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { recordTerminal } from "../../src/cli/card-thread.ts";
import type { CardsResponse, ChatDetailResponse } from "../../src/shared/hub-api.ts";
import { ownerHeaders } from "../owner.ts";
import { freePort } from "../port.ts";
import { waitForHealth } from "../health.ts";

const STATE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-chats-browser-")));
const CONFIG = path.join(STATE, "claude");
const HUB = path.join(STATE, "state");
const REPO = path.join(STATE, "shop");
const CLI = path.resolve("src/cli/main.ts");
const FIXTURE = path.join("test", "fixtures", "chats");
/** The chat's id: its first session's. */
const SESSION = "5d1c2b9e";
let port: number;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined;
let env: NodeJS.ProcessEnv;
/** The cards' ids, oldest first: the first sits among the early turns, the last two at the end. */
const CARDS: string[] = [];
let otherPage: string;

const SUMMARY = `root = Stack([goalHead, goal, openHead, open], "column", "s")
goalHead = TextContent("Goal", "small-heavy")
goal = MarkDownRenderer("Sessions in Postgres, dual-write for a week.")
openHead = TextContent("Open", "small-heavy")
open = MarkDownRenderer("The cutover window.")
`;

function cli(args: string[], extra: NodeJS.ProcessEnv = {}, input = ""): string {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    env: { ...env, ...extra },
    input,
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return r.stdout;
}

function standIn(): string {
  const dir = path.join(STATE, "bin");
  fs.mkdirSync(dir, { recursive: true });
  const fake = path.resolve("test", "fake-claude.ts");
  if (process.platform === "win32")
    fs.writeFileSync(path.join(dir, "claude.cmd"), `@"${process.execPath}" "${fake}" %*\r\n`);
  else {
    fs.writeFileSync(
      path.join(dir, "claude"),
      `#!/bin/sh\nexec '${process.execPath.replace(/'/g, `'\\''`)}' '${fake.replace(/'/g, `'\\''`)}' "$@"\n`,
      { mode: 0o755 },
    );
  }
  return dir;
}

function login(): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const r = http.request(
    {
      host: "127.0.0.1",
      port,
      method: "POST",
      path: "/api/login",
      headers: {
        "content-type": "application/json",
        "x-austere-key": ownerHeaders(HUB)["x-austere-key"],
      },
    },
    (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve((JSON.parse(data) as { code: string }).code));
    },
  );
  r.on("error", reject);
  r.end("{}");
  return promise;
}

/** A decision whose body asks one choice, as an agent posts it: the question the open card is answered through. */
function post(title: string, question: string, session = SESSION): string {
  const body = `root = Stack([why, pick])
why = TextContent("${question}")
pick = TradeoffChart("window", "Easy to run", "Low traffic", [night, morning], "Weekday night", {required: false}, ["Low cost"])
night = TradeoffOption("Weekday night", 3, 1, [2], ["the team is awake", "busier", "no extra cost"])
morning = TradeoffOption("Saturday morning", 1, 3, [3], ["someone must be on call", "quietest", "no extra cost"])
`;
  const file = path.join(STATE, `${title.replace(/\W+/g, "-")}.txt`);
  fs.writeFileSync(file, body);
  const out = cli(
    ["card", "post", "--title", title, "--body", file, "--action", "Use this window"],
    { CLAUDE_CODE_SESSION_ID: session },
  );
  const id = /\bid: "?([a-f0-9]{12})/.exec(out)?.[1];
  assert.ok(id, out);
  return id;
}

async function tab(
  width: number,
  scheme: "light" | "dark" = "dark",
  /** What follows ?view=chats; the chat is named, as a wide screen's first read of the view would pin it. */
  query = `&chat=${SESSION}`,
): Promise<{ page: Page; problems: string[]; close(): Promise<void> }> {
  const context = await browser.newContext({
    viewport: { width, height: width > 500 ? 900 : 844 },
    colorScheme: scheme,
  });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console error: ${m.text()}`);
  });
  await page.goto(`http://127.0.0.1:${port}/?view=chats${query}&login=${await login()}`);
  await page.locator(".ch-row").first().waitFor({ timeout: 8000 });
  return { page, problems, close: () => context.close() };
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
  env = {
    ...process.env,
    AUSTERE_AXI_STATE_DIR: HUB,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_TAILSCALE: "1",
    AUSTERE_AXI_NO_PR_STATUS: "1",
    AUSTERE_AXI_LINK_HOST: "127.0.0.1",
    AUSTERE_AXI_CLOUD_URL: "http://127.0.0.1:9",
    AUSTERE_AXI_NO_OPEN: "1",
    AUSTERE_AXI_CARD_POLL_MS: "100",
    AUSTERE_AXI_PULSE_MS: "300",
    AUSTERE_AXI_RUN_ID: "",
    OPENUI_TELEMETRY_DISABLED: "1",
    CLAUDE_CONFIG_DIR: CONFIG,
    // The Claude Code a chat started from the hub runs: a stand-in that answers the owner's words (test/fake-claude.ts).
    PATH: `${standIn()}${path.delimiter}${process.env.PATH ?? process.env.Path ?? ""}`,
    // This test process stands in for the chat's Claude Code, which is alive while the chat shows.
    CLAUDE_PID: String(process.pid),
  };
  fs.mkdirSync(HUB, { recursive: true });
  // The folder is a repository one commit ahead of main, as a feature branch is.
  fs.mkdirSync(REPO);
  const git = (...args: string[]) =>
    execFileSync("git", [
      "-C",
      REPO,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      ...args,
    ]);
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "start");
  git("checkout", "-q", "-b", "feat/search");
  git("commit", "-q", "--allow-empty", "-m", "add search");

  // The recorded session, moved to this folder and to end a minute ago.
  const record = fs.readFileSync(path.join(FIXTURE, "session.jsonl"), "utf8");
  const stamps = [...record.matchAll(/"timestamp":"([^"]+)"/g)].map((m) => Date.parse(m[1]));
  const shift = Date.now() - 60_000 - Math.max(...stamps);
  const dir = path.join(CONFIG, "projects", "shop");
  fs.mkdirSync(path.join(dir, SESSION, "subagents"), { recursive: true });
  const transcript = path.join(dir, `${SESSION}.jsonl`);
  fs.writeFileSync(
    transcript,
    `${record
      .replaceAll('"/home/dev/shop"', JSON.stringify(REPO))
      .replace(
        /"timestamp":"([^"]+)"/g,
        (_, t: string) => `"timestamp":"${new Date(Date.parse(t) + shift).toISOString()}"`,
      )}${JSON.stringify({ type: "pr-link", prUrl: "https://github.com/dev/shop/pull/7" })}\n`,
  );
  for (const name of ["agent-a1.jsonl", "agent-a1.meta.json"])
    fs.copyFileSync(path.join(FIXTURE, name), path.join(dir, SESSION, "subagents", name));
  fs.mkdirSync(path.join(CONFIG, "sessions"), { recursive: true });
  fs.writeFileSync(
    path.join(CONFIG, "sessions", `${process.pid}.json`),
    JSON.stringify({ pid: process.pid, sessionId: SESSION, procStart: "134050000000000000" }),
  );

  server = spawn(process.execPath, [CLI, "server", "--port", String(port)], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  await waitForHealth(port, server);

  // The plugin's SessionStart hook registers the session as a chat.
  cli(
    ["chat", "hook", "start"],
    {},
    JSON.stringify({
      session_id: SESSION,
      transcript_path: transcript,
      cwd: REPO,
      source: "startup",
    }),
  );
  // The first card sits among the early turns; the other two wait at the end.
  CARDS.push(post("Pick a database", "Which database holds the sessions?"));
  CARDS.push(post("Dual-write plan", "How long do both stores take writes?"));
  CARDS.push(post("When should reads cut over?", "The read path is in. When should reads move?"));
  const when = [
    Date.parse("2026-12-20T16:30:52.2Z") + shift,
    Date.now() - 70_000,
    Date.now() - 65_000,
  ];
  const db = new DatabaseSync(path.join(HUB, "hub.db"));
  db.exec("PRAGMA busy_timeout = 5000");
  CARDS.forEach((id, i) =>
    db
      .prepare("UPDATE cards SET session = ?, session_at = ? WHERE id = ?")
      .run(SESSION, when[i], id),
  );
  // What the hub read of the pull request the chat's record names (the server runs with its own reading off).
  db.prepare("INSERT INTO card_prs (url, facts) VALUES (?, ?)").run(
    "https://github.com/dev/shop/pull/7",
    JSON.stringify({
      state: "open",
      checks: "failed",
      failed: ["unit tests", "lint"],
      review: null,
      additions: 12,
      deletions: 3,
    }),
  );
  db.close();

  // The summary page the Stop hook keeps, and another page the chat wrote, both registered by `open`.
  const summary = path.join(HUB, "chats", SESSION, "summary.html");
  fs.mkdirSync(path.dirname(summary), { recursive: true });
  const page = (file: string, title: string, openui: string, session = SESSION) => {
    fs.writeFileSync(
      file,
      `<!doctype html>\n<html><head><meta charset="utf-8"><title>${title}</title>\n<script src="../dist/austere.js"></script></head>\n<body><script type="text/openui">\n${openui}</script></body></html>\n`,
    );
    cli(["open", file, "--no-open"], { CLAUDE_CODE_SESSION_ID: session });
  };
  page(summary, "Chat summary", SUMMARY);
  otherPage = path.join(STATE, "plan.html");
  page(otherPage, "Dual-write plan page", SUMMARY.replace("Sessions in Postgres", "The plan"));
  // A page belongs to the chat that opened it first, so the chat without a summary has one of its own.
  page(path.join(STATE, "index-plan.html"), "Index plan", SUMMARY, "no-summary");
});

after(async () => {
  await browser?.close();
  if (server && server.exitCode === null) {
    const exited = new Promise((r) => server.once("exit", r));
    server.kill();
    await exited;
  }
  fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

/** A screenshot, when the run is keeping them. */
async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.CHATS_SHOTS;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
}

test("the list: the chat with its status dot, its subagent nested under it, and New chat opening its dialog", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await tab(1440);
  try {
    const rows = page.locator(".ch-list .ch-row");
    assert.equal(await rows.count(), 2);
    const chat = rows.nth(0);
    assert.match((await chat.textContent()) ?? "", /Probe chat/);
    assert.match((await chat.textContent()) ?? "", /3 waiting/);
    assert.equal(await chat.locator('[role="img"]').getAttribute("aria-label"), "Needs you");
    // The subagent sits inside the chat's own item, read only.
    const agent = page.locator(".ch-list li .ch-agents .ch-row.sub");
    assert.match((await agent.textContent()) ?? "", /Count the files/);
    assert.match((await agent.textContent()) ?? "", /read only/);
    const create = page.getByRole("button", { name: "New chat", exact: true });
    assert.equal(await create.isDisabled(), false);
    await create.click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    for (const label of [
      "A new worktree",
      "The folder itself",
      "Read only",
      "Agent decides",
      "Only when I ask",
    ])
      assert.ok(await dialog.getByText(label).count(), label);
    await page.keyboard.press("Escape");
    // A chat from the recorded session is not a hub chat: no composer under it.
    assert.equal(await page.locator(".ch-composer").count(), 0);
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("the chat: markdown replies, thinking and tool calls folded, cards inline with the waiting one open, Cards only", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await tab(1440);
  try {
    const turns = page.locator(".ch-turn");
    assert.match((await turns.first().textContent()) ?? "", /hello/);
    assert.ok((await page.locator(".ch-turn.mate").count()) > 3);
    // Every fold is shut until the owner opens it.
    const folds = page.locator(".ch-fold");
    assert.ok((await folds.count()) > 0);
    assert.equal(await page.locator(".ch-fold[open]").count(), 0);
    assert.match(
      (await page.locator(".ch-fold summary").first().textContent()) ?? "",
      /Thinking|tool call/,
    );
    assert.equal(
      (await page.locator(".ch-fold summary", { hasText: "Thinking" }).count()) > 0,
      true,
    );
    // The summary hook's turn is one line: the words the server gives it (test/chats.test.ts checks those).
    const detail = (await (
      await fetch(`http://127.0.0.1:${port}/hub/api/chats/${SESSION}`, {
        headers: ownerHeaders(HUB),
      })
    ).json()) as ChatDetailResponse;
    const note = detail.turns.find((t) => t.who === "note")?.text;
    assert.ok(note);
    assert.equal(await page.locator(".ch-note summary").textContent(), note);
    // The last card that waits is the open one; the others are one line.
    const open = page.locator(".ch-card-open");
    assert.equal(await open.count(), 1);
    assert.equal(await open.getAttribute("data-card"), CARDS[2]);
    // A first read lands on the end of the chat, so the open card is in view and its frame can draw (a frame out of
    // view is held back by the browser).
    await page.locator(".ch-card-open:not(.arriving)").waitFor();
    assert.ok(await open.locator("footer").isVisible());
    assert.equal(await page.locator(".ch-card-open.arriving").count(), 0);
    assert.deepEqual(
      await page
        .locator(".ch-card")
        .evaluateAll((els) => els.map((e) => e.getAttribute("data-card"))),
      [CARDS[0], CARDS[1]],
    );
    // Cards sit where they were posted: the first among the early turns, before the later turns.
    const order = await page
      .locator(".ch-thread > div")
      .evaluateAll((els) =>
        els.map((e) =>
          [...e.querySelectorAll("[data-card]")].map((c) => c.getAttribute("data-card")),
        ),
      );
    assert.deepEqual(order.flat(), CARDS);
    // The first card sits before the turns that follow it, not at the end.
    assert.ok(order.findIndex((ids) => ids.includes(CARDS[0])) < order.length - 3);
    // Cards only.
    await page.getByRole("radio", { name: "Everything" }).focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(
      await page.getByRole("radio", { name: "Cards only" }).getAttribute("aria-checked"),
      "true",
    );
    assert.equal(await page.locator(".ch-turn").count(), 0);
    assert.equal(await page.locator("[data-card]").count(), 3);
    await page.getByRole("radio", { name: "Everything" }).click();
    assert.ok((await page.locator(".ch-turn").count()) > 3);
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("the ticket: the facts austere-axi reads above the summary page in the review frame, and a tab for the other page", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await tab(1440);
  try {
    const facts = await page
      .locator(".ch-facts")
      .evaluate((dl) =>
        [...dl.querySelectorAll("dt")].map((dt) => [
          dt.textContent,
          dt.nextElementSibling?.textContent,
        ]),
      );
    const fact = (name: string) => facts.find(([n]) => n === name)?.[1] ?? "";
    assert.match(fact("Status") ?? "", /Needs you · 3 waiting/);
    assert.match(fact("Folder") ?? "", /shop/);
    assert.match(fact("Branch") ?? "", /feat\/search · 1 ahead/);
    assert.match(fact("PRs") ?? "", /#7/);
    assert.match(fact("PRs") ?? "", /Checks failed: unit tests, lint/);
    assert.match(fact("Subagents") ?? "", /1 subagent/);
    assert.match(fact("Model") ?? "", /claude-haiku-5-5/);
    assert.match(fact("Spent") ?? "", /^\$0\.00 · 2 min/);
    // The summary page: the review page in its own frame (the page itself is the frame inside it), with the review
    // page's own Annotate tool in its panel.
    const frame = page.frameLocator("iframe.ch-page");
    await frame.frameLocator("iframe").getByText("Sessions in Postgres").waitFor();
    // The page has no top bar of its own inside the ticket.
    assert.equal(await frame.locator("#topbar").count(), 0);
    const toggle = frame.locator("button.panel-toggle");
    await toggle.click();
    const annotate = frame.locator("[data-mode=annotate]");
    await annotate.click();
    assert.equal(await annotate.getAttribute("aria-checked"), "true");
    await page.keyboard.press("Escape");
    const tabs = page.locator(".ch-tabs [role=tab]");
    assert.deepEqual(await tabs.allTextContents(), ["Summary", "Dual-write plan page"]);
    // A screen reader goes from each tab to the panel it changes, which the picked tab names.
    const panel = page.getByRole("tabpanel", { name: "Summary", exact: true });
    assert.equal(await panel.locator("iframe.ch-page").count(), 1);
    assert.deepEqual(
      await tabs.evaluateAll((els) =>
        els.map((e) =>
          document.getElementById(e.getAttribute("aria-controls") ?? "")?.getAttribute("role"),
        ),
      ),
      ["tabpanel", "tabpanel"],
    );
    await tabs.nth(1).click();
    await page.getByRole("tabpanel", { name: "Dual-write plan page", exact: true }).waitFor();
    await page
      .frameLocator("iframe.ch-page")
      .frameLocator("iframe")
      .getByText("The plan")
      .waitFor();
    assert.equal(await tabs.nth(1).getAttribute("aria-selected"), "true");
    // The arrow keys move between the tabs, and only the selected one is a Tab stop.
    await tabs.nth(1).focus();
    await page.keyboard.press("ArrowLeft");
    assert.equal(await tabs.nth(0).getAttribute("aria-selected"), "true");
    assert.deepEqual(await tabs.evaluateAll((els) => els.map((e) => e.getAttribute("tabindex"))), [
      "0",
      "-1",
    ]);
    // Alt+Left is the browser's Back: it does not move the tabs.
    await tabs.nth(0).focus();
    await page.keyboard.press("Alt+ArrowRight");
    assert.equal(await tabs.nth(0).getAttribute("aria-selected"), "true");
    // Nothing in the frame leads out to the hub or to another page, which would open inside the ticket.
    await frame.locator(".menu-btn").click();
    await frame.locator('[role="menuitem"]').first().waitFor();
    assert.equal(await frame.locator('[data-cmd="goto"], [data-cmd="next-unanswered"]').count(), 0);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+k");
    assert.equal(await frame.getByRole("dialog", { name: "Go to page" }).count(), 0);
    assert.equal(await frame.locator("a.bar-home, .bar-search").count(), 0);
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("a subagent: read only, with no summary page and no box", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await tab(1440);
  try {
    await page.locator(".ch-agents .ch-row").click();
    await page.getByText("Reply number 10.").waitFor();
    assert.match((await page.locator(".ch-state").textContent()) ?? "", /read only/);
    assert.equal(await page.locator(".ch-switch").count(), 0);
    assert.equal(await page.locator("iframe.ch-page").count(), 0);
    assert.match((await page.locator(".ch-ticket").textContent()) ?? "", /no summary page/);
    // Its own facts, and whose it is: not the parent's status, waiting count or subagent count.
    const own = await page
      .locator(".ch-facts")
      .evaluate((dl) =>
        [...dl.querySelectorAll("dt")].map((dt) => [
          dt.textContent,
          dt.nextElementSibling?.textContent,
        ]),
      );
    assert.deepEqual(
      own.map(([n]) => n),
      ["Status", "Subagent", "Parent", "Folder"],
    );
    assert.equal(own[2][1], "Probe chat");
    assert.match(own[1][1] ?? "", /read only/);
    assert.ok(!/waiting|Needs you/.test(own[0][1] ?? ""));
    assert.equal(await page.locator(".ch-mid textarea, .ch-mid input").count(), 0);
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("a phone steps through the list, the chat and the ticket, and the browser's Back steps back", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await tab(390, "dark", "");
  try {
    const shown = (sel: string) => page.locator(sel).isVisible();
    const steps = async () => [
      await shown(".ch-left"),
      await shown(".ch-mid"),
      await shown(".ch-right"),
    ];
    // No chat in the address: the list, at its top, with no chat picked for the owner.
    assert.deepEqual(await steps(), [true, false, false]);
    assert.equal(new URL(page.url()).searchParams.has("chat"), false);
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    await page.locator(".ch-list .ch-row").first().click();
    assert.deepEqual(await steps(), [false, true, false]);
    await page.getByRole("button", { name: "Ticket" }).click();
    await page.locator(".ch-right .ch-facts").waitFor();
    assert.deepEqual(await steps(), [false, false, true]);
    // Back from the ticket is the chat, and from the chat the list: each step is an entry in the history.
    await page.goBack();
    assert.deepEqual(await steps(), [false, true, false]);
    await page.goBack();
    assert.deepEqual(await steps(), [true, false, false]);
    await page.goForward();
    assert.deepEqual(await steps(), [false, true, false]);
    // A link that names the chat opens the chat, with the open card drawn and in view.
    await page.goto(`${page.url().split("?")[0]}?view=chats&chat=${SESSION}`);
    await page.locator(".ch-card-open:not(.arriving)").waitFor();
    assert.deepEqual(await steps(), [false, true, false]);
    const box = (await page.locator(".ch-card-open").boundingBox())!;
    assert.ok(box.y < 844 && box.y + box.height > 0, "the open card is on screen");
    await page.getByRole("button", { name: "Back to the chats" }).click();
    assert.deepEqual(await steps(), [true, false, false]);
    // Nothing runs wider than the phone.
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 390);
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("the chat at 1440 and 390, light and dark: each view draws its page, and CHATS_SHOTS keeps pictures", async (t) => {
  if (skipReason) return t.skip(skipReason);
  for (const scheme of ["light", "dark"] as const) {
    const wide = await tab(1440, scheme);
    try {
      await wide.page.locator(".ch-card-open:not(.arriving) iframe").waitFor();
      await wide.page
        .frameLocator("iframe.ch-page")
        .frameLocator("iframe")
        .getByText("Sessions in Postgres")
        .waitFor();

      await shot(wide.page, `chats-1440-${scheme}`);
    } finally {
      await wide.close();
    }
    const phone = await tab(390, scheme, "");
    try {
      await shot(phone.page, `chats-390-list-${scheme}`);
      await phone.page.locator(".ch-list .ch-row").first().click();
      await phone.page.locator(".ch-card-open:not(.arriving)").waitFor();
      await shot(phone.page, `chats-390-chat-${scheme}`);
      await phone.page.getByRole("button", { name: "Ticket" }).click();
      await phone.page
        .frameLocator("iframe.ch-page")
        .frameLocator("iframe")
        .getByText("Sessions in Postgres")
        .waitFor();
      await shot(phone.page, `chats-390-ticket-${scheme}`);
    } finally {
      await phone.close();
    }
  }
});

/** A session that is another chat: started by the hook, with the cards it posts (given a time, to sit in order). */
function otherChat(
  session: string,
  cwd = REPO,
): {
  post(title: string, kind?: string, ago?: number, more?: { body?: string; task?: string }): string;
} {
  cli(
    ["chat", "hook", "start"],
    {},
    JSON.stringify({
      session_id: session,
      transcript_path: path.join(CONFIG, "projects", "shop", `${session}.jsonl`),
      cwd,
      source: "startup",
    }),
  );
  return {
    post(title, kind, ago = 1000, { body, task } = {}) {
      const out = cli(
        [
          ...["card", "post", "--title", title],
          ...(kind === "note" ? [] : ["--action", "Yes"]),
          ...(task ? ["--task", task] : []),
          ...(body ? ["--body", "-"] : []),
        ],
        { CLAUDE_CODE_SESSION_ID: session },
        body,
      );
      const id = /\bid: "?([a-f0-9]{12})/.exec(out)?.[1];
      assert.ok(id, out);
      const db = new DatabaseSync(path.join(HUB, "hub.db"));
      db.exec("PRAGMA busy_timeout = 5000");
      db.prepare(
        "UPDATE cards SET session = ?, session_at = ?, kind = COALESCE(?, kind) WHERE id = ?",
      ).run(session, Date.now() - ago, kind ?? null, id);
      db.close();
      return id;
    },
  };
}

test("with no chat in the address the most recent is pinned there, and another chat's activity does not swap it", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await tab(1440, "dark", "");
  try {
    await page.waitForURL((u) => u.searchParams.get("chat") === SESSION);
    assert.match((await page.locator(".ch-head h2").textContent()) ?? "", /Probe chat/);
    // Another session starts a chat and posts a card: it is the most recent now, and the chat read stays.
    otherChat("other-one").post("Another question");
    await page.locator(".ch-list > ul > li").nth(1).waitFor();
    assert.equal(await page.locator(".ch-list > ul > li").count(), 2);
    assert.ok(
      !/Probe chat/.test((await page.locator(".ch-list > ul > li").first().textContent()) ?? ""),
    );
    assert.equal(new URL(page.url()).searchParams.get("chat"), SESSION);
    assert.match((await page.locator(".ch-head h2").textContent()) ?? "", /Probe chat/);
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("a card being answered stays open when a newer one arrives; Fold closes a card that is open by default", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const mine = otherChat("hold-chat");
  const asked = mine.post("Which branch?", undefined, 5000);
  const { page, problems, close } = await tab(1440, "dark", "&chat=hold-chat");
  try {
    const open = page.locator(`.ch-card-open[data-card="${asked}"]`);
    await open.waitFor();
    // A waiting decision can be declined; the card has its own link-free body here, so nothing else is offered.
    await open.getByRole("button", { name: "Decline" }).waitFor();
    await open.getByRole("textbox", { name: "Reply" }).fill("Not sure yet");
    mine.post("A newer question");
    await page.locator(".ch-card", { hasText: "A newer question" }).waitFor();
    // The newer card waits too, but the one with an answer typed on it keeps its place.
    assert.equal(await open.count(), 1);
    assert.equal(await page.locator(".ch-card-open").count(), 1);

    // A card that is open only because it is the last one: Fold closes it.
    const note = otherChat("fold-chat").post("A note for you", "note");
    await page.goto(`http://127.0.0.1:${port}/?view=chats&chat=fold-chat`);
    const card = page.locator(`.ch-card-open[data-card="${note}"]`);
    await card.waitFor();
    await card.getByRole("button", { name: "Fold" }).click();
    await page.locator(`.ch-card[data-card="${note}"]`).waitFor();
    assert.equal(await page.locator(".ch-card-open").count(), 0);
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("a read that fails says so, and never shows another chat's words in its place", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, close } = await tab(1440);
  try {
    await page.route(`**/hub/api/chats/${SESSION}?agent=*`, (r) =>
      r.fulfill({ status: 500, json: { error: "internal error" } }),
    );
    await page.locator(".ch-agents .ch-row").click();
    await page.locator(".ch-scroll", { hasText: "austere-axi answered 500" }).waitFor();
    // The chat's own turns are not the subagent's.
    assert.equal(await page.locator(".ch-turn").count(), 0);
    assert.equal(await page.locator(".ch-card-open, .ch-card").count(), 0);
    assert.match((await page.locator(".ch-right").textContent()) ?? "", /answered 500/);
    // And a chat that cannot be read, picked while another is shown, is no reason to keep showing the other.
    await page.route("**/hub/api/chats/hold-chat", (r) =>
      r.fulfill({ status: 500, json: { error: "internal error" } }),
    );
    await page.locator(".ch-list > ul > li > .ch-row", { hasText: "2 waiting" }).click();
    await page.locator(".ch-scroll", { hasText: "austere-axi answered 500" }).waitFor();
    assert.equal(await page.locator(".ch-turn").count(), 0);
  } finally {
    await close();
  }
});

test("a phone's list opens at its top however long it is, and a chat picked from it at its open card", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await tab(390, "dark", "");
  try {
    // A window shorter than the four chats, so the list scrolls.
    await page.setViewportSize({ width: 390, height: 260 });
    await page.reload();
    await page.locator(".ch-list .ch-row").first().waitFor();
    assert.ok((await page.evaluate(() => document.documentElement.scrollHeight)) > 260, "premise");
    // The chat read in the background does not scroll the list to its own end.
    await page.locator(".ch-list .ch-row").nth(3).waitFor();
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    await page.locator(".ch-list .ch-row", { hasText: "Probe chat" }).click();
    await page.locator(".ch-card-open:not(.arriving)").waitFor();
    const box = (await page.locator(".ch-card-open").boundingBox())!;
    assert.ok(box.y < 260 && box.y + box.height > 0, "the open card is on screen");
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("answering: the card folds to Sent, the next one that waits opens, and nothing flashes in", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await tab(1440);
  try {
    const open = page.locator(".ch-card-open");
    await open.locator("iframe").waitFor({ state: "attached" });
    // What a card is when it takes its place in the chat: its height then, against its height once settled. A card that
    // opens as an empty box and grows when its frame draws is the flash itself.
    await page.evaluate(() => {
      const seen: { card: string; height: number }[] = [];
      (window as unknown as { __placed: typeof seen }).__placed = seen;
      const note = () => {
        for (const n of document.querySelectorAll<HTMLElement>(".ch-card-open:not(.arriving)")) {
          const card = n.getAttribute("data-card") ?? "";
          if (!seen.some((x) => x.card === card))
            seen.push({ card, height: n.getBoundingClientRect().height });
        }
      };
      new MutationObserver(note).observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class"],
      });
    });
    const answer = async (id: string) => {
      const card = page.locator(`.ch-card-open[data-card="${id}"]`);
      await card.locator("iframe").waitFor();
      await card.getByRole("button", { name: "Use this window" }).click();
      await card.getByRole("button", { name: "Send" }).click();
    };
    await answer(CARDS[2]);
    // It folds to one line saying Sent, and the card before it opens: its line stays while its body draws off to the
    // side, then it takes its place whole, and in view.
    await page.locator(`.ch-card[data-card="${CARDS[2]}"] .st`, { hasText: "Sent" }).waitFor();
    const next = page.locator(`.ch-card-open[data-card="${CARDS[1]}"]:not(.arriving)`);
    await next.waitFor();
    assert.equal(await page.locator(".ch-card-open").count(), 1);
    const box = await next.boundingBox();
    const win = page.viewportSize()!;
    assert.ok(box && box.y >= 0 && box.y + Math.min(box.height, 120) <= win.height, "in view");
    // Once its frame has drawn (it starts 160 px tall), the card is the height it took its place at.
    await page.waitForFunction(
      (id) =>
        document.querySelector<HTMLElement>(`[data-card="${id}"] iframe`)?.style.height !== "160px",
      CARDS[1],
    );
    const settled = (await next.boundingBox())!.height;
    const first = await page.evaluate(
      (id) =>
        (window as unknown as { __placed: { card: string; height: number }[] }).__placed.find(
          (x) => x.card === id,
        )?.height,
      CARDS[1],
    );
    assert.ok(first, "the card took its place");
    assert.ok(
      Math.abs(settled - first) <= 1,
      `and did not change size after: ${first} then ${settled}`,
    );
    await answer(CARDS[1]);
    await page.locator(`.ch-card[data-card="${CARDS[1]}"] .st`, { hasText: "Sent" }).waitFor();
    const last = page.locator(`.ch-card-open[data-card="${CARDS[0]}"]:not(.arriving)`);
    await last.waitFor();
    const lastBox = await last.boundingBox();
    assert.ok(
      lastBox && lastBox.y >= 0 && lastBox.y + Math.min(lastBox.height, 120) <= win.height,
      "the next card is in view",
    );
    // What was sent is what the hub holds.
    const r = await fetch(`http://127.0.0.1:${port}/hub/api/cards`, { headers: ownerHeaders(HUB) });
    const cards = ((await r.json()) as CardsResponse).groups.flatMap((g) => g.cards);
    for (const id of [CARDS[1], CARDS[2]]) {
      const c = cards.find((x) => x.id === id);
      assert.equal(c?.state, "sent");
      assert.equal(c?.answer?.action, "Use this window");
    }
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("a plain card that opens after an answer is brought into view, however far up the chat it sits", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const mine = otherChat("plain-chat");
  let ago = 100_000;
  const next = () => (ago -= 1000);
  const first = mine.post("First question", undefined, next());
  for (let i = 0; i < 4; i++) mine.post(`Note ${i}`, "note", next());
  const second = mine.post("Second question", undefined, next());
  for (let i = 4; i < 12; i++) mine.post(`Note ${i}`, "note", next());
  const { page, problems, close } = await tab(1440, "dark", "&chat=plain-chat");
  try {
    await page.setViewportSize({ width: 1440, height: 420 });
    const open = page.locator(`.ch-card-open[data-card="${second}"]`);
    await open.waitFor();
    await open.scrollIntoViewIfNeeded();
    await open.getByRole("button", { name: "Yes" }).click();
    await open.getByRole("button", { name: "Send" }).click();
    const card = page.locator(`.ch-card-open[data-card="${first}"]`);
    await card.waitFor();
    const box = await card.boundingBox();
    const win = page.viewportSize()!;
    assert.ok(box && box.y >= 0 && box.y + Math.min(box.height, 100) <= win.height, "in view");
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("a refused send keeps the card open with its answer and says so", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const mine = otherChat("refused-chat");
  const asked = mine.post("Which branch?");
  const { page, problems, close } = await tab(1440, "dark", "&chat=refused-chat");
  try {
    await page.route("**/hub/api/cards/answers", (r) =>
      r.fulfill({ status: 500, json: { error: "the hub is busy" } }),
    );
    const open = page.locator(`.ch-card-open[data-card="${asked}"]`);
    await open.getByRole("button", { name: "Yes" }).click();
    await open.getByRole("button", { name: "Send" }).click();
    await page.locator("[data-sonner-toast]", { hasText: "the hub is busy" }).waitFor();
    assert.equal(
      await open.getByRole("button", { name: "Yes" }).getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(await open.getByRole("button", { name: "Send" }).isEnabled(), true);
    assert.equal(await page.locator(`.ch-card[data-card="${asked}"] .st`).count(), 0);
    assert.equal(problems.filter((p) => !/500/.test(p)).length, 0, problems.join("\n"));
  } finally {
    await close();
  }
});

test("the ticket says when the chat works in a linked worktree", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const linked = path.join(STATE, "shop-wt");
  execFileSync("git", ["-C", REPO, "worktree", "add", "-q", "-b", "wt-branch", linked]);
  otherChat("worktree-chat", linked).post("From the worktree");
  const { page, close } = await tab(1440, "dark", "&chat=worktree-chat");
  try {
    const folder = page.locator(".ch-facts dt", { hasText: "Folder" }).locator("+ dd");
    await folder.waitFor();
    assert.match((await folder.textContent()) ?? "", /shop-wt · worktree/);
    assert.match((await page.locator(".ch-facts dd").first().textContent()) ?? "", /./);
  } finally {
    await close();
  }
});

test("a chat with a page but no summary yet says so in the panel its Summary tab names", async (t) => {
  if (skipReason) return t.skip(skipReason);
  otherChat("no-summary").post("Which index?");
  const { page, problems, close } = await tab(1440, "dark", "&chat=no-summary");
  try {
    const panel = page.getByRole("tabpanel", { name: "Summary", exact: true });
    assert.match((await panel.textContent()) ?? "", /No summary yet/);
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

// docs/cards.md, Run in Terminal: the exit status and the output come back as a line of the card's thread, on any card.
test("a command run from an open card leaves its exit status and output on the card", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const asked = otherChat("terminal-chat").post("Check the backup server");
  const { page, problems, close } = await tab(1440, "dark", "&chat=terminal-chat");
  try {
    const open = page.locator(`.ch-card-open[data-card="${asked}"]`);
    await open.waitFor();
    // As the server keeps a run that failed, which leaves the card waiting (finishRun).
    const db = new DatabaseSync(path.join(HUB, "hub.db"));
    db.exec("PRAGMA busy_timeout = 5000");
    recordTerminal(
      db,
      asked,
      "",
      "Step 1 failed: exit status 7\nChecking the backup server\ncurl: (7) Could not connect to server",
    );
    db.close();
    const result = open.getByRole("list", { name: "Thread" }).getByRole("listitem");
    await result.waitFor();
    assert.match((await result.textContent()) ?? "", /^Terminal · .*Step 1 failed: exit status 7/);
    assert.equal(
      await result.getByLabel("Terminal output").textContent(),
      "Checking the backup server\ncurl: (7) Could not connect to server",
    );
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

// docs/cards.md, The dashboard: an open card offers Done, on a note too, which asks nothing.
test("a note open in a chat has Done, which folds it away, and nothing to answer with", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const note = otherChat("note-chat").post("The index is rebuilt", "note");
  const { page, problems, close } = await tab(1440, "dark", "&chat=note-chat");
  try {
    const open = page.locator(`.ch-card-open[data-card="${note}"]`);
    const done = open.getByRole("button", { name: "Done" });
    await done.waitFor();
    assert.equal(await open.getByRole("textbox").count(), 0);
    assert.equal(await open.getByRole("button", { name: "Send" }).count(), 0);
    await done.click();
    await page.locator(`.ch-card[data-card="${note}"] .st`, { hasText: "done" }).waitFor();
    assert.equal(await open.count(), 0);
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("words left on a note's text in a chat can be sent from there", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const note = otherChat("noted-chat").post("The index is rebuilt", "note", undefined, {
    body: 'root = Stack([line])\nline = TextContent("The index was rebuilt overnight.")',
  });
  const { page, problems, close } = await tab(1440, "dark", "&chat=noted-chat");
  try {
    const open = page.locator(`.ch-card-open[data-card="${note}"]:not(.arriving)`);
    const frame = open.frameLocator("iframe");
    await frame.getByText("The index was rebuilt overnight.").click({ clickCount: 3 });
    await frame.locator("button:visible").first().click();
    await frame.locator("textarea:visible").fill("Errors were logged at 3");
    await page.keyboard.press("Enter");
    await open.locator(".ch-card-notes li", { hasText: "Errors were logged at 3" }).waitFor();
    await open.getByRole("button", { name: "Send" }).click();
    await page.locator(`.ch-card[data-card="${note}"] .st`, { hasText: "Sent" }).waitFor();
    assert.match(cli(["card", "answer", note]), /Errors were logged at 3/);
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

// docs/cards.md: a new version's line in the thread links to each statement that changed, and the link scrolls to it.
for (const width of [1440, 390])
  test(`a part named in an open card's thread is brought into view in the chat, at ${width}`, async (t) => {
    if (skipReason) return t.skip(skipReason);
    const chat = otherChat(`parts-${width}`);
    const names = Array.from({ length: 40 }, (_, i) => `p${i}`);
    const post = (first: string) =>
      chat.post("Ship on which day?", undefined, 1000, {
        task: `ship-${width}`,
        body: [
          `root = Stack([${names.join(", ")}])`,
          ...names.map((n, i) => `${n} = TextContent("${i ? `Paragraph ${i}` : first}")`),
        ].join("\n"),
      });
    post("Ship on Friday?");
    const asked = post("Ship on Thursday?");
    const { page, problems, close } = await tab(width, "dark", "");
    try {
      await page.goto(`http://127.0.0.1:${port}/?view=chats&chat=parts-${width}`);
      const open = page.locator(`.ch-card-open[data-card="${asked}"]:not(.arriving)`);
      const part = open.frameLocator("iframe").getByText("Ship on Thursday?");
      const named = open.getByRole("list", { name: "Thread" }).getByRole("button", { name: "p0" });
      await named.scrollIntoViewIfNeeded();
      // What shows of the chat: its pane, or on a phone the window.
      const pane = async () =>
        width === 390
          ? { y: 0, height: page.viewportSize()!.height }
          : (await page.locator(".ch-scroll").boundingBox())!;
      const above = async () => (await part.boundingBox())!.y < (await pane()).y;
      assert.ok(await above(), "premise: the part is above what shows");
      await named.click();
      const until = Date.now() + 5000;
      while ((await above()) && Date.now() < until) await page.waitForTimeout(50);
      const box = (await part.boundingBox())!;
      const { y, height } = await pane();
      assert.ok(box.y >= y && box.y + box.height <= y + height, "in view");
      assert.deepEqual(problems, []);
    } finally {
      await close();
    }
  });

/** A chat whose card has a body that draws in a frame, as the first chat's do. */
function framedChat(
  session: string,
  title: string,
): { card: string; post(title: string, framed?: boolean): string } {
  const chat = otherChat(session);
  const card = post(title, "Which window?", session);
  const db = new DatabaseSync(path.join(HUB, "hub.db"));
  db.exec("PRAGMA busy_timeout = 5000");
  db.prepare("UPDATE cards SET session = ?, session_at = ? WHERE id = ?").run(
    session,
    Date.now() - 20_000,
    card,
  );
  db.close();
  return {
    card,
    post(t, framed = false) {
      if (!framed) return chat.post(t);
      const id = post(t, "Which window?", session);
      const db = new DatabaseSync(path.join(HUB, "hub.db"));
      db.exec("PRAGMA busy_timeout = 5000");
      db.prepare("UPDATE cards SET session = ?, session_at = ? WHERE id = ?").run(
        session,
        Date.now() - 10,
        id,
      );
      db.close();
      return id;
    },
  };
}

test("a card the agent posts while the owner reads further up does not move the view, framed or plain", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const mine = otherChat("up-chat");
  let ago = 100_000;
  for (let i = 0; i < 14; i++) mine.post(`Note ${i}`, "note", (ago -= 1000));
  const framed = framedChat("up-framed", "Framed question");
  for (let i = 0; i < 14; i++) framed.post(`Later note ${i}`);
  for (const [session, post] of [
    ["up-chat", (title: string) => mine.post(title, undefined, 10)],
    ["up-framed", (title: string) => framed.post(title, true)],
  ] as const) {
    const { page, problems, close } = await tab(1440, "dark", `&chat=${session}`);
    try {
      await page.setViewportSize({ width: 1440, height: 420 });
      const scroller = page.locator(".ch-scroll");
      // The open card's frame has drawn, so no growth of it is still to come.
      await scroller.locator(".ch-card-open:not(.arriving)").first().waitFor();
      // The reader goes up from the end: a scroll event, which is what turns following off, only comes of a move.
      const frames = () =>
        page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
      await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await frames();
      await scroller.evaluate((el) => (el.scrollTop = 0));
      await frames();
      assert.ok(
        (await scroller.evaluate((el) => el.scrollHeight - el.clientHeight)) > 200,
        "premise",
      );
      const id = post(`Newer question for ${session}`);
      await page.locator(`.ch-card-open[data-card="${id}"]:not(.arriving)`).waitFor();
      assert.equal(await scroller.evaluate((el) => el.scrollTop), 0, session);
      assert.deepEqual(problems, []);
    } finally {
      await close();
    }
  }
});

test("a card stays open while the keyboard is in its body or a choice is picked there, though a newer one arrives", async (t) => {
  if (skipReason) return t.skip(skipReason);
  for (const [session, how] of [
    ["body-focus", "focus"],
    ["body-pick", "pick"],
  ] as const) {
    const chat = framedChat(session, `Question for ${session}`);
    const { page, problems, close } = await tab(1440, "dark", `&chat=${session}`);
    try {
      const open = page.locator(`.ch-card-open[data-card="${chat.card}"]:not(.arriving)`);
      const frame = open.frameLocator("iframe");
      await frame.getByText("Which window?").waitFor();
      if (how === "focus") await frame.locator("body").click({ position: { x: 4, y: 4 } });
      else {
        await frame.getByText("Weekday night").first().click();
        // The click leaves the keyboard in the body, which holds the card alone: the pick has to hold it without that.
        await page.locator(".ch-head h2").click();
      }
      const newer = chat.post("A newer question");
      await page
        .locator(`.ch-card[data-card="${newer}"], .ch-card-open[data-card="${newer}"]`)
        .waitFor();
      assert.equal(await open.count(), 1, how);
      assert.deepEqual(problems, []);
    } finally {
      await close();
    }
  }
});

test("words that outgrow a short chat after an answer are followed to the end", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const mine = otherChat("grow-chat");
  const first = mine.post("First question", undefined, 9000);
  const second = mine.post("Second question", undefined, 8000);
  const { page, problems, close } = await tab(1440, "dark", "&chat=grow-chat");
  try {
    const open = page.locator(`.ch-card-open[data-card="${second}"]`);
    await open.getByRole("button", { name: "Yes" }).click();
    await open.getByRole("button", { name: "Send" }).click();
    await page.locator(`.ch-card-open[data-card="${first}"]:not(.arriving)`).waitFor();
    let last = "";
    for (let i = 0; i < 16; i++) last = mine.post(`Later note ${i}`, "note", 100 - i);
    await page.locator(`[data-card="${last}"]`).waitFor();
    await page.waitForFunction(
      () => {
        const el = document.querySelector(".ch-scroll")!;
        return el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 4;
      },
      undefined,
      { timeout: 3000 },
    );
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("a card's link (the Inbox's click) opens that card in its chat, though a newer one waits, and counts it alone as seen", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const mine = otherChat("link-chat");
  const older = mine.post("Which branch to cut from?");
  const newer = mine.post("Which tag to use?");
  const { page, problems, close } = await tab(1440);
  try {
    const seen: string[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/hub/api/cards/seen"))
        seen.push(...(r.postDataJSON() as { ids: string[] }).ids);
    });
    await page.goto(`http://127.0.0.1:${port}/?view=chats&chat=link-chat&card=${older}`);
    const open = page.locator(`.ch-card-open[data-card="${older}"]`);
    await open.waitFor();
    assert.equal(await page.locator(".ch-card-open").count(), 1);
    assert.equal(
      await page.locator(`.ch-card[data-card="${newer}"]`).count(),
      1,
      "the newer one is folded",
    );
    await page.waitForFunction(async (id) => {
      const r = await fetch("/hub/api/cards");
      const all = (
        (await r.json()) as { groups: { cards: { id: string; seen_at: string | null }[] }[] }
      ).groups.flatMap((g) => g.cards);
      return all.find((c) => c.id === id)?.seen_at != null;
    }, older);
    assert.ok(!seen.includes(newer), "the newer one was not shown, so it is not seen");
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

// docs/hub.md, Chats: an answered card folds to "Sent" while the next that waits opens.
test("Back to a card's link after the card was answered leaves the card that waits open", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const mine = otherChat("answered-chat");
  const linked = mine.post("Which branch to cut from?", undefined, 2000);
  const waits = mine.post("Which tag to use?");
  const { page, problems, close } = await tab(390, "dark", "");
  try {
    await page.goto(`http://127.0.0.1:${port}/?view=chats&chat=answered-chat&card=${linked}`);
    const first = page.locator(`.ch-card-open[data-card="${linked}"]`);
    await first.getByRole("button", { name: "Yes" }).click();
    await first.getByRole("button", { name: "Send" }).click();
    const next = page.locator(`.ch-card-open[data-card="${waits}"]`);
    await next.waitFor();
    await page.getByRole("button", { name: "Ticket" }).click();
    await page.waitForURL((u) => u.searchParams.get("pane") === "ticket");
    await page.goBack();
    await page.locator(`.ch-card[data-card="${linked}"] .st`, { hasText: "Sent" }).waitFor();
    assert.equal(await next.count(), 1);
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

// docs/hub.md, Chats: where the view stands is in the address, so the browser's Back opens the same place.
test("Back to a card's link opens that card again, in view, after the chat was picked in the list", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const mine = otherChat("back-chat");
  let ago = 100_000;
  const older = mine.post("The older note", "note", (ago -= 1000));
  for (let i = 0; i < 14; i++) mine.post(`Note ${i}`, "note", (ago -= 1000));
  const newer = mine.post("The question that waits", undefined, (ago -= 1000));
  const { page, problems, close } = await tab(1440, "dark", `&chat=back-chat&card=${older}`);
  try {
    await page.setViewportSize({ width: 1440, height: 420 });
    const linked = page.locator(`.ch-card-open[data-card="${older}"]`);
    await linked.waitFor();
    await page.locator('.ch-row[aria-current="true"]').click();
    await page.locator(`.ch-card-open[data-card="${newer}"]`).waitFor();
    // The reader is partway down: past the card, and not at the end, which would be followed.
    const pane = page.locator(".ch-scroll");
    await pane.evaluate((el) => (el.scrollTop = 200));
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await page.goBack();
    await linked.waitFor();
    assert.equal(await page.locator(".ch-card-open").count(), 1);
    const card = (await linked.boundingBox())!;
    const box = (await pane.boundingBox())!;
    assert.ok(card.y >= box.y - 1 && card.y + card.height <= box.y + box.height + 1, "in view");
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("a card clicked in the Inbox opens in its chat, not on the ticket the chat showed before", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await tab(390, "dark", "");
  try {
    await page.locator(".ch-row").first().click();
    await page.locator(".ch-ticket-btn").click();
    await page.waitForURL(/pane=ticket/);
    await page.locator('a[href*="view=inbox"]:visible').first().click();
    await page.locator("[data-card] .cc-open").first().waitFor();
    await page.locator("[data-card] .cc-open").first().click();
    await page.waitForURL(/view=chats.*card=/);
    assert.ok(!page.url().includes("pane=ticket"), page.url());
    await page.locator(".ch-card-open").waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("a waiting card posted before the part of a long record that is read is drawn above the turns, open and answerable", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const mine = otherChat("long-chat");
  const old = mine.post("An old question", undefined, 3_600_000);
  // A record past the 4 MB the hub reads from its end, every line after the card was posted.
  const filler = "x".repeat(900);
  const start = Date.now() - 1_800_000;
  const lines: string[] = [];
  for (let i = 0; i < 5000; i++)
    lines.push(
      JSON.stringify({
        type: i % 2 ? "assistant" : "user",
        uuid: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        timestamp: new Date(start + i * 100).toISOString(),
        isSidechain: false,
        cwd: REPO,
        message:
          i % 2
            ? {
                role: "assistant",
                model: "claude-haiku-5-5",
                content: [{ type: "text", text: filler }],
              }
            : { role: "user", content: filler },
      }),
    );
  fs.writeFileSync(
    path.join(CONFIG, "projects", "shop", "long-chat.jsonl"),
    `${lines.join("\n")}\n`,
  );
  const { page, problems, close } = await tab(1440, "dark", `&chat=long-chat&card=${old}`);
  try {
    await page.locator(".ch-more").waitFor();
    const open = page.locator(`.ch-card-open[data-card="${old}"]`);
    await open.waitFor();
    await open.getByRole("button", { name: "Decline" }).waitFor();
    // The link brings the card into the pane's view, above the turns that fill it, and the end is not followed back.
    const inView = () =>
      page.evaluate((id) => {
        const card = document.querySelector(`[data-card="${id}"]`)?.getBoundingClientRect();
        const pane = document.querySelector(".ch-scroll")?.getBoundingClientRect();
        return !!card && !!pane && card.top >= pane.top - 1 && card.bottom <= pane.bottom + 1;
      }, old);
    await page.waitForTimeout(500);
    assert.equal(await inView(), true, "the linked card is inside the pane");
    // Answered, a card from before the read part folds to Sent instead of vanishing.
    await open.getByRole("button", { name: "Yes", exact: true }).click();
    await open.getByRole("button", { name: "Send" }).click();
    await page.locator(`.ch-card[data-card="${old}"] .st`, { hasText: "Sent" }).waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});

test("New chat: the dialog starts a chat that is then the one shown, with its composer, Stop, New subchat and ticket setting", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await tab(1440);
  try {
    const known = new Set(
      await page.locator(".ch-list .ch-row").evaluateAll((rows) => rows.map((r) => r.textContent)),
    );
    await page.getByRole("button", { name: "New chat", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("What to do").fill("SLOW say hello from the dialog");
    await dialog.getByRole("combobox", { name: "Folder" }).fill(REPO);
    await dialog.getByLabel(/The folder itself/).check();
    await dialog.getByLabel(/Only when I ask/).check();
    await dialog.getByRole("button", { name: "Start chat" }).click();
    // The new chat is the one in the address and on screen, though older chats are in the list.
    await page.waitForFunction(() => !/chat=5d1c2b9e/.test(location.search), null, {
      timeout: 15000,
    });
    await page.getByText(/Echo: SLOW say hello from the dialog/).waitFor({ timeout: 30000 });
    assert.ok(!known.has((await page.locator(".ch-list .ch-row").first().textContent()) ?? ""));
    // The words box takes the owner's words as a turn; a held turn shows what it is thinking and can be stopped.
    const box = page.getByLabel("Message to Claude");
    await box.fill("HOLD for a moment");
    await box.press("Enter");
    await page
      .locator(".ch-live")
      .getByText(/Considering HOLD for a moment/)
      .waitFor({ timeout: 30000 });
    await shot(page, "hub-chat-working");
    await page.getByRole("button", { name: "Stop" }).click();
    await page.getByRole("button", { name: "Stop" }).waitFor({ state: "detached", timeout: 15000 });
    // New subchat opens its dialog and starts a linked chat that nests under this one.
    await page.getByRole("button", { name: /New subchat/ }).click();
    const sub = page.getByRole("dialog");
    await sub.getByRole("textbox").first().fill("SLOW look into the tests");
    await sub.getByRole("button", { name: /Start/ }).click();
    await page
      .locator(".ch-list li .ch-agents .ch-row")
      .getByText(/look into the tests/)
      .waitFor({ timeout: 30000 });
    await shot(page, "hub-chat-subchat");
    // The ticket's Subchats setting follows what the dialog chose and changes on the owner's word.
    const setting = page.getByLabel("Subchats", { exact: true });
    await setting.waitFor();
    assert.equal(await setting.inputValue(), "ask");
    await setting.selectOption("agent");
    await page.waitForFunction(async (id) => {
      const r = await fetch("/hub/api/chats");
      const { chats } = (await r.json()) as { chats: { id: string; hub?: { subchats: string } }[] };
      return chats.some((c) => c.id === id && c.hub?.subchats === "agent");
    }, new URL(page.url()).searchParams.get("chat"));
    assert.deepEqual(problems, []);
  } finally {
    await close();
  }
});
