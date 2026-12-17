// Cutting the film (scripts/movie.ts) from a recorded master: a cold open, the title, five acts and
// an end card.
//
// Picture: the cold open, the title and the end card are HTML animations in the theme's type,
// drawn by Chrome one frame at a time (every animation paused and set to the frame's time), so they
// move smoothly whatever the machine's load. Each shot is trimmed from the master and letterboxed
// to 1920x1080 (the stage fills 1920x960); the act's chapter is in the bar above, the subtitle in
// the bar below, and acts dip to black between them.
// Sound: the score (scripts/lib/movie-score.ts) follows the sections; the narration clips (vo-01 …
// in the voice folder) are placed on their shots, the score ducks under them, and the mix is
// levelled to -16 LUFS. Without the clips, the subtitles are timed at a narrator's pace.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Browser } from "playwright-core";
import { launchBrowser } from "./browser.ts";
import { FONTS_CSS, THEME_CSS } from "./demo-page.ts";
import { renderScore } from "./movie-score.ts";
import type { Section } from "./movie-score.ts";
import { ROOT } from "./plugins.ts";

export const FPS = 30;
const W = 1920;
const H = 1080;
/** The letterbox: the 1920x960 stage sits between two 60px bars (chapter above, subtitle below). */
const BAR = (H - 960) / 2;
const OPEN_S = 5.6;
const TITLE_S = 5.4;
const END_S = 8;
/** The dip to black between acts: this long out of one and into the next. */
const DIP_S = 0.3;

/**
 * The acts and their shots (scripts/movie.ts records them under these names). A shot plays from
 * its start for at most `max` seconds of the master, `speed` times as fast (typing and waiting
 * read quicker that way).
 */
interface Shot {
  name: string;
  speed?: number;
  max?: number;
}
const ACTS: { numeral: string; title: string; shots: Shot[] }[] = [
  { numeral: "I", title: "The page", shots: [{ name: "write", speed: 1.2 }] },
  {
    numeral: "II",
    title: "The note",
    shots: [
      { name: "annotate" },
      { name: "note-cell" },
      { name: "note-node" },
      { name: "send-notes" },
    ],
  },
  {
    numeral: "III",
    title: "The patch",
    shots: [
      { name: "poll" },
      { name: "callout" },
      { name: "patch", speed: 1.4 },
      { name: "flash" },
      { name: "reply", speed: 1.3 },
    ],
  },
  {
    numeral: "IV",
    title: "The question",
    shots: [{ name: "ask", speed: 1.6 }, { name: "cards" }, { name: "open" }],
  },
  {
    numeral: "V",
    title: "The answer",
    shots: [{ name: "pick" }, { name: "send" }, { name: "done" }],
  },
];

/**
 * The narration, one clip per line (vo-01 … in the voice folder), and where each line starts: [the
 * segment it belongs to, seconds into it]. A line never starts before the one ahead of it ends.
 * `onScreen` lines get no subtitle: the picture already shows their words.
 */
const NARRATION: { clip: string; text: string; at: [string, number]; onScreen?: true }[] = [
  { clip: "vo-01", text: "Every day, your agents hand you a wall of text.", at: ["open", 0.6] },
  { clip: "vo-02", text: "This is the other way.", at: ["title", 0.3] },
  {
    clip: "vo-03",
    text: "An agent writes a page. Tables, diagrams, cards. Real components, not chat.",
    at: ["write", 0.6],
  },
  { clip: "vo-04", text: "You click the part you mean, and leave a note.", at: ["note-cell", 0.2] },
  {
    clip: "vo-05",
    text: "The agent gets exactly what you pointed at, and patches only that.",
    at: ["poll", 0.3],
  },
  { clip: "vo-06", text: "The page updates in place.", at: ["flash", 0.3] },
  {
    clip: "vo-07",
    text: "Then it hits a decision that is yours. So it asks. On a card.",
    at: ["ask", 0.4],
  },
  { clip: "vo-08", text: "You pick. The agent goes on.", at: ["pick", 0.2] },
  {
    clip: "vo-09",
    text: "austere-axi. Review what your agent proposes, on a page you can click.",
    at: ["end", 1.2],
    onScreen: true,
  },
];
/** Words a narrator says in a second: the subtitles' timing in a cut made without the clips. */
const WORDS_PER_S = 2.6;

