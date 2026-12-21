// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): the hub's Cards view on a seeded card set,
// the firstmate fixture plus cards posted with component bodies. The groups as headers with counts, bodies drawn by the
// runtime and sized to fit, a card being looked at holds still while new cards arrive, opening marks seen, Done puts a
// card away, the manual order survives a reload, a phone gets one column, and a long task name stays inside its card's
// header. Set CARDS_SHOTS to a folder to keep screenshots (1440x900 and 390 wide, light and dark).
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Locator, FrameLocator, Page } from "playwright-core";
import type { CardsResponse } from "../../src/shared/hub-api.ts";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { ownerHeaders } from "../owner.ts";
import { freePort } from "../port.ts";
import { waitForHealth } from "../health.ts";

const STATE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-cards-browser-")));
const HOME = path.join(STATE, "..", `${path.basename(STATE)}-fm`);
const CLI = path.resolve("src/cli/main.ts");
let port: number;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined;
let env: NodeJS.ProcessEnv;

function call<T>(
  method: string,
  route: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const { promise, resolve, reject } = Promise.withResolvers<{ status: number; data: T }>();
  const r = http.request(
    {
      host: "127.0.0.1",
      port,
      method,
      path: route,
      headers: {
        "content-type": "application/json",
        host: `127.0.0.1:${port}`,
        // The key for /api (the CLI's); the cookie and this site's origin for /hub/api (the owner's browser).
        ...(route.startsWith("/api/")
          ? { "x-austere-key": ownerHeaders(STATE)["x-austere-key"] }
          : { cookie: ownerHeaders(STATE).cookie, origin: `http://127.0.0.1:${port}` }),
      },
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

function cli(args: string[], input = ""): string {
  const r = spawnSync(process.execPath, [CLI, ...args], { env, input, encoding: "utf8" });
  assert.equal(r.status, 0, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout;
}

const BODIES = {
  plan: `root = Stack([intro, plan])
intro = TextContent("Three parts, each its own pull request. Part 2 touches sign-in, so a second crewmate checks it.")
plan = PlanStrip([p1, p2, p3])
p1 = PlanPart("The budgets table", [], false)
p2 = PlanPart("Invite Sam with their own sign-in", [1], true, "It touches sign-in.", 1.2)
p3 = PlanPart("Split a bill between you", [1, 2], null)`,
  merge: `root = Stack([summary, risk])
summary = TextContent("The Spending page has an Export CSV button. November gives 214 rows.")
risk = RiskRadar(["Blast radius: low - one new button", "Behavior: low", "Undo: low", "Evidence: low - ran on November", "Sensitivity: medium - your spending", "Novelty: low", "Dependencies: low"])`,
  wording: `root = Stack([w])
w = WordingChange("Add a book you have finished. Use --done to mark it read.", "Add a book you are reading or have read. Use --done to mark it read.", "shelf --help")`,
  form: `root = Stack([intro, plan])
intro = TextContent("Three questions before the first part starts. Each has a default; change only what you disagree with.")
plan = Form("plan", btns, [q1, q2, q3])
btns = Buttons([])
q1 = FormControl("What does Sam see?", sharing)
sharing = TradeoffChart("sharing", "Easy to set up", "Privacy", [budgetsOnly, withTotal, everything], "Shared budgets only")
budgetsOnly = TradeoffOption("Shared budgets only", 2, 3)
withTotal = TradeoffOption("Shared budgets, plus your monthly total", 1, 2)
everything = TradeoffOption("Everything, both ways", 3, 1)
q2 = FormControl("Tell Sam when", tell, "Pick any")
tell = CheckBoxGroup("tell", [c1, c2, c3])
c1 = CheckBoxItem("A budget goes over", "", "over", true)
c2 = CheckBoxItem("A bill is split", "", "split", true)
c3 = CheckBoxItem("Every new expense", "", "every")
q3 = FormControl("Order of the work", parts)
parts = PlanStrip([p1, p2, p3], "parts")
p1 = PlanPart("The budgets table", [], false)
p2 = PlanPart("Invite Sam with their own sign-in", [1], true, "It touches sign-in.", 1.2)
p3 = PlanPart("Split a bill between you", [1, 2], null)`,
  report: `root = Stack([facts])
facts = CheckedFacts(["The file opens in Numbers and Excel.", "214 rows for November."], "Exported November and opened the file in both apps.", ["No custom date range yet."])`,
};

function post(args: string[], body?: string): string {
  const out = cli(["card", "post", ...args, ...(body ? ["--body", "-"] : [])], body ?? "");
  return /\b([a-f0-9]{12})\b/.exec(out)?.[1] ?? "";
}

async function cards(): Promise<CardsResponse> {
  return (await call<CardsResponse>("GET", "/hub/api/cards")).data;
}

/** A signed-in owner tab on the Cards view. */
async function cardsTab(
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
  const { data } = await call<{ code: string }>("POST", "/api/login", {});
  await page.goto(`http://127.0.0.1:${port}/?view=inbox&login=${data.code}`);
  await page.locator(".cards-grid").first().waitFor();
  return { page, problems, close: () => context.close() };
}

/**
 * Every card's frame on screen has said how tall its page is (one off screen loads when scrolled to).
 * A frame not yet heard from is 96px tall, and a body can measure 96px too, so no 96px frame
 * left and no frame changing height for six seconds is the same answer.
 */
async function bodiesDrawn(page: Page): Promise<void> {
  const heights = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLIFrameElement>(".cc-body iframe")]
        .filter(
          (f) =>
            f.getBoundingClientRect().top < innerHeight && f.getBoundingClientRect().bottom > 0,
        )
        .map((f) => `${f.closest("[data-card]")?.getAttribute("data-card")}:${f.style.height}`)
        .join(),
    );
  let last = "";
  let since = Date.now();
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    const now = await heights();
    if (now !== last) {
      last = now;
      since = Date.now();
    } else if (!now.includes(":96px") || Date.now() - since >= 6000) return;
    await page.waitForTimeout(100);
  }
  assert.fail("the card frames on screen never settled");
}

/**
 * Presses `keys` (named as for page.keyboard.press: "Alt+1") and lets go of them once `shown` resolves. A key that
 * moves to another card or closes the focused one takes the card's body frame away. When the keyboard is in that
 * frame, Chrome can drop the key-up it sends to the frame being removed, and page.keyboard.press, which has no
 * timeout, then never returns. Released after the screen has changed, as a person's key is, the key-up goes to
 * whatever has the keyboard by then.
 */
async function pressAway(page: Page, keys: string, shown: () => Promise<unknown>): Promise<void> {
  const held = keys.split("+");
  for (const key of held) await page.keyboard.down(key);
  await shown();
  for (const key of held.reverse()) await page.keyboard.up(key);
}

const cardBox = (page: Page, id: string) => page.locator(`[data-card="${id}"]`).boundingBox();

/** The view at its top, and scrolled to its end (the dimmed cards, the panels): `<name>.png`, `<name>-end.png`. */
async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.CARDS_SHOTS;
  if (!dir) return;
  await page.mouse.move(0, 0);
  await bodiesDrawn(page);
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
  // The view scrolls in #content on a wide screen, the document on a phone.
  await page.evaluate(() => {
    document.getElementById("content")?.scrollTo(0, 1e6);
    window.scrollTo(0, 1e6);
  });
  await bodiesDrawn(page);
  // Bodies that loaded on the way may have made it taller.
  await page.evaluate(() => {
    document.getElementById("content")?.scrollTo(0, 1e6);
    window.scrollTo(0, 1e6);
  });
  await page.screenshot({ path: path.join(dir, `${name}-end.png`) });
}

const ids: Record<string, string> = {};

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
    AUSTERE_AXI_STATE_DIR: STATE,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_TAILSCALE: "1",
    // Cards here name made-up pull requests: never ask the real gh about them.
    AUSTERE_AXI_NO_PR_STATUS: "1",
    AUSTERE_AXI_LINK_HOST: "127.0.0.1",
    AUSTERE_AXI_CLOUD_URL: "http://127.0.0.1:9",
    AUSTERE_AXI_NO_OPEN: "1",
    AUSTERE_AXI_CARD_POLL_MS: "100",
    OPENUI_TELEMETRY_DISABLED: "1",
    // The Mothership's session is looked for here (the pulse reads it), never in the real ~/.claude.
    CLAUDE_CONFIG_DIR: path.join(STATE, "claude"),
  };
  if (process.platform !== "win32") {
    fs.cpSync(path.join("test", "fixtures", "firstmate", "home"), HOME, { recursive: true });
    cli(["card", "firstmate", HOME]);
  }
  ids.plan = post(
    [
      "--title",
      "Plan: shared budgets with Sam",
      "--project",
      "ledger",
      "--kind",
      "plan",
      "--priority",
      "1",
    ],
    BODIES.plan,
  );
  ids.merge = post(
    [
      "--title",
      "feat: export spending as CSV",
      "--project",
      "ledger",
      "--kind",
      "merge",
      "--url",
      "https://github.com/acme/ledger/pull/31",
      "--action",
      "Merge the pull request",
      "--action",
      "Discard",
    ],
    BODIES.merge,
  );
  ids.wording = post(
    [
      "--title",
      "Rename the help text for adding a book?",
      "--project",
      "shelf",
      "--action",
      "Use the new words",
      "--action",
      "Keep it",
    ],
    BODIES.wording,
  );
  ids.form = post(
    [
      "--title",
      "Shared budgets with Sam: what should Sam see?",
      "--project",
      "ledger",
      "--task",
      "LDG-14",
      "--kind",
      "plan",
      ...["Approve and build", "Critique", "Abandon", "Save and defer"].flatMap((a) => [
        "--action",
        a,
      ]),
    ],
    BODIES.form,
  );
  ids.report = post(
    ["--title", "November spending export checked", "--project", "ledger"],
    BODIES.report,
  );
  ids.plain = post([
    "--title",
    "Monthly totals now match your bank",
    "--project",
    "ledger",
    "--detail",
    "Refunds were counted twice. October and November now match to the cent.",
  ]);
  // Seen: quiet, dimmed.
  cli(["card", "seen", ids.plain]);
  server = spawn(process.execPath, [CLI, "server", "--port", String(port)], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  await waitForHealth(port, server);
  // The server reads the firstmate home on its own.
  for (let i = 0; i < 100; i++) {
    if ((await cards()).groups[0].cards.length) break;
    await new Promise((r) => setTimeout(r, 50));
  }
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

test("the grid: the groups with counts, empty ones hidden, bodies drawn by the runtime and sized to fit", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await cardsTab(1440);
  const data = await cards();
  const heads = await page.locator(".cards-group h2").allInnerTexts();
  assert.deepEqual(
    heads.map((h) => h.replace(/\s+/g, " ").trim()),
    data.groups.filter((g) => g.cards.length).map((g) => `${g.group} ${g.cards.length}`),
  );
  assert.ok(!heads.some((h) => h.startsWith("Sent")), "an empty group has no header");
  await bodiesDrawn(page);
  // The plain body says the title; a worker's body is the runtime's components.
  const plain = page.frameLocator(`[data-card="${ids.plain}"] iframe`);
  await plain.getByText("Refunds were counted twice").waitFor();
  const merge = page.frameLocator(`[data-card="${ids.merge}"] iframe`);
  await merge.locator("svg").first().waitFor();
  // A tile is too narrow for the TradeoffChart's 3x3 grid: its options are a list, each with its two levels.
  const form = page.frameLocator(`[data-card="${ids.form}"] iframe`);
  await form.getByText("Privacy high", { exact: true }).waitFor();
  await form.getByText("Easy to set up medium", { exact: true }).waitFor();
  assert.equal(
    await form.locator(".austere-tradeoff-grid").evaluate((g) => getComputedStyle(g).display),
    "flex",
  );
  // Needs you in full colour; a seen note is dimmed.
  assert.match(
    (await page.locator(`[data-card="${ids.wording}"]`).getAttribute("class")) ?? "",
    /\bneeds\b/,
  );
  assert.match(
    (await page.locator(`[data-card="${ids.plain}"]`).getAttribute("class")) ?? "",
    /\bidle\b/,
  );
  // The crew panels beside the cards are gone: the cards are the whole view.
  assert.equal(await page.locator(".cards-rail, .cards-panel").count(), 0);
  await shot(page, "cards-1440-dark");
  assert.deepEqual(problems, []);
  await close();
  const light = await cardsTab(1440, "light");
  await shot(light.page, "cards-1440-light");
  await light.close();
});

