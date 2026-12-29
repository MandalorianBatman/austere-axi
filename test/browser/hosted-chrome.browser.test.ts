// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH):
// the review chrome in hosted mode, against a tiny stub of the austere-cloud
// reviewer routes (docs/sync-protocol.md),
// served with the service's CSP: the shell, the asset-token trade, the token-scoped
// frame, the reviewer socket (pull, changes, addNote acks, revocation) and the report.
import assert from "node:assert/strict";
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
  EDIT_SYNC_VERSION,
  LIMITS,
  NOTE_ITEMS_SYNC_VERSION,
  SYNC_VERSION,
  parseClientFrame,
  readProtocols,
} from "../../src/shared/sync.ts";
import type {
  Mutation,
  NoteRow,
  PageRow,
  ReplyRow,
  Row,
  ServerFrame,
} from "../../src/shared/sync.ts";
import { packedScripts } from "../../src/cli/export.ts";
import { hasInlineRuntime } from "../../src/cli/artifact.ts";

const ID = "pg_test";
const BASE = `/p/${ID}`;
const ANA = "ana-invite-token-0123456789";
const BO = "bo-invite-token-0123456789";
// As austere-cloud sends it (src/serve.ts).
const SHELL_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src data:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
// With `account` the shell also lets the sidebar's Sign out form post to WorkOS.
const ACCOUNT_CSP = SHELL_CSP.replace(
  "form-action 'none'",
  "form-action 'self' https://workos.test",
);
const FRAME_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src data:; connect-src 'none'";

interface Socket {
  ws: WebSocket;
  invite: string | undefined;
  /** Let in on the owner's sign-in cookie. */
  owner?: boolean;
  /** Opened by a reader who was not signed in: it takes no notes, whoever signs in later. */
  readOnly?: boolean;
}

// What the stub service has seen and holds.
const svc = {
  requests: [] as string[],
  /** The X-Austere-Invite header of each asset-token request ("" when absent). */
  inviteHeaders: [] as string[],
  assetTokens: new Set<string>(),
  invites: new Map<string, string>(),
  unlisted: false,
  rows: [] as Row[],
  seq: 0,
  pulls: [] as number[],
  mutations: [] as Mutation[],
  /** (clientId, n) already applied: a repeat gets the same ack and changes nothing. */
  applied: new Set<string>(),
  holdAcks: false,
  upgrades: 0,
  sockets: new Set<Socket>(),
  reports: [] as { body: unknown; invite: string }[],
  /** Called on each mutation the stub receives (mutationsReceived). */
  onMutation: null as (() => void) | null,
  /** Refuse every socket handshake (403), and leave asset-token requests unanswered. */
  refuseUpgrades: false,
  stallAssetToken: false,
  /** Answer this many coming asset-token requests with 503. */
  failAssetToken: 0,
  /** The page was taken down: 410 for asset-token requests and socket handshakes. */
  takenDown: false,
  /** Answer this many coming addNotes with `rate_limited` (`retryAfter` seconds), unapplied and unstored. */
  rateLimit: 0,
  retryAfter: 1,
  /** The sync version the service stamps on its frames: below SYNC_VERSION, an older service. */
  version: SYNC_VERSION as number,
  /** When each mutation arrived (epoch ms), in step with `mutations`. */
  mutationTimes: [] as number[],
  /** The single-use code `publish login` printed, until used; then the owner cookie's session. */
  loginCode: null as string | null,
  ownerSession: null as string | null,
  /** The shell's `hosted.signIn`, as austere-cloud sets it when accounts are on; null: accounts off. */
  signIn: null as string | null,
  /** The shell's boot `account`, as austere-cloud sets it for a signed-in viewer with access; null: none. */
  account: null as { email: string; name: string } | null,
  /** A public page: `/read/:id` serves its real title, its text for search engines and the byline. */
  public: null as { byline?: string } | null,
  /** The asset-token answer's `canWrite` (undefined: a service without it); false also refuses addNote, with `forbidden`. */
  canWrite: undefined as boolean | undefined,
  /** The account name a signed-in reader of a public page writes under. */
  reader: null as string | null,
  /** The account's pages list this page only as a copy of its own plan. */
  copyOfOwn: false,
  /** The page's title: in the asset-token answer and the artifact's <title>. */
  title: "Plan",
};
let stub: http.Server | undefined;
let origin: string;
let browser: Browser;
let skipReason: string | undefined;
const wss = new WebSocketServer({
  noServer: true,
  handleProtocols: (protocols) => (protocols.has(SUBPROTOCOL) ? SUBPROTOCOL : false),
});

function pageRow(publishedAt: number, deleted = false): PageRow {
  return {
    v: 1,
    type: "page",
    id: ID,
    seq: 0,
    title: "Plan",
    cliVersion: "0.8.1",
    html: "a".repeat(64),
    packs: [],
    auto: false,
    unlisted: svc.unlisted,
    presence: true,
    publishedAt,
    expiresAt: publishedAt + 1e9,
    deleted,
  };
}

/** The row as the service sends it: a public page's says so. */
const sent = (row: Row): Row =>
  svc.public && row.type === "page" ? { ...row, public: true } : row;

/** Gives the row the next seq and sends it to every open socket. */
function put(row: Row) {
  row.seq = ++svc.seq;
  svc.rows = [...svc.rows.filter((r) => !(r.type === row.type && r.id === row.id)), row];
  for (const s of svc.sockets)
    send(s.ws, { v: svc.version, t: "changes", rows: [sent(row)], cursor: svc.seq });
}

function send(ws: WebSocket, frame: ServerFrame) {
  ws.send(JSON.stringify(frame));
}

function body(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data ? JSON.parse(data) : {}));
  });
}

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}

function refuse(socket: Duplex, status: number, code: string) {
  const text = JSON.stringify({ error: { code, message: code } });
  socket.end(
    `HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(text)}\r\nconnection: close\r\n\r\n${text}`,
  );
}

/** As austere-cloud: the shell names no page (the title comes with the asset-token answer), except at `/read/:id`. */
function shell(read: typeof svc.public) {
  const hosted = {
    base: BASE,
    report: `${BASE}/report`,
    publishedAt: 1_000,
    ...(svc.signIn ? { signIn: svc.signIn } : {}),
    ...(read ? { public: true, ...read } : {}),
  };
  const boot = {
    id: ID,
    title: "Shared page",
    name: "Shared page",
    artifactUrl: `${BASE}/a/`,
    version: "0.8.1",
    viewer: { role: "reviewer", name: "" },
    ...(svc.account ? { account: svc.account } : {}),
    hosted,
  };
  return `<!doctype html>
<html lang="en" data-theme="dark"><head><meta charset="utf-8"><title>${read ? "Plan" : "Shared page · austere"}</title>
<link rel="stylesheet" href="/rt/chrome/chrome.css">
<script type="application/json" id="austere-boot">${JSON.stringify(boot).replace(/</g, "\\u003c")}</script>
<script src="/rt/chrome/chrome.js" defer></script>
</head><body>${read ? '<style>#page-text{padding:2rem;width:40rem}</style><article id="page-text"><h1>Plan</h1><p>Words for search engines. <a href="#x">A link</a></p></article>' : ""}</body></html>`;
}

const ARTIFACT = `<!doctype html><html><head><title>Plan</title><script src="/rt/austere.js"></script></head>
<body><script type="text/openui">
root = Stack([intro])
intro = TextContent("hello")
</script></body></html>`;
/** A public page's, with a button. */
const PUBLIC_ARTIFACT = ARTIFACT.replace(
  "[intro])",
  '[intro, ask])\nask = Buttons([Button("Ask", @ToAssistant("Ask"), "primary")])',
);

/** The request carries the live owner session cookie. */
const isOwner = (req: IncomingMessage) =>
  svc.ownerSession !== null &&
  /(?:^|;\s*)austere_owner=([^;]+)/.exec(req.headers.cookie ?? "")?.[1] === svc.ownerSession;

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "", origin);
  const invite = String(req.headers["x-austere-invite"] ?? "");
  svc.requests.push(`${req.method} ${url.pathname}${url.search}`);
  if (req.method === "POST" && req.headers.origin && req.headers.origin !== origin)
    return json(res, 403, { error: { code: "forbidden", message: "foreign origin" } });
  if (url.pathname === BASE && url.searchParams.has("login")) {
    // The single-use sign-in link: swap the code for the page-scoped owner cookie, then drop it from the URL.
    if (svc.loginCode === null || url.searchParams.get("login") !== svc.loginCode) {
      res.writeHead(403, { "content-type": "text/plain" });
      return res.end("This sign-in link was used already or has expired.");
    }
    svc.loginCode = null;
    svc.ownerSession = `session${Math.random().toString(36).slice(2)}`;
    res.writeHead(303, {
      location: BASE,
      "set-cookie": `austere_owner=${svc.ownerSession}; Path=${BASE}; HttpOnly; SameSite=Lax`,
    });
    return res.end();
  }
  if (url.pathname === BASE || (svc.public && url.pathname === `/read/${ID}`)) {
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": svc.account ? ACCOUNT_CSP : SHELL_CSP,
    });
    return res.end(shell(url.pathname === BASE ? null : svc.public));
  }
  if (svc.account && url.pathname.startsWith("/hub/api/")) {
    // The hub's JSON API for the signed-in account: its own pages, and pages shared with it.
    const own = {
      id: "pg_own",
      project_id: "plans",
      project: "plans",
      rel_path: "a.html",
      title: "Own plan",
      updated_at: 1,
      activity: 1,
      open_id: "pg_own",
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
    };
    const answers: Record<string, unknown> = {
      "/hub/api/projects": {
        projects: [
          {
            id: "plans",
            name: "plans",
            roots: [],
            same_as: null,
            pages: 2,
            unanswered: 0,
            needs_you: 0,
          },
        ],
      },
      "/hub/api/pages": {
        view: "open",
        project: null,
        // Its own pages, this one among them (so the breadcrumb names its project), or as a copy of its plan.
        pages: svc.copyOfOwn
          ? [{ ...own, copies: [{ id: ID, label: "t.html", missing: false, archived: false }] }]
          : [own, { ...own, id: ID, open_id: ID, rel_path: "t.html", title: "Shared page" }],
        counts: { open: 2, everything: 2, archived: 0, checked: 0 },
      },
      "/hub/api/shared": {
        pages: [{ id: "pg_shared", title: "Shared plan", owner: "Olga", expires_at: 9e12 }],
      },
    };
    const answer = answers[url.pathname];
    return answer ? json(res, 200, answer) : json(res, 404, { error: "not found" });
  }
  const framed = /^\/p\/pg_test\/a\/([^/]+)\/$/.exec(url.pathname);
  if (framed && svc.assetTokens.has(framed[1])) {
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": FRAME_CSP,
    });
    return res.end(
      (svc.public ? PUBLIC_ARTIFACT : ARTIFACT).replace(
        "<title>Plan</title>",
        `<title>${svc.title}</title>`,
      ),
    );
  }
  const asset = (
    {
      "/rt/chrome/chrome.js": "dist/chrome/chrome.js",
      "/rt/chrome/chrome.css": "dist/chrome/chrome.css",
      "/rt/austere.js": "dist/austere.js",
    } as Record<string, string | undefined>
  )[url.pathname];
  if (asset) {
    res.writeHead(200, { "content-type": asset.endsWith(".css") ? "text/css" : "text/javascript" });
    return res.end(fs.readFileSync(asset));
  }
  if (url.pathname === `${BASE}/asset-token` && req.method === "POST") {
    if (svc.stallAssetToken) return; // never answered
    if (svc.takenDown) return json(res, 410, { error: { code: "forbidden", message: "gone" } });
    if (svc.failAssetToken > 0) {
      svc.failAssetToken--;
      return json(res, 503, { error: { code: "unavailable", message: "try again" } });
    }
    svc.inviteHeaders.push(invite);
    const owner = isOwner(req);
    const name = owner ? "Owner" : (svc.invites.get(invite) ?? svc.reader);
    if (!name && !svc.unlisted)
      return json(res, 403, { error: { code: "forbidden", message: "invite required" } });
    const token = `at${svc.assetTokens.size}x${Math.random().toString(36).slice(2)}`;
    svc.assetTokens.add(token);
    return json(res, 200, {
      token,
      expiresAt: Date.now() + 600_000,
      name: name ?? null,
      title: svc.title,
      owner,
      canWrite: svc.canWrite,
    });
  }
  if (url.pathname === `${BASE}/report` && req.method === "POST") {
    svc.reports.push({ body: await body(req), invite });
    return json(res, 200, { ok: true });
  }
  res.writeHead(404).end("not found");
}

