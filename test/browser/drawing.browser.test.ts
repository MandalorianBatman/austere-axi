// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): where a click on a Drawing
// lands. Its click layer (an unseen copy of each part's shapes in paint order, each part's padding
// under all of it and over the fills that hold it) stands in for the parts: a click reaches the part
// drawn on top, a part's empty space and its painted shapes are one target, a line takes clicks along
// its length only, loose shapes take none, and a note's callout opens anywhere on its part. A part's
// own paint beats a neighbour's padding, a part's padding reaches over the fill it sits on and never a
// neighbour's, a dot on a line beats the line, what is not seen takes no click, and transforms are
// followed. A resize leaves the layer as it is, a drawing changed while not laid out is measured once
// it is, a live patch keeps an open note on its part and leaves no stand-in behind, and closing a
// when-cut Expand returns focus.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Frame, Page } from "playwright-core";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { htmlPage } from "../../scripts/lib/plugins.ts";
import { CDN_RUNTIME_URL } from "../../src/cli/artifact.ts";
import { ownerHeaders } from "../owner.ts";
import { freePort } from "../port.ts";
import { waitForHealth } from "../health.ts";
import { annotateMode } from "./annotate-mode.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const CLI = path.join(ROOT, "src/cli/main.ts");
const STATE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-drawing-state-")));
const WORK = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-drawing-work-")));
let port: number;
let server: ChildProcess;
let browser: Browser;
let skipReason: string | undefined;
let env: NodeJS.ProcessEnv;

