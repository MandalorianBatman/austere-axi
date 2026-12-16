// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): a card posted with `--picture` draws its
// pictures in the sandboxed frame, which sends no cookie, both in the grid and focused, as wide as the card's body.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { waitForHealth } from "../health.ts";
import { freePort } from "../port.ts";

const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-card-pictures-"));
const PICTURES = [
  path.resolve("docs/social-preview.png"),
  path.resolve("test/fixtures/cards/hub.webp"),
];
let port: number;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined;
let env: NodeJS.ProcessEnv;

before(async () => {
  for (const f of ["austere.js", "chrome/shell.js"]) {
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
  env = {
    ...process.env,
    AUSTERE_AXI_STATE_DIR: STATE,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_TAILSCALE: "1",
    OPENUI_TELEMETRY_DISABLED: "1",
  };
  delete env.FM_HOME;
  server = spawn(process.execPath, ["src/cli/main.ts", "server", "--port", String(port)], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  await waitForHealth(port, server);
});

after(async () => {
  await browser?.close();
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = new Promise((r) => server.once("exit", r));
    server.kill();
    await exited;
  }
  fs.rmSync(STATE, { recursive: true, force: true });
});

/** Each picture of the card body in `frame`: whether it decoded, and whether it is as wide as it should be. */
async function pictures(page: Page, frame: string): Promise<{ natural: number; whole: boolean }[]> {
  const inner = (await (await page.waitForSelector(frame)).contentFrame())!;
  await inner.waitForSelector("img");
  await inner.waitForFunction(() => [...document.images].every((i) => i.complete), null, {
    timeout: 5000,
  });
  // The frame takes the page's height over several messages: measure once it has stopped moving.
  await inner.waitForFunction(
    () =>
      new Promise<boolean>((done) => {
        const h = innerHeight;
        setTimeout(() => done(innerHeight === h), 500);
      }),
  );
  return inner.evaluate(() =>
    [...document.images].map((i) => {
      // The nearest ancestor with a box of its own (a wrapper with `display: contents` has no width).
      let column = i.parentElement!;
      while (!column.clientWidth) column = column.parentElement!;
      // As wide as the body's column, unless that would make it taller than 560 px.
      const ratio = i.naturalWidth / i.naturalHeight;
      const want = Math.min(column.clientWidth, 560 * ratio);
      return {
        natural: i.naturalWidth,
        whole: Math.abs(i.getBoundingClientRect().width - want) <= 1,
      };
    }),
  );
}

test("a card's pictures are drawn in the grid and focused", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const posted = spawnSync(
    process.execPath,
    // prettier-ignore
    ["src/cli/main.ts", "card", "post", "--title", "Ship the preview?", "--action", "Ship", ...PICTURES.flatMap((p) => ["--picture", p]), "--body", "-"],
    {
      env,
      input:
        'root = Stack([why, a, b])\nwhy = TextContent("The new preview, then the icon.")\na = Image("The social preview", "social-preview.png")\nb = Image("The icon", "hub.webp")\n',
      encoding: "utf8",
    },
  );
  assert.equal(posted.status, 0, posted.stdout + posted.stderr);
  const login = spawnSync(process.execPath, ["src/cli/main.ts", "login"], {
    env: { ...env, AUSTERE_AXI_NO_OPEN: "1" },
    encoding: "utf8",
  });
  const code = /login=([\w-]+)/.exec(login.stdout)![1];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/?view=cards&login=${code}`);
    const drawn = [
      { natural: 1200, whole: true },
      { natural: 192, whole: true },
    ];
    assert.deepEqual(await pictures(page, ".cc-body iframe"), drawn, "grid");
    await page.locator("[data-card]").click({ position: { x: 20, y: 14 } });
    assert.deepEqual(await pictures(page, ".cf-body iframe"), drawn, "focused");
  } finally {
    await context.close();
  }
});