/** The reviewer socket: pull answered from the rows, addNote applied once per (clientId, n) and acked. */
function reviewerSocket(s: Socket) {
  svc.sockets.add(s);
  s.ws.on("close", () => svc.sockets.delete(s));
  s.ws.on("message", (data) => {
    const parsed = parseClientFrame(String(data));
    assert.ok(parsed.ok, JSON.stringify(parsed));
    const frame = parsed.value;
    if (frame.t === "pull") {
      svc.pulls.push(frame.after);
      send(s.ws, {
        v: svc.version,
        t: "changes",
        rows: svc.rows.filter((r) => r.seq > frame.after).map(sent),
        cursor: svc.seq,
      });
    } else if (
      frame.t === "mutation" &&
      (frame.name === "releaseNote" || frame.name === "discardNote")
    ) {
      svc.mutations.push(frame);
      svc.mutationTimes.push(Date.now());
      svc.onMutation?.();
      const row = svc.rows.find((r) => r.type === "note" && r.id === frame.args.note);
      if (!s.owner || !row || row.type !== "note")
        return send(s.ws, {
          v: SYNC_VERSION,
          t: "ack",
          clientId: frame.clientId,
          n: frame.n,
          error: { code: "forbidden", message: "not allowed" },
        });
      put({ ...row, state: frame.name === "releaseNote" ? "released" : "discarded" });
      send(s.ws, { v: SYNC_VERSION, t: "ack", clientId: frame.clientId, n: frame.n });
    } else if (frame.t === "mutation" && frame.name === "addNote") {
      svc.mutations.push(frame);
      svc.mutationTimes.push(Date.now());
      svc.onMutation?.();
      if (svc.holdAcks) return;
      if (svc.rateLimit > 0) {
        svc.rateLimit--;
        return send(s.ws, {
          v: SYNC_VERSION,
          t: "ack",
          clientId: frame.clientId,
          n: frame.n,
          error: { code: "rate_limited", message: "slow down", retryAfter: svc.retryAfter },
        });
      }
      if (svc.canWrite === false || s.readOnly)
        return send(s.ws, {
          v: SYNC_VERSION,
          t: "ack",
          clientId: frame.clientId,
          n: frame.n,
          error: { code: "forbidden", message: "sign in to write notes" },
        });
      const key = `${frame.clientId}:${frame.n}`;
      if (!svc.applied.has(key)) {
        svc.applied.add(key);
        const author = s.owner
          ? "Owner"
          : (s.invite && svc.invites.get(s.invite)) || svc.reader || frame.args.name || "Reviewer";
        put({
          v: 1,
          type: "note",
          id: `n${svc.seq + 1}`,
          seq: 0,
          author,
          items: frame.args.items,
          at: Date.now(),
          // The owner's own notes go straight to the agent.
          state: s.owner ? "released" : "held",
        } satisfies NoteRow);
      }
      send(s.ws, { v: SYNC_VERSION, t: "ack", clientId: frame.clientId, n: frame.n });
    }
  });
}

/** Resolves once the stub has received `count` mutations in all. */
function mutationsReceived(count: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  svc.onMutation = () => {
    if (svc.mutations.length < count) return;
    svc.onMutation = null;
    resolve();
  };
  svc.onMutation();
  return promise;
}

/** Revokes an invite: its sockets get `error` `forbidden`, then close 1008. */
function revoke(token: string) {
  svc.invites.delete(token);
  for (const s of svc.sockets) {
    if (s.invite !== token) continue;
    send(s.ws, { v: SYNC_VERSION, t: "error", code: "forbidden", message: "invite revoked" });
    s.ws.close(1008, "forbidden");
  }
}

/** The owner's sign-in session ends: its sockets get `error` `forbidden`, then close 1008. */
function signOut() {
  svc.ownerSession = null;
  for (const s of svc.sockets) {
    if (!s.owner) continue;
    send(s.ws, { v: SYNC_VERSION, t: "error", code: "forbidden", message: "sign-in expired" });
    s.ws.close(1008, "forbidden");
  }
}

before(async () => {
  for (const f of ["austere.js", "chrome/chrome.js", "chrome/chrome.css"]) {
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
    const creds = readProtocols(req.headers["sec-websocket-protocol"]);
    svc.upgrades++;
    if (url.pathname !== `${BASE}/sync`) return refuse(socket, 404, "invalid");
    if (!creds.sync) return refuse(socket, 426, "upgrade_required");
    if (svc.refuseUpgrades) return refuse(socket, 403, "forbidden");
    if (svc.takenDown) return refuse(socket, 410, "forbidden");
    if (req.headers.origin !== origin) return refuse(socket, 403, "forbidden");
    const owner = isOwner(req);
    if (!owner && (creds.invite ? !svc.invites.has(creds.invite) : !svc.unlisted))
      return refuse(socket, 403, "forbidden");
    wss.handleUpgrade(req, socket, head, (ws) =>
      reviewerSocket({ ws, invite: creds.invite, owner, readOnly: svc.canWrite === false }),
    );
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
    inviteHeaders: [],
    rows: [],
    seq: 0,
    pulls: [],
    mutations: [],
    holdAcks: false,
    upgrades: 0,
    reports: [],
    failAssetToken: 0,
    takenDown: false,
    unlisted: false,
    rateLimit: 0,
    retryAfter: 1,
    version: SYNC_VERSION,
    mutationTimes: [],
    loginCode: null,
    ownerSession: null,
    signIn: null,
    account: null,
    public: null,
    canWrite: undefined,
    reader: null,
    copyOfOwn: false,
    title: "Plan",
  });
  svc.invites = new Map([[ANA, "Ana"]]);
  put(pageRow(1_000));
});

test("hosted chrome: a signed-in viewer gets the projects sidebar and Go to page, and none of the owner's controls", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.unlisted = true;
  svc.account = { email: "ana@example.com", name: "Ana Lopez" };
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    const errors = watchErrors(page);
    await page.goto(`${origin}${BASE}`);
    await page.waitForSelector(".presence.hosted");

    // Wide: the sidebar starts open, with the cloud's views, own pages, the shared ones and the account.
    const side = page.locator('[data-slot="sidebar"][data-state="expanded"]');
    await side.waitFor();
    assert.deepEqual(await side.locator('[aria-label="Views"] a').allInnerTexts(), [
      "Pages",
      "Shared",
    ]);
    await side.getByText("Own plan").waitFor();
    await side.getByText("Shared plan").waitFor();
    assert.equal(await side.getByText("Shared with you").count(), 1);
    assert.equal(await side.locator("a[href='/p/pg_shared']").count(), 1);
    assert.equal(
      await side.locator("a[href='/?view=shared']").count(),
      2,
      "view link and group header",
    );
    // A project, "All projects" and the breadcrumb's project name Pages: without a view the cloud hub opens the last
    // one used.
    assert.equal(await side.locator("a[href='/?view=pages&project=plans']").count(), 1);
    assert.equal(await side.locator("a.all-projects").getAttribute("href"), "/?view=pages");
    assert.equal(
      await page
        .getByRole("navigation", { name: "Breadcrumb" })
        .getByRole("link")
        .getAttribute("href"),
      "/?view=pages&project=plans",
    );
    assert.match(await side.innerText(), /ana@example\.com/);
    assert.equal(await side.locator("form[action='/auth/logout']").count(), 1);

    // Ctrl+K opens the switcher over the hub's search.
    await page.keyboard.press("Control+k");
    await page.waitForSelector("[cmdk-input]");
    await page.keyboard.press("Escape");

    // None of the owner's controls.
    for (const name of ["Agent", "Share", "History", "Revision"])
      assert.equal(
        await page.getByRole("button", { name: new RegExp(`^${name}`) }).count(),
        0,
        name,
      );
    await page.click(".menu-btn");
    await page.waitForSelector('[data-cmd="goto"]');
    for (const cmd of [
      "archive",
      "unarchive",
      "share",
      "publish",
      "copy-agent-prompt",
      "next-unanswered",
    ])
      assert.equal(await page.locator(`[data-cmd="${cmd}"]`).count(), 0, cmd);
    await page.keyboard.press("Escape");
    // No Share section, and the owner's anchors open nothing.
    assert.equal(await page.locator("#panel-share, [data-prop=publish]").count(), 0);
    await page.evaluate(() => (location.hash = "#publish"));
    await page.evaluate(() => (location.hash = "#share"));
    await page.waitForTimeout(300);
    assert.equal(await page.getByRole("dialog").count(), 0);
    assert.equal(await page.locator("#panel-share").count(), 0);
    // The stub speaks the current sync version, so Edit is offered (an old service hides it: tests below).
    assert.equal(await page.locator('[data-mode="annotate"]').count(), 1);
    assert.equal(await page.locator('[data-mode="edit"]').count(), 1);

    // A stored choice wins over the default: folded stays folded.
    await page.keyboard.press("Control+b");
    await page
      .locator('[data-slot="sidebar"][data-state="collapsed"]')
      .waitFor({ state: "attached" });
    await page.reload();
    await page.waitForSelector(".presence.hosted");
    await page
      .locator('[data-slot="sidebar"][data-state="collapsed"]')
      .waitFor({ state: "attached" });
    assert.deepEqual(errors, []);

    // A phone: the sheet holds the views too.
    await page.setViewportSize({ width: 390, height: 800 });
    await page.click('button[data-sidebar="trigger"]');
    const sheet = page.locator('[data-mobile="true"]');
    await sheet.waitFor();
    assert.deepEqual(await sheet.locator('[aria-label="Views"] a').allInnerTexts(), [
      "Pages",
      "Shared",
    ]);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: the sidebar marks the page this one is a copy of, open or folded", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.unlisted = true;
  svc.account = { email: "ana@example.com", name: "Ana Lopez" };
  svc.copyOfOwn = true;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    const errors = watchErrors(page);
    await page.goto(`${origin}${BASE}`);
    const side = page.locator('[data-slot="sidebar"][data-state="expanded"]');
    const row = side.getByRole("link", { name: /Own plan/ });
    await row.waitFor();
    assert.equal(await row.getAttribute("aria-current"), "page", "the expanded project marks it");
    await side.getByRole("button", { name: "Hide the pages of plans" }).click();
    await row.waitFor({ state: "detached" });
    assert.equal(
      await side.locator(".proj-link", { hasText: "plans" }).getAttribute("data-active"),
      "true",
      "a folded project holds it",
    );
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: no account, no sidebar", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.unlisted = true;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    const hubRequests: string[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname.startsWith("/hub/")) hubRequests.push(r.url());
    });
    await page.goto(`${origin}${BASE}`);
    await page.waitForSelector(".presence.hosted");
    await page.waitForLoadState("networkidle");
    assert.deepEqual(hubRequests, [], "no sidebar request");
    assert.equal(await page.locator('[data-slot="sidebar"]').count(), 0);
    await page.keyboard.press("Control+k");
    await page.waitForTimeout(300);
    assert.equal(await page.locator("[cmdk-input]").count(), 0);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: a service that turns old mid-session takes Edit away", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.unlisted = true;
  const note = (id: string, text: string) =>
    ({
      v: 1,
      type: "note",
      id,
      seq: 0,
      author: "Bo",
      items: [{ kind: "message", text }],
      at: Date.now(),
      state: "released",
    }) satisfies NoteRow;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    await page.goto(`${origin}${BASE}`);
    await page.locator('[data-mode="edit"]').click();
    await page.locator('[data-mode="edit"][data-state="on"]').waitFor();
    svc.version = EDIT_SYNC_VERSION - 1;
    put(note("n-old", "from an old service"));
    await page.waitForSelector("text=from an old service");
    assert.equal(await page.locator('[data-mode="edit"]').count(), 0);
    // Back in Pointer: no tool is on.
    await page.locator('[data-mode="annotate"][data-state="off"]').waitFor();
  } finally {
    await ctx.close();
  }
});

