// npm run site — builds the public website into _site/ (deployed by .github/workflows/pages.yml).
//
//   site/**             copied as is; every .html goes through render() for {{root}}, {{head}}, {{header}}, {{footer}}, {{nav}},
//                       {{hero}}, {{version}} (npm's latest), and its <pre class="code openui"> blocks are coloured
//   site.css            the theme (src/theme/, dark values: siteCss) and its fonts' @font-face rules put in front of
//                       site/site.css
//   assets/fonts/       the theme's sans and mono woff2 files (scripts/lib/theme-fonts.ts) from node_modules: no font CDN
//   dist/austere.js ... the runtime and the bundled packs, so live pages load them from the site itself
//   gallery/<id>.html   each file in examples/, with its runtime tag pointed at ../austere.js
//   gallery/thumbs/     each page's first figure at 2x, taken by scripts/shot.ts (which also fails on render errors)
//   gallery/index.html  thumbnail, token count and (folded) OpenUI Lang source for each example
//   assets/hero.png     the landing page's screenshot, unless docs/demo.gif exists (copied to assets/demo.gif)
//   assets/social-preview.png  og:image, copied from docs/social-preview.png when present (else hero.png)
//   docs/<name>.html    each docs/*.md rendered with marked into the site's page template (docs/README.md is docs/index.html);
//                       relative .md links become .html, links out of docs/ point at GitHub, and every link is checked;
//                       a sidebar lists the guides in docs/README.md's order
//   copy.js             site/copy.ts compiled (site/*.ts sources are not copied)
//   play/play.js        site/play/*.ts bundled (the parser, checker and editor), with play/data.json beside it:
//                       spec, component catalog and a starter template per example
//
// Needs `npm run build` first, and Chrome or CHROME_PATH (same as `npm run shot`).
// Nothing here is published to npm: package.json `files` lists neither site/ nor _site/.
import * as esbuild from "esbuild";
import { Marked } from "marked";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { highlight } from "../site/play/editor.ts";
import { escapeHtml, readArtifact, rewriteRuntime } from "../src/cli/artifact.ts";
import { checkHtml } from "../src/cli/check.ts";
import { markTile } from "../src/shared/brand.ts";
import { resolve, siteCss } from "../src/theme/theme.ts";
import { IIFE_TSCONFIG, ROOT, estimateTokens } from "./lib/plugins.ts";
import { fontFacesCss, themeWithFonts } from "./lib/theme-fonts.ts";

interface Example {
  id: string;
  title: string;
  description: string;
  program: string;
  tokens: number;
  statements: number;
  check: ReturnType<typeof checkHtml>;
  live: string;
  thumb?: { width: number; height: number }; // CSS px of the cropped figure, set after the screenshots
}

interface ShotResult {
  code: number | null;
  output: string;
}

const SITE = path.join(ROOT, "site");
const DIST = path.join(ROOT, "dist");
const EXAMPLES = path.join(ROOT, "examples");
const OUT = path.join(ROOT, "_site");
const DOCS = path.join(ROOT, "docs");
const DEMO_GIF = path.join(ROOT, "docs", "demo.gif");
const SOCIAL = path.join(ROOT, "docs", "social-preview.png");
// The footer and the npm card name the version npm installs. main runs ahead of the release and
// pages.yml deploys every push to main, so package.json's version would announce one that is not out.
const NPM_LATEST = "https://registry.npmjs.org/austere-axi/latest";
const published = await publishedVersion();

