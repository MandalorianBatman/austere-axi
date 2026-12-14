// npm run build && npm run social [-- --out docs/social-preview.png]
//
// Renders the 1200x630 social preview image (GitHub repo settings → Social preview,
// Open Graph / Twitter card on the site): the headline, the one-line pitch, and a real
// render of the demo page (scripts/lib/demo-page.ts) in a window shaped like the review
// page's view, with a reviewer's note on the Postgres node drawn as the review page shows
// one: the part outlined, its callout below. Colours, fonts and radii are the theme's (src/theme/,
// dark values). Needs Chrome or CHROME_PATH (as `npm run shot`) and `npm run build`.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { launchBrowser } from "./lib/browser.ts";
import { FONTS_CSS, PAGE, THEME_CSS } from "./lib/demo-page.ts";
import { ROOT } from "./lib/plugins.ts";

const args = process.argv.slice(2);
const outArg = args.indexOf("--out");
const OUT = path.resolve(ROOT, outArg >= 0 ? args[outArg + 1] : "docs/social-preview.png");
const runtime = path.join(ROOT, "dist", "austere.js");
if (!fs.existsSync(runtime)) {
  console.error("dist/austere.js is missing: run npm run build first");
  process.exit(2);
}

// The wordmark (site/wordmark.svg: the name in outlines, the crown on its a) as the headline; it takes the text colour.
const wordmark = fs
  .readFileSync(path.join(ROOT, "site", "wordmark.svg"), "utf8")
  .trim()
  .replace(/<title>[^<]*<\/title>/, "")
  .replace("<svg ", '<svg aria-hidden="true" ');

const { browser, reason } = await launchBrowser();
if (!browser) {
  console.error(`Could not start a browser: ${reason}`);
  process.exit(2);
}
try {
  // 1. The real artifact, rendered with the freshly built runtime.
  const PANEL_W = 600; // as placed on the card
  const SHOT_W = 840; // rendered wide enough that the diagram runs left to right, shown scaled down
  const SCALE = PANEL_W / SHOT_W;
  const PANEL_H = 452;
  const BAR_H = 44;
  const WIN_X = 572;
  const WIN_TOP = Math.round((630 - (PANEL_H + BAR_H)) / 2);
  const shot = await browser.newPage({
    viewport: { width: SHOT_W, height: Math.round(PANEL_H / SCALE) },
    deviceScaleFactor: 1.5,
    // A standalone page is always dark; this only keeps the card dark if that ever changes.
    colorScheme: "dark",
  });
  await shot.route(/\/(austere\.js|packs\/[\w-]+\/pack\.js)(\?.*)?$/, (route) => {
    const name = /\/(austere\.js|packs\/[\w-]+\/pack\.js)(\?.*)?$/.exec(route.request().url())![1];
    route.fulfill({ path: path.join(ROOT, "dist", name), contentType: "text/javascript" });
  });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "austere-social-"));
  fs.writeFileSync(path.join(tmp, "plan.html"), PAGE);
  await shot.goto(pathToFileURL(path.join(tmp, "plan.html")).href);
  await shot.waitForSelector('[data-oui-id="pg"]');
  await shot.waitForTimeout(1200);
  const png = await shot.screenshot();
  const pg = (await shot.locator('[data-oui-id="pg"]').first().boundingBox())!;
  await shot.close();
  fs.rmSync(tmp, { recursive: true, force: true });

  // 2. The card. The node's box on the card: the outline sits 4px outside it, as the runtime's does.
  const node = {
    x: WIN_X + 1 + pg.x * SCALE,
    y: WIN_TOP + 1 + BAR_H + pg.y * SCALE,
    w: pg.width * SCALE,
    h: pg.height * SCALE,
  };
  const CALLOUT_W = 330;
  const calloutX = Math.round(Math.min(node.x + node.w - CALLOUT_W + 24, 1200 - CALLOUT_W - 24));
  const calloutY = Math.round(node.y + node.h + 14);
  // lucide "folder" (ISC), as the review page's breadcrumb shows it.
  const folder = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>`;
  const html = `<!doctype html><meta charset="utf-8"><style>
