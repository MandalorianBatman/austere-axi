// npm run build && npm run demo [-- --out docs] [--keep]
//
// Records austere-axi at work for the README and the site, with a caption per step (the launch
// film cut from the same flow is scripts/movie.ts):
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
// screen, so the hub holds projects, pages and cards as it does in use (scripts/lib/demo-stage.ts).
//
// Outputs (default docs/): demo.mp4 and demo.webm (1920x1080, 16:9, which also suits a social post),
// demo.gif (< 5 MB, smaller; its first frame is the finished review, from the end of step 3).
// Needs: Chrome or CHROME_PATH (as `npm run shot`), ffmpeg and git on PATH, `npm run build`.
// A run takes a few minutes and does not touch ~/.austere-axi: scripts/lib/demo-stage.ts points
// AUSTERE_AXI_STATE_DIR at a temp dir.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright-core";
import { launchBrowser } from "./lib/browser.ts";
import { PAGE, PATCH } from "./lib/demo-page.ts";
import {
  CARD_ACTION,
  CARD_BODY,
  CARD_PICK,
  CARD_TITLE,
  NOTES,
  OTHER_CARDS,
  REPLY,
  cardsDrawn,
  createDemoEnv,
  noteTarget,
  openStage,
  sentLine,
  statementHtml,
  terminalCols,
  tidy,
} from "./lib/demo-stage.ts";
import { ROOT } from "./lib/plugins.ts";

const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes(`--${name}`);
const value = (name: string, fallback: string): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : fallback;
};
const OUT = path.resolve(ROOT, value("out", "docs"));
// The stage in CSS pixels, drawn at device scale 1 in a 1920x1080 viewport (16:9, the size a social
// feed serves at full quality): the camera's resting zoom (VW / W) scales it by 1.25, so its type is
// a quarter larger than 1x. Not a device scale of 1.25: with it, Chrome 159 lays the page's frame
// (sandboxed, an origin of its own) out at 1/1.25 of its box, and a click on the page stops at the
// frame element, so no note box opens.
const SIZE = { W: 1536, H: 864, REVIEW_W: 1088, CAP_H: 78, VW: 1920, VH: 1080 };
const OUT_W = SIZE.VW;
const OUT_H = SIZE.VH;
// The review page as a laptop browser shows it: at 1088 the artifact frame beside the panel is
// wide enough that the note box opens beside the part (under 640 it is a bottom sheet) and the
// diagram runs left to right, and the Cards view (under 1100) lays its grid three cards across.
const COLS = terminalCols(SIZE);
const FPS = 25;
const GIF_FPS = 12;
const GIF_WIDTH = Math.round(SIZE.W * 0.8); // 13px chrome text stays ~10px
const MAX_GIF_BYTES = 5 * 1024 * 1024;
/** Seconds the GIF's poster (the finished review, shown first) holds before the recording starts. */
const GIF_POSTER_S = 0.5;

