// Opt-in browser suite (npm run test:browser; needs Chrome or CHROME_PATH).
// Edit mode (local pages): a reviewer changes text on the page; each edit waits in "Ready to send", goes out with Send,
// stays on the page (new text, dotted outline, struck-through old text in the callout) across a reload until the agent's
// next version, and reaches the agent's poll. Code is not editable and a block cannot be emptied.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Frame } from "playwright-core";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { CDN_RUNTIME_URL } from "../../src/cli/artifact.ts";
import { htmlPage } from "../../scripts/lib/plugins.ts";
import { ownerHeaders } from "../owner.ts";
import { freePort } from "../port.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const CLI = path.join(ROOT, "src/cli/main.ts");
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-edit-state-"));
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "austere-edit-work-"));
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
  cursor: number;
  status: string;
  items: Record<string, unknown>[];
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
    stdio: "ignore",
  });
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

const INTRO = "Hello there, reviewer";
const PROGRAM = `root = Stack([intro, plan, code, go, twins], "column", "l")
intro = TextContent("${INTRO}")
plan = Table([Col("Binding", ["PAGES", "DB", "PAGE"]), Col("Kind", ["R2", "D1", "Durable Object"])])
code = CodeBlock("const answer = 42;", "ts")
go = Buttons([Button("Go now", @ToAssistant("Go"), "primary")])
twins = Card([TextContent("Same"), TextContent("Same")])`;
const TWIN = '[data-oui-id="twins"] p';

