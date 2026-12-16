// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): the hub's First mate view on the firstmate
// fixture home and a trimmed Claude Code session (test/fixtures/firstmate/claude), its times moved to end a minute
// ago. The turns, tool calls folded, the cards raised during a turn (drawn whole when they have a body, else a link)
// that open the focused card, their frames loaded once scrolled into view, the working line, Enter sending through the stand-in fm-inbox.sh, quoting a selection or a turn (the Annotate tool), and new
// turns that never move the page while the owner reads further up. Set CHAT_SHOTS to a folder to keep screenshots
// (1440x900 and 390 wide, light and dark).
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { ownerHeaders } from "../owner.ts";
import { freePort } from "../port.ts";
import { waitForHealth } from "../health.ts";

const STATE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-chat-browser-")));
const HOME = path.join(STATE, "..", `${path.basename(STATE)}-fm`);
const CLAUDE = path.join(STATE, "claude");
const CLI = path.resolve("src/cli/main.ts");
const FIXTURE = path.join("test", "fixtures", "firstmate", "claude", "session.jsonl");
let port: number;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined;
let session: string;
/** The ids of the two raised cards that have a body. */
const drawn: Record<"LDG-22" | "LDG-14", string> = { "LDG-22": "", "LDG-14": "" };

const BODIES = {
  "LDG-22": [
    "Give your bank key to the import script?",
    `root = Stack([intro, choice])
intro = TextContent("The import script needs your bank key to read November.")
choice = TradeoffChart("key", "Easy to set up", "Privacy", [readOnly, full], "Read-only key")
readOnly = TradeoffOption("Read-only key", 2, 3)
full = TradeoffOption("Your full key", 3, 1)`,
  ],
  "LDG-14": [
    "feat: export spending as CSV",
    `root = Stack([summary, facts])
summary = TextContent("The Spending page has an Export CSV button. November gives 214 rows.")
facts = CheckedFacts(["The file opens in Numbers and Excel.", "214 rows for November."], "Exported November and opened the file in both apps.", ["No custom date range yet."])`,
  ],
} as const;
/** The fixture's times move by this much: its last line lands 40 s ago. */
let shift: number;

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
        "x-austere-key": ownerHeaders(STATE)["x-austere-key"],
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

/** A session line at the fixture's time `t` (moved like the rest). */
function line(t: string, type: "user" | "assistant", content: unknown): string {
  return `${JSON.stringify({
    type,
    uuid: crypto.randomUUID(),
    timestamp: new Date(Date.parse(`2026-12-14T${t}Z`) + shift).toISOString(),
    message: { role: type, content },
  })}\n`;
}

const answers = () => fs.readFileSync(path.join(HOME, "state", "answers.log"), "utf8");

