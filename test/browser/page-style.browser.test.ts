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

async function open(width: number, hash = ""): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.goto(`file://${path.join(WORK, "style.html")}${hash}`);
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

test("card density (#austere-density=card) fills a small frame with a thin margin", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await open(1280, "#austere-theme=light&austere-density=card");
  try {
    const facts = await page.evaluate(() => {
      const el = document.querySelector(".austere-page") as HTMLElement;
      const s = getComputedStyle(el);
      return {
        width: el.getBoundingClientRect().width,
        pad: [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft],
      };
    });
    assert.equal(facts.width, 1280);
    assert.deepEqual(facts.pad, ["12px", "14px", "12px", "14px"]);
  } finally {
    await page.close();
  }
  // Without it the page keeps its reading column and margins.
  const plain = await open(1280);
  try {
    const pad = await plain.evaluate(
      () => getComputedStyle(document.querySelector(".austere-page")!).paddingLeft,
    );
    assert.equal(pad, "48px");
  } finally {
    await plain.close();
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

test("axis titles read the same on every chart: no X-Axis:/Y-Axis:, the y title above the plot, the x title under it", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const charts: Record<string, [string, { x?: string; y?: string }]> = {
    hbar: [
      `HorizontalBarChart(["Finding the cause", "Getting a fix that held", "Rolling it out"], [Series("Hours", [8.2, 6.8, 8.8])], "grouped", "Hours")`,
      { x: "Hours" },
    ],
    hbarBoth: [
      `HorizontalBarChart(["BigQuery", "Apigee X"], [Series("Hours", [5.2, 7.3]), Series("Minutes late", [2, 4])], "grouped", "Hours", "Service")`,
      { x: "Hours", y: "Service" },
    ],
    scatter: [
      `ScatterChart([ScatterSeries("Ideas", [Point(1, 4), Point(3, 5), Point(9, 9)])], "Effort (days)", "Impact (1-10)")`,
      { x: "Effort (days)", y: "Impact (1-10)" },
    ],
    bar: [
      `BarChart(["2 Feb", "7 Feb"], [Series("Hours", [6.5, 20.4])], "grouped", "Day", "Hours")`,
      { x: "Day", y: "Hours" },
    ],
    area: [
      `AreaChart(["17:50", "17:55", "18:00"], [Series("Routes missing", [1, 2, 6])], "step", "Time (UTC)", "Routes missing")`,
      { x: "Time (UTC)", y: "Routes missing" },
    ],
  };
  const program = [
    `root = Stack([${Object.keys(charts).join(", ")}], "column", "l")`,
    ...Object.entries(charts).map(([id, [call]]) => `${id} = ${call}`),
  ].join("\n");
  const file = path.join(WORK, "titles.html");
  fs.writeFileSync(
    file,
    htmlPage("Titles", program, `file://${path.join(ROOT, "dist/austere.js")}`),
  );
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  try {
    await page.goto(`file://${file}`);
    await page.waitForSelector('[data-oui-id="area"] .openui-chart-legend-item');
    assert.doesNotMatch(await page.locator("body").innerText(), /[XY]-Axis:/);
    for (const [id, [, want]] of Object.entries(charts)) {
      const got = await page.locator(`[data-oui-id="${id}"]`).evaluate((el) => {
        const box = (e: Element | null) => e && e.getBoundingClientRect().toJSON();
        const y = el.querySelector(".openui-cartesian-y-axis-label");
        const x = el.querySelector(".openui-cartesian-x-axis-label");
        const svgs = [...el.querySelectorAll("svg")].map((s) => s.getBoundingClientRect());
        const ticks = [...el.querySelectorAll('text[class*="-x-tick"]')].map((t) =>
          t.getBoundingClientRect(),
        );
        return {
          y: y?.textContent ?? undefined,
          x: x?.textContent ?? undefined,
          yBox: box(y),
          xBox: box(x),
          plotTop: Math.min(...svgs.map((r) => r.top)),
          ticksBottom: Math.max(...ticks.map((r) => r.bottom)),
          legendTop: box(el.querySelector(".openui-chart-legend"))?.top,
          container: box(el.querySelector('[class*="-chart-container"]')),
        };
      });
      const where = `${id}: ${JSON.stringify(got)}`;
      assert.equal(got.y, want.y, where);
      assert.equal(got.x, want.x, where);
      if (got.yBox) {
        assert.ok(got.yBox.bottom <= got.plotTop + 0.5, where); // above the plot
        assert.ok(Math.abs(got.yBox.left - got.container.left) < 1, where); // at its left
      }
      if (got.xBox) {
        // Under the axis's numbers and above the legend. The horizontal chart's title sits in the empty foot of its
        // axis band (austere.css), so the numbers are the line to be under, not the plot's box.
        assert.ok(
          got.xBox.top >= got.ticksBottom - 0.5 && got.xBox.bottom <= got.legendTop + 0.5,
          where,
        );
        const mid = (r: { left: number; right: number }) => (r.left + r.right) / 2;
        assert.ok(Math.abs(mid(got.xBox) - mid(got.container)) < 2, where); // centred
      }
    }

    // The legend wrapper still passes its props and ref on: a click on a key hides that series (of two: the library
    // keeps a chart's last series).
    const hbar = page.locator('[data-oui-id="hbarBoth"]');
    const marks = () => hbar.locator("svg path").count();
    const shown = await marks();
    await hbar.locator(".openui-chart-legend-item").first().click();
    await page.waitForFunction(
      () =>
        getComputedStyle(
          document.querySelector('[data-oui-id="hbarBoth"] .openui-chart-legend-item')!,
        ).opacity === "0.3",
    );
    assert.ok((await marks()) < shown);

    // The scatter still gets its titles: its tooltip names both axes (so library.tsx must keep passing xLabel/yLabel).
    const dot = page.locator('[data-oui-id="scatter"] circle').first();
    await dot.scrollIntoViewIfNeeded();
    const at = await dot.boundingBox();
    assert.ok(at);
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.waitForFunction(() =>
      /Effort \(days\).*Impact \(1-10\)/s.test(
        [...document.querySelectorAll('[class*="tooltip"]')].map((e) => e.textContent).join(" "),
      ),
    );

    // The horizontal chart's x title sits as far under its numbers as AreaChart's does.
    const gap = (id: string) =>
      page
        .locator(`[data-oui-id="${id}"]`)
        .evaluate(
          (el) =>
            el.querySelector(".openui-cartesian-x-axis-label")!.getBoundingClientRect().top -
            Math.max(
              ...[...el.querySelectorAll('text[class*="x-tick"]')].map(
                (tick) => tick.getBoundingClientRect().bottom,
              ),
            ),
        );
    const [hbarGap, areaGap] = [await gap("hbar"), await gap("area")];
    assert.ok(Math.abs(hbarGap - areaGap) < 1.5, `hbar ${hbarGap}, area ${areaGap}`);
  } finally {
    await page.close();
  }
});
