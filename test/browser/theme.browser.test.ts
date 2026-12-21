// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): the light theme. Settings → Appearance
// switches the hub to Light at once and the server keeps it; the hub and the owner's review page then start light
// before any script, and the page in the frame follows; System follows the browser's setting live; a door page
// follows the browser's setting. Colours are compared as painted (a computed color-mix() is not a plain rgb()) with
// the theme files' values (src/theme/), resolved for the mode. Set HUB_SHOTS to a folder to keep screenshots.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { ownerKey } from "../../src/cli/invites.ts";
import { parseTheme, resolve as resolveTheme, type Mode } from "../../src/theme/theme.ts";
import { color, deltaE, hex, type Rgba } from "../lib/color.ts";
import { freePort } from "../port.ts";
import { waitForHealth } from "../health.ts";

const STATE = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "austere-theme-browser-state-")),
);
const WORK = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-theme-browser-work-")));
const CLI = path.resolve("src/cli/main.ts");
const KEY = ownerKey(STATE);
let port: number;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined;
let pageId = "";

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
        "x-austere-key": KEY,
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

async function shot(page: Page, name: string) {
  if (process.env.HUB_SHOTS)
    await page.screenshot({ path: path.join(process.env.HUB_SHOTS, `${name}.png`) });
}

/** A signed-in owner tab at `url` (a hub or review path), the browser set to `scheme`. */
async function ownerTab(url: string, scheme: "dark" | "light") {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    colorScheme: scheme,
  });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  const { data } = await call<{ code: string }>("POST", "/api/login", {});
  await page.goto(
    `http://127.0.0.1:${port}${url}${url.includes("?") ? "&" : "?"}login=${data.code}`,
  );
  return { page, context, problems };
}

const readTheme = (file: string) => fs.readFileSync(path.join("src/theme", file), "utf8");
const THEME = parseTheme(readTheme("tweakcn.css"), readTheme("derived.css"));
const RESOLVED = { dark: resolveTheme(THEME, "dark"), light: resolveTheme(THEME, "light") };

/**
 * In the page: each CSS colour (a var() or a computed value such as `color(srgb …)` or `oklab(…)`) as 0..255 RGBA,
 * painted on a canvas. `"body"` is the body's background.
 */
function paint(colours: string[]): number[][] {
  const probe = document.createElement("i");
  document.body.append(probe);
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) throw new Error("no 2d canvas");
  const out = colours.map((c) => {
    probe.style.color = c === "body" ? getComputedStyle(document.body).backgroundColor : c;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = getComputedStyle(probe).color;
    ctx.fillRect(0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data];
  });
  probe.remove();
  return out;
}

/** A theme variable's resolved value in `mode`, as the colour a browser paints. */
function themeColour(mode: Mode, name: string): Rgba {
  const value = RESOLVED[mode].get(name);
  assert.ok(value !== undefined, `the theme defines ${name}`);
  return color(value);
}

/** A painted colour is the theme's `name` in `mode` (within 8-bit rounding). */
function assertColour(painted: number[], mode: Mode, name: string, what = name): void {
  const got: Rgba = {
    r: painted[0] / 255,
    g: painted[1] / 255,
    b: painted[2] / 255,
    a: painted[3] / 255,
  };
  const want = themeColour(mode, name);
  const d = deltaE(got, want);
  assert.ok(
    d < 1,
    `${what} (${mode}): painted ${hex(got)}, the theme's ${name} is ${hex(want)} (deltaE ${d.toFixed(2)})`,
  );
}

/** The theme the page shows, and the painted colours that tell the modes apart. */
async function colours(page: Page) {
  const [theme, scheme] = await page.evaluate(() => [
    document.documentElement.dataset.theme,
    getComputedStyle(document.documentElement).colorScheme,
  ]);
  const [text, primary, body] = await page.evaluate(paint, [
    "var(--foreground)",
    "var(--primary)",
    "body",
  ]);
  return { theme, scheme, text, primary, body };
}