test("text edited in place is queued, sent, kept across a reload, and gone when the agent patches", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const file = path.join(WORK, "edit.html");
  fs.writeFileSync(file, htmlPage("Edit", PROGRAM, CDN_RUNTIME_URL));
  const { session } = await api("/api/open", { file });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const problems: string[] = [];
  try {
    const page = await context.newPage();
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    const { code } = await api("/api/login", {});
    await page.goto(`http://127.0.0.1:${port}/s/${session.id}?login=${code}`);
    const frameOf = async () =>
      (await (await page.waitForSelector("iframe.frame")).contentFrame()) as Frame;
    let frame = await frameOf();

    const para = '[data-oui-id="intro"] p';
    const cell = '[data-oui-id="plan"] tbody tr:nth-child(2) td:nth-child(2)';
    const queued = (n: number) =>
      page.waitForFunction(
        (want) => document.querySelectorAll(".queue-list .q-item").length === want,
        n,
      );
    const outlines = async (n: number) => {
      for (let i = 0; i < 60 && (await frame.locator(".austere-note-outline").count()) !== n; i++)
        await page.waitForTimeout(50);
      assert.equal(await frame.locator(".austere-note-outline").count(), n);
    };
    const text = (sel: string) => frame.locator(sel).first().innerText();
    const edit = async (sel: string, to: string) => {
      await frame.locator(sel).first().click();
      await frame.locator("[contenteditable]").waitFor();
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.type(to);
      await page.keyboard.press("Enter");
    };

    await frame.locator(cell).waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);

    // Edit is a mode of its own; ⌘/Ctrl+I from Edit goes to Annotate.
    await page.click('[data-mode="edit"]');
    assert.equal(await page.locator('[data-mode="edit"]').getAttribute("aria-checked"), "true");
    await frame.locator(para).hover();
    await frame.locator(".austere-hover.edit").waitFor({ state: "visible" });
    assert.equal(
      await frame.locator("html").evaluate((h) => h.classList.contains("austere-can-edit")),
      true,
      "a text cursor over text",
    );
    await page.keyboard.press("ControlOrMeta+I");
    await page.locator('[data-mode="annotate"][aria-checked="true"]').waitFor();
    await page.click('[data-mode="edit"]');

    // Code can't be edited; neither can a diagram or a chart (not here), only prose.
    await frame.locator('[data-oui-id="code"]').click();
    await page.waitForTimeout(200);
    assert.equal(
      await frame.locator("[contenteditable]").count(),
      0,
      "a code block stays as it is",
    );

    // Esc undoes: nothing is queued and the text is as it was.
    await frame.locator(para).click();
    await frame.locator("[contenteditable]").waitFor();
    await page.keyboard.type(" and more");
    await page.keyboard.press("Escape");
    await frame.locator("[contenteditable]").waitFor({ state: "detached" });
    assert.equal(await text(para), INTRO);
    await queued(0);

    // A paragraph and a table cell. Pasting is plain text (no markup reaches the page).
    await edit(para, "Hello, Austere");
    await queued(1);
    await edit(cell, "D1 (primary)");
    await queued(2);
    assert.equal(await text(para), "Hello, Austere");
    assert.equal(await text(cell), "D1 (primary)");
    await outlines(2);
    assert.equal(await page.locator(".q-item .edit-diff del").first().innerText(), INTRO);
    assert.equal(
      await page.locator(".q-item .edit-diff ins").first().innerText(),
      "Hello, Austere",
    );
    assert.equal(await page.locator(".q-item .edit-diff del").nth(1).innerText(), "D1");
    assert.equal(await page.locator(".q-item .edit-diff ins").nth(1).innerText(), "D1 (primary)");

    // Pasting is plain text: markup and line breaks in the clipboard do not reach the page.
    await frame.locator(para).first().click();
    await frame.locator("[contenteditable]").waitFor();
    await page.keyboard.press("ControlOrMeta+A");
    await frame.locator("[contenteditable]").evaluate((el) => {
      const data = new DataTransfer();
      data.setData("text/plain", "Pasted\nplain");
      data.setData("text/html", "<b>Pasted</b><br>plain");
      el.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    assert.equal(await frame.locator("[contenteditable]").innerHTML(), "Pasted plain");
    await page.keyboard.type("!");
    await page.keyboard.press("Escape");
    assert.equal(await text(para), "Hello, Austere");

    // Button text: Space types a space (it does not press the button), and no action is queued.
    await frame.locator("[data-oui-id=go] button").click();
    await frame.locator("[contenteditable]").waitFor();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("Go now please");
    await page.keyboard.press("Enter");
    await queued(3);
    assert.equal(await text("[data-oui-id=go] button"), "Go now please");
    assert.deepEqual(
      await page
        .locator(".q-item .item")
        .evaluateAll((els) => els.map((e) => e.className.match(/kind-\S+/)?.[0])),
      ["kind-edit", "kind-edit", "kind-edit"],
    );

    // Two blocks of one statement with the same text can't be told apart: the edit is refused.
    await edit(TWIN, "Changed");
    await queued(3);
    assert.deepEqual(await frame.locator(TWIN).allInnerTexts(), ["Same", "Same"]);
    await frame.locator(".austere-flash.refused").waitFor();
    // The flash uses the frame's own deletion colour.
    const [border, want] = await frame.locator(".austere-flash.refused").evaluate((el) => {
      const probe = document.createElement("i");
      probe.style.color = "var(--austere-del-strong)";
      document.body.appendChild(probe);
      const want = getComputedStyle(probe).color;
      probe.remove();
      return [getComputedStyle(el).borderTopColor, want];
    });
    assert.equal(border, want);

    // A frame can't choose the revision: the review page stamps its own.
    await frame.evaluate(() =>
      parent.postMessage(
        {
          austere: 1,
          type: "edit",
          item: {
            target: "intro",
            component: "TextContent",
            path: ["root", "intro"],
            old: "x",
            new: "y",
            revision: 999,
          },
        },
        "*",
      ),
    );
    await queued(4);

    // Emptying a block is refused: the text stays and nothing more is queued.
    await frame.locator(para).first().click();
    await frame.locator("[contenteditable]").waitFor();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Enter");
    await frame.locator("[contenteditable]").waitFor({ state: "detached" });
    assert.equal(await text(para), "Hello, Austere");
    await queued(4);

    // The first edit takes a comment, like a note: its comment field opens in place.
    await page.locator(".q-item").first().locator(".cmt").click();
    await page.locator(".q-item textarea.edit").first().fill("friendlier");
    await page.keyboard.press("Enter");

    // Sent edits leave the queue but stay on the page, outlined, with the old text struck through.
    await page.click(".composer .send");
    await queued(0);
    await outlines(3);

    // A reload before the patch keeps them.
    await page.reload();
    frame = await frameOf();
    await frame.locator(cell).waitFor({ timeout: 15_000 });
    await outlines(3);
    assert.equal(await text(para), "Hello, Austere");
    assert.equal(await text(cell), "D1 (primary)");
    await frame.locator(para).hover();
    const callout = frame.locator(".austere-callout");
    await callout.waitFor({ state: "visible" });
    assert.equal(await callout.locator(".austere-callout-old").innerText(), INTRO);
    assert.equal(await callout.locator(".austere-callout-new").innerText(), "Hello, Austere");
    assert.equal(await callout.locator(".austere-callout-text").innerText(), "friendlier");
    assert.equal(
      await callout
        .locator(".austere-callout-old")
        .evaluate((e) => getComputedStyle(e).textDecorationLine),
      "line-through",
    );

    // The agent's poll gets both edits, each with the fixed instruction fields.
    const polled = await api("/api/poll", { file, timeoutMs: 5000 });
    assert.equal(polled.status, "feedback");
    const edits = polled.items.filter((i) => i.kind === "edit");
    assert.equal(edits.length, 4);
    assert.deepEqual(
      edits.map((i) => [i.target, i.old, i.new]),
      [
        ["intro", INTRO, "Hello, Austere"],
        ["plan", "D1", "D1 (primary)"],
        ["go", "Go now", "Go now please"],
        ["intro", "x", "y"],
      ],
    );
    assert.equal(polled.items.filter((i) => i.kind === "action").length, 0, "no button press");
    assert.equal(edits[0].note, "friendlier");
    assert.deepEqual(edits[1].detail, { column: "Kind", row: "DB", rowIndex: 2 });
    // The page's revision (a freshly opened page is on revision 1); the frame's forged 999 is ignored.
    assert.deepEqual(
      edits.map((i) => i.revision),
      [1, 1, 1, 1],
    );

    // The agent patches the page: the marks clear and the page shows the agent's text, not the reviewer's.
    const patched = spawnSync(process.execPath, [CLI, "patch", file], {
      env: env(),
      input: `intro = TextContent("Hello, Austere!")\nplan = Table([Col("Binding", ["PAGES", "DB", "PAGE"]), Col("Kind", ["R2", "D1 (agent)", "Durable Object"])])\n`,
      encoding: "utf8",
    });
    assert.equal(patched.status, 0, `${patched.stdout}${patched.stderr}`);
    await frame.waitForFunction(
      (sel) => document.querySelector(sel)?.textContent === "Hello, Austere!",
      para,
      { timeout: 15_000 },
    );
    await outlines(0);
    await frame.locator(para).hover();
    await page.waitForTimeout(400);
    assert.equal(await callout.isVisible(), false, "no callout once the edits are gone");
    assert.equal(await text(cell), "D1 (agent)", "the agent's text, not the reviewer's");
    assert.equal(await text("[data-oui-id=go] button"), "Go now");
    assert.deepEqual(problems, [], "browser errors");
  } finally {
    await context.close();
  }
});

