// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): austere-cloud's pages inside the owner's
// app (HubBoot.pageApp). A stub of the service serves the app document at / and at /p/<id> with the service's CSP, the
// hub's JSON, and each page's boot, frame token, frame and socket (docs/sync-protocol.md). Moving between pages keeps
// the document and its sidebar, runs one page socket at a time, and keeps each page's notes on its own socket.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { Duplex } from "node:stream";
import { after, before, beforeEach, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import {
  SUBPROTOCOL,
  SYNC_VERSION,
  parseClientFrame,
  readProtocols,
} from "../../src/shared/sync.ts";
import type {
  AddNoteArgs,
  Mutation,
  NoteRow,
  PageRow,
  ServerFrame,
} from "../../src/shared/sync.ts";
import type { HubBoot, ShellPage } from "../../src/shared/hub-api.ts";

/** The app's release: the hub boot's `version`, which a page published by a newer CLI is compared with. */
const APP_VERSION = "0.35.0";
const ME = { email: "olga@example.com", name: "Olga Ruiz" };

interface StubPage {
  id: string;
  title: string;
  /** The CLI release that published it. */
  cli: string;
  /** Listed among the account's own pages (else shared with it). */
  own: boolean;
  /** GET /p/<id>/boot answers this status instead of the boot. */
  bootStatus?: number;
  /** When it was published: each page its own, so one page's can never pass for another's. */
  publishedAt: number;
  /** Anyone may read it (`hosted.public`, and `public` on its row). */
  public?: boolean;
}
const page22 = (name: string) => `${name}${"x".repeat(22 - name.length)}`;
const PAGES: Record<string, StubPage> = {
  A: { id: page22("planA"), title: "Plan A", cli: "0.34.1", own: true, publishedAt: 1_000 },
  B: { id: page22("planB"), title: "Plan B", cli: "0.34.1", own: true, publishedAt: 2_000 },
  // Published by a newer austere-axi than the app: it opens as its own document.
  N: { id: page22("planN"), title: "Plan N", cli: "9.9.9", own: true, publishedAt: 3_000 },
  // Its boot is refused (access taken away since the list was read): its own document says so.
  F: {
    id: page22("planF"),
    title: "Plan F",
    cli: "0.34.1",
    own: true,
    bootStatus: 403,
    publishedAt: 4_000,
  },
  S: { id: page22("sharedS"), title: "Shared plan", cli: "0.34.1", own: false, publishedAt: 5_000 },
  P: {
    id: page22("publicP"),
    title: "Public plan",
    cli: "0.34.1",
    own: true,
    publishedAt: 6_000,
    public: true,
  },
};
const byId = new Map(Object.values(PAGES).map((p) => [p.id, p]));

const FRAME_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src data:; connect-src 'none'";

interface Socket {
  ws: WebSocket;
  page: string;
  /** The presence and sync frames this socket received, by type (`t`). */
  frames: string[];
}

// What the stub service has seen.
const svc = {
  /** `METHOD path dest` of every request (dest: the Sec-Fetch-Dest header). */
  requests: [] as string[],
  sockets: new Set<Socket>(),
  /** Every socket ever opened, closed ones included. */
  opened: [] as Socket[],
  /** `after` of each pull, with its page. */
  pulls: [] as { page: string; after: number }[],
  /** Each addNote, with the page whose socket carried it. */
  notes: [] as { page: string; m: Mutation }[],
  /** Pages whose addNotes get no ack. */
  holdAcks: new Set<string>(),
  tokens: new Set<string>(),
  /** What GET /p/<id>/boot does instead, by page id: wait first, or answer this status. */
  bootAs: new Map<string, { delayMs?: number; status?: number }>(),
};
let stub: http.Server | undefined;
let origin: string;
let browser: Browser;
let skipReason: string | undefined;
const wss = new WebSocketServer({
  noServer: true,
  handleProtocols: (protocols) => (protocols.has(SUBPROTOCOL) ? SUBPROTOCOL : false),
});

function shellPage(p: StubPage): ShellPage {
  return {
    id: p.id,
    project_id: "plans",
    project: "plans",
    rel_path: `${p.title.toLowerCase().replace(/ /g, "-")}.html`,
    title: p.title,
    updated_at: 1,
    activity: 1,
    open_id: p.id,
    copies: [],
    unanswered: 0,
    addressed: 0,
    held: 0,
    attach: "off",
    needs_you: false,
    changed: 0,
    failed: 0,
    waiting_on_agent: false,
    taker: null,
    run_active: false,
    group: "quiet",
    cloud: { expires_at: Date.now() + 30 * 86_400_000, notes: 0, people: 0 },
  };
}

/** A page's boot, as the service writes it for an account with access (its real title included). */
function bootOf(p: StubPage) {
  const base = `/p/${p.id}`;
  return {
    id: p.id,
    title: p.title,
    name: p.title,
    file: "",
    artifactUrl: `${base}/a/`,
    version: p.cli,
    viewer: { role: "reviewer", name: "" },
    account: ME,
    hosted: {
      base,
      report: `${base}/report`,
      publishedAt: p.publishedAt,
      ...(p.public ? { public: true } : {}),
    },
    theme: "dark",
  };
}

const hubBoot: HubBoot = {
  version: APP_VERSION,
  home: "",
  sep: "/",
  mode: "cloud",
  account: ME,
  theme: "dark",
  pageApp: true,
};

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("base64");

/** The app document, as the service serves it at / and (with the page's boot inline) at /p/<id>. */
function appDocument(res: ServerResponse, page: StubPage | null): void {
  const scripts = [`window.__AUSTERE_HUB__=${JSON.stringify(hubBoot)}`];
  if (page) scripts.push(`window.__AUSTERE__=${JSON.stringify(bootOf(page))}`);
  const html = `<!doctype html>
<html lang="en" class="${page ? "route-page" : "route-hub"}" data-theme="dark"><head><meta charset="utf-8">
<title>${page ? `${page.title} · austere` : "austere cloud"}</title>
<link rel="stylesheet" href="/rt/${APP_VERSION}/chrome/shell.css">
${scripts.map((s) => `<script>${s.replace(/</g, "\\u003c")}</script>`).join("\n")}
<script src="/rt/${APP_VERSION}/chrome/shell.js" defer></script>
</head><body></body></html>`;
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    // As austere-cloud sends the app document: frames from its own origin, the boot scripts by hash.
    "content-security-policy": `default-src 'none'; script-src 'self' ${scripts
      .map((s) => `'sha256-${sha(s.replace(/</g, "\\u003c"))}'`)
      .join(
        " ",
      )}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src data:; connect-src 'self'; frame-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
  });
  res.end(html);
}

/** A page's own document (the chrome.js one the service keeps for what the app does not open): a marker is enough. */
function ownDocument(res: ServerResponse, p: StubPage): void {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(
    `<!doctype html><title>${p.title} (own document)</title><p id="own-document">${p.title}</p>`,
  );
}

function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}

const artifact = (p: StubPage) => `<!doctype html><html><head><title>${p.title}</title>
<script src="/rt/austere.js"></script></head>
<body><script type="text/openui">
root = Stack([intro])
intro = TextContent("This is ${p.title}")
</script></body></html>`;

function pageRow(p: StubPage): PageRow {
  return {
    v: 1,
    type: "page",
    id: p.id,
    seq: 1,
    title: p.title,
    cliVersion: p.cli,
    html: "a".repeat(64),
    packs: [],
    auto: false,
    unlisted: false,
    presence: true,
    publishedAt: p.publishedAt,
    expiresAt: 9e12,
    deleted: false,
    ...(p.public ? { public: true } : {}),
  };
}

function send(ws: WebSocket, frame: ServerFrame): void {
  ws.send(JSON.stringify(frame));
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
  const url = new URL(req.url ?? "", origin);
  svc.requests.push(`${req.method} ${url.pathname} ${req.headers["sec-fetch-dest"] ?? ""}`);
  if (req.method === "POST" && req.headers.origin !== origin)
    return json(res, 403, { error: "foreign origin" });
  if (url.pathname === "/") return appDocument(res, null);
  const pageAt = /^\/p\/([A-Za-z0-9_-]{22})(\/.*)?$/.exec(url.pathname);
  const p = pageAt ? byId.get(pageAt[1]) : undefined;
  if (pageAt && p) {
    const rest = pageAt[2] ?? "";
    if (rest === "") {
      // Pages the app may not open are served as their own documents.
      if (p.bootStatus || p.cli !== "0.34.1") return ownDocument(res, p);
      return appDocument(res, p);
    }
    const as = rest === "/boot" ? svc.bootAs.get(p.id) : undefined;
    if (as?.delayMs) await new Promise((r) => setTimeout(r, as.delayMs));
    if (as?.status) return json(res, as.status, { error: "unavailable" });
    if (rest === "/boot")
      return p.bootStatus
        ? json(res, p.bootStatus, { error: "no" })
        : json(res, 200, { boot: bootOf(p) });
    if (rest === "/asset-token" && req.method === "POST") {
      const token = `tok${svc.tokens.size}x${Math.random().toString(36).slice(2)}`;
      svc.tokens.add(`${p.id}:${token}`);
      return json(res, 200, { token, title: p.title, name: ME.name, owner: p.own, canWrite: true });
    }
    const framed = /^\/a\/([^/]+)\/$/.exec(rest);
    if (framed && svc.tokens.has(`${p.id}:${framed[1]}`)) {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": FRAME_CSP,
      });
      return res.end(artifact(p));
    }
  }
  if (url.pathname === "/hub/api/projects")
    return json(res, 200, {
      projects: [
        {
          id: "plans",
          name: "plans",
          roots: [],
          same_as: null,
          pages: 4,
          unanswered: 0,
          needs_you: 0,
        },
      ],
    });
  if (url.pathname === "/hub/api/pages") {
    const own = Object.values(PAGES)
      .filter((x) => x.own)
      .map(shellPage);
    return json(res, 200, {
      view: "open",
      project: null,
      pages: own,
      counts: { open: own.length, everything: own.length, archived: 0, checked: 0 },
    });
  }
  if (url.pathname === "/hub/api/shared")
    return json(res, 200, {
      pages: [{ id: PAGES.S.id, title: PAGES.S.title, owner: "Ana", expires_at: 9e12 }],
    });
  const asset = (
    {
      [`/rt/${APP_VERSION}/chrome/shell.js`]: "dist/chrome/shell.js",
      [`/rt/${APP_VERSION}/chrome/shell.css`]: "dist/chrome/shell.css",
      "/rt/austere.js": "dist/austere.js",
    } as Record<string, string | undefined>
  )[url.pathname];
  if (asset) {
    res.writeHead(200, { "content-type": asset.endsWith(".css") ? "text/css" : "text/javascript" });
    return res.end(fs.readFileSync(asset));
  }
  res.writeHead(404).end("not found");
}

function refuse(socket: Duplex, status: number): void {
  socket.end(
    `HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n`,
  );
}

/** A page socket: pull answered with the page's row, addNote acked (unless held) once per (clientId, n). */
function pageSocket(s: Socket): void {
  svc.sockets.add(s);
  svc.opened.push(s);
  s.ws.on("close", () => svc.sockets.delete(s));
  const p = byId.get(s.page)!;
  s.ws.on("message", (data) => {
    const parsed = parseClientFrame(String(data));
    assert.ok(parsed.ok, JSON.stringify(parsed));
    const frame = parsed.value;
    s.frames.push(frame.t);
    if (frame.t === "pull") {
      svc.pulls.push({ page: s.page, after: frame.after });
      send(s.ws, { v: SYNC_VERSION, t: "changes", rows: [pageRow(p)], cursor: 1 });
    } else if (frame.t === "mutation" && frame.name === "addNote") {
      svc.notes.push({ page: s.page, m: frame });
      if (svc.holdAcks.has(s.page)) return;
      send(s.ws, {
        v: SYNC_VERSION,
        t: "changes",
        rows: [
          {
            v: 1,
            type: "note",
            id: `n${svc.notes.length}`,
            seq: 1 + svc.notes.length,
            author: ME.name,
            items: (frame.args as AddNoteArgs).items,
            at: Date.now(),
            state: "released",
          } satisfies NoteRow,
        ],
        cursor: 1 + svc.notes.length,
      });
      send(s.ws, { v: SYNC_VERSION, t: "ack", clientId: frame.clientId, n: frame.n });
    }
  });
}

before(async () => {
  for (const f of ["austere.js", "chrome/shell.js", "chrome/shell.css"]) {
    if (!fs.existsSync(path.join("dist", f))) {
      skipReason = `dist/${f} missing; run npm run test:browser (it builds first)`;
      return;
    }
  }
  const launched = await launchBrowser();
  if (!launched.browser) {
    skipReason = launched.reason;
    return;
  }
  browser = launched.browser;
  const server = http.createServer((req, res) =>
    handle(req, res).catch((err) => json(res, 500, { error: String(err) })),
  );
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "", origin);
    const at = /^\/p\/([A-Za-z0-9_-]{22})\/sync$/.exec(url.pathname);
    if (!at || !byId.has(at[1])) return refuse(socket, 404);
    if (!readProtocols(req.headers["sec-websocket-protocol"]).sync) return refuse(socket, 426);
    if (req.headers.origin !== origin) return refuse(socket, 403);
    wss.handleUpgrade(req, socket, head, (ws) => pageSocket({ ws, page: at[1], frames: [] }));
  });
  stub = server;
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  for (const s of svc.sockets) s.ws.terminate();
  await browser?.close();
  await new Promise<void>((r) => (stub ? stub.close(() => r()) : r()));
});

beforeEach(() => {
  for (const s of svc.sockets) s.ws.terminate();
  Object.assign(svc, {
    requests: [],
    opened: [],
    pulls: [],
    notes: [],
    holdAcks: new Set<string>(),
    bootAs: new Map(),
  });
  svc.sockets.clear();
});

/** The app opened at `at`, with a mark on the window that a document load would wipe. */
async function openApp(at: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(origin + at);
  await page.waitForSelector("#side");
  await page.evaluate(() => {
    const w = window as Window & { __sameDocument?: boolean; __side?: Element | null };
    w.__sameDocument = true;
    w.__side = document.querySelector("#side");
  });
  return page;
}

/** Still the document first opened, with the same sidebar element. */
async function sameDocument(page: Page): Promise<void> {
  const kept = await page.evaluate(() => {
    const w = window as Window & { __sameDocument?: boolean; __side?: Element | null };
    return {
      doc: w.__sameDocument === true,
      side: !!w.__side && w.__side === document.querySelector("#side"),
    };
  });
  assert.deepEqual(kept, { doc: true, side: true });
}

/** The frame draws page `p`, and the tab is named for it. */
async function shows(page: Page, p: StubPage): Promise<void> {
  await page.frameLocator(".frame").getByText(`This is ${p.title}`).waitFor({ timeout: 15_000 });
  await page.waitForFunction((t) => document.title === `${t} · austere`, p.title);
}

/** Opens `p` from the sidebar's row for it. */
const openFromSidebar = (page: Page, p: StubPage) => page.click(`#side a[href="/p/${p.id}"]`);

/** The documents the browser loaded since the test began (not the app's own fetches). */
const documentLoads = () =>
  svc.requests.filter((r) => r.endsWith(" document")).map((r) => r.split(" ")[1]);

/** Resolves once `check` holds, or fails after `ms`. */
async function until(check: () => boolean, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

test("cloud pages open inside the app: hub to page, page to page, back to the hub, one socket at a time", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await openApp("/");
  await page.waitForSelector(`#side a[href="/p/${PAGES.A.id}"]`);

  await openFromSidebar(page, PAGES.A);
  await shows(page, PAGES.A);
  await sameDocument(page);
  await until(
    () => svc.sockets.size === 1 && [...svc.sockets][0].page === PAGES.A.id,
    "A's socket",
  );

  await openFromSidebar(page, PAGES.B);
  await shows(page, PAGES.B);
  await sameDocument(page);
  await until(
    () => svc.sockets.size === 1 && [...svc.sockets][0].page === PAGES.B.id,
    "only B's socket open",
  );
  // A's socket said bye before it closed, and B's first pull starts from nothing.
  await until(() => svc.pulls.some((p) => p.page === PAGES.B.id), "B's pull");
  assert.ok(svc.opened[0].frames.includes("bye"), svc.opened[0].frames.join(","));
  assert.deepEqual(
    svc.pulls.filter((p) => p.page === PAGES.B.id).map((p) => p.after),
    [0],
  );
  // Neither page was a document load: the app fetched their boots.
  assert.deepEqual(documentLoads(), ["/"]);
  assert.ok(svc.requests.some((r) => r.startsWith(`GET /p/${PAGES.B.id}/boot `)));

  await page.goBack();
  await shows(page, PAGES.A);
  await page.goForward();
  await shows(page, PAGES.B);
  await sameDocument(page);

  // The brand link goes back to the hub in the app.
  await page.click('#side a[href="/"]');
  await page.waitForFunction(() => location.pathname === "/" && !document.querySelector(".frame"));
  await sameDocument(page);
  await until(() => svc.sockets.size === 0, "no socket on the hub");
  assert.deepEqual(documentLoads(), ["/"]);
  await page.context().close();
});

test("a page's unsent notes stay on it: none goes out on the next page's socket, and they go again on its next visit", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await openApp(`/p/${PAGES.A.id}`);
  await shows(page, PAGES.A);
  await until(() => svc.sockets.size === 1, "A's socket");
  svc.holdAcks.add(PAGES.A.id);
  await page.fill(".composer textarea", "tighten the intro");
  await page.click(".composer .send");
  await until(() => svc.notes.length === 1, "the note on A's socket");
  const sentOnA = svc.notes[0];
  assert.equal(sentOnA.page, PAGES.A.id);
  assert.match(sentOnA.m.clientId, /^[A-Za-z0-9_-]{8,64}$/);

  await openFromSidebar(page, PAGES.B);
  await shows(page, PAGES.B);
  await sameDocument(page);
  await until(() => svc.pulls.some((p) => p.page === PAGES.B.id), "B's pull");
  // Give a stray re-send time to arrive.
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(
    svc.notes.map((n) => n.page),
    [PAGES.A.id],
  );
  assert.equal(
    await page
      .locator(".banner")
      .filter({ hasText: /Page removed|New version/ })
      .count(),
    0,
  );

  // Back on A, its waiting note goes again under the same (clientId, n), on A's socket.
  svc.holdAcks.clear();
  await page.goBack();
  await shows(page, PAGES.A);
  await until(() => svc.notes.length === 2, "the note sent again on A");
  assert.equal(svc.notes[1].page, PAGES.A.id);
  assert.deepEqual([svc.notes[1].m.clientId, svc.notes[1].m.n], [sentOnA.m.clientId, sentOnA.m.n]);
  await page.context().close();
});

test("a page opened at its own address is in the app: moving on from it loads no document", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await openApp(`/p/${PAGES.B.id}`);
  await shows(page, PAGES.B);
  await openFromSidebar(page, PAGES.A);
  await shows(page, PAGES.A);
  await sameDocument(page);
  assert.deepEqual(documentLoads(), [`/p/${PAGES.B.id}`]);
  await page.context().close();
});