async function chatTab(
  width: number,
  scheme: "light" | "dark" = "dark",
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
  await page.goto(`http://127.0.0.1:${port}/?view=chat&login=${await login()}`);
  await page.locator(".chat-turn").first().waitFor();
  // The card links come with the cards' own read.
  await page.locator(".chat-card").first().waitFor();
  return { page, problems, close: () => context.close() };
}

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
    AUSTERE_AXI_PULSE_MS: "300",
    OPENUI_TELEMETRY_DISABLED: "1",
    CLAUDE_CONFIG_DIR: CLAUDE,
  };
  fs.cpSync(path.join("test", "fixtures", "firstmate", "home"), HOME, { recursive: true });
  assert.equal(spawnSync(process.execPath, [CLI, "card", "firstmate", HOME], { env }).status, 0);
  // The session, its times moved so it ends 40 s ago, where Claude Code keeps a session started in the home.
  shift = Date.now() - 40_000 - Date.parse("2026-12-14T12:24:04Z");
  const dir = path.join(CLAUDE, "projects", HOME.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  session = path.join(dir, "5d1c2b9e.jsonl");
  fs.writeFileSync(
    session,
    fs
      .readFileSync(FIXTURE, "utf8")
      .replace(
        /"timestamp": ?"([^"]+)"/g,
        (_, t: string) => `"timestamp":"${new Date(Date.parse(t) + shift).toISOString()}"`,
      ),
  );
  // Cards firstmate raised during the first mate's turns: a merge after the first, a decision after the second, the
  // stuck task while it reads its log.
  const ts = (t: string) => Math.floor((Date.parse(`2026-12-14T${t}Z`) + shift) / 1000);
  fs.appendFileSync(
    path.join(HOME, "state", "fleet-ledger.jsonl"),
    [
      {
        ts: ts("08:40:50"),
        event: "task.dispatched",
        task: "LDG-22",
        kind: "ship",
        project: "ledger",
        harness: "claude",
        model: null,
      },
      {
        ts: ts("08:40:55"),
        event: "task.status",
        task: "LDG-22",
        state: "needs-decision",
        key: "bank",
        text: " Give your bank key to the import script?",
      },
      {
        ts: ts("11:58:40"),
        event: "task.pr_ready",
        task: "LDG-14",
        pr: "https://github.com/acme/ledger/pull/14",
      },
      {
        ts: ts("12:24:05"),
        event: "task.dispatched",
        task: "TRL-9",
        kind: "ship",
        project: "trailhead",
        harness: "claude",
        model: null,
      },
      {
        ts: ts("12:24:06"),
        event: "task.status",
        task: "TRL-9",
        state: "failed",
        key: null,
        text: " stuck bringing its branch up to date",
      },
    ]
      .map((x) => `${JSON.stringify({ v: 1, ...x })}\n`)
      .join(""),
  );
  // Two of them get a body, as a crewmate posts one for its task.
  const cli = (args: string[], input = "") => {
    const r = spawnSync(process.execPath, [CLI, ...args], { env, input, encoding: "utf8" });
    assert.equal(r.status, 0, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    return r.stdout;
  };
  cli(["card", "sync"]);
  for (const task of ["LDG-22", "LDG-14"] as const) {
    const [title, body] = BODIES[task];
    const out = cli(
      ["card", "post", "--firstmate", HOME, "--task", task, "--title", title, "--body", "-"],
      body,
    );
    drawn[task] = /\b([a-f0-9]{12})\b/.exec(out)?.[1] ?? "";
    assert.ok(drawn[task], out);
  }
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
  fs.rmSync(HOME, { recursive: true, force: true });
});

test("on screen: wide and phone, light and dark", async (t) => {
  // Runs without CHAT_SHOTS too (CI allows no skipped test): the view draws with no page problems at each size.
  if (skipReason) return t.skip(skipReason);
  const dir = process.env.CHAT_SHOTS;
  for (const width of [1440, 390])
    for (const scheme of ["light", "dark"] as const) {
      const { page, problems, close } = await chatTab(width, scheme);
      await page.locator(".chat-card", { hasText: "TRL-9" }).waitFor();
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(sideways <= width, `no sideways scroll (${sideways})`);
      if (dir) await page.screenshot({ path: path.join(dir, `chat-${width}-${scheme}.png`) });
      assert.deepEqual(problems, []);
      await close();
    }
});

// On the conversation as the fixture has it: its cards sit on the last screen.
test("opening the view keeps the end in sight as the cards' frames take their height", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  // The bodies answer late, after the view's first scroll to its end.
  await page.route(/\/hub\/card\//, async (route) => {
    await new Promise((r) => setTimeout(r, 500));
    await route.continue();
  });
  await page.goto(`http://127.0.0.1:${port}/?view=chat&login=${await login()}`);
  // Every frame there is has drawn.
  await page.waitForFunction(() => {
    const frames = [...document.querySelectorAll<HTMLElement>(".chat-drawn iframe")];
    return frames.length > 0 && frames.every((f) => f.offsetHeight > 96);
  });
  await page.waitForTimeout(200);
  const { above, below } = await page.evaluate(() => {
    const el = document.getElementById("content")!;
    return { above: el.scrollTop, below: el.scrollHeight - el.scrollTop - el.clientHeight };
  });
  assert.ok(above > 0, "the conversation is taller than the screen");
  assert.ok(below < 2, `the end is ${below}px below`);
  await context.close();
});