const REPO = "https://github.com/MandalorianBatman/austere-axi";
const NPM = "https://www.npmjs.com/package/austere-axi";
const SKILLS = "https://skills.sh/mandalorianbatman/austere-axi";
// The theme (src/theme/) with the emitted font stacks, and its fonts: the same files the build inlines into the app,
// served from the site. A system font (no face) has no file.
const { theme: THEME, fonts: THEME_FONTS } = themeWithFonts();
const FONT_FILES = [THEME_FONTS.faces.sans, THEME_FONTS.faces.mono].flatMap((face) =>
  face ? face.files.map(({ file }) => file) : [],
);
const fontUrl = (file: string): string => `assets/fonts/${path.basename(file)}`;
/** A dark theme value with every var() of a theme name resolved, on one line: for CSS that cannot read the theme. */
const DARK = resolve(THEME, "dark");
function dark(name: string): string {
  const value = DARK.get(name);
  if (value === undefined) throw new Error(`the theme has no ${name}`);
  return value.replace(/\s+/g, " ").trim();
}
const THUMB = { width: 1280, height: 800 };
const HERO_EXAMPLE = "session-migration";
// Gallery order. Examples not listed follow, alphabetically.
const ORDER = [
  "architecture-review",
  "learning-guide",
  "research-report",
  "backtest-report",
  "session-migration",
  "incident-postmortem",
  "api-design-review",
  "pr-summary",
  "sprint-plan",
  "shadcn",
];
// The site's own pages, then (after a thin rule) the places it lives elsewhere.
const NAV = [
  { href: "docs/", label: "Docs" },
  { href: "play/", label: "Play" },
  { href: "gallery/", label: "Gallery" },
];
const NAV_OUT = [
  { href: REPO, label: "GitHub" },
  { href: NPM, label: "npm" },
  { href: SKILLS, label: "skills.sh" },
];

for (const f of ["austere.js", "spec.json", "catalog.json"]) {
  if (!fs.existsSync(path.join(DIST, f))) {
    console.error(`dist/${f} is missing: run \`npm run build\` first`);
    process.exit(2);
  }
}

const formatInt = (n: number): string => n.toLocaleString("en-US");
const decode = (s: string): string =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

/** The austere-axi mark, as the hub's top bar draws it: the crowned a on a tile. Decorative: the name beside it is the text. */
const LOGO = markTile(16, "logo");
/** The wordmark (site/wordmark.svg, the name in outlines with the crowned a), inline so it takes the text colour. */
const WORDMARK = fs
  .readFileSync(path.join(SITE, "wordmark.svg"), "utf8")
  .trim()
  .replace(/<title>[^<]*<\/title>/, "")
  .replace("<svg ", '<svg class="wordmark" aria-hidden="true" focusable="false" ');
/**
 * {{head}}: dark-only (so the first paint is dark before site.css arrives), the stylesheet, the icon, and the body font
 * fetched early so the first paint is already in it (none when the theme's sans is a system font).
 */
const SANS_FILE = THEME_FONTS.faces.sans?.files[0]?.file;
const HEAD_LINKS = `<meta name="color-scheme" content="dark">${
  SANS_FILE
    ? `\n<link rel="preload" href="{{root}}${fontUrl(SANS_FILE)}" as="font" type="font/woff2" crossorigin>`
    : ""
}
<link rel="stylesheet" href="{{root}}site.css">
<link rel="icon" href="{{root}}favicon.svg" type="image/svg+xml">`;

/** Fill the placeholders of a site page. `rel` is the page's path inside _site/, with forward slashes. */
function render(html: string, rel: string, vars: Record<string, string> = {}): string {
  const depth = rel.split("/").length - 1;
  const root = "../".repeat(depth);
  const current =
    rel === "gallery/index.html"
      ? "gallery/"
      : rel.startsWith("docs/")
        ? "docs/"
        : rel.replace(/index\.html$/, "");
  const link = (n: { href: string; label: string }): string => {
    const href = /^https?:/.test(n.href) ? n.href : `{{root}}${n.href}`;
    return `<a href="${href}"${n.href === current ? ' aria-current="page"' : ""}>${escapeHtml(n.label)}</a>`;
  };
  const nav = `<nav class="site-nav" aria-label="Main">${NAV.map(link).join("")}<span class="nav-sep" aria-hidden="true"></span>${NAV_OUT.map(link).join("")}</nav>`;
  const header = `<header class="site-header">
  <div class="wrap">
    <a class="brand" href="{{root}}" aria-label="austere-axi, home">${WORDMARK}</a>
    ${nav}
  </div>
</header>`;
  const footer = `<footer class="site-footer">
  <div class="wrap">
    <span class="foot-brand">${LOGO}austere-axi v${escapeHtml(published)} · MIT license</span>
    <nav class="foot-nav" aria-label="Elsewhere"><a href="${REPO}/blob/main/CHANGELOG.md">Changelog</a><a href="${REPO}">GitHub</a><a href="${NPM}">npm</a><a href="${SKILLS}">skills.sh</a></nav>
  </div>
</footer>`;
  const all = { head: HEAD_LINKS, nav, header, footer, version: published, ...vars };
  let out = html;
  for (const [key, value] of Object.entries(all)) out = out.replaceAll(`{{${key}}}`, () => value);
  // OpenUI Lang samples are written plain (so `check` can read them back) and coloured here, as the playground's editor does.
  out = out.replace(
    /(<pre class="code openui"[^>]*><code>)([\s\S]*?)(<\/code><\/pre>)/g,
    (_, open: string, code: string, close: string) => open + highlight(decode(code)) + close,
  );
  return out.replaceAll("{{root}}", root);
}