for (const [name, version, shown] of [
  ["an old service (below the edit sync version) hides Edit", EDIT_SYNC_VERSION - 1, false],
  ["a service on the current sync version shows Edit", SYNC_VERSION, true],
] as const) {
  test(`hosted chrome: ${name}`, async (t) => {
    if (skipReason) return t.skip(skipReason);
    svc.version = version;
    svc.unlisted = true;
    put({
      v: 1,
      type: "note",
      id: "n-bo",
      seq: 0,
      author: "Bo",
      items: [{ kind: "message", text: "from Bo" }],
      at: Date.now(),
      state: "released",
    } satisfies NoteRow);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    try {
      const page = await ctx.newPage();
      await page.goto(`${origin}${BASE}`);
      // The rows have been applied once a note shows; the version rides on that frame.
      await page.waitForSelector("text=from Bo");
      await page.locator('[data-mode="annotate"]').waitFor();
      assert.equal(await page.locator('[data-mode="edit"]').count(), shown ? 1 : 0);
    } finally {
      await ctx.close();
    }
  });
}

test("hosted chrome: a sent edit keeps the new text on the page and shows its diff on the card", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.invites.set(ANA, "Ana");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    await page.goto(`${origin}${BASE}#i=${ANA}`);
    const frame = page.frameLocator(".frame");
    const para = frame.locator('[data-oui-id="intro"] p');
    await para.waitFor();
    await page.locator('[data-mode="edit"]').click();
    await para.click();
    await frame.locator("[contenteditable]").waitFor();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("hello, edited");
    await page.keyboard.press("Enter");
    await page.locator(".queue-list .q-item").waitFor();
    svc.holdAcks = true;
    await page.click(".composer .send");
    await mutationsReceived(1);
    // The service stores it as an annotation carrying `edit`; the row comes back to the page as it was sent.
    const [m] = svc.mutations;
    assert.equal(m.name, "addNote");
    // Unacked: the page already keeps the new text, and the card shows the diff.
    await page.waitForSelector(".msg.user .receipt:text('Sending…')");
    await frame.locator(".austere-note-outline").first().waitFor();
    assert.equal(await para.innerText(), "hello, edited");
    assert.equal(
      await page.locator(".msg.user .edit-diff ins").first().innerText(),
      "hello, edited",
    );
    svc.holdAcks = false;
    for (const s of svc.sockets) s.ws.terminate();
    await page.waitForSelector(".msg.user .receipt[title='Sent to the page owner']");
    // Synced back: the card shows old and new, and the page keeps the new text.
    assert.equal(await page.locator(".msg.user .edit-diff del").first().innerText(), "hello");
    assert.equal(
      await page.locator(".msg.user .edit-diff ins").first().innerText(),
      "hello, edited",
    );
    await frame.locator(".austere-note-outline").first().waitFor();
    assert.equal(await para.innerText(), "hello, edited");
  } finally {
    await ctx.close();
  }
});

/** A row from the service holding one annotation, as a reviewer's edit (`edit` set) or not. */
function editRow(at: number, edit: unknown): NoteRow {
  return {
    v: 1,
    type: "note",
    id: `n-edit-${at}`,
    seq: 0,
    author: "Bo",
    items: [
      {
        kind: "annotation",
        target: "intro",
        component: "TextContent",
        path: ["root", "intro"],
        excerpt: "hello",
        note: "Replace the excerpt with exactly:\nbye",
        edit,
      },
    ],
    at,
    state: "released",
  } as NoteRow;
}

test("hosted chrome: an edit sent before the current publish shows its diff and leaves the page alone", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.invites.set(ANA, "Ana");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    await page.goto(`${origin}${BASE}#i=${ANA}`);
    const frame = page.frameLocator(".frame");
    const para = frame.locator('[data-oui-id="intro"] p');
    await para.waitFor();
    // The shell was built for publishedAt 1000: this one is older.
    put(editRow(500, { new: "bye" }));
    await page.locator(".msg.user .edit-diff ins").first().waitFor();
    assert.equal(await page.locator(".msg.user .edit-diff del").first().innerText(), "hello");
    assert.equal(await page.locator(".msg.user .edit-diff ins").first().innerText(), "bye");
    await page.waitForTimeout(300);
    assert.equal(await frame.locator(".austere-note-outline").count(), 0);
    assert.equal(await para.innerText(), "hello");
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: a malformed edit stays a quote card and changes nothing on the page", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.invites.set(ANA, "Ana");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    await page.goto(`${origin}${BASE}#i=${ANA}`);
    const frame = page.frameLocator(".frame");
    const para = frame.locator('[data-oui-id="intro"] p');
    await para.waitFor();
    put(editRow(Date.now(), { new: "   " }));
    await page.locator(".msg.user").first().waitFor();
    await page.waitForTimeout(300);
    assert.equal(await page.locator(".msg.user .edit-diff").count(), 0);
    assert.match(await page.locator(".msg.user").first().innerText(), /hello/);
    assert.equal(await para.innerText(), "hello");
  } finally {
    await ctx.close();
  }
});

