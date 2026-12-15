// Opt-in browser suite (npm run test:browser; needs Chrome or CHROME_PATH).
// A Table's headings sort it, and a long one has a filter box and scrolls every row in its own frame
// (no pages), while it stays the table the review loop reads: a note on a sorted or filtered row names
// the row the agent wrote, a heading's label is still a note target and still editable, and the
// table's own controls are neither.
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
import { waitForHealth } from "../health.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-table-state-"));
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "austere-table-work-"));
let port: number;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined;

function api(route: string, body: unknown): Promise<{ session: { id: string }; code: string }> {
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
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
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

// Forty services; the cost is highest at row 17 and lowest at row 4, and rows 9 and 23 have none.
const ROWS = 40;
const SERVICES = Array.from({ length: ROWS }, (_, i) => `svc-${String(i + 1).padStart(2, "0")}`);
const COSTS = SERVICES.map((_, i) =>
  i === 16
    ? "$12,400"
    : i === 3
      ? "$95"
      : i === 8 || i === 22
        ? "n/a"
        : `$${(1000 + ((i * 131) % 900)).toLocaleString("en-US")}`,
);
const STATES = SERVICES.map((_, i) => (i % 3 === 0 ? "down" : "ok"));
const list = (cells: string[]) => `[${cells.map((c) => JSON.stringify(c)).join(", ")}]`;
const tags = `[${STATES.map((s) => `Tag("${s}", null, "sm", "${s === "ok" ? "success" : "danger"}")`).join(", ")}]`;
// Forty seats whose first cell, the team, repeats: a row cannot be told from another by it.
const TEAMS = Array.from(
  { length: ROWS },
  (_, i) => ["Platform", "Payments", "Growth", "Data"][i % 4],
);
const SEATS = TEAMS.map((_, i) => `seat-${String(i + 1).padStart(2, "0")}`);
const PROGRAM = `root = Stack([options, services, seats], "column", "l")
options = Table([Col("Option", ["Big bang", "Dual-write", "Shadow"]), Col("Effort", ["2 days", "10 days", "5 days"])])
services = Table([Col("Service", ${list(SERVICES)}), Col("Cost", ${list(COSTS)}), Col("State", ${tags})])
seats = Table([Col("Team", ${list(TEAMS)}), Col("Seat", ${list(SEATS)})])`;

interface Sent {
  kind?: string;
  target: string;
  old?: string;
  new?: string;
  detail?: { row?: string; column?: string; rowIndex?: number };
}

/** The review page on PROGRAM, with every note and edit the frame sends collected on the window. */
async function openPage(name: string) {
  const file = path.join(WORK, `${name}.html`);
  fs.writeFileSync(file, htmlPage("Tables", PROGRAM, CDN_RUNTIME_URL));
  const { session } = await api("/api/open", { file });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  const { code } = await api("/api/login", {});
  await page.goto(`http://127.0.0.1:${port}/s/${session.id}?login=${code}`);
  await page.evaluate(() => {
    const w = window as unknown as { sent: unknown[] };
    w.sent = [];
    window.addEventListener("message", (e) => {
      if (e.data?.type === "annotate" || e.data?.type === "edit") w.sent.push(e.data.item);
    });
  });
  const frame = (await (await page.waitForSelector("iframe.frame")).contentFrame()) as Frame;
  await frame.locator('[data-oui-id="services"] tbody tr').first().waitFor({ timeout: 15_000 });
  await page.waitForTimeout(400);
  return { context, page, frame, problems };
}

const sent = (page: Page) =>
  page.evaluate(() => (window as unknown as { sent: Sent[] }).sent) as Promise<Sent[]>;

/** One column of a table as the reader sees it, top to bottom. */
const column = (frame: Frame, id: string, at: number) =>
  frame.evaluate(
    ([id, at]) =>
      Array.from(document.querySelectorAll(`[data-oui-id="${id}"] tbody tr`), (r) =>
        (r.children[at as number].textContent ?? "").trim(),
      ),
    [id, at],
  );

const heading = (frame: Frame, id: string, label: string) =>
  frame.locator(`[data-oui-id="${id}"] th`, { hasText: label });

/** The row count beside a long table's filter box: drawn from an attribute, so a note never quotes it. */
const count = (frame: Frame, id: string) =>
  frame.locator(`[data-oui-id="${id}"] .austere-table-count`).getAttribute("data-count");

test("a heading sorts its column, and a note on a sorted or filtered row names the row in the source", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { context, page, frame, problems } = await openPage("sort");
  try {
    // Pointer (a page opens in it): a click anywhere on a heading sorts. Ascending, descending, then the source order.
    const effort = heading(frame, "options", "Effort");
    assert.equal(await effort.getAttribute("aria-sort"), "none");
    await effort.click();
    assert.equal(await effort.getAttribute("aria-sort"), "ascending");
    assert.deepEqual(await column(frame, "options", 1), ["2 days", "5 days", "10 days"]);
    await effort.click();
    assert.equal(await effort.getAttribute("aria-sort"), "descending");
    assert.deepEqual(await column(frame, "options", 0), ["Dual-write", "Shadow", "Big bang"]);
    await effort.click();
    assert.equal(await effort.getAttribute("aria-sort"), "none");
    assert.deepEqual(await column(frame, "options", 0), ["Big bang", "Dual-write", "Shadow"]);

    // Text selected elsewhere on the page does not stop the sort button (a click on a button keeps the selection).
    await frame.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('[data-oui-id="options"] tbody td')!);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    });
    await effort.locator("button").click();
    assert.equal(await effort.getAttribute("aria-sort"), "ascending");
    await effort.locator("button").click();
    await effort.locator("button").click();
    assert.equal(await effort.getAttribute("aria-sort"), "none");
    await frame.evaluate(() => getSelection()!.removeAllRanges());

    // A long table has a filter box and every one of its rows, with no pages and nothing to unfold: the rows
    // scroll in a frame of its own that fits the window, which the keyboard reaches by name.
    assert.equal((await column(frame, "services", 0)).length, ROWS);
    assert.equal(await count(frame, "services"), `${ROWS} rows`);
    assert.equal(await frame.locator('[data-oui-id="options"] .austere-table-filter').count(), 0);
    const box = frame.locator('[data-oui-id="services"] .openui-table-container');
    const scrolled = () =>
      box.evaluate((b) => ({
        top: Math.round(b.scrollTop),
        frame: b.clientHeight,
        rows: b.scrollHeight,
        window: window.innerHeight,
        // Where the heading row sits in the frame: 0 while it stays at the top.
        heading: Math.round(
          b.querySelector("th")!.getBoundingClientRect().top - b.getBoundingClientRect().top,
        ),
      }));
    let at = await scrolled();
    assert.ok(at.rows > at.frame, `the rows (${at.rows}px) scroll in the frame (${at.frame}px)`);
    assert.ok(at.frame < at.window, `the frame (${at.frame}px) fits the window (${at.window}px)`);
    assert.deepEqual(
      [
        await box.getAttribute("role"),
        await box.getAttribute("aria-label"),
        await box.getAttribute("tabindex"),
      ],
      ["region", "Service, Cost, State table", "0"],
    );
    assert.equal(
      await frame.locator('[data-oui-id="options"] .openui-table-container').getAttribute("role"),
      null,
      "a short table is not a scroll region",
    );
    // The wheel over the table scrolls its rows under the heading row, which stays where it is.
    await box.hover();
    await page.mouse.wheel(0, 400);
    for (let i = 0; i < 40 && (await scrolled()).top < 400; i++) await page.waitForTimeout(50);
    at = await scrolled();
    assert.equal(at.top, 400);
    assert.equal(at.heading, 0, "the heading row stays at the top of the frame");

    // Figures sort as numbers, and a cell with none stays last in both directions. A new order starts at its top.
    const cost = heading(frame, "services", "Cost");
    await cost.click();
    assert.equal((await scrolled()).top, 0);
    assert.deepEqual((await column(frame, "services", 0)).slice(0, 2), ["svc-04", "svc-01"]);
    assert.deepEqual((await column(frame, "services", 1)).slice(-2), ["n/a", "n/a"]);
    await cost.click();
    const byCost = await column(frame, "services", 0);
    assert.equal(byCost.length, ROWS);
    assert.equal(byCost[0], "svc-17");
    assert.deepEqual(byCost.slice(-2), ["svc-09", "svc-23"]);

    // Annotate: a note on the top row of the sorted table is on row 17 of the source.
    await page.click('[data-mode="annotate"]');
    const top = frame.locator('[data-oui-id="services"] tbody tr:first-child td:nth-child(2)');
    await top.click();
    await frame.locator(".austere-pop").waitFor({ state: "visible" });
    assert.equal(
      await frame.locator(".austere-hover-label").innerText(),
      "services · Table · row 17",
    );
    await frame.locator(".austere-pop textarea").fill("why so high?");
    await frame.locator(".austere-pop textarea").press("Enter");
    await page.waitForFunction(() => (window as unknown as { sent: unknown[] }).sent.length === 1);
    assert.deepEqual((await sent(page))[0].detail, {
      column: "Cost",
      row: "svc-17",
      rowIndex: 17,
    });

    // The heading's label is a note target as before; the sort button beside it is the control.
    const service = heading(frame, "services", "Service");
    await service.locator(".openui-table-head-label").click({ position: { x: 4, y: 4 } });
    await frame.locator(".austere-pop").waitFor({ state: "visible" });
    assert.equal(await cost.getAttribute("aria-sort"), "descending", "a note did not sort");
    await frame.locator(".austere-pop textarea").fill("call it Name");
    await frame.locator(".austere-pop textarea").press("Enter");
    await page.waitForFunction(() => (window as unknown as { sent: unknown[] }).sent.length === 2);
    assert.deepEqual((await sent(page))[1].detail, { column: "Service" });
    await service.locator("button").click();
    assert.equal(await service.getAttribute("aria-sort"), "ascending");
    assert.equal(await frame.locator(".austere-pop").isVisible(), false, "the button only sorts");
    assert.equal((await column(frame, "services", 0))[0], "svc-01");

    // The filter keeps rows that hold every word, in a text cell or a Tag; a note still names the source row.
    const filter = frame.locator('[data-oui-id="services"] .austere-table-filter');
    await filter.fill("down svc-2");
    assert.deepEqual(await column(frame, "services", 0), ["svc-22", "svc-25", "svc-28"]);
    assert.equal(await count(frame, "services"), `3 of ${ROWS} rows`);
    // The pointer is still on the noted heading, whose callout hangs over the first rows: move off it.
    await frame.locator('[data-oui-id="services"] .austere-table-count').hover();
    await frame.locator(".austere-callout").waitFor({ state: "hidden" });
    await frame.locator('[data-oui-id="services"] tbody tr:nth-child(2) td:nth-child(2)').click();
    await frame.locator(".austere-pop textarea").fill("down since when?");
    await frame.locator(".austere-pop textarea").press("Enter");
    await page.waitForFunction(() => (window as unknown as { sent: unknown[] }).sent.length === 3);
    assert.deepEqual((await sent(page))[2].detail, {
      column: "Cost",
      row: "svc-25",
      rowIndex: 25,
    });
    await filter.fill("no such service");
    assert.equal((await column(frame, "services", 0)).length, 0);
    assert.equal(
      await frame.locator(".austere-table-none").getAttribute("data-text"),
      "No rows match.",
    );
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("Edit changes a heading's label and a cell, and leaves the table's own controls alone", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { context, page, frame, problems } = await openPage("edit");
  try {
    await page.click('[data-mode="edit"]');
    // The sort button is the heading's control: it sorts, and the label beside it is still one piece of text.
    const effort = heading(frame, "options", "Effort");
    await effort.locator("button").click();
    assert.equal(await effort.getAttribute("aria-sort"), "ascending");
    assert.equal(await frame.locator("[contenteditable]").count(), 0);
    await effort.locator(".openui-table-head-label").click({ position: { x: 4, y: 4 } });
    await frame.locator("th[contenteditable]").waitFor();
    assert.equal(await effort.getAttribute("aria-sort"), "ascending", "an edit did not sort");
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("Work");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (window as unknown as { sent: unknown[] }).sent.length === 1);
    // The heading shows the new label with its sort button still beside it, and the button still sorts.
    const work = heading(frame, "options", "Work");
    await work.locator("button").waitFor();
    assert.equal(await work.innerText(), "Work");
    await work.locator("button").click();
    assert.equal(await work.getAttribute("aria-sort"), "descending");
    assert.deepEqual(await column(frame, "options", 1), ["10 days", "5 days", "2 days"]);

    // A cell of the sorted table: the edit names the row the agent wrote ("5 days" is row 3 of the source, shown
    // second), under the heading as the page now reads.
    await frame.locator('[data-oui-id="options"] tbody tr:nth-child(2) td:nth-child(2)').click();
    await frame.locator("td[contenteditable]").waitFor();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("6 days");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (window as unknown as { sent: unknown[] }).sent.length === 2);
    const edits = await sent(page);
    assert.deepEqual(
      edits.map((e) => [e.target, e.old, e.new, e.detail]),
      [
        ["options", "Effort", "Work", { column: "Effort" }],
        ["options", "5 days", "6 days", { column: "Work", row: "Shadow", rowIndex: 3 }],
      ],
    );
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test("a note and an edit on a row stay with that row while it is scrolled or filtered out of sight, and come back with it", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { context, page, frame, problems } = await openPage("away");
  try {
    await page.click('[data-mode="annotate"]');
    const box = frame.locator('[data-oui-id="seats"] .openui-table-container');
    const filter = frame.locator('[data-oui-id="seats"] .austere-table-filter');
    const outlines = async (n: number) => {
      for (let i = 0; i < 60 && (await frame.locator(".austere-note-outline").count()) !== n; i++)
        await page.waitForTimeout(50);
      assert.equal(await frame.locator(".austere-note-outline").count(), n);
    };
    const seat = (row: number) =>
      frame.locator(`[data-oui-id="seats"] tbody tr[data-austere-row="${row}"] td:nth-child(2)`);

    // A note on row 20, below what the frame shows; its team ("Data") is also the team of rows 4, 8, 12, ...
    await seat(20).click();
    await frame.locator(".austere-pop textarea").fill("who sits here?");
    await frame.locator(".austere-pop textarea").press("Enter");
    await page.waitForFunction(() => (window as unknown as { sent: unknown[] }).sent.length === 1);
    assert.deepEqual((await sent(page))[0].detail, {
      column: "Seat",
      row: "Data",
      rowIndex: 20,
    });
    await outlines(1);
    // Scrolled half under the heading row, the outline stops at the heading's lower edge (it is drawn 4px out).
    await box.evaluate((b) => {
      const row = b.querySelector('tr[data-austere-row="20"]')!.getBoundingClientRect();
      const head = b.querySelector("th")!.getBoundingClientRect();
      b.scrollTop += row.top - (head.top + head.height / 2);
    });
    await outlines(1);
    const edges = () =>
      frame.evaluate(() => ({
        head: document.querySelector('[data-oui-id="seats"] th')!.getBoundingClientRect().bottom,
        row: document
          .querySelector('[data-oui-id="seats"] tr[data-austere-row="20"]')!
          .getBoundingClientRect().top,
        outline: document.querySelector(".austere-note-outline")!.getBoundingClientRect().top,
      }));
    let edge = await edges();
    for (let i = 0; i < 40 && edge.outline < edge.head - 5; i++) {
      await page.waitForTimeout(50);
      edge = await edges();
    }
    assert.ok(edge.row < edge.head, `row 20 (${edge.row}) is under the heading (${edge.head})`);
    assert.ok(
      edge.outline >= edge.head - 5,
      `the outline (${edge.outline}) runs over the heading row (${edge.head})`,
    );
    // The outline is the row's own: gone while the row is scrolled out of the frame, back when it scrolls in.
    await box.evaluate((b) => (b.scrollTop = 0));
    await outlines(0);
    await seat(20).scrollIntoViewIfNeeded();
    await outlines(1);
    // Filtered away, the note is on no row: not on another "Data" row the filter kept.
    await filter.fill("seat-0");
    assert.equal((await column(frame, "seats", 0)).length, 9);
    await outlines(0);
    await filter.fill("");
    await seat(20).scrollIntoViewIfNeeded();
    await outlines(1);

    // An edit on row 21 is shown in place; filtering the row away and back shows the edit again, not the old text.
    await page.click('[data-mode="edit"]');
    await seat(21).click();
    await frame.locator("td[contenteditable]").waitFor();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("seat-by-the-window");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (window as unknown as { sent: unknown[] }).sent.length === 2);
    assert.deepEqual((await sent(page))[1].detail, {
      column: "Seat",
      row: "Platform",
      rowIndex: 21,
    });
    await outlines(2);
    await filter.fill("seat-0");
    await outlines(0);
    await filter.fill("");
    await seat(21).scrollIntoViewIfNeeded();
    await outlines(2);
    assert.equal(await seat(21).innerText(), "seat-by-the-window");
    // In Pointer too, where nothing is outlined and the edit is the only thing the page shows of its notes.
    await page.click('.modebar [data-state="on"]');
    await filter.fill("seat-0");
    assert.equal((await column(frame, "seats", 0)).length, 9);
    await filter.fill("");
    await frame
      .locator('[data-oui-id="seats"] tbody tr[data-austere-row="21"] td', {
        hasText: "seat-by-the-window",
      })
      .waitFor({ timeout: 5000 });
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});