/** One caption per step, above the terminal: what the step shows, for a viewer with the sound off. */
const CAPTIONS = [
  "The agent writes a page in OpenUI Lang",
  "You click any part and leave a note",
  "The agent patches only what you pointed at",
  "Agents ask you questions as cards",
  "You answer in place; the agent goes on",
] as const;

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
const env = await createDemoEnv();
const { cli } = env;
/** The CLI commands still waiting in the background: ended when the run ends. */
const waiting: ReturnType<typeof env.background>[] = [];
const wait = (cliArgs: string[]) => {
  const run = env.background(cliArgs);
  waiting.push(run);
  return run;
};
try {
  const { page, review, artifact, T, pointer, problems, opened } = await openStage(
    browser,
    SIZE,
    1,
    env,
  );
  const stop = await startRecording(page);
  const pause = (ms: number) => page.waitForTimeout(ms);
  const step = (n: number) =>
    page.evaluate(([a, b]) => caption(a, b), [n, CAPTIONS[n - 1]] as const);
  const moveTo = pointer.moveTo;

  // 1. The agent writes the page and opens it for review.
  await pause(300);
  await step(1);
  await T.raw("# the agent writes plan.html", "c");
  await pause(300);
  for (const l of PAGE.split("\n").filter((s) => /^\w+ = /.test(s))) {
    await T.raw(statementHtml(l, COLS), "src");
    await pause(80);
  }
  await pause(600);
  await T.type("austere-axi plan.html");
  await pause(300);
  const url = /^url: (\S+)/m.exec(opened)?.[1];
  if (!url) throw new Error(`no url in: ${opened}`);
  // The browser opens as the command prints, as it does without --no-open.
  await page.evaluate((u) => openReview(u), url);
  await T.out(tidy(opened, COLS));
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
  for (const note of NOTES) {
    const target = noteTarget(artifact, note);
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
  await T.out(tidy(feedback, COLS), 60);
  await pause(300);
  await moveTo(noteTarget(artifact, NOTES[0]), { dx: 36 });
  await artifact.locator(".austere-callout:not([hidden])").waitFor({ timeout: 5000 });
  await pause(1500);
  await moveTo({ x: SIZE.REVIEW_W - 200, y: SIZE.H / 2 });
  await pause(300);

  // It patches the two statements the notes name.
  await T.raw("", "");
  await T.type("austere-axi patch plan.html <<'EOF'", 45);
  for (const l of PATCH.trimEnd().split("\n")) {
    await T.raw(statementHtml(l, COLS, true), "src");
    await pause(300);
  }
  await T.raw("EOF", "cmd");
  await pause(400);
  const patched = cli(["patch", "plan.html"], PATCH);
  if (!/^status: patched/m.test(patched.stdout))
    throw new Error(`patch failed: ${patched.stdout}${patched.stderr}`);
  await T.out(tidy(patched.stdout, COLS));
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
    await T.raw(statementHtml(l, COLS), "src");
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
  fs.writeFileSync(path.join(env.WORK, "card.txt"), CARD_BODY);
  await T.type(`austere-axi ${post.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ")}`, 70);
  const posted = cli(post);
  const cardId = /^id: (\S+)/m.exec(posted.stdout)?.[1];
  if (!/^status: ok/m.test(posted.stdout) || !cardId)
    throw new Error(`card post failed: ${posted.stdout}${posted.stderr}`);
  await T.out(tidy(posted.stdout, COLS));
  await T.type(`austere-axi card answer ${cardId} --wait 30m`);
  const answer = wait(["card", "answer", cardId, "--wait", "30m"]);
  await T.raw("# waits for the answer…", "c");
  await T.idle();
  await pause(300);
  await moveTo(review.locator('#topbar a[data-view="inbox"]'), { click: true });
  const card = review.locator(`[data-card="${cardId}"]`);
  await card.waitFor({ timeout: 10_000 });
  await cardsDrawn(review);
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
  // A click in the moment between the body drawing and its form restoring saved values can be
  // lost: click again until the dialog counts the pick.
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
  await sentLine(dialog).waitFor({ timeout: 10_000 });
  // On to the next card (J) while the sent card's body reloads: the hub keeps the sent card's picks,
  // so the reloaded form shows the answer that was sent.
  await pause(250);
  await dialog.press("j");
  await dialog.locator(".cf-title", { hasText: OTHER_CARDS[0][2] }).waitFor({ timeout: 10_000 });
  const answered = await answer.done;
  if (!answered.includes(`"${CARD_PICK}"`))
    throw new Error(`card answer did not return the answer:\n${answered}`);
  await T.out(tidy(answered, COLS), 60);
  await moveTo({ x: SIZE.REVIEW_W - 120, y: SIZE.H - 60 });
  await dialog.locator('.cf-body iframe:not([style*="height: 160px"])').waitFor();
  await pause(2800);

  await stop();
  if (problems.length) console.warn(`page errors:\n${problems.join("\n")}`);
  console.log(
    `captured ${frames.length} frames over ${(frames.at(-1)!.t - frames[0].t).toFixed(1)} s`,
  );
  encode(path.join(env.TMP, "frames"));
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
  if (flag("keep")) console.log(`kept ${env.TMP}`);
  else fs.rmSync(env.TMP, { recursive: true, force: true });
}
process.exit(exit);