test("the Shared group lists the pages shared with the account, and opens them in the app", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await openApp("/");
  await page.waitForSelector(`#side a[href="/p/${PAGES.S.id}"]`);
  assert.ok(await page.locator("#side").getByText("Shared with you").isVisible());
  await openFromSidebar(page, PAGES.S);
  await shows(page, PAGES.S);
  await sameDocument(page);
  await page.context().close();
});

test("a page published by a newer austere-axi, or one whose boot is refused, opens as its own document", async (t) => {
  if (skipReason) return t.skip(skipReason);
  for (const p of [PAGES.N, PAGES.F]) {
    const page = await openApp("/");
    await page.waitForSelector(`#side a[href="/p/${p.id}"]`);
    await openFromSidebar(page, p);
    await page.waitForSelector("#own-document", { timeout: 15_000 });
    assert.equal(new URL(page.url()).pathname, `/p/${p.id}`);
    // A new entry: Back returns to the hub.
    await page.goBack();
    await page.waitForSelector("#side");
    assert.equal(new URL(page.url()).pathname, "/");
    await page.context().close();
  }
});

test("a pointer resting on a page's link reads its boot only; the click then takes that read", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await openApp("/");
  const link = `#side a[href="/p/${PAGES.A.id}"]`;
  await page.waitForSelector(link);
  await page.hover(link);
  await until(
    () => svc.requests.some((r) => r.startsWith(`GET /p/${PAGES.A.id}/boot `)),
    "the boot read ahead",
  );
  await new Promise((r) => setTimeout(r, 300));
  // No frame token on a hover: it wakes the page's object.
  assert.equal(
    svc.requests.filter((r) => r.startsWith(`POST /p/${PAGES.A.id}/asset-token`)).length,
    0,
  );
  await page.click(link);
  await shows(page, PAGES.A);
  assert.equal(svc.requests.filter((r) => r.startsWith(`GET /p/${PAGES.A.id}/boot `)).length, 1);
  assert.equal(
    svc.requests.filter((r) => r.startsWith(`POST /p/${PAGES.A.id}/asset-token`)).length,
    1,
  );
  await page.context().close();
});

