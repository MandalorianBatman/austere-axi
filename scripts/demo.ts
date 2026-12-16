// npm run build && npm run demo [-- --out docs] [--keep]
//
// Records austere-axi at work for the README, the site and launch posts, with a caption per step:
//   1. an agent writes a page in OpenUI Lang and opens it → the browser shows it under the hub's top bar;
//   2. the reviewer turns on the Annotate tool, clicks a table cell and a diagram node, types a note on
//      each, presses Send;
//   3. the agent's `poll` returns both while the notes stay outlined on the page (hovering one opens its
//      callout) → the agent `patch`es two statements → the page updates in place, the changed
//      statements flash, and the agent's reply closes the notes;
//   4. the agent posts a card (`card post`, a TradeoffChart) and waits for the answer → the reviewer
//      opens the Cards tab, where the agents' other cards wait too, and opens the new card;
//   5. the reviewer picks the other option over the agent's default and sends the card alone (Send
//      now), then goes on to the next card, and the agent's `card answer --wait` prints the answer.
//
// Everything on screen is the real thing: the real server, the real CLI
// (dist/cli.mjs) and the real hub and review page driven by Playwright. The terminal pane
// is a small HTML terminal that prints what those CLI commands actually returned.
// The page lives in a git checkout (`auth-service`), beside three pages and four cards made off
// screen, so the hub holds projects, pages and cards as it does in use.
//
// Outputs (default docs/): demo.mp4 and demo.webm (1920x1080, 16:9, which also suits a social post),
// demo.gif (< 5 MB, smaller; its first frame is the finished review, from the end of step 3).
// Needs: Chrome or CHROME_PATH (as `npm run shot`), ffmpeg and git on PATH, `npm run build`.
// A run takes a few minutes and does not touch ~/.austere-axi (state is a temp dir).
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
  function caption(n: number, text: string): void;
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
// The stage in CSS pixels. Headless Chrome's screencast sends frames at this size whatever the
// device scale (the browser still draws at SCALE), so the encode scales them by SCALE: a 1920x1080
// video (16:9, the size a social feed serves at full quality), its type a quarter larger than 1x.
const W = 1536;
const H = 864;
const SCALE = 1.25;
const OUT_W = Math.round(W * SCALE);
const OUT_H = Math.round(H * SCALE);
// The review page as a laptop browser shows it: at 1088 the artifact frame beside the panel is
// wide enough that the note box opens beside the part (under 640 it is a bottom sheet) and the
// diagram runs left to right, and the Cards view (under 1100) lays its grid three cards across.
const REVIEW_W = 1088;
const SIDE_W = W - REVIEW_W;
/** The caption's card, above the terminal. */
const CAP_H = 78;
// Terminal columns: 12.5px JetBrains Mono advances 7.5px; the card is 8px in from the edge, with a
// 1px border and 14px of padding each side.
const COLS = Math.floor((SIDE_W - 8 - 2 - 28) / 7.5);
const FPS = 25;
const GIF_FPS = 12;
const GIF_WIDTH = Math.round(W * 0.8); // 13px chrome text stays ~10px
const MAX_GIF_BYTES = 5 * 1024 * 1024;
/** Seconds the GIF's poster (the finished review, shown first) holds before the recording starts. */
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
/** Pages opened before the recording, so the hub is not empty: [project folder, file, title, text]. */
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

/** One caption per step, above the terminal: what the step shows, for a viewer with the sound off. */
const CAPTIONS = [
  "The agent writes a page in OpenUI Lang",
  "You click any part and leave a note",
  "The agent patches only what you pointed at",
  "Agents ask you questions as cards",
  "You answer in place; the agent goes on",
] as const;

