// npm run build && npm run movie [-- --out <dir>] [--voice <dir>] [--keep]
// npm run movie -- --cut-only --master <dir> [--out <dir>] [--voice <dir>]   cut a kept master again
//
// Records austere-axi at work through a moving camera and cuts a short film of it for launch posts:
// a cold open, the title, five acts and an end card, with an original score, subtitles and, when
// the narration clips are given, a voice-over. The story is the README demo's (scripts/demo.ts),
// told in shots:
//   I.   the agent writes a page and opens it for review;
//   II.  the reviewer turns on Annotate, notes a table cell and a diagram node, and sends;
//   III. the agent's poll returns both notes, it patches only those statements, the page updates in
//        place, and its reply lands;
//   IV.  the agent has a question, posts it as a card and waits; the reviewer opens the Cards view;
//   V.   the reviewer picks the other option over the agent's default and sends it; the agent's
//        `card answer --wait` prints the answer.
//
// Everything on screen is the real thing (scripts/lib/demo-stage.ts): the real server, the real CLI,
// the real hub and review page, driven by Playwright. The camera is a transform on the stage, so a
// close-up is drawn at full resolution, not enlarged afterwards. Each shot cuts to its own framing
// of the part it is about and pushes in slowly while its action runs.
//
// The master (master.mp4, 1920x960 at 30 frames a second, and marks.json, when each shot starts
// and ends) goes to a temp dir, kept with --keep; the cut is scripts/lib/movie-cut.ts.
// The narration clips are vo-01 … vo-09 (WAV or MP3) in the --voice folder; without them the film
// has the score and subtitles only. Output (default .dev/, not committed: the film is for posting,
// and the README keeps the silent demo): demo-movie.mp4, 1920x1080, H.264 + AAC, and
// demo-movie-poster.png, its title card as a still.
// Needs: Chrome or CHROME_PATH (as `npm run shot`), ffmpeg, ffprobe and git on PATH, `npm run build`.
// A run takes a few minutes and does not touch ~/.austere-axi: scripts/lib/demo-stage.ts points
// AUSTERE_AXI_STATE_DIR at a temp dir.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Locator } from "playwright-core";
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
  stageBox,
  statementHtml,
  terminalCols,
  tidy,
} from "./lib/demo-stage.ts";
import type { Box, Camera } from "./lib/demo-stage.ts";
import { FPS, cutFilm } from "./lib/movie-cut.ts";
import { ROOT } from "./lib/plugins.ts";

const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes(`--${name}`);
const value = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : undefined;
};
const OUT = path.resolve(ROOT, value("out") ?? ".dev");
const VOICE = value("voice") ? path.resolve(value("voice")!) : "";
const given = value("master");
if (flag("cut-only") && !given) {
  console.error("--cut-only needs --master <dir> (a master kept with --keep)");
  process.exit(2);
}
const MASTER = given
  ? path.resolve(given)
  : fs.mkdtempSync(path.join(os.tmpdir(), "austere-movie-"));

// The stage is the README demo's width (the same review page and terminal, no caption card) and
// half as tall: the camera frames it into 1920x960, which the cut letterboxes to 1920x1080 with the
// chapter above and the subtitles below.
const SIZE = { W: 1536, H: 768, REVIEW_W: 1088, CAP_H: 0, VW: 1920, VH: 960 };
const COLS = terminalCols(SIZE);

type Point = { x: number; y: number };
const centre = (b: Box): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
/**
 * A camera on stage point p framing a w-wide view (w/2 tall). The stage page keeps it on the stage;
 * `onPage` also keeps it on the review page (w at most REVIEW_W), so a close-up of the page shows no
 * strip of terminal at its edge.
 */
const view = (p: Point, w: number, onPage = false): Camera => ({
  cx: onPage ? Math.min(Math.max(p.x, w / 2), SIZE.REVIEW_W - w / 2) : p.x,
  cy: p.y,
  z: SIZE.VW / w,
});
/** How much nearer a shot's camera gets while it runs, and over how long; a shorter shot stops partway. */
const PUSH = 0.86;
const PUSH_MS = 9000;