test("a card being looked at holds still while a new card arrives; looking away shows it", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await cardsTab(1440);
  await bodiesDrawn(page);
  const target = ids.report;
  // Scrolled to first, so the bodies that load on the way have settled before the pointer is on it.
  await page.locator(`[data-card="${target}"]`).scrollIntoViewIfNeeded();
  await bodiesDrawn(page);
  await page.locator(`[data-card="${target}"]`).hover();
  const before = await cardBox(page, target);
  // Urgent: first in Waiting on you, ahead of the card being looked at.
  const fresh = post([
    "--title",
    "Ship the hotfix now?",
    "--project",
    "shelf",
    "--action",
    "Ship",
    "--priority",
    "0",
  ]);
  await page.locator(".cards-held").waitFor();
  assert.equal(await page.locator(`[data-card="${fresh}"]`).count(), 0, "the new card waits");
  assert.deepEqual(await cardBox(page, target), before, "the card did not move");
  await page.mouse.move(2, 2);
  await page.locator(`[data-card="${fresh}"]`).waitFor();
  assert.equal(await page.locator(".cards-held").count(), 0);
  assert.deepEqual(problems, []);
  await close();
});

test("opening a card marks it seen and shows it full size; Done puts it away", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await cardsTab(1440);
  const card = page.locator(`[data-card="${ids.report}"]`);
  assert.equal(await card.locator(".cc-dot").count(), 1, "unread");
  await card.locator(".cc-open").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("November spending export checked").waitFor();
  await dialog.frameLocator("iframe").getByText("214 rows for November.").waitFor();
  await dialog.getByRole("button", { name: "Done" }).click();
  // Done moves on to the next card; Esc goes back to the grid.
  await dialog.locator(".cf-title", { hasNotText: "November spending" }).waitFor();
  await pressAway(page, "Escape", () => dialog.waitFor({ state: "hidden" }));
  // Back on the grid the focus is on the card last shown, which holds the grid still: look away.
  await page.waitForFunction(() => document.activeElement?.classList.contains("cc-open"));
  await page.locator(".cards-search").focus();
  await page.mouse.move(2, 2);
  await page
    .locator(".cards-group", { has: page.locator("h2", { hasText: "Quiet" }) })
    .locator(`[data-card="${ids.report}"]`)
    .waitFor();
  const after = (await cards()).groups.flatMap((g) => g.cards).find((c) => c.id === ids.report);
  assert.equal(after?.state, "done");
  assert.ok(after?.seen_at, "seen");
  assert.deepEqual(problems, []);
  await close();
});

test("manual order: Alt+arrow moves a card, and the order survives a reload", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await cardsTab(1440);
  await page.getByRole("button", { name: /^Sort:/ }).click();
  await page.getByRole("menuitemradio", { name: /Manual/ }).click();
  assert.equal(await page.locator(".cards-group").count(), 0, "one run, no group headers");
  const order = () =>
    page.locator(".cc").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.card));
  const first = (await order())[0];
  await page.locator(`[data-card="${first}"] .cc-open`).focus();
  await page.keyboard.press("Alt+ArrowRight");
  const moved = await order();
  assert.equal(moved[1], first);
  await page.mouse.move(2, 2);
  await page.locator(".cards-bar .fchip").first().focus();
  await page.reload();
  await page.locator(".cards-grid").first().waitFor();
  assert.deepEqual(await order(), moved);
  // Back to attention for the other tests' tabs (the sort is kept per browser profile, and each test has its own).
  assert.deepEqual(problems, []);
  await close();
});

test("a phone: one column of cards, no sideways scroll", async (t) => {
  if (skipReason) return t.skip(skipReason);
  for (const scheme of ["dark", "light"] as const) {
    const { page, problems, close } = await cardsTab(390, scheme);
    const xs = await page
      .locator(".cc")
      .evaluateAll((els) => [...new Set(els.map((e) => Math.round(e.getBoundingClientRect().x)))]);
    assert.equal(xs.length, 1, "one column");
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(width <= 390, `no sideways scroll (${width})`);
    await shot(page, `cards-390-${scheme}`);
    assert.deepEqual(problems, []);
    await close();
  }
});

/** The focused card as it is now (`focus-<name>.png`), when CARDS_SHOTS is set. */
async function focusShot(page: Page, name: string): Promise<void> {
  const dir = process.env.CARDS_SHOTS;
  if (!dir) return;
  await page.waitForFunction(() => {
    const f = document.querySelector<HTMLIFrameElement>(".cf-body iframe");
    return !f || f.style.height !== "160px";
  });
  // The dialog's fade has ended.
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== "running"),
  );
  await page.screenshot({ path: path.join(dir, `focus-${name}.png`) });
}

test("the focused card on screen: decision, merge and attention cards, light and dark, wide and phone", async (t) => {
  // Runs without CARDS_SHOTS too (CI allows no skipped test): each card opens with no page problems.
  if (skipReason) return t.skip(skipReason);
  const flaky = (await cards()).groups
    .flatMap((g) => g.cards)
    .find((c) => c.task_key === "flaky-ci");
  for (const width of [1440, 390])
    for (const scheme of ["light", "dark"] as const) {
      const { page, problems, close } = await cardsTab(width, scheme);
      for (const [name, id] of [
        ["decision", ids.form],
        ["merge", ids.merge],
        ["attention", flaky?.id],
      ] as const) {
        if (!id) continue;
        await page.locator(`[data-card="${id}"] .cc-open`).click();
        await page.getByRole("dialog").locator(".cf-title").waitFor();
        if (name === "decision") {
          await page
            .getByRole("dialog")
            .locator('.cf-body iframe:not([style*="height: 160px"])')
            .waitFor();
          const body = page.getByRole("dialog").frameLocator(".cf-body iframe");
          // Dispatched, not clicked: a pointer click right after the dialog grows in or scrolls can miss the body's
          // sandboxed frame, and these picks only set up what the screenshot shows. A pick in the moment between the
          // body drawing and its form taking its defaults is undone by them: pick again until both count.
          const count = page.getByRole("dialog").locator(".cf-count [role=status]");
          for (let i = 0; ; i++) {
            await body
              .getByRole("radio", { name: /^Everything, both ways/ })
              .dispatchEvent("click");
            const over = body.getByRole("checkbox", { name: /A budget goes over/ });
            if (!(await over.isChecked())) await over.dispatchEvent("click");
            try {
              await count.getByText(/^2 of 3 picked/).waitFor({ timeout: 1000 });
              break;
            } catch (err) {
              if (i === 9) throw err;
            }
          }
        }
        await focusShot(page, `${name}-${width}-${scheme}`);
        if (name === "decision") {
          // By its buttons: the keys have the pager's test. The pick moves on only when a card follows this one in
          // the grid's order, which the tests before this one can change; Previous card comes back.
          const dialog = page.getByRole("dialog");
          const approve = dialog.getByRole("button", { name: /Approve and build/ });
          await approve.click();
          const title = dialog.locator(".cf-title");
          await title
            .filter({ hasNotText: "Shared budgets with Sam" })
            .or(dialog.getByRole("button", { name: /Approve and build/, pressed: true }))
            .first()
            .waitFor();
          if (!(await approve.isVisible()))
            await dialog.getByRole("button", { name: "Previous card" }).click();
          await dialog.getByRole("button", { name: /Approve and build/, pressed: true }).waitFor();
          await dialog.getByText("1 answer ready").waitFor();
          await focusShot(page, `send-${width}-${scheme}`);
        }
        await pressAway(page, "Escape", () =>
          page.getByRole("dialog").waitFor({ state: "hidden" }),
        );
      }
      assert.deepEqual(problems, []);
      await close();
    }
});