/** Collects CSP violations and page errors: the hosted shell allows no inline script and no eval. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on(
    "console",
    (m) =>
      m.type() === "error" && /Content Security Policy/.test(m.text()) && errors.push(m.text()),
  );
  page.on("pageerror", (err) => errors.push(String(err)));
  return errors;
}

test("hosted chrome: invite link, asset-token frame, synced rows, addNote as the invite, reconnect, revoke", async (t) => {
  if (skipReason) return t.skip(skipReason);
  put({
    v: 1,
    type: "note",
    id: "n-bo",
    seq: 0,
    author: "Bo",
    items: [{ kind: "message", text: "from Bo" }],
    at: Date.now(),
    state: "released",
  } satisfies NoteRow);
  put({
    v: 1,
    type: "note",
    id: "n-gone",
    seq: 0,
    author: "Cy",
    items: [{ kind: "message", text: "discarded note" }],
    at: Date.now(),
    state: "discarded",
  } satisfies NoteRow);
  put({
    v: 1,
    type: "reply",
    id: "r1",
    seq: 0,
    text: "Welcome, **Ana**.",
    at: Date.now(),
  } satisfies ReplyRow);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    const errors = watchErrors(page);
    await page.goto(`${origin}${BASE}?x=1#i=${ANA}`);
    await page.waitForSelector(".presence.hosted");

    // The fragment is stored for this page and taken out of the address bar.
    assert.equal(page.url(), `${origin}${BASE}?x=1`);
    assert.equal(
      await page.evaluate(
        (id) => JSON.parse(localStorage.getItem(`austere:invite:${id}`) as string),
        ID,
      ),
      ANA,
    );
    assert.deepEqual(svc.inviteHeaders, [ANA]);

    // The frame loads from the artifact prefix plus the traded asset token (its fragment names the theme: the shell says dark), and renders.
    assert.equal(
      await page.locator(".frame").getAttribute("src"),
      `${BASE}/a/${[...svc.assetTokens].at(-1)}/#austere-theme=dark`,
    );
    await page.frameLocator(".frame").locator("text=hello").waitFor();

    // Owner and local-only controls are gone; the footer is there.
    for (const sel of [
      '[data-cmd="end"]',
      '[data-cmd="copy-agent-prompt"]',
      '[data-cmd="copy-path"]',
      ".send-end",
      ".held-bar",
    ]) {
      assert.equal(await page.locator(sel).count(), 0, `${sel} hidden`);
    }
    assert.equal(await page.locator(".hosted-foot a").innerText(), "Made with austere-axi");

    // The pull from 0 brings the rows: notes and replies render, discarded notes stay hidden.
    assert.deepEqual(svc.pulls, [0]);
    await page.waitForSelector("text=from Bo");
    assert.match(await page.locator(".msg.agent .md").innerText(), /Welcome, Ana\./);
    assert.equal(await page.locator("text=discarded note").count(), 0);

    // An invited reviewer is named by the invite: no prompt, and addNote carries no name.
    assert.match(await page.locator(".composer-hint").innerText(), /Posting as Ana/);
    await page.fill(".composer textarea", "tighten the intro");
    await page.click(".composer .send");
    await mutationsReceived(1);
    await page.waitForSelector(".msg.user .receipt[title='Sent to the page owner']");
    assert.ok(await page.locator(".name-ask").isHidden());
    assert.equal(svc.mutations.length, 1);
    const [m] = svc.mutations;
    assert.equal(m.name, "addNote");
    assert.match(m.clientId, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(m.n, 1);
    assert.deepEqual(m.args, { items: [{ kind: "message", text: "tighten the intro" }] });
    assert.match(
      await page.locator(".msg.user:has-text('tighten the intro') .who").innerText(),
      /^You/,
    );

    // A dropped connection reconnects, pulls after its cursor, and re-sends the unacked note once.
    svc.holdAcks = true;
    await page.fill(".composer textarea", "and the outro");
    await page.click(".composer .send");
    await page.waitForSelector(".msg.user .receipt:text('Sending…')");
    await mutationsReceived(2);
    svc.holdAcks = false;
    const cursor = svc.seq;
    for (const s of svc.sockets) s.ws.terminate();
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".msg.user .receipt")].filter(
          (chip) => chip.getAttribute("title") === "Sent to the page owner",
        ).length === 2,
    );
    assert.equal(await page.locator(".receipt:text('Sending…')").count(), 0);
    assert.equal(svc.pulls.at(-1), cursor);
    const outro = svc.mutations.filter((x) => x.n === 2);
    assert.equal(outro.length, 2, "re-sent after the reconnect");
    assert.equal(
      svc.rows.filter(
        (r) =>
          r.type === "note" &&
          r.items.some((i) => i.kind === "message" && i.text === "and the outro"),
      ).length,
      1,
    );

    // A republish arrives live: offer a reload.
    assert.ok(await page.locator(".banner").isHidden());
    put(pageRow(2_000));
    await page.waitForSelector(".banner:not([hidden])");
    assert.match(await page.locator(".banner").innerText(), /New version, reload/);

    // Report posts to BOOT.hosted.report with the invite header.
    await page.click(".hosted-foot .report-open");
    await page.fill(".report-box textarea", "phishing page");
    await page.click(".report-box >> text=Send report");
    await page.waitForSelector(".hosted-foot .report-done");
    assert.deepEqual(svc.reports, [{ body: { reason: "phishing page" }, invite: ANA }]);

    // The invite is revoked: say so, lock the composer, and do not reconnect.
    const upgrades = svc.upgrades;
    revoke(ANA);
    await page.waitForSelector(".presence.ended");
    assert.match(await page.locator(".presence").innerText(), /Invite no longer valid/);
    assert.match(await page.locator(".banner").innerText(), /no longer valid/);
    assert.ok(await page.locator(".composer textarea").isDisabled());
    assert.ok(await page.locator(".composer .send").isDisabled());
    // The absence of a reconnect has no event to await: wait past the first backoff (1 s) in real time.
    await page.waitForTimeout(1500);
    assert.equal(svc.upgrades, upgrades, "no reconnect after a revoked invite");

    // No local-server traffic and no old hosted routes.
    assert.ok(
      !svc.requests.some((r) => /\/events|\/bye|\/s\/|\/conversation|\/send/.test(r)),
      svc.requests.join("\n"),
    );
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: the shell names no page until access is granted; the owner signs in with a single-use link", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    const errors = watchErrors(page);

    // No invite: the page stays nameless and says it is invite-only.
    await page.goto(`${origin}${BASE}`);
    await page.waitForSelector(".presence.ended");
    assert.match(await page.locator(".presence").innerText(), /Invite required/);
    assert.equal(await page.title(), "Shared page · austere");
    assert.equal(await page.locator(".title").innerText(), "Shared page");

    // The owner's link: the code is traded for the cookie and taken out of the address bar.
    const code = "c0de0123456789abcdef0123456789abcdef01234ab";
    svc.loginCode = code;
    await page.goto(`${origin}${BASE}?login=${code}`);
    await page.frameLocator(".frame").locator("text=hello").waitFor();
    assert.equal(page.url(), `${origin}${BASE}`);
    assert.equal(await page.title(), "Plan · austere");
    assert.equal(await page.locator(".title").innerText(), "Plan");
    assert.equal(svc.inviteHeaders.at(-1), "", "no invite is offered");
    assert.match(await page.locator(".composer-hint").innerText(), /Enter sends to the agent/);
    // The owner is not "a shared page" reviewer: the label and its title say the notes go to the agent.
    assert.equal(await page.locator(".presence").innerText(), "Your shared page");
    assert.match(
      (await page.locator(".presence").getAttribute("title")) ?? "",
      /straight to the agent/,
    );
    // Made public while the owner has it open, then invite-only again: the label and its title follow.
    svc.public = {};
    put(pageRow(1_000));
    await page.locator(".bar .presence", { hasText: /^Your public page$/ }).waitFor();
    assert.match(
      (await page.locator(".presence").getAttribute("title")) ?? "",
      /^Anyone can find this page and read it\. Your notes go straight to the agent\. Readers do not see them\.$/,
    );
    svc.public = null;
    put(pageRow(1_000));
    await page.locator(".bar .presence", { hasText: /^Your shared page$/ }).waitFor();
    await page.fill(".composer textarea", "owner note");
    await page.click(".composer .send");
    await mutationsReceived(1);
    await page.waitForSelector(".msg.user .receipt[title='Sent to the agent']");
    assert.equal(
      await page.locator(".receipt.held").count(),
      0,
      "the owner's own note is not held",
    );
    assert.ok(svc.rows.some((r) => r.type === "note" && r.author === "Owner"));

    // Teammates' held notes: Release sends one on, Discard drops the other, over the socket (no /release request).
    // Two held show Release all and Discard all too; one has only its own buttons.
    const held = (id: string, text: string): NoteRow => ({
      v: 1,
      type: "note",
      id,
      seq: 0,
      author: "Ana",
      items: [{ kind: "message", text }],
      at: Date.now(),
      state: "held",
    });
    put(held("n-ana1", "ana one"));
    put(held("n-ana2", "ana two"));
    await page.waitForSelector(".held-bar >> text=2 held from teammates");
    assert.equal(await page.locator(".msg.user.held button:text('Release')").count(), 2);
    const before = svc.mutations.length;
    await page.locator(".msg.user.held button:text('Release')").first().click();
    await mutationsReceived(before + 1);
    assert.deepEqual(svc.mutations.at(-1)?.name, "releaseNote");
    assert.deepEqual(svc.mutations.at(-1)?.args, { note: "n-ana1" });
    await page.waitForSelector(".held-bar", { state: "detached" });
    assert.equal(await page.locator(".msg.user.held").count(), 1);
    await page.locator(".msg.user.held button:text-is('Discard')").click();
    await mutationsReceived(before + 2);
    assert.deepEqual(svc.mutations.at(-1)?.name, "discardNote");
    assert.deepEqual(svc.mutations.at(-1)?.args, { note: "n-ana2" });
    await page.waitForSelector(".msg.user.held", { state: "detached" });
    assert.ok(
      svc.rows.some((r) => r.id === "n-ana1" && r.type === "note" && r.state === "released"),
    );
    // Release all and Discard all: one mutation per held note, over the socket too.
    const sent = (from: number) =>
      svc.mutations
        .slice(from)
        .map((m) => JSON.stringify([m.name, m.args]))
        .sort();
    put(held("n-ana3", "ana three"));
    put(held("n-ana4", "ana four"));
    await page.waitForSelector(".held-bar >> text=2 held from teammates");
    await page.click(".held-bar button:text('Release all')");
    await mutationsReceived(before + 4);
    assert.deepEqual(sent(before + 2), [
      JSON.stringify(["releaseNote", { note: "n-ana3" }]),
      JSON.stringify(["releaseNote", { note: "n-ana4" }]),
    ]);
    await page.waitForSelector(".msg.user.held", { state: "detached" });
    put(held("n-ana5", "ana five"));
    put(held("n-ana6", "ana six"));
    await page.waitForSelector(".held-bar >> text=2 held from teammates");
    await page.click(".held-bar button:text('Discard all')");
    await mutationsReceived(before + 6);
    assert.deepEqual(sent(before + 4), [
      JSON.stringify(["discardNote", { note: "n-ana5" }]),
      JSON.stringify(["discardNote", { note: "n-ana6" }]),
    ]);
    await page.waitForSelector(".msg.user.held", { state: "detached" });
    assert.ok(!svc.requests.some((r) => /\/(release|discard)$/.test(r)));

    // The same link again is refused: it was single-use.
    const again = await ctx.newPage();
    assert.equal((await again.goto(`${origin}${BASE}?login=${code}`))?.status(), 403);
    await again.close();

    // The sign-in expires: the socket is closed, and the page says how to sign in again.
    signOut();
    await page.waitForSelector(".presence.ended");
    assert.match(await page.locator(".presence").innerText(), /Signed out/);
    assert.match(await page.locator(".banner").innerText(), /publish login/);
    assert.ok(await page.locator(".composer textarea").isDisabled());
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: the owner's agents frame says none, online or offline; only the state is a live region", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    const errors = watchErrors(page);
    const code = "c0de0123456789abcdef0123456789abcdef01234cd";
    svc.loginCode = code;
    await page.goto(`${origin}${BASE}?login=${code}`);
    await page.frameLocator(".frame").locator("text=hello").waitFor();
    await page.waitForSelector(".composer-hint >> text=sends to the agent");
    // Until the service tells (an older one never does), nothing is said about machines.
    assert.equal(await page.locator(".composer-agents").count(), 0);
    const agents = (devices: { name: string; online: boolean; lastSeen: number }[]) => {
      for (const s of svc.sockets)
        if (s.owner) send(s.ws, { v: svc.version, t: "agents", devices });
    };
    const status = page.locator(".composer-agents [role=status]");
    // The composer's hint comes from /asset-token, not the socket: wait for the owner's socket too.
    for (const until = Date.now() + 10_000; ![...svc.sockets].some((s) => s.owner);) {
      assert.ok(Date.now() < until, "the owner's sync socket never connected");
      await new Promise((r) => setTimeout(r, 50));
    }

    agents([]);
    await status.waitFor();
    assert.equal(await status.getAttribute("data-agents"), "none");
    assert.match(await status.innerText(), /No machine takes this page's notes on its own/);

    agents([
      { name: "laptop", online: true, lastSeen: Date.now() },
      { name: "desk", online: false, lastSeen: Date.now() - 3_600_000 },
    ]);
    await page.waitForSelector('.composer-agents [data-agents="online"]');
    assert.equal(await status.innerText(), "Agent on laptop: notes you send reach it now.");
    // The dot shows (it has a size and a colour of its own).
    const dot = await page.locator(".composer-dot").boundingBox();
    assert.ok(dot && dot.width >= 6 && dot.height >= 6, `dot ${JSON.stringify(dot)}`);
    assert.equal(await page.locator(".composer-seen").count(), 0);

    agents([{ name: "laptop", online: false, lastSeen: Date.now() - 5 * 60_000 }]);
    await page.waitForSelector('.composer-agents [data-agents="offline"]');
    // The live region holds the state only: the relative time beside it changes every minute.
    assert.equal(await status.innerText(), "laptop is offline: notes wait until it comes back.");
    assert.equal(await page.locator(".composer-dot").count(), 0);
    const seen = page.locator(".composer-seen");
    assert.match(await seen.innerText(), /^Last seen 5 min ago$/);
    assert.equal(await page.locator(".composer-agents [role=status] .composer-seen").count(), 0);
    assert.ok(await seen.locator("time[datetime]").count());
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: the ⋯ menu downloads a standalone copy; sharing follows the page's unlisted flag", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    acceptDownloads: true,
  });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  try {
    const page = await ctx.newPage();
    const errors = watchErrors(page);
    await page.goto(`${origin}${BASE}#i=${ANA}`);
    await page.frameLocator(".frame").locator("text=hello").waitFor();

    // Invite-only: each link names one reviewer, so no page link to pass on; the menu says how the owner shares.
    await page.click(".menu-btn");
    await page.waitForSelector("[data-share-note]");
    assert.ok(
      await page.locator('[data-cmd="copy-link"]').isHidden(),
      "no page link on an invite-only page",
    );
    assert.match(
      await page.locator("[data-share-note]").innerText(),
      /publish <file> --invite "Name"/,
    );

    // While the copy is built the menu stays open and says so; it closes once the file is saved.
    const { promise: slow, resolve: release } = Promise.withResolvers<void>();
    await page.route("**/rt/austere.js", async (route) => {
      await slow;
      await route.continue();
    });
    const downloading = page.waitForEvent("download");
    await page.click('[data-cmd="export"]');
    await page.waitForSelector(
      '[role="menu"] [data-cmd="export"][data-disabled]:text("Preparing download…")',
    );
    release();
    const download = await downloading;
    await page.waitForSelector('[role="menu"]', { state: "detached" });
    await page.unroute("**/rt/austere.js");
    await page.click(".menu-btn");
    assert.equal(await page.locator('[data-cmd="export"]').innerText(), "Download standalone HTML");
    await page.keyboard.press("Escape");
    assert.equal(download.suggestedFilename(), "Plan.html");
    const html = fs.readFileSync(await download.path(), "utf8");
    assert.doesNotMatch(html, /<script\b[^>]*\bsrc=/, "no script left to fetch");
    const packed = packedScripts(html);
    assert.deepEqual(
      packed.map((x) => x.name),
      ["/rt/austere.js"],
    );
    assert.equal(
      packed[0].code,
      fs.readFileSync("dist/austere.js", "utf8"),
      "unpacks to the runtime as served",
    );
    assert.match(html, /intro = TextContent\("hello"\)/, "the program is kept");
    assert.ok(hasInlineRuntime(html), "check sees an exported copy");
    assert.equal(await page.locator(".banner").isHidden(), true);

    // The copy opens on its own: the loader unpacks the runtime and it renders, with no request.
    const offline = await ctx.newPage();
    const requests: string[] = [];
    offline.on("request", (r) => r.url().startsWith("http") && requests.push(r.url()));
    await offline.setContent(html);
    await offline.waitForSelector("text=hello");
    assert.deepEqual(requests, []);

    // Unlisted, opened with an invite: the plain URL lets anyone in, so the invited reviewer may share it too.
    svc.unlisted = true;
    put(pageRow(1_000));
    await page.goto(`${origin}${BASE}#i=${ANA}`);
    await page.click(".menu-btn");
    await page.waitForSelector('[data-cmd="copy-link"]');
    assert.match(
      await page.locator(".composer-hint").innerText(),
      /Posting as Ana/,
      "still the invite's reviewer",
    );
    assert.ok(
      await page.locator("[data-share-note]").isHidden(),
      "no owner-only note on an unlisted page",
    );
    await page.click('[data-cmd="copy-link"]');
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      `${origin}${BASE}`,
      "no invite token in the copied link",
    );

    // Unlisted, without an invite: the same page link.
    await page.evaluate((id) => localStorage.removeItem(`austere:invite:${id}`), ID);
    await page.goto(`${origin}${BASE}`);
    await page.click(".menu-btn");
    await page.waitForSelector('[data-cmd="copy-link"]');
    assert.ok(await page.locator("[data-share-note]").isHidden());
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await page.click('[data-cmd="copy-link"]');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), `${origin}${BASE}`);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: with localStorage writes failing, the link's invite is still used", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
      if (this === window.localStorage) throw new DOMException("quota", "QuotaExceededError");
      return setItem.call(this, key, value);
    };
  });
  try {
    const page = await ctx.newPage();
    const errors = watchErrors(page);
    await page.goto(`${origin}${BASE}#i=${ANA}`);
    await page.waitForSelector("text=Posting as Ana");
    assert.equal(page.url(), `${origin}${BASE}`, "the fragment is still stripped");
    assert.deepEqual(svc.inviteHeaders, [ANA]);
    await page.frameLocator(".frame").locator("text=hello").waitFor();
    assert.equal(await page.locator(".presence.ended").count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: with sessionStorage writes failing, each note gets its own n and both are saved", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  // Quota exceeded or blocked storage: every sessionStorage write throws; localStorage still works.
  await ctx.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
      if (this === window.sessionStorage) throw new DOMException("quota", "QuotaExceededError");
      return setItem.call(this, key, value);
    };
  });
  try {
    const page = await ctx.newPage();
    const errors = watchErrors(page);
    await page.goto(`${origin}${BASE}#i=${ANA}`);
    await page.waitForSelector(".presence.hosted");
    await page.waitForSelector("text=Posting as Ana");
    // Unacked and unsaved: the composer says a reload would lose it, until the ack comes.
    svc.holdAcks = true;
    await page.fill(".composer textarea", "held note");
    await page.click(".composer .send");
    await mutationsReceived(1);
    await page.waitForSelector("text=could not keep a copy of your note");
    svc.holdAcks = false;
    for (const s of svc.sockets) s.ws.terminate(); // the reconnect re-sends it, and it is acked
    await page.waitForFunction(
      () => !document.body.innerText.includes("could not keep a copy"),
      null,
      { timeout: 8000 },
    );
    svc.mutations.length = 0;
    for (const [i, text] of ["first note", "second note"].entries()) {
      await page.fill(".composer textarea", text);
      await page.click(".composer .send");
      await mutationsReceived(i + 1);
    }
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".msg.user .receipt")].filter(
          (chip) => chip.getAttribute("title") === "Sent to the page owner",
        ).length === 3,
    );
    assert.equal(
      await page.locator(".receipt:text('Sending…')").count(),
      0,
      "both left the outbox",
    );
    assert.deepEqual(
      svc.mutations.map((m) => m.n),
      [2, 3],
    );
    const saved = svc.rows
      .filter((r): r is NoteRow => r.type === "note")
      .map((r) => r.items.map((x) => (x.kind === "message" ? x.text : "")).join());
    assert.deepEqual(saved, ["held note", "first note", "second note"]);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: a held note survives a reload under its key; a duplicated tab numbers its own notes", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    const errors = watchErrors(page);
    await page.goto(`${origin}${BASE}#i=${ANA}`);
    await page.waitForSelector("text=Posting as Ana");
    svc.holdAcks = true; // offline in effect: the note stays in the outbox
    await page.fill(".composer textarea", "before reload");
    await page.click(".composer .send");
    await mutationsReceived(1);
    const [held] = svc.mutations;
    svc.holdAcks = false;

    await page.reload();
    await page.waitForSelector("text=Posting as Ana");
    // Re-sent under its original key after the reload, applied once, and out of the outbox.
    await page.waitForFunction(
      () =>
        document.querySelectorAll(".msg.user .receipt").length === 1 &&
        document.querySelector(".msg.user .receipt")?.getAttribute("title") ===
          "Sent to the page owner",
    );
    assert.equal(
      svc.mutations.filter((m) => m.clientId === held.clientId && m.n === held.n).length,
      2,
      "first send, then the re-send after the reload",
    );

    // A duplicated tab starts with a copy of this tab's sessionStorage.
    const copied: Record<string, string> = await page.evaluate(() =>
      Object.fromEntries(Object.entries(sessionStorage)),
    );
    const twin = await ctx.newPage();
    await twin.addInitScript((entries: Record<string, string>) => {
      if (window === window.top)
        for (const [k, v] of Object.entries(entries)) sessionStorage.setItem(k, v);
    }, copied);
    await twin.goto(`${origin}${BASE}`);
    await twin.waitForSelector("text=Posting as Ana");
    for (const [p, text] of [
      [page, "from the first tab"],
      [twin, "from the copy"],
    ] as const) {
      const sent = svc.mutations.length;
      await p.fill(".composer textarea", text);
      await p.click(".composer .send");
      await mutationsReceived(sent + 1);
    }
    const [a, b] = svc.mutations.slice(-2);
    assert.notDeepEqual([a.clientId, a.n], [b.clientId, b.n], "two notes, two keys");
    assert.notEqual(b.clientId, held.clientId);
    await twin.waitForFunction(() =>
      [...document.querySelectorAll(".msg.user .receipt")].some(
        (chip) => chip.getAttribute("title") === "Sent to the page owner",
      ),
    );
    const saved = svc.rows
      .filter((r): r is NoteRow => r.type === "note")
      .map((r) => r.items.map((x) => (x.kind === "message" ? x.text : "")).join());
    assert.deepEqual(saved, ["before reload", "from the first tab", "from the copy"]);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: a held note is never sent under another invite opened in the same tab", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.invites.set(BO, "Bo");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    await page.goto(`${origin}${BASE}#i=${ANA}`);
    await page.waitForSelector("text=Posting as Ana");
    svc.holdAcks = true; // offline in effect: Ana's note stays in the outbox
    await page.fill(".composer textarea", "Ana's note");
    await page.click(".composer .send");
    await mutationsReceived(1);
    svc.holdAcks = false;

    // Bo's link in the same tab (a full load): the outbox carries over in sessionStorage, but not to Bo.
    await page.goto("about:blank");
    await page.goto(`${origin}${BASE}#i=${BO}`);
    await page.waitForSelector("text=Posting as Bo");
    await page.waitForFunction(() =>
      document.querySelector(".presence")?.className.includes("hosted"),
    );
    const sent = svc.mutations.length;
    await page.fill(".composer textarea", "Bo's note");
    await page.click(".composer .send");
    await mutationsReceived(sent + 1);
    await page.waitForSelector(".msg.user .receipt[title='Sent to the page owner']");
    assert.equal(
      await page.locator("text=Ana's note").count(),
      0,
      "Ana's pending note is not shown as Bo's",
    );
    const authors = svc.rows
      .filter((r): r is NoteRow => r.type === "note")
      .map((r) => [r.author, r.items.map((x) => (x.kind === "message" ? x.text : "")).join()]);
    assert.deepEqual(authors, [["Bo", "Bo's note"]], "nothing of Ana's went out on Bo's socket");

    // Back as Ana by opening her link in the open page (only the fragment changes): her note goes out, under her invite.
    await page.evaluate((hash) => (location.hash = hash), `i=${ANA}`);
    await page.waitForSelector("text=Posting as Ana");
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".msg.user")].some(
        (m) =>
          m.textContent?.includes("Ana's note") &&
          m.querySelector(".receipt")?.getAttribute("title") === "Sent to the page owner",
      ),
    );
    const all = svc.rows
      .filter((r): r is NoteRow => r.type === "note")
      .map((r) => [r.author, r.items.map((x) => (x.kind === "message" ? x.text : "")).join()]);
    assert.deepEqual(all, [
      ["Bo", "Bo's note"],
      ["Ana", "Ana's note"],
    ]);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: a rate-limited note stays queued and goes again by itself after Retry-After", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    await page.goto(`${origin}${BASE}#i=${ANA}`);
    await page.waitForSelector("text=Posting as Ana");
    svc.rateLimit = 1;
    await page.fill(".composer textarea", "patience");
    await page.click(".composer .send");
    await page.waitForSelector("text=sending again in 1 s");
    assert.equal(await page.locator(".receipt:text('Sending…')").count(), 1, "still in the outbox");
    // The retry after Retry-After (1 s) uses the same key; no resend from the reviewer.
    await page.waitForSelector(".msg.user .receipt[title='Sent to the page owner']");
    const keys = svc.mutations.map((m) => `${m.clientId}:${m.n}`);
    assert.equal(keys.length, 2);
    assert.equal(keys[0], keys[1], "the same mutation, re-sent");
    assert.equal(svc.rows.filter((r) => r.type === "note").length, 1);
    assert.equal(
      await page.locator(".composer textarea").inputValue(),
      "",
      "nothing went back to the composer",
    );
    // The row can arrive before its ack, which is what clears the notice: wait for it, bounded.
    await page.locator(".composer-error").waitFor({ state: "hidden", timeout: 5000 });
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: a Send over the items limit goes as several notes, each once; a note too long alone stays, named", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  // 30 notes of about 1.8 KB (some 53 KB in all: two batches), then one note far over the limit on its own.
  const queue = [
    ...Array.from({ length: 30 }, (_, i) => ({
      kind: "annotation",
      qid: `q${i}`,
      target: "intro",
      excerpt: "p".repeat(200),
      note: `n${i} ${"x".repeat(1500)}`,
    })),
    { kind: "annotation", qid: "q-huge", target: "intro", note: `huge ${"y".repeat(40_000)}` },
  ];
  await ctx.addInitScript(
    ({ key, value }: { key: string; value: string }) => {
      if (window === top && !sessionStorage.getItem("seeded")) {
        sessionStorage.setItem("seeded", "1");
        localStorage.setItem(key, value);
      }
    },
    { key: `austere:queue:${ID}`, value: JSON.stringify(queue) },
  );
  try {
    const page = await ctx.newPage();
    await page.goto(`${origin}${BASE}#i=${ANA}`);
    await page.waitForSelector("text=Posting as Ana");
    // The first batch is refused once (rate_limited) and goes again by itself; the second is applied straight away.
    svc.rateLimit = 1;
    await page.click(".composer .send");
    await page.waitForSelector(".composer-error:has-text('too long to send')");
    assert.match(
      await page.locator(".composer-error").innerText(),
      new RegExp(
        `^Note 31 \\("huge y+…"\\) is too long to send: \\d+ bytes, the limit is ${LIMITS.noteItemsBytes}\\. Shorten it; the other notes were sent\\.`,
      ),
    );
    await page.waitForFunction(
      () =>
        document.querySelectorAll(".msg.user .receipt[title='Sent to the page owner']").length ===
        2,
      undefined,
      { timeout: 10_000 },
    );
    const keys = new Set(svc.mutations.map((m) => `${m.clientId}:${m.n}`));
    assert.equal(keys.size, 2, "two batches, each under its own key");
    assert.equal(svc.mutations.length, 3, "the refused batch went once more, under its key");
    const notes = svc.rows.filter((r): r is NoteRow => r.type === "note");
    assert.equal(notes.length, 2, "each batch is one note, applied once");
    // The refused batch was applied after the other: each keeps its own notes in queue order.
    const order = (n: NoteRow) =>
      n.items.map((i) => Number(i.kind === "annotation" ? i.note?.match(/^n(\d+)/)?.[1] : NaN));
    const [first, second] = notes.map(order).sort((a, b) => a[0] - b[0]);
    assert.deepEqual(
      [...first, ...second],
      Array.from({ length: 30 }, (_, i) => i),
      "every note once, in queue order",
    );
    const items = notes.flatMap((n) => n.items);
    for (const n of notes)
      assert.ok(new TextEncoder().encode(JSON.stringify(n.items)).length <= LIMITS.noteItemsBytes);
    for (const i of items)
      assert.equal(i.kind === "annotation" && i.excerpt, "p".repeat(200), "sent whole");
    // The note too long to send stays in the queue, and only it.
    const kept = await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) as string) as { qid: string }[],
      `austere:queue:${ID}`,
    );
    assert.deepEqual(
      kept.map((q) => q.qid),
      ["q-huge"],
    );
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: a service below sync v6 gets a Send packed to its 4 KB limit", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.version = NOTE_ITEMS_SYNC_VERSION - 1;
  put({
    v: 1,
    type: "note",
    id: "n-bo",
    seq: 0,
    author: "Bo",
    items: [{ kind: "message", text: "from Bo" }],
    at: Date.now(),
    state: "released",
  } satisfies NoteRow);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  // Five notes of about 1.5 KB: one mutation for a v6 service, three of at most 4096 bytes for this one.
  const queue = Array.from({ length: 5 }, (_, i) => ({
    kind: "annotation",
    qid: `q${i}`,
    target: "intro",
    note: `n${i} ${"x".repeat(1500)}`,
  }));
  await ctx.addInitScript(
    ({ key, value }: { key: string; value: string }) => {
      if (window === top && !sessionStorage.getItem("seeded")) {
        sessionStorage.setItem("seeded", "1");
        localStorage.setItem(key, value);
      }
    },
    { key: `austere:queue:${ID}`, value: JSON.stringify(queue) },
  );
  try {
    const page = await ctx.newPage();
    await page.goto(`${origin}${BASE}#i=${ANA}`);
    await page.waitForSelector("text=from Bo"); // the service's first frame, which says its version
    await page.click(".composer .send");
    await mutationsReceived(3);
    await page.waitForFunction(
      () =>
        document.querySelectorAll(".msg.user .receipt[title='Sent to the page owner']").length ===
        3,
    );
    assert.equal(svc.mutations.length, 3);
    for (const m of svc.mutations) {
      assert.equal(m.name, "addNote");
      const items = m.name === "addNote" ? m.args.items : [];
      assert.ok(new TextEncoder().encode(JSON.stringify(items)).length <= 4096);
    }
    assert.equal(await page.locator(".composer-error").count(), 0);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: a reconnect during Retry-After does not send the note early, and it goes once when due", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    await page.goto(`${origin}${BASE}#i=${ANA}`);
    await page.waitForSelector("text=Posting as Ana");
    svc.rateLimit = 1;
    svc.retryAfter = 3;
    await page.fill(".composer textarea", "wait for it");
    await page.click(".composer .send");
    await page.waitForSelector("text=sending again in 3 s");
    const refusedAt = svc.mutationTimes[0];
    const upgrades = svc.upgrades;
    for (const s of svc.sockets) s.ws.terminate(); // reconnects after ~1 s, inside the wait
    await page.waitForSelector(".msg.user .receipt[title='Sent to the page owner']", {
      timeout: 10_000,
    });
    assert.ok(svc.upgrades > upgrades, "it reconnected during the wait");
    assert.equal(svc.mutations.length, 2, "one refused send, then exactly one re-send");
    assert.ok(
      svc.mutationTimes[1] - refusedAt >= 2900,
      `re-sent ${svc.mutationTimes[1] - refusedAt} ms after the refusal, not before Retry-After`,
    );
    assert.equal(svc.rows.filter((r) => r.type === "note").length, 1);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: the unsaved-copy warning stays while a note waits out Retry-After", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
      if (this === window.sessionStorage) throw new DOMException("quota", "QuotaExceededError");
      return setItem.call(this, key, value);
    };
  });
  try {
    const page = await ctx.newPage();
    await page.goto(`${origin}${BASE}#i=${ANA}`);
    await page.waitForSelector("text=Posting as Ana");
    svc.rateLimit = 1;
    svc.retryAfter = 2;
    await page.fill(".composer textarea", "fragile");
    await page.click(".composer .send");
    await page.waitForSelector("text=sending again in 2 s");
    const notice = await page.locator(".composer-error").innerText();
    assert.match(notice, /could not keep a copy of your note/, notice);
    await page.waitForSelector(".msg.user .receipt[title='Sent to the page owner']");
    // The row can arrive before its ack, which is what clears the notices: wait for it, bounded.
    await page.locator(".composer-error").waitFor({ state: "hidden", timeout: 5000 });
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: a stalled asset-token check does not hold up the reconnect", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    await page.goto(`${origin}${BASE}#i=${ANA}`);
    await page.waitForSelector("text=Posting as Ana");
    // Handshakes fail and the check behind them never answers.
    svc.refuseUpgrades = true;
    svc.stallAssetToken = true;
    const before = svc.upgrades;
    for (const s of svc.sockets) s.ws.terminate();
    // Real time: the 5 s check timeout runs in the page, which the test cannot fast-forward.
    const deadline = Date.now() + 12_000;
    while (svc.upgrades < before + 2 && Date.now() < deadline) await page.waitForTimeout(250);
    assert.ok(
      svc.upgrades >= before + 2,
      `retried past the stalled check (${svc.upgrades - before} attempts)`,
    );
  } finally {
    svc.refuseUpgrades = false;
    svc.stallAssetToken = false;
    await ctx.close();
  }
});

