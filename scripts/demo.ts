// npm run build && npm run demo [-- --out docs] [--keep]
//
// Records the review loop for the README, the site and launch posts:
//   an agent writes a page → the browser opens it → the reviewer clicks a table
//   cell and a diagram node, types a note on each, presses Send → the agent's
//   `poll` returns both while the notes stay outlined on the page (hovering one opens
//   its callout) → the agent `patch`es two statements → the page updates in place,
//   the changed statements flash, and the agent's reply closes the notes.
//
// Everything on screen is the real thing: the real server, the real CLI
// (dist/cli.mjs) and the real review page driven by Playwright. The terminal pane
// is a small HTML terminal that prints what those CLI commands actually returned.
// The page lives in a git checkout (`auth-service`), beside three pages opened off
// screen, so the projects sidebar shows projects and an Inbox as it does in use.
//
// Outputs (default docs/): demo.gif (< 5 MB; its first frame is the finished review), demo.mp4, demo.webm.
// Needs: Chrome or CHROME_PATH (as `npm run shot`), ffmpeg and git on PATH, `npm run build`.
// A run takes a minute or two and does not touch ~/.austere-axi (state is a temp dir).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { launchBrowser } from "./lib/browser.ts";
import { FONTS_CSS, PAGE, PATCH, THEME_CSS } from "./lib/demo-page.ts";
import { ROOT } from "./lib/plugins.ts";
import type { Locator, Page } from "playwright-core";

// Globals the stage page defines (see STAGE); used inside page.evaluate callbacks.
declare global {
  interface Window {
    __mouse?: { x: number; y: number };
  }
  function openReview(url: string | undefined): void;
  function showReview(): void;
  function cursor(x: number, y: number, click?: boolean): void;
}

interface StageTerminal {
  type(text: string, cps?: number): Promise<void>;
  out(text: string, ms?: number): Promise<void>;
  raw(html: string, cls: string): Promise<void>;
  idle(): Promise<void>;
}

const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes(`--${name}`);
const value = (name: string, fallback: string): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : fallback;
};
const OUT = path.resolve(ROOT, value("out", "docs"));
const W = 1706;
const H = 720;
// The review page as a laptop browser shows it: the projects sidebar is open from 1100px, and at
// 1296 the artifact frame beside it and the panel is 648px wide, so the note box opens beside the
// part (under 640 it is a bottom sheet) and the diagram runs left to right.
const REVIEW_W = 1296;
const TERM_W = W - REVIEW_W;
// Terminal columns: 12.5px JetBrains Mono advances 7.5px; the card is 8px in from the edge, with a
// 1px border and 14px of padding each side.
const COLS = Math.floor((TERM_W - 8 - 2 - 28) / 7.5);
const FPS = 25;
const GIF_FPS = 12;
const GIF_WIDTH = Math.round(W * 0.75); // 13px chrome text stays ~10px
const MAX_GIF_BYTES = 5 * 1024 * 1024;
/** Seconds the GIF's poster (its last frame, shown first) holds before the recording starts. */
const GIF_POSTER_S = 0.5;

const CLI = path.join(ROOT, "dist", "cli.mjs");
for (const f of [
  CLI,
  path.join(ROOT, "dist", "austere.js"),
  path.join(ROOT, "dist", "chrome", "chrome.js"),
]) {
  if (!fs.existsSync(f)) {
    console.error(`${path.relative(ROOT, f)} is missing: run npm run build first`);
    process.exit(2);
  }
}
for (const [tool, version] of [
  ["ffmpeg", "-version"],
  ["git", "--version"],
]) {
  if (spawnSync(tool, [version], { stdio: "ignore" }).status !== 0) {
    console.error(
      `${tool} is not on PATH (ffmpeg encodes the GIF, MP4 and WebM; git makes the project)`,
    );
    process.exit(2);
  }
}