test("the focused card: the pager, forms answered in place, drafts kept while moving, keys, sending together", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await cardsTab(1440);
  const order = await page
    .locator(".cc")
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.card));
  await page.locator(`[data-card="${ids.form}"] .cc-open`).click();
  const dialog = page.getByRole("dialog");
  const pager = dialog.locator(".cf-pager");
  await pager.getByText(`${order.indexOf(ids.form) + 1} / ${order.length}`).waitFor();
  const body = dialog.frameLocator(".cf-body iframe");
  // The body has been handed its init (it posts its height after).
  await dialog.locator('.cf-body iframe:not([style*="height: 160px"])').waitFor();
  // A click in the moment between the body drawing and its form taking its defaults is undone by them (a person is
  // never that quick): click again until the pick counts.
  for (let i = 0; ; i++) {
    await body.getByText("Everything, both ways").click();
    try {
      // The checklist is required and unpicked; the plan's ticks are no question and keep their defaults.
      await dialog
        .getByText("1 to answer · 1 of 3 picked · 1 default · 1 changed")
        .waitFor({ timeout: 1000 });
      break;
    } catch (err) {
      if (i === 9) throw err;
    }
  }
  await tick(body.getByRole("checkbox", { name: /A budget goes over/ }));
  await tick(body.getByRole("checkbox", { name: /A bill is split/ }));
  await dialog.getByText("2 of 3 picked · 1 default · 1 changed").waitFor();
  // R from inside the body: the reply field.
  await page.keyboard.press("r");
  // From the body's frame, R reaches the chrome as a message: type once the reply field has the focus.
  await page.locator(".cf-reply textarea:focus").waitFor();
  await page.keyboard.type("Start with part 1 only");
  await page.keyboard.press("Escape");
  await dialog.locator(".cf-reply textarea").evaluate((el) => {
    if (document.activeElement === el) throw new Error("Esc leaves the field");
  });
  // Away and back: the draft (the pick, the reply) is still there, the body's form too.
  await pressAway(page, "j", () =>
    dialog.locator(".cf-title", { hasNotText: "Shared budgets with Sam" }).waitFor(),
  );
  await pressAway(page, "ArrowLeft", () =>
    dialog.locator(".cf-title", { hasText: "Shared budgets with Sam" }).waitFor(),
  );
  assert.equal(await dialog.locator(".cf-reply textarea").inputValue(), "Start with part 1 only");
  await dialog.getByText("2 of 3 picked · 1 default · 1 changed").waitFor();
  assert.ok(
    await body.getByRole("radio", { name: /Everything, both ways/ }).isChecked(),
    "the body's pick is put back",
  );
  // Notes: the Annotate tool, then a part.
  await page.keyboard.press("Control+i");
  assert.equal(
    await dialog.getByRole("button", { name: /Annotate/ }).getAttribute("aria-pressed"),
    "true",
  );
  await body.getByText("Three questions before the first part starts").click();
  await page.keyboard.type("Part 3 can wait for December");
  await page.keyboard.press("Enter");
  await dialog.locator(".cf-notes li", { hasText: "Part 3 can wait for December" }).waitFor();
  await page.keyboard.press("Escape");
  await dialog
    .getByRole("button", { name: /Annotate/ })
    .and(page.locator('[aria-pressed="false"]'))
    .waitFor();
  // Alt+1 (like Ctrl+1) presses the first button: picked, and on to the next card. Pressed in the body's frame, so
  // the chrome takes it only as the owner's own keypress.
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), "IFRAME");
  await pressAway(page, "Alt+1", () =>
    dialog.locator(".cf-title", { hasNotText: "Shared budgets with Sam" }).waitFor(),
  );
  await pressAway(page, "k", () =>
    dialog.locator(".cf-title", { hasText: "Shared budgets with Sam" }).waitFor(),
  );
  assert.equal(
    await dialog.getByRole("button", { name: /Approve and build/ }).getAttribute("aria-pressed"),
    "true",
  );
  const bar = dialog.locator(".cards-send");
  await bar.getByText("1 answer ready").waitFor();
  // Esc goes back to the grid at this card; the bar stays over it.
  await pressAway(page, "Escape", () => dialog.waitFor({ state: "hidden" }));
  await page.waitForFunction(
    (id) =>
      (document.activeElement?.closest("[data-card]") as HTMLElement | null)?.dataset.card === id,
    ids.form,
  );
  await page.locator(".cards-send").getByRole("button", { name: "Send it" }).click();
  await page.locator(".cards-send").waitFor({ state: "hidden" });
  const sent = (await cards()).groups.flatMap((g) => g.cards).find((c) => c.id === ids.form);
  assert.equal(`${sent?.state} ${sent?.group}`, "sent Sent");
  // The hub keeps the form to draw the sent card again; the last test in this file checks it.
  assert.deepEqual(
    { ...sent?.answer, sent_at: undefined, form: undefined },
    {
      action: "Approve and build",
      values: {
        sharing: "Everything, both ways",
        tell: { over: true, split: true, every: false },
        parts: ["2"],
      },
      questions: [
        {
          name: "sharing",
          values: ["Everything, both ways"],
          labels: ["Everything, both ways"],
          how: "changed",
        },
        {
          name: "tell",
          values: ["over", "split"],
          labels: ["A budget goes over", "A bill is split"],
          how: "proposed",
        },
      ],
      reply: "Start with part 1 only",
      notes: [
        {
          note: "Part 3 can wait for December",
          quote:
            "Three questions before the first part starts. Each has a default; change only what you disagree with.",
          part: "intro",
        },
      ],
      via: "card answer",
      sent_at: undefined,
      form: undefined,
    },
  );
  assert.match(cli(["card", "answer", ids.form]), /action: Approve and build/);
  assert.deepEqual(problems, []);
  await close();
});

test(
  "a firstmate card: its buttons, and Send now hands the answer to firstmate's own command",
  { skip: process.platform === "win32" && "firstmate's scripts are POSIX shell" },
  async (t) => {
    if (skipReason) return t.skip(skipReason);
    const { page, problems, close } = await cardsTab(1440);
    const flaky = (await cards()).groups
      .flatMap((g) => g.cards)
      .find((c) => c.task_key === "flaky-ci")!;
    await page.locator(`[data-card="${flaky.id}"] .cc-open`).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: /Back to the backlog/ }).waitFor();
    await page.keyboard.press("r");
    // From the body's frame, R reaches the chrome as a message: type once the reply field has the focus.
    await page.locator(".cf-reply textarea:focus").waitFor();
    await page.keyboard.type("It can wait until Monday");
    // Ctrl+2 while typing still presses the button, and moves on; K comes back. Alt+3 (a browser tab keeps Ctrl+1-4)
    // presses another; Alt+2 presses Back to the backlog again.
    await pressAway(page, "Control+2", () =>
      dialog.locator(".cf-title", { hasNotText: flaky.title }).waitFor(),
    );
    await pressAway(page, "k", () =>
      dialog.locator(".cf-title", { hasText: flaky.title }).waitFor(),
    );
    await pressAway(page, "Alt+3", () =>
      dialog.locator(".cf-title", { hasNotText: flaky.title }).waitFor(),
    );
    await pressAway(page, "k", () =>
      dialog.locator(".cf-title", { hasText: flaky.title }).waitFor(),
    );
    assert.equal(
      await dialog.getByRole("button", { name: /Drop it/ }).getAttribute("aria-pressed"),
      "true",
    );
    await pressAway(page, "Alt+2", () =>
      dialog.locator(".cf-title", { hasNotText: flaky.title }).waitFor(),
    );
    await pressAway(page, "k", () =>
      dialog.locator(".cf-title", { hasText: flaky.title }).waitFor(),
    );
    await page.keyboard.press("Control+Enter");
    // The thread replaces the one Sent line: the note you sent, where it stands, and who answers next.
    const thread = dialog.getByRole("list", { name: "Thread" });
    await thread.getByText("Back to the backlog").first().waitFor();
    // The stub's receipts list nothing pending, so a card pass may already have read the note as taken.
    await thread.getByText(/^(Sent, not taken yet|Taken by the Mothership)/).waitFor();
    await dialog
      .locator(".cf-standing", { hasText: /^(Waiting for|The Mothership took)/ })
      .waitFor();
    const log = fs.readFileSync(path.join(HOME, "state", "answers.log"), "utf8");
    assert.match(
      log,
      /^fm-inbox\.sh note --request-id \S+ --json -\nThe captain answered on flaky-ci \("the test runner crashed twice"\):\nBack to the backlog\nIt can wait until Monday\n\nTo answer the captain on this card, run `bin\/fm-inbox\.sh reply <this note's id> -` with your words on stdin\.\n$/,
    );
    assert.deepEqual(problems, []);
    await close();
  },
);

// The owner asked for Infinitary's answering on cards: required choices unpicked with the author's
// pick tagged, a "Something else" row, a worded line per question, and a default button that waits.
const SHARING = `root = Stack([plan])
plan = Form("share", btns, [q1, q2, q3, q4, q5, q6])
btns = Buttons([])
q1 = FormControl("Who can Sam invite?", invite)
invite = RadioGroup("invite", [r1, r2], "household")
r1 = RadioItem("People in your household", "They see shared budgets only", "household")
r2 = RadioItem("Anyone with the link", "Easier, and less private", "link")
q2 = FormControl("Tell Sam when", tell)
tell = CheckBoxGroup("tell", [c1, c2])
c1 = CheckBoxItem("A budget goes over", "", "over", true)
c2 = CheckBoxItem("A bill is split", "", "split", true)
q3 = FormControl("Currency of shared totals", currency)
currency = Select("currency", [s1, s2], "Pick a currency", null, null, null, "eur")
s1 = SelectItem("eur", "Euro")
s2 = SelectItem("usd", "US dollar")
q4 = FormControl("Where the split shows", place)
place = OptionCards("place", "single", [o1, o2], null, "bill")
o1 = OptionCard("bill", "On the bill", "Each bill shows both shares")
o2 = OptionCard("month", "Month end", "One summary per month")
q5 = FormControl("What does Sam see?", sharing)
sharing = TradeoffChart("sharing", "Easy to set up", "Privacy", [t1, t2], "Shared budgets only")
t1 = TradeoffOption("Shared budgets only", 2, 3)
t2 = TradeoffOption("Everything, both ways", 3, 1)
q6 = FormControl("Colour for Sam's entries", colour)
colour = RadioGroup("colour", [k1, k2], "teal", {required: false})
k1 = RadioItem("Teal", "", "teal")
k2 = RadioItem("Plum", "", "plum")`;

async function openCard(page: Page, id: string) {
  await page.locator(`[data-card="${id}"] .cc-open`).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator('.cf-body iframe:not([style*="height: 160px"])').waitFor();
  return { dialog, body: dialog.frameLocator(".cf-body iframe") };
}

/** Picks in a card body by keyboard: a pointer click into its sandboxed frame right after the dialog moves or
 * resizes can be dropped by the browser, and a key press goes to the focused field. */
const tick = async (field: Locator) => {
  await field.press(" ");
  assert.ok(await field.isChecked(), "picked");
};

/** The question the keyboard is on inside the card's body, as form.name. */
const focused = (body: FrameLocator) =>
  body
    .locator("[data-austere-field] :focus")
    .first()
    .evaluate((el) => el.closest<HTMLElement>("[data-austere-field]")?.dataset.austereField);

const answered = async (page: Page) =>
  page.getByRole("dialog").locator(".cf-sent, .cf-thread, .cf-standing", { hasText: /Sent|Taken/ });

const RADAR_DECISION = `root = Stack([pick])
pick = TradeoffChart("store", "Easy to run", "Reports keep working", [postgres, sqlite, files], "Postgres", {required: true}, ["Low cost"])
postgres = TradeoffOption("Postgres", 1, 3, [2], ["a server to run", "the monthly report as it is", "a small hosted plan"])
sqlite = TradeoffOption("SQLite", 3, 1, [3], ["one file", "the report is rewritten", "free"], true)
files = TradeoffOption("Plain files", 3, 1, [3], ["nothing to run", "no report at all", "free"])`;