test("hosted chrome: invite-only without an invite, then unlisted with the name prompt, then removed", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    const errors = watchErrors(page);

    // Invite-only and no invite: the asset-token trade is refused, no socket is tried.
    await page.goto(`${origin}${BASE}`);
    await page.waitForSelector(".presence.ended");
    assert.match(await page.locator(".presence").innerText(), /Invite required/);
    assert.deepEqual(svc.inviteHeaders, [""]);
    assert.equal(svc.upgrades, 0);

    // Unlisted: anyone with the URL gets in, and names themself once before the first note.
    svc.unlisted = true;
    put(pageRow(1_000));
    await page.reload();
    await page.waitForSelector(".presence.hosted");
    await page.frameLocator(".frame").locator("text=hello").waitFor();
    await page.fill(".composer textarea", "tighten the intro");
    await page.click(".composer .send");
    await page.waitForSelector(".name-ask:not([hidden])");
    assert.equal(svc.mutations.length, 0, "nothing sent before a name is given");
    await page.fill(".name-ask input", "  Cy  ");
    await page.press(".name-ask input", "Enter");
    await page.waitForSelector(".msg.user >> text=tighten the intro");
    // The page shows the note before the service has it.
    for (let n = 0; n < 60 && !svc.mutations.length; n++) await page.waitForTimeout(50);
    assert.deepEqual(
      svc.mutations.map((x) => x.args),
      [{ items: [{ kind: "message", text: "tighten the intro" }], name: "Cy" }],
    );
    assert.equal(
      await page.evaluate(() => JSON.parse(localStorage.getItem("austere:name") as string)),
      "Cy",
    );
    assert.match(await page.locator(".composer-hint").innerText(), /Posting as Cy/);
    assert.ok(await page.locator(".name-ask").isHidden());

    // The page is deleted: its row comes with deleted: true, then close 1000. No reconnect.
    const upgrades = svc.upgrades;
    put(pageRow(1_000, true));
    for (const s of svc.sockets) s.ws.close(1000);
    await page.waitForSelector(".presence.ended");
    assert.match(await page.locator(".presence").innerText(), /Page removed/);
    assert.ok(await page.locator(".composer .send").isDisabled());
    await page.waitForTimeout(1500); // past the first reconnect backoff, as above
    assert.equal(svc.upgrades, upgrades);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: a public page keeps its text in the document and its title, names its author, and says who a note is from and who sees it first", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.unlisted = true;
  svc.public = { byline: "Ana Lopez" };
  svc.canWrite = true;
  svc.reader = "Cy";
  put(pageRow(1_000));
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    const errors = watchErrors(page);
    // The tab's title is the page's before the service has answered anything.
    svc.stallAssetToken = true;
    await page.goto(`${origin}/read/${ID}`);
    await page.waitForSelector(".app");
    assert.equal(await page.title(), "Plan");
    svc.stallAssetToken = false;
    await page.reload();
    await page.frameLocator(".frame").locator("text=hello").waitFor();
    assert.equal(await page.title(), "Plan · austere");
    assert.equal(await page.locator(".byline").innerText(), "by Ana Lopez");
    // The header says the page is public, not shared, and its title what that means for a note.
    await page.waitForSelector(".bar .presence.hosted");
    assert.equal(await page.locator(".bar .presence").innerText(), "Public page");
    assert.equal(
      await page.locator(".bar .presence").getAttribute("title"),
      "Anyone can find this page and read it. Notes go to the author first.",
    );

    const text = page.locator("body > article#page-text");
    assert.match((await text.textContent()) ?? "", /Words for search engines/);
    assert.equal(await text.getAttribute("aria-hidden"), "true");
    // Out of sight, out of the layout, and not a match for find-in-page.
    const seen = await page.evaluate(() => {
      const el = document.getElementById("page-text")!;
      const root = document.documentElement;
      return {
        clip: getComputedStyle(el).clipPath,
        position: getComputedStyle(el).position,
        scrolls: root.scrollHeight > root.clientHeight || root.scrollWidth > root.clientWidth,
        found: (window as Window & { find?: (text: string) => boolean }).find?.("search engines"),
      };
    });
    assert.deepEqual(seen, {
      clip: "inset(50%)",
      position: "fixed",
      scrolls: false,
      found: false,
    });
    await page.locator("#page-text a").evaluate((a) => a.focus());
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest("#page-text")), false);

    // Signed in: the note carries the account's name, and goes to the author first. No name is asked.
    assert.match(
      await page.locator(".composer").innerText(),
      /You write as Cy\. The author sees your note first\./,
    );
    await page.fill(".composer textarea", "one typo");
    await page.click(".composer .send");
    await page.waitForSelector(".msg.user >> text=one typo");
    assert.deepEqual(
      svc.mutations.map((m) => m.args),
      [{ items: [{ kind: "message", text: "one typo" }] }],
    );

    // Invite-only now, and the socket closes before the new page row: a locked note box says nothing about who sees a note.
    for (const { ws } of svc.sockets) {
      const message = "this page is no longer unlisted";
      send(ws, { v: SYNC_VERSION, t: "error", code: "forbidden", message });
      ws.close(1008, "forbidden");
    }
    await page.waitForSelector(".presence.ended");
    assert.match(await page.locator(".presence").innerText(), /Invite required/);
    assert.equal(await page.locator(".composer-public").count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    svc.stallAssetToken = false;
    await ctx.close();
  }
});

