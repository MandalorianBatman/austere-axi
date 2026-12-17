// What the two demo recordings share: the page the agent writes and the notes it gets, the cards
// other agents posted, an isolated server and CLI to run them against, and the stage both draw: the
// real review page in a frame, a small terminal beside it that prints what the CLI really returned,
// a scripted pointer, and a camera. scripts/demo.ts (the README demo) leaves the camera at the
// stage's own size; scripts/movie.ts (the launch film) moves it from shot to shot.
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess, SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { Browser, FrameLocator, Locator, Page } from "playwright-core";
import { FONTS_CSS, PAGE, THEME_CSS } from "./demo-page.ts";
import { ROOT } from "./plugins.ts";

// ── The page the agent writes, and the two statements it patches in ────────────
export interface Note {
  /** The part the note points at: the table cell with this text, or the diagram node with this id. */
  target: { cell?: string; node?: string };
  text: string;
}
export const NOTES: Note[] = [
  { target: { cell: "5 days" }, text: "5 days is too long: can it fit in 3?" },
  { target: { node: "pg" }, text: "Add a read replica for failover" },
];
export const REPLY = "Effort is 3 days; Postgres now has a replica.";
/** Pages opened before the recording, so the hub is not empty: [project folder, file, title, text]. */
export const OTHER_PAGES = [
  ["web-app", "checkout.html", "Checkout redesign", "One page checkout, guest first."],
  [
    "auth-service",
    "login-outage.html",
    "Login outage review",
    "What failed on 12 Nov, and what changes.",
  ],
  ["auth-service", "rate-limits.html", "API rate limits", "Per-token limits for the public API."],
] as const;
export const smallPage = (title: string, text: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>
<body><script type="text/openui">
root = Stack([intro], "column", "l")
intro = Card([CardHeader("${title}"), MarkDownRenderer("${text}")])
</script></body></html>
`;

// ── The card the agent posts, and the cards other agents posted earlier ─────────
export const CARD_TITLE = "Where should the replica run?";
/** The card's one button: take the agent's default as it stands. */
export const CARD_ACTION = "Go with it";
export const CARD_DEFAULT = "Same region";
/** The option the reviewer picks over the agent's default. */
export const CARD_PICK = "Second region";
export const CARD_BODY = `root = Stack([why, pick])
why = TextContent("Postgres gets a read replica. Where it runs decides what a failover survives.")
pick = TradeoffChart("replica", "Low latency", "Survives a region outage", [same, second], "${CARD_DEFAULT}")
same = TradeoffOption("${CARD_DEFAULT}", 3, 1)
second = TradeoffOption("${CARD_PICK}", 2, 3)
`;
/**
 * Cards posted before the recording, one of each kind an agent posts, so the grid shows the agents'
 * work as it does in use: [project, task, title, card post flags, body]. The new card gets the
 * most urgent priority of them, so it leads the grid; the first of these, posted first, comes next
 * (the pager's J lands on it at the end).
 */
export const OTHER_CARDS: [string, string, string, string[], string | null][] = [
  [
    "web-app",
    "budgets",
    "Plan: shared budgets",
    ["--kind", "plan", "--action", "Approve", "--action", "Change it"],
    `root = Stack([why, plan])
why = TextContent("Three parts, each its own pull request. Part 2 touches sign-in, so a second agent checks it.")
plan = PlanStrip([p1, p2, p3])
p1 = PlanPart("The budgets table", [], false)
p2 = PlanPart("Invite a partner with their own sign-in", [1], true, "It touches sign-in.")
p3 = PlanPart("Split a bill between you", [1, 2], false)
`,
  ],
  [
    "web-app",
    "export",
    "Ready: Export CSV",
    ["--kind", "merge", "--action", "Merge it", "--action", "Hold off"],
    `root = Stack([what, risk])
what = TextContent("The Spending page has an Export CSV button. November gives 214 rows, the same as the page.")
risk = RiskRadar(["Blast radius: low - one new button on one page", "Behavior: low - nothing that worked before changes", "Undo: low - reverting removes the button", "Evidence: low - ran on real November data", "Sensitivity: medium - the file holds your spending", "Novelty: low - uses the app's download helper", "Dependencies: low - no new libraries"])
`,
  ],
  [
    "auth-service",
    "rebase",
    "Stuck: rebase conflict in session.ts",
    ["--action", "Done"],
    `root = Stack([why, steps])
why = TextContent("The rebase stopped on a conflict I should not choose for you.")
steps = YourSteps(["Run git status in auth-service and keep your side of session.ts.", "Run git rebase --continue, then press Done."], "Only you can unstick this")
`,
  ],
  [
    "auth-service",
    "load-test",
    "Load test finished: p99 at 41 ms",
    ["--detail", "10,000 sessions a minute for an hour, no errors."],
    null,
  ],
];

// ── The stage ──────────────────────────────────────────────────────────────────
export interface StageSize {
  /** The stage in CSS pixels: the review page's width, the terminal beside it. */
  W: number;
  H: number;
  REVIEW_W: number;
  /** The caption card's height above the terminal; 0 leaves the terminal the full height. */
  CAP_H: number;
  /** The viewport the stage is drawn in: the stage's own size, or the film's frame (the camera scales the stage to it). */
  VW: number;
  VH: number;
}

/** The camera's view of the stage: the point it looks at, and how many viewport pixels one stage pixel fills. */
export interface Camera {
  cx: number;
  cy: number;
  z: number;
}

export interface StageTerminal {
  type(text: string, cps?: number): Promise<void>;
  out(text: string, ms?: number): Promise<void>;
  raw(html: string, cls: string): Promise<void>;
  idle(): Promise<void>;
}

// Globals the stage page defines (see stageHtml); used inside page.evaluate callbacks.
declare global {
  interface Window {
    __mouse?: { x: number; y: number };
  }
  var T: StageTerminal;
  function openReview(url: string | undefined): void;
  function showReview(): void;
  function cursor(x: number, y: number, click?: boolean): void;
  function caption(n: number, text: string): void;
  /** Cuts to the view of (cx, cy) at zoom z, kept inside the stage; it ends a move under way. */
  function cam(cx: number, cy: number, z: number): void;
  /** Moves the camera to `to` over `ms` ("linear" at an even pace, "inout" eased); a cut or a new move ends it. */
  function camTo(to: Camera, ms: number, ease?: "linear" | "inout"): Promise<void>;
  function camNow(): Camera;
}

/** Terminal columns: 12.5px JetBrains Mono advances 7.5px; the card is 8px in from the edge, with a 1px border and 14px of padding each side. */
export const terminalCols = (s: StageSize): number =>
  Math.floor((s.W - s.REVIEW_W - 8 - 2 - 28) / 7.5);

/** A line cut to the terminal's width with an ellipsis. */
export const fit = (l: string, cols: number): string =>
  l.length > cols ? `${l.slice(0, cols - 1)}…` : l;
/**
 * Terminal text as the reader should see it. Nothing is rewritten: lines that do not fit
 * the pane are cut with an ellipsis, and the long hints (next:, source:, file paths,
 * the --no-open, sign-in and session notes, a card's lines the hub already shows) are left
 * out so the notes and the answer stay readable.
 */
const SKIP =
  /^\s*(browser: not opened|sign_in:|session:|next:|source:|file:|line:|excerpt:|title:|state:|actions:|updated:|answered:)/;
export const tidy = (s: string, cols: number): string =>
  s
    .split("\n")
    .filter((l) => l.trim() && !SKIP.test(l))
    .map((l) => fit(l, cols))
    .join("\n");
/** A statement as the terminal lists it: its name in the accent colour. Cut to the pane, or wrapped as a terminal does (the patch, whose change is at the end of the line). */
export const statementHtml = (l: string, cols: number, wrap = false): string =>
  (wrap ? l : fit(l, cols))
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/^(\w+)/, '<span class="k">$1</span>');

/**
 * The stage page: the real review page on the left, a terminal on the right, a pointer over both,
 * all inside a camera wrapper (#cam) the page's `cam` functions transform. Colours, type and radii
 * are the theme's (src/theme/, dark values: THEME_CSS).
 */
export const stageHtml = (s: StageSize): string => {
  const { W, H, REVIEW_W, CAP_H, VW, VH } = s;
  const SIDE_W = W - REVIEW_W;
  const cap = CAP_H > 0;
  return `<!doctype html><meta charset="utf-8"><style>
${FONTS_CSS}
${THEME_CSS}
*{box-sizing:border-box}html,body{margin:0;width:${VW}px;height:${VH}px;background:var(--background);overflow:hidden}
body{letter-spacing:var(--tracking-normal)}
#cam{position:absolute;left:0;top:0;width:${W}px;height:${H}px;transform-origin:0 0}
#review{position:absolute;left:0;top:0;width:${REVIEW_W}px;height:${H}px;border:0;background:var(--background)}
#idle{position:absolute;left:0;top:0;width:${REVIEW_W}px;height:${H}px;background:var(--background);display:flex;align-items:center;justify-content:center;color:var(--faint-foreground);font:var(--fs) var(--font-sans)}
${
  cap
    ? `#cap{position:absolute;left:${REVIEW_W}px;top:8px;width:${SIDE_W - 8}px;height:${CAP_H}px;background:var(--card);border:1px solid var(--border-subtle);border-radius:var(--radius-lg);display:flex;align-items:center;gap:14px;padding:0 18px;opacity:0}
#capn{flex:none;width:30px;height:30px;border-radius:50%;background:var(--primary);color:var(--primary-foreground);font:600 15px/30px var(--font-sans);text-align:center}
#capt{color:var(--foreground);font:600 19px/1.3 var(--font-sans);text-wrap:balance}`
    : ""
}
#term{position:absolute;left:${REVIEW_W}px;top:${cap ? CAP_H + 16 : 8}px;width:${SIDE_W - 8}px;height:${H - (cap ? CAP_H + 24 : 16)}px;background:var(--card);border:1px solid var(--border-subtle);border-radius:var(--radius-lg);overflow:hidden;color:var(--secondary-foreground);font:12.5px/18px var(--font-mono);display:flex;flex-direction:column}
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
<div id="cam">
<iframe id="review" src="about:blank"></iframe>
<div id="idle">No page open yet</div>
${cap ? '<div id="cap"><span id="capn"></span><span id="capt"></span></div>' : ""}
<div id="term"><div id="bar">Agent<span>~/auth-service</span></div><div id="screen"></div></div>
<svg id="cursor" viewBox="0 0 22 22"><path d="M3 2l14 8-6 1.6L8 18z" fill="#fff" stroke="#000" stroke-width="1.3" stroke-linejoin="round"/></svg>
<div id="ring"></div>
</div>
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
window.caption = (n, text) => {
  const cap = document.getElementById("cap");
  if (!cap) return;
  document.getElementById("capn").textContent = n;
  document.getElementById("capt").textContent = text;
  cap.style.opacity = 1;
  cap.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 350, easing: "ease-out" });
};
window.cursor = (x, y, click) => {
  const c = document.getElementById("cursor"), r = document.getElementById("ring");
  c.style.opacity = 1; c.style.transform = "translate(" + (x - 3) + "px," + (y - 2) + "px)";
  if (click) { r.style.left = x + "px"; r.style.top = y + "px"; r.animate([{ transform: "scale(.4)", opacity: 1 }, { transform: "scale(1.5)", opacity: 0 }], { duration: 450 }); }
};
// The camera: a transform on #cam. (cx, cy) is the stage point at the viewport's centre and z the
// viewport pixels one stage pixel fills; the view never leaves the stage. A cut (cam) or a new push
// (camTo) ends the push before it.
const camEl = document.getElementById("cam");
const VW = ${VW}, VH = ${VH}, SW = ${W}, SH = ${H};
const Z_MIN = Math.max(VW / SW, VH / SH);
let view = { cx: SW / 2, cy: SH / 2, z: Z_MIN };
let push = 0;
const place = (cx, cy, z) => {
  z = Math.max(z, Z_MIN);
  const hw = VW / 2 / z, hh = VH / 2 / z;
  view = { cx: Math.min(Math.max(cx, hw), SW - hw), cy: Math.min(Math.max(cy, hh), SH - hh), z };
  camEl.style.transform = "translate(" + (VW / 2 - view.cx * z) + "px," + (VH / 2 - view.cy * z) + "px) scale(" + z + ")";
};
window.cam = (cx, cy, z) => { push++; place(cx, cy, z); };
window.camTo = (to, ms, ease) => new Promise((done) => {
  const id = ++push;
  const from = { ...view }, t0 = performance.now();
  // A push-in moves at an even pace when the zoom grows geometrically.
  const step = (t) => {
    if (id !== push) return done();
    const p = ms <= 0 ? 1 : Math.min(1, (t - t0) / ms);
    const e = ease === "linear" ? p : p * p * (3 - 2 * p);
    place(from.cx + (to.cx - from.cx) * e, from.cy + (to.cy - from.cy) * e, from.z * Math.pow(to.z / from.z, e));
    if (p < 1) requestAnimationFrame(step);
    else done();
  };
  requestAnimationFrame(step);
});
window.camNow = () => ({ ...view });
place(view.cx, view.cy, view.z);
</script>`;
};

// ── Isolated environment ────────────────────────────────────────────────────────
export interface DemoEnv {
  /** The scratch dir: the projects, the server's state, the frames. */
  TMP: string;
  /** The project the agent works in. */
  WORK: string;
  PORT: number;
  /** Each project is a git checkout: its folder's name is the project's name. */
  checkout(name: string): string;
  /** The built CLI, run in `cwd` (the agent's project by default) against the scratch server. */
  cli(args: string[], input?: string, cwd?: string): SpawnSyncReturns<string>;
  /** A CLI command that waits (poll, card answer --wait), run in the background: its output once it ends. */
  background(args: string[]): { child: ChildProcess; done: Promise<string> };
}

const free = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => resolve(p));
    });
  });

/** A scratch server and CLI for a recording: nothing touches ~/.austere-axi or port 4388. Needs `npm run build`. */
export async function createDemoEnv(): Promise<DemoEnv> {
  const CLI = path.join(ROOT, "dist", "cli.mjs");
  for (const f of [
    CLI,
    path.join(ROOT, "dist", "austere.js"),
    path.join(ROOT, "dist", "chrome", "chrome.js"),
  ])
    if (!fs.existsSync(f)) {
      console.error(`${path.relative(ROOT, f)} is missing: run npm run build first`);
      process.exit(2);
    }
  for (const [tool, version] of [
    ["ffmpeg", "-version"],
    ["git", "--version"],
  ]) {
    if (spawnSync(tool, [version], { stdio: "ignore" }).status !== 0) {
      console.error(`${tool} is not on PATH (ffmpeg encodes the video; git makes the project)`);
      process.exit(2);
    }
  }
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "austere-demo-"));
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
  const background = (cliArgs: string[]) => {
    const child = spawn(process.execPath, [CLI, ...cliArgs], {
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
  return { TMP, WORK, PORT, checkout, cli, background };
}

// ── Where things are on the stage ───────────────────────────────────────────────
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
const inside = (b: Box | null, p: { x: number; y: number }): boolean =>
  !!b && p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;

/**
 * An element's box in stage pixels, whatever the camera frames: its box inside its own frame, plus
 * each frame element's place in its parent on the way up. The review frame's place is its layout
 * offset in #cam, which the camera's transform leaves alone. Playwright's boundingBox is in viewport
 * pixels instead, and for the artifact's sandboxed frame (which Chrome may draw in another process)
 * it would have to be mapped back through the camera.
 */
export async function stageBox(page: Page, target: Locator): Promise<Box> {
  const handle = await target.elementHandle({ timeout: 10_000 });
  if (!handle) throw new Error(`no element for ${String(target)}`);
  let frame = await handle.ownerFrame();
  // On the stage page itself (the terminal), the box is under the camera: map it back.
  const box = await handle.evaluate((e, onStage) => {
    const r = e.getBoundingClientRect();
    if (!onStage) return { x: r.x, y: r.y, width: r.width, height: r.height };
    const c = camNow();
    return {
      x: (r.x - innerWidth / 2) / c.z + c.cx,
      y: (r.y - innerHeight / 2) / c.z + c.cy,
      width: r.width / c.z,
      height: r.height / c.z,
    };
  }, frame === page.mainFrame());
  await handle.dispose();
  while (frame && frame !== page.mainFrame()) {
    const parent = frame.parentFrame();
    const owner = await frame.frameElement();
    const at = await owner.evaluate((e, onStage) => {
      const el = e as HTMLElement;
      if (onStage) return { x: el.offsetLeft + el.clientLeft, y: el.offsetTop + el.clientTop };
      const r = el.getBoundingClientRect();
      return { x: r.x + el.clientLeft, y: r.y + el.clientTop };
    }, parent === page.mainFrame());
    await owner.dispose();
    box.x += at.x;
    box.y += at.y;
    frame = parent;
  }
  return box;
}

// ── The pointer ─────────────────────────────────────────────────────────────────

export interface Pointer {
  /** Where the pointer is, in stage pixels. */
  at(): { x: number; y: number };
  /**
   * The pointer glides to a part (or a stage point) with an ease-out, as a hand does, and clicks
   * when asked. dx and dy are stage pixels from the part's top-left corner (dy < 0 counts up from
   * its bottom edge); without them the pointer lands on its centre.
   */
  moveTo(
    to: Locator | { x: number; y: number },
    opts?: { click?: boolean; dx?: number; dy?: number },
  ): Promise<void>;
}

/**
 * The scripted pointer, in stage pixels whatever the camera frames. The browser's own pointer is
 * sent the matching viewport point, so the real page is hovered and clicked as a reviewer's would.
 */
export function createPointer(page: Page, review: FrameLocator, s: StageSize): Pointer {
  const artifact = review.frameLocator("iframe.frame");
  let from = { x: s.REVIEW_W * 0.6, y: s.H * 0.75 };
  const toViewport = (c: Camera, p: { x: number; y: number }) => ({
    x: s.VW / 2 + (p.x - c.cx) * c.z,
    y: s.VH / 2 + (p.y - c.cy) * c.z,
  });
  return {
    at: () => ({ ...from }),
    async moveTo(to, { click = false, dx, dy } = {}) {
      let x: number;
      let y: number;
      if ("boundingBox" in to) {
        await to.scrollIntoViewIfNeeded();
        const b = await stageBox(page, to);
        x = dx === undefined ? b.x + b.width / 2 : b.x + dx;
        y = dy === undefined ? b.y + b.height / 2 : dy < 0 ? b.y + b.height + dy : b.y + dy;
      } else ({ x, y } = to);
      const steps = 22;
      for (let i = 1; i <= steps; i++) {
        const e = 1 - (1 - i / steps) ** 3;
        const px = from.x + (x - from.x) * e;
        const py = from.y + (y - from.y) * e;
        const v = toViewport(await page.evaluate(() => camNow()), { x: px, y: py });
        await page.mouse.move(v.x, v.y);
        await page.evaluate(
          ([a, b]) => {
            window.__mouse = { x: a, y: b };
            cursor(a, b);
          },
          [px, py],
        );
        await page.waitForTimeout(16);
      }
      // A pointer leaving the artifact frame fires mouseleave on its document, and the runtime hides
      // its hover box then; the scripted pointer does not always produce it.
      // Only while a review page shows: off it (the Cards view) the frame is gone, and boundingBox would
      // wait its whole timeout for it.
      const frameEl = review.locator("iframe.frame");
      const frame = (await frameEl.count()) ? await stageBox(page, frameEl) : null;
      if (inside(frame, from) && !inside(frame, { x, y }))
        await artifact
          .locator("body")
          .evaluate(() => document.dispatchEvent(new MouseEvent("mouseleave")))
          .catch(() => {});
      await page.waitForTimeout(220);
      if (click) {
        await page.evaluate(([a, b]) => cursor(a, b, true), [x, y]);
        const v = toViewport(await page.evaluate(() => camNow()), { x, y });
        await page.mouse.click(v.x, v.y);
      }
      from = { x, y };
    },
  };
}

// ── Opening the stage ───────────────────────────────────────────────────────────
export interface Stage {
  page: Page;
  /** The real hub and review page, and the artifact's frame inside it. */
  review: FrameLocator;
  artifact: FrameLocator;
  /** The stage's terminal, driven from Node. */
  T: StageTerminal;
  pointer: Pointer;
  /** Errors the stage or the review page threw. */
  problems: string[];
  /** What `austere-axi plan.html` printed when the page was opened off screen. */
  opened: string;
}

/**
 * Signs a fresh browser in as the owner and opens the stage on it, with the hub already holding
 * the other pages and the other agents' cards. The recording runs `austere-axi plan.html` again,
 * on screen.
 */
export async function openStage(
  browser: Browser,
  size: StageSize,
  scale: number,
  env: DemoEnv,
): Promise<Stage> {
  const context = await browser.newContext({
    viewport: { width: size.VW, height: size.VH },
    deviceScaleFactor: scale,
    // The theme is System by default; the recording stays dark.
    colorScheme: "dark",
  });
  // Off screen: open the other pages, post the other agents' cards, then open this page (it tops
  // the Inbox), and start the server.
  for (const [project, file, title, text] of OTHER_PAGES) {
    const dir = env.checkout(project);
    fs.writeFileSync(path.join(dir, file), smallPage(title, text));
    const r = env.cli([file, "--no-open"], undefined, dir);
    if (r.status !== 0) throw new Error(`could not open ${file}: ${r.stdout}${r.stderr}`);
  }
  for (const [project, task, title, flags, body] of OTHER_CARDS) {
    const r = env.cli(
      [
        "card",
        "post",
        "--project",
        project,
        "--task",
        task,
        "--title",
        title,
        "--priority",
        "2",
        ...flags,
        ...(body ? ["--body", "-"] : []),
      ],
      body ?? undefined,
      env.checkout(project),
    );
    if (!/^status: ok/m.test(r.stdout))
      throw new Error(`could not post "${title}": ${r.stdout}${r.stderr}`);
  }
  // Reviews are owner-only (SameSite=Lax cookie). Sign this browser in with the single-use
  // link `austere-axi login` prints, as a reviewer's browser is, and serve the stage from the
  // server's own origin so the review iframe is same-site and carries the cookie.
  const prep = env.cli(["plan.html", "--no-open"]);
  const login = env.cli(["login", "plan.html"]);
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
  const stageUrl = `http://127.0.0.1:${env.PORT}/demo-stage`;
  await page.route(stageUrl, (route) =>
    route.fulfill({ contentType: "text/html", body: stageHtml(size) }),
  );
  await page.goto(stageUrl);
  await page.evaluate(() => document.fonts.ready);
  const review = page.frameLocator("#review");
  return {
    page,
    review,
    artifact: review.frameLocator("iframe.frame"),
    // Inside page.evaluate, T is the stage page's own terminal (same methods).
    T: {
      type: (text, cps) => page.evaluate(([a, b]) => T.type(a, b), [text, cps] as const),
      out: (text, ms) => page.evaluate(([a, b]) => T.out(a, b), [text, ms] as const),
      raw: (html, cls) => page.evaluate(([a, b]) => T.raw(a, b), [html, cls] as const),
      idle: () => page.evaluate(() => T.idle()),
    },
    pointer: createPointer(page, review, size),
    problems,
    opened: prep.stdout,
  };
}