before(async () => {
  for (const f of ["austere.js", "chrome/chrome.js", "chrome/shell.js"]) {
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
    ...process.env,
    AUSTERE_AXI_STATE_DIR: STATE,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_TAILSCALE: "1",
    AUSTERE_AXI_LINK_HOST: "127.0.0.1",
    AUSTERE_AXI_CLOUD_URL: "http://127.0.0.1:9",
    AUSTERE_AXI_NO_OPEN: "1",
    OPENUI_TELEMETRY_DISABLED: "1",
  };
  for (const name of [
    "PI_SESSION_ID",
    "PI_SESSION_FILE",
    "COPILOT_AGENT_SESSION_ID",
    "DSH_SESSION_ID",
  ])
    delete env[name];
  server = spawn(process.execPath, [CLI, "server", "--port", String(port)], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  await waitForHealth(port, server);
  const file = path.join(WORK, "plan.html");
  fs.writeFileSync(
    file,
    `<!doctype html><html><head><title>Plan</title><script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>
<body><script type="text/openui">
root = Stack([intro, code])
intro = TextContent("The plan")
code = CodeBlock("ts", "const a = 1;")
</script></body></html>`,
  );
  const r = await call<{ session: { id: string } }>("POST", "/api/open", { file });
  pageId = r.data.session.id;
});

after(async () => {
  await browser?.close();
  if (server && server.exitCode === null) {
    const exited = once(server, "exit");
    server.kill();
    await exited;
  }
  fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test("theme: Light from Settings shows at once, is kept, and the hub and the review page start light", async (t) => {
  if (skipReason) return t.skip(skipReason);
  // System on a dark browser: dark.
  const { page, context, problems } = await ownerTab("/?view=settings", "dark");
  try {
    await page.locator("#set-appearance").waitFor();
    let c = await colours(page);
    assert.deepEqual([c.theme, c.scheme], ["dark", "dark"]);
    assertColour(c.text, "dark", "--foreground");
    assertColour(c.body, "dark", "--page", "the hub's ground");
    assert.ok(await page.getByRole("radio", { name: "System" }).isChecked());

    await page.getByRole("radio", { name: "Light" }).click();
    c = await colours(page);
    assert.deepEqual(
      [c.theme, c.scheme],
      ["light", "light"],
      "Light shows before the server answers",
    );
    assertColour(c.text, "light", "--foreground");
    assertColour(c.primary, "light", "--primary");
    assertColour(c.body, "light", "--page", "the hub's ground");
    // Saved after a pause; the server's toast says so.
    await page.locator("[data-sonner-toast]", { hasText: "are light" }).waitFor();
    const settings = await page.evaluate(() =>
      fetch("/hub/api/settings").then(
        (r) => r.json() as Promise<{ appearance: { theme: string } }>,
      ),
    );
    assert.equal(settings.appearance.theme, "light");
    // A card's edge takes the light theme.
    const edge = await page
      .locator("#set-appearance")
      .evaluate((el) => getComputedStyle(el).borderTopColor);
    assertColour(
      (await page.evaluate(paint, [edge]))[0],
      "light",
      "--border-subtle",
      "the Settings card's edge",
    );
    await shot(page, "theme-settings-light");

    // The server writes the choice on <html>: light before any script runs.
    const html = await page.evaluate(() => fetch("/").then((r) => r.text()));
    assert.match(html, /<html lang="en" class="route-hub" data-theme="light">/);
    assert.match(html, /<meta name="color-scheme" content="light">/);
    await page.reload();
    await page.locator("#set-appearance").waitFor();
    assert.equal((await colours(page)).theme, "light");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }

  // The review page on a dark browser: light, and the page in the frame follows.
  const review = await ownerTab(`/s/${pageId}`, "dark");
  try {
    const frameEl = review.page.locator("iframe").first();
    await frameEl.waitFor();
    assert.match((await frameEl.getAttribute("src")) ?? "", /#austere-theme=light$/);
    const frame = review.page.frameLocator("iframe").first();
    await frame.locator(".austere-page").waitFor();
    const inside = await (await frameEl.elementHandle())?.contentFrame();
    assert.ok(inside, "the page's frame");
    assert.equal(
      await inside.evaluate(() => document.documentElement.dataset.austereTheme),
      "light",
    );
    const [bg, text, alias] = await inside.evaluate(paint, [
      "body",
      "var(--austere-theme-foreground)",
      "var(--austere-text)",
    ]);
    assertColour(bg, "light", "--page", "the frame's ground");
    assertColour(text, "light", "--foreground", "--austere-theme-foreground in the frame");
    assertColour(alias, "light", "--foreground", "--austere-text in the frame");
    const c = await colours(review.page);
    assert.equal(c.theme, "light");
    assertColour(c.body, "light", "--card", "the review page's ground");
    await shot(review.page, "theme-review-light");
    assert.deepEqual(review.problems, []);
  } finally {
    await review.context.close();
  }
});

test("theme: System follows the browser live, and the frame with it", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context } = await ownerTab("/?view=settings", "light");
  try {
    await page.locator("#set-appearance").waitFor();
    await page.getByRole("radio", { name: "System" }).click();
    await page.locator("[data-sonner-toast]", { hasText: "follow this computer" }).waitFor();
    assert.equal((await colours(page)).theme, "light", "a light browser");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    assertColour((await colours(page)).body, "dark", "--page", "the hub's ground");
  } finally {
    await context.close();
  }

  // Before any script: the stylesheet alone answers "system" from the browser's setting.
  const bare = await browser.newContext({ colorScheme: "light", javaScriptEnabled: false });
  try {
    const p = await bare.newPage();
    const { data } = await call<{ code: string }>("POST", "/api/login", {});
    await p.goto(`http://127.0.0.1:${port}/?login=${data.code}`);
    const c = await colours(p);
    assert.deepEqual([c.theme, c.scheme], ["system", "light"]);
    assertColour(c.text, "light", "--foreground");
  } finally {
    await bare.close();
  }

  const review = await ownerTab(`/s/${pageId}`, "light");
  try {
    const frame = review.page.frameLocator("iframe").first();
    await frame.locator(".austere-page").waitFor();
    const theme = () =>
      frame.locator("html").evaluate((el) => (el as HTMLElement).dataset.austereTheme);
    assert.equal(await theme(), "light");
    await review.page.emulateMedia({ colorScheme: "dark" });
    await review.page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    for (let i = 0; i < 50 && (await theme()) !== "dark"; i++)
      await new Promise((r) => setTimeout(r, 50));
    assert.equal(await theme(), "dark", "the frame follows over the bridge");
  } finally {
    await review.context.close();
  }
});

test("theme: a door page follows the browser's setting", async (t) => {
  if (skipReason) return t.skip(skipReason);
  for (const scheme of ["dark", "light"] as const) {
    const context = await browser.newContext({ colorScheme: scheme });
    try {
      const page = await context.newPage();
      // No owner cookie: the page's door.
      const res = await page.goto(`http://127.0.0.1:${port}/s/${pageId}`);
      assert.ok(res && res.status() >= 400, "refused at the door");
      const [bg] = await page.evaluate(paint, ["body"]);
      assertColour(bg, scheme, "--background", "the door page's ground");
    } finally {
      await context.close();
    }
  }
});

test("theme: the top bar's switch goes light ↔ dark at once, is kept, and Settings → Appearance shows it", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab("/?view=settings", "light");
  // What the server holds, read again until it is `want` (the switch saves without a pause).
  const saved = (want: string) =>
    page.waitForFunction(
      (w) =>
        fetch("/hub/api/settings")
          .then((r) => r.json() as Promise<{ appearance: { theme: string } }>)
          .then((s) => s.appearance.theme === w),
      want,
      { polling: 100, timeout: 5000 },
    );
  try {
    // Start from Dark on a light browser, so the switch's first click is a change both ways round.
    await page.evaluate(() =>
      fetch("/hub/api/settings/appearance", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ theme: "dark" }),
      }),
    );
    await page.reload();
    await page.locator("#set-appearance").waitFor();
    const toLight = page
      .locator("#topbar")
      .getByRole("button", { name: "Switch to the light theme" });
    await toLight.waitFor();
    assert.equal((await colours(page)).theme, "dark");

    await toLight.click();
    assert.equal((await colours(page)).theme, "light", "it shows before the server answers");
    assert.ok(
      await page.getByRole("radio", { name: "Light" }).isChecked(),
      "Settings shows the choice",
    );
    await saved("light");
    const toDark = page
      .locator("#topbar")
      .getByRole("button", { name: "Switch to the dark theme" });
    await toDark.click();
    assert.equal((await colours(page)).theme, "dark");
    assert.ok(await page.getByRole("radio", { name: "Dark" }).isChecked());
    await saved("dark");

    // Settings still saves after the switch: System is not the choice the server holds, so it goes out.
    await page.getByRole("radio", { name: "System" }).click();
    await saved("system");
    assert.equal((await colours(page)).theme, "light", "System on a light browser");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }

  // The review page's top bar has the switch too.
  const review = await ownerTab(`/s/${pageId}`, "dark");
  try {
    await review.page
      .locator("#topbar")
      .getByRole("button", { name: "Switch to the light theme" })
      .waitFor();
    assert.deepEqual(review.problems, []);
  } finally {
    await review.context.close();
  }
});

