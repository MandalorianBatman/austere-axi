// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): cards from no-mistakes (the recorded
// state.sqlite) and GitHub (the recorded `gh api graphql` answer, from a fake `gh` first on PATH: no network). One card
// per PR, the grid and the focused cards draw with no page problems, and Merge on a GitHub merge card runs
// `gh pr merge` through the server. Set PR_SHOTS to a folder to keep screenshots (the grid and a focused card from
// each source, 1440 and 390 wide, light and dark).
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import type { GhPulls } from "../../src/cli/github.ts";
import type { CardsResponse, HubCard } from "../../src/shared/hub-api.ts";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { ownerHeaders } from "../owner.ts";
import { freePort } from "../port.ts";
import { waitForHealth } from "../health.ts";

const POSIX = process.platform === "win32" ? "a shell script stands in for gh" : undefined;
const STATE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-pr-cards-")));
const NM = path.join(STATE, "nm");
const BIN = path.join(STATE, "bin");
const GH_CALLS = path.join(STATE, "gh-calls");
const CLI = path.resolve("src/cli/main.ts");
const FIX = path.resolve("test", "fixtures");
let port: number;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined = POSIX;
let env: NodeJS.ProcessEnv;

function cli(args: string[]): string {
  const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: "utf8" });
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

async function cards(): Promise<HubCard[]> {
  const { groups } = await call<CardsResponse>("GET", "/hub/api/cards");
  return groups.flatMap((g) => g.cards);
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
  // The recorded no-mistakes runs, moved to today.
  fs.mkdirSync(NM);
  const nm = new DatabaseSync(path.join(NM, "state.sqlite"));
  nm.exec(fs.readFileSync(path.join(FIX, "no-mistakes", "state.sql"), "utf8"));
  const shift = Math.floor(Date.now() / 1000) - (1765800000 + 3600);
  nm.prepare(
    "UPDATE runs SET created_at = created_at + ?, updated_at = updated_at + ?, awaiting_agent_since = awaiting_agent_since + ?",
  ).run(shift, shift, shift);
  nm.close();
  fs.mkdirSync(BIN);
  // A read of one PR (an agent's card names it) answers with the recorded #14.
  const pulls = path.join(FIX, "github", "pulls.json");
  const recorded = JSON.parse(fs.readFileSync(pulls, "utf8")) as GhPulls;
  const one = path.join(STATE, "one-pull.json");
  const pullRequest = recorded.data.repository!.open.nodes.find((p) => p.number === 14);
  fs.writeFileSync(one, JSON.stringify({ data: { repository: { pullRequest } } }));
  fs.writeFileSync(
    path.join(BIN, "gh"),
    `#!/bin/sh\ncase "$*" in\n  api*number=*) cat ${JSON.stringify(one)} ;;\n  api*) cat ${JSON.stringify(pulls)} ;;\n  *) echo "$@" >> ${JSON.stringify(GH_CALLS)} ;;\nesac\n`,
    { mode: 0o755 },
  );
  port = await freePort();
  env = {
    ...process.env,
    PATH: `${BIN}${path.delimiter}${process.env.PATH}`,
    NM_HOME: NM,
    AUSTERE_AXI_STATE_DIR: STATE,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_TAILSCALE: "1",
    AUSTERE_AXI_LINK_HOST: "127.0.0.1",
    AUSTERE_AXI_CLOUD_URL: "http://127.0.0.1:9",
    AUSTERE_AXI_NO_OPEN: "1",
    AUSTERE_AXI_CARD_POLL_MS: "200",
    OPENUI_TELEMETRY_DISABLED: "1",
    CLAUDE_CONFIG_DIR: path.join(STATE, "claude"),
  };
  cli(["card", "no-mistakes"]);
  cli(["card", "github", "acme/shop"]);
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

test("one card per PR across no-mistakes and GitHub", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const all = await cards();
  const on12 = all.filter((c) => c.url === "https://github.com/acme/shop/pull/12");
  assert.equal(on12.length, 1);
  assert.equal(on12[0].source, "github");
  assert.ok(all.some((c) => c.source === "no-mistakes" && c.title === "fix-login: Tests failed"));
});