test("hosted chrome: a tab at /p/<id> follows the page as it becomes public and stops being public", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.unlisted = true;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    const errors = watchErrors(page);
    await page.goto(`${origin}${BASE}`);
    await page.waitForSelector(".presence.hosted");
    // The header's badge and its title. Asking who the reader is now reconnects the socket: it says Reconnecting…
    // meanwhile, with no title.
    const says = (label: string, title: string) =>
      page
        .locator(`.bar .presence[title^="${title}"]`, { hasText: new RegExp(`^${label}$`) })
        .waitFor();
    await says("Shared page", "Notes go to the page owner.");
    const line = page.locator(".composer-public");
    assert.equal(await line.count(), 0);

    svc.public = {};
    svc.canWrite = true;
    svc.reader = "Cy";
    // The service fails when first asked who the reader is now: the tab asks again.
    svc.failAssetToken = 1;
    put(pageRow(1_000));
    await line.getByText("You write as Cy. The author sees your note first.").waitFor();
    await says("Public page", "Anyone can find this page and read it.");
    // The same for a tab opened there now: its boot does not say public, the page's row does.
    await page.reload();
    await line.getByText("You write as Cy. The author sees your note first.").waitFor();
    await says("Public page", "Anyone can find this page and read it.");

    svc.public = null;
    svc.reader = null;
    put(pageRow(1_000));
    await line.waitFor({ state: "detached" });
    await says("Shared page", "Notes go to the page owner.");
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: the page's buttons follow as a reader gets or loses the right to write, and what they were typing is kept", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.unlisted = true;
  svc.public = {};
  svc.canWrite = false;
  svc.signIn = `/auth/login?return_to=${encodeURIComponent(`/read/${ID}`)}`;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    const errors = watchErrors(page);
    await page.goto(`${origin}/read/${ID}`);
    const frame = page.frameLocator(".frame");
    const signIn = page.getByRole("link", { name: "Sign in to write a note" });
    const queue = page.locator(".queue-list .q-item");
    const becomes = (open: boolean) => {
      svc.public = open ? {} : null;
      svc.canWrite = !open;
      put(pageRow(1_000));
    };
    await signIn.waitFor();

    becomes(false);
    await page.waitForSelector(".composer textarea");
    await frame.getByRole("button", { name: "Ask" }).click();
    await frame.getByText("Queued for the agent").waitFor();
    assert.equal(await queue.count(), 1);

    // Public again while a note is half written on the page: it waits for the reader to sign in.
    await page.locator('[data-mode="annotate"]').click();
    await frame.locator('[data-oui-id="intro"] p').click();
    await frame.locator(".austere-pop textarea").fill("half a note");
    becomes(true);
    await signIn.waitFor();
    await queue.getByText("half a note").waitFor();
    await frame.getByRole("button", { name: "Ask" }).click();
    await frame.getByText("Nothing was sent: this page is read-only for you").waitFor();
    assert.equal(await queue.count(), 2);

    // The same for a text being changed.
    becomes(false);
    await page.locator('[data-mode="edit"]').click();
    await frame.locator('[data-oui-id="intro"] p').click();
    await frame.locator("[contenteditable]").waitFor();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("hello, edited");
    becomes(true);
    await signIn.waitFor();
    await queue.getByText("hello, edited").waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: a page that was taken down says so", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.unlisted = true;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    await page.goto(`${origin}${BASE}`);
    await page.waitForSelector(".presence.hosted");
    for (const { ws } of svc.sockets) {
      const message = "this page was taken down";
      send(ws, { v: SYNC_VERSION, t: "error", code: "forbidden", message });
      ws.close(1008, "forbidden");
    }
    await page.getByText("This page was taken down.").waitFor();
    assert.match(await page.locator(".presence").innerText(), /Page removed/);

    // Taken down while the tab had no connection: it hears it when it connects again.
    await page.reload();
    await page.waitForSelector(".presence.hosted");
    svc.takenDown = true;
    for (const { ws } of svc.sockets) ws.terminate();
    await page.getByText("This page was taken down.").waitFor();
    assert.match(await page.locator(".presence").innerText(), /Page removed/);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: a public page's reader who is not signed in reads it and its released notes, and writes nothing", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.unlisted = true;
  svc.public = { byline: "Ana Lopez de la Vega and the platform team" };
  svc.canWrite = false;
  svc.signIn = `/auth/login?return_to=${encodeURIComponent(`/read/${ID}`)}`;
  put({
    v: 1,
    type: "note",
    id: "n-bo",
    seq: 0,
    author: "Bo",
    items: [{ kind: "message", text: "from Bo" }],
    at: Date.now(),
    state: "released",
  } satisfies NoteRow);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    // A mode kept from another page (the frame has no storage).
    await ctx.addInitScript(() => {
      if (window === top) localStorage.setItem("austere:mode", '"edit"');
    });
    const page = await ctx.newPage();
    const errors = watchErrors(page);
    await page.goto(`${origin}/read/${ID}`);
    await page.waitForSelector("text=from Bo");
    const link = page.getByRole("link", { name: "Sign in to write a note" });
    assert.equal(await link.getAttribute("href"), svc.signIn);
    assert.equal(await page.locator(".composer, .name-ask, .modebar").count(), 0);

    const frame = page.frameLocator(".frame");
    const para = frame.locator('[data-oui-id="intro"] p');
    const opensNothing = async (how: string) => {
      await para.click();
      await page.waitForTimeout(200);
      assert.equal(await frame.locator(".austere-pop:visible").count(), 0, how);
      assert.equal(await frame.locator("[contenteditable]").count(), 0, how);
    };
    await opensNothing("a click");
    // The mode's key, pressed in the frame and then beside it.
    await page.keyboard.press("Control+i");
    await opensNothing("Ctrl+I in the page");
    await page.locator("h1.title").click();
    await page.keyboard.press("Control+i");
    await opensNothing("Ctrl+I beside the page");
    // A button of the page sends nothing, and says so.
    await frame.getByRole("button", { name: "Ask" }).click();
    await frame.getByText("Nothing was sent: this page is read-only for you").waitFor();
    assert.equal(await page.locator(".queue-list .q-item").count(), 0);

    await page.setViewportSize({ width: 390, height: 800 });
    // On a phone the name goes under the title, on a line of its own: both whole at 390.
    const cut = (sel: string) =>
      page.locator(sel).evaluate((el) => el.scrollWidth > el.clientWidth);
    assert.deepEqual([await cut("h1.title"), await cut(".byline")], [false, false]);
    const [h1, by] = await Promise.all([
      page.locator("h1.title").boundingBox(),
      page.locator(".byline").boundingBox(),
    ]);
    assert.ok(
      h1 && by && by.y >= h1.y + h1.height - 1 && Math.abs(by.x - h1.x) < 1,
      JSON.stringify({ h1, by }),
    );
    await opensNothing("a tap on a phone");
    // The bar has no room for the badge: the panel toggle and the sheet's first line say the page is public.
    assert.equal(
      await page.locator(".panel-toggle").getAttribute("aria-description"),
      "Public page",
    );
    await page.click(".panel-toggle");
    const sheet = page.locator("#notes-sheet");
    await sheet.getByText("from Bo").waitFor();
    assert.equal(await sheet.locator(".sheet-status .presence").innerText(), "Public page");
    assert.equal(await sheet.locator(".composer, .seg").count(), 0);
    const size = await sheet.getByRole("link", { name: "Sign in to write a note" }).boundingBox();
    assert.ok(size && size.height >= 44, `a touch target: ${size?.height}`);
    assert.equal(svc.mutations.length, 0);

    // A service without accounts has no way to sign in.
    svc.signIn = null;
    await page.reload();
    await sheet.getByText("This page is read-only.").waitFor();
    assert.equal(await page.getByText("Sign in to write a note").count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: a reader who signs in from another tab writes after Reload page", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.unlisted = true;
  svc.public = {};
  svc.canWrite = false;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    const errors = watchErrors(page);
    await page.goto(`${origin}/read/${ID}`);
    await page.waitForSelector("text=No notes yet");
    const reloadPage = async () => {
      const traded = page.waitForResponse(`**${BASE}/asset-token`);
      await page.click(".menu-btn");
      await page.getByRole("menuitem", { name: "Reload page" }).click();
      await traded;
    };
    await reloadPage();

    svc.canWrite = true;
    svc.reader = "Cy";
    // Their own held note from an earlier visit, which the service keeps from everyone else.
    svc.rows.push({
      v: 1,
      type: "note",
      id: "n-cy",
      seq: svc.seq,
      author: "Cy",
      items: [{ kind: "message", text: "from last week" }],
      at: Date.now() - 1000,
      state: "held",
    });
    await reloadPage();
    await page.fill(".composer textarea", "one typo");
    await page.click(".composer .send");
    const sent = page.locator(".msg.user", { has: page.locator('.receipt:text-is("Sent")') });
    await sent.getByText("one typo").waitFor();
    await sent.getByText("from last week").waitFor();
    assert.equal(await page.locator(".composer-error").count(), 0);
    // Once for each reader: the first Reload page kept the connection.
    assert.equal(svc.upgrades, 2);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: a public page on a service that does not say who can write takes notes", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.unlisted = true;
  svc.public = {};
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    await page.goto(`${origin}/read/${ID}`);
    await page.waitForSelector(".composer textarea");
    await page.locator('[data-mode="annotate"]').click();
    await page.locator('[data-mode="annotate"][data-state="on"]').waitFor();
    await page.frameLocator(".frame").locator('[data-oui-id="intro"] p').click();
    await page.frameLocator(".frame").locator(".austere-pop textarea").waitFor();
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: an invite kept from before the page was public works again when it is invite-only", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.unlisted = true;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    svc.public = {};
    svc.canWrite = false;
    svc.invites.delete(ANA);
    await page.goto(`${origin}/read/${ID}#i=${ANA}`);
    await page.waitForSelector("text=This page is read-only.");
    svc.public = null;
    svc.unlisted = false;
    svc.canWrite = true;
    svc.invites.set(ANA, "Ana");
    await page.goto(`${origin}${BASE}`);
    await page.waitForSelector(".composer textarea");
    assert.equal(svc.inviteHeaders.at(-1), ANA);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: a note refused because the session ended is kept, and the reader can sign in", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.unlisted = true;
  svc.public = {};
  svc.canWrite = true;
  svc.reader = "Cy";
  svc.signIn = `/auth/login?return_to=${encodeURIComponent(`/read/${ID}`)}`;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    const errors = watchErrors(page);
    await page.goto(`${origin}/read/${ID}`);
    const frame = page.frameLocator(".frame");
    const para = frame.locator('[data-oui-id="intro"] p');
    await para.waitFor();
    await page.locator('[data-mode="edit"]').click();
    await para.click();
    await frame.locator("[contenteditable]").waitFor();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("hello, edited");
    await page.keyboard.press("Enter");
    const queue = page.locator(".queue-list .q-item");
    await queue.waitFor();
    await page.fill(".composer textarea", "one typo");
    svc.canWrite = false;
    await page.click(".composer .send");
    const error = page.locator(".composer-error");
    await error.waitFor();
    assert.match(await error.innerText(), /^Not sent: sign in to write notes on this page\./);
    assert.equal(await error.getByRole("button", { name: "Try again" }).count(), 0);
    assert.equal(await queue.count(), 2);
    assert.equal(await queue.locator(".edit-diff ins").innerText(), "hello, edited");

    // What is in the note box goes along, and all of it is there after signing in.
    await page.fill(".composer textarea", "and a second thought");
    await error.getByRole("link", { name: "Sign in" }).click();
    await page.waitForURL(/\/auth\/login\?return_to=/);
    svc.canWrite = true;
    await page.goto(`${origin}/read/${ID}`);
    await queue.getByText("and a second thought").waitFor();
    assert.equal(await queue.count(), 3);
    await page.click(".composer .send");
    await page.waitForSelector(".msg.user >> text=one typo");
    assert.equal(await queue.count(), 0);
    assert.equal(await error.count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: a refused viewer gets Sign in when the service has accounts, and none without", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    const errors = watchErrors(page);
    await page.goto(`${origin}${BASE}`);
    await page.waitForSelector(".presence.ended");
    assert.equal(
      await page.locator(".banner a", { hasText: "Sign in" }).count(),
      0,
      "no sign-in without accounts",
    );

    svc.signIn = `/auth/login?return_to=${encodeURIComponent(BASE)}`;
    await page.reload();
    await page.waitForSelector(".presence.ended");
    assert.match(await page.locator(".presence").innerText(), /Invite required/);
    const link = page.locator(".banner a", { hasText: "Sign in" });
    assert.equal(await link.getAttribute("href"), svc.signIn);
    assert.match(
      await page.locator(".banner").innerText(),
      /sign in with the account the owner shared it with/,
    );
    await link.click();
    await page.waitForURL(/\/auth\/login\?return_to=/);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test("hosted chrome: a public page's byline stays in the bar beside a long title, and under it on a phone", async (t) => {
  if (skipReason) return t.skip(skipReason);
  svc.unlisted = true;
  // Longer than the bar at every width.
  svc.title =
    "Why Microsoft 365 took 23 hours 50 minutes to recover: the status page, the rollback that did not roll back, and the change every region took in the same hour, one after another";
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    const errors = watchErrors(page);
    const measure = () =>
      page.evaluate(() => {
        const box = (sel: string) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const { left, right, top, bottom, width } = el.getBoundingClientRect();
          const r = document.createRange();
          r.selectNodeContents(el);
          return {
            left,
            right,
            top,
            bottom,
            width,
            cut: el.scrollWidth > el.clientWidth,
            text: r.getBoundingClientRect().width,
          };
        };
        return {
          bar: box(".bar")!,
          right: box(".bar-right")!,
          title: box("h1.title")!,
          by: box(".byline"),
        };
      });
    // The service's longest byline (80 characters), and a short one.
    const long = "Ana Lopez de la Vega and the platform reliability team of the London office 2026";
    assert.equal(long.length, 80);
    for (const byline of [long, "austere"]) {
      svc.public = { byline };
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`${origin}/read/${ID}`);
      await page.locator("h1.title", { hasText: "Why Microsoft 365" }).waitFor();
      for (const width of [320, 360, 390, 481, 768, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        const { bar, right, title, by } = await measure();
        const at = `${width}px, ${byline.length} characters: ${JSON.stringify({ title, by })}`;
        assert.ok(by, at);
        // Both in the bar, clear of its buttons; neither is squeezed out by the other.
        assert.ok(by.width > 0 && by.right <= right.left && by.bottom <= bar.bottom, at);
        assert.ok(title.width >= 150 && title.right <= right.left, at);
        assert.ok(title.cut, at);
        if (byline === "austere") assert.equal(by.cut, false, at);
        if (width <= 480) {
          // A phone: the name on a line of its own under the title, as wide as the title's.
          assert.ok(by.top >= title.bottom - 1 && by.left === title.left, at);
          assert.ok(Math.abs(by.width - title.width) < 1, at);
        } else {
          // Wider: beside the title. A long name keeps 8em of the bar however long the title; a short one takes its
          // own width and no more, so a title that fits beside it is not cut for blank space.
          assert.ok(by.left > title.right && by.top === title.top, at);
          if (byline === "austere") assert.ok(Math.abs(by.width - by.text) < 1, at);
          else assert.ok(by.width >= 103, at);
        }
      }
    }

    // /p/<id> names no author: one line, as before.
    await page.goto(`${origin}${BASE}`);
    await page.locator("h1.title", { hasText: "Why Microsoft 365" }).waitFor();
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      assert.equal(await page.locator(".byline").count(), 0);
      assert.equal(
        await page.locator(".bar-title").evaluate((el) => getComputedStyle(el).flexDirection),
        "row",
      );
    }
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});