export interface CutOptions {
  /** The recorded master: master.mp4 and marks.json. */
  master: string;
  /** Where the film goes. */
  out: string;
  /** The folder with the narration clips, or "" for a cut without a voice. */
  voice: string;
}

const ffmpeg = (args: string[], what: string): string => {
  const r = spawnSync("ffmpeg", ["-y", "-hide_banner", ...args], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  if (r.status !== 0) throw new Error(`ffmpeg failed for ${what}: ${r.stderr.slice(-2000)}`);
  return r.stderr;
};
const duration = (file: string): number => {
  const r = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file],
    { encoding: "utf8" },
  );
  const d = Number(r.stdout.trim());
  if (!r.stdout.trim() || !Number.isFinite(d))
    throw new Error(`could not read the length of ${file}: ${r.stderr}`);
  return d;
};
/** Integrated loudness in LUFS (EBU R128, as loudnorm measures it). */
const loudness = (file: string): number => {
  const err = ffmpeg(
    ["-nostats", "-i", file, "-af", "loudnorm=print_format=json", "-f", "null", "-"],
    `measuring ${path.basename(file)}`,
  );
  const m = /"input_i"\s*:\s*"(-?[\d.]+)"/.exec(err);
  if (!m) throw new Error(`could not measure the loudness of ${file}`);
  return Number(m[1]);
};
const findClip = (dir: string, name: string): string | null => {
  for (const ext of ["wav", "mp3", "m4a", "flac"]) {
    const f = path.join(dir, `${name}.${ext}`);
    if (fs.existsSync(f)) return f;
  }
  return null;
};
const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