// Intent: three or more qualities draw a radar per option, words beside each level, an As built tag, the mark picks
// the option, and a phone gets one column with no sideways scroll.
for (const width of [1440, 390]) {
  test(`a tradeoff of three qualities draws a radar per option at ${width}px`, async (t) => {
    if (skipReason) return t.skip(skipReason);
    const id = post(["--title", `Which store? ${width}`, "--action", "Build"], RADAR_DECISION);
    const { page, problems, close } = await cardsTab(width);
    const { dialog, body } = await openCard(page, id);
    const tiles = body.locator(".austere-tradeoff-tile");
    await tiles.first().waitFor();
    assert.equal(await tiles.count(), 3);
    assert.equal(
      await body.locator(".austere-tradeoff-grid").count(),
      0,
      "no grid beside the radars",
    );
    assert.equal(await body.locator(".austere-tradeoff-radar").count(), 3);
    assert.equal(await body.locator(".austere-chip-current").count(), 1);
    assert.match(await tiles.nth(1).innerText(), /SQLite\s*As built/);
    assert.match(await tiles.nth(1).innerText(), /high · one file/);
    const xs = await tiles.evaluateAll((els) => [
      ...new Set(els.map((e) => Math.round(e.getBoundingClientRect().x))),
    ]);
    if (width < 500) assert.equal(xs.length, 1, "one column on a phone");
    else assert.ok(xs.length > 1, "side by side where there is room");
    const wide = await body
      .locator("body")
      .evaluate(
        (b) =>
          b.ownerDocument.documentElement.scrollWidth - b.ownerDocument.documentElement.clientWidth,
      );
    assert.ok(wide <= 0, `no sideways scroll (${wide})`);
    // Pressing the radar itself picks the option.
    await tiles.nth(2).locator(".austere-tradeoff-radar").click();
    assert.ok(await body.getByRole("radio", { name: /Plain files/ }).isChecked());
    await body.getByRole("button", { name: "The tradeoff as a table" }).click();
    const table = body.locator(".austere-tradeoff-table table");
    assert.match(await table.innerText(), /Low cost/);
    assert.match(await table.innerText(), /SQLite \(As built\)/);
    assert.match(await table.innerText(), /low · the report is rewritten/);
    assert.deepEqual(problems, []);
    void dialog;
    await close();
  });
}

const WORDED_GRID = `root = Stack([pick])
pick = TradeoffChart("sharing", "Easy to set up", "Privacy", [a, b], "Shared budgets only", {required: true})
a = TradeoffOption("Shared budgets only", 2, 3, [], ["one switch", "Sam sees budgets, nothing else"], true)
b = TradeoffOption("Everything, both ways", 3, 1)`;

// Intent: where a two-quality chart is a list (a phone), each quality is one line with its words beside its level.
test("a two-quality tradeoff on a phone lists each quality once, its words beside its level", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const id = post(["--title", "Worded grid", "--action", "Build"], WORDED_GRID);
  const { page, problems, close } = await cardsTab(390);
  const { body } = await openCard(page, id);
  const first = body.locator(".austere-tradeoff-option").first();
  await first.waitFor();
  const grid = body.locator(".austere-tradeoff-grid");
  assert.equal(await grid.evaluate((g) => getComputedStyle(g).display), "flex");
  const text = await first.locator(".austere-tradeoff-levels").innerText();
  assert.match(text, /Privacy high · Sam sees budgets, nothing else/);
  assert.match(text, /Easy to set up medium · one switch/);
  assert.equal(
    await first.locator(".austere-tradeoff-words").evaluate((w) => getComputedStyle(w).display),
    "none",
  );
  assert.equal((await first.innerText()).match(/Privacy/g)?.length, 1, "each quality named once");
  assert.deepEqual(problems, []);
  await close();
});

type Box = { x: number; y: number; width: number; height: number };
type Watched = Window & { leastRoom?: number; watch?: ResizeObserver };

/** `read()` once `ok` holds of it, or its last reading after five seconds, for the caller's assertion to name. */
async function settled<T>(read: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  let v = await read();
  for (let i = 0; i < 50 && !ok(v); i++) {
    await new Promise((r) => setTimeout(r, 100));
    v = await read();
  }
  return v;
}

// Intent (a filed defect): on a narrow page the small radar's legend opens whole on screen wherever its mark sits.
// First in a row the radar is only as wide as its mark, at the left; last in a card it is at the foot of a frame only
// as tall as the card. The card goes back to its own height when the legend closes, or when the card is posted again
// without the radar while its legend is open. Defects found in review: a legend open by focus kept its room when one
// open by hover closed, and an open legend is placed again when the screen narrows.
test("a phone: the small radar's legend opens whole on screen, first in a row or last in a card", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const radar = /RiskRadar\(.*\)/.exec(BODIES.merge)![0];
  const card = ["--title", "Two options and their risk", "--task", "LEGEND-1"];
  const id = post(
    card,
    `root = Stack([row, summary, last])\nrow = Stack([first, says], "row")\nfirst = ${radar}\nsays = TextContent("Option one")\nsummary = TextContent("The Spending page has an Export CSV button.")\nlast = ${radar}\n`,
  );
  const { page, problems, close } = await cardsTab(390);
  const { dialog, body } = await openCard(page, id);
  // The dialog's fade has ended, so the frame holds still.
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== "running"),
  );
  const frame = dialog.locator(".cf-body iframe");
  const shut = (await frame.boundingBox())!.height;
  const marks = body.locator(".austere-risk-mark");
  const legends = body.locator(".austere-risk-legend");
  /** Inside the card's frame, which sits on the phone's screen and whose height the card's own scroll reaches. */
  const inside = (legend: Box, frame: Box) =>
    legend.x >= frame.x &&
    legend.x + legend.width <= frame.x + frame.width &&
    legend.y >= frame.y &&
    legend.y + legend.height <= frame.y + frame.height;
  const open = (i: number) =>
    settled(
      async () => ({
        legend: (await legends.nth(i).boundingBox())!,
        frame: (await frame.boundingBox())!,
      }),
      ({ legend, frame }) => inside(legend, frame),
    );
  const shrunk = () =>
    settled(
      async () => (await frame.boundingBox())!.height,
      (h) => h === shut,
    );
  for (const [i, where] of [
    [0, "first in a row"],
    [1, "last in the card"],
  ] as const) {
    await marks.nth(i).focus();
    const seen = await open(i);
    assert.ok(inside(seen.legend, seen.frame), `focused ${where}: ${JSON.stringify(seen)}`);
    await marks.nth(i).evaluate((m) => (m as HTMLElement).blur());
    assert.equal(await shrunk(), shut, `${where}: the card back to its height`);
  }
  await marks.nth(0).hover();
  const hovered = await open(0);
  assert.ok(inside(hovered.legend, hovered.frame), `hovered: ${JSON.stringify(hovered)}`);
  await body.getByText("Option one").hover();
  await legends.nth(0).waitFor({ state: "hidden" });
  assert.equal(await shrunk(), shut, "hover ended: the card back to its height");
  await marks.nth(1).focus();
  await open(1);
  const austerePage = body.locator(".austere-page");
  // The page's least room under the focused legend, at each size it takes: when the page shrinks under it, the
  // frame's resize places the legend again a moment later, and a reading after that would not see the card jump.
  await austerePage.evaluate((main) => {
    const legend = main.querySelectorAll(".austere-risk-legend")[1];
    const room = () => main.getBoundingClientRect().bottom - legend.getBoundingClientRect().bottom;
    const w = window as Watched;
    w.leastRoom = room();
    w.watch = new ResizeObserver(() => (w.leastRoom = Math.min(w.leastRoom!, room())));
    w.watch.observe(main);
  });
  await marks.nth(0).hover();
  await legends.nth(0).waitFor();
  await body.getByText("Option one").hover();
  await legends.nth(0).waitFor({ state: "hidden" });
  // Two frames: the resize observer has reported the layout of the frame the hover ended in.
  const least = await austerePage.evaluate(
    () =>
      new Promise<number>((done) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const w = window as Watched;
            w.watch!.disconnect();
            done(w.leastRoom!);
          }),
        ),
      ),
  );
  assert.ok(least >= 0, `the last focused while the first opened and closed: ${least}px under it`);
  await page.setViewportSize({ width: 320, height: 844 });
  const narrowed = await open(1);
  assert.ok(
    inside(narrowed.legend, narrowed.frame),
    `narrowed to 320: ${JSON.stringify(narrowed)}`,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await open(1);
  post(
    card,
    `root = Stack([summary])\nsummary = TextContent("The Spending page has an Export CSV button.")\n`,
  );
  await body.getByText("Option one").waitFor({ state: "detached" });
  const redrawn = await settled(
    async () => (await frame.boundingBox())!.height,
    (h) => h < shut,
  );
  assert.ok(redrawn < shut, `posted again without its radars: ${redrawn}px, ${shut}px before`);
  assert.deepEqual(problems, []);
  await close();
});

