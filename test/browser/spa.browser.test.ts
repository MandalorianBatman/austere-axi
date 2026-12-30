// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): the owner's app is one document. Moving
// between the list and review pages swaps only the page: the document is never reloaded, Back and Forward work, a note
// goes to the page it was written on, a link to a part opens the page at it, and each route's stylesheet rules stay off
// the other route's markup.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { ownerKey } from "../../src/cli/invites.ts";
import { freePort } from "../port.ts";
import { waitForHealth } from "../health.ts";
import { noChat } from "../work.ts";

const STATE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-spa-browser-state-")));
const WORK = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-spa-browser-work-")));
const CLI = path.resolve("src/cli/main.ts");
const KEY = ownerKey(STATE);
let port: number;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined;
const ids: Record<string, string> = {};

function api<T>(route: string, body: unknown): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const r = http.request(
    {
      host: "127.0.0.1",
      port,
      method: "POST",
      path: route,
      headers: { "content-type": "application/json", "x-austere-key": KEY },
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

function writePage(name: string): string {
  const file = path.join(WORK, `${name}.html`);
  fs.writeFileSync(
    file,
    `<!doctype html><html><head><title>Page ${name}</title><script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>
<body><script type="text/openui">
root = Stack([intro, more, form])
intro = TextContent("This is page ${name}")
more = TextContent("Something else on ${name}")
form = Form("f", buttons, [days])
days = FormControl("Days", Input("days", "7"))
buttons = Buttons([Button("Run", @ToAssistant("Run it"))])
</script></body></html>`,
  );
  return file;
}

before(async () => {
  for (const f of ["austere.js", "chrome/shell.js", "chrome/chrome.js"]) {
    if (!fs.existsSync(path.join("dist", f))) {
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
  const env: NodeJS.ProcessEnv = {
    ...noChat(),
    AUSTERE_AXI_STATE_DIR: STATE,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_TAILSCALE: "1",
    AUSTERE_AXI_LINK_HOST: "127.0.0.1",
    AUSTERE_AXI_NO_OPEN: "1",
    OPENUI_TELEMETRY_DISABLED: "1",
  };
  server = spawn(process.execPath, [CLI, "server", "--port", String(port)], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  await waitForHealth(port, server);
  for (const name of ["A", "B", "C"]) {
    const { session } = await api<{ session: { id: string } }>("/api/open", {
      file: writePage(name),
    });
    ids[name] = session.id;
  }
});

after(async () => {
  await browser?.close();
  if (server && server.exitCode === null) {
    const exited = new Promise((r) => server.once("exit", r));
    server.kill();
    await exited;
  }
  fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

/** The owner's app open at page `name`, signed in, with a mark on the window that a reload would wipe. */
async function openApp(name: string, colorScheme: "dark" | "light" = "dark"): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme });
  const page = await context.newPage();
  const { code } = await api<{ code: string }>("/api/login", {});
  await page.goto(`http://127.0.0.1:${port}/s/${ids[name]}?login=${code}`);
  await shows(page, name);
  await page.evaluate(() => {
    (window as Window & { __sameDocument?: boolean }).__sameDocument = true;
  });
  return page;
}

/** The frame draws page `name`. */
const shows = (page: Page, name: string) =>
  page.frameLocator(".frame").getByText(`This is page ${name}`).waitFor({ timeout: 15_000 });

/** Still the document first opened. */
async function sameDocument(page: Page): Promise<void> {
  assert.equal(
    await page.evaluate(
      () => (window as Window & { __sameDocument?: boolean }).__sameDocument === true,
    ),
    true,
  );
}

/** Back to the list, and the link of page `name` on it. */
async function listed(page: Page, name: string) {
  if (new URL(page.url()).pathname !== "/")
    await page.getByRole("link", { name: "All pages" }).click();
  const link = page.locator(`.page-row a[href$="/${ids[name]}"]`);
  await link.waitFor();
  return link;
}

/** From one page to another as the owner goes: by the list. */
async function go(page: Page, name: string): Promise<void> {
  await (await listed(page, name)).click();
  await shows(page, name);
}

test("pages switch in one document: the frame shows the new page, Back and Forward return", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await openApp("A");
  try {
    await go(page, "B");
    assert.equal(new URL(page.url()).pathname, `/s/${ids.B}`);
    assert.match(await page.title(), /^(\(\d+\) )?Page B · austere$/);
    assert.equal(
      await page.evaluate(() => document.documentElement.className.includes("route-page")),
      true,
    );
    await sameDocument(page);
    await page.goBack();
    await page.locator(".list").waitFor();
    await page.goBack();
    await shows(page, "A");
    assert.equal(new URL(page.url()).pathname, `/s/${ids.A}`);
    await page.goForward();
    await page.goForward();
    await shows(page, "B");
    await sameDocument(page);
    // One frame at a time, and it is the shown page's.
    assert.equal(await page.locator("iframe.frame").count(), 1);
    assert.match(
      (await page.locator("iframe.frame").getAttribute("src")) ?? "",
      new RegExp(`/s/${ids.B}/a/`),
    );
  } finally {
    await page.context().close();
  }
});

test("a page whose link the pointer rests on is drawn ahead, and the click shows that same frame, its form as it was left", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await openApp("B");
  const ahead = page.frameLocator("iframe:not(.frame)");
  let loads = 0;
  page.on("request", (r) => {
    if (r.resourceType() === "document" && r.url().includes(`/s/${ids.B}/a/`)) loads++;
  });
  try {
    await page.frameLocator(".frame").getByPlaceholder("7").fill("42");
    await page.waitForFunction(
      (key) => sessionStorage.getItem(key)?.includes("42"),
      `austere:form:${ids.B}`,
    );
    const link = await listed(page, "B");
    await link.hover();
    await ahead.getByText("This is page B").waitFor({ state: "attached", timeout: 15_000 });
    assert.equal(new URL(page.url()).pathname, "/", "a hover opens nothing");
    await link.click();
    await shows(page, "B");
    assert.equal(loads, 1, "the frame drawn ahead is the one shown: nothing loads again");
    assert.equal(await page.frameLocator(".frame").getByPlaceholder("7").inputValue(), "42");
    assert.equal(await page.locator("iframe").count(), 1);
    // It takes notes as any page's frame does.
    await page.frameLocator(".frame").getByText("Something else on B").click();
    await page.frameLocator(".frame").getByRole("textbox").last().waitFor();
    await sameDocument(page);
  } finally {
    await page.context().close();
  }
});

test("a page that changes after it was drawn ahead opens as it is now", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await openApp("A");
  const file = path.join(WORK, "C.html");
  const was = fs.readFileSync(file, "utf8");
  try {
    const link = await listed(page, "C");
    await link.hover();
    await page
      .frameLocator("iframe:not(.frame)")
      .getByText("This is page C")
      .waitFor({ state: "attached", timeout: 15_000 });
    fs.writeFileSync(file, was.replace("Something else on C", "A newer line on C"));
    await page.waitForTimeout(500);
    await link.click();
    await page.frameLocator(".frame").getByText("A newer line on C").waitFor({ timeout: 10_000 });
  } finally {
    fs.writeFileSync(file, was);
    await page.context().close();
  }
});

test("a page with code of its own is not drawn ahead: a hover runs none of it", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const file = writePage("Own");
  fs.writeFileSync(
    file,
    fs.readFileSync(file, "utf8").replace("</head>", "<script>window.own = 1</script></head>"),
  );
  const { session } = await api<{ session: { id: string } }>("/api/open", { file });
  ids.Own = session.id;
  const page = await openApp("A");
  try {
    const link = await listed(page, "Own");
    const read = page.waitForResponse((r) => r.url().includes(`/s/${session.id}/boot?preload=1`));
    await link.hover();
    await read;
    await page.waitForTimeout(300);
    assert.equal(await page.locator("iframe").count(), 0);
    await link.click();
    await shows(page, "Own");
  } finally {
    await page.context().close();
  }
});