interface PollItem {
  kind: string;
  note?: string;
  target?: string;
  detail?: { part?: string };
}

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
  env = {
    ...process.env,
    AUSTERE_AXI_STATE_DIR: STATE,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_TAILSCALE: "1",
    AUSTERE_AXI_NO_OPEN: "1",
    OPENUI_TELEMETRY_DISABLED: "1",
  };
  server = spawn(process.execPath, [CLI, "server", "--port", String(port)], {
    env,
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
  fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

/** A wireframe: a loose backdrop, a screen holding a sidebar, a panel, a diagonal arrow drawn last over both, two loose labels alike. */
const screens = (panel: boolean, early = false) =>
  `d = Drawing('<svg viewBox="0 0 680 280">
  <rect x="0" y="0" width="680" height="280"/>
  ${early ? '<g id="early"><rect x="600" y="240" width="20" height="20"/></g>' : ""}
  <g id="screen"><rect class="frame" x="20" y="20" width="300" height="200"/><g id="sidebar"><rect x="28" y="28" width="40" height="184"/></g><text x="170" y="120" text-anchor="middle">Screen</text></g>
  ${panel ? '<g id="panel"><rect class="frame" x="360" y="20" width="300" height="200"/></g>' : ""}
  <line id="jump" class="arr" x1="60" y1="200" x2="620" y2="40"/>
  <text x="100" y="262">blank</text><text x="400" y="262">blank</text>
</svg>')`;

/** A timeline with a dot on its id'd axis, rows that touch, an arrow with a drawn head across a screen, a dot drawn as a zero-length line. */
const MORE = `t = Drawing('<svg viewBox="0 0 680 200">
  <line id="axis" x1="20" y1="40" x2="660" y2="40"/>
  <g id="launch"><circle cx="150" cy="40" r="7"/></g>
  <g id="row1"><rect x="20" y="70" width="300" height="30"/></g>
  <g id="row2"><rect x="20" y="100" width="300" height="30"/></g>
  <g id="screenA"><rect class="frame" x="360" y="70" width="300" height="120"/></g>
  <g id="go"><line x1="380" y1="180" x2="640" y2="80"/><polygon points="640,80 628,82 634,92"/></g>
  <line id="dot" x1="100" y1="170" x2="100" y2="170" stroke-width="16" stroke-linecap="round"/>
</svg>')`;

/** Paint order and padding: a frame over a same-size card, a connector under its boxes, a rule between rows, a label over a mat, transformed lines. */
const PAINT = `u = Drawing('<svg viewBox="0 0 680 320">
  <g id="card"><rect x="20" y="20" width="200" height="100"/></g>
  <g id="selected"><rect class="frame" x="20" y="20" width="200" height="100"/></g>
  <line id="call" class="arr" x1="300" y1="70" x2="560" y2="70"/>
  <g id="client"><rect x="240" y="30" width="140" height="80"/></g>
  <g id="server"><rect x="480" y="30" width="140" height="80"/></g>
  <g id="rowA"><rect x="20" y="140" width="300" height="30"/></g>
  <g id="rowB"><rect x="20" y="170" width="300" height="30"/></g>
  <line id="rule" x1="20" y1="170" x2="320" y2="170"/>
  <line id="spine" x1="360" y1="150" x2="660" y2="150"/>
  <g id="ms"><circle cx="420" cy="150" r="5"/><text x="420" y="180" text-anchor="middle">Milestone label</text></g>
  <g id="mat"><rect x="360" y="200" width="300" height="100"/></g>
  <text id="price" x="380" y="240">$12</text>
  <g transform="translate(20 0)"><g id="moved"><line x1="0" y1="230" x2="100" y2="230"/></g></g>
  <g transform="scale(2 1)"><g id="scaled"><path d="M90 270 L150 270"/></g></g>
  <g id="loop"><polyline points="20,285 160,285 160,315 20,315 20,285"/></g>
  <g id="plate"><rect x="200" y="210" width="130" height="40"/><path id="flatZ" d="M210 230 L320 230 Z" stroke-width="2"/></g>
</svg>')`;

/**
 * Padding never over a neighbour's paint: a dot held by a frame drawn after the boxes, a pin where two
 * cards overlap, a menu drawn after a screen's body, rows with labels. Then what is not seen, a thin
 * divider rect, a path whose d was dropped, a frame drawn on top, a curve, a tspan that is a part.
 */
const NEIGHBOURS = (late: boolean) => `v = Drawing('<svg viewBox="0 0 680 380">
  <g id="api"><rect x="40" y="40" width="160" height="80"/></g>
  <g id="worker"><rect x="230" y="40" width="160" height="80"/></g>
  <g id="region"><rect class="frame" x="20" y="20" width="400" height="140"/></g>
  <g id="healthy"><circle cx="210" cy="80" r="5"/></g>
  <g id="cardA"><rect x="440" y="20" width="200" height="110"/></g>
  <g id="cardB"><rect x="520" y="60" width="150" height="95"/></g>
  <g id="pin"><circle cx="560" cy="100" r="4"/></g>
  <g id="phone"><rect class="frame" x="20" y="170" width="200" height="160"/><g id="statusBar"><rect x="30" y="180" width="180" height="12"/></g><rect x="30" y="196" width="180" height="124"/><g id="menu"><circle cx="50" cy="212" r="6"/></g></g>
  <g id="rowOne"><rect x="240" y="170" width="200" height="30"/><text id="labelOne" x="250" y="190">First row</text></g>
  <g id="rowTwo"><rect x="240" y="200" width="200" height="30"/><text id="labelTwo" x="250" y="214">Second row</text></g>
  <g id="list"><rect x="460" y="170" width="200" height="60"/></g>
  <g id="toast" opacity="0"><rect x="470" y="180" width="180" height="40"/><text x="480" y="205">Saved</text></g>
  <g id="r1"><rect x="460" y="240" width="200" height="30"/></g>
  <g id="r2"><rect x="460" y="270" width="200" height="30"/></g>
  <g id="sep"><rect x="460" y="269.5" width="200" height="1"/></g>
  <g id="noD"><rect x="240" y="250" width="80" height="40"/><path d="M0 0 L"/></g>
  <g id="card7"><rect x="340" y="250" width="100" height="50"/></g>
  <g id="picked"><rect class="frame" x="334" y="244" width="112" height="62"/></g>
  <path id="wave" d="M20 355 C60 335 100 375 140 355"/>
  <text x="300" y="360">Total <tspan id="sum">$42</tspan></text>
  ${late ? '<g id="late"><rect x="600" y="330" width="40" height="30"/></g>' : ""}
</svg>')`;

/**
 * Small things only: a scattered group's dots over a screen, a device's bezel round an inset screen,
 * labels in a layer of their own over cards in another, a group at fill-opacity 0, six abutting thin
 * bars, a diagonal path drawn flat over a card, a frame written with relative commands, a dot in a
 * plain group over a card.
 */
const SMALL_THINGS = `w = Drawing('<svg viewBox="0 0 680 560">
  <g id="signup"><rect x="20" y="20" width="200" height="320"/><g id="email"><rect x="40" y="80" width="160" height="30"/></g><g id="password"><rect x="40" y="130" width="160" height="30"/></g></g>
  <g id="errors"><circle cx="200" cy="96" r="5"/><circle cx="40" cy="146" r="5"/></g>
  <g id="device"><rect x="240" y="20" width="220" height="340" rx="24"/><g id="phoneScreen"><rect x="248" y="28" width="204" height="324"/><g id="statusBar"><rect x="248" y="28" width="204" height="16"/></g></g></g>
  <g id="cards"><g id="apiCard"><rect x="480" y="20" width="180" height="60"/></g></g>
  <g id="labels"><text id="apiLabel" x="500" y="56">API gateway</text></g>
  <g id="feed"><rect x="480" y="180" width="180" height="80"/></g>
  <g id="saved" fill-opacity="0" stroke-opacity="0"><rect x="490" y="190" width="160" height="40"/><text x="500" y="215">Saved to drafts</text></g>
  ${Array.from({ length: 6 }, (_, i) => `<g id="bar${i}"><rect x="20" y="${380 + 3 * i}" width="200" height="3"/></g>`).join("")}
  <g id="slate"><rect x="260" y="380" width="300" height="120"/></g><g id="slash"><path d="M300 480 L460 400 Z" stroke-width="2"/></g><g id="nick"><path d="M480 400 L495 415 Z" stroke-width="2"/></g>
  <g id="relFrame"><path d="m20 420 h200 v80 h-200 v-80"/></g>
  <g id="plainCard"><rect x="260" y="510" width="300" height="40"/></g><g><g id="pip"><circle cx="300" cy="530" r="4"/></g></g>
</svg>')`;

/** A part's own small pieces stay inside it: a sheet round a button with its label; outlines read as written. */
const OWN = `x = Drawing('<svg viewBox="0 0 680 280">
  <g id="sheet"><rect x="20" y="20" width="300" height="160"/></g>
  <g id="save"><rect x="60" y="60" width="120" height="28"/><text x="120" y="79" text-anchor="middle">Save</text></g>
  <g id="imp"><path d="M360 20 560 20 560 120 360 120 360 20"/></g>
  <g id="duo"><polygon points="360,160 560,160"/></g>
  <g id="toolbar"><g id="saveBtn" class="c-teal"><rect x="30" y="210" width="64" height="28"/></g><g id="cancelBtn"><rect x="110" y="210" width="72" height="28"/></g><text x="62" y="224" text-anchor="middle" dominant-baseline="central">Save</text><text x="146" y="224" text-anchor="middle" dominant-baseline="central">Cancel</text></g>
</svg>')`;

const PROGRAM = `root = Stack([c1, ct, cu, cv, cw, cx, c3])
c1 = Card([CardHeader("Screens"), d])
${screens(true)}
ct = Card([CardHeader("Timeline"), t])
${MORE}
cu = Card([CardHeader("Paint"), u])
${PAINT}
cv = Card([CardHeader("Neighbours"), v])
${NEIGHBOURS(false)}
cw = Card([CardHeader("Small things"), w])
${SMALL_THINGS}
cx = Card([CardHeader("Own pieces"), x])
${OWN}
c3 = Stack([c3a, c3b], "row")
c3a = Card([CardHeader("Left"), n1])
c3b = Card([CardHeader("Right"), n2])
n1 = Drawing('<svg viewBox="0 0 360 120"><g id="left"><rect x="20" y="20" width="320" height="80"/></g></svg>')
n2 = Drawing('<svg viewBox="0 0 360 120"><g id="right"><rect x="20" y="20" width="320" height="80"/></g></svg>')`;

/**
 * Drawing units in the Drawing of statement `id` to a point in the page's window, scrolled into view
 * (clear of the review page's bar along the bottom, which would take the pointer instead).
 */
async function pageAt(frame: Frame, id: string, x: number, y: number) {
  const inFrame = await frame.evaluate(
    ([sid, px, py]) => {
      const svg = document.querySelector(`[data-oui-id="${sid}"] svg.austere-drawing`);
      if (!(svg instanceof SVGSVGElement)) throw new Error(`no drawing in ${sid}`);
      const at = () => new DOMPoint(px, py).matrixTransform(svg.getScreenCTM() as DOMMatrix);
      let p = at();
      if (p.y < 40 || p.y > innerHeight - 160) {
        scrollBy({ top: p.y - innerHeight / 2, behavior: "instant" });
        p = at();
      }
      return { x: p.x, y: p.y };
    },
    [id, x, y] as const,
  );
  const origin = await (
    await frame.frameElement()
  ).evaluate((f: HTMLIFrameElement) => {
    const r = f.getBoundingClientRect();
    return { x: r.left + f.clientLeft, y: r.top + f.clientTop };
  });
  return { x: origin.x + inFrame.x, y: origin.y + inFrame.y };
}

/**
 * Wait until the drawing `id` has held its place in the frame for a few frames: the scale it is drawn at, and where
 * it sits. A resize re-lays out the frame, and the runtime re-measures the drawing a frame or two later (the room it
 * gives the drawing, and the cut it shows), so a point measured before that lands on another part: the pointer would
 * sit on a neighbour, and the hover box would rightly name that one.
 */
async function settled(frame: Frame, id: string) {
  await frame.evaluate(
    (part) =>
      new Promise<void>((done, fail) => {
        const svg = document.querySelector<SVGSVGElement>(
          `[data-oui-id="${part}"] svg.austere-drawing`,
        );
        if (!svg) return fail(new Error(`no drawing in ${part}`));
        const at = () => {
          const m = svg.getScreenCTM();
          return m ? `${m.a} ${m.d} ${m.e} ${m.f}` : "";
        };
        let last = at();
        let still = 0;
        let frames = 0;
        const tick = () => {
          const now = at();
          still = now === last ? still + 1 : 0;
          last = now;
          if (still >= 6) return done();
          if (++frames > 600) return fail(new Error(`${part}'s drawing never held its place`));
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    id,
  );
}

/**
 * From now on, note each change in the review frame's size (in the page) and in drawing `id`'s box, scroll pane, Expand
 * button, dialog and focus (in the frame), stamped with the clock both share. Returns what reads the notes back, for a
 * failure message: a layout race shows there.
 */
async function traceLayout(page: Page, frame: Frame, id: string): Promise<() => Promise<string>> {
  type Traced = Window & { __trace?: string[] };
  await page.evaluate(() => {
    const log: string[] = ((window as Traced).__trace = []);
    const end = Date.now() + 20_000;
    let last = "";
    const tick = () => {
      const f = document.querySelector<HTMLIFrameElement>("iframe.frame");
      const now = `page: window ${innerWidth}, frame ${f?.clientWidth ?? "-"} x ${f?.clientHeight ?? "-"}`;
      if (now !== last) log.push(`${Date.now()} ${(last = now)}`);
      if (Date.now() < end) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await frame.evaluate((part) => {
    const log: string[] = ((window as Traced).__trace = []);
    const end = Date.now() + 20_000;
    let last = "";
    const tick = () => {
      const q = (s: string) => document.querySelector<HTMLElement>(`[data-oui-id="${part}"] ${s}`);
      const box = q(".austere-diagram-box");
      const pane = q(".austere-diagram-scroll");
      const focus = document.activeElement;
      const now = [
        `frame: window ${innerWidth}`,
        `box ${box?.clientWidth ?? "-"}`,
        `pane ${pane ? `${pane.clientWidth}/${pane.scrollWidth}` : "-"}`,
        `expand ${q(".austere-diagram-expand") ? "shown" : "-"}`,
        `dialog ${document.querySelector(".austere-diagram-dialog[open]") ? "open" : "-"}`,
        `focus ${focus && focus !== document.body ? focus.className || focus.tagName : "-"}`,
      ].join(", ");
      if (now !== last) log.push(`${Date.now()} ${(last = now)}`);
      if (Date.now() < end) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, id);
  return async () => {
    const lines = [
      ...(await page.evaluate(() => (window as Traced).__trace ?? [])),
      ...(await frame.evaluate(() => (window as Traced).__trace ?? [])),
    ].sort();
    const t0 = Number(lines[0]?.split(" ")[0] ?? 0);
    return lines
      .map((l) => `${Number(l.split(" ")[0]) - t0} ms ${l.slice(l.indexOf(" ") + 1)}`)
      .join("\n");
  };
}

/** What the hover box names at a point of a drawing: "d · Drawing · part", or no part. */
async function labelAt(page: Page, frame: Frame, x: number, y: number, id = "d") {
  const p = await pageAt(frame, id, x, y);
  await page.mouse.move(p.x, p.y);
  await frame.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  return (await frame.locator(".austere-hover-label").textContent())?.trim();
}

test("a Drawing's click layer: the innermost part wins, lines along their length, loose shapes never", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const file = path.join(WORK, "drawing.html");
  fs.writeFileSync(file, htmlPage("Drawing clicks", PROGRAM, CDN_RUNTIME_URL));
  const { session } = await api<{ session: { id: string } }>("/api/open", { file });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const problems: string[] = [];
  try {
    const page = await context.newPage();
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error") problems.push(`console error: ${m.text()}`);
    });
    const { code } = await api<{ code: string }>("/api/login", {});
    await page.goto(`http://127.0.0.1:${port}/s/${session.id}?login=${code}`);
    const frame = (await (await page.waitForSelector("iframe.frame")).contentFrame()) as Frame;
    await frame
      .locator('[data-oui-id="d"] .austere-drawing-hit')
      .first()
      .waitFor({ timeout: 15_000 });
    await annotateMode(page, frame);
    await frame.evaluate(() =>
      document.querySelector('[data-oui-id="d"]')?.scrollIntoView({ block: "center" }),
    );

    // At 1280 beside the review panel, a 680-wide drawing fits: no scrolling, no Expand.
    assert.equal(await frame.locator('[data-oui-id="d"] .austere-diagram-expand').count(), 0);

    const where: [string, number, number, string][] = [
      ["the screen's empty space", 250, 60, "screen"],
      ["the sidebar's fill", 48, 120, "sidebar"],
      ["just beside the sidebar: its padding reaches over the screen", 74, 60, "sidebar"],
      ["inside the screen, clear of the sidebar's padding", 90, 60, "screen"],
      ["the screen's label", 170, 115, "screen"],
      ["the panel's empty space", 500, 180, "panel"],
      ["on the arrow, over the screen", 250, 146, "jump"],
      ["on the arrow, between the boxes", 340, 120, "jump"],
      ["the second 'blank'", 412, 258, "blank #2"],
    ];
    for (const [what, x, y, part] of where)
      assert.equal(await labelAt(page, frame, x, y), `d · Drawing · ${part}`, what);
    assert.equal(
      await labelAt(page, frame, 670, 250),
      "d · Drawing",
      "the loose backdrop takes no click of its own",
    );
    await frame.evaluate(() =>
      document.querySelector('[data-oui-id="t"]')?.scrollIntoView({ block: "center" }),
    );
    const onT: [string, number, number, string][] = [
      ["the dot on the axis", 150, 40, "launch"],
      ["the axis away from the dot", 400, 40, "axis"],
      ["the first row's fill, next to the second", 200, 96, "row1"],
      ["the second row's fill, next to the first", 200, 104, "row2"],
      ["the screen's empty space, away from the arrow", 400, 90, "screenA"],
      ["on the arrow with a drawn head", 510, 130, "go"],
      ["a dot drawn as a zero-length line", 100, 170, "dot"],
    ];
    for (const [what, x, y, part] of onT)
      assert.equal(await labelAt(page, frame, x, y, "t"), `t · Drawing · ${part}`, what);
    await frame.evaluate(() =>
      document.querySelector('[data-oui-id="u"]')?.scrollIntoView({ block: "center" }),
    );
    const onU: [string, number, number, string][] = [
      ["a card's fill under a same-size frame drawn after it", 120, 70, "card"],
      ["that frame's own outline", 20, 60, "selected"],
      ["a box's fill over the connector it hides", 520, 70, "server"],
      ["the connector between its boxes", 430, 70, "call"],
      ["near the connector between its boxes", 430, 78, "call"],
      ["a row's own fill beside the rule on its edge", 200, 164, "rowA"],
      ["the other row's own fill beside the rule", 200, 176, "rowB"],
      ["the rule between the rows", 200, 170, "rule"],
      ["two units off the rule, over a row: a line is a little wider", 200, 172, "rule"],
      ["the spine between a milestone's dot and the end of its label", 450, 150, "spine"],
      ["just off the spine there", 450, 153, "spine"],
      ["the milestone's label", 420, 178, "ms"],
      ["the milestone's dot", 420, 150, "ms"],
      ["just above a label over a mat: its padding", 390, 220, "price"],
      ["the mat clear of the label", 600, 280, "mat"],
      ["a line in a translated group", 60, 230, "moved"],
      ["a path in a scaled group", 240, 270, "scaled"],
      ["eight units off that path", 240, 278, "scaled"],
      ["inside a polyline drawn back to its start", 90, 300, "loop"],
      ["a closed path drawn flat, inside a part", 260, 230, "flatZ"],
      ["that part away from its rule", 215, 245, "plate"],
    ];
    for (const [what, x, y, part] of onU)
      assert.equal(await labelAt(page, frame, x, y, "u"), `u · Drawing · ${part}`, what);

    // The layer is in drawing units: a resize changes none of it.
    await frame.evaluate(() => {
      const w = window as unknown as { hitChanges: number };
      w.hitChanges = 0;
      const layer = document.querySelector('[data-oui-id="u"] .austere-drawing-hits');
      if (!layer) throw new Error("no click layer");
      new MutationObserver((list) => (w.hitChanges += list.length)).observe(layer, {
        subtree: true,
        childList: true,
        attributes: true,
      });
    });
    // The frame takes the page's new width a moment after the page does: wait until it has, or the drawing is
    // measured against a width that is no longer there.
    let frameWidth = await frame.evaluate(() => innerWidth);
    for (const width of [1100, 900, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await frame.waitForFunction((w) => innerWidth !== w, frameWidth);
      frameWidth = await frame.evaluate(() => innerWidth);
      await frame.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
    }
    assert.equal(
      await frame.evaluate(() => (window as unknown as { hitChanges: number }).hitChanges),
      0,
      "a resize re-renders the click layer",
    );
    // The runtime re-measures each drawing a frame or two after the frame takes the new width, so the drawing moves
    // once more: wait until it has held its place, or the points below are measured against a drawing that is no
    // longer there.
    await settled(frame, "v");

    await frame.evaluate(() =>
      document.querySelector('[data-oui-id="v"]')?.scrollIntoView({ block: "center" }),
    );
    const onV: [string, number, number, string][] = [
      ["a box's fill beside a dot that a frame drawn after holds", 196, 80, "api"],
      ["that dot", 210, 80, "healthy"],
      ["beside a pin where two cards overlap, on the upper card", 566, 100, "pin"],
      ["the upper card away from the pin", 600, 140, "cardB"],
      ["below a menu icon drawn after the screen's body", 50, 221, "menu"],
      ["the screen's body", 120, 280, "phone"],
      ["a row's fill next to the next row's label", 250, 198, "labelOne"],
      ["a list under a toast at opacity 0", 560, 200, "list"],
      ["under the hidden toast's text", 495, 200, "list"],
      ["just below a divider drawn as a 1-unit rect", 560, 271.5, "sep"],
      ["just above it", 560, 267, "sep"],
      ["a row clear of the divider", 560, 262, "r1"],
      ["a part whose path lost its d", 280, 270, "noD"],
      ["2 outside a frame drawn on top", 332, 270, "picked"],
      ["3 inside that frame", 337, 270, "picked"],
      ["the card under the frame", 360, 270, "card7"],
      ["on a curve", 80, 355, "wave"],
      ["7 off the curve", 80, 362, "wave"],
      ["just above a tspan that is a part", 350, 344, "sum"],
    ];
    for (const [what, x, y, part] of onV)
      assert.equal(await labelAt(page, frame, x, y, "v"), `v · Drawing · ${part}`, what);

    await frame.evaluate(() =>
      document.querySelector('[data-oui-id="w"]')?.scrollIntoView({ block: "center" }),
    );
    const onW: [string, number, number, string][] = [
      ["a screen's body between a scattered group's dots", 120, 122, "signup"],
      ["one of those dots", 200, 96, "errors"],
      ["a device's bezel round an inset screen", 243, 200, "device"],
      ["the status bar", 350, 33, "statusBar"],
      ["the device's top bezel above a status bar flush with its screen", 350, 23, "device"],
      ["the inset screen", 350, 200, "phoneScreen"],
      ["just above a label in a layer of its own, over a card in another", 510, 47, "apiLabel"],
      ["that card clear of its label", 620, 70, "apiCard"],
      ["a feed under a group at fill- and stroke-opacity 0", 560, 210, "feed"],
      ["under that group's hidden text", 520, 212, "feed"],
      ["the first of six abutting thin bars", 100, 381.5, "bar0"],
      ["the second", 100, 384.5, "bar1"],
      ["the third", 100, 387.5, "bar2"],
      ["a card 40 units from a diagonal path drawn flat", 320, 410, "slate"],
      ["on that path", 380, 440, "slash"],
      ["17 units off a small diagonal drawn flat, inside its box", 502, 398, "slate"],
      ["on that small diagonal", 488, 408, "nick"],
      ["inside a frame written with relative commands", 120, 440, "relFrame"],
      ["just below a dot in a plain group over a card", 300, 537, "pip"],
      ["that card clear of the dot", 400, 530, "plainCard"],
    ];
    for (const [what, x, y, part] of onW)
      assert.equal(await labelAt(page, frame, x, y, "w"), `w · Drawing · ${part}`, what);

    await frame.evaluate(() =>
      document.querySelector('[data-oui-id="x"]')?.scrollIntoView({ block: "center" }),
    );
    const onX: [string, number, number, string][] = [
      ["a sheet just below a button whose label is its own", 120, 94, "sheet"],
      ["the button's label", 120, 74, "save"],
      ["inside a frame written with implicit lines", 460, 70, "imp"],
      ["beside a two-point polygon", 460, 165, "duo"],
      ["a button's fill beside a label its toolbar writes after it", 36, 224, "saveBtn"],
      ["the same button's fill above that label", 62, 213, "saveBtn"],
    ];
    for (const [what, x, y, part] of onX)
      assert.equal(await labelAt(page, frame, x, y, "x"), `x · Drawing · ${part}`, what);

    // A drawing changed while it is not laid out (display: none round it) is measured once it is.
    const shown = (display: string) =>
      frame.evaluate((d) => {
        const card = document.querySelector<HTMLElement>('[data-oui-id="cv"]');
        if (!card) throw new Error("no card");
        card.style.display = d;
      }, display);
    await shown("none");
    const unseen = spawnSync(process.execPath, [CLI, "patch", file], {
      env,
      input: `${NEIGHBOURS(true)}\n`,
      encoding: "utf8",
    });
    assert.equal(unseen.status, 0, unseen.stdout + unseen.stderr);
    await frame
      .locator('[data-austere-part="late"]')
      .waitFor({ state: "attached", timeout: 15_000 });
    assert.equal(
      await frame.locator('[data-oui-id="v"] .austere-drawing-hits').count(),
      0,
      "a drawing not laid out has no click layer",
    );
    await shown("");
    await frame
      .locator('[data-oui-id="v"] .austere-drawing-hits')
      .waitFor({ state: "attached", timeout: 5000 });
    assert.equal(await labelAt(page, frame, 620, 345, "v"), "v · Drawing · late");
    await frame.evaluate(() =>
      document.querySelector('[data-oui-id="d"]')?.scrollIntoView({ block: "center" }),
    );

    // End to end: notes reach the agent as the part, and a note's callout opens over all of its part.
    const notes: [string, number, number][] = [
      ["sidebar", 48, 120],
      ["screen", 250, 60],
      ["jump", 250, 146],
      ["blank #2", 412, 258],
    ];
    for (const [part, x, y] of notes) {
      const p = await pageAt(frame, "d", x, y);
      await page.mouse.click(p.x, p.y);
      await frame.locator(".austere-pop").waitFor({ state: "visible", timeout: 3000 });
      await frame.fill(".austere-pop textarea", `note on ${part}`);
      await frame.locator(".austere-pop textarea").press("Enter");
      await frame.locator(".austere-pop").waitFor({ state: "hidden", timeout: 3000 });
    }
    // The page tells the frame which parts have notes: wait until it shows all four.
    await frame.waitForFunction(
      () => document.querySelectorAll(".austere-note-outline").length >= 4,
      undefined,
      { timeout: 5000 },
    );
    const callout = frame.locator(".austere-callout");
    for (const [what, x, y, words] of [
      ["the sidebar's fill", 48, 120, "note on sidebar"],
      ["the screen's empty space", 200, 180, "note on screen"],
    ] as const) {
      const p = await pageAt(frame, "d", x, y);
      await page.mouse.move(p.x, p.y);
      await callout.waitFor({ state: "visible", timeout: 3000 }).catch(() => {
        throw new Error(`no callout over ${what}`);
      });
      assert.match((await callout.textContent()) ?? "", new RegExp(words), what);
      const away = await pageAt(frame, "d", 670, 250);
      await page.mouse.move(away.x, away.y);
      await callout.waitFor({ state: "hidden", timeout: 3000 });
    }
    await page
      .locator(".queue-title")
      .filter({ hasText: `Ready to send · ${notes.length}` })
      .waitFor({ timeout: 5000 });
    await page.locator(".composer .send").click();
    const res = await api<{ status: string; items: PollItem[] }>("/api/poll", {
      file,
      timeoutMs: 5000,
    });
    assert.equal(res.status, "feedback");
    for (const [part] of notes) {
      const hit = res.items.find((i) => i.kind === "annotation" && i.note === `note on ${part}`);
      assert.equal(hit?.target, "d", part);
      assert.equal(hit?.detail?.part, part, `${part} arrived as ${JSON.stringify(hit?.detail)}`);
    }

    // A live patch that adds a part before the one an open note is on keeps the note's box on it.
    const onPanel = await pageAt(frame, "d", 500, 180);
    await page.mouse.click(onPanel.x, onPanel.y);
    await frame.locator(".austere-pop").waitFor({ state: "visible", timeout: 3000 });
    // The locked hover box sits on the panel once it has moved there (it slides).
    const onThePanel = () =>
      frame.waitForFunction(
        () => {
          const box = document.querySelector(".austere-hover")?.getBoundingClientRect();
          const part = document
            .querySelector('[data-austere-part="panel"]')
            ?.getBoundingClientRect();
          if (!box || !part) return false;
          const mid = (r: DOMRect) => [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
          const [bx, by] = mid(box);
          const [px, py] = mid(part);
          return Math.abs(bx - px) < 2 && Math.abs(by - py) < 2;
        },
        undefined,
        { timeout: 3000 },
      );
    await onThePanel();
    const early = spawnSync(process.execPath, [CLI, "patch", file], {
      env,
      input: `${screens(true, true)}\n`,
      encoding: "utf8",
    });
    assert.equal(early.status, 0, early.stdout + early.stderr);
    await frame
      .locator('[data-austere-part="early"]')
      .waitFor({ state: "attached", timeout: 15_000 });
    await onThePanel().catch(() => {
      throw new Error("the open note's box left the panel after a part was added before it");
    });
    await page.keyboard.press("Escape");
    await frame.locator(".austere-pop").waitFor({ state: "hidden", timeout: 3000 });

    // A live patch drops the panel: no stand-in is left for it, and its place is the backdrop's.
    const patched = spawnSync(process.execPath, [CLI, "patch", file], {
      env,
      input: `${screens(false)}\n`,
      encoding: "utf8",
    });
    assert.equal(patched.status, 0, patched.stdout + patched.stderr);
    await frame.waitForFunction(
      () => !document.querySelector('[data-austere-part="panel"]'),
      undefined,
      { timeout: 15_000 },
    );
    await frame.waitForFunction(() =>
      Array.from(document.querySelectorAll("[data-austere-for]")).every((s) =>
        document.getElementById(s.getAttribute("data-austere-for") ?? ""),
      ),
    );
    assert.equal(await labelAt(page, frame, 500, 180), "d · Drawing");
    assert.equal(await labelAt(page, frame, 250, 60), "d · Drawing · screen");

    // A drawing cut in its half of a row offers Expand. The dialog shows it whole, and closing it
    // gives focus back to the button (which a cut measured in the dialog once unmounted).
    // At 1024 the frame beside the panel is narrow enough to cut the drawing.
    await page.setViewportSize({ width: 1024, height: 900 });
    const expand = frame.locator('[data-oui-id="n1"] .austere-diagram-expand');
    await expand.scrollIntoViewIfNeeded();
    await expand.click();
    await frame.locator(".austere-diagram-dialog[open]").waitFor({ timeout: 3000 });
    assert.equal(
      await frame.locator(".austere-diagram-dialog[open] .austere-diagram-cue").count(),
      0,
      "the dialog shows the drawing whole",
    );
    await page.keyboard.press("Escape");
    // The bar, not the open attribute: the Close button shares Expand's class, and it outlives the
    // attribute until the render that follows the close event.
    await frame
      .locator(".austere-diagram-dialog-bar")
      .waitFor({ state: "detached", timeout: 3000 });
    await frame.waitForFunction(
      () => document.activeElement?.closest('[data-oui-id="n1"]') !== null,
    );
    assert.equal(
      await frame.evaluate(() => document.activeElement?.className),
      "austere-diagram-expand",
      "focus is back on Expand",
    );
    // Wide enough by the time the dialog closes, the drawing needs no Expand: focus goes to it.
    // (n1 is 360 wide, 288 px at the legible scale: cut in half a row at 1280, whole at 1600 on
    // every platform, and its box grows by more than the 40 px the frame lays out again for.)
    const trace = await traceLayout(page, frame, "n1");
    await expand.click();
    await frame.locator(".austere-diagram-dialog[open]").waitFor({ timeout: 3000 });
    // (The dialog holds the drawing itself: there is no inline copy to measure until it closes.)
    // Wait until the drawing's box has grown and held its width for a few frames (the page may ease
    // into its new layout), so the frame has the room it will keep.
    const boxWidth = () =>
      document.querySelector('[data-oui-id="n1"] .austere-diagram-box')?.clientWidth ?? 0;
    const before = await frame.evaluate(boxWidth);
    await page.setViewportSize({ width: 1600, height: 900 });
    await frame.evaluate(
      ([b]) =>
        new Promise<void>((done, fail) => {
          const box = document.querySelector('[data-oui-id="n1"] .austere-diagram-box');
          if (!box) return fail(new Error("no n1 box"));
          let last = -1;
          let still = 0;
          let frames = 0;
          const tick = () => {
            const w = box.clientWidth;
            still = w === last && w > b ? still + 1 : 0;
            last = w;
            if (still >= 6) return done();
            if (++frames > 600) return fail(new Error(`n1's box stayed ${w} wide`));
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
      [before] as const,
    );
    await page.keyboard.press("Escape");
    await frame
      .locator(".austere-diagram-dialog[open]")
      .waitFor({ state: "detached", timeout: 3000 });
    // Focus moves to the scroll region in the render that follows the dialog's close event, and
    // that render can land after the dialog is gone and after focus is back inside n1 (on Expand).
    // Wait for the state this asserts, then read it; a timeout falls through to the failure below,
    // which still prints the frame-by-frame trace. The wait and the read both ask for n1's own
    // scroll region: another drawing's would answer the class alone.
    await frame
      .waitForFunction(
        () => {
          const el = document.activeElement;
          return (
            el?.className === "austere-diagram-scroll" && el.closest('[data-oui-id="n1"]') !== null
          );
        },
        undefined,
        { timeout: 3000 },
      )
      .catch(() => {});
    const focused = await frame.evaluate(() => {
      const el = document.activeElement;
      if (el?.className !== "austere-diagram-scroll") return el?.className;
      return el.closest('[data-oui-id="n1"]') !== null
        ? "austere-diagram-scroll"
        : "austere-diagram-scroll outside n1";
    });
    if (focused !== "austere-diagram-scroll")
      assert.fail(
        `focus is on ${focused}, not on the drawing, once the dialog closed. Frame by frame:\n${await trace()}`,
      );
    assert.equal(await expand.count(), 0, "the drawing fits: no Expand");
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});