/**
 * The `latest` dist-tag on npm. The build fails rather than print a version nobody can install.
 * After Publish, pages.yml has already waited until npm names the release and passes that version in
 * AUSTERE_AXI_SITE_VERSION, so a second, possibly cached registry answer cannot undo it.
 */
async function publishedVersion(): Promise<string> {
  const given = process.env.AUSTERE_AXI_SITE_VERSION;
  if (given) {
    if (!/^\d+\.\d+\.\d+/.test(given))
      throw new Error(`AUSTERE_AXI_SITE_VERSION is not a version: ${given}`);
    return given;
  }
  const res = await fetch(NPM_LATEST, {
    headers: { "cache-control": "no-cache" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`${NPM_LATEST}: HTTP ${res.status}`);
  const { version } = (await res.json()) as { version?: unknown };
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+/.test(version))
    throw new Error(`${NPM_LATEST}: no version in the answer`);
  return version;
}

/** Text of rendered inline HTML: tags dropped, entities decoded. */
const plainText = (html: string): string => decode(html.replace(/<[^>]*>/g, "")).trim();

/** GitHub's heading id: lower case, punctuation dropped, spaces to hyphens. Docs link to these. */
const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M} _-]/gu, "")
    .replace(/ /g, "-");

/** A #fragment as the browser matches it against ids: percent-decoded, or as written when that is not valid encoding. */
const decodeFragment = (hash: string): string => {
  try {
    return decodeURIComponent(hash);
  } catch {
    return hash;
  }
};

interface DocPage {
  name: string; // "install" for docs/install.md
  out: string; // path inside _site/, "docs/install.html"
  title: string; // the first # heading
  description: string;
  body: string; // the rendered Markdown
  html: string; // the whole page, once the guides' sidebar is known
  ids: Set<string>;
  links: { href: string; text: string }[]; // links this page points at inside the site, "docs/x.html#id" resolved against _site/
  guides: { out: string; label: string; section: string }[]; // its links to whole docs pages, in order, under their ## heading
}

/** The docs pages' sidebar: docs/README.md's links to guides, in its order and under its headings, then any page it leaves out. */
function docsNav(pages: DocPage[]): { section: string; items: { out: string; label: string }[] }[] {
  const index = pages.find((p) => p.name === "README");
  const groups: { section: string; items: { out: string; label: string }[] }[] = [
    { section: "", items: index ? [{ out: index.out, label: "Overview" }] : [] },
  ];
  const listed = new Set(index ? [index.out] : []);
  for (const g of index?.guides ?? []) {
    if (listed.has(g.out) || !pages.some((p) => p.out === g.out)) continue;
    listed.add(g.out);
    let group = groups.find((x) => x.section === g.section);
    if (!group) groups.push((group = { section: g.section, items: [] }));
    group.items.push({ out: g.out, label: g.label });
  }
  const rest = pages
    .filter((p) => !listed.has(p.out))
    .map((p) => ({ out: p.out, label: p.title }))
    .sort((a, b) => a.label.localeCompare(b.label));
  if (rest.length) groups.push({ section: "More", items: rest });
  return groups.filter((g) => g.items.length);
}

/** The sidebar's links as one list per group, the current page marked. Every docs page sits in docs/, so a bare file name reaches it. */
function docsNavList(groups: ReturnType<typeof docsNav>, current: string): string {
  return groups
    .map(
      (g) =>
        `${g.section ? `<p class="doc-nav-head">${escapeHtml(g.section)}</p>` : ""}<ul>${g.items
          .map((i) => {
            const file = i.out.slice("docs/".length);
            const href = file === "index.html" ? "./" : file;
            return `<li><a href="${href}"${i.out === current ? ' aria-current="page"' : ""}>${escapeHtml(i.label)}</a></li>`;
          })
          .join("")}</ul>`,
    )
    .join("\n");
}