test("a note goes to the page it was written on, and the next page does not show it", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await openApp("A");
  try {
    await go(page, "C");
    const note = "Only for page C";
    await page.locator(".composer-input").fill(note);
    await page.locator(".composer-input").press("Enter");
    await page.locator(".panel").getByText(note).first().waitFor({ timeout: 10_000 });
    await go(page, "A");
    await page.locator(".agent-dot").waitFor();
    assert.equal(
      await page.locator(".panel").getByText(note).count(),
      0,
      "page A shows no note of C",
    );
    await go(page, "C");
    await page.locator(".panel").getByText(note).first().waitFor({ timeout: 10_000 });
    await sameDocument(page);
  } finally {
    await page.context().close();
  }
});

test("the list and a page are one document; a link to a part opens the page with no reload", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await openApp("A");
  try {
    await listed(page, "B");
    assert.equal(
      await page.evaluate(() => document.documentElement.className.includes("route-hub")),
      true,
    );
    assert.equal(await page.locator("iframe.frame").count(), 0, "the page's frame is gone with it");
    await sameDocument(page);
    // A search hit's link: /hub/open/<id>?part=<statement> becomes the page, at that part.
    await page.evaluate((id) => {
      const a = document.createElement("a");
      a.href = `/hub/open/${id}?part=more`;
      a.textContent = "hit";
      document.querySelector("#content")?.append(a);
      // Focused, as a keyboard or a pointer leaves it: the link goes with the list.
      a.focus();
      a.click();
    }, ids.B);
    await shows(page, "B");
    assert.equal(new URL(page.url()).pathname, `/s/${ids.B}`);
    await sameDocument(page);
    // What had focus went with the list: the page takes it, and a screen reader hears the page's name.
    await page.waitForFunction(() => document.activeElement?.id === "content");
    await page.waitForFunction(
      () => document.querySelector('[role="status"][aria-live="polite"]')?.textContent === "Page B",
    );
  } finally {
    await page.context().close();
  }
});

test("a fragment command for the page already open still acts", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await openApp("A");
  try {
    // Share… as a row of the list links it (/hub/open/<id>#share): the Share section comes into view.
    await page.evaluate((id) => {
      const a = document.createElement("a");
      a.href = `/hub/open/${id}#share`;
      document.body.append(a);
      a.click();
    }, ids.A);
    await page.waitForFunction(() => document.activeElement?.id === "panel-share");
    assert.equal(new URL(page.url()).pathname, `/s/${ids.A}`);
    await sameDocument(page);
  } finally {
    await page.context().close();
  }
});

test("each route's rules stay on its own markup; a frame that names no colour scheme is not painted white", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await openApp("A");
  try {
    // A page before its runtime names a scheme: transparent over the dark page, not an opaque white canvas.
    assert.equal(
      await page.locator("iframe.frame").evaluate((f) => getComputedStyle(f).colorScheme),
      "light",
    );
    // The review page fills the window and does not scroll; its .main is the frame-and-panel grid.
    const review = await page.evaluate(() => ({
      overflow: getComputedStyle(document.body).overflow,
      main: getComputedStyle(document.querySelector(".app .main") as Element).display,
    }));
    assert.deepEqual(review, { overflow: "hidden", main: "grid" });
    await listed(page, "A");
    // The list scrolls with the window.
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.body).overflow), "hidden");
  } finally {
    await page.context().close();
  }
});
