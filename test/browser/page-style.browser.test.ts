// Opt-in browser suite (npm run test:browser; needs Chrome or CHROME_PATH).
// The page restyle (docs/hub-redesign.md, "Page restyle"): a page reads like a document. Cards have
// no box, a line separates them (inset to their text), the column is about 830px, body text is 14px.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { htmlPage } from "../../scripts/lib/plugins.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "austere-style-"));
let browser: Browser;
let skipReason: string | undefined;

const PROGRAM = `root = Stack([intro, first, second, pair, outer], "column", "l")
intro = MarkDownRenderer("A paragraph of **body** text with [a link](https://example.com).")
first = Card([CardHeader("First"), MarkDownRenderer("One")])
second = Card([CardHeader("Second"), MarkDownRenderer("Two")])
pair = Stack([left, right], "row", "l")
left = Card([CardHeader("Left"), MarkDownRenderer("Left cell")])
right = Card([CardHeader("Right"), MarkDownRenderer("Right cell")])
outer = Card([CardHeader("Outer"), inner1, inner2])
inner1 = Card([CardHeader("Inner one")])
inner2 = Card([CardHeader("Inner two")])`;

before(async () => {
  const runtime = path.join(ROOT, "dist/austere.js");
  if (!fs.existsSync(runtime)) {
    skipReason = "dist/austere.js missing; run npm run test:browser (it builds first)";
    return;
  }
  const launched = await launchBrowser();
  if (!launched.browser) {
    skipReason = launched.reason;
    return;
  }
  browser = launched.browser;
  fs.writeFileSync(path.join(WORK, "style.html"), htmlPage("Style", PROGRAM, `file://${runtime}`));
});

after(async () => {
  await browser?.close();
  fs.rmSync(WORK, { recursive: true, force: true });
});

async function open(width: number): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.goto(`file://${path.join(WORK, "style.html")}`);
  await page.waitForSelector('[data-oui-id="outer"] .openui-card');
  return page;
}

/** The page's text edges: its content box. */
const pageEdges = (page: Page) =>
  page.evaluate(() => {
    const el = document.querySelector(".austere-page") as HTMLElement;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      left: r.left + parseFloat(s.paddingLeft),
      right: r.right - parseFloat(s.paddingRight),
    };
  });

/** Box of the card inside a statement, and its ::before (the separator line) as the browser resolved it. */
const cardFacts = (page: Page, id: string) =>
  page.evaluate((id) => {
    const el = document.querySelector(`[data-oui-id="${id}"] .openui-card`) as HTMLElement;
    const s = getComputedStyle(el);
    const b = getComputedStyle(el, "::before");
    const r = el.getBoundingClientRect();
    return {
      borders: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth],
      radius: s.borderTopLeftRadius,
      fill: s.backgroundColor,
      width: r.width,
      height: r.height,
      // The card's text edges (its box less padding), and where its divider starts and ends, in page px.
      text: {
        left: r.left + parseFloat(s.paddingLeft),
        right: r.right - parseFloat(s.paddingRight),
      },
      lineEdges:
        b.content === "none" || b.content === "normal"
          ? null
          : { left: r.left + parseFloat(b.left), right: r.right - parseFloat(b.right) },
      line:
        b.content === "none" || b.content === "normal"
          ? null
          : { width: parseFloat(b.width), height: parseFloat(b.height) },
    };
  }, id);