// ── The card the agent posts, and the cards other agents posted earlier ─────────
const CARD_TITLE = "Where should the replica run?";
/** The card's one button: take the agent's default as it stands. */
const CARD_ACTION = "Go with it";
const CARD_DEFAULT = "Same region";
/** The option the reviewer picks over the agent's default. */
const CARD_PICK = "Second region";
const CARD_BODY = `root = Stack([why, pick])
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
const OTHER_CARDS: [string, string, string, string[], string | null][] = [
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
/** A CLI command that waits (poll, card answer --wait), run in the background: its output once it ends. */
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
/** A line cut to the terminal's width with an ellipsis. */
const fit = (l: string): string => (l.length > COLS ? `${l.slice(0, COLS - 1)}…` : l);
/**
 * Terminal text as the reader should see it. Nothing is rewritten: lines that do not fit
 * the pane are cut with an ellipsis, and the long hints (next:, source:, file paths,
 * the --no-open, sign-in and session notes, a card's lines the hub already shows) are left
 * out so the notes and the answer stay readable.
 */
const SKIP =
  /^\s*(browser: not opened|sign_in:|session:|next:|source:|file:|line:|excerpt:|title:|state:|actions:|updated:|answered:)/;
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
#cap{position:absolute;left:${REVIEW_W}px;top:8px;width:${SIDE_W - 8}px;height:${CAP_H}px;background:var(--card);border:1px solid var(--border-subtle);border-radius:var(--radius-lg);display:flex;align-items:center;gap:14px;padding:0 18px;opacity:0}
#capn{flex:none;width:30px;height:30px;border-radius:50%;background:var(--primary);color:var(--primary-foreground);font:600 15px/30px var(--font-sans);text-align:center}
#capt{color:var(--foreground);font:600 19px/1.3 var(--font-sans);text-wrap:balance}
#term{position:absolute;left:${REVIEW_W}px;top:${CAP_H + 16}px;width:${SIDE_W - 8}px;height:${H - CAP_H - 24}px;background:var(--card);border:1px solid var(--border-subtle);border-radius:var(--radius-lg);overflow:hidden;color:var(--secondary-foreground);font:12.5px/18px var(--font-mono);display:flex;flex-direction:column}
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
<div id="cap"><span id="capn"></span><span id="capt"></span></div>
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
window.caption = (n, text) => {
  const cap = document.getElementById("cap");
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
</script>`;