// ── Record ──────────────────────────────────────────────────────────────────────
async function record(): Promise<boolean> {
  const { browser, reason } = await launchBrowser();
  if (!browser) {
    console.error(`Could not start a browser: ${reason}`);
    process.exit(2);
  }
  let ok = true;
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
    // Screencast: one JPEG per paint (the stage repaints every frame), at most FPS a second.
    const framesDir = path.join(MASTER, "frames");
    fs.mkdirSync(framesDir, { recursive: true });
    const cdp = await page.context().newCDPSession(page);
    const times: number[] = [];
    // Frames the browser had queued can still arrive after stopScreencast is sent; they are dropped
    // once the capture ends, so none is written after the frames folder is removed.
    let capturing = true;
    cdp.on("Page.screencastFrame", (f) => {
      cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
      if (!capturing) return;
      const t = f.metadata.timestamp!;
      if (times.length && t - times[times.length - 1] < 1 / FPS - 0.004) return;
      fs.writeFileSync(
        path.join(framesDir, `f${String(times.length).padStart(5, "0")}.jpg`),
        Buffer.from(f.data, "base64"),
      );
      times.push(t);
    });
    await cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: 95,
      maxWidth: SIZE.VW,
      maxHeight: SIZE.VH,
      everyNthFrame: 1,
    });
    // A frame's timestamp is when it was drawn, in seconds since the epoch, as Date.now() counts.
    const marks: Record<string, number> = {};
    const mark = (name: string) => {
      marks[name] = Date.now() / 1000;
    };
    const pause = (ms: number) => page.waitForTimeout(ms);
    /** Two paints, so the cut's first frame is drawn before the shot's clock starts. */
    const painted = () =>
      page.evaluate(
        () =>
          new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      );
    /** A slow push in towards `to`, not awaited: the next cut or move ends it. */
    const pushTo = (to: Camera) => {
      page.evaluate(([c, ms]) => camTo(c, ms, "linear"), [to, PUSH_MS] as const).catch(() => {});
    };
    let onPage = false;
    /**
     * One shot: cut to a framing of `aim`, push in slowly while the action runs. `pageShot` is the
     * same, framed on the review page alone.
     */
    const shot = async (
      name: string,
      aim: Locator | Point | (() => Promise<Point>),
      width: number,
      action: () => Promise<void>,
      pageOnly = false,
    ) => {
      onPage = pageOnly;
      const p =
        typeof aim === "function"
          ? await aim()
          : "boundingBox" in aim
            ? centre(await stageBox(page, aim))
            : aim;
      const from = view(p, width, onPage);
      await page.evaluate((c) => cam(c.cx, c.cy, c.z), from);
      await painted();
      // Chrome shows the old framing until the stage is drawn at the new scale, and the review's
      // frames (out of process) draw a few frames after that: without this wait a shot opens on a
      // few frames of the last one and a half-drawn page.
      await pause(450);
      mark(`${name}.in`);
      pushTo(view(p, width * PUSH, onPage));
      await action();
      mark(`${name}.out`);
    };
    const pageShot = (
      name: string,
      aim: Locator | Point | (() => Promise<Point>),
      width: number,
      action: () => Promise<void>,
    ) => shot(name, aim, width, action, true);
    /** Mid-shot, the camera moves to frame `p`, w wide, and pushes in from there. */
    const follow = async (p: Point, w: number, ms = 800) => {
      await page.evaluate(([c, t]) => camTo(c, t), [view(p, w, onPage), ms] as const);
      pushTo(view(p, w * PUSH, onPage));
    };
    /** Where the terminal's newest lines are, a little below its last one (more are coming). */
    const terminal = async (): Promise<Point> => {
      const b = await stageBox(page, page.locator("#screen > div").last());
      return { x: SIZE.REVIEW_W + (SIZE.W - SIZE.REVIEW_W) / 2, y: b.y + 140 };
    };
    let poll: ReturnType<typeof wait> | undefined;
    let feedback = "";
    let answer: ReturnType<typeof wait> | undefined;
    let cardId = "";
    const dialog = review.getByRole("dialog");
    const body = dialog.frameLocator(".cf-body iframe");

    // ── I. The page: the agent writes it and opens it for review ──
    await pause(300);
    // The whole stage, pushing in towards the page as it opens.
    await shot("write", { x: SIZE.REVIEW_W / 2, y: SIZE.H / 2 }, SIZE.W, async () => {
      await T.raw("# the agent writes plan.html", "c");
      await pause(300);
      for (const l of PAGE.split("\n").filter((s) => /^\w+ = /.test(s))) {
        await T.raw(statementHtml(l, COLS), "src");
        await pause(80);
      }
      await pause(500);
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
      await pause(1200);
      // The agent waits for feedback.
      await T.raw("", "");
      await T.type("austere-axi poll plan.html");
      poll = wait(["poll", "plan.html"]);
      await T.raw("# waits for the reviewer…", "c");
      await T.idle();
      await pause(1000);
    });

    // ── II. The note: Annotate on, a note on a table cell and one on a diagram node, send ──
    const annotate = review.locator('.modebar [data-mode="annotate"]');
    await pageShot("annotate", annotate, 800, async () => {
      await pause(300);
      await pointer.moveTo(annotate, { click: true });
      await artifact
        .locator("html.austere-annotating")
        .waitFor({ state: "attached", timeout: 5000 });
      await pause(700);
    });
    /** A note on its part: click it, type, Enter. On a cell the pointer lands on its text; on the
     *  node it lands low on its left side, so the note box opens below the node, not over its label. */
    const leaveNote = async (i: number) => {
      const note = NOTES[i];
      await pointer.moveTo(
        noteTarget(artifact, note),
        note.target.cell ? { click: true, dx: 36 } : { click: true, dx: 30, dy: -12 },
      );
      const box = artifact.locator(".austere-pop textarea");
      await box.waitFor({ timeout: 5000 });
      // The note box opens beside its part, on whichever side has room: frame the two together.
      const a = await stageBox(page, noteTarget(artifact, note));
      const b = await stageBox(page, artifact.locator(".austere-pop"));
      const x0 = Math.min(a.x, b.x);
      const y0 = Math.min(a.y, b.y);
      const x1 = Math.max(a.x + a.width, b.x + b.width);
      const y1 = Math.max(a.y + a.height, b.y + b.height);
      await follow({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, 820, 700);
      await box.pressSequentially(note.text, { delay: 34 });
      await pause(400);
      await box.press("Enter");
      await pause(600);
    };
    await pageShot("note-cell", noteTarget(artifact, NOTES[0]), 820, () => leaveNote(0));
    await pageShot("note-node", noteTarget(artifact, NOTES[1]), 820, () => leaveNote(1));
    const send = review.locator(".composer .send");
    await pageShot("send-notes", send, 960, async () => {
      await pointer.moveTo(send, { click: true });
      feedback = await poll!.done;
      if (!/^status: feedback/m.test(feedback))
        throw new Error(`poll did not return feedback:\n${feedback}`);
      for (const n of NOTES)
        if (!feedback.includes(n.text))
          throw new Error(`poll is missing the note "${n.text}":\n${feedback}`);
      await pause(500);
    });

    // ── III. The patch: the notes come back, the agent patches those two statements, the page
    // updates in place, the reply lands ──
    await shot("poll", terminal, 900, async () => {
      await T.out(tidy(feedback, COLS), 60);
      await pause(900);
    });
    await pageShot("callout", noteTarget(artifact, NOTES[0]), 820, async () => {
      // The notes stay outlined on the page: hovering one opens its callout.
      await pointer.moveTo(noteTarget(artifact, NOTES[0]), { dx: 36 });
      await artifact.locator(".austere-callout:not([hidden])").waitFor({ timeout: 5000 });
      await pause(1500);
      await pointer.moveTo({ x: SIZE.REVIEW_W - 200, y: SIZE.H / 2 });
      await pause(200);
    });
    await shot("patch", terminal, 900, async () => {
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
    });
    // Both patched parts: the diagram node and the table cell (now "3 days").
    const patchedParts = async (): Promise<Point> => {
      const a = centre(await stageBox(page, noteTarget(artifact, NOTES[1])));
      const b = centre(
        await stageBox(
          page,
          artifact.locator("td.openui-table-cell").filter({ hasText: "3 days" }),
        ),
      );
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    };
    await pageShot("flash", patchedParts, 900, async () => {
      // The page updates in place; the changed statements flash for ~2.4 s.
      await artifact.locator(".austere-flash").first().waitFor({ timeout: 10_000 });
      await pause(2600);
    });
    const composer = review.locator(".composer");
    await shot(
      "reply",
      async () => {
        const b = await stageBox(page, composer);
        return { x: b.x + b.width / 2 + 120, y: b.y - 80 };
      },
      1000,
      async () => {
        await T.raw("", "");
        // A poll hands back a cursor; the next poll acknowledges it.
        const pollCursor = /^cursor: (\d+)/m.exec(feedback)?.[1];
        if (!pollCursor) throw new Error(`poll printed no cursor:\n${feedback}`);
        await T.type(
          `austere-axi poll plan.html --cursor ${pollCursor} --agent-reply "${REPLY}"`,
          70,
        );
        poll = wait(["poll", "plan.html", "--cursor", pollCursor, "--agent-reply", REPLY]);
        await review
          .locator(".msg.agent")
          .filter({ hasText: REPLY })
          .first()
          .waitFor({ timeout: 10_000 });
        await pause(2000);
      },
    );

    // ── IV. The question: the agent posts a card and waits; the reviewer opens the Cards view ──
    await shot("ask", terminal, 900, async () => {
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
      cardId = /^id: (\S+)/m.exec(posted.stdout)?.[1] ?? "";
      if (!/^status: ok/m.test(posted.stdout) || !cardId)
        throw new Error(`card post failed: ${posted.stdout}${posted.stderr}`);
      await T.out(tidy(posted.stdout, COLS));
      await T.type(`austere-axi card answer ${cardId} --wait 30m`);
      answer = wait(["card", "answer", cardId, "--wait", "30m"]);
      await T.raw("# waits for the answer…", "c");
      await T.idle();
      await pause(600);
    });
    // The review page's width, from the top bar down (the stage moves a framing that would reach
    // above its top edge down to it); once the cards are in, the camera moves to the agent's card.
    await pageShot("cards", { x: SIZE.REVIEW_W / 2, y: 0 }, SIZE.REVIEW_W, async () => {
      await pointer.moveTo(review.locator('#topbar a[data-view="cards"]'), { click: true });
      const card = review.locator(`[data-card="${cardId}"]`);
      await card.waitFor({ timeout: 10_000 });
      await cardsDrawn(review);
      await pause(700);
      await follow(centre(await stageBox(page, card)), 860, 1200);
      await pause(1400);
    });
    await pageShot("open", { x: SIZE.REVIEW_W / 2, y: 300 }, SIZE.REVIEW_W, async () => {
      // The title, not the middle: the middle is the card's body, whose form takes the click.
      await pointer.moveTo(review.locator(`[data-card="${cardId}"] .cc-title`), { click: true });
      await dialog.locator(".cf-title", { hasText: CARD_TITLE }).waitFor({ timeout: 10_000 });
      await dialog.locator('.cf-body iframe:not([style*="height: 160px"])').waitFor();
      await body.getByText(CARD_PICK).waitFor();
      await pause(1400);
    });

    // ── V. The answer: the other option over the agent's default, sent alone; the agent goes on ──
    await pageShot("pick", body.getByText(CARD_PICK), 1000, async () => {
      // A click in the moment between the body drawing and its form taking its defaults is undone by
      // them: click again until the dialog counts the pick.
      for (let i = 0; ; i++) {
        await pointer.moveTo(body.getByText(CARD_PICK), { click: true });
        try {
          await dialog
            .locator(".cf-count", { hasText: "1 of 1 picked" })
            .waitFor({ timeout: 1500 });
          break;
        } catch (err) {
          if (i === 3) throw err;
        }
      }
      await pause(900);
    });
    const sendNow = dialog.getByRole("button", { name: /^Send now/ });
    await pageShot("send", sendNow, 1000, async () => {
      await pointer.moveTo(sendNow, { click: true });
      await dialog.locator(".cf-sent").waitFor({ timeout: 10_000 });
      // On to the next card (J) while the sent card's body reloads: the hub does not put the sent pick
      // back, so its form would show the default again, as if that were the answer.
      await pause(250);
      await dialog.press("j");
      await dialog
        .locator(".cf-title", { hasText: OTHER_CARDS[0][2] })
        .waitFor({ timeout: 10_000 });
      await pause(600);
    });
    await shot("done", terminal, 900, async () => {
      const answered = await answer!.done;
      if (!answered.includes(`"${CARD_PICK}"`))
        throw new Error(`card answer did not return the answer:\n${answered}`);
      await T.out(tidy(answered, COLS), 60);
      await pause(2500);
    });

    capturing = false;
    await cdp.send("Page.stopScreencast").catch(() => {});
    if (problems.length) console.warn(`page errors:\n${problems.join("\n")}`);
    // The marks as seconds into the master, whose first frame is the first one drawn.
    const t0 = times[0];
    const at = Object.fromEntries(
      Object.entries(marks).map(([k, t]) => [k, Number((t - t0).toFixed(3))]),
    );
    fs.writeFileSync(path.join(MASTER, "marks.json"), JSON.stringify(at, null, 2) + "\n");
    // The frames as a constant-rate video: each one lasts until the next was drawn.
    const list: string[] = [];
    times.forEach((t, i) => {
      const dur = i + 1 < times.length ? times[i + 1] - t : 0.5;
      list.push(
        `file 'f${String(i).padStart(5, "0")}.jpg'`,
        `duration ${Math.max(dur, 0.001).toFixed(4)}`,
      );
    });
    list.push(`file 'f${String(times.length - 1).padStart(5, "0")}.jpg'`); // concat needs the last file twice
    fs.writeFileSync(path.join(framesDir, "frames.txt"), list.join("\n") + "\n");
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
        path.join(framesDir, "frames.txt"),
        "-vf",
        `fps=${FPS},format=yuv420p`,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "10",
        "-an",
        path.join(MASTER, "master.mp4"),
      ],
      { encoding: "utf8" },
    );
    if (r.status !== 0) throw new Error(`ffmpeg failed for master.mp4: ${r.stderr}`);
    fs.rmSync(framesDir, { recursive: true, force: true });
    console.log(
      `recorded ${times.length} frames over ${(times.at(-1)! - t0).toFixed(1)} s into ${MASTER}`,
    );
  } catch (err) {
    console.error((err as Error).stack || err);
    ok = false;
  } finally {
    for (const run of waiting) run.child.kill();
    await browser.close();
    cli(["stop"]);
    fs.rmSync(env.TMP, { recursive: true, force: true });
  }
  return ok;
}

let exit = 0;
if (flag("cut-only") || (await record())) {
  try {
    await cutFilm({ master: MASTER, out: OUT, voice: VOICE });
  } catch (err) {
    console.error((err as Error).stack || err);
    exit = 1;
  }
} else exit = 1;
if (flag("keep") || given) console.log(`kept ${MASTER}`);
else fs.rmSync(MASTER, { recursive: true, force: true });
process.exit(exit);