/** docs/*.md as site pages, one docs/<name>.html each. No browser is involved: Markdown in, HTML out. */
function buildDocs(): DocPage[] {
  const names = fs
    .readdirSync(DOCS)
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.slice(0, -".md".length))
    .sort();
  fs.mkdirSync(path.join(OUT, "docs"), { recursive: true });
  const outName = (name: string): string => (name === "README" ? "index" : name);
  const copied = new Set<string>();

  const pages = names.map((name): DocPage => {
    const out = `docs/${outName(name)}.html`;
    const ids = new Set<string>();
    const seen = new Map<string, number>();
    const links: DocPage["links"] = [];
    const guides: DocPage["guides"] = [];
    let title = "";
    let section = "";

    /** Where a relative link or image of this page points: a path from docs/<page>.html, or GitHub. */
    const resolve = (href: string, kind: "link" | "image"): string => {
      if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//")) return href;
      if (href.startsWith("#")) {
        links.push({ href: `${out}${href}`, text: href });
        return href;
      }
      const [file, hash = ""] = href.split("#");
      const target = path.posix.normalize(path.posix.join("docs", file));
      if (!fs.existsSync(path.join(ROOT, target)))
        throw new Error(`docs/${name}.md: ${href} points at ${target}, which does not exist`);
      const suffix = hash ? `#${hash}` : "";
      if (target.startsWith("docs/") && target.endsWith(".md")) {
        const dest = `docs/${outName(target.slice("docs/".length, -".md".length))}.html`;
        links.push({ href: `${dest}${suffix}`, text: href });
        return `../${dest}${suffix}`;
      }
      if (target.startsWith("docs/") && kind === "image") {
        if (!copied.has(target)) {
          copied.add(target);
          fs.mkdirSync(path.dirname(path.join(OUT, target)), { recursive: true });
          fs.copyFileSync(path.join(ROOT, target), path.join(OUT, target));
        }
        return `../${target}`;
      }
      const example = /^examples\/([^/]+)\.html$/.exec(target);
      if (example) return `../gallery/${example[1]}.html${suffix}`; // the live page on the site
      return `${REPO}/blob/main/${target}${suffix}`;
    };

    const marked = new Marked({
      gfm: true,
      renderer: {
        heading({ tokens, depth }) {
          const inner = this.parser.parseInline(tokens);
          const text = plainText(inner);
          if (depth === 1 && !title) title = text;
          if (depth === 2) section = text;
          const base = slug(text);
          // GitHub's rule: a taken id gets -1, -2, ... until it is free, so "Foo", "Foo", "Foo-1" are foo, foo-1, foo-1-1.
          let n = seen.get(base) ?? 0;
          let id = base;
          while (ids.has(id)) id = `${base}-${++n}`;
          seen.set(base, n);
          ids.add(id);
          return `<h${depth} id="${escapeHtml(id)}">${inner}</h${depth}>\n`;
        },
        link({ href, title: t, tokens }) {
          const url = resolve(href, "link");
          const inner = this.parser.parseInline(tokens);
          const page = /^\.\.\/(docs\/[^#]+\.html)$/.exec(url);
          if (page) guides.push({ out: page[1], label: plainText(inner), section });
          return `<a href="${escapeHtml(url)}"${t ? ` title="${escapeHtml(t)}"` : ""}>${inner}</a>`;
        },
        image({ href, title: t, text }) {
          const url = resolve(href, "image");
          return `<img src="${escapeHtml(url)}" alt="${escapeHtml(text)}"${t ? ` title="${escapeHtml(t)}"` : ""} loading="lazy">`;
        },
      },
    });
    const body = marked.parse(fs.readFileSync(path.join(DOCS, `${name}.md`), "utf8"), {
      async: false,
    });
    const intro = /<p>([\s\S]*?)<\/p>/.exec(body)?.[1] ?? "";
    let description = plainText(intro).replace(/\s+/g, " ");
    if (description.length > 200) description = `${description.slice(0, 197).trimEnd()}...`;
    return { name, out, title: title || name, description, body, html: "", ids, links, guides };
  });

  const nav = docsNav(pages);
  for (const page of pages) {
    const here = nav.flatMap((g) => g.items).find((i) => i.out === page.out);
    // The shell goes through render() before the body is put in, so a literal {{x}} in a guide stays as written.
    const shell = render(
      `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(page.title)} · austere-axi docs</title>
<meta name="description" content="${escapeHtml(page.description)}">
{{head}}
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
{{header}}
<div class="wrap docs">
  <nav class="doc-side" aria-label="Guides">
${docsNavList(nav, page.out)}
  </nav>
  <main id="main" class="doc-main">
    <details class="doc-toc">
      <summary>Guides<span>${escapeHtml(here?.label ?? page.title)}</span></summary>
      <nav aria-label="Guides">
${docsNavList(nav, page.out)}
      </nav>
    </details>
    <article class="doc">
{{body}}
    </article>
    <p class="doc-edit"><a href="${REPO}/edit/main/docs/${page.name}.md">Edit this page on GitHub</a></p>
  </main>
</div>
{{footer}}
</body>
</html>
`,
      page.out,
      { body: "\0" },
    );
    page.html = shell.replace("\0", () => page.body);
  }

  // Every link that stays inside the site must reach a built page and, with a #fragment, a heading on it.
  const byOut = new Map(pages.map((p) => [p.out, p]));
  const bad: string[] = [];
  for (const page of pages) {
    for (const link of page.links) {
      const [file, hash] = link.href.split("#");
      const dest = file === "" ? page : byOut.get(file);
      if (!dest) bad.push(`${page.out}: ${link.text} -> ${file} is not a built page`);
      else if (hash && !dest.ids.has(decodeFragment(hash)))
        bad.push(`${page.out}: ${link.text} -> no heading #${hash} on ${dest.out}`);
    }
  }
  if (bad.length) {
    console.error(`broken links in docs/:\n  ${bad.join("\n  ")}`);
    process.exit(1);
  }
  for (const page of pages) fs.writeFileSync(path.join(OUT, page.out), page.html);
  return pages;
}

function* htmlFiles(dir: string): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* htmlFiles(file);
    else if (entry.name.endsWith(".html")) yield file;
  }
}