test("the conversation: turns, tool calls folded, cards under the turn they came during, the working line", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await chatTab(1440);
  const turns = page.locator(".chat-turn");
  assert.equal(await turns.count(), 5);
  assert.deepEqual(
    await turns.evaluateAll((els) => els.map((e) => e.querySelector(".g b")?.textContent)),
    ["you", "first mate", "first mate", "you", "first mate"],
  );
  // The first mate's words as markdown; its tool calls one folded line.
  await turns.nth(1).locator("strong", { hasText: "LDG-22" }).waitFor();
  assert.equal(
    await turns.nth(2).locator(".chat-tools summary").textContent(),
    "2 tool calls · Bash ×2",
  );
  assert.equal(await turns.nth(2).locator(".chat-tools li").first().isVisible(), false, "folded");
  // Each card with the turn it came during (the last also gets the fixture's captain hold, raised as the server read it).
  await turns.nth(4).locator(".chat-card", { hasText: "TRL-9" }).waitFor();
  assert.match(
    (await turns.nth(1).locator(".chat-drawn").textContent()) ?? "",
    /Give your bank key/,
  );
  assert.match((await turns.nth(2).locator(".chat-drawn").textContent()) ?? "", /LDG-14/);
  // The two with no body are one-line links.
  assert.equal(await page.locator(".chat-card").count(), 2);
  assert.equal(await page.locator(".chat-drawn").count(), 2);
  assert.match(
    (await page.locator(".chat-working").textContent()) ?? "",
    /^working · Read: TRL-9\.log · /,
  );
  // A card link opens the focused card; its pager walks the conversation's cards; Esc comes back.
  await turns.nth(4).locator(".chat-card", { hasText: "TRL-9" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator(".cf-title", { hasText: "stuck bringing" }).waitFor();
  assert.match((await dialog.locator(".cf-pager").textContent()) ?? "", /3\s*\/\s*4/);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(problems, []);
  await close();
});

test("writing: Enter sends through fm-inbox.sh note, Shift+Enter is a new line; a quote goes above the words", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await chatTab(1440);
  const box = page.getByRole("textbox", { name: "Message to the first mate" });
  await box.click();
  await page.keyboard.type("Drop bills from part 1.");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Keep the rest.");
  assert.equal(await box.inputValue(), "Drop bills from part 1.\nKeep the rest.");
  await page.keyboard.press("Enter");
  await page.locator(".chat-turn.you", { hasText: "Keep the rest." }).waitFor();
  assert.equal(await box.inputValue(), "");
  assert.match(
    answers(),
    /^fm-inbox\.sh note --request-id austere-chat-[a-f0-9-]+ --json -\nDrop bills from part 1\.$/m,
  );
  // Select words in the first mate's turn: Quote in reply puts them above the next message.
  const words = page.locator(".chat-turn.mate .chat-text p", { hasText: "I asked LDG-14" });
  await words.selectText();
  await page.getByRole("button", { name: "Quote in reply" }).click();
  await page.locator(".chat-quote blockquote", { hasText: "I asked LDG-14" }).waitFor();
  await page.keyboard.type("Why only part 1?");
  await page.keyboard.press("Enter");
  await page.locator(".chat-turn.you", { hasText: "Why only part 1?" }).waitFor();
  assert.match(
    answers(),
    /--json -\n> I asked LDG-14 to drop bills from part 1\.[^\n]*\n\nWhy only part 1\?$/m,
  );
  // The Annotate tool: a click on a turn quotes it.
  await page.getByRole("button", { name: "Annotate" }).click();
  await page.locator(".chat-turn.mate .chat-text", { hasText: "Started" }).click();
  await page.locator(".chat-quote blockquote", { hasText: "Started LDG-22" }).waitFor();
  assert.equal(
    await page.getByRole("button", { name: "Annotate" }).getAttribute("aria-pressed"),
    "false",
  );
  await page.keyboard.press("Escape");
  await page.locator(".chat-quote").waitFor({ state: "hidden" });
  assert.deepEqual(problems, []);
  await close();
});