for (const width of [1280, 830, 390]) {
  test(`cards have no box, and the lines between them are inset to the text at ${width}px`, async (t) => {
    if (skipReason) return t.skip(skipReason);
    const page = await open(width);
    try {
      for (const id of ["first", "second", "left", "right", "outer", "inner1"]) {
        const c = await cardFacts(page, id);
        assert.deepEqual(c.borders, ["0px", "0px", "0px", "0px"], `${id} has a border`);
        assert.equal(c.radius, "0px", `${id} has a radius`);
        assert.equal(c.fill, "rgba(0, 0, 0, 0)", `${id} has a fill`);
      }
      // A card below another gets a horizontal line narrower than itself; the first has none.
      const first = await cardFacts(page, "first");
      const second = await cardFacts(page, "second");
      assert.equal(first.line, null);
      assert.ok(second.line, "no line above the second card");
      assert.equal(second.line.height, 1);
      assert.ok(
        second.line.width < second.width,
        `line ${second.line.width} >= card ${second.width}`,
      );
      // Side by side: a vertical line shorter than the card; none on the first.
      const left = await cardFacts(page, "left");
      const right = await cardFacts(page, "right");
      assert.equal(left.line, null);
      assert.ok(right.line, "no line between the side-by-side cards");
      assert.equal(right.line.width, 1);
      assert.ok(
        right.line.height < right.height,
        `line ${right.line.height} >= card ${right.height}`,
      );
      // Edges: a stacked card's text and its divider run the page's text edges; in a row the first
      // card's text starts on the left edge and the last card's ends on the right edge.
      const edges = await pageEdges(page);
      const near = (a: number, b: number, what: string) =>
        assert.ok(Math.abs(a - b) <= 0.5, `${what}: ${a} vs page edge ${b} at ${width}px`);
      for (const c of [first, second]) {
        near(c.text.left, edges.left, "card text left");
        near(c.text.right, edges.right, "card text right");
      }
      near(second.lineEdges!.left, edges.left, "divider left");
      near(second.lineEdges!.right, edges.right, "divider right");
      near(left.text.left, edges.left, "row first card text left");
      near(right.text.right, edges.right, "row last card text right");
      // Nested cards: spacing only.
      assert.equal((await cardFacts(page, "inner1")).line, null);
      assert.equal((await cardFacts(page, "inner2")).line, null);
      // A folding card keeps its control.
      assert.ok(await page.locator('[data-oui-id="first"] .austere-card-fold').isVisible());
    } finally {
      await page.close();
    }
  });
}

test("the reading column is at most 830px and body text is 14px / 24px", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await open(1280);
  try {
    const col = await page.evaluate(
      () => document.querySelector(".austere-page")!.getBoundingClientRect().width,
    );
    assert.ok(col <= 831 && col >= 800, `column is ${col}px`);
    const text = await page.evaluate(() => {
      const s = getComputedStyle(document.querySelector('[data-oui-id="intro"] p')!);
      return { size: s.fontSize, line: s.lineHeight };
    });
    assert.deepEqual(text, { size: "14px", line: "24px" });
    // Bold text and links keep the size of the text around them (OpenUI sets them at 16px).
    const inline = await page.evaluate(() =>
      ["strong", "a"].map((tag) => {
        const s = getComputedStyle(document.querySelector(`[data-oui-id="intro"] p ${tag}`)!);
        return { tag, size: s.fontSize, line: s.lineHeight };
      }),
    );
    assert.deepEqual(inline, [
      { tag: "strong", size: "14px", line: "24px" },
      { tag: "a", size: "14px", line: "24px" },
    ]);
  } finally {
    await page.close();
  }
});

test("a thinned x-axis shows whole labels, its first one included", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const times = (n: number) =>
    Array.from(
      { length: n },
      (_, i) => `${10 + Math.floor(i / 12)}:${String((i % 12) * 5 + 100).slice(1)}`,
    );
  // As many points as put the last label at the plot's edge for one of them.
  const sizes = [60, 61, 62, 63, 64, 65, 66, 67, 68];
  const program = [
    `root = Stack([${sizes.map((n) => `c${n}`).join(", ")}], "column", "l")`,
    ...sizes.map(
      (n) =>
        `c${n} = AreaChart(${JSON.stringify(times(n))}, [Series("A", [${times(n).map((_, i) => i)}])])`,
    ),
  ].join("\n");
  const file = path.join(WORK, "axis.html");
  fs.writeFileSync(file, htmlPage("Axis", program, `file://${path.join(ROOT, "dist/austere.js")}`));
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  try {
    await page.goto(`file://${file}`);
    await page.waitForSelector(`[data-oui-id="c68"] text[class*="-x-tick"]`);
    for (const n of sizes) {
      const axis = await page.locator(`[data-oui-id="c${n}"]`).evaluate((el) => ({
        svg: (el.querySelector("svg:has(text[class*='-x-tick'])") as Element)
          .getBoundingClientRect()
          .toJSON(),
        labels: [...el.querySelectorAll("text[class*='-x-tick']")].map((x) => {
          const r = x.getBoundingClientRect();
          return { text: x.textContent, left: r.left, right: r.right };
        }),
      }));
      const where = `${n} points: ${JSON.stringify(axis)}`;
      assert.equal(axis.labels[0].text, "10:00", where);
      assert.ok(axis.labels.length < n, where);
      axis.labels.forEach((l, i) => {
        assert.match(l.text ?? "", /^\d\d:\d\d$/, where);
        assert.ok(l.left >= axis.svg.left && l.right <= axis.svg.right + 0.5, where);
        if (i) assert.ok(l.left - axis.labels[i - 1].right >= 4, where);
      });
    }
  } finally {
    await page.close();
  }
});
