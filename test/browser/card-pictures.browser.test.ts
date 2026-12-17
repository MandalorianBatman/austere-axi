// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): a card posted with `--picture` draws its
// pictures in the sandboxed frame, which sends no cookie, both in the grid and focused, as wide as the card's body.
// A PictureGroup is a lead, thumbnails and a "+N" tile, a BeforeAfter pair says which side is which, and on a
// focused card a click or Enter opens any picture in the hub's viewer.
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

/** Posts a card whose pictures are copies of the fixtures under `names`, the odd ones the small icon. */
function post(title: string, names: string[], body: string): void {
  const files = names.map((name, i) => {
    const file = path.join(STATE, name);
    fs.copyFileSync(PICTURES[i % 2]!, file);
    return file;
  });
  const posted = spawnSync(
    process.execPath,
    // prettier-ignore
    ["src/cli/main.ts", "card", "post", "--title", title, "--action", "Ship", ...files.flatMap((p) => ["--picture", p]), "--body", "-"],
    { env, input: body, encoding: "utf8" },
  );
  assert.equal(posted.status, 0, posted.stdout + posted.stderr);
}

/** The cards view in a new context, signed in. */
async function cardsView(width: number): Promise<{ page: Page; close(): Promise<void> }> {
  const login = spawnSync(process.execPath, ["src/cli/main.ts", "login"], {
    env: { ...env, AUSTERE_AXI_NO_OPEN: "1" },
    encoding: "utf8",
  });
  const code = /login=([\w-]+)/.exec(login.stdout)![1];
  const context = await browser.newContext({ viewport: { width, height: 700 } });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/?view=cards&login=${code}`);
  return { page, close: () => context.close() };
}

/** The focused card's frame, once its pictures are in and it has stopped growing: a press before that misses. */
async function focused(page: Page, title: string) {
  await page.locator("[data-card]", { hasText: title }).click({ position: { x: 20, y: 14 } });
  await pictures(page, ".cf-body iframe");
  return page.frameLocator(".cf-body iframe");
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
  const { page, close } = await cardsView(1440);
  try {
    const drawn = [
      { natural: 1200, whole: true },
      { natural: 192, whole: true },
    ];
    assert.deepEqual(await pictures(page, ".cc-body iframe"), drawn, "grid");
    await page.locator("[data-card]").click({ position: { x: 20, y: 14 } });
    assert.deepEqual(await pictures(page, ".cf-body iframe"), drawn, "focused");
  } finally {
    await close();
  }
});

test("a group is a lead, thumbnails and a +N tile, and the viewer pages all the card's pictures", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const names = [1, 2, 3, 4, 5, 6, 7].map((n) => `step-${n}.png`);
  post(
    "Seven steps",
    [...names, "added.png"],
    `root = Stack([g, added])
g = PictureGroup([p1, p2, p3, p4, p5, p6, p7], "The export, step by step")
${names.map((n, i) => `p${i + 1} = Image("Step ${i + 1}", "${n}")`).join("\n")}
added = BeforeAfter(null, Image("The new budgets page", "added.png"), "Budgets page")
`,
  );
  const { page, close } = await cardsView(900);
  try {
    // In the grid the group is laid out the same, and nothing there says it can be pressed: the card opens instead.
    const card = page.locator("[data-card]", { hasText: "Seven steps" });
    await card.scrollIntoViewIfNeeded();
    const grid = card.frameLocator("iframe");
    const counted = grid.locator(".austere-pictures-set[data-austere-thumbs] > button");
    await counted.waitFor();
    assert.equal(await grid.locator("[role=button], [aria-haspopup], img[tabindex]").count(), 0);
    assert.equal(
      await counted.evaluate((b: HTMLElement) => {
        b.focus();
        return document.activeElement === b;
      }),
      false,
      "the +N tile takes no focus in the grid",
    );
    const frame = await focused(page, "Seven steps");
    const lead = frame.getByRole("button", { name: "Step 1" });
    await lead.waitFor();
    const sandbox = (await page.locator(".cf-body iframe").getAttribute("sandbox"))!.split(" ");
    assert.ok(!sandbox.includes("allow-same-origin"), `the frame's sandbox: ${sandbox.join(" ")}`);
    const sizes = await frame.locator(".austere-pictures-set img").evaluateAll((imgs) =>
      imgs.map((i) => {
        const { width, height } = i.getBoundingClientRect();
        return `${Math.round(width)}x${Math.round(height)}`;
      }),
    );
    assert.ok(Number(sizes[0]!.split("x")[1]) <= 360, `lead ${sizes[0]}`);
    // Five thumbnails; the seventh picture is counted, not drawn.
    assert.deepEqual(sizes.slice(1), [...Array(5).fill("88x60"), "1x1"]);
    const tile = frame.getByRole("button", { name: "1 more picture" });

    const viewer = page.getByRole("dialog", { name: "Seven steps" }).and(page.locator(".pv"));
    const place = viewer.locator(".pv-place");
    const caption = viewer.locator(".pv-caption");
    const hint = viewer.locator(".pv-hint");
    // Its layout width: the dialog's opening animation scales what a bounding box would measure.
    const shown = () =>
      viewer.locator(".pv-picture img").evaluate((i) => (i as HTMLImageElement).offsetWidth);
    await lead.click();
    await place.getByText("1 / 8", { exact: true }).waitFor();
    assert.equal(await caption.textContent(), "Step 1");
    // 1200 wide in a 900 window: fitted, then 1:1 by Z and back by a click.
    await hint.getByText("1200 × 630 · fitted · click or Z for 1:1").waitFor();
    assert.ok((await shown()) < 900);
    await page.keyboard.press("z");
    await hint.getByText("1:1 · drag or scroll to move").waitFor();
    assert.equal(await shown(), 1200);
    await viewer.locator(".pv-picture").click({ position: { x: 100, y: 100 } });
    await hint.getByText("fitted").waitFor();
    await page.keyboard.press("ArrowRight");
    await place.getByText("2 / 8", { exact: true }).waitFor();
    await hint.getByText("shown at its own size").waitFor();
    await page.keyboard.press("End");
    await place.getByText("8 / 8 · New").waitFor();
    assert.equal(await caption.textContent(), "The new budgets page");
    // Paging by the buttons to the end keeps the focus on the button, and the keys working.
    await page.keyboard.press("ArrowLeft");
    await viewer.getByRole("button", { name: "Next picture" }).click();
    await place.getByText("8 / 8 · New").waitFor();
    // Two frames on, for the browser has then moved the focus off a button that went out of use.
    const held = await viewer.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => done(document.activeElement?.getAttribute("aria-label"))),
          ),
        ),
    );
    assert.equal(held, "Next picture");
    await page.keyboard.press("ArrowLeft");
    await place.getByText("7 / 8", { exact: true }).waitFor();
    await page.keyboard.press("Home");
    await place.getByText("1 / 8", { exact: true }).waitFor();
    // A drag that starts on the picture and ends beside it does not close the viewer.
    const box = (await viewer.locator(".pv-picture").boundingBox())!;
    const stage = (await viewer.locator(".pv-stage").boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, stage.y + stage.height - 2);
    await page.mouse.up();
    await page.keyboard.press("ArrowRight");
    await place.getByText("2 / 8", { exact: true }).waitFor();
    await page.keyboard.press("Home");
    // Esc leaves the viewer alone, back on the picture that opened it.
    await page.keyboard.press("Escape");
    await viewer.waitFor({ state: "hidden" });
    await lead.and(frame.locator(":focus")).waitFor();

    await tile.click();
    await place.getByText("7 / 8", { exact: true }).waitFor();
    await viewer.getByRole("button", { name: "Close the viewer" }).click();
    await frame.getByRole("button", { name: "Step 3" }).press("Enter");
    await place.getByText("3 / 8", { exact: true }).waitFor();
    // Keys go to the viewer only once it holds the focus; until then they reach the card's frame.
    await viewer.locator(".pv-picture").and(page.locator(":focus")).waitFor();
    await page.keyboard.press("Escape");
    await viewer.waitFor({ state: "hidden" });

    // While annotating, a press on a picture is a note's, not the viewer's.
    await page.getByRole("button", { name: /^Annotate/ }).click();
    // The mode reaches the frame by message: a press before it lands is still a pointer's.
    await frame.locator("html.austere-annotating").waitFor();
    // The browser sends a pointer into the sandboxed frame by hit-test data that lags a frame behind the frame's layout
    // (the viewer has just closed): a single move can land on the frame's element and reach no one inside. A pointer
    // that keeps moving gets there, and the annotator outlining the picture says it has.
    await lead.scrollIntoViewIfNeeded();
    const at = (await lead.boundingBox())!;
    await page.mouse.move(at.x + 8, at.y + 8);
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2, { steps: 20 });
    await frame.locator(".austere-hover:not([hidden])").waitFor();
    await lead.click();
    await frame.locator("[data-austere-ui] textarea").waitFor();
    assert.equal(await viewer.count(), 0);
  } finally {
    await close();
  }
});

