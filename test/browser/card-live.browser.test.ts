// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): a card posted again reaches the frames
// that show it as a new body in place, with no new frame navigation, in the grid and focused; an open fold and a
// picked choice stay; a changed picture is the one thing that loads the frame again.
// Source: the task "Card frames take a new body in place instead of reloading" (realtime cards plan, part card-frames).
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

const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-card-live-"));
const SOCIAL = path.resolve("docs/social-preview.png");
const ICON = path.resolve("test/fixtures/cards/hub.webp");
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

/** Posts (or posts again, by the task) a card; `pictures` are files given with --picture. */
function post(task: string, body: string, pictures: string[] = []): void {
  const r = spawnSync(
    process.execPath,
    // prettier-ignore
    ["src/cli/main.ts", "card", "post", "--title", `Live ${task}`, "--project", "live", "--task", task, "--action", "Ship", ...pictures.flatMap((p) => ["--picture", p]), "--body", "-"],
    { env, input: body, encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stdout + r.stderr);
}

async function signedIn(width = 1440): Promise<Page> {
  const login = spawnSync(process.execPath, ["src/cli/main.ts", "login"], {
    env: { ...env, AUSTERE_AXI_NO_OPEN: "1" },
    encoding: "utf8",
  });
  const code = /login=([\w-]+)/.exec(login.stdout)![1];
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/?view=cards&login=${code}`);
  return page;
}

/** How many times a card's page has been loaded into a frame so far. */
function loads(page: Page): () => number {
  let n = 0;
  page.on("framenavigated", (f) => {
    if (f !== page.mainFrame() && /\/hub\/card\/[a-f0-9]{12}(?:[/?#]|$)/.test(f.url())) n++;
  });
  return () => n;
}

const ONE = `root = Stack([intro, more, form])
intro = TextContent("First section.")
more = Accordion([AccordionItem("ev", "Evidence", [TextContent("Open me.")])], "closed")
form = Form("ask", Buttons([]), [q])
q = FormControl("Which way?", way)
way = RadioGroup("way", [a, b], null)
a = RadioItem("Left", "", "left")
b = RadioItem("Right", "", "right")
`;
const TWO =
  ONE.replace("[intro, more, form]", "[intro, more, form, extra]") +
  'extra = TextContent("Second section arrived.")\n';

test("a card posted again with one more section shows it in place, in the grid and focused", async (t) => {
  if (skipReason) return t.skip(skipReason);
  post("live-section", ONE);
  const page = await signedIn();
  try {
    const loaded = loads(page);
    const grid = page.frameLocator(".cc-body iframe").first();
    await grid.getByText("First section.").waitFor();
    assert.equal(loaded(), 1, "the grid frame loaded once");
    post("live-section", TWO);
    await grid.getByText("Second section arrived.").waitFor({ timeout: 8000 });
    assert.equal(loaded(), 1, "the grid frame took the section without loading again");

    await page.locator("[data-card]").first().locator(".cc-open").click();
    const dialog = page.getByRole("dialog");
    const body = dialog.frameLocator(".cf-body iframe");
    await body.getByText("Second section arrived.").waitFor();
    // Open the fold, pick a choice, then the card is posted again with a third section.
    // By key: a pointer click into the frame right after the dialog opens can be dropped by the browser.
    const evidence = body.getByRole("button", { name: "Evidence" });
    await evidence.focus();
    await evidence.press("Enter");
    await body.getByText("Open me.").waitFor({ state: "visible" });
    const right = body.getByRole("radio", { name: /Right/ });
    await right.focus();
    await right.press(" ");
    assert.ok(await right.isChecked(), "picked");
    const before = loaded();
    post(
      "live-section",
      TWO.replace("[intro, more, form, extra]", "[intro, more, form, extra, last]") +
        'last = TextContent("Third section arrived.")\n',
    );
    await body.getByText("Third section arrived.").waitFor({ timeout: 8000 });
    assert.equal(loaded(), before, "the open card took the section without loading again");
    assert.ok(await body.getByText("Open me.").isVisible(), "the fold stayed open");
    assert.ok(await right.isChecked(), "the choice stayed picked");
  } finally {
    await page.context().close();
  }
});

test("a card posted again with a different picture loads its frame again and shows the new picture", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const body = 'root = Stack([a])\na = Image("The picture", "pic.png")\n';
  const dir = fs.mkdtempSync(path.join(STATE, "pics-"));
  // The body names the picture; the bytes are what changes (the type is read from them, not from the name).
  const pic = path.join(dir, "pic.png");
  fs.copyFileSync(SOCIAL, pic);
  post("live-picture", body, [pic]);
  const page = await signedIn();
  try {
    const loaded = loads(page);
    // The frame is replaced while the picture changes: a read in between sees no frame, which is "not shown yet".
    const width = async (): Promise<number> => {
      try {
        const card = page.locator("[data-card]", { hasText: "Live live-picture" });
        const inner = await (await card.locator(".cc-body iframe").elementHandle())?.contentFrame();
        return (await inner?.evaluate(() => document.images[0]?.naturalWidth ?? 0)) ?? 0;
      } catch {
        return 0;
      }
    };
    await page.locator("[data-card]", { hasText: "Live live-picture" }).waitFor();
    await pollFor(async () => (await width()) === 1200);
    const first = loaded();
    fs.copyFileSync(ICON, pic);
    post("live-picture", body, [pic]);
    await pollFor(async () => (await width()) === 192);
    assert.ok(loaded() > first, "the frame loaded again");
    // The focused card shows the new picture too.
    await page.locator("[data-card]", { hasText: "Live live-picture" }).locator(".cc-open").click();
    const focused = page.getByRole("dialog").frameLocator(".cf-body iframe");
    await pollFor(
      async () =>
        (await focused
          .locator("img")
          .evaluate((i: HTMLImageElement) => i.naturalWidth)
          .catch(() => 0)) === 192,
    );
  } finally {
    await page.context().close();
  }
});

async function pollFor(ok: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 40; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.fail("not shown in 10 s");
}

// Optional (required: false): a required choice shows no pick, only its default tagged.
const DEFAULT = (pick: string) => `root = Stack([note, form])
note = TextContent("A default that changes.")
form = Form("ask", Buttons([]), [q])
q = FormControl("Which way?", way)
way = RadioGroup("way", [a, b], "${pick}", {required: false})
a = RadioItem("Left", "", "left")
b = RadioItem("Right", "", "right")
`;

test("a card posted again with another default shows it on a field nobody touched, in the grid and focused", async (t) => {
  if (skipReason) return t.skip(skipReason);
  post("live-default", DEFAULT("left"));
  const page = await signedIn();
  try {
    const loaded = loads(page);
    const card = page.locator("[data-card]", { hasText: "Live live-default" });
    const grid = card.frameLocator(".cc-body iframe");
    await grid.getByRole("radio", { name: /Left/ }).waitFor();
    await pollFor(async () => grid.getByRole("radio", { name: /Left/ }).isChecked());
    await card.locator(".cc-open").click();
    const open = page.getByRole("dialog").frameLocator(".cf-body iframe");
    await open.getByRole("radio", { name: /Left/ }).waitFor();
    const before = loaded();
    post("live-default", DEFAULT("right"));
    await pollFor(async () =>
      open
        .getByRole("radio", { name: /Right/ })
        .isChecked()
        .catch(() => false),
    );
    assert.equal(loaded(), before, "no frame loaded again");
    assert.ok(!(await open.getByRole("radio", { name: /Left/ }).isChecked()), "Left is off");
  } finally {
    await page.context().close();
  }
});

test("a card posted again while a pack is still loading in its frame shows the new body", async (t) => {
  if (skipReason) return t.skip(skipReason);
  // Progress is in the shadcn pack, which a page loads when its program calls it.
  const body = (text: string) => `root = Stack([note, bar])
note = TextContent("${text}")
bar = Progress(64, "Rows migrated")
`;
  post("live-pack", body("Pack card, first."));
  const login = spawnSync(process.execPath, ["src/cli/main.ts", "login"], {
    env: { ...env, AUSTERE_AXI_NO_OPEN: "1" },
    encoding: "utf8",
  });
  const code = /login=([\w-]+)/.exec(login.stdout)![1];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    // The pack arrives late: the frame has said hello but not ready when the card is posted again.
    let held = 0;
    await context.route(/\/packs\/[^/]+\/pack\.js/, async (route) => {
      held++;
      await new Promise((r) => setTimeout(r, 4000));
      await route.continue();
    });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/?view=cards&login=${code}`);
    await pollFor(async () => held > 0);
    post("live-pack", body("Pack card, second."));
    const card = page.locator("[data-card]", { hasText: "Live live-pack" });
    await card
      .frameLocator(".cc-body iframe")
      .getByText("Pack card, second.")
      .waitFor({ timeout: 15000 });
  } finally {
    await context.close();
  }
});

