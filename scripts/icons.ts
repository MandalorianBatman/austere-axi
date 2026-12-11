// npm run icons
//
// Re-renders the hub's app icons, src/chrome/icons/hub-<size>.png, from site/app-icon.svg: what an install of the hub
// as a web app shows (src/cli/manifest.ts), and a notification's art. The PNGs are committed, so `npm run build` only
// copies them and needs no browser; run this when the mark changes. Needs Chrome or CHROME_PATH (as `npm run shot`).
import fs from "node:fs";
import path from "node:path";
import { ICON_SIZES } from "../src/cli/manifest.ts";
import { launchBrowser } from "./lib/browser.ts";
import { ROOT } from "./lib/plugins.ts";

// The large cut of the mark (site/favicon.svg is the heavier small-size cut, for 16-32px).
const svg = fs.readFileSync(path.join(ROOT, "site/app-icon.svg"), "utf8");
const out = path.join(ROOT, "src/chrome/icons");
fs.mkdirSync(out, { recursive: true });

const { browser, reason } = await launchBrowser();
if (!browser) {
  console.error(`Could not start a browser: ${reason}`);
  process.exit(2);
}
try {
  for (const size of ICON_SIZES) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(
      `<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
    );
    const file = path.join(out, `hub-${size}.png`);
    // The rounded square's corners stay clear.
    await page.screenshot({ path: file, omitBackground: true });
    await page.close();
    console.log(
      `icons    ${path.relative(ROOT, file)} ${(fs.statSync(file).size / 1024).toFixed(1)} KB`,
    );
  }
} finally {
  await browser.close();
}