// ── The page the agent writes, and the two statements it patches in ────────────
const NOTES = [
  { target: { cell: "5 days" }, text: "5 days is too long: can it fit in 3?" },
  { target: { node: "pg" }, text: "Add a read replica for failover" },
];
const REPLY = "Effort is 3 days; Postgres now has a replica.";
/** Pages opened before the recording, so the sidebar is not empty: [project folder, file, title, text]. */
const OTHER_PAGES = [
  ["web-app", "checkout.html", "Checkout redesign", "One page checkout, guest first."],
  [
    "auth-service",
    "login-outage.html",
    "Login outage review",
    "What failed on 12 Nov, and what changes.",
  ],
  ["auth-service", "rate-limits.html", "API rate limits", "Per-token limits for the public API."],
] as const;
const smallPage = (title: string, text: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>
<body><script type="text/openui">
root = Stack([intro], "column", "l")
intro = Card([CardHeader("${title}"), MarkDownRenderer("${text}")])
</script></body></html>
`;

// ── Isolated environment ────────────────────────────────────────────────────────
const free = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "austere-demo-"));
// Each project is a git checkout: its folder's name is the project's name.
const checkout = (name: string): string => {
  const dir = path.join(TMP, name);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir);
    spawnSync("git", ["init", "-q"], { cwd: dir });
  }
  return dir;
};
const WORK = checkout("auth-service");
fs.writeFileSync(path.join(WORK, "plan.html"), PAGE);
const PORT = await free();
const ENV = {
  ...process.env,
  AUSTERE_AXI_STATE_DIR: path.join(TMP, "state"),
  AUSTERE_AXI_PORT: String(PORT),
  AUSTERE_AXI_NO_TAILSCALE: "1",
  AUSTERE_AXI_NO_OPEN: "1",
  OPENUI_TELEMETRY_DISABLED: "1",
};
const cli = (cliArgs: string[], input?: string, cwd = WORK) =>
  spawnSync(process.execPath, [CLI, ...cliArgs], { cwd, env: ENV, encoding: "utf8", input });
const startPoll = (extra: string[] = []) => {
  const child = spawn(process.execPath, [CLI, "poll", "plan.html", ...extra], {
    cwd: WORK,
    env: ENV,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const done = new Promise<string>((resolve) => {
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.on("close", () => resolve(out));
  });
  return { child, done };
};
/** A line cut to the terminal's width with an ellipsis. */
const fit = (l: string): string => (l.length > COLS ? `${l.slice(0, COLS - 1)}…` : l);
/**
 * Terminal text as the reader should see it. Nothing is rewritten: lines that do not fit
 * the pane are cut with an ellipsis, and the long hints (next:, source:, file paths,
 * the --no-open, sign-in and session notes) are left out so the notes stay readable.
 */
const SKIP = /^\s*(browser: not opened|sign_in:|session:|next:|source:|file:|line:|excerpt:)/;
const tidy = (s: string): string =>
  s
    .split("\n")
    .filter((l) => l.trim() && !SKIP.test(l))
    .map(fit)
    .join("\n");
/** A statement as the terminal lists it: its name in the accent colour. Cut to the pane, or wrapped as a terminal does (the patch, whose change is at the end of the line). */
const statementHtml = (l: string, wrap = false): string =>
  (wrap ? l : fit(l))
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/^(\w+)/, '<span class="k">$1</span>');

// ── The stage: the real review page on the left, a terminal on the right ────────
// Colours, type and radii are the theme's (src/theme/, dark values: THEME_CSS).
const STAGE = `<!doctype html><meta charset="utf-8"><style>
${FONTS_CSS}
${THEME_CSS}
*{box-sizing:border-box}html,body{margin:0;width:${W}px;height:${H}px;background:var(--background);overflow:hidden}
body{letter-spacing:var(--tracking-normal)}
#review{position:absolute;left:0;top:0;width:${REVIEW_W}px;height:${H}px;border:0;background:var(--background)}
#idle{position:absolute;left:0;top:0;width:${REVIEW_W}px;height:${H}px;background:var(--background);display:flex;align-items:center;justify-content:center;color:var(--faint-foreground);font:var(--fs) var(--font-sans)}
#term{position:absolute;left:${REVIEW_W}px;top:8px;width:${TERM_W - 8}px;height:${H - 16}px;background:var(--card);border:1px solid var(--border-subtle);border-radius:var(--radius-lg);overflow:hidden;color:var(--secondary-foreground);font:12.5px/18px var(--font-mono);display:flex;flex-direction:column}
#bar{height:44px;flex:none;display:flex;align-items:center;gap:10px;padding:0 16px;border-bottom:1px solid var(--border-subtle);color:var(--foreground);font:500 var(--fs) var(--font-sans)}
#bar span{font:var(--fs-sm) var(--font-mono);color:var(--faint-foreground)}
#screen{flex:1;padding:12px 14px;overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere}
.c{color:var(--faint-foreground)}.k{color:var(--primary)}.src{color:var(--muted-foreground)}.p{color:var(--success)}.cmd{color:var(--foreground)}
.o{color:var(--muted-foreground)}.ok{color:var(--success)}.v{color:var(--secondary-foreground)}.note{color:var(--foreground)}
.caret{display:inline-block;width:7px;height:14px;background:var(--foreground);vertical-align:-2px;animation:b 1s steps(1) infinite}@keyframes b{50%{opacity:0}}
#cursor{position:absolute;left:0;top:0;width:22px;height:22px;pointer-events:none;z-index:9;transition:none;opacity:0}
#ring{position:absolute;width:30px;height:30px;margin:-15px 0 0 -15px;border-radius:50%;border:2px solid var(--primary);pointer-events:none;z-index:8;opacity:0}
/* The screencast sends a frame only when this page paints; a change inside the review frame alone
   (the agent's reply, a flash) may not make one. This pixel repaints every frame, unseen. */
#tick{position:absolute;right:0;bottom:0;width:1px;height:1px;background:var(--background);animation:tick 1s linear infinite}@keyframes tick{to{opacity:.99}}
</style>
<iframe id="review" src="about:blank"></iframe>
<div id="idle">No page open yet</div>
<div id="term"><div id="bar">Agent<span>~/auth-service</span></div><div id="screen"></div></div>
<svg id="cursor" viewBox="0 0 22 22"><path d="M3 2l14 8-6 1.6L8 18z" fill="#fff" stroke="#000" stroke-width="1.3" stroke-linejoin="round"/></svg>
<div id="ring"></div>
<div id="tick"></div>
<script>
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
// Output lines as the CLI printed them, coloured like YAML: keys faint, the notes bright.
const paint = (l) => {
  const m = /^(\\s*(?:- )?)([\\w-]+:)(.*)$/.exec(l);
  if (!m) return esc(l);
  const cls = m[2] === "note:" ? "note" : m[2] === "status:" ? "ok" : "v";
  return esc(m[1]) + '<span class="c">' + esc(m[2]) + '</span><span class="' + cls + '">' + esc(m[3]) + "</span>";
};
const screen = document.getElementById("screen");
let cur = null;
function caret() { document.querySelectorAll(".caret").forEach((c) => c.remove()); if (cur) { const c = document.createElement("span"); c.className = "caret"; cur.append(c); } }
window.T = {
  line(html = "", cls = "") { cur = document.createElement("div"); cur.className = cls; cur.innerHTML = html || "&nbsp;"; screen.append(cur); this.trim(); caret(); },
  async type(text, cps = 38) { this.line('<span class="p">$</span> <span class="cmd"></span>'); const c = cur.querySelector(".cmd"); for (const ch of text) { c.textContent += ch; this.trim(); await sleep(1000 / cps); } },
  // A command's output: one line at a time.
  async out(text, ms = 40) { for (const l of text.split("\\n")) { this.line(paint(l), "o"); await sleep(ms); } },
  raw(html, cls) { this.line(html, cls); },
  trim() { while (screen.scrollHeight > screen.clientHeight + 1 && screen.firstChild) screen.firstChild.remove(); },
  idle() { cur = screen.lastChild; caret(); },
};
// The idle screen stays over the review frame while it loads, empty as a browser tab is (no
// half-drawn page, no stale "No page open yet"); showReview takes it away once the page has rendered.
window.openReview = (url) => { document.getElementById("review").src = url; document.getElementById("idle").textContent = ""; };
window.showReview = () => document.getElementById("idle")?.remove();
window.cursor = (x, y, click) => {
  const c = document.getElementById("cursor"), r = document.getElementById("ring");
  c.style.opacity = 1; c.style.transform = "translate(" + (x - 3) + "px," + (y - 2) + "px)";
  if (click) { r.style.left = x + "px"; r.style.top = y + "px"; r.animate([{ transform: "scale(.4)", opacity: 1 }, { transform: "scale(1.5)", opacity: 0 }], { duration: 450 }); }
};
</script>`;

// ── Screencast: CDP frames with timestamps → constant-rate video via ffmpeg ─────
const frames: { t: number; data: Buffer }[] = [];
async function startRecording(page: Page): Promise<() => Promise<void>> {
  const cdp = await page.context().newCDPSession(page);
  cdp.on("Page.screencastFrame", (f) => {
    frames.push({ t: f.metadata.timestamp!, data: Buffer.from(f.data, "base64") });
    cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: 92,
    maxWidth: W,
    maxHeight: H,
    everyNthFrame: 1,
  });
  return async () => {
    await cdp.send("Page.stopScreencast").catch(() => {});
  };
}

function encode(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  const list: string[] = [];
  frames.forEach((f, i) => {
    const name = `f${String(i).padStart(5, "0")}.jpg`;
    fs.writeFileSync(path.join(dir, name), f.data);
    const dur = i + 1 < frames.length ? frames[i + 1].t - f.t : 0.5;
    list.push(`file '${name}'`, `duration ${Math.max(dur, 0.001).toFixed(4)}`);
  });
  const last = `file 'f${String(frames.length - 1).padStart(5, "0")}.jpg'`;
  list.push(last); // concat needs the last file twice
  fs.writeFileSync(path.join(dir, "frames.txt"), list.join("\n") + "\n");
  // The GIF opens on its last frame: the first frame is what a README shows before the GIF loads and
  // what a still capture shows, so it is the finished review (page patched, notes answered), not the
  // empty start. The loop runs last frame → last frame → start, so it adds no jump.
  fs.writeFileSync(
    path.join(dir, "frames-gif.txt"),
    [last, `duration ${GIF_POSTER_S}`, ...list].join("\n") + "\n",
  );
  const ff = (extra: string[], out: string, frameList = "frames.txt") => {
    const r = spawnSync(
      "ffmpeg",
      [
        "-y",
        "-v",
        "error",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        path.join(dir, frameList),
        ...extra,
        out,
      ],
      { encoding: "utf8" },
    );
    if (r.status !== 0) throw new Error(`ffmpeg failed for ${path.basename(out)}: ${r.stderr}`);
  };
  fs.mkdirSync(OUT, { recursive: true });
  const base = `fps=${FPS},scale=${W}:${H}:flags=lanczos,format=yuv420p`;
  ff(
    [
      "-vf",
      base,
      "-c:v",
      "libx264",
      "-preset",
      "slow",
      "-crf",
      "23",
      "-movflags",
      "+faststart",
      "-an",
    ],
    path.join(OUT, "demo.mp4"),
  );
  ff(
    ["-vf", base, "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "34", "-row-mt", "1", "-an"],
    path.join(OUT, "demo.webm"),
  );
  // GIF: shared palette, bayer dither. Drop the frame rate / colours until it is under budget.
  const gif = path.join(OUT, "demo.gif");
  for (const [fps, colors] of [
    [GIF_FPS, 128],
    [10, 96],
    [8, 64],
  ]) {
    const vf = `fps=${fps},scale=${GIF_WIDTH}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;
    ff(["-filter_complex", vf, "-loop", "0"], gif, "frames-gif.txt");
    if (fs.statSync(gif).size < MAX_GIF_BYTES) return;
  }
  throw new Error(`demo.gif is still ${fs.statSync(gif).size} bytes (limit ${MAX_GIF_BYTES})`);
}