const PLAN = (careful: boolean) => `root = Stack([note, plan])
note = TextContent("A plan whose careful mark changes.")
plan = PlanStrip([p1])
p1 = PlanPart("The only part", [], ${careful})
`;

// The cards skill puts PlanStrip and TradeoffChart straight in a body, with no Form around them.
test("a card without a Form, posted again with another careful mark, shows it on a part nobody touched", async (t) => {
  if (skipReason) return t.skip(skipReason);
  post("live-plan", PLAN(false));
  const page = await signedIn();
  try {
    const loaded = loads(page);
    const card = page.locator("[data-card]", { hasText: "Live live-plan" });
    const grid = card.frameLocator(".cc-body iframe");
    await grid.getByRole("checkbox").waitFor();
    await card.locator(".cc-open").click();
    const open = page.getByRole("dialog").frameLocator(".cf-body iframe");
    await open.getByRole("checkbox").waitFor();
    assert.ok(!(await open.getByRole("checkbox").isChecked()), "starts without the careful mark");
    const before = loaded();
    post("live-plan", PLAN(true));
    await pollFor(async () =>
      open
        .getByRole("checkbox")
        .isChecked()
        .catch(() => false),
    );
    await pollFor(async () =>
      grid
        .getByRole("checkbox")
        .isChecked()
        .catch(() => false),
    );
    assert.equal(loaded(), before, "no frame loaded again");
  } finally {
    await page.context().close();
  }
});