/** Sets the owner's theme from inside \`page\`, as Settings does. */
const setTheme = (page: Page, theme: string) =>
  page.evaluate(
    (th) =>
      fetch("/hub/api/settings/appearance", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ theme: th }),
      }).then((r) => r.status),
    theme,
  );

test("theme: on the review page, a save the server refuses puts the theme back and the toast says why", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab(`/s/${pageId}`, "light");
  try {
    assert.equal(await setTheme(page, "dark"), 200);
    await page.reload();
    const toLight = page
      .locator("#topbar")
      .getByRole("button", { name: "Switch to the light theme" });
    await toLight.waitFor();
    assert.equal((await colours(page)).theme, "dark");
    // The server stops taking it: the click shows light, the refusal brings dark back and says so where the top bar
    // speaks (the app's toast: the bar is the same on the hub and on a page).
    await page.route("**/hub/api/settings/appearance", (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "the disk is full" }),
      }),
    );
    await toLight.click();
    await page.locator("[data-sonner-toast]", { hasText: "Could not keep the theme." }).waitFor();
    assert.equal((await colours(page)).theme, "dark", "the kept theme comes back");
    await page.unroute("**/hub/api/settings/appearance");
    assert.deepEqual(problems, []);
  } finally {
    await setTheme(page, "system").catch(() => {});
    await context.close();
  }
});

