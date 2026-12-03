// Opt-in browser suite (npm run test:browser; needs Chrome or CHROME_PATH).
// Notes on the page: in Annotate each part with a note has a dotted outline (none in Pointer), hovering it opens a
// callout with its notes (stacked, with Edit and Delete only for queued ones), and the outline goes when the note is Done.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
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

const ROOT = path.resolve(import.meta.dirname, "../..");
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-callout-state-"));
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "austere-callout-work-"));
let port: number;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined;

interface Reply {
  session: { id: string };
  code: string;
  cursor: number;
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
  server = spawn(
    process.execPath,
    [path.join(ROOT, "src/cli/main.ts"), "server", "--port", String(port)],
    {
      env: {
        ...process.env,
        AUSTERE_AXI_STATE_DIR: STATE,
        AUSTERE_AXI_NO_TAILSCALE: "1",
        OPENUI_TELEMETRY_DISABLED: "1",
      },
      stdio: "ignore",
    },
  );
  for (let i = 0; i < 100; i++) {
    try {
      await new Promise<void>((resolve, reject) => {
        const r = http.get({ host: "127.0.0.1", port, path: "/api/health" }, (res) => {
          res.resume();
          res.statusCode === 200 ? resolve() : reject(new Error(String(res.statusCode)));
        });
        r.on("error", reject);
      });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  throw new Error("server did not start");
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

async function note(page: Page, frame: Frame, target: string, text: string, queued: number) {
  await frame.locator(target).click();
  await frame.fill(".austere-pop textarea", text);
  await frame.click('.austere-pop [data-act="queue"]');
  await page.waitForFunction(
    (n) => document.querySelectorAll(".queue-list .q-item").length === n,
    queued,
  );
}

test("parts with notes are outlined in Annotate, and hovering one opens a callout with its notes", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const file = path.join(WORK, "callouts.html");
  const program = `root = Stack([intro, plan], "column", "l")
intro = TextContent("Hello there")
plan = Table([Col("Binding", ["PAGES", "DB", "PAGE"]), Col("Kind", ["R2", "D1", "Durable Object"])])`;
  fs.writeFileSync(file, htmlPage("Callouts", program, CDN_RUNTIME_URL));
  const { session } = await api("/api/open", { file });
  // A dark browser: the owner's theme is System by default, and the colours below are the dark theme's.
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    colorScheme: "dark",
  });
  const problems: string[] = [];
  try {
    const page = await context.newPage();
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    const { code } = await api("/api/login", {});
    await page.goto(`http://127.0.0.1:${port}/s/${session.id}?login=${code}`);
    const frame = (await (await page.waitForSelector("iframe.frame")).contentFrame()) as Frame;
    const cell = '[data-oui-id="plan"] tbody tr:nth-child(2) td:nth-child(2)';
    await frame.locator(cell).waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);

    const outlines = () => frame.locator(".austere-note-outline").count();
    const callout = frame.locator(".austere-callout");
    const sections = callout.locator(".austere-callout-note");
    const outlined = async (n: number) => {
      for (let i = 0; i < 40 && (await outlines()) !== n; i++) await page.waitForTimeout(50);
      assert.equal(await outlines(), n);
    };
    assert.equal(await outlines(), 0, "no notes, no outlines");

    // Two notes on one statement, one on a table cell.
    await note(page, frame, '[data-oui-id="intro"]', "first note", 1);
    await note(page, frame, '[data-oui-id="intro"]', "second note", 2);
    await note(page, frame, cell, "cell note", 3);
    await outlined(2);

    // Pointer: the page is used as it is.
    await page.click('[data-mode="pointer"]');
    await outlined(0);
    await frame.locator('[data-oui-id="intro"]').hover();
    await page.waitForTimeout(300);
    assert.equal(await callout.isVisible(), false, "no callout in Pointer");
    await page.click('[data-mode="annotate"]');
    await outlined(2);

    // Hovering the statement opens one callout with both notes, stacked.
    await frame.locator('[data-oui-id="intro"]').hover();
    await callout.waitFor({ state: "visible" });
    assert.equal(await sections.count(), 2);
    assert.deepEqual(await sections.locator(".austere-callout-text").allInnerTexts(), [
      "first note",
      "second note",
    ]);
    assert.equal(
      await sections.first().locator(".austere-callout-quote").innerText(),
      "Hello there",
    );
    assert.equal(await sections.first().locator(".austere-callout-meta").innerText(), "Queued");
    assert.deepEqual(await sections.first().locator("button").allInnerTexts(), [
      "Edit",
      "Delete",
      "Show in notes",
    ]);
    const look = await callout.evaluate((el) => {
      const s = getComputedStyle(el);
      const q = getComputedStyle(el.querySelector(".austere-callout-quote") as Element);
      return {
        radius: s.borderRadius,
        background: s.backgroundColor,
        shadow: s.boxShadow,
        rule: q.borderLeftWidth,
        lines: q.webkitLineClamp,
      };
    });
    assert.equal(look.radius, "12px");
    assert.equal(look.background, "rgb(23, 23, 27)");
    assert.match(look.shadow, /0px 18px 44px/);
    assert.equal(look.rule, "2px");
    assert.equal(look.lines, "2");

    // It stays open while the pointer is over it.
    const box = (await callout.boundingBox()) as {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    await page.mouse.move(box.x + 8, box.y + box.height - 4);
    await page.waitForTimeout(500);
    assert.equal(await callout.isVisible(), true);

    // Show in notes brings the note's item in the panel into view and marks it.
    await sections.first().locator('button[data-act="show"]').click();
    await page.locator(".q-item .item.note-shown").waitFor({ state: "visible" });
    assert.equal(await page.locator(".q-item .item.note-shown").count(), 1);
    await frame.locator('[data-oui-id="intro"]').hover();
    await callout.waitFor({ state: "visible" });

    // Edit opens the queued note's text box in the panel.
    await sections.first().locator('button[data-act="edit"]').click();
    await page.locator(".q-item textarea.edit").first().waitFor({ state: "visible" });
    assert.equal(await callout.isVisible(), false);
    await page.keyboard.press("Escape");

    // Delete removes the note from the queue; the part keeps its other note.
    await frame.locator('[data-oui-id="intro"]').hover();
    await callout.waitFor({ state: "visible" });
    await sections.first().locator('button[data-act="delete"]').click();
    await page.waitForFunction(() => document.querySelectorAll(".queue-list .q-item").length === 2);
    await outlined(2);
    await frame.locator('[data-oui-id="intro"]').hover();
    await callout.waitFor({ state: "visible" });
    assert.deepEqual(await sections.locator(".austere-callout-text").allInnerTexts(), [
      "second note",
    ]);

    // The cell has its own outline and callout. The statement's callout hangs under it, over the table's right
    // column: step off both so it closes, then onto the cell.
    await frame.locator("body").hover({ position: { x: 4, y: 4 }, force: true });
    await callout.waitFor({ state: "hidden" });
    await frame.locator(cell).hover();
    await frame.waitForFunction(
      () => document.querySelector(".austere-callout-text")?.textContent === "cell note",
    );

    // Sent, a note keeps its outline but can no longer be edited or deleted; Done takes the outline away.
    await page.click(".composer .send");
    await page.waitForFunction(() => document.querySelectorAll(".queue-list .q-item").length === 0);
    await frame.locator('[data-oui-id="intro"]').hover();
    await page.mouse.move(5, 5);
    await frame.locator('[data-oui-id="intro"]').hover();
    await callout.waitFor({ state: "visible" });
    assert.deepEqual(await sections.first().locator("button").allInnerTexts(), ["Show in notes"]);
    assert.notEqual(await sections.first().locator(".austere-callout-meta").innerText(), "Queued");
    await outlined(2);

    const res = await api("/api/poll", { file, timeoutMs: 5000 });
    await api("/api/reply", { file, text: "done", cursor: res.cursor });
    await outlined(0);
    assert.deepEqual(problems, [], "browser errors");
  } finally {
    await context.close();
  }
});