test("card questions: unpicked, stepped through, waited for, and answered one worded line each", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const id = post(
    ["--title", "Budgets sharing: how should it work?", "--project", "ledger", "--action", "Build"],
    SHARING,
  );
  const { page, problems, close } = await cardsTab(1440);
  const { dialog, body } = await openCard(page, id);
  const count = dialog.locator(".cf-count [role=status]");
  await count.getByText("5 to answer · 0 of 6 picked · 1 default", { exact: true }).waitFor();
  // A newer Chrome logs a permissions policy violation, as a console error, for each focus move the stepper and
  // the default button make into the sandboxed frame, unless the page delegates the feature.
  assert.match(
    (await dialog.locator(".cf-body iframe").first().getAttribute("allow")) ?? "",
    /focus-without-user-activation \*/,
  );
  for (const name of [/People in your household/, /A budget goes over/, /On the bill/])
    assert.ok(
      !(await body
        .getByRole(/goes/.test(String(name)) ? "checkbox" : "radio", { name })
        .isChecked()),
      String(name),
    );
  assert.match(
    (await body
      .getByRole("radio", { name: /People in/ })
      .locator("..")
      .innerText()) ?? "",
    /Recommended/,
  );
  assert.ok(await body.getByRole("radio", { name: /Teal/ }).isChecked(), "optional keeps its pick");
  assert.match(
    (await body.getByRole("radio", { name: /Teal/ }).locator("..").innerText()) ?? "",
    /Default/,
  );
  assert.equal(await dialog.getByRole("button", { name: "Done" }).count(), 0);
  await dialog.getByRole("button", { name: "Decline" }).waitFor();
  // The default button does not take the press; it puts the keyboard on the first empty question.
  const build = dialog.getByRole("button", { name: /^Build/ });
  await build.click();
  assert.equal(await build.getAttribute("aria-pressed"), "false");
  assert.equal(await focused(body), "share.invite");
  await tick(body.getByRole("radio", { name: /Anyone with the link/ }));
  await build.click();
  assert.equal(await focused(body), "share.tell");
  await tick(body.getByRole("checkbox", { name: /A budget goes over/ }));
  await tick(body.getByRole("checkbox", { name: /A bill is split/ }));
  // Something else opens a field and has the keyboard; empty, it is no answer yet.
  await body.getByRole("combobox").selectOption("Something else");
  await body.getByRole("textbox", { name: "Something else" }).and(body.locator(":focus")).waitFor();
  await count.getByText(/^3 to answer ·/).waitFor();
  await page.keyboard.type("Swiss franc");
  await tick(body.getByRole("radio", { name: /On the bill/ }));
  await tick(body.getByRole("radio", { name: /^Shared budgets only/ }));
  await count.getByText("5 of 6 picked · 1 default · 2 changed", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Next question" }).click();
  assert.equal(await focused(body), "share.invite");
  await dialog.getByRole("button", { name: "Previous question" }).click();
  assert.equal(await focused(body), "share.colour");
  // The pick goes on to the next card; back to see it taken.
  await build.click();
  await dialog.getByText("1 answer ready").waitFor();
  await pressAway(page, "k", () =>
    dialog.locator(".cf-title", { hasText: "Budgets sharing: how should it work?" }).waitFor(),
  );
  assert.equal(await build.getAttribute("aria-pressed"), "true");
  await dialog.getByRole("button", { name: /Send now/ }).click();
  await (await answered(page)).first().waitFor();
  const out = cli(["card", "answer", id]);
  assert.ok(
    out.includes(
      [
        '  - invite: "Anyone with the link" (link), changed',
        '  - tell: "A budget goes over" (over), "A bill is split" (split), as proposed',
        '  - currency: "Swiss franc", written in',
        '  - place: "On the bill" (bill), as proposed',
        '  - sharing: "Shared budgets only", as proposed',
        '  - colour: skipped, default "Teal" (teal), as proposed',
      ].join("\n"),
    ),
    out,
  );
  assert.doesNotMatch(out, /Current settings/);
  // The card was left and came back before sending: every value still goes, and still shows afterwards.
  const sent = (await cards()).groups.flatMap((g) => g.cards).find((c) => c.id === id);
  assert.equal(sent?.answer?.values?.invite, "link");
  assert.equal(sent?.answer?.values?.currency, "Swiss franc");
  await page.reload();
  const again = await openCard(page, id);
  await again.dialog.getByText("5 of 6 picked · 1 default · 2 changed", { exact: true }).waitFor();
  assert.ok(await again.body.getByRole("radio", { name: /Anyone with the link/ }).isChecked());
  assert.deepEqual(problems, []);
  await close();
});

const INVITE = (items: string) => `root = Stack([q1, q2])
q1 = FormControl("Who can Sam invite?", invite)
invite = RadioGroup("invite", [${items}], "household")
r1 = RadioItem("People in your household", "", "household")
r2 = RadioItem("Anyone with the link", "", "link")
r3 = RadioItem("Only people you name", "", "named")
q2 = FormControl("Tell Sam when", tell)
tell = CheckBoxGroup("tell", [c1])
c1 = CheckBoxItem("A budget goes over", "", "over")`;

test("card questions: a reply carries the picks as context, and a re-posted card keeps them", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const args = [
    "--title",
    "Invites",
    "--project",
    "ledger",
    "--task",
    "LDG-20",
    "--action",
    "Build",
  ];
  const id = post(args, INVITE("r1, r2"));
  const { page, problems, close } = await cardsTab(1440);
  let { dialog, body } = await openCard(page, id);
  await tick(body.getByRole("radio", { name: /Anyone with the link/ }));
  await tick(body.getByRole("checkbox", { name: /A budget goes over/ }));
  await dialog.getByText("2 of 2 picked · 2 changed").waitFor();
  await pressAway(page, "Escape", () => dialog.waitFor({ state: "hidden" }));
  // The new version has another option and no checkbox of the old name.
  post(args, INVITE("r1, r2, r3").replace('"over")', '"late")'));
  await page.reload();
  await page.locator(".cards-grid").first().waitFor();
  ({ dialog, body } = await openCard(page, id));
  assert.ok(await body.getByRole("radio", { name: /Anyone with the link/ }).isChecked(), "kept");
  assert.ok(!(await body.getByRole("checkbox", { name: /A budget goes over/ }).isChecked()));
  await dialog.getByText("1 to answer · 1 of 2 picked · 1 changed").waitFor();
  assert.ok(await dialog.getByRole("button", { name: /Send now/ }).isDisabled(), "not by itself");
  await dialog.locator(".cf-reply textarea").fill("Which of these is safer?");
  await dialog.getByRole("button", { name: /Send now/ }).click();
  await (await answered(page)).first().waitFor();
  const out = cli(["card", "answer", id]);
  assert.match(out, /reply: Which of these is safer\?/);
  assert.match(
    out,
    /answers: \|\n {2}Current settings \(context, not permission\):\n {2}- invite: "Anyone with the link" \(link\), changed\n/,
  );
  assert.doesNotMatch(out, /action:/);
  assert.deepEqual(problems, []);
  await close();
});

const SHOWN_DEFAULTS = (items: string) => `root = Stack([plan])
plan = Form("share", btns, [q1, q2, q3, q4, q5])
btns = Buttons([])
q1 = FormControl("Who can Sam invite?", invite)
invite = RadioGroup("invite", [${items}], "household")
r1 = RadioItem("People in your household", "", "household")
r2 = RadioItem("Anyone with the link", "", "link")
r3 = RadioItem("Only people you name", "", "named")
q2 = FormControl("Budgets per page", Slider("size", "discrete", 1, 10, 1, [3]))
q3 = FormControl("Tell Sam", SwitchGroup("tell", [s1]))
s1 = SwitchItem("By email", "", "email", true)
q4 = FormControl("Parts", PlanStrip([p1], "careful"))
p1 = PlanPart("The budgets table", [], true)
q5 = FormControl("Remind Sam on", Chips("day", "single", [d1, d2], null, "mon"))
d1 = ChipItem("mon", "Monday")
d2 = ChipItem("fri", "Friday")`;

// Only the choice pick is kept across a re-post, so the form is restored without the other fields.
test("card questions: a re-posted card still sends the defaults its other fields show", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const args = [
    "--title",
    "Invites",
    "--project",
    "ledger",
    "--task",
    "LDG-21",
    "--action",
    "Build",
  ];
  const id = post(args, SHOWN_DEFAULTS("r1, r2"));
  const { page, problems, close } = await cardsTab(1440);
  let { dialog, body } = await openCard(page, id);
  await tick(body.getByRole("radio", { name: /Anyone with the link/ }));
  await dialog.getByText("1 of 5 picked · 4 defaults · 1 changed").waitFor();
  await pressAway(page, "Escape", () => dialog.waitFor({ state: "hidden" }));
  post(args, SHOWN_DEFAULTS("r1, r2, r3"));
  await page.reload();
  await page.locator(".cards-grid").first().waitFor();
  ({ dialog, body } = await openCard(page, id));
  // The next pick reports the whole form, the defaults stored again included.
  await tick(body.getByRole("radio", { name: /Only people you name/ }));
  await dialog.getByText("1 of 5 picked · 4 defaults · 1 changed").waitFor();
  await dialog.getByRole("button", { name: /Send now/ }).click();
  await (await answered(page)).first().waitFor();
  const sent = (await cards()).groups.flatMap((g) => g.cards).find((c) => c.id === id);
  assert.deepEqual(sent?.answer?.values, {
    invite: "named",
    size: [3],
    tell: { email: true },
    careful: ["1"],
    day: "mon",
  });
  assert.deepEqual(problems, []);
  await close();
});

// Source: the plan card's part 3: the approval lists each part with its only-if outcome and careful tick.
test("a plan card's answer words each part: kind, goal, needs, the only-if outcome and the careful tick", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const id = post(
    [
      "--title",
      "Plan: terminal",
      "--project",
      "ledger",
      "--task",
      "LDG-31",
      "--kind",
      "plan",
      "--action",
      "Approve",
    ],
    `root = Stack([plan])
plan = Form("share", btns, [q1, q2])
btns = Buttons([])
q1 = FormControl("Run commands in a terminal?", RadioGroup("terminal", [r1, r2], null, {required: true}))
r1 = RadioItem("Run in Terminal", "", "run")
r2 = RadioItem("Copy only", "", "copy")
q2 = FormControl("Parts", PlanStrip([p1, p2, p3]))
p1 = PlanPart("Steps", [], true, null, 1, "change", null, null, "Steps carry commands.")
p2 = PlanPart("Find out the shell", [1], true, null, 1, "answer", null, "a Windows release", "A shell list.")
p3 = PlanPart("Terminal", [1], false, null, 1, "change", "terminal=run", null, "Run in Terminal.")`,
  );
  const { page, problems, close } = await cardsTab(1440);
  const { dialog, body } = await openCard(page, id);
  // The option's own words, as the card shows them, not the question's name and value.
  await body.getByText('Only if you choose "Run in Terminal" (not answered yet)').waitFor();
  assert.equal(await body.getByRole("checkbox").count(), 2, "an answer part takes no careful tick");
  await tick(body.getByRole("radio", { name: /Run in Terminal/ }));
  await body.getByText('Only if you choose "Run in Terminal"', { exact: true }).waitFor();
  // The worded plan is sent but is no pick: two fields to answer (the question and the ticks), not three.
  assert.match(await dialog.locator(".cf-count").innerText(), /of 2 picked/);
  await dialog.getByRole("button", { name: /Approve/ }).click();
  await page.getByRole("button", { name: /^Send it$/ }).click();
  // Approve moves the dialog on to the next card, so the answer is read from the hub, not the dialog.
  let sent = (await cards()).groups.flatMap((g) => g.cards).find((c) => c.id === id);
  for (let i = 0; i < 40 && !sent?.answer; i++) {
    await page.waitForTimeout(250);
    sent = (await cards()).groups.flatMap((g) => g.cards).find((c) => c.id === id);
  }
  const plan = String((sent?.answer?.values as Record<string, unknown>)?.careful_plan);
  assert.match(
    plan,
    /part 1: "Steps", kind: change; goal: Steps carry commands\.; needs: nothing; careful review: yes/,
  );
  assert.match(
    plan,
    /part 2: "Find out the shell", kind: answer; goal: A shell list\.; needs: part 1; waits for: a Windows release; careful review: not offered/,
  );
  assert.match(
    plan,
    /part 3: "Terminal", kind: change; goal: Run in Terminal\.; needs: part 1; only if terminal is run: filed; careful review: no/,
  );
  assert.deepEqual(problems, []);
  await close();
});

