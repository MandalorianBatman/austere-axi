// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): firstmate cards whose crewmates wrote their
// own bodies, one per kind, with the austere-cards skill's examples. Each worker's post is its task's one card, the
// server's reconciles keep the bodies, and the grid and each focused card draw them with no page problems. Set
// WORKER_SHOTS to a folder to keep screenshots (the grid and each kind's focused card, 1440 and 390 wide, light and
// dark).
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Frame, Page } from "playwright-core";
import type { CardsResponse, HubCard } from "../../src/shared/hub-api.ts";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { ownerHeaders } from "../owner.ts";
import { freePort } from "../port.ts";
import { waitForHealth } from "../health.ts";

const POSIX = process.platform === "win32" ? "firstmate's scripts are POSIX shell" : undefined;
const STATE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-worker-cards-")));
const HOME = path.join(STATE, "fm");
const CLI = path.resolve("src/cli/main.ts");
let port: number;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined = POSIX;
let env: NodeJS.ProcessEnv;

/** The skill's example bodies, in its order: decision, plan, merge, stuck. */
const SKILL = [
  ...fs
    .readFileSync(path.join("skills", "austere-cards", "SKILL.md"), "utf8")
    .matchAll(/```\n(root = [\s\S]*?)```/g),
].map((m) => m[1]);

const NOTE = `root = Stack([facts])
facts = CheckedFacts(["Login works with an expired session.", "The fix shipped in PR 7."], "Signed in on a session from last week.\\n\\nRan the login tests: 38 pass.", ["The remember-me box is unchanged."])
`;

/** Each kind's task in the fixture home, what its crewmate posts, and the kind the card shows. */
const WORKERS: { task: string; kind: string; args: string[]; body: string }[] = [
  {
    task: "pick-db",
    kind: "decision",
    args: ["--title", "Postgres or SQLite for orders?", "--action", "Go with it"],
    body: SKILL[0],
  },
  {
    task: "auth-api",
    kind: "plan",
    args: [
      "--kind",
      "plan",
      "--title",
      "Plan: the token endpoint",
      "--action",
      "Approve",
      "--action",
      "Change it",
    ],
    body: SKILL[1],
  },
  {
    task: "export-csv",
    kind: "merge",
    args: [
      "--kind",
      "merge",
      "--title",
      "Ready: Export CSV",
      "--url",
      "https://github.com/acme/ledger/pull/31",
      // The example's Before and After pictures.
      ...["before.png", "after.png"].flatMap((name) => ["--picture", path.join(STATE, name)]),
    ],
    body: SKILL[2],
  },
  {
    task: "flaky-ci",
    kind: "attention",
    args: ["--title", "Stuck: rebase conflict in calendar.ts"],
    body: SKILL[3],
  },
  { task: "fix-login", kind: "note", args: ["--title", "Login fix checked"], body: NOTE },
];

function cli(args: string[], input = "", extra: NodeJS.ProcessEnv = {}): string {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    env: { ...env, ...extra },
    input,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout;
}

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

async function byTask(): Promise<Map<string, HubCard>> {
  const { groups } = await call<CardsResponse>("GET", "/hub/api/cards");
  return new Map(groups.flatMap((g) => g.cards).map((c) => [c.task_key ?? c.id, c]));
}