test("theme: a pick in Settings is kept when the owner leaves Settings before the pause ends", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab("/?view=settings", "dark");
  try {
    assert.equal(await setTheme(page, "system"), 200);
    await page.reload();
    await page.locator("#set-appearance").waitFor();
    await page.getByRole("radio", { name: "Light" }).click();
    // Straight to the Pages tab, inside Settings' 400ms pause: Settings goes away, the pick still goes out.
    await page.locator("#topbar .tb-menu").click();
    await page.locator('[role="menu"] [data-view="pages"]').click();
    await page.locator("#set-appearance").waitFor({ state: "detached" });
    await page.waitForFunction(
      () =>
        fetch("/hub/api/settings")
          .then((r) => r.json() as Promise<{ appearance: { theme: string } }>)
          .then((s) => s.appearance.theme === "light"),
      undefined,
      { polling: 100, timeout: 5000 },
    );
    await page.reload();
    await page.locator("#topbar").waitFor();
    assert.equal((await colours(page)).theme, "light", "kept: the next load starts light");
    assert.deepEqual(problems, []);
  } finally {
    await setTheme(page, "system").catch(() => {});
    await context.close();
  }
});

/**
 * Settings on a light browser, the owner's theme `from`, and the page's clock stopped, so a pick in Settings is saved
 * when the test says. `sent` lists each theme the page sends, as it reaches the server; `hold()` keeps the next one back
 * until the function it returns is called.
 */
async function appearance(from: string) {
  const tab = await ownerTab("/?view=settings", "light");
  const { page } = tab;
  assert.equal(await setTheme(page, from), 200);
  await page.reload();
  await page.locator("#set-appearance").waitFor();
  const sent: string[] = [];
  let held: Promise<void> | undefined;
  await page.route("**/hub/api/settings/appearance", async (route) => {
    sent.push((route.request().postDataJSON() as { theme: string }).theme);
    const gate = held;
    held = undefined;
    await gate;
    await route.continue();
  });
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  const isSave = (theme: string) => (r: { url(): string; postDataJSON(): unknown }) =>
    r.url().endsWith("/hub/api/settings/appearance") &&
    (r.postDataJSON() as { theme: string }).theme === theme;
  return {
    ...tab,
    sent,
    hold: () => {
      const gate = Promise.withResolvers<void>();
      held = gate.promise;
      return gate.resolve;
    },
    /** Settings' pause after a pick runs out. */
    pause: () => page.clock.runFor(400),
    radio: (name: string) => page.getByRole("radio", { name }),
    switchTo: (theme: string) =>
      page.locator("#topbar").getByRole("button", { name: `Switch to the ${theme} theme` }),
    /** The page sends this theme. */
    sends: (theme: string) => page.waitForRequest(isSave(theme)),
    /** The server's answer to a save of this theme. */
    answered: (theme: string) => page.waitForResponse((r) => isSave(theme)(r.request())),
    stored: () =>
      page.evaluate(() =>
        fetch("/hub/api/settings")
          .then((r) => r.json() as Promise<{ appearance: { theme: string } }>)
          .then((s) => s.appearance.theme),
      ),
  };
}