// Source: review of the plan card: a checkbox question's only-if, a part ruled out, and an owner step in the timeline.
test("a plan card: a checkbox only-if files the ticked option and fades the other, and an owner step sits in the timeline", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const id = post(
    [
      "--title",
      "Plan: shared budgets",
      "--project",
      "ledger",
      "--task",
      "LDG-32",
      "--kind",
      "plan",
      "--action",
      "Approve",
    ],
    `root = Stack([plan])
plan = Form("share", btns, [q1, q2])
btns = Buttons([])
q1 = FormControl("What does Sam see?", CheckBoxGroup("categories", [c1, c2]))
c1 = CheckBoxItem("Bills and utilities", "", "bills")
c2 = CheckBoxItem("Groceries", "", "groceries")
q2 = FormControl("Parts", PlanStrip([p1, p2, p3], "careful", [s1]))
p1 = PlanPart("Bills view", [], false, null, 1, "change", "categories=bills", null, "Sam sees bills.")
p2 = PlanPart("Groceries view", [], false, null, 1, "change", "categories=groceries", null, "Sam sees groceries.")
p3 = PlanPart("Export", [1], false)
s1 = YourStep("Add Sam's sign-in key in settings", null, null, null, null, [1])`,
  );
  const { page, problems, close } = await cardsTab(1440);
  const { dialog, body } = await openCard(page, id);
  await body.getByText('Only if you choose "Bills and utilities" (not answered yet)').waitFor();
  await tick(body.getByRole("checkbox", { name: /Bills and utilities/ }));
  await body.getByText('Only if you choose "Bills and utilities"', { exact: true }).waitFor();
  assert.equal(
    await body.locator(".austere-plan-bar.is-skipped").count(),
    1,
    "the ruled-out part is faded",
  );
  await body.getByText("Only you can do this").waitFor();
  assert.equal(
    await body.locator(".austere-plan-row").count(),
    4,
    "three parts and the owner step in one timeline",
  );
  if (process.env.PLAN_SHOT)
    await body.locator(".austere-plan").screenshot({ path: process.env.PLAN_SHOT });
  await dialog.getByRole("button", { name: /Approve/ }).click();
  await page.getByRole("button", { name: /^Send it$/ }).click();
  let sent = (await cards()).groups.flatMap((g) => g.cards).find((c) => c.id === id);
  for (let i = 0; i < 40 && !sent?.answer; i++) {
    await page.waitForTimeout(250);
    sent = (await cards()).groups.flatMap((g) => g.cards).find((c) => c.id === id);
  }
  const plan = String((sent?.answer?.values as Record<string, unknown>)?.careful_plan);
  assert.match(plan, /part 1: "Bills view".*only if categories is bills: filed/);
  assert.match(plan, /part 2: "Groceries view".*only if categories is groceries: not filed/);
  assert.deepEqual(problems, []);
  await close();
});

test("card questions: a decision is declined or refused by its own no, never put away", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const args = ["--project", "ledger", "--action", "Build"];
  const own = post(["--title", "Ship the invite link?", ...args, "--no", "Not now"]);
  const id = post(["--title", "Ship the invite email?", ...args]);
  const { page, problems, close } = await cardsTab(1440);
  assert.equal(await page.locator(`[data-card="${id}"] .cc-done`).count(), 0);
  await page.locator(`[data-card="${own}"] .cc-open`).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /Not now/ }).waitFor();
  assert.equal(await dialog.getByRole("button", { name: /^(Decline|Done)$/ }).count(), 0);
  // No questions, no count.
  assert.equal(await dialog.locator(".cf-count").innerText(), "");
  await pressAway(page, "Escape", () => dialog.waitFor({ state: "hidden" }));
  await page.locator(`[data-card="${id}"] .cc-open`).click();
  await dialog.getByRole("button", { name: "Decline" }).click();
  await page.locator(".cards-send").getByRole("button", { name: /^Send/ }).first().click();
  await page.locator(".cards-send").waitFor({ state: "hidden" });
  assert.match(cli(["card", "answer", id]), /declined: none of these/);
  assert.deepEqual(problems, []);
  await close();
});

test(
  "card questions: a firstmate card's answer reaches firstmate worded",
  { skip: process.platform === "win32" && "firstmate's scripts are POSIX shell" },
  async (t) => {
    if (skipReason) return t.skip(skipReason);
    const id = post(
      [
        "--title",
        "Which sign-in first?",
        "--task",
        "sso",
        "--firstmate",
        HOME,
        "--action",
        "Build",
      ],
      INVITE("r1, r2"),
    );
    const { page, problems, close } = await cardsTab(1440);
    const { dialog, body } = await openCard(page, id);
    await tick(body.getByRole("radio", { name: /People in your household/ }));
    await tick(body.getByRole("checkbox", { name: /A budget goes over/ }));
    await dialog.getByText("2 of 2 picked · 1 changed").waitFor();
    await dialog.getByRole("button", { name: /^Build/ }).click();
    await page.locator(".cards-send").getByRole("button", { name: /^Send/ }).first().click();
    await page.locator(".cards-send").waitFor({ state: "hidden" });
    const log = fs.readFileSync(path.join(HOME, "state", "answers.log"), "utf8");
    assert.ok(
      log.includes(
        'Build\n- invite: "People in your household" (household), as proposed\n- tell: "A budget goes over" (over), changed\n',
      ),
      log,
    );
    assert.deepEqual(problems, []);
    await close();
  },
);

const CONDITIONAL = `$who = "link"
$more = "no"
root = Stack([q1, q2, extra])
q1 = FormControl("Who can Sam invite?", invite)
invite = RadioGroup("invite", [r1, r2], null, {required: false}, $who)
r1 = RadioItem("People in your household", "", "household")
r2 = RadioItem("Anyone with the link", "", "link")
q2 = FormControl("Set a limit?", limit)
limit = RadioGroup("limit", [n, y], null, null, $more)
n = RadioItem("No limit", "", "off")
y = RadioItem("A monthly limit", "", "on")
extra = $more == "on" ? q3 : null
q3 = FormControl("How much?", amount)
amount = RadioGroup("amount", [a1, a2])
a1 = RadioItem("100", "", "100")
a2 = RadioItem("500", "", "500")`;

test("card questions: a preset optional answer shows as its default, and a question shown by another is asked only while shown", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const id = post(
    ["--title", "Limits", "--project", "ledger", "--action", "Build"],
    // Required, so it may not arrive picked: the card starts it empty.
    CONDITIONAL.replace('$more = "no"', '$more = ""'),
  );
  const { page, problems, close } = await cardsTab(1440);
  const { dialog, body } = await openCard(page, id);
  const count = dialog.locator(".cf-count [role=status]");
  await count.getByText("1 to answer · 0 of 2 picked · 1 default", { exact: true }).waitFor();
  assert.ok(await body.getByRole("radio", { name: /Anyone with the link/ }).isChecked());
  await tick(body.getByRole("radio", { name: /A monthly limit/ }));
  await count.getByText(/^1 to answer · 1 of 3 picked/).waitFor();
  await tick(body.getByRole("radio", { name: /No limit/ }));
  await count.getByText("1 of 2 picked · 1 default · 1 changed", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: /^Build/ }).click();
  await dialog.getByText("1 answer ready").waitFor();
  await pressAway(page, "k", () => dialog.locator(".cf-title", { hasText: "Limits" }).waitFor());
  await dialog.getByRole("button", { name: /Send now/ }).click();
  await (await answered(page)).first().waitFor();
  const out = cli(["card", "answer", id]);
  assert.match(out, /- invite: skipped, default "Anyone with the link" \(link\), as proposed/);
  assert.match(out, /- limit: "No limit" \(off\), changed/);
  assert.doesNotMatch(out, /amount/);
  assert.deepEqual(problems, []);
  await close();
});

test("card questions are a card's: the same program on a review page arrives picked, as before", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.setContent(
    `<!doctype html><html><head></head><body><script type="text/openui">\n${SHARING}\n</script></body></html>`,
  );
  await page.addScriptTag({ path: path.resolve("dist", "austere.js") });
  await page.getByRole("radio", { name: /People in your household/ }).waitFor();
  assert.ok(await page.getByRole("radio", { name: /People in your household/ }).isChecked());
  // The Select's defaultValue sits after a null `value`, which must not read as a binding.
  assert.equal((await page.getByRole("combobox").innerText()).trim(), "Euro");
  assert.equal(await page.getByText("Something else").count(), 1, "the TradeoffChart's, as before");
  assert.equal(await page.getByText("Recommended").count(), 0);
  await context.close();
});

const REPLICA = `root = Stack([why, pick])
why = TextContent("Postgres gets a read replica. Where it runs decides what a failover survives.")
pick = TradeoffChart("replica", "Low latency", "Survives a region outage", [same, second], "Same region")
same = TradeoffOption("Same region", 3, 1)
second = TradeoffOption("Second region", 2, 3)`;

const INVITE_LINE = `root = Stack([f])
f = Form("invite", btns, [q1])
btns = Buttons([])
q1 = FormControl("A line for the invite", text)
text = TextArea("line", "Write a line")`;

/**
 * A card's body frame in the grid, drawn. A frame below the fold loads only once scrolled to, and Chrome holds back
 * rendering (ResizeObserver included) in a cross-origin frame that is off screen, so a body says how tall it is only
 * while its tile is on screen. The cards above it drawing their own bodies can push the tile back off screen after one
 * scroll, so the tile is scrolled to again until its frame has its height.
 */
async function tileFrame(page: Page, id: string): Promise<Locator> {
  await page.waitForFunction(
    (id) => {
      const tile = document.querySelector(`[data-card="${id}"]`);
      const frame = tile?.querySelector<HTMLIFrameElement>(".cc-body iframe");
      if (frame && frame.style.height !== "96px") return true;
      tile?.scrollIntoView({ block: "nearest" });
      return false;
    },
    id,
    { polling: 250 },
  );
  return page.locator(`[data-card="${id}"] .cc-body iframe`);
}

/** Waits until the line field in a card's body frame holds `words` (the frame has a note box too). */
async function fieldHolds(frame: Locator, words: string): Promise<void> {
  const inside = await (await frame.elementHandle())?.contentFrame();
  assert.ok(inside, "the body's frame");
  await inside.waitForFunction(
    (w) => document.querySelector<HTMLTextAreaElement>('textarea[name="line"]')?.value === w,
    words,
  );
}