// The wordmark (site/wordmark.svg: the name in outlines, with the crown on its a); it takes the text colour.
const wordmark = fs
  .readFileSync(path.join(ROOT, "site", "wordmark.svg"), "utf8")
  .trim()
  .replace(/<title>[^<]*<\/title>/, "")
  .replace("<svg ", '<svg aria-hidden="true" ');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
  repository: { url: string };
};
/** The repository's address as the end card shows it: github.com/owner/name. */
const REPO = pkg.repository.url.replace(/^git\+https:\/\//, "").replace(/\.git$/, "");
const TAGLINE = "Review what your AI coding agent proposes on a page you can click.";
const COMMAND = "npx -y austere-axi --help";

/**
 * What the agent's answer looks like in chat: the cold open scrolls it past, dim, while the
 * narrator says it is a wall of text. The same plan as the page the film then shows.
 */
const WALL = [
  "Here is the plan for moving session storage from Redis to Postgres.",
  "**Background.** Sessions live in a single Redis instance today. When it fails over, every session is lost and users are logged out. The goal is durable sessions with no forced logout, without slowing down the login path.",
  "**Request path.** The client calls the API over HTTPS. The API reads and writes sessions over SQL, in a new sessions table in the existing Postgres database. The table holds the session id, the user id, the expiry, and a small JSON blob for flags.",
  "**Rollout options.** There are two ways to do this. The first is a big bang: deploy the new code, migrate every live session in one go, and switch reads and writes at once. It takes about 2 days, but the risk is high, because a bad migration logs everyone out and there is no easy way back.",
  "The second is dual-write: write every session to both Redis and Postgres for a week, compare reads in the background, then switch reads to Postgres and stop writing to Redis. It takes about 5 days, but the risk is low, because Redis stays the source of truth until the numbers match.",
  "I recommend dual-write. If you want it faster, I can cut the comparison window, but I would keep at least two days of matching reads before the switch.",
  "**Open questions.** Should the sessions table get a read replica? It would cover a failover of the primary, but it adds a little cost and some replication lag. Where should it run: the same region for latency, or a second region to survive a region outage? I have assumed the same region for now.",
  "**Next steps.** If this looks right, I will write the migration, add the dual-write behind a flag, and open a pull request for the first part. Let me know which option you prefer, and whether the effort estimate works for you.",
  "Here is the plan for moving session storage from Redis to Postgres.",
  "**Background.** Sessions live in a single Redis instance today. When it fails over, every session is lost and users are logged out.",
]
  .map((p) => `<p>${esc(p).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")}</p>`)
  .join("");

const BASE_CSS = `${FONTS_CSS}
${THEME_CSS}
*{box-sizing:border-box}
html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:#000}
body{font-family:var(--font-sans);color:var(--foreground);letter-spacing:var(--tracking-normal)}
.mark svg{display:block;width:100%;height:auto}
.full{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
`;

/** The cold open: a long chat answer scrolling past, dim, under a vignette; it ends on a hard cut. */
const OPEN_HTML = `<style>
.wall{position:absolute;left:50%;top:0;width:1180px;margin-left:-590px;color:var(--muted-foreground);font:400 27px/1.62 var(--font-sans);
  animation:scroll ${OPEN_S}s linear both, dim ${OPEN_S}s linear both}
.wall p{margin:0 0 30px}.wall b{color:var(--secondary-foreground);font-weight:600}
@keyframes scroll{from{transform:translateY(140px)}to{transform:translateY(-${Math.round(OPEN_S * 150)}px)}}
@keyframes dim{from{filter:blur(0)}to{filter:blur(1.6px)}}
.shade{position:absolute;inset:0;background:radial-gradient(ellipse 70% 62% at 50% 50%,transparent 0,rgba(0,0,0,.55) 70%,#000 100%),linear-gradient(#000 0,transparent 22%,transparent 72%,#000 100%)}
.in{position:absolute;inset:0;background:#000;animation:in .9s ease-out both}
@keyframes in{from{opacity:1}to{opacity:0}}
</style><div class="wall">${WALL}</div><div class="shade"></div><div class="in"></div>`;

/** The title: black, then the wordmark comes into focus, a rule draws under it, and the tagline. */
const TITLE_HTML = `<style>
.mark{width:760px;animation:focus 1.5s cubic-bezier(.2,.7,.2,1) 1.1s both}
@keyframes focus{from{opacity:0;filter:blur(18px);transform:scale(.94)}to{opacity:1;filter:blur(0);transform:none}}
.rule{width:110px;height:2px;margin:52px 0 40px;background:var(--primary);border-radius:1px;transform-origin:50% 50%;animation:rule .9s cubic-bezier(.2,.7,.2,1) 2.1s both}
@keyframes rule{from{transform:scaleX(0)}to{transform:none}}
p{margin:0;color:var(--muted-foreground);font:400 33px/1.45 var(--font-sans);animation:rise 1s ease-out 2.6s both}
@keyframes rise{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
.out{position:absolute;inset:0;background:#000;animation:out .5s ease-in ${TITLE_S - 0.5}s both}
@keyframes out{from{opacity:0}to{opacity:1}}
</style><div class="full"><div class="mark">${wordmark}</div><div class="rule"></div><p>${esc(TAGLINE)}</p></div><div class="out"></div>`;

/** The end card: the wordmark, the tagline, how to start and where the code is. */
const END_HTML = `<style>
.mark{width:600px;animation:fade 1s ease-out .2s both}
p{margin:44px 0 0;color:var(--muted-foreground);font:400 31px/1.4 var(--font-sans);animation:fade 1s ease-out .6s both}
code{margin-top:50px;padding:14px 28px;border:1px solid var(--border);border-radius:var(--radius-lg);font:500 26px var(--font-mono);color:var(--foreground);animation:fade 1s ease-out 1.1s both}
code i{font-style:normal;color:var(--primary);margin-right:.7em}
small{margin-top:26px;font:400 22px var(--font-mono);color:var(--faint-foreground);animation:fade 1s ease-out 1.4s both}
@keyframes fade{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
.out{position:absolute;inset:0;background:#000;animation:out 1.2s ease-in ${END_S - 1.2}s both}
@keyframes out{from{opacity:0}to{opacity:1}}
</style><div class="full"><div class="mark">${wordmark}</div><p>${esc(TAGLINE)}</p><code><i>$</i>${esc(COMMAND)}</code><small>${esc(REPO)}</small></div><div class="out"></div>`;

/** A 1920x60 strip for a bar: the chapter above the stage, or a subtitle below it. */
const STRIP_CSS = `${FONTS_CSS}
${THEME_CSS}
html,body{margin:0;width:${W}px;height:${BAR}px;overflow:hidden;background:transparent}
body{display:flex;align-items:center;justify-content:center;white-space:nowrap;font-family:var(--font-sans);color:var(--foreground)}
.chapter{font:500 17px var(--font-mono);letter-spacing:.34em;text-transform:uppercase;color:var(--muted-foreground)}
.chapter b{font-weight:500;color:var(--primary);margin-right:1.3em}
.subtitle{font:500 30px var(--font-sans);letter-spacing:.005em;text-shadow:0 1px 3px #000}
`;

/** Opens a page and fails loudly unless its fonts loaded (a fallback face would pass unnoticed). */
async function newPage(browser: Browser, css: string, body: string, h: number) {
  const page = await browser.newPage({ viewport: { width: W, height: h }, deviceScaleFactor: 1 });
  await page.setContent(
    `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${body}</body></html>`,
  );
  await page.evaluate(async () => {
    const root = getComputedStyle(document.documentElement);
    for (const name of ["--font-sans", "--font-mono"]) {
      const family = root.getPropertyValue(name).split(",")[0].trim();
      if (!(await document.fonts.load(`16px ${family}`)).length)
        throw new Error(`the font ${family} (${name}) did not load`);
    }
    await document.fonts.ready;
  });
  return page;
}

/** A transparent strip, as a PNG. */
async function strip(browser: Browser, body: string, file: string): Promise<void> {
  const page = await newPage(browser, STRIP_CSS, body, BAR);
  await page.screenshot({ path: file, omitBackground: true });
  await page.close();
}

/** An HTML animation as a video of `seconds`, drawn one frame at a time. */
async function animation(
  browser: Browser,
  body: string,
  seconds: number,
  dir: string,
  file: string,
): Promise<void> {
  const page = await newPage(browser, BASE_CSS, body, H);
  await page.evaluate(() => document.getAnimations().forEach((a) => a.pause()));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const n = Math.round(seconds * FPS);
  for (let i = 0; i < n; i++) {
    const ms = (i * 1000) / FPS;
    await page.evaluate((t) => {
      for (const a of document.getAnimations()) a.currentTime = t;
    }, ms);
    await page.screenshot({
      path: path.join(dir, `${String(i).padStart(5, "0")}.jpg`),
      type: "jpeg",
      quality: 95,
    });
  }
  await page.close();
  ffmpeg(
    [
      "-framerate",
      String(FPS),
      "-i",
      path.join(dir, "%05d.jpg"),
      "-frames:v",
      String(n),
      ...SEGMENT,
      file,
    ],
    path.basename(file),
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Every segment is encoded the same way, so the segments join without encoding again. */
const SEGMENT = [
  "-vf",
  "format=yuv420p",
  "-c:v",
  "libx264",
  "-preset",
  "veryfast",
  "-crf",
  "12",
  "-r",
  String(FPS),
  "-an",
];

interface Segment {
  name: string;
  /** Seconds into the film. */
  start: number;
  seconds: number;
}

/** Cuts the film and writes demo-movie.mp4 into opts.out. */
export async function cutFilm(opts: CutOptions): Promise<void> {
  if (spawnSync("ffprobe", ["-version"], { stdio: "ignore" }).status !== 0)
    throw new Error("ffprobe is not on PATH (it comes with ffmpeg)");
  const { master, out, voice } = opts;
  const video = path.join(master, "master.mp4");
  const marks = JSON.parse(fs.readFileSync(path.join(master, "marks.json"), "utf8")) as Record<
    string,
    number
  >;
  const work = path.join(master, "cut");
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });

  // ── Picture: the segments, each its own file ──
  const segments: Segment[] = [];
  const files: string[] = [];
  let frames = 0;
  const add = (name: string, n: number, file: string) => {
    segments.push({ name, start: frames / FPS, seconds: n / FPS });
    files.push(file);
    frames += n;
  };
  const { browser, reason } = await launchBrowser();
  if (!browser) throw new Error(`Could not start a browser for the titles: ${reason}`);
  try {
    for (const [name, html, seconds] of [
      ["open", OPEN_HTML, OPEN_S],
      ["title", TITLE_HTML, TITLE_S],
    ] as const) {
      const file = path.join(work, `${name}.mp4`);
      await animation(browser, html, seconds, path.join(work, name), file);
      add(name, Math.round(seconds * FPS), file);
    }
    ACTS.forEach((act, a) => {
      act.shots.forEach((shot, i) => {
        const from = marks[`${shot.name}.in`];
        const to = marks[`${shot.name}.out`];
        if (from === undefined || to === undefined)
          throw new Error(`the master has no marks for the shot "${shot.name}"`);
        const speed = shot.speed ?? 1;
        const length = Math.min(to - from, shot.max ?? Infinity);
        const n = Math.round((length / speed) * FPS);
        const fades = [
          i === 0 ? `fade=t=in:st=0:d=${DIP_S}` : "",
          i === act.shots.length - 1
            ? `fade=t=out:st=${(n / FPS - DIP_S).toFixed(3)}:d=${DIP_S}`
            : "",
        ].filter(Boolean);
        const file = path.join(work, `${String(a + 1)}-${String(i + 1)}-${shot.name}.mp4`);
        ffmpeg(
          [
            "-ss",
            from.toFixed(3),
            "-i",
            video,
            "-vf",
            [
              `setpts=(PTS-STARTPTS)/${speed}`,
              // A shot that ends at the master's last frame holds it, so it still has its n frames.
              "tpad=stop_mode=clone:stop_duration=2",
              `fps=${FPS}`,
              `pad=${W}:${H}:0:${BAR}:black`,
              ...fades,
              "format=yuv420p",
            ].join(","),
            "-frames:v",
            String(n),
            ...SEGMENT.slice(2),
            file,
          ],
          `the shot "${shot.name}"`,
        );
        add(shot.name, n, file);
      });
    });
    const endFile = path.join(work, "end.mp4");
    await animation(browser, END_HTML, END_S, path.join(work, "end"), endFile);
    add("end", Math.round(END_S * FPS), endFile);

    // ── The strips: a chapter per act, a subtitle per line ──
    for (const [a, act] of ACTS.entries())
      await strip(
        browser,
        `<div class="chapter"><b>${act.numeral}</b>${esc(act.title)}</div>`,
        path.join(work, `chapter-${a}.png`),
      );
    for (const [i, line] of NARRATION.entries())
      if (!line.onScreen)
        await strip(
          browser,
          `<div class="subtitle">${esc(line.text)}</div>`,
          path.join(work, `sub-${i}.png`),
        );
  } finally {
    await browser.close();
  }
  const total = frames / FPS;
  const seg = (name: string): Segment => {
    const s = segments.find((x) => x.name === name);
    if (!s) throw new Error(`no segment "${name}" in the film`);
    return s;
  };
  fs.writeFileSync(
    path.join(work, "segments.txt"),
    files.map((f) => `file '${f}'`).join("\n") + "\n",
  );
  const joined = path.join(work, "joined.mp4");
  ffmpeg(
    ["-f", "concat", "-safe", "0", "-i", path.join(work, "segments.txt"), "-c", "copy", joined],
    "joining the segments",
  );

  // ── Sound: the score, and the narration over it ──
  const sections: Section[] = [
    { at: 0, kind: "open" },
    { at: seg("title").start, kind: "title" },
    ...ACTS.map((act): Section => ({ at: seg(act.shots[0].name).start, kind: "act" })),
    { at: seg("end").start, kind: "end" },
  ];
  const music = path.join(work, "music.wav");
  renderScore(total, sections, music);
  let prevEnd = 0;
  const lines = NARRATION.map((line) => {
    const file = voice ? findClip(voice, line.clip) : null;
    const seconds = file ? duration(file) : line.text.split(/\s+/).length / WORDS_PER_S + 0.3;
    const owner = seg(line.at[0]);
    const start = Math.max(owner.start + line.at[1], prevEnd + 0.3);
    prevEnd = start + seconds;
    const over = start + seconds - (owner.start + owner.seconds);
    console.log(
      `  ${line.clip}  ${start.toFixed(2)}–${(start + seconds).toFixed(2)} s  ${file ? "clip" : "no clip: timed by its words"}${over > 0 ? `  (runs ${over.toFixed(2)} s past ${line.at[0]})` : ""}`,
    );
    return { ...line, file, start, end: start + seconds };
  });
  const voiced = lines.filter((l): l is typeof l & { file: string } => l.file !== null);
  let sound = music;
  if (voiced.length) {
    if (voiced.length < lines.length)
      console.warn(`  only ${voiced.length} of ${lines.length} narration clips are in ${voice}`);
    const voiceTrack = path.join(work, "voice.wav");
    ffmpeg(
      [
        ...voiced.flatMap((l) => ["-i", l.file]),
        "-filter_complex",
        [
          ...voiced.map(
            (l, i) =>
              `[${i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,highpass=f=70,adelay=delays=${Math.round(l.start * 1000)}:all=1[v${i}]`,
          ),
          `${voiced.map((_, i) => `[v${i}]`).join("")}amix=inputs=${voiced.length}:normalize=0,apad=whole_dur=${total.toFixed(3)},atrim=0:${total.toFixed(3)}[voice]`,
        ].join(";"),
        "-map",
        "[voice]",
        "-ar",
        "48000",
        voiceTrack,
      ],
      "the narration track",
    );
    // The voice at -17 LUFS; the score at -22 in the clear, ducked a further ~8 dB under the voice.
    const voiceGain = -17 - loudness(voiceTrack);
    const musicGain = -22 - loudness(music);
    sound = path.join(work, "mix.wav");
    ffmpeg(
      [
        "-i",
        music,
        "-i",
        voiceTrack,
        "-filter_complex",
        `[0:a]volume=${musicGain.toFixed(2)}dB[m];[1:a]volume=${voiceGain.toFixed(2)}dB,asplit=2[k][v];[m][k]sidechaincompress=threshold=0.03:ratio=4:attack=60:release=700:makeup=1[d];[d][v]amix=inputs=2:normalize=0,atrim=0:${total.toFixed(3)}[mix]`,
        "-map",
        "[mix]",
        "-ar",
        "48000",
        sound,
      ],
      "the mix",
    );
  }
  const gain = -16 - loudness(sound);

  // ── The film: the strips over the picture, the sound under it ──
  const inputs = ["-i", joined, "-i", sound];
  const graph = [
    // The limiter's ceiling is -1.5 dB: AAC overshoots a little, and the film's peaks stay under -1 dBTP.
    `[1:a]volume=${gain.toFixed(2)}dB,alimiter=limit=0.84:level=disabled,aresample=48000[a]`,
    // The screencast's JPEGs are full-range BT.601; a film for upload is BT.709 in video range,
    // which every player and site re-encoder reads the same way.
    "[0:v]scale=in_range=pc:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p[base]",
  ];
  let last = "base";
  let n = 2;
  const lay = (png: string, y: number, from: number, to: number, fade: number) => {
    inputs.push("-loop", "1", "-framerate", String(FPS), "-t", to.toFixed(3), "-i", png);
    graph.push(
      `[${n}:v]format=rgba,fade=t=in:st=${from.toFixed(3)}:d=${fade}:alpha=1,fade=t=out:st=${(to - fade).toFixed(3)}:d=${fade}:alpha=1[s${n}]`,
      `[${last}][s${n}]overlay=0:${y}:eof_action=pass:enable='between(t,${from.toFixed(3)},${to.toFixed(3)})'[v${n}]`,
    );
    last = `v${n}`;
    n++;
  };
  ACTS.forEach((act, a) => {
    const first = seg(act.shots[0].name);
    const end = seg(act.shots[act.shots.length - 1].name);
    lay(
      path.join(work, `chapter-${a}.png`),
      0,
      first.start + 0.15,
      end.start + end.seconds - 0.1,
      0.4,
    );
  });
  lines.forEach((line, i) => {
    if (!line.onScreen)
      lay(path.join(work, `sub-${i}.png`), H - BAR, line.start - 0.05, line.end + 0.3, 0.15);
  });
  fs.mkdirSync(out, { recursive: true });
  const film = path.join(out, "demo-movie.mp4");
  ffmpeg(
    [
      ...inputs,
      "-filter_complex",
      graph.join(";"),
      "-map",
      `[${last}]`,
      "-map",
      "[a]",
      "-c:v",
      "libx264",
      "-preset",
      "slow",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      "-color_range",
      "tv",
      "-colorspace",
      "bt709",
      "-color_primaries",
      "bt709",
      "-color_trc",
      "bt709",
      "-r",
      String(FPS),
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-t",
      total.toFixed(3),
      "-movflags",
      "+faststart",
      film,
    ],
    "the film",
  );
  // A still for sites that ask for one (the film opens on black): the title card, fully drawn.
  const poster = path.join(out, "demo-movie-poster.png");
  ffmpeg(
    ["-ss", (seg("title").start + 3.5).toFixed(3), "-i", film, "-frames:v", "1", poster],
    "the poster",
  );
  console.log(
    `${path.relative(ROOT, film) || film}  ${(fs.statSync(film).size / 1024 / 1024).toFixed(1)} MB, ${total.toFixed(1)} s, ${voiced.length ? `${voiced.length} narration clips` : "no narration"}`,
  );
}