/** Run scripts/shot.ts on a page; it exits non-zero on render errors and page errors. */
function shot(
  file: string,
  out: string,
  { width, height }: { width: number; height: number },
  figure = false,
): Promise<ShotResult> {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        path.join(ROOT, "scripts/shot.ts"),
        file,
        "--out",
        out,
        "--width",
        String(width),
        "--height",
        String(height),
        ...(figure ? ["--figure", "--scale", "2"] : []),
      ],
      {
        cwd: ROOT,
        env: process.env,
      },
    );
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("close", (code) => resolve({ code, output: output.trim() }));
  });
}

async function pool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]);
      }
    }),
  );
  return results;
}

/**
 * A bar above a live gallery page: the way back, and what the page costs. The page is an artifact, not a site page:
 * no site.css, so the bar carries its own style with the theme's dark values written out (background, border-subtle,
 * faint-foreground, secondary-foreground, foreground, ring), in the sans font the runtime already loads.
 */
function withBanner(id: string, html: string, tokens: number, statements: number): string {
  const style = [
    `.gallery-bar{display:flex;flex-wrap:wrap;align-items:center;gap:4px 20px;min-height:40px;padding:8px 16px;box-sizing:border-box;background:${dark("--background")};border-bottom:1px solid ${dark("--border-subtle")};color:${dark("--faint-foreground")};font:400 ${dark("--fs-sm")}/16px ${dark("--font-sans")};letter-spacing:${dark("--tracking-normal")};-webkit-font-smoothing:antialiased}`,
    `.gallery-bar a{display:inline-flex;align-items:center;gap:6px;color:${dark("--secondary-foreground")};font-weight:500;text-decoration:none;border-radius:${dark("--radius-sm")};transition:color ${dark("--dur-hover")}}`,
    `.gallery-bar a:hover{color:${dark("--foreground")}}.gallery-bar a:focus-visible{outline:2px solid ${dark("--ring")};outline-offset:2px}`,
    `.gallery-bar svg{width:14px;height:14px;flex:none}.gallery-bar .gb-meta{flex:1;min-width:0}`,
    `@media (max-width:480px){.gallery-bar a{min-height:32px}.gallery-bar .gb-meta{order:3;flex-basis:100%}.gallery-bar a+.gb-meta+a{margin-left:auto}}`,
  ].join("");
  const back = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>`;
  const bar = `<nav class="gallery-bar" aria-label="Gallery"><style>${style}</style><a href="./">${back}Gallery</a><span class="gb-meta">~${formatInt(tokens)} tokens &middot; ${statements} statements &middot; passes austere-axi check</span><a href="${REPO}/blob/main/examples/${id}.html">Source on GitHub</a></nav>`;
  // The site's icon too: without one the browser asks the host root for /favicon.ico, a 404 on GitHub Pages.
  const icon = '<link rel="icon" href="../favicon.svg" type="image/svg+xml">';
  return html.replace(/<\/head>/i, (m) => icon + m).replace(/<body[^>]*>/i, (m) => m + bar);
}

function loadExamples(): Example[] {
  const ids = fs
    .readdirSync(EXAMPLES)
    .filter((f) => f.endsWith(".html"))
    .map((f) => f.slice(0, -".html".length));
  const rank = (id: string) => (ORDER.includes(id) ? ORDER.indexOf(id) : ORDER.length);
  ids.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return ids.map((id) => {
    const html = fs.readFileSync(path.join(EXAMPLES, `${id}.html`), "utf8");
    const art = readArtifact(html);
    if (art.program === null)
      throw new Error(`examples/${id}.html has no <script type="text/openui"> block`);
    const meta = /<meta\s+name=["']description["']\s+content=(?:"([^"]*)"|'([^']*)')/i.exec(html);
    const description = meta?.[1] ?? meta?.[2];
    const program = art.program.trim();
    const result = checkHtml(html);
    return {
      id,
      title: art.title || id,
      description: description ? decode(description) : "",
      program,
      tokens: estimateTokens(program),
      statements: result.statements,
      check: result,
      live: withBanner(
        id,
        rewriteRuntime(html, '<script src="../austere.js"></script>'),
        estimateTokens(program),
        result.statements,
      ),
    };
  });
}

function galleryPage(examples: Example[]): string {
  const entries = examples.map((ex) => {
    const alt = `The ${ex.title} page: its first figure`;
    const { width, height } = ex.thumb || THUMB;
    return `<article class="entry" id="${ex.id}">
  <a class="thumb" href="${ex.id}.html" aria-label="${escapeHtml(`Open the live page: ${ex.title}`)}"><img src="thumbs/${ex.id}.png" width="${width}" height="${height}" loading="lazy" alt="${escapeHtml(alt)}"><span aria-hidden="true">Open live page</span></a>
  <h2><a href="${ex.id}.html">${escapeHtml(ex.title)}</a></h2>
  ${ex.description ? `<p class="desc">${escapeHtml(ex.description)}</p>` : ""}
  <p class="meta"><span>~${formatInt(ex.tokens)} tokens</span><span>${ex.statements} statements</span><a href="${REPO}/blob/main/examples/${ex.id}.html">Source file</a></p>
  <details class="source">
    <summary>OpenUI Lang source</summary>
    <pre tabindex="0"><code>${highlight(ex.program)}</code></pre>
  </details>
</article>`;
  });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Gallery · austere-axi</title>
<meta name="description" content="Review pages written in OpenUI Lang: an architecture review, a postmortem, an API design, a PR summary, a sprint plan and more, each next to its source and token count.">
{{head}}
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
{{header}}
<main id="main" class="wrap">
  <div class="page-head">
    <h1>Gallery</h1>
    <p>An agent writes a short program in OpenUI Lang, and austere-axi draws it as a review page with diagrams, charts, tables and forms. These ${examples.length} pages are real: open one, or read the source under its picture.</p>
    <p class="note">Each picture is the page's first figure. Token counts are estimates (characters ÷ 3.8). Buttons and forms do nothing here: in a review they send your choices to the agent.</p>
  </div>
  <div class="entries">
${entries.join("\n")}
  </div>
</main>
{{footer}}
</body>
</html>
`;
}