// The owner's ask: after Send now or the Send bar, the open card and its grid tile show the values that were sent,
// not the form's defaults, and so does a sent card opened in another browser.
test("a sent card shows what was sent: open, in the grid, and in another browser", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const replica = post(
    ["--title", "Where should the replica run?", "--action", "Go with it"],
    REPLICA,
  );
  const line = post(
    ["--title", "A line for the invite", "--action", "Send the invite"],
    INVITE_LINE,
  );
  const words = "Welcome to the shared budgets";
  const again = "Welcome, Sam";
  const second = { name: /Second region/, checked: true };
  {
    const { page, problems, close } = await cardsTab(1440);
    // Send now on the open card: the choice made over the default.
    const { dialog, body } = await openCard(page, replica);
    await tick(body.getByRole("radio", { name: /Second region/ }));
    await dialog.getByRole("button", { name: /Send now/ }).click();
    await (await answered(page)).first().waitFor();
    const sent = (await cards()).groups.flatMap((g) => g.cards).find((c) => c.id === replica);
    assert.deepEqual(sent?.answer?.values, { replica: "Second region" });
    await body.getByRole("radio", second).waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await (await tileFrame(page, replica)).contentFrame().getByRole("radio", second).waitFor();
    // The Send bar, from the grid: words typed in the body's form, and the card's button.
    const open = await openCard(page, line);
    await open.body.getByRole("textbox").fill(words);
    await dialog.getByRole("button", { name: /Send the invite/ }).click();
    await dialog.locator(".cf-back").click();
    await dialog.waitFor({ state: "hidden" });
    await page.locator(".cards-send").getByRole("button", { name: "Send it" }).click();
    await page.locator(".cards-send").waitFor({ state: "hidden" });
    // Read again as sent, the card has moved to Sent.
    await page.locator(`[data-card="${line}"]`, { hasText: "Sent" }).waitFor();
    await fieldHolds(await tileFrame(page, line), words);
    // Answered again, the card stays in Sent: its tile on screen takes the new answer in place.
    const reopened = await openCard(page, line);
    await reopened.body.getByRole("textbox").fill(again);
    await dialog.getByRole("button", { name: /Send the invite/ }).click();
    await dialog.locator(".cf-back").click();
    await dialog.waitFor({ state: "hidden" });
    await page.locator(".cards-send").getByRole("button", { name: "Send it" }).click();
    await page.locator(".cards-send").waitFor({ state: "hidden" });
    await fieldHolds(await tileFrame(page, line), again);
    assert.deepEqual(problems, []);
    await close();
  }
  // Another browser has no drafts: the sent cards still show what was sent, and nothing is ready to send again.
  const { page, problems, close } = await cardsTab(1440);
  await (await tileFrame(page, replica)).contentFrame().getByRole("radio", second).waitFor();
  await fieldHolds(await tileFrame(page, line), again);
  const { dialog, body } = await openCard(page, replica);
  await body.getByRole("radio", second).waitFor();
  assert.ok(await dialog.getByRole("button", { name: /Send now/ }).isDisabled(), "nothing to send");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await openCard(page, line);
  await fieldHolds(dialog.locator(".cf-body iframe"), again);
  assert.deepEqual(problems, []);
  await close();
});

/** Each piece of a card header: how far it runs past the header's right edge (the card's inner edge), and if it is cut. */
async function headPieces(head: Locator) {
  return head.evaluate((h) => {
    const edge = h.getBoundingClientRect().right;
    return Object.fromEntries(
      [...h.children]
        .filter((el) => !el.classList.contains("grow"))
        .map((el) => {
          const box = el.getBoundingClientRect();
          // Its width with nothing pressing on it; scrollWidth and clientWidth are whole pixels, so they miss a cut of
          // less than one.
          (el as HTMLElement).style.flexShrink = "0";
          const own = el.getBoundingClientRect().width;
          (el as HTMLElement).style.flexShrink = "";
          return [
            el.classList[0] ?? el.tagName.toLowerCase(),
            {
              past: Math.round(box.right - edge),
              width: Math.round(box.width),
              cut: own - box.width > 0.01,
            },
          ];
        }),
    );
  });
}

// The bug fixed here: a task named with a sentence ran past its card, carrying the unread dot and the time out of it.
test("a long task name is cut with an ellipsis; the project, unread dot and time stay inside the card", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const long = post([
    "--title",
    "Which database should the orders table use?",
    "--project",
    "ledger",
    "--task",
    "Move the orders table from SQLite to Postgres before the holiday sale",
    "--action",
    "Postgres",
    "--action",
    "SQLite",
  ]);
  // A short name beside a long project: the project gives way, the name stays whole.
  const shortName = post([
    "--title",
    "Close November's books?",
    "--project",
    "household-payments-reconciliation",
    "--task",
    "LDG-15",
    "--action",
    "Close them",
  ]);
  for (const width of [1440, 1280, 390]) {
    const { page, problems, close } = await cardsTab(width);
    const card = page.locator(`[data-card="${long}"]`);
    await card.waitFor();
    const pieces = await headPieces(card.locator(".cc-head"));
    assert.deepEqual(Object.keys(pieces), ["cc-kind", "cc-key", "cc-proj", "cc-dot", "time"]);
    for (const [name, p] of Object.entries(pieces))
      assert.ok(p.past <= 0, `${width}px: ${name} runs ${p.past}px past the card`);
    assert.ok(pieces["cc-key"].cut, `${width}px: the name is cut`);
    assert.equal(
      await card.locator(".cc-key").evaluate((el) => getComputedStyle(el).textOverflow),
      "ellipsis",
    );
    for (const name of ["cc-kind", "cc-proj", "cc-dot", "time"]) {
      assert.ok(pieces[name].width > 0, `${width}px: ${name} is shown`);
      assert.ok(!pieces[name].cut, `${width}px: ${name} is whole`);
    }
    // A short name is not cut, beside a short project or a long one.
    const short = await headPieces(page.locator(`[data-card="${ids.form}"] .cc-head`));
    assert.ok(!short["cc-key"].cut, `${width}px: LDG-14 is whole`);
    const beside = await headPieces(page.locator(`[data-card="${shortName}"] .cc-head`));
    assert.ok(!beside["cc-key"].cut, `${width}px: LDG-15 is whole beside a long project`);
    for (const [name, p] of Object.entries(beside))
      assert.ok(p.past <= 0, `${width}px, long project: ${name} runs ${p.past}px past the card`);
    assert.deepEqual(problems, []);
    await close();
  }
  // The focused card's header is the same row (opening it marks it seen, so after the grid's dot was checked).
  for (const width of [1440, 390]) {
    const { page, problems, close } = await cardsTab(width);
    await page.locator(`[data-card="${long}"] .cc-open`).click();
    const head = page.getByRole("dialog").locator(".cf-head .cc-head");
    await head.waitFor();
    const focused = await headPieces(head);
    for (const [name, p] of Object.entries(focused))
      assert.ok(p.past <= 0, `${width}px focused: ${name} runs ${p.past}px past the card`);
    assert.deepEqual(problems, []);
    await close();
  }
});

// The task's intent: what an agent posts shows in an open hub tab at once, at the default pulse setting.
test("a card posted by another process while Cards is open shows by the stream, with no ask of the pulse", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await cardsTab(1440);
  await bodiesDrawn(page);
  await page.mouse.move(2, 2);
  const asked: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/hub/api/pulse")) asked.push(r.url());
  });
  const fresh = post([
    "--title",
    "Rotate the export key?",
    "--project",
    "ledger",
    "--priority",
    "0",
  ]);
  // From the command's exit: its write is committed by then. A card that is still arriving is not on screen yet.
  await page.locator(`.cc-cell:not(.arriving) [data-card="${fresh}"]`).waitFor({ timeout: 6000 });
  assert.deepEqual(asked, [], "the card came by the stream, not by asking the pulse");
  assert.deepEqual(problems, []);
  await close();
});

// The task's intent: a card shows once, whole, not as an empty frame that then shrinks to its body.
type Shown = { id: string; card: number; frame: number };

/** Every animation frame, the height of each card on screen (not waiting off to the side) and of its frame. */
async function sampleCards(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __shown: Shown[]; __late: string[] };
    w.__shown = [];
    w.__late = [];
    const tick = () => {
      // A body that has said its height ends the arrival in that same render; one still waiting after that sat out the fallback.
      for (const li of document.querySelectorAll(".cc-cell.arriving")) {
        const frame = li.querySelector("iframe");
        if (frame && frame.style.height !== "96px")
          w.__late.push(li.querySelector("[data-card]")?.getAttribute("data-card") ?? "");
      }
      for (const li of document.querySelectorAll(".cc-cell:not(.arriving)")) {
        const card = li.querySelector("[data-card]");
        const frame = li.querySelector("iframe");
        if (card && frame)
          w.__shown.push({
            id: card.getAttribute("data-card") ?? "",
            card: Math.round(card.getBoundingClientRect().height),
            frame: Math.round(frame.getBoundingClientRect().height),
          });
      }
      requestAnimationFrame(tick);
    };
    tick();
  });
}

/** The card was shown, its place is on screen, and it had one size every frame it was shown. */
async function shownOnce(page: Page, id: string): Promise<void> {
  await page.locator(`.cc-cell:not(.arriving) [data-card="${id}"]`).waitFor({ timeout: 6000 });
  // Long enough for a frame that was not waited for to land and resize.
  await page.waitForTimeout(1500);
  const mine = (
    await page.evaluate(() => (window as unknown as { __shown: Shown[] }).__shown)
  ).filter((s) => s.id === id);
  const last = mine.at(-1);
  assert.ok(last, "the card was shown");
  const late = await page.evaluate(() => (window as unknown as { __late: string[] }).__late);
  assert.ok(
    !late.includes(id),
    "the card was placed when its body was drawn, not when the wait ran out",
  );
  assert.notEqual(last.frame, 96, "the body has a height of its own, not the placeholder's");
  assert.deepEqual(
    [...new Set(mine.map((s) => `${s.card}/${s.frame}`))],
    [`${last.card}/${last.frame}`],
    "every frame it was on screen, it had the size it keeps",
  );
  const cell = page.locator(`.cc-cell:has([data-card="${id}"])`);
  assert.equal(await cell.evaluate((li) => li.style.width), "", "it is left no width of its own");
  const box = await cardBox(page, id);
  assert.ok(box && box.y < 900 && box.y + box.height > 0, "its place is on screen");
}

const tall = (n: number) =>
  `root = Stack([${Array.from({ length: n }, (_, i) => `t${i}`).join(", ")}])\n` +
  Array.from({ length: n }, (_, i) => `t${i} = TextContent("Line ${i} of the card.")`).join("\n");