test("theme: the theme picked last in Settings is the one shown and kept, though the save before it is slow", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems, sent, hold, pause, radio, sends, answered, stored } =
    await appearance("system");
  try {
    // Dark's save is slow, and System is picked again while it runs.
    const release = hold();
    const dark = sends("dark");
    await radio("Dark").click();
    await pause();
    await dark;
    await radio("System").click();
    await pause();
    const system = answered("system");
    release();
    await system;
    assert.deepEqual(sent, ["dark", "system"], "System is saved after Dark");
    assert.equal(await stored(), "system");
    assert.ok(await radio("System").isChecked());
    assert.equal((await colours(page)).theme, "light", "System on a light browser");

    // Refused: the kept theme comes back, and the toast says why.
    await page.route(
      "**/hub/api/settings/appearance",
      (route) =>
        route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "the disk is full" }),
        }),
      { times: 1 },
    );
    await radio("Dark").click();
    await pause();
    await page.waitForFunction(
      () => document.querySelector("#set-theme-system")?.getAttribute("aria-checked") === "true",
    );
    assert.equal((await colours(page)).theme, "light", "the kept theme comes back");
    // The toast comes in on the page's next tick.
    await page.clock.runFor(1);
    await page.locator("[data-sonner-toast]", { hasText: "the disk is full" }).waitFor();

    await page.reload();
    await page.locator("#set-appearance").waitFor();
    assert.ok(await radio("System").isChecked(), "the next load starts in it");
    assert.deepEqual(problems, []);
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await setTheme(page, "system").catch(() => {});
    await context.close();
  }
});

test("theme: the top bar's switch and Settings save one at a time, so the theme picked last is the one kept", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems, sent, hold, pause, radio, switchTo, sends, answered, stored } =
    await appearance("system");
  try {
    // Two clicks on the switch, the first save slow: the second goes out after it, so it is the one kept.
    const release = hold();
    const dark = sends("dark");
    const saved = Promise.all([answered("dark"), answered("light")]);
    await switchTo("dark").click();
    await dark;
    await switchTo("light").click();
    release();
    await saved;
    assert.deepEqual(sent, ["dark", "light"], "Light is saved after Dark");
    assert.equal(await stored(), "light");
    assert.ok(await radio("Light").isChecked());
    assert.equal((await colours(page)).theme, "light");

    // System picked in Settings, and the switch clicked inside its pause: the switch's Dark is on screen, and Settings
    // sends nothing of its own when the pause runs out.
    await radio("System").click();
    const switched = answered("dark");
    await switchTo("dark").click();
    await switched;
    await pause();
    // The switch's next click goes out after anything Settings sent.
    const last = answered("light");
    await switchTo("light").click();
    await last;
    assert.deepEqual(sent, ["dark", "light", "dark", "light"], "Settings sent nothing");
    assert.equal(await stored(), "light");
    assert.ok(await radio("Light").isChecked());
    assert.deepEqual(problems, []);
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await setTheme(page, "system").catch(() => {});
    await context.close();
  }
});

test("theme: a boot theme that is no choice falls back to the page's data-theme", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { page, context, problems } = await ownerTab(`/s/${pageId}`, "dark");
  try {
    assert.equal(await setTheme(page, "light"), 200);
    // The page as a service might write it: <html data-theme="light">, and a boot \`theme\` the chrome does not know.
    let rewritten = false;
    await page.route(
      (url) => url.pathname === `/s/${pageId}`,
      async (route) => {
        const res = await route.fetch();
        const body = await res.text();
        rewritten =
          body.includes('<html lang="en" class="route-page" data-theme="light">') &&
          body.includes('"theme":"light"');
        await route.fulfill({
          response: res,
          body: body.replace('"theme":"light"', '"theme":"auto"'),
        });
      },
    );
    await page.reload();
    await page.locator("#topbar").waitFor();
    assert.ok(rewritten, "the boot carried the owner's light, rewritten to an unknown value");
    assert.equal(
      (await colours(page)).theme,
      "light",
      "the page's data-theme, not System on a dark browser",
    );
    assert.deepEqual(problems, []);
  } finally {
    await page.unrouteAll().catch(() => {});
    await setTheme(page, "system").catch(() => {});
    await context.close();
  }
});