/** docs/demo.gif's size (its logical screen: two little-endian u16s at bytes 6 and 8), or null when it is missing or not a GIF. */
function demoGif(): { width: number; height: number } | null {
  if (!fs.existsSync(DEMO_GIF)) return null;
  const head = Buffer.alloc(10);
  const fd = fs.openSync(DEMO_GIF, "r");
  try {
    if (fs.readSync(fd, head, 0, 10, 0) < 10) return null;
  } finally {
    fs.closeSync(fd);
  }
  const size = { width: head.readUInt16LE(6), height: head.readUInt16LE(8) };
  return head.toString("latin1", 0, 4) === "GIF8" && size.width && size.height ? size : null;
}

/** The landing page's picture: the recorded demo when docs/demo.gif exists, else the top of a gallery page. */
function heroHtml(example: Example, gif: ReturnType<typeof demoGif>): string {
  if (gif) {
    return `<figure class="shot">
        <div class="shot-frame"><img src="{{root}}assets/demo.gif" width="${gif.width}" height="${gif.height}" alt="Demo: an agent writes a page, the reviewer points at parts of it and sends notes, and the agent patches only those parts while the page updates in place. Then the agent asks a question as a card and the reviewer answers it from the Cards view."></div>
        <figcaption>Recorded with the real CLI and review page. Or <a href="{{root}}play/">try it in your browser</a>.</figcaption>
      </figure>`;
  }
  const alt = `The ${example.title} page, rendered by austere-axi.`;
  return `<figure class="shot">
        <a class="shot-frame" href="{{root}}gallery/${example.id}.html"><img src="{{root}}assets/hero.png" width="${THUMB.width}" height="${THUMB.height}" alt="${escapeHtml(alt)}"></a>
        <figcaption>A real page: ${escapeHtml(example.title.toLowerCase())}, written in about ${formatInt(Math.round(example.tokens / 50) * 50)} tokens. <a href="{{root}}gallery/${example.id}.html">Open the live page</a>.</figcaption>
      </figure>`;
}

