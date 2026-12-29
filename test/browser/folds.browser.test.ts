// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH). Folded detail that starts closed
// (Accordion(items, "closed")): titles shown and bodies shut on arrival, several open at once, what is open kept across
// a live update, the body in the page as hidden="until-found" so a reveal reaches it. An Accordion without "closed" stays the stock one.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, test } from "node:test";
import type { Browser, Frame } from "playwright-core";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { htmlPage } from "../../scripts/lib/plugins.ts";
import { CDN_RUNTIME_URL } from "../../src/cli/artifact.ts";
import { ownerHeaders } from "../owner.ts";
import { freePort } from "../port.ts";
import { waitForHealth } from "../health.ts";
import { annotateMode } from "./annotate-mode.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const STATE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-folds-state-")));
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "austere-folds-work-"));
let port: number;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined;

const program = (verdict: string) => `root = Stack([answer, more, plain, twins], "column", "l")
twins = Stack([Accordion([AccordionItem("same", "Evidence A", [TextContent("Body A.")])], "closed"), Accordion([AccordionItem("same", "Evidence B", [TextContent("Body B.")])], "closed")])
answer = TextContent(${JSON.stringify(verdict)})
more = Accordion([why, paths], "closed")
why = AccordionItem("why", "Why this one", [reason])
reason = TextContent("Rollback takes one deploy.")
paths = AccordionItem("paths", "Files it changes", [list])
list = MarkDownRenderer("- \`src/budgets/table.ts\`")
plain = Accordion([first, last])
first = AccordionItem("first", "First plain", [firstText])
firstText = TextContent("First plain body.")
last = AccordionItem("last", "Last plain", [lastText])
lastText = TextContent("Last plain body.")`;

function api<T>(route: string, body: unknown): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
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
      res.on("end", () => resolve(JSON.parse(data) as T));
    },
  );
  r.on("error", reject);
  r.end(JSON.stringify(body));
  return promise;
}