test("a card posted while Cards is open arrives whole: shown once its body is drawn, and never at a size it later leaves", async (t) => {
  if (skipReason) return t.skip(skipReason);
  // A project of its own, so the new card's place is on screen for shownOnce's check.
  post(
    ["--title", "Name the export", "--project", "arrival", "--task", "name"],
    'root = Stack([t])\nt = TextContent("Month and year.")',
  );
  const { page, problems, close } = await cardsTab(1440);
  await page.getByRole("button", { name: /^arrival\b/ }).click();
  await bodiesDrawn(page);
  await page.mouse.move(2, 2);
  await sampleCards(page);
  const fresh = post(
    ["--title", "Rotate the export key?", "--project", "arrival", "--task", "rotate"],
    'root = Stack([t])\nt = TextContent("Rotate it today.")',
  );
  await shownOnce(page, fresh);
  assert.deepEqual(problems, []);
  await close();
});

test("a card posted while the grid is scrolled arrives whole where its place is on screen", async (t) => {
  if (skipReason) return t.skip(skipReason);
  for (let i = 0; i < 6; i++)
    post(["--title", `Scrolled ${i}`, "--project", "zzzy", "--task", `s${i}`], tall(20));
  // By project, the new card of the last project is the last card; its row needs room for it.
  const sorted = async (page: Page) => {
    await page.getByRole("button", { name: /^Sort:/ }).click();
    await page.getByRole("menuitemradio", { name: /^Project/ }).click();
  };
  const probe = await cardsTab(1440);
  await sorted(probe.page);
  const { count, columns } = await probe.page.evaluate(() => ({
    count: document.querySelectorAll(".cc-cell").length,
    columns: getComputedStyle(
      document.querySelector(".cards-grid") as Element,
    ).gridTemplateColumns.split(" ").length,
  }));
  await probe.close();
  if (count % columns === 0)
    post(["--title", "Scrolled filler", "--project", "zzzy", "--task", "fill"], tall(20));
  const { page, problems, close } = await cardsTab(1440);
  await sorted(page);
  await bodiesDrawn(page);
  // The grid's top is out of the window; the new card's place is not.
  await page.evaluate(() => document.getElementById("content")?.scrollTo(0, 1e6));
  await page.mouse.move(2, 2);
  await bodiesDrawn(page);
  const top = await page.locator(".cards-grid").first().boundingBox();
  assert.ok(top && top.y < 0, "the grid's top is scrolled out of the window");
  await sampleCards(page);
  const fresh = post(
    ["--title", "Rotate it", "--project", "zzzz", "--task", "late"],
    'root = Stack([t])\nt = TextContent("Rotate it today.")',
  );
  await shownOnce(page, fresh);
  assert.deepEqual(problems, []);
  await close();
});

test("a card that has arrived stays shown when the sort puts it in another section", async (t) => {
  if (skipReason) return t.skip(skipReason);
  post(
    ["--title", "Name the export", "--project", "resorted", "--task", "name"],
    'root = Stack([t])\nt = TextContent("Month and year.")',
  );
  const { page, problems, close } = await cardsTab(1440);
  await page.getByRole("button", { name: /^resorted\b/ }).click();
  await bodiesDrawn(page);
  const fresh = post(
    ["--title", "Rotate the export key?", "--project", "resorted", "--task", "rotate"],
    'root = Stack([t])\nt = TextContent("Rotate it today.")',
  );
  await page.locator(`.cc-cell:not(.arriving) [data-card="${fresh}"]`).waitFor({ timeout: 6000 });
  await page.getByRole("button", { name: /^Sort:/ }).click();
  await page.getByRole("menuitemradio", { name: /^Project/ }).click();
  await page.locator(`[data-card="${fresh}"]`).waitFor();
  assert.equal(
    await page.locator(".cc-cell.arriving").count(),
    0,
    "it does not arrive a second time",
  );
  assert.deepEqual(problems, []);
  await close();
});

test("a card posted while the owner looks at another arrives whole once they look away", async (t) => {
  if (skipReason) return t.skip(skipReason);
  post(
    ["--title", "Name the export", "--project", "held", "--task", "name"],
    'root = Stack([t])\nt = TextContent("Month and year.")',
  );
  const { page, problems, close } = await cardsTab(1440);
  await page.getByRole("button", { name: /^held\b/ }).click();
  await bodiesDrawn(page);
  await page.locator("[data-card] .cc-open").first().hover();
  const fresh = post(
    ["--title", "Rotate the export key?", "--project", "held", "--task", "rotate"],
    'root = Stack([t])\nt = TextContent("Rotate it today.")',
  );
  // The card waits while the pointer rests on another; nothing of it is drawn.
  await page.waitForTimeout(2000);
  assert.equal(await page.locator(`[data-card="${fresh}"]`).count(), 0, "held back");
  await sampleCards(page);
  await page.mouse.move(2, 2);
  await shownOnce(page, fresh);
  assert.deepEqual(problems, []);
  await close();
});

test("a card whose wait began while the tab was shown stops waiting when the tab is hidden", async (t) => {
  if (skipReason) return t.skip(skipReason);
  post(
    ["--title", "Name the export", "--project", "shownthenhid", "--task", "name"],
    'root = Stack([t])\nt = TextContent("Month and year.")',
  );
  const { page, problems, close } = await cardsTab(1440);
  await page.getByRole("button", { name: /^shownthenhid\b/ }).click();
  await bodiesDrawn(page);
  const visibility = (value: "hidden" | "visible") =>
    page.evaluate((v) => {
      Object.defineProperty(document, "visibilityState", { value: v, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, value);
  await page.route("**/hub/card/**", (route) => route.abort());
  const fresh = post(
    ["--title", "Rotate the export key?", "--project", "shownthenhid", "--task", "rotate"],
    'root = Stack([t])\nt = TextContent("Rotate it today.")',
  );
  await page.locator(".cc-cell.arriving").waitFor();
  await visibility("hidden");
  // Longer than the arrival's own wait, so only the tab being hidden can be what holds the card.
  await page.waitForTimeout(5000);
  assert.equal(await page.locator(".cc-cell.arriving").count(), 1, "still waiting while hidden");
  await visibility("visible");
  await page.locator(`.cc-cell:not(.arriving) [data-card="${fresh}"]`).waitFor({ timeout: 8000 });
  assert.deepEqual(
    problems.filter((p) => !/Failed to load resource/.test(p)),
    [],
  );
  await close();
});

test("a card posted while the tab is hidden waits for the tab to be shown before it takes its place", async (t) => {
  if (skipReason) return t.skip(skipReason);
  post(
    ["--title", "Name the export", "--project", "hiddenarr", "--task", "name"],
    'root = Stack([t])\nt = TextContent("Month and year.")',
  );
  const { page, problems, close } = await cardsTab(1440);
  await page.getByRole("button", { name: /^hiddenarr\b/ }).click();
  await bodiesDrawn(page);
  const visibility = (value: "hidden" | "visible") =>
    page.evaluate((v) => {
      Object.defineProperty(document, "visibilityState", { value: v, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, value);
  await visibility("hidden");
  // A hidden tab runs no frame; this stands in for that by letting no card page load.
  await page.route("**/hub/card/**", (route) => route.abort());
  const fresh = post(
    ["--title", "Rotate the export key?", "--project", "hiddenarr", "--task", "rotate"],
    'root = Stack([t])\nt = TextContent("Rotate it today.")',
  );
  await page.locator(".cc-cell.arriving").waitFor();
  // Longer than the arrival's own wait, so only the tab being hidden can be what holds the card.
  await page.waitForTimeout(5000);
  assert.equal(await page.locator(".cc-cell.arriving").count(), 1, "still waiting while hidden");
  await visibility("visible");
  await page.locator(`.cc-cell:not(.arriving) [data-card="${fresh}"]`).waitFor({ timeout: 8000 });
  assert.deepEqual(
    problems.filter((p) => !/Failed to load resource/.test(p)),
    [],
  );
  await close();
});

/** The brightest channel (0 to 255) of any pixel painted inside a card body's frame, its rounded corners left out. */
async function brightest(page: Page, frame: Locator): Promise<number> {
  await frame.scrollIntoViewIfNeeded();
  // Its page is parsed and has had two animation frames to paint in.
  const inner = await (await frame.elementHandle())?.contentFrame();
  assert.ok(inner, "the body has a frame");
  await inner.waitForLoadState("load");
  await inner.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  const box = await frame.boundingBox();
  assert.ok(box && box.width > 40 && box.height > 40, "the body is on screen");
  const png = await page.screenshot({
    clip: { x: box.x + 16, y: box.y + 16, width: box.width - 32, height: box.height - 32 },
  });
  return page.evaluate(async (bytes) => {
    const blob = await (await fetch(`data:image/png;base64,${bytes}`)).blob();
    const image = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(image.width, image.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d canvas");
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, image.width, image.height);
    return data.reduce((most, v, i) => (i % 4 === 3 ? most : Math.max(most, v)), 0);
  }, png.toString("base64"));
}

// Asked for by the owner: a card does not flash as it appears. A body's frame can be painted white in the dark theme
// from when its page is parsed until its runtime names a colour scheme.
test("in the dark theme a card's body is dark before its runtime starts: in the grid, on arrival and opened", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const body = 'root = Stack([t])\nt = TextContent("Month and year.")';
  const first = post(["--title", "Name the export", "--project", "unlit", "--task", "a"], body);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: "dark",
  });
  // An empty runtime keeps every body at the moment before it starts.
  await context.route("**/__austere/austere.js*", (route) =>
    route.fulfill({ contentType: "text/javascript", body: "" }),
  );
  const page = await context.newPage();
  const { data } = await call<{ code: string }>("POST", "/api/login", {});
  await page.goto(`http://127.0.0.1:${port}/?view=inbox&login=${data.code}`);
  await page.getByRole("button", { name: /^unlit\b/ }).click();
  const inGrid = (id: string) => page.locator(`.cc-cell:not(.arriving) [data-card="${id}"] iframe`);
  const dark = async (frame: Locator, which: string) => {
    const most = await brightest(page, frame);
    // The dark theme's surfaces are all under 64; white is 255.
    assert.ok(most < 64, `${which}: the brightest pixel in its body is ${most}`);
  };
  await dark(inGrid(first), "a card of the first load");
  const fresh = post(["--title", "Rotate it", "--project", "unlit", "--task", "b"], body);
  await inGrid(fresh).waitFor({ timeout: 8000 });
  await dark(inGrid(fresh), "a card that arrived");
  await page.locator(`[data-card="${first}"] .cc-open`).click();
  await dark(page.locator(".cf-body iframe"), "the opened card");
  await context.close();
});