test("a queued edit made on an older version says so; one made on the current version does not", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const file = path.join(WORK, "stale.html");
  fs.writeFileSync(file, htmlPage("Stale", PROGRAM, CDN_RUNTIME_URL));
  const { session } = await api("/api/open", { file });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    const { code } = await api("/api/login", {});
    await page.goto(`http://127.0.0.1:${port}/s/${session.id}?login=${code}`);
    const frame = (await (await page.waitForSelector("iframe.frame")).contentFrame()) as Frame;
    const para = '[data-oui-id="intro"] p';
    const cell = '[data-oui-id="plan"] tbody tr:nth-child(2) td:nth-child(2)';
    const edit = async (sel: string, to: string) => {
      await frame.locator(sel).first().click();
      await frame.locator("[contenteditable]").waitFor();
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.type(to);
      await page.keyboard.press("Enter");
    };
    await frame.locator(cell).waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);
    await page.click('[data-mode="edit"]');

    await edit(para, "Hello, Austere");
    await page.locator(".q-item").first().waitFor();
    assert.equal(
      await page
        .locator(".q-item")
        .first()
        .innerText()
        .then((s) => s.includes("older version")),
      false,
    );

    const patched = spawnSync(process.execPath, [CLI, "patch", file], {
      env: env(),
      input: `plan = Table([Col("Binding", ["PAGES", "DB", "PAGE"]), Col("Kind", ["R2", "D1 (agent)", "Durable Object"])])\n`,
      encoding: "utf8",
    });
    assert.equal(patched.status, 0, `${patched.stdout}${patched.stderr}`);
    await frame.waitForFunction(
      (sel) => document.querySelector(sel)?.textContent === "D1 (agent)",
      cell,
      { timeout: 15_000 },
    );
    await page.locator(".q-item", { hasText: "Made on an older version" }).waitFor();

    await edit(cell, "D1 (mine)");
    await page.waitForFunction(() => document.querySelectorAll(".q-item").length === 2);
    const rows = page.locator(".q-item");
    assert.match(await rows.nth(0).innerText(), /Made on an older version/);
    assert.doesNotMatch(await rows.nth(1).innerText(), /older version/);
  } finally {
    await context.close();
  }
});