// 1. Examples must pass `check` before anything is written.
const examples = loadExamples();
const failed = examples.filter((ex) => !ex.check.ok);
for (const ex of failed)
  console.error(`examples/${ex.id}.html fails check:\n${JSON.stringify(ex.check.errors, null, 1)}`);
for (const ex of examples)
  for (const w of ex.check.warnings || [])
    console.warn(`examples/${ex.id}.html: ${w.message || JSON.stringify(w)}`);
if (failed.length) process.exit(1);
const heroExample = examples.find((ex) => ex.id === HERO_EXAMPLE) || examples[0];

// 2. Static files, runtime and live pages.
fs.rmSync(OUT, { recursive: true, force: true });
// The playground's modules are bundled below; their sources stay out of the site.
fs.cpSync(SITE, OUT, { recursive: true, filter: (src) => !src.endsWith(".ts") });
// One theme for the app and the site: its fonts and its dark values go in front of site.css. The font files sit
// beside it in assets/fonts/ (the @font-face urls are relative to site.css, at the site's root).
fs.writeFileSync(
  path.join(OUT, "site.css"),
  `/* src/theme/ (scripts/site.ts) */\n${fontFacesCss(THEME_FONTS, { src: fontUrl })}\n${siteCss(THEME)}\n${fs.readFileSync(path.join(SITE, "site.css"), "utf8")}`,
);
fs.mkdirSync(path.join(OUT, "assets", "fonts"), { recursive: true });
for (const file of FONT_FILES)
  fs.copyFileSync(file, path.join(OUT, "assets", "fonts", path.basename(file)));