before(async () => {
  if (skipReason) return;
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
    CLAUDE_CONFIG_DIR: path.join(STATE, "claude"),
  };
  delete env.FM_HOME;
  fs.cpSync(path.join("test", "fixtures", "firstmate", "home"), HOME, { recursive: true });
  // A task with its PR ready, for the merge card.
  const ts = Math.floor(Date.now() / 1000);
  fs.appendFileSync(
    path.join(HOME, "state", "fleet-ledger.jsonl"),
    `${JSON.stringify({ v: 1, ts, event: "task.dispatched", task: "export-csv", kind: "ship", project: "ledger" })}\n${JSON.stringify({ v: 1, ts, event: "task.pr_ready", task: "export-csv", pr: "https://github.com/acme/ledger/pull/31" })}\n`,
  );
  cli(["card", "firstmate", HOME]);
  for (const name of ["before.png", "after.png"])
    fs.copyFileSync(path.join("docs", "social-preview.png"), path.join(STATE, name));
  // Each crewmate posts from its own pane: FM_HOME and FM_TASK_ID set, as firstmate sets them.
  for (const w of WORKERS)
    cli(["card", "post", "--task", w.task, ...w.args, "--body", "-"], w.body, {
      FM_HOME: HOME,
      FM_TASK_ID: w.task,
    });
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

test("each crewmate's post is its task's one card, of its kind, and the server's reconciles keep the bodies", async (t) => {
  if (skipReason) return t.skip(skipReason);
  // The server reads the home on its own (ledger and snapshot) before this looks.
  cli(["card", "sync"]);
  const cards = await byTask();
  for (const w of WORKERS) {
    const c = cards.get(w.task);
    assert.ok(c, w.task);
    assert.equal(c.source, "firstmate", w.task);
    assert.equal(c.kind, w.kind, w.task);
    assert.equal(c.body_default, false, `${w.task} shows its crewmate's body`);
    assert.equal(c.body, w.body.trim(), w.task);
  }
  assert.equal(
    [...cards.values()].filter((c) => c.source !== "firstmate").length,
    0,
    "no second card",
  );
});

/** A tab on the Cards view, signed in as the owner. */
async function cardsTab(
  width: number,
  scheme: "light" | "dark",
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
  const { code } = await call<{ code: string }>("POST", "/api/login", {});
  await page.goto(`http://127.0.0.1:${port}/?view=inbox&login=${code}`);
  await page.locator(".cards-grid").first().waitFor();
  return { page, problems, close: () => context.close() };
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.WORKER_SHOTS;
  if (!dir) return;
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== "running"),
  );
  // A frame that has just grown can paint a beat later than its size.
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
}

/** Waits until each grid frame in view has its height (96px is the height it starts at). */
async function framesInViewSized(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    // The browser does not render a frame scrolled out of the view, so such a frame says no height. On a wide
    // screen the view is #content, which ends short of the window's bottom edge.
    const view = document.getElementById("content")!.getBoundingClientRect();
    const top = Math.max(0, view.top);
    const bottom = Math.min(innerHeight, view.bottom);
    return [...document.querySelectorAll<HTMLIFrameElement>(".cc-body iframe")]
      .filter((f) => {
        const r = f.getBoundingClientRect();
        return r.bottom > top && r.top < bottom;
      })
      .every((f) => f.style.height !== "96px");
  });
}

/** Opens a card over the grid. Resolves to its body's frame once the pointer reaches it. */
async function openCard(page: Page, id: string): Promise<Frame> {
  await page.locator(`[data-card="${id}"] .cc-open`).click();
  const iframe = (await page.locator(".card-focus iframe").elementHandle())!;
  const body = (await iframe.contentFrame())!;
  // The sandboxed frame has a process of its own. For a moment after it draws, Chrome still gives a mouse move over it
  // to the page around it, and hover() succeeds all the same: nothing in the frame is hovered until the pointer moves
  // again. A person's pointer keeps moving; this one moves until the frame has it.
  const { x, y } = (await iframe.boundingBox())!;
  const limit = Date.now() + 30_000;
  for (let step = 0; ; step ^= 1) {
    await page.mouse.move(x + 2 + step, y + 2);
    if (await body.evaluate(() => document.documentElement.matches(":hover"))) return body;
    assert.ok(Date.now() < limit, "the pointer never reached the card's body");
  }
}

test("the grid and each kind's focused card draw the crewmate's body, light and dark, wide and phone", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const cards = await byTask();
  for (const width of [1440, 390])
    for (const scheme of ["light", "dark"] as const) {
      const { page, problems, close } = await cardsTab(width, scheme);
      // Every body on screen has said how tall it is.
      await page.mouse.move(0, 0);
      await framesInViewSized(page);
      await shot(page, `grid-${width}-${scheme}`);
      // The rest of the grid: the view scrolls in #content on a wide screen, the document on a phone.
      await page.evaluate(() => {
        document.getElementById("content")?.scrollTo(0, 1e6);
        window.scrollTo(0, 1e6);
      });
      await framesInViewSized(page);
      await shot(page, `grid-${width}-${scheme}-end`);
      for (const w of WORKERS) {
        const id = cards.get(w.task)!.id;
        await page.locator(`[data-card="${id}"] .cc-open`).click();
        const dialog = page.getByRole("dialog");
        await dialog.locator(".cf-title").waitFor();
        await dialog.locator('.cf-body iframe:not([style*="height: 160px"])').waitFor();
        await shot(page, `focus-${w.kind}-${width}-${scheme}`);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
      }
      assert.deepEqual(problems, []);
      await close();
    }
});