before(async () => {
  for (const f of ["austere.js", "chrome/shell.js"])
    if (!fs.existsSync(path.join(ROOT, "dist", f))) {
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
    OPENUI_TELEMETRY_DISABLED: "1",
    CLAUDE_CONFIG_DIR: path.join(STATE, "claude"),
  };
  server = spawn(
    process.execPath,
    [path.join(ROOT, "src/cli/main.ts"), "server", "--port", String(port)],
    { env, stdio: ["ignore", "ignore", "pipe"] },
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

const trigger = (frame: Frame, title: string) =>
  frame.getByRole("button", { name: title, exact: true });
const expanded = (frame: Frame, title: string) =>
  trigger(frame, title).getAttribute("aria-expanded");

test("folds on a review page start closed, open side by side, survive a live update and open for a reveal", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const file = path.join(WORK, "folds.html");
  const html = (verdict: string) => htmlPage("Folds", program(verdict), CDN_RUNTIME_URL);
  fs.writeFileSync(file, html("Use Postgres."));
  const { session } = await api<{ session: { id: string } }>("/api/open", { file });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    const { code } = await api<{ code: string }>("/api/login", {});
    await page.goto(`http://127.0.0.1:${port}/s/${session.id}?login=${code}`);
    const frame = (await (await page.waitForSelector("iframe.frame")).contentFrame()) as Frame;
    await trigger(frame, "Why this one").waitFor({ timeout: 15_000 });

    assert.equal(await expanded(frame, "Why this one"), "false");
    assert.equal(await expanded(frame, "Files it changes"), "false");
    const body = frame.locator('[data-oui-id="more"] .openui-accordion-content').first();
    assert.equal(await body.getAttribute("hidden"), "until-found");
    assert.ok(!(await frame.locator('[data-oui-id="reason"]').isVisible()));
    // Without "closed" the stock Accordion still opens its last item.
    assert.equal(await expanded(frame, "Last plain"), "true");
    assert.equal(await expanded(frame, "First plain"), "false");

    // Two unnamed folds that share an item value stay two folds.
    await trigger(frame, "Evidence A").click();
    assert.equal(await expanded(frame, "Evidence A"), "true");
    assert.equal(await expanded(frame, "Evidence B"), "false");

    // A note on a statement inside a closed fold is read by pointing at the fold.
    await page.evaluate(() =>
      (document.querySelector("iframe.frame") as HTMLIFrameElement).contentWindow?.postMessage(
        {
          austere: 1,
          type: "notes",
          notes: [{ id: "n1", target: "reason", status: "sent", note: "Which deploy?" }],
        },
        "*",
      ),
    );
    await frame.locator(".austere-note-outline").waitFor({ timeout: 5_000 });
    await trigger(frame, "Why this one").hover();
    await frame.locator(".austere-callout", { hasText: "Which deploy?" }).waitFor({
      timeout: 5_000,
    });
    await page.evaluate(() =>
      (document.querySelector("iframe.frame") as HTMLIFrameElement).contentWindow?.postMessage(
        { austere: 1, type: "notes", notes: [] },
        "*",
      ),
    );
    await frame.locator(".austere-callout").waitFor({ state: "hidden" });

    await trigger(frame, "Why this one").click();
    await trigger(frame, "Files it changes").click();
    await frame.locator('[data-oui-id="list"]').waitFor({ state: "visible" });
    assert.ok(await frame.locator('[data-oui-id="reason"]').isVisible(), "both stay open");
    await trigger(frame, "Files it changes").click();

    fs.writeFileSync(file, html("Use Postgres, on the small plan."));
    await frame.getByText("Use Postgres, on the small plan.").waitFor({ timeout: 10_000 });
    assert.equal(await expanded(frame, "Why this one"), "true");
    assert.equal(await expanded(frame, "Files it changes"), "false");

    await page.evaluate(() =>
      (document.querySelector("iframe.frame") as HTMLIFrameElement).contentWindow?.postMessage(
        { austere: 1, type: "reveal", id: "list" },
        "*",
      ),
    );
    await frame.locator('[data-oui-id="list"]').waitFor({ state: "visible", timeout: 5_000 });
    assert.equal(await expanded(frame, "Files it changes"), "true");

    // A closed fold is noted by its title (Alt+click, so the title does not toggle), and a mark
    // on a statement inside it is drawn on the fold.
    await page.evaluate(() => {
      const w = window as unknown as { notes: unknown[] };
      w.notes = [];
      window.addEventListener("message", (e) => {
        if (e.data?.type === "annotate") w.notes.push(e.data.item);
      });
    });
    await trigger(frame, "Why this one").click();
    await annotateMode(page, frame);
    await trigger(frame, "Why this one").click({ modifiers: ["Alt"] });
    await frame.locator(".austere-pop textarea").fill("say more");
    await frame.locator(".austere-pop textarea").press("Enter");
    await page.waitForFunction(() => (window as unknown as { notes: unknown[] }).notes.length > 0);
    const [note] = await page.evaluate(
      () =>
        (window as unknown as { notes: { target: string; detail?: { part?: string } }[] }).notes,
    );
    assert.equal(note.target, "more");
    assert.equal(note.detail?.part, "Why this one");
    assert.equal(await expanded(frame, "Why this one"), "false");
  } finally {
    await context.close();
  }
});

test("the browser's own text search opens the fold that holds the words", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const file = path.join(WORK, "search.html");
  fs.copyFileSync(path.join(ROOT, "dist", "austere.js"), path.join(WORK, "austere.js"));
  fs.writeFileSync(file, htmlPage("Search", program("Use Postgres."), "austere.js"));
  const page = await browser.newPage();
  try {
    // A text fragment runs the browser's find on load, as Ctrl+F does by hand.
    await page.goto(`${pathToFileURL(file).href}#:~:text=Rollback%20takes`);
    await page.locator('[data-oui-id="reason"]').waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(
      await page.getByRole("button", { name: "Why this one" }).getAttribute("aria-expanded"),
      "true",
    );
    assert.equal(
      await page.getByRole("button", { name: "Files it changes" }).getAttribute("aria-expanded"),
      "false",
    );
  } finally {
    await page.close();
  }
});