test("a page whose boot is slow does not open once the owner has moved elsewhere", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.bootAs.set(PAGES.B.id, { delayMs: 1500 });
  const page = await openApp("/");
  await page.waitForSelector(`#side a[href="/p/${PAGES.B.id}"]`);
  await openFromSidebar(page, PAGES.B);
  // Before B's boot is in, the owner opens the Shared view.
  await page
    .getByRole("complementary", { name: "Sidebar" })
    .getByRole("link", { name: "Shared", exact: true })
    .click();
  await page.locator("h1", { hasText: "Shared with you" }).waitFor();
  await new Promise((r) => setTimeout(r, 2000));
  assert.equal(new URL(page.url()).searchParams.get("view"), "shared");
  assert.equal(await page.locator(".frame").count(), 0);
  await sameDocument(page);
  await page.context().close();
});

test("a boot that fails with a 5xx says the service could not be reached, in the app; a read ahead that failed is asked again", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.bootAs.set(PAGES.B.id, { status: 503 });
  const page = await openApp("/");
  await page.waitForSelector(`#side a[href="/p/${PAGES.B.id}"]`);
  await openFromSidebar(page, PAGES.B);
  await page.getByText("Could not reach austere cloud to open this page").waitFor();
  await sameDocument(page);
  assert.deepEqual(documentLoads(), ["/"]);
  // The service is back: the next open asks again instead of taking the failed answer.
  svc.bootAs.clear();
  await page.click('#side a[href="/"]');
  await page.waitForFunction(() => location.pathname === "/");
  await openFromSidebar(page, PAGES.B);
  await shows(page, PAGES.B);
  await sameDocument(page);
  await page.context().close();
});