// ── Screencast: CDP frames with timestamps → constant-rate video via ffmpeg ─────
const frames: { t: number; data: Buffer }[] = [];
/** The frame the GIF opens on: the last one of the review, once the agent's reply has landed. */
let posterAt = -1;
async function startRecording(page: Page): Promise<() => Promise<void>> {
  const cdp = await page.context().newCDPSession(page);
  cdp.on("Page.screencastFrame", (f) => {
    frames.push({ t: f.metadata.timestamp!, data: Buffer.from(f.data, "base64") });
    cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: 92,
    maxWidth: OUT_W,
    maxHeight: OUT_H,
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
  const file = (i: number) => `file 'f${String(i).padStart(5, "0")}.jpg'`;
  list.push(file(frames.length - 1)); // concat needs the last file twice
  fs.writeFileSync(path.join(dir, "frames.txt"), list.join("\n") + "\n");
  // The GIF opens on the finished review (page patched, notes answered), not the empty start: its
  // first frame is what a README shows before the GIF loads and what a still capture shows.
  fs.writeFileSync(
    path.join(dir, "frames-gif.txt"),
    [file(posterAt < 0 ? frames.length - 1 : posterAt), `duration ${GIF_POSTER_S}`, ...list].join(
      "\n",
    ) + "\n",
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
  const base = `fps=${FPS},scale=${OUT_W}:${OUT_H}:flags=lanczos,format=yuv420p`;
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
/** The CLI commands still waiting in the background: ended when the run ends. */
const waiting: ReturnType<typeof background>[] = [];
const wait = (cliArgs: string[]) => {
  const run = background(cliArgs);
  waiting.push(run);
  return run;
};
try {
  const context = await browser.newContext({
    viewport: { width: W, height: H },
    deviceScaleFactor: SCALE,
    // The theme is System by default; the recording stays dark.
    colorScheme: "dark",
  });
  // Off screen: open the other pages, post the other agents' cards, then open this page (it tops
  // the Inbox), and start the server.
  for (const [project, file, title, text] of OTHER_PAGES) {
    const dir = checkout(project);
    fs.writeFileSync(path.join(dir, file), smallPage(title, text));
    const r = cli([file, "--no-open"], undefined, dir);
    if (r.status !== 0) throw new Error(`could not open ${file}: ${r.stdout}${r.stderr}`);
  }
  for (const [project, task, title, flags, body] of OTHER_CARDS) {
    const r = cli(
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
      checkout(project),
    );
    if (!/^status: ok/m.test(r.stdout))
      throw new Error(`could not post "${title}": ${r.stdout}${r.stderr}`);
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
  const step = (n: number) =>
    page.evaluate(([a, b]) => caption(a, b), [n, CAPTIONS[n - 1]] as const);
  const review = page.frameLocator("#review");
  const artifact = review.frameLocator("iframe.frame");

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
    // Only while a review page shows: off it (the Cards view) the frame is gone, and boundingBox would
    // wait its whole timeout for it.
    const frameEl = review.locator("iframe.frame");
    const frame = (await frameEl.count()) ? await frameEl.boundingBox() : null;
    if (inside(frame, from) && !inside(frame, { x, y }))
      await artifact
        .locator("body")
        .evaluate(() => document.dispatchEvent(new MouseEvent("mouseleave")))
        .catch(() => {});
    await pause(220);
    if (click) {
      await page.evaluate(([a, b]) => cursor(a, b, true), [x, y]);
      await page.mouse.click(x, y);
    }
  };

  // 1. The agent writes the page and opens it for review.
  await pause(300);
  await step(1);
  await T.raw("# the agent writes plan.html", "c");
  await pause(300);
  for (const l of PAGE.split("\n").filter((s) => /^\w+ = /.test(s))) {
    await T.raw(statementHtml(l), "src");
    await pause(80);
  }
  await pause(600);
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

  // The agent waits for feedback.
  await T.raw("", "");
  await T.type("austere-axi poll plan.html");
  let poll = wait(["poll", "plan.html"]);
  await T.raw("# waits for the reviewer…", "c");
  await T.idle();
  await pause(500);

  // 2. The reviewer turns on the Annotate tool (its tip names the key), notes a table cell and a
  // diagram node, then sends.
  await step(2);
  await pause(400);
  await moveTo(review.locator('.modebar [data-mode="annotate"]'), { click: true });
  await artifact.locator("html.austere-annotating").waitFor({ state: "attached", timeout: 5000 });
  await pause(500);
  const cell = artifact
    .locator("td.openui-table-cell")
    .filter({ hasText: NOTES[0].target.cell })
    .first();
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

  // 3. The agent reads the notes (the real poll output). On the page they stay outlined: the
  // reviewer hovers one and its callout shows the note, then moves off to the panel.
  await step(3);
  await T.out(tidy(feedback), 60);
  await pause(300);
  await moveTo(cell, { dx: 36 });
  await artifact.locator(".austere-callout:not([hidden])").waitFor({ timeout: 5000 });
  await pause(1500);
  await moveTo({ x: REVIEW_W - 200, y: H / 2 });
  await pause(300);

  // It patches the two statements the notes name.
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

  // The agent replies and goes back to polling; the reply lands in the conversation.
  await T.raw("", "");
  // A poll hands back a cursor; the next poll acknowledges it.
  const pollCursor = /^cursor: (\d+)/m.exec(feedback)?.[1];
  if (!pollCursor) throw new Error(`poll printed no cursor:\n${feedback}`);
  await T.type(`austere-axi poll plan.html --cursor ${pollCursor} --agent-reply "${REPLY}"`, 70);
  poll = wait(["poll", "plan.html", "--cursor", pollCursor, "--agent-reply", REPLY]);
  await review
    .locator(".msg.agent")
    .filter({ hasText: REPLY })
    .first()
    .waitFor({ timeout: 10_000 });
  await pause(1800);
  posterAt = frames.length - 1;

  // 4. The agent asks a question as a card and waits for the answer; the reviewer opens the Cards
  // tab, where the other agents' cards wait too.
  await step(4);
  await T.raw("", "");
  await T.raw("# the agent asks: card.txt", "c");
  await pause(200);
  for (const l of CARD_BODY.split("\n").filter((s) => /^\w+ = /.test(s))) {
    await T.raw(statementHtml(l), "src");
    await pause(80);
  }
  await pause(300);
  const post = [
    "card",
    "post",
    "--project",
    "auth-service",
    "--title",
    CARD_TITLE,
    "--body",
    "card.txt",
    "--action",
    CARD_ACTION,
    "--priority",
    "1",
  ];
  fs.writeFileSync(path.join(WORK, "card.txt"), CARD_BODY);
  await T.type(`austere-axi ${post.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ")}`, 70);
  const posted = cli(post);
  const cardId = /^id: (\S+)/m.exec(posted.stdout)?.[1];
  if (!/^status: ok/m.test(posted.stdout) || !cardId)
    throw new Error(`card post failed: ${posted.stdout}${posted.stderr}`);
  await T.out(tidy(posted.stdout));
  await T.type(`austere-axi card answer ${cardId} --wait 30m`);
  const answer = wait(["card", "answer", cardId, "--wait", "30m"]);
  await T.raw("# waits for the answer…", "c");
  await T.idle();
  await pause(300);
  await moveTo(review.locator('#topbar a[data-view="cards"]'), { click: true });
  const card = review.locator(`[data-card="${cardId}"]`);
  await card.waitFor({ timeout: 10_000 });
  // Each card's body is a frame of its own, 96px high until its body has drawn and sent its height.
  for (const end = Date.now() + 15_000; Date.now() < end; await pause(100))
    if (!(await review.locator('.cc iframe[style*="height: 96px"]').count())) break;
  await pause(1800);
  // The title, not the middle: the middle is the card's body, whose form takes the click.
  await moveTo(card.locator(".cc-title"), { click: true });
  const dialog = review.getByRole("dialog");
  await dialog.locator(".cf-title", { hasText: CARD_TITLE }).waitFor({ timeout: 10_000 });
  await dialog.locator('.cf-body iframe:not([style*="height: 160px"])').waitFor();
  const body = dialog.frameLocator(".cf-body iframe");
  await body.getByText(CARD_PICK).waitFor();
  await pause(900);

  // 5. The reviewer picks the other option over the agent's default and sends it alone (the card
  // says it was sent), then goes on to the next card; the agent's wait returns the answer.
  await step(5);
  await pause(300);
  // A click in the moment between the body drawing and its form taking its defaults is undone by
  // them: click again until the dialog counts the pick.
  for (let i = 0; ; i++) {
    await moveTo(body.getByText(CARD_PICK), { click: true });
    try {
      await dialog.locator(".cf-count", { hasText: "1 of 1 picked" }).waitFor({ timeout: 1500 });
      break;
    } catch (err) {
      if (i === 3) throw err;
    }
  }
  await pause(700);
  await moveTo(dialog.getByRole("button", { name: /^Send now/ }), { click: true });
  await dialog.locator(".cf-sent").waitFor({ timeout: 10_000 });
  // On to the next card (J) while the sent card's body reloads: the hub does not put the sent pick
  // back, so its form would show the default again, as if that were the answer.
  await pause(250);
  await dialog.press("j");
  await dialog.locator(".cf-title", { hasText: OTHER_CARDS[0][2] }).waitFor({ timeout: 10_000 });
  const answered = await answer.done;
  if (!answered.includes(`"${CARD_PICK}"`))
    throw new Error(`card answer did not return the answer:\n${answered}`);
  await T.out(tidy(answered), 60);
  await moveTo({ x: REVIEW_W - 120, y: H - 60 });
  await dialog.locator('.cf-body iframe:not([style*="height: 160px"])').waitFor();
  await pause(2800);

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
  for (const run of waiting) run.child.kill();
  await browser.close();
  cli(["stop"]);
  if (flag("keep")) console.log(`kept ${TMP}`);
  else fs.rmSync(TMP, { recursive: true, force: true });
}
process.exit(exit);