// ── Run ─────────────────────────────────────────────────────────────────────────
const { browser, reason } = await launchBrowser();
if (!browser) {
  console.error(`Could not start a browser: ${reason}`);
  process.exit(2);
}
let exit = 0;
let poll: ReturnType<typeof startPoll> | undefined;
try {
  const context = await browser.newContext({
    viewport: { width: W, height: H },
    deviceScaleFactor: 1,
    // The theme is System by default; the recording stays dark.
    colorScheme: "dark",
  });
  // Off screen: open the other pages, then this one (it tops the Inbox), and start the server.
  for (const [project, file, title, text] of OTHER_PAGES) {
    const dir = checkout(project);
    fs.writeFileSync(path.join(dir, file), smallPage(title, text));
    const r = cli([file, "--no-open"], undefined, dir);
    if (r.status !== 0) throw new Error(`could not open ${file}: ${r.stdout}${r.stderr}`);
  }
  // Reviews are owner-only (SameSite=Lax cookie). Sign this browser in with the single-use
  // link `austere-axi login` prints, as a reviewer's browser is, and serve the stage from the
  // server's own origin so the review iframe is same-site and carries the cookie.
  // The recording runs `austere-axi plan.html` again, on screen.
  const prep = cli(["plan.html", "--no-open"]);
  const login = cli(["login", "plan.html"]);
  const loginUrl = /(https?:\/\/\S+)/.exec(login.stdout)?.[1];
  if (prep.status !== 0 || login.status !== 0 || !loginUrl)
    throw new Error(
      `could not sign in: ${prep.stdout}${prep.stderr}${login.stdout}${login.stderr}`,
    );
  const auth = await context.newPage();
  await auth.goto(loginUrl);
  await auth.close();
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  const stageUrl = `http://127.0.0.1:${PORT}/demo-stage`;
  await page.route(stageUrl, (route) => route.fulfill({ contentType: "text/html", body: STAGE }));
  await page.goto(stageUrl);
  await page.evaluate(() => document.fonts.ready);
  const stop = await startRecording(page);
  const pause = (ms: number) => page.waitForTimeout(ms);
  // Inside page.evaluate, T is the stage page's window.T (same methods).
  const T: StageTerminal = {
    type: (s, cps) => page.evaluate(([a, b]) => T.type(a, b), [s, cps] as const),
    out: (s, ms) => page.evaluate(([a, b]) => T.out(a, b), [s, ms] as const),
    raw: (h, c) => page.evaluate(([a, b]) => T.raw(a, b), [h, c] as const),
    idle: () => page.evaluate(() => T.idle()),
  };
  const review = page.frameLocator("#review");
  const artifact = review.frameLocator("iframe.frame");

  // 1. The agent writes the page.
  await pause(300);
  await T.raw("# the agent writes plan.html", "c");
  await pause(300);
  for (const l of PAGE.split("\n").filter((s) => /^\w+ = /.test(s))) {
    await T.raw(statementHtml(l), "src");
    await pause(80);
  }
  await pause(600);

  // 2. It opens the page for review.
  await T.type("austere-axi plan.html");
  await pause(300);
  const opened = cli(["plan.html", "--no-open"]);
  if (opened.status !== 0)
    throw new Error(`austere-axi plan.html failed: ${opened.stdout}${opened.stderr}`);
  const url = /^url: (\S+)/m.exec(opened.stdout)?.[1];
  if (!url) throw new Error(`no url in: ${opened.stdout}`);
  // The browser opens as the command prints, as it does without --no-open.
  await page.evaluate((u) => openReview(u), url);
  await T.out(tidy(opened.stdout));
  await artifact.locator("[data-oui-id='pg']").first().waitFor({ timeout: 20_000 });
  await review.locator(".composer .send").waitFor();
  await page.evaluate(() => showReview());
  await pause(900);

  // 3. The agent waits for feedback.
  await T.raw("", "");
  await T.type("austere-axi poll plan.html");
  poll = startPoll();
  await T.raw("# waits for the reviewer…", "c");
  await T.idle();
  await pause(700);

  // 4. The reviewer annotates a table cell and a diagram node, then sends.
  // The cursor glides to a part (or a point on the stage) with an ease-out, as a hand does.
  type Box = { x: number; y: number; width: number; height: number } | null;
  const inside = (b: Box, p: { x: number; y: number }): boolean =>
    !!b && p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;
  const moveTo = async (
    to: Locator | { x: number; y: number },
    { click = false, dx, dy }: { click?: boolean; dx?: number; dy?: number } = {},
  ) => {
    let x: number;
    let y: number;
    if ("boundingBox" in to) {
      await to.scrollIntoViewIfNeeded();
      const b = (await to.boundingBox())!;
      x = dx === undefined ? b.x + b.width / 2 : b.x + dx;
      // dy < 0 counts up from the bottom edge.
      y = dy === undefined ? b.y + b.height / 2 : dy < 0 ? b.y + b.height + dy : b.y + dy;
    } else ({ x, y } = to);
    const from = (await page.evaluate(() => window.__mouse)) || {
      x: REVIEW_W * 0.6,
      y: H * 0.75,
    };
    const steps = 22;
    for (let i = 1; i <= steps; i++) {
      const e = 1 - (1 - i / steps) ** 3;
      const px = from.x + (x - from.x) * e;
      const py = from.y + (y - from.y) * e;
      await page.mouse.move(px, py);
      await page.evaluate(
        ([a, b]) => {
          window.__mouse = { x: a, y: b };
          cursor(a, b);
        },
        [px, py],
      );
      await pause(16);
    }
    // A pointer leaving the artifact frame fires mouseleave on its document, and the runtime hides
    // its hover box then; the scripted pointer does not always produce it.
    const frame = await review.locator("iframe.frame").boundingBox();
    if (inside(frame, from) && !inside(frame, { x, y }))
      await artifact
        .locator("body")
        .evaluate(() => document.dispatchEvent(new MouseEvent("mouseleave")));
    await pause(220);
    if (click) {
      await page.evaluate(([a, b]) => cursor(a, b, true), [x, y]);
      await page.mouse.click(x, y);
    }
  };
  const cell = artifact
    .locator("td.openui-table-cell")
    .filter({ hasText: NOTES[0].target.cell })
    .first();
  // A page opens for reading: Annotate makes a click on a part open a note.
  await moveTo(review.locator('[data-mode="annotate"]').first(), { click: true });
  await pause(400);
  for (const note of NOTES) {
    const target = note.target.cell
      ? cell
      : artifact.locator(`[data-oui-id="${note.target.node}"]`).first();
    // On a cell, the pointer lands on its text. The note box opens beside the pointer (left of it near
    // the frame's right edge), so on the node the pointer lands low on its left side and the box
    // opens below the node instead of over its label.
    await moveTo(
      target,
      note.target.cell ? { click: true, dx: 36 } : { click: true, dx: 30, dy: -12 },
    );
    const box = artifact.locator(".austere-pop textarea");
    await box.waitFor({ timeout: 5000 });
    await pause(300);
    await box.pressSequentially(note.text, { delay: 34 });
    await pause(300);
    await box.press("Enter");
    await pause(650);
  }
  await moveTo(review.locator(".composer .send"), { click: true });
  const feedback = await poll.done;
  if (!/^status: feedback/m.test(feedback))
    throw new Error(`poll did not return feedback:\n${feedback}`);
  for (const n of NOTES)
    if (!feedback.includes(n.text))
      throw new Error(`poll is missing the note "${n.text}":\n${feedback}`);
  await pause(300);

  // 5. The agent reads the notes (the real poll output). On the page they stay outlined: the
  // reviewer hovers one and its callout shows the note, then moves off to the panel.
  await T.out(tidy(feedback), 60);
  await pause(300);
  await moveTo(cell, { dx: 36 });
  await artifact.locator(".austere-callout:not([hidden])").waitFor({ timeout: 5000 });
  await pause(1500);
  await moveTo({ x: REVIEW_W - 200, y: 380 });
  await pause(300);

  // 6. It patches the two statements the notes name.
  await T.raw("", "");
  await T.type("austere-axi patch plan.html <<'EOF'", 45);
  for (const l of PATCH.trimEnd().split("\n")) {
    await T.raw(statementHtml(l, true), "src");
    await pause(300);
  }
  await T.raw("EOF", "cmd");
  await pause(400);
  const patched = cli(["patch", "plan.html"], PATCH);
  if (!/^status: patched/m.test(patched.stdout))
    throw new Error(`patch failed: ${patched.stdout}${patched.stderr}`);
  await T.out(tidy(patched.stdout));
  // The page updates in place; the changed statements flash for ~2.4 s.
  await artifact.locator(".austere-flash").first().waitFor({ timeout: 10_000 });
  await pause(2400);

  // 7. The agent replies and goes back to polling; the reply lands in the conversation.
  await T.raw("", "");
  // A poll hands back a cursor; the next poll acknowledges it.
  const pollCursor = /^cursor: (\d+)/m.exec(feedback)?.[1];
  if (!pollCursor) throw new Error(`poll printed no cursor:\n${feedback}`);
  await T.type(`austere-axi poll plan.html --cursor ${pollCursor} --agent-reply "${REPLY}"`, 70);
  poll = startPoll(["--cursor", pollCursor, "--agent-reply", REPLY]);
  await review
    .locator(".msg.agent")
    .filter({ hasText: REPLY })
    .first()
    .waitFor({ timeout: 10_000 });
  await pause(2200);

  await stop();
  if (problems.length) console.warn(`page errors:\n${problems.join("\n")}`);
  console.log(
    `captured ${frames.length} frames over ${(frames.at(-1)!.t - frames[0].t).toFixed(1)} s`,
  );
  encode(path.join(TMP, "frames"));
  for (const f of ["demo.gif", "demo.mp4", "demo.webm"]) {
    console.log(
      `${path.relative(ROOT, path.join(OUT, f))}  ${(fs.statSync(path.join(OUT, f)).size / 1024).toFixed(0)} KB`,
    );
  }
} catch (err) {
  console.error((err as Error).stack || err);
  exit = 1;
} finally {
  poll?.child.kill();
  await browser.close();
  cli(["stop"]);
  if (flag("keep")) console.log(`kept ${TMP}`);
  else fs.rmSync(TMP, { recursive: true, force: true });
}
process.exit(exit);