test("a public page opened at its own address names the tab again when the app comes back to it", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await openApp(`/p/${PAGES.P.id}`);
  await shows(page, PAGES.P);
  await page.click('#side a[href="/"]');
  await page.waitForFunction(() => document.title.endsWith("· austere cloud"));
  await openFromSidebar(page, PAGES.P);
  await shows(page, PAGES.P);
  await sameDocument(page);
  await page.context().close();
});

test("notes that storage refused are still waiting, and still said, when the app comes back to their page", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await openApp(`/p/${PAGES.A.id}`);
  await shows(page, PAGES.A);
  await until(() => svc.sockets.size === 1, "A's socket");
  svc.holdAcks.add(PAGES.A.id);
  // Storage refuses the outbox from here on.
  await page.evaluate(() => {
    const real = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key.startsWith("austere:outbox:")) throw new DOMException("full", "QuotaExceededError");
      return real.call(this, key, value);
    };
  });
  await page.fill(".composer textarea", "keep me");
  await page.click(".composer .send");
  await until(() => svc.notes.length === 1, "the note on A's socket");
  const warning = page.getByText("This browser could not keep a copy of your note");
  await warning.waitFor();
  await openFromSidebar(page, PAGES.B);
  await shows(page, PAGES.B);
  assert.equal(await warning.count(), 0);
  await page.goBack();
  await shows(page, PAGES.A);
  // Back on A, still unacked: the warning is said again, and the note held only in memory goes again on A's socket,
  // under its own key.
  await warning.waitFor();
  await until(() => svc.notes.length === 2, "the note sent again on A");
  assert.deepEqual([svc.notes[1].page, svc.notes[1].m.n], [PAGES.A.id, svc.notes[0].m.n]);
  await page.context().close();
});