test("a Before and After pair sits side by side, and the viewer names each side", async (t) => {
  if (skipReason) return t.skip(skipReason);
  post(
    "One view both ways",
    // The pair's two are the same size (every other file is the small icon).
    ["before.png", "icon.webp", "after.png"],
    `root = Stack([pair])
pair = BeforeAfter(Image("The page without export", "before.png"), Image("The page with export", "after.png"), "Spending page")
`,
  );
  const { page, close } = await cardsView(1440);
  try {
    const frame = await focused(page, "One view both ways");
    const after = frame.getByRole("button", { name: "The page with export" });
    await after.waitFor();
    const [left, right] = await Promise.all(
      [frame.getByRole("button", { name: "The page without export" }), after].map((l) =>
        l.boundingBox(),
      ),
    );
    assert.ok(right!.x >= left!.x + left!.width, "After is beside Before");
    await after.click();
    const viewer = page.locator(".pv");
    await viewer.locator(".pv-place").getByText("2 / 2 · After").waitFor();
    // 1:1 and the place in the picture hold at the first flip to the other side, which is not yet shown.
    await viewer.locator(".pv-hint").getByText("fitted").waitFor();
    await page.keyboard.press("z");
    await viewer.locator(".pv-hint").getByText("1:1").first().waitFor();
    const stage = viewer.locator(".pv-stage");
    const place = () => stage.evaluate((s) => [s.scrollLeft, s.scrollTop]);
    await stage.evaluate((s) => s.scrollTo(0, 30));
    assert.deepEqual(await place(), [0, 30]);
    await page.keyboard.press("ArrowLeft");
    await viewer.locator(".pv-place").getByText("1 / 2 · Before").waitFor();
    await viewer.locator(".pv-hint").getByText("1:1 · drag or scroll to move").waitFor();
    assert.deepEqual(await place(), [0, 30]);
    // On a phone the arrows cover no part of the picture.
    await page.keyboard.press("z");
    await page.setViewportSize({ width: 390, height: 700 });
    await viewer.locator(".pv-hint").getByText("fitted").waitFor();
    const under = await viewer.evaluate((v) => {
      const picture = v.querySelector(".pv-stage")!.getBoundingClientRect();
      return [...v.querySelectorAll(".pv-prev, .pv-next")].map(
        (b) => b.getBoundingClientRect().top >= picture.bottom,
      );
    });
    assert.deepEqual(under, [true, true]);
  } finally {
    await close();
  }
});

test("a group with a picture that cannot open shows every picture whole", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const names = [1, 2, 3, 4, 5, 6, 7].map((n) => `shot-${n}.png`);
  const inline = `data:image/webp;base64,${fs.readFileSync(PICTURES[1]!).toString("base64")}`;
  post(
    "One from elsewhere",
    names,
    `root = Stack([g])
g = PictureGroup([${names.map((_, i) => `p${i}`).join(", ")}, last])
${names.map((n, i) => `p${i} = Image("Shot ${i + 1}", "${n}")`).join("\n")}
last = Image("The inline one", "${inline}")
`,
  );
  const { page, close } = await cardsView(900);
  try {
    const frame = await focused(page, "One from elsewhere");
    const widths = await frame
      .locator(".austere-pictures-set img")
      .evaluateAll((imgs) => imgs.map((i) => Math.round(i.getBoundingClientRect().width)));
    // The small icons at their own size at least: none a thumbnail, none clipped away.
    assert.equal(widths.length, 8);
    assert.ok(
      widths.every((w) => w >= 192),
      `widths ${widths.join(" ")}`,
    );
    assert.ok(!(await frame.locator(".austere-pictures-more").isVisible()));
  } finally {
    await close();
  }
});