// site/copy.ts is a plain page script: compiled, not bundled.
await esbuild.build({
  entryPoints: [path.join(SITE, "copy.ts")],
  outfile: path.join(OUT, "copy.js"),
  format: "iife",
  target: "es2022",
  tsconfigRaw: IIFE_TSCONFIG,
  logLevel: "warning",
});
fs.writeFileSync(path.join(OUT, ".nojekyll"), "");
fs.copyFileSync(path.join(DIST, "austere.js"), path.join(OUT, "austere.js"));
const packsDir = path.join(DIST, "packs");
for (const id of fs.existsSync(packsDir) ? fs.readdirSync(packsDir) : []) {
  fs.mkdirSync(path.join(OUT, "packs", id), { recursive: true });
  fs.copyFileSync(path.join(packsDir, id, "pack.js"), path.join(OUT, "packs", id, "pack.js"));
}
fs.mkdirSync(path.join(OUT, "gallery", "thumbs"), { recursive: true });
fs.mkdirSync(path.join(OUT, "assets"), { recursive: true });
for (const ex of examples) fs.writeFileSync(path.join(OUT, "gallery", `${ex.id}.html`), ex.live);

// docs/*.md as pages. They need no screenshots, so they are built before the slow step.
const docPages = buildDocs();

// The playground (site/play/): its modules are bundled into one file, and the data it needs
// (the parser's schema, the component catalog, one template per example) sits beside it.
await esbuild.build({
  entryPoints: [path.join(SITE, "play", "play.ts")],
  outfile: path.join(OUT, "play", "play.js"),
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  legalComments: "none",
  logLevel: "warning",
});
const readJson = (name: string): unknown =>
  JSON.parse(fs.readFileSync(path.join(DIST, name), "utf8"));
fs.writeFileSync(
  path.join(OUT, "play", "data.json"),
  JSON.stringify({
    spec: readJson("spec.json"),
    catalog: readJson("catalog.json"),
    templates: examples.map(({ id, title, description, program }) => ({
      id,
      title,
      description,
      program,
    })),
  }),
);
// 3. Screenshots. shot.ts fails on render errors.
// Thumbnails are each page's first figure at 2x; the landing page's hero is the top of one page.
const jobs = [
  ...examples.map((ex) => ({
    ex,
    file: path.join(EXAMPLES, `${ex.id}.html`), // the source page: no gallery bar in the picture
    out: path.join(OUT, "gallery", "thumbs", `${ex.id}.png`),
    figure: true,
  })),
  {
    ex: heroExample,
    file: path.join(EXAMPLES, `${heroExample.id}.html`),
    out: path.join(OUT, "assets", "hero.png"),
    figure: false,
  },
];
const shots = await pool(jobs, 4, async (job) => ({
  job,
  ...(await shot(job.file, job.out, THUMB, job.figure)),
}));
const broken = shots.filter((s) => s.code !== 0);
for (const s of broken)
  console.error(
    `examples/${s.job.ex.id}.html did not render cleanly (exit ${s.code}):\n${s.output}`,
  );
if (broken.length) process.exit(1);
for (const ex of examples) {
  const png = fs.readFileSync(path.join(OUT, "gallery", "thumbs", `${ex.id}.png`));
  // PNG header: width and height are big-endian u32s at bytes 16 and 20.
  ex.thumb = { width: png.readUInt32BE(16) / 2, height: png.readUInt32BE(20) / 2 };
}
// Read once: the hero names the copied file and its size.
const gif = demoGif();
if (gif) fs.copyFileSync(DEMO_GIF, path.join(OUT, "assets", "demo.gif"));
const social = fs.existsSync(SOCIAL);
if (social) fs.copyFileSync(SOCIAL, path.join(OUT, "assets", "social-preview.png"));

// 4. Pages: the site's own, then the generated gallery.
fs.writeFileSync(path.join(OUT, "gallery", "index.html"), galleryPage(examples));
for (const file of htmlFiles(OUT)) {
  const rel = path.relative(OUT, file).split(path.sep).join("/");
  if (rel.startsWith("gallery/") && rel !== "gallery/index.html") continue; // live examples are artifacts, not site pages
  if (rel.startsWith("docs/")) continue; // already rendered by buildDocs()
  fs.writeFileSync(
    file,
    render(fs.readFileSync(file, "utf8"), rel, {
      hero: heroHtml(heroExample, gif),
      ogImage: social ? "social-preview.png" : "hero.png",
    }),
  );
}

console.log(
  `site: ${path.relative(ROOT, OUT)}/ (${examples.length} examples, ${docPages.length} docs pages)`,
);
for (const ex of examples)
  console.log(
    `  gallery/${ex.id}.html  ~${formatInt(ex.tokens)} tokens, ${ex.statements} statements`,
  );