test("Back to a page whose boot is still being read, then another move: the page neither opens nor leaves the app", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await openApp("/");
  await openFromSidebar(page, PAGES.A);
  await shows(page, PAGES.A);
  await page.click('#side a[href="/"]');
  await page.waitForFunction(() => location.pathname === "/" && !document.querySelector(".frame"));
  // A's boot is now slow and then refused; the pointer rests on A's row, so a read of it is on its way.
  svc.bootAs.set(PAGES.A.id, { delayMs: 1500, status: 403 });
  const reads = () => svc.requests.filter((r) => r.startsWith(`GET /p/${PAGES.A.id}/boot `)).length;
  const before = reads();
  await page.hover(`#side a[href="/p/${PAGES.A.id}"]`);
  await until(() => reads() === before + 1, "the read ahead");
  // Back to A takes that read; before it is in, the owner opens the Shared view.
  await page.goBack();
  await page
    .getByRole("complementary", { name: "Sidebar" })
    .getByRole("link", { name: "Shared", exact: true })
    .click();
  await page.locator("h1", { hasText: "Shared with you" }).waitFor();
  await new Promise((r) => setTimeout(r, 2000));
  assert.equal(new URL(page.url()).searchParams.get("view"), "shared");
  await sameDocument(page);
  assert.deepEqual(documentLoads(), ["/"]);
  await page.context().close();
});

test("an invite link opened on a hosted page in the app is taken, though the app started at the hub", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const page = await openApp("/");
  await openFromSidebar(page, PAGES.A);
  await shows(page, PAGES.A);
  // The fragment changes only: the page loads again to take the invite, which leaves the address bar.
  await page.evaluate(() => (location.hash = "#i=invite-token-0123456789abcdef"));
  await until(() => documentLoads().includes(`/p/${PAGES.A.id}`), "the page loaded again");
  await page.waitForFunction(() => location.hash === "");
  assert.equal(
    await page.evaluate((id) => localStorage.getItem(`austere:invite:${id}`), PAGES.A.id),
    JSON.stringify("invite-token-0123456789abcdef"),
  );
  await page.context().close();
});