/** The part a note points at: the table cell with its text, or the diagram node with its id. */
export function noteTarget(artifact: FrameLocator, note: Note): Locator {
  return note.target.cell
    ? artifact.locator("td.openui-table-cell").filter({ hasText: note.target.cell }).first()
    : artifact.locator(`[data-oui-id="${note.target.node}"]`).first();
}

/**
 * Waits until the card bodies on screen in the Cards view have drawn. A body is a frame of its own,
 * 96px high until its page sends its height; one below the fold never loads (the frames load
 * lazily), so only those in view count.
 */
export async function cardsDrawn(review: FrameLocator): Promise<void> {
  const frames = review.locator(".cc iframe");
  for (const end = Date.now() + 15_000; Date.now() < end;) {
    const waiting = await frames.evaluateAll(
      (els) =>
        els.filter((e) => {
          const r = e.getBoundingClientRect();
          return r.top < innerHeight && r.bottom > 0 && (e as HTMLElement).style.height === "96px";
        }).length,
    );
    if (!waiting) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the card bodies in view did not draw within 15 s");
}

/**
 * The focused card's line saying its answer went. The dialog also always holds an empty `.cf-sent`
 * status for a step's terminal run (src/chrome/card-focus.tsx), and a locator's wait is strict, so
 * a bare `.cf-sent` matches two and throws: this one reads the sent line by its words.
 */
export const sentLine = (dialog: Locator): Locator =>
  dialog.locator(".cf-sent", { hasText: /^Sent / });