${FONTS_CSS}
${THEME_CSS}
*{box-sizing:border-box}html,body{margin:0}
body{width:1200px;height:630px;overflow:hidden;position:relative;background:radial-gradient(760px 460px at 88% 8%,color-mix(in srgb,var(--primary) 10%,transparent) 0%,transparent 70%),var(--background);color:var(--foreground);font-family:var(--font-sans);letter-spacing:var(--tracking-normal)}
.left{position:absolute;left:72px;top:0;width:450px;height:630px;display:flex;flex-direction:column;justify-content:center}
.tag{font-size:15px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:var(--primary);margin-bottom:24px}
h1{margin:0 0 30px}h1 svg{display:block;height:92px;width:auto;max-width:100%}
p{margin:0;font-size:28px;line-height:1.36;letter-spacing:-.01em;color:var(--muted-foreground)}
p b{color:var(--foreground);font-weight:600}
.cmd{margin-top:38px;align-self:flex-start;font:20px/1 var(--font-mono);color:var(--secondary-foreground);background:var(--popover);border:1px solid var(--border-strong);border-radius:var(--radius-md);padding:14px 18px}
.cmd i{color:var(--success);font-style:normal}
.win{position:absolute;left:${WIN_X}px;top:${WIN_TOP}px;width:${PANEL_W + 2}px;height:${PANEL_H + BAR_H + 2}px;border-radius:var(--radius-lg);overflow:hidden;border:1px solid var(--border-subtle);background:var(--page);box-shadow:0 30px 80px color-mix(in srgb,var(--shadow-color) 55%,transparent)}
.win .bar{height:${BAR_H}px;display:flex;align-items:center;gap:8px;padding:0 16px;border-bottom:1px solid var(--border-subtle);font-size:15px;color:var(--faint-foreground)}
.win .bar svg{color:var(--faint-foreground)}
.win .bar b{color:var(--foreground);font-weight:500}
.win img{display:block;width:${PANEL_W}px;height:${PANEL_H}px}
.outline{position:absolute;left:${(node.x - 4).toFixed(1)}px;top:${(node.y - 4).toFixed(1)}px;width:${(node.w + 8).toFixed(1)}px;height:${(node.h + 8).toFixed(1)}px;border:2px dotted var(--primary);border-radius:var(--radius-md);opacity:.8}
.callout{position:absolute;left:${calloutX}px;top:${calloutY}px;width:${CALLOUT_W}px;display:flex;flex-direction:column;gap:8px;padding:14px 16px;background:var(--popover);border:1px solid var(--border-strong);border-radius:var(--radius-lg);box-shadow:var(--shadow-pop)}
.callout blockquote{margin:0;padding-left:10px;border-left:2px solid var(--muted-foreground);color:var(--muted-foreground);font-size:15px;line-height:1.3}
.callout div{font-size:19px;line-height:1.35;color:var(--foreground)}
.callout small{font-size:13px;color:var(--faint-foreground)}
</style>
<div class="left"><div class="tag">Agent review pages</div><h1 aria-label="austere-axi">${wordmark}</h1><p>The agent writes a few lines. <b>You click any part, leave a note,</b> and the page patches in place.</p><div class="cmd"><i>$</i> npx -y austere-axi --help</div></div>
<div class="win"><div class="bar">${folder}auth-service<span>›</span><b>Session storage migration</b></div><img src="data:image/png;base64,${png.toString("base64")}"></div>
<div class="outline"></div>
<div class="callout"><blockquote>Postgres · sessions table</blockquote><div>Add a read replica for failover</div><small>pg · Node</small></div>`;
  const card = await browser.newPage({
    viewport: { width: 1200, height: 630 },
    deviceScaleFactor: 1,
  });
  await card.setContent(html);
  await card.evaluate(() => document.fonts.ready);
  await card.waitForTimeout(200);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  await card.screenshot({ path: OUT });
  console.log(
    `${path.relative(ROOT, OUT)}  ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB (1200x630)`,
  );
} finally {
  await browser.close();
}