// inlineProgram escapes "</" in the page, so a frame's served copy differs from the card's body as text.
test("a card whose body holds an HTML-like tag loads without a second draw or a changed outline", async (t) => {
  if (skipReason) return t.skip(skipReason);
  post(
    "live-escape",
    'root = Stack([note])\nnote = TextContent("Close it with </b> and <!-- x -->.")\n',
  );
  const page = await signedIn();
  try {
    const card = page.locator("[data-card]", { hasText: "Live live-escape" });
    const grid = card.frameLocator(".cc-body iframe");
    await grid.getByText("Close it with").waitFor();
    // The outline lasts 2.4 s and would show within a moment of the frame saying ready.
    for (let i = 0; i < 8; i++) {
      assert.equal(await grid.locator(".austere-flash").count(), 0, "no changed outline on a load");
      await new Promise((r) => setTimeout(r, 200));
    }
  } finally {
    await page.context().close();
  }
});

const OTHER = `root = Stack([note, form])
note = TextContent("Another question, with a default.")
form = Form("ask2", Buttons([]), [q])
q = FormControl("Which colour?", colour)
colour = RadioGroup("colour", [a, b], "red", {required: false})
a = RadioItem("Red", "", "red")
b = RadioItem("Blue", "", "blue")
`;

test("a card posted again with other questions is not ready because of a pick in the old body", async (t) => {
  if (skipReason) return t.skip(skipReason);
  post("live-lastfield", ONE);
  const page = await signedIn();
  try {
    const card = page.locator("[data-card]", { hasText: "Live live-lastfield" });
    await card.locator(".cc-open").click();
    const dialog = page.getByRole("dialog");
    const body = dialog.frameLocator(".cf-body iframe");
    const right = body.getByRole("radio", { name: /Right/ });
    await right.waitFor();
    await right.focus();
    await right.press(" ");
    await pollFor(async () => dialog.getByRole("button", { name: /Send now/ }).isEnabled());
    post("live-lastfield", OTHER);
    await body.getByText("Another question, with a default.").waitFor({ timeout: 8000 });
    await body.getByRole("radio", { name: /Red/ }).waitFor();
    await new Promise((r) => setTimeout(r, 1000));
    assert.ok(
      await dialog.getByRole("button", { name: /Send now/ }).isDisabled(),
      "nothing was picked in the new version, so nothing is ready to send",
    );
  } finally {
    await page.context().close();
  }
});