test('live: a new turn shows at the end while the owner reads it, and as "N new" while they read further up', async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await chatTab(1440);
  const content = page.locator("#content");
  const atEnd = () =>
    content.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 80);
  await page.waitForFunction(() => {
    const el = document.getElementById("content")!;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  });
  const before = await page.locator(".chat-turn").count();
  fs.appendFileSync(
    session,
    line("12:24:30", "assistant", [{ type: "text", text: "TRL-9 is stuck on a rebase." }]),
  );
  await page.locator(".chat-turn", { hasText: "stuck on a rebase" }).waitFor();
  assert.ok(await atEnd(), "followed the end");
  await page.locator(".chat-working").waitFor({ state: "hidden" });
  // A longer conversation, then read further up: a new turn does not move the page.
  for (const [i, words] of [
    "What is in the rebase?",
    "Two of its own commits and one of main's.",
  ].entries())
    fs.appendFileSync(
      session,
      line(
        `12:24:${40 + i}`,
        i ? "assistant" : "user",
        i
          ? [
              {
                type: "text",
                text: `${words}\n\n${"It conflicts in the calendar sync. ".repeat(120)}`,
              },
            ]
          : words,
      ),
    );
  await page.locator(".chat-turn", { hasText: "Two of its own commits" }).waitFor();
  await page.waitForFunction(() => {
    const el = document.getElementById("content")!;
    return el.scrollHeight - el.clientHeight > 300;
  });
  await content.evaluate((el) => (el.scrollTop = 0));
  await page.waitForTimeout(100);
  fs.appendFileSync(session, line("12:25:00", "user", "Nudge it once more."));
  fs.appendFileSync(
    session,
    line("12:25:05", "assistant", [{ type: "text", text: "Nudged TRL-9." }]),
  );
  await page.locator(".chat-turn", { hasText: "Nudged TRL-9." }).waitFor();
  await page.locator(".chat-turn", { hasText: "Nudged TRL-9." }).waitFor();
  await page.locator(".chat-new", { hasText: "2 new" }).waitFor();
  assert.equal(
    await content.evaluate((el) => el.scrollTop),
    0,
    "stayed where the owner was reading",
  );
  assert.equal(
    await page.locator(".chat-turn").count(),
    before + 4,
    "the first words joined the turn it was on",
  );
  await page.locator(".chat-new").click();
  assert.ok(await atEnd());
  await page.locator(".chat-new").waitFor({ state: "hidden" });
  assert.deepEqual(problems, []);
  await close();
});

test("a raised card with a body draws whole in its turn, and a click or Enter opens it", async (t) => {
  if (skipReason) return t.skip(skipReason);
  for (const width of [1440, 390]) {
    const { page, problems, close } = await chatTab(width);
    const turn = page.locator(".chat-turn", { hasText: "drop bills from part 1" }).first();
    const card = turn.locator(".chat-drawn");
    const body = card.frameLocator("iframe");
    await card.scrollIntoViewIfNeeded();
    await body.getByText("November gives 214 rows.").waitFor();
    assert.equal(
      await card.locator("iframe").getAttribute("sandbox"),
      "allow-scripts allow-popups allow-popups-to-escape-sandbox",
    );
    // Whole: the frame takes the page's height, with nothing to scroll inside it.
    const frame = await (await card.locator("iframe").elementHandle())!.contentFrame();
    await page.waitForFunction(
      (id) => document.querySelector<HTMLElement>(`[data-card="${id}"] iframe`)!.offsetHeight > 96,
      drawn["LDG-14"],
    );
    const hidden = await frame!.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    assert.ok(hidden <= 1, `${hidden}px of the body is cut off`);
    // At the turn's width.
    const [cardWidth, turnWidth] = await Promise.all(
      [card, turn.locator(".t")].map(async (l) => (await l.boundingBox())!.width),
    );
    assert.equal(cardWidth, turnWidth);
    // A click on the body opens the focused card.
    await body.getByText("November gives 214 rows.").click({ force: true });
    const dialog = page.getByRole("dialog");
    await dialog.locator(".cf-title", { hasText: "export spending" }).waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await card.locator(".cc-open").focus();
    await page.keyboard.press("Enter");
    await dialog.locator(".cf-title", { hasText: "export spending" }).waitFor();
    assert.deepEqual(problems, []);
    await close();
  }
});

