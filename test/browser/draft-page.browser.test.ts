// Opt-in browser suite (npm run test:browser; needs Chrome or CHROME_PATH).
// A page opened from its skeleton (`open --draft`): each section the root names but the program does not define yet
// is drawn as a placeholder that cannot be pointed at, annotated or edited; each patch puts one section in its place,
// the page follows the newest section until the reviewer scrolls away (and not while they are busy), a block
// being typed in survives a patch that only adds a section but not one that changes what it shows, and no render
// error reaches poll. A page on its own (no review chrome) renders as written.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Frame, Page } from "playwright-core";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { CDN_RUNTIME_URL } from "../../src/cli/artifact.ts";
import { htmlPage } from "../../scripts/lib/plugins.ts";
import { ownerHeaders } from "../owner.ts";
import { freePort } from "../port.ts";
import { waitForHealth } from "../health.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const CLI = path.join(ROOT, "src/cli/main.ts");
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-draft-state-"));
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "austere-draft-work-"));
let port: number;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined;
const env = () => ({
  ...process.env,
  AUSTERE_AXI_STATE_DIR: STATE,
  AUSTERE_AXI_PORT: String(port),
  AUSTERE_AXI_NO_TAILSCALE: "1",
  OPENUI_TELEMETRY_DISABLED: "1",
});

interface Reply {
  session: { id: string };
  code: string;
  status: string;
  items?: Record<string, unknown>[];
}

function api(route: string, body: unknown): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const r = http.request(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: route,
        headers: { "content-type": "application/json", ...ownerHeaders(STATE) },
      },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve(JSON.parse(data)));
      },
    );
    r.on("error", reject);
    r.end(JSON.stringify(body));
  });
}