test("the merge card's risk radar: large with a note per dot when focused, its small mark in the grid and on a phone", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const id = (await byTask()).get("export-csv")!.id;
  const wide = await cardsTab(1440, "light");
  const inGrid = wide.page.frameLocator(`[data-card="${id}"] .cc-body iframe`);
  await inGrid.locator(".austere-risk-mark").waitFor();
  assert.equal(await inGrid.locator(".austere-risk-chart").count(), 0);
  const body = await openCard(wide.page, id);
  const chart = body.locator(".austere-risk-chart");
  await chart.waitFor();
  const box = (await chart.boundingBox())!;
  assert.equal(Math.round(box.width), 128);
  assert.equal(await chart.getByRole("img", { name: /: (low|medium|high)$/ }).count(), 7);
  // Hover one dot, then reach the next by keyboard: each shows its own note, and only that one.
  const notes = body.getByRole("tooltip");
  await chart.getByRole("img", { name: "Sensitivity: medium" }).hover();
  assert.deepEqual(await notes.filter({ visible: true }).allTextContents(), [
    "Sensitivitymediumthe file holds your spending",
  ]);
  // The pointer rests on the card's text: a sandboxed frame keeps its hover when the pointer leaves it.
  await body.getByText("The Spending page has an Export CSV button.").hover();
  await chart.getByRole("img", { name: "Undo: low" }).focus();
  // The note follows the focus by a message from the frame's page: read it once it has changed.
  await notes.filter({ hasText: "reverting removes the button" }).waitFor();
  assert.deepEqual(await notes.filter({ visible: true }).allTextContents(), [
    "Undolowreverting removes the button",
  ]);
  // Esc lets the note go and leaves the card open.
  await wide.page.keyboard.press("Escape");
  await notes.filter({ visible: true }).waitFor({ state: "hidden" });
  assert.equal(await wide.page.getByRole("dialog").isVisible(), true);
  assert.deepEqual(wide.problems, []);
  await wide.close();
  const phone = await cardsTab(390, "light");
  await phone.page.locator(`[data-card="${id}"] .cc-open`).click();
  const small = phone.page.frameLocator(".card-focus iframe");
  await small.locator(".austere-risk-mark").waitFor();
  assert.equal(await small.locator(".austere-risk-chart").count(), 0);
  assert.deepEqual(phone.problems, []);
  await phone.close();
});

test("two radars in a Stack never cover each other, and a radar at the left edge opens its note to the right", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const example = /RiskRadar\(.*\)/.exec(SKILL[2])![0];
  const body = `root = Stack([row, first, second])\nrow = Stack([left, says], "row")\nleft = ${example}\nsays = TextContent("Option one")\nfirst = ${example}\nsecond = ${example}\n`;
  cli(["card", "post", "--title", "Compare two options", "--body", "-"], body);
  const id = [...(await byTask()).values()].find((c) => c.title === "Compare two options")!.id;
  const { page, problems, close } = await cardsTab(1440, "light");
  const frame = await openCard(page, id);
  const charts = frame.locator(".austere-risk-chart");
  await charts.nth(2).waitFor();
  const [left, one, two] = await Promise.all(
    [0, 1, 2].map(async (i) => (await charts.nth(i).boundingBox())!),
  );
  assert.ok(
    two.y >= one.y + one.height,
    `second radar at ${two.y}, first ends ${one.y + one.height}`,
  );
  await charts.nth(0).getByRole("img", { name: "Sensitivity: medium" }).hover();
  const note = (await frame.getByRole("tooltip").filter({ visible: true }).boundingBox())!;
  assert.ok(note.x >= left.x + left.width, `note at ${note.x}, radar ends ${left.x + left.width}`);
  assert.deepEqual(problems, []);
  await close();
});