test("a card's frame loads once scrolled into view, and reading up past it never moves the words", async (t) => {
  if (skipReason) return t.skip(skipReason);
  // A turn longer than the screen after the cards: at the end, none of them is in view.
  fs.appendFileSync(session, line("12:26:00", "user", "What is left to do?"));
  fs.appendFileSync(
    session,
    line("12:26:05", "assistant", [
      { type: "text", text: `Left to do.\n\n${"One more thing to check.\n\n".repeat(90)}` },
    ]),
  );
  // Wide, the view scrolls in #content; on a phone, the document does.
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    const loaded: string[] = [];
    page.on("request", (r) => {
      const id = /\/hub\/card\/([a-f0-9]+)\?/.exec(r.url())?.[1];
      if (id) loaded.push(id);
    });
    await page.goto(`http://127.0.0.1:${port}/?view=chat&login=${await login()}`);
    await page.locator(".chat-drawn").nth(1).waitFor();
    await page.waitForTimeout(500);
    assert.equal(loaded.length, 0, "no frame for a card out of view");
    // Read up to the top, a step at a time: what was being read, below the cards, moves by the step alone.
    const step = 100;
    const below = page.locator(".chat-turn", { hasText: "Left to do." }).last();
    // Read as a resize observer newer than the cards' own, so after the view has answered any card that just grew:
    // a plain read in between would see the growth before its correction.
    const top = () =>
      below.evaluate(
        (e) =>
          new Promise<number>((resolve) => {
            const ro = new ResizeObserver(() => {
              ro.disconnect();
              resolve(e.getBoundingClientRect().top);
            });
            ro.observe(e);
          }),
      );
    const scrolled = () =>
      page.evaluate(
        (phone) =>
          (phone ? document.scrollingElement! : document.getElementById("content")!).scrollTop,
        width < 768,
      );
    // Every card on screen has drawn: a card still loading at the next step would have its head on screen by then.
    const drawnOnScreen = () =>
      page.waitForFunction((phone) => {
        const view = phone
          ? { top: 0, bottom: window.innerHeight }
          : document.getElementById("content")!.getBoundingClientRect();
        return [...document.querySelectorAll(".chat-drawn .cc-body")].every((body) => {
          const box = body.getBoundingClientRect();
          if (box.bottom <= view.top + 1 || box.top >= view.bottom - 1) return true;
          return (body.querySelector("iframe")?.offsetHeight ?? 0) > 96;
        });
      }, width < 768);
    while ((await scrolled()) > step) {
      const was = await top();
      await page.evaluate(
        ([phone, by]) =>
          ((phone ? document.scrollingElement! : document.getElementById("content")!).scrollTop -=
            by as number),
        [width < 768, step] as const,
      );
      await drawnOnScreen();
      const moved = (await top()) - was;
      assert.ok(
        Math.abs(moved - step) < 2,
        `${width}: a ${step}px step moved the words ${moved}px`,
      );
    }
    const card = page.locator(`[data-card="${drawn["LDG-22"]}"]`);
    await card.frameLocator("iframe").getByText("needs your bank key").waitFor();
    assert.ok(loaded.includes(drawn["LDG-22"]));
    // Straight to the top: the cards there start below the words being read and grow away from them.
    await page.reload();
    await page.locator(".chat-drawn").nth(1).waitFor();
    await page.waitForTimeout(300);
    await page.evaluate(
      (phone) =>
        ((phone ? document.scrollingElement! : document.getElementById("content")!).scrollTop = 0),
      width < 768,
    );
    await page.waitForFunction(
      (id) =>
        (document.querySelector<HTMLElement>(`[data-card="${id}"] iframe`)?.offsetHeight ?? 0) > 96,
      drawn["LDG-22"],
    );
    await page.waitForTimeout(300);
    assert.equal(await scrolled(), 0, `${width}: the view left the top`);
    await context.close();
  }
});