test("every card that names a PR has its status line, an agent's included", async (t) => {
  if (skipReason) return t.skip(skipReason);
  cli([
    "card",
    "post",
    "--title",
    "Upload retry ready",
    "--url",
    "https://github.com/acme/other/pull/3",
  ]);
  const { page, problems, close } = await cardsTab(1440, "light");
  const line = async (title: string) => {
    const c = (await cards()).find((x) => x.title === title)!;
    return page.locator(`[data-card="${c.id}"] .pr-line`);
  };
  const failing = "Checks failed: test (node 22)";
  const agent = await line("Upload retry ready");
  // The server reads it on its next pass, and the open tab follows the pulse.
  await agent.getByText(failing).waitFor();
  assert.equal(
    await agent.getByRole("link").getAttribute("href"),
    "https://github.com/acme/other/pull/3",
  );
  const ready = await line("Ready to merge: #12 Export spending as CSV");
  assert.deepEqual(await ready.locator(":scope > *").allTextContents(), [
    "Checks passed",
    "Approved",
    "PR #12",
    "+214 lines added −9 lines removed",
  ]);
  const review = await line("Review: #15 Add a dark theme");
  await review.getByText("Checks running").waitFor();
  await review.getByText("Review needed").waitFor();
  // The focused card: the status line stands in for a link to the PR itself, a link deeper into it keeps its own.
  const deeper = "https://github.com/acme/other/pull/4#issuecomment-1";
  cli(["card", "post", "--title", "A comment on the upload retry", "--url", deeper]);
  // Both drawn before either is opened: the grid holds back a card that arrives while the owner is on one.
  await (await line("A comment on the upload retry")).waitFor();
  const links = async (title: string): Promise<(string | null)[]> => {
    const { id } = (await cards()).find((c) => c.title === title)!;
    await page.locator(`[data-card="${id}"] .cc-open`).click();
    const focus = page.locator(".card-focus");
    await focus.locator(".pr-line").waitFor();
    const hrefs = await focus
      .locator(".cf-standing a")
      .evaluateAll((all) => all.map((a) => a.getAttribute("href")));
    await page.keyboard.press("Escape");
    await focus.waitFor({ state: "detached" });
    return hrefs;
  };
  assert.deepEqual(await links("Upload retry ready"), []);
  assert.deepEqual(await links("A comment on the upload retry"), [deeper]);
  assert.deepEqual(problems, []);
  await close();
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
  await page.goto(`http://127.0.0.1:${port}/?view=cards&login=${code}`);
  await page.locator(".cards-grid").first().waitFor();
  return { page, problems, close: () => context.close() };
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.PR_SHOTS;
  if (!dir) return;
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== "running"),
  );
  // A frame that has just grown can paint a beat later than its size.
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
}

test("the grid and a focused card from each source draw, light and dark, wide and phone", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const all = await cards();
  const focus = {
    github: all.find((c) => c.title.startsWith("Ready to merge: #12"))!,
    "no-mistakes": all.find((c) => c.title === "fix-login: Tests failed")!,
  };
  for (const width of [1440, 390])
    for (const scheme of ["light", "dark"] as const) {
      const { page, problems, close } = await cardsTab(width, scheme);
      await page.mouse.move(0, 0);
      await page.waitForFunction(() =>
        [...document.querySelectorAll<HTMLIFrameElement>(".cc-body iframe")]
          .filter((f) => f.getBoundingClientRect().top < innerHeight)
          .every((f) => f.style.height !== "96px"),
      );
      await shot(page, `grid-${width}-${scheme}`);
      for (const [source, c] of Object.entries(focus)) {
        await page.locator(`[data-card="${c.id}"] .cc-open`).click();
        const dialog = page.getByRole("dialog");
        await dialog.locator(".cf-title").waitFor();
        await dialog.locator('.cf-body iframe:not([style*="height: 160px"])').waitFor();
        await shot(page, `focus-${source}-${width}-${scheme}`);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
      }
      assert.deepEqual(problems, []);
      await close();
    }
});

test("Merge on a GitHub merge card runs gh pr merge at the card's head, and the card goes to Sent", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, problems, close } = await cardsTab(1440, "light");
  const c = (await cards()).find((x) => x.title.startsWith("Ready to merge: #12"))!;
  await page.locator(`[data-card="${c.id}"] .cc-open`).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /Merge \(squash\)/ }).click();
  // Pressing a button moves on to the next card; K comes back to send it.
  await dialog.locator(".cf-title", { hasNotText: c.title }).waitFor();
  await page.keyboard.press("k");
  await dialog.locator(".cf-title", { hasText: c.title }).waitFor();
  await page.keyboard.press("Control+Enter");
  await dialog.getByText(/^Sent just now to GitHub: Merge \(squash\)/).waitFor();
  assert.equal(
    fs.readFileSync(GH_CALLS, "utf8"),
    `pr merge https://github.com/acme/shop/pull/12 --squash --match-head-commit 12${"f".repeat(38)}\n`,
  );
  assert.deepEqual(problems, []);
  await close();
});
