// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): the hub's Cards view on a seeded card set,
// the firstmate fixture plus cards posted with component bodies. The groups as headers with counts, bodies drawn by the
// runtime and sized to fit, a card being looked at holds still while new cards arrive, opening marks seen, Done puts a
// card away, the manual order survives a reload, and a phone gets one column. Set CARDS_SHOTS to a folder to keep
// screenshots (1440x900 and 390 wide, light and dark).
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
  await page.goto(`http://127.0.0.1:${port}/?view=cards&login=${data.code}`);
  await page.locator(".cards-grid").first().waitFor();
  return { page, problems, close: () => context.close() };
}

/** Every card's frame on screen has said how tall its page is (one off screen loads when scrolled to). */
async function bodiesDrawn(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    [...document.querySelectorAll<HTMLIFrameElement>(".cc-body iframe")]
      .filter(
        (f) => f.getBoundingClientRect().top < innerHeight && f.getBoundingClientRect().bottom > 0,
      )
      .every((f) => f.style.height !== "96px"),
  );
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
    AUSTERE_AXI_LINK_HOST: "127.0.0.1",
    AUSTERE_AXI_CLOUD_URL: "http://127.0.0.1:9",
    AUSTERE_AXI_NO_OPEN: "1",
    AUSTERE_AXI_CARD_POLL_MS: "100",
    OPENUI_TELEMETRY_DISABLED: "1",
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
  // Needs you in full colour; a seen note is dimmed.
  assert.match(
    (await page.locator(`[data-card="${ids.wording}"]`).getAttribute("class")) ?? "",
    /\bneeds\b/,
  );
  assert.match(
    (await page.locator(`[data-card="${ids.plain}"]`).getAttribute("class")) ?? "",
    /\bidle\b/,
  );
  // The Tasks panel lists what waits on the owner.
  assert.ok(await page.locator(".cards-panel .trow", { hasText: "Rename the help text" }).count());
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
  const card = page.locator(`[data-card="${ids.wording}"]`);
  assert.equal(await card.locator(".cc-dot").count(), 1, "unread");
  await card.locator(".cc-open").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Rename the help text for adding a book?").waitFor();
  await dialog.frameLocator("iframe").getByText("shelf --help").waitFor();
  await dialog.getByRole("button", { name: "Done" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.mouse.move(2, 2);
  await page
    .locator(".cards-group", { has: page.locator("h2", { hasText: "Quiet" }) })
    .locator(`[data-card="${ids.wording}"]`)
    .waitFor();
  const after = (await cards()).groups.flatMap((g) => g.cards).find((c) => c.id === ids.wording);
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

test("a phone: one column, the panels folded under the grid", async (t) => {
  if (skipReason) return t.skip(skipReason);
  for (const scheme of ["dark", "light"] as const) {
    const { page, problems, close } = await cardsTab(390, scheme);
    const xs = await page
      .locator(".cc")
      .evaluateAll((els) => [...new Set(els.map((e) => Math.round(e.getBoundingClientRect().x)))]);
    assert.equal(xs.length, 1, "one column");
    assert.equal(await page.locator(".cards-rail details[open]").count(), 0, "panels folded");
    for (const h of await page
      .locator(".cards-panel")
      .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height)))
      assert.ok(h < 60, `a folded panel is one row (${h}px)`);
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(width <= 390, `no sideways scroll (${width})`);
    await shot(page, `cards-390-${scheme}`);
    assert.deepEqual(problems, []);
    await close();
  }
});