before(async () => {
  for (const f of ["austere.js", "chrome/chrome.js"]) {
    if (!fs.existsSync(path.join(ROOT, "dist", f))) {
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
  server = spawn(process.execPath, [CLI, "server", "--port", String(port)], {
    env: env(),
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
  fs.rmSync(WORK, { recursive: true, force: true });
});

function patch(file: string, text: string) {
  const r = spawnSync(process.execPath, [CLI, "patch", file], {
    env: env(),
    input: `${text}\n`,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
}

const PLACEHOLDER = '.austere-node[data-oui-c="TextContent"]';

/** The names drawn as placeholders, in page order. */
const placeholders = (frame: Frame) =>
  frame.evaluate((sel) => {
    const names = [...document.querySelectorAll(sel)]
      .filter((el) => getComputedStyle(el).display === "block")
      .map((el) => el.getAttribute("data-oui-id"));
    return names;
  }, PLACEHOLDER);

async function openPage(file: string, height = 800): Promise<{ page: Page; frame: Frame }> {
  const { session } = await api("/api/open", { file });
  const context = await browser.newContext({ viewport: { width: 1280, height } });
  const page = await context.newPage();
  const { code } = await api("/api/login", {});
  await page.goto(`http://127.0.0.1:${port}/s/${session.id}?login=${code}`);
  const frame = (await (await page.waitForSelector("iframe.frame")).contentFrame()) as Frame;
  // The frame starts on a blank document, which the page's own (/s/<id>/a/...) replaces once the server answers. An
  // evaluate still running in the blank one fails ("Execution context was destroyed"); on a loaded machine the answer
  // comes after the first placeholders() call.
  await frame.waitForURL(/\/s\/[a-f0-9]{12}\/a\//, { waitUntil: "commit" });
  return { page, frame };
}

async function waitFor(frame: Frame, want: string[]) {
  let got: (string | null)[] = [];
  for (let i = 0; i < 150; i++) {
    got = await placeholders(frame);
    if (JSON.stringify(got) === JSON.stringify(want)) return;
    await frame.waitForTimeout(50);
  }
  assert.deepEqual(got, want);
}

test("a skeleton page shows a placeholder per section to come, fills in patch by patch, and none is a target", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const file = path.join(WORK, "plan.html");
  fs.writeFileSync(
    file,
    htmlPage(
      "Plan",
      `root = Stack([intro, risks, Tabs([TabItem("a", "Rollout", [rollout])]), notes])`,
      CDN_RUNTIME_URL,
    ),
  );
  const { page, frame } = await openPage(file);
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  try {
    // One placeholder per name, in the order the program names them; none shows a name.
    await waitFor(frame, ["intro", "risks", "rollout", "notes"]);
    const look = await frame.evaluate((sel) => {
      const els = [...document.querySelectorAll<HTMLElement>(sel)];
      return els.map((el) => ({
        text: el.innerText.trim(),
        height: el.getBoundingClientRect().height,
        animation: getComputedStyle(el).animationName,
        opacity: getComputedStyle(el).opacity,
        border: getComputedStyle(el).borderTopStyle,
        lines: getComputedStyle(el).backgroundImage.split("linear-gradient(").length - 1,
      }));
    }, PLACEHOLDER);
    for (const l of look) {
      // Intent (owner's review): loading lines with no box around them and no text.
      assert.equal(l.text, "");
      assert.equal(l.border, "none");
      assert.equal(l.lines, 3);
      assert.ok(l.height >= 50, `placeholder is ${l.height}px tall`);
      // Not faded as a whole: only the lines' colour changes.
      assert.equal(l.opacity, "1");
    }
    // Only the next one to be written pulses.
    assert.deepEqual(
      look.map((l) => l.animation),
      ["austere-placeholder", "none", "none", "none"],
    );

    // Annotate: pointing at a placeholder outlines nothing and a click opens no note.
    await page.click('[data-mode="annotate"]');
    const risks = frame.locator('[data-oui-id="risks"]');
    await risks.hover();
    await frame.waitForTimeout(150);
    assert.equal(await frame.locator(".austere-hover").isVisible(), false);
    await risks.click();
    await frame.waitForTimeout(150);
    assert.equal(await frame.locator(".austere-pop").isVisible(), false);
    // Edit: its text cannot be changed.
    await page.click('[data-mode="edit"]');
    await risks.click();
    await frame.waitForTimeout(150);
    assert.equal(await frame.locator("[contenteditable]").count(), 0);
    await page.click('.modebar [data-state="on"]');

    // Each patch replaces one placeholder; the rest stay.
    patch(
      file,
      `intro = Card([CardHeader("Intro"), introText])\nintroText = TextContent("Why this plan")`,
    );
    await frame.locator('[data-oui-id="intro"][data-oui-c="Card"]').waitFor();
    await waitFor(frame, ["risks", "rollout", "notes"]);
    assert.equal(
      await frame
        .locator('[data-oui-id="risks"]')
        .evaluate((el) => getComputedStyle(el).animationName),
      "austere-placeholder",
      "the next one pulses now",
    );
    // A written section is a target as usual.
    await page.click('[data-mode="annotate"]');
    await frame.locator('[data-oui-id="introText"] p').hover();
    await frame.locator(".austere-hover").waitFor({ state: "visible" });
    await page.click('.modebar [data-state="on"]');

    patch(file, `risks = Callout("warning", "Risk", "Data loss")`);
    await frame.locator('[data-oui-id="risks"][data-oui-c="Callout"]').waitFor();
    await waitFor(frame, ["rollout", "notes"]);
    patch(file, `rollout = TextContent("Ship on Monday")`);
    await frame.getByText("Ship on Monday").waitFor();
    await waitFor(frame, ["notes"]);
    patch(file, `notes = TextContent("Done")`);
    await frame.getByText("Done", { exact: true }).waitFor();
    await waitFor(frame, []);
    assert.equal(await frame.locator(PLACEHOLDER).filter({ hasNotText: /\S/ }).count(), 0);

    // No render error reached the agent during the fill.
    const res = await api("/api/poll", { file, timeoutMs: 1500 });
    assert.equal(res.status, "timeout", JSON.stringify(res));
    assert.deepEqual(problems, []);
  } finally {
    await page.context().close();
  }
});

test("the page follows each new section until the reviewer scrolls away; a block being typed in survives", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const file = path.join(WORK, "long.html");
  fs.writeFileSync(
    file,
    htmlPage("Long", `root = Stack([one, two, three, four])`, CDN_RUNTIME_URL),
  );
  const { page, frame } = await openPage(file, 700);
  const tall = (name: string) =>
    `${name} = Stack([${Array.from({ length: 30 }, (_, i) => `TextContent("${name} line ${i + 1}")`).join(", ")}])`;
  const scrollY = () => frame.evaluate(() => window.scrollY);
  try {
    await waitFor(frame, ["one", "two", "three", "four"]);
    patch(file, tall("one"));
    await frame.getByText("one line 30").waitFor();
    // `two` lands below the fold: the page brings it into view.
    patch(file, tall("two"));
    await frame.getByText("two line 1", { exact: true }).waitFor();
    await frame.waitForFunction(() => {
      const r = document.evaluate(
        "//p[text()='two line 1']",
        document,
        null,
        XPathResult.FIRST_ORDERED_NODE_TYPE,
      ).singleNodeValue as Element | null;
      const box = r?.getBoundingClientRect();
      return !!box && box.top >= 0 && box.top < window.innerHeight;
    });

    // The reviewer scrolls back to the top by hand: the next section does not pull the page down.
    await page.mouse.move(640, 300);
    for (let i = 0; i < 20 && (await scrollY()) > 0; i++) {
      await page.mouse.wheel(0, -2000);
      await frame.waitForTimeout(100);
    }
    assert.equal(await scrollY(), 0);
    await frame.waitForTimeout(300);

    // A block being typed in stays open across a patch to another section.
    await page.click('[data-mode="edit"]');
    await frame.getByText("one line 2", { exact: true }).click();
    await frame.locator("[contenteditable]").waitFor();
    await page.keyboard.type(" and more");
    patch(file, tall("three"));
    await frame.getByText("three line 1", { exact: true }).waitFor();
    await frame.waitForTimeout(800);
    assert.equal(await scrollY(), 0, "follow is off after a scroll by hand");
    assert.equal(
      await frame.locator("[contenteditable]").innerText(),
      "one line 2 and more",
      "the block being typed in is still open",
    );
    await page.keyboard.press("Escape");
    await page.click('.modebar [data-state="on"]');
  } finally {
    await page.context().close();
  }
});

test("the page does not follow while the reviewer has text selected", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const file = path.join(WORK, "busy.html");
  fs.writeFileSync(file, htmlPage("Busy", `root = Stack([one, two, three])`, CDN_RUNTIME_URL));
  const { page, frame } = await openPage(file, 700);
  const tall = (name: string) =>
    `${name} = Stack([${Array.from({ length: 30 }, (_, i) => `TextContent("${name} line ${i + 1}")`).join(", ")}])`;
  const scrollY = () => frame.evaluate(() => window.scrollY);
  try {
    await waitFor(frame, ["one", "two", "three"]);
    patch(file, tall("one"));
    await frame.getByText("one line 30").waitFor();
    await frame.waitForTimeout(800);
    const y = await scrollY();
    // Text selected: `two` lands below the fold and the page stays put.
    await frame.evaluate(() => {
      const p = [...document.querySelectorAll("p")].find((el) => el.textContent === "one line 1");
      if (p) window.getSelection()?.selectAllChildren(p);
    });
    patch(file, tall("two"));
    await frame.getByText("two line 1", { exact: true }).waitFor();
    await frame.waitForTimeout(800);
    assert.equal(await scrollY(), y, "no follow while text is selected");
    // Selection gone: following goes on with the next section.
    await frame.evaluate(() => window.getSelection()?.removeAllRanges());
    patch(file, tall("three"));
    await frame.getByText("three line 1", { exact: true }).waitFor();
    await frame.waitForFunction((from) => window.scrollY > from + 500, y);
  } finally {
    await page.context().close();
  }
});

test("a block being typed in stays when a section lands, and ends when the data it shows changes", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const file = path.join(WORK, "typing.html");
  fs.writeFileSync(
    file,
    htmlPage(
      "Typing",
      [
        `root = Stack([plan, later])`,
        `names = ["PAGES", "DB", "PAGE"]`,
        `plan = Table([Col("Binding", names), Col("Kind", ["R2", "D1", "Durable Object"])])`,
      ].join("\n"),
      CDN_RUNTIME_URL,
    ),
  );
  const { page, frame } = await openPage(file);
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  frame.page().on("console", (m) => {
    if (m.type() === "error") problems.push(`console: ${m.text()}`);
  });
  const cell = '[data-oui-id="plan"] tbody tr:nth-child(2) td:nth-child(1)';
  const editing = frame.locator("[contenteditable]");
  try {
    await waitFor(frame, ["later"]);
    await page.click('[data-mode="edit"]');
    await frame.locator(cell).click();
    await editing.waitFor();
    await page.keyboard.type(" more");

    // A new section in a placeholder's place changes no block on the page: typing goes on.
    patch(file, `later = TextContent("Later")`);
    await frame.getByText("Later", { exact: true }).waitFor();
    await waitFor(frame, []);
    await frame.waitForTimeout(300);
    assert.equal(await editing.innerText(), "DB more", "the block being typed in is still open");

    // The data the cell shows changes (a statement outside the cell's own path): the edit ends, as on any other
    // update, and the page shows the agent's text.
    patch(file, `names = ["PAGES", "DATABASE", "PAGE"]`);
    await frame.waitForFunction(
      (sel) => document.querySelector(sel)?.textContent === "DATABASE",
      cell,
      { timeout: 15_000 },
    );
    await frame.waitForTimeout(300);
    assert.equal(await editing.count(), 0, "the edit ended");
    assert.equal(await frame.locator(cell).innerText(), "DATABASE");
    assert.deepEqual(problems, []);
    await page.click('.modebar [data-state="on"]');
  } finally {
    await page.context().close();
  }
});

test("a pending name in a scalar or data prop gets no placeholder; one in a Stack does", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const file = path.join(WORK, "misfit.html");
  fs.writeFileSync(
    file,
    htmlPage(
      "Misfit",
      [
        `root = Stack([intro, table, later])`,
        `intro = Card([CardHeader("Intro", subtitle), TagBlock(["ready", tag])])`,
        `table = Table([Col("A", ["x", cell]), Col("B", ["y", "z"])])`,
      ].join("\n"),
      CDN_RUNTIME_URL,
    ),
  );
  const { page, frame } = await openPage(file);
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  try {
    await frame.getByText("Intro", { exact: true }).waitFor();
    await waitFor(frame, ["later"]);
    assert.equal(await frame.locator(PLACEHOLDER).filter({ hasNotText: /\S/ }).count(), 1);
    assert.equal(
      await frame
        .locator('[data-oui-id="subtitle"], [data-oui-id="tag"], [data-oui-id="cell"]')
        .count(),
      0,
    );

    const res = await api("/api/poll", { file, timeoutMs: 1500 });
    assert.equal(res.status, "timeout", JSON.stringify(res));
    assert.deepEqual(problems, []);
  } finally {
    await page.context().close();
  }
});

// Intent (owner's review): a pending section keeps its loading lines, wherever the root puts it.
test("loading lines have a width in a row and in an aligned column", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const file = path.join(WORK, "layouts.html");
  fs.writeFileSync(
    file,
    htmlPage(
      "Layouts",
      [
        `root = Stack([row, column])`,
        `row = Stack([left, right], "row")`,
        `column = Stack([centred], "column", "m", "center")`,
      ].join("\n"),
      CDN_RUNTIME_URL,
    ),
  );
  const { page, frame } = await openPage(file);
  try {
    await waitFor(frame, ["left", "right", "centred"]);
    const widths = await frame
      .locator(PLACEHOLDER)
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
    assert.ok(
      widths.every((w) => w >= 120),
      `widths ${widths.join(", ")}`,
    );
  } finally {
    await page.context().close();
  }
});

test("a page on its own draws no placeholders", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await browser.newPage();
  try {
    await page.setContent(
      `<!doctype html><html><head><title>Alone</title></head><body><script type="text/openui">root = Stack([intro, TextContent("Written")])</script></body></html>`,
    );
    await page.addScriptTag({ path: path.join(ROOT, "dist/austere.js") });
    await page.getByText("Written").waitFor();
    // The placeholders' own stylesheet is on the page only while there is one to draw.
    const styles = (await page.locator("style").allTextContents()).join("");
    assert.ok(!styles.includes("@keyframes austere-placeholder"));
  } finally {
    await page.close();
  }
});