test("a note on a diagram node quotes the node's name once", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const file = path.join(WORK, "node-quote.html");
  const program = `root = Stack([flow])
flow = Architecture([api, pg], [toPg])
api = Node("API", "backend")
pg = Node("Postgres", "database", "sessions table")
toPg = Edge(api, pg, "SQL")`;
  fs.writeFileSync(file, htmlPage("Node quote", program, CDN_RUNTIME_URL));
  const { session } = await api("/api/open", { file });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    colorScheme: "dark",
  });
  const problems: string[] = [];
  try {
    const page = await context.newPage();
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    const { code } = await api("/api/login", {});
    await page.goto(`http://127.0.0.1:${port}/s/${session.id}?login=${code}`);
    const frame = (await (await page.waitForSelector("iframe.frame")).contentFrame()) as Frame;
    const node = frame.locator('[data-oui-id="pg"]').first();
    await node.waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);
    await node.click();
    await frame.fill(".austere-pop textarea", "add a replica");
    await frame.click('.austere-pop [data-act="queue"]');
    await page.waitForFunction(() => document.querySelectorAll(".queue-list .q-item").length === 1);

    // The node's text starts with its name, which is also the part: the quote says it once.
    const queued = (await page.locator(".queue-list .q-item .item-quote").innerText()).trim();
    assert.equal(queued.match(/Postgres/g)?.length, 1, `queued quote: ${queued}`);
    assert.match(queued, /sessions table/);
    await node.hover();
    const callout = frame.locator(".austere-callout-quote").first();
    await callout.waitFor({ state: "visible" });
    const hovered = (await callout.innerText()).trim();
    assert.equal(hovered.match(/Postgres/g)?.length, 1, `callout quote: ${hovered}`);
    assert.deepEqual(problems, [], "browser errors");
  } finally {
    await context.close();
  }
});
