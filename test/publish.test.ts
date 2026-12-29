// `publish` against a stub of austere-cloud: the owner HTTP routes (owners, pages, objects) and
// the owner socket, which checks every frame with the shared schema module. Covers create,
// republish to the same link, --new, list, rm, the bundling rules and the state file; plus the
// guard that no other command contacts the service.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { after, before, beforeEach, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";
import { freePort } from "./port.ts";
import { cloudOn, ownerHeaders } from "./owner.ts";
import { ownerKey } from "../src/cli/invites.ts";
import {
  SUBPROTOCOL,
  SYNC_VERSION,
  grantId,
  parseClientFrame,
  readProtocols,
} from "../src/shared/sync.ts";
import type { AclRow, MutationArgs, PageRow, ServerFrame, SyncError } from "../src/shared/sync.ts";
import { format } from "../src/cli/output.ts";
import { CALLER_ENV_VARS } from "../src/cli/caller.ts";

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const STATE = tmp("austere-publish-state-");
cloudOn(STATE);
const WORK = tmp("austere-publish-work-");
fs.mkdirSync(path.join(WORK, ".git")); // a page has a project only in a repository or an assigned root
process.env.AUSTERE_AXI_STATE_DIR = STATE;
const { bundlePage } = await import("../src/cli/cloud.ts");
const { VERSION } = await import("../src/cli/paths.ts");

const BASE_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  AUSTERE_AXI_NO_TAILSCALE: "1",
  AUSTERE_AXI_NO_OPEN: "1",
  OPENUI_TELEMETRY_DISABLED: "1",
  // Not a browser: `publish --public` goes on without a preview.
  CHROME_PATH: process.execPath,
};
// The test may itself run inside an agent harness, whose session would win over the one a test
// sets (the nearest harness among the parents is the caller): only a test's own session may be one.
for (const name of CALLER_ENV_VARS) delete BASE_ENV[name];
const RUNTIME_TAG =
  '<script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script>';
const page = (program: string, head = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><title>Plan</title>\n${head}${RUNTIME_TAG}</head>\n<body><script type="text/openui">\n${program}\n</script></body></html>\n`;
const sha256 = (data: string | Buffer) => crypto.createHash("sha256").update(data).digest("hex");
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
/** The signed-in account's access token: the CLI reads only `exp` (no refresh within the test run); the stub takes it as the owner. */
const ACCESS = `${b64({ alg: "RS256", kid: "k" })}.${b64({ sub: "user_ana", exp: Math.floor(Date.now() / 1000) + 86400 })}.sig`;
const ACCOUNT = {
  clientId: "client_test",
  apiBase: "http://127.0.0.1:9",
  accessToken: ACCESS,
  refreshToken: "rt_unused",
  user: { id: "user_ana", email: "ana@example.com", name: "Ana" },
};
/** Sign a state dir in, as `cloud login` leaves cloud.json (every owner command needs the account). */
const signIn = (state: string, extra: Record<string, unknown> = {}) =>
  fs.writeFileSync(
    path.join(state, "cloud.json"),
    JSON.stringify({ url: CLOUD, account: ACCOUNT, pages: {}, ...extra }),
    { mode: 0o600 },
  );

// ── stub service ──

interface StubPage {
  owner: string;
  row: PageRow | null;
  public: boolean;
  notes: number;
  /** Invites by name: the acl row and the token hash the grant sent. */
  acl: Map<string, { row: AclRow; tokenHash: string }>;
}

const stub = {
  /** "METHOD /path" for HTTP, "ws <frame or mutation name>" for socket frames. */
  requests: [] as string[],
  /** Bearer credentials the service takes as an owner: the account's access token. */
  owners: new Set<string>([ACCESS]),
  objects: new Map<string, { type: string; data: Buffer }>(),
  pages: new Map<string, StubPage>(),
  publishes: [] as MutationArgs["publish"][],
  /** The body of each `PUT /api/pages/:id/visibility` it took. */
  visibility: [] as { visibility: string; byline?: string; preview?: string; html?: string }[],
  /** The visibility route answers this instead (status 0: the connection is lost), with `once` only the next time. */
  visibilityFails: null as { status: number; error: string; once?: boolean } | null,
  /** A service from before public pages. */
  noPublicPages: false,
  /** With `visibilityFails`: the pages list fails from then on too, so nothing says whether the page is public. */
  thenListFails: false,
  /** The next `POST /api/pages` gets this id instead of a random one. */
  nextPageId: null as string | null,
  /** The next HTTP request gets this answer. */
  fail: null as { status: number; error: string } | null,
  /** Runs once, before the next HTTP request is answered: lets a test change the hub while a publish is in flight. */
  onRequest: null as (() => Promise<void>) | null,
  /** The next mutation (named `ackErrorOn`, or any) is acked with this error. */
  ackError: null as SyncError | null,
  ackErrorOn: null as string | null,
  /** The next handshake is refused like this. */
  refuse: null as { status: number; code: string; message: string } | null,
  /** Close the socket right after the next ack, before the page row is pulled. */
  closeAfterAck: false,
  /** Close the socket when the next pull arrives: every mutation is acked, no rows come back. */
  closeBeforePull: false,
  /** On the next pull, send the page row with more:true, then close before the rest. */
  splitPull: false,
  /** On the next pull, first re-grant this name with another token, as another machine would. */
  regrantBeforePull: null as string | null,
  seq: 0,
  /** Everything that reached the service: each HTTP request (headers and body, unzipped) and each socket handshake and frame, as text. */
  wire: [] as string[],
};
let CLOUD = "";
let server: http.Server;
const wss = new WebSocketServer({
  noServer: true,
  handleProtocols: (protocols) => (protocols.has(SUBPROTOCOL) ? SUBPROTOCOL : false),
});

const json = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

function refuse(socket: Duplex, status: number, code: string, message: string) {
  const body = JSON.stringify({ error: { code, message } });
  socket.end(
    `HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`,
  );
}

function send(ws: WebSocket, frame: ServerFrame | Record<string, unknown>) {
  ws.send(JSON.stringify(frame));
}

/** The owner socket: mutations checked by the shared parser, publish and delete applied, pull answered. */
function ownerSocket(ws: WebSocket, id: string) {
  ws.on("message", (data) => {
    stub.wire.push(data.toString());
    const parsed = parseClientFrame(data.toString());
    if (!parsed.ok) {
      stub.requests.push(`ws invalid: ${parsed.error.message}`);
      if (parsed.key)
        return send(ws, { v: SYNC_VERSION, t: "ack", ...parsed.key, error: parsed.error });
      return send(ws, { v: SYNC_VERSION, t: "error", ...parsed.error });
    }
    const f = parsed.value;
    const p = stub.pages.get(id) as StubPage;
    if (f.t === "pull") {
      stub.requests.push(`ws pull ${f.after}`);
      if (stub.closeBeforePull) {
        stub.closeBeforePull = false;
        return ws.close(1001);
      }
      if (stub.regrantBeforePull) {
        const a = p.acl.get(stub.regrantBeforePull)!;
        const tokenHash = crypto.createHash("sha256").update("another machine").digest("base64url");
        a.row = { ...a.row, grantedAt: Date.now() + 1, grant: grantId(tokenHash), seq: ++stub.seq };
        a.tokenHash = tokenHash;
        stub.regrantBeforePull = null;
      }
      if (stub.splitPull) {
        stub.splitPull = false;
        send(ws, { v: SYNC_VERSION, t: "changes", rows: [p.row], cursor: p.row!.seq, more: true });
        return ws.close(1001);
      }
      // A row type this CLI does not know is skipped, as the contract requires.
      const rows: unknown[] = [{ v: SYNC_VERSION + 1, type: "future", id: "x", seq: ++stub.seq }];
      if (p.row) rows.push(p.row);
      for (const a of p.acl.values()) rows.push(a.row);
      return send(ws, { v: SYNC_VERSION, t: "changes", rows, cursor: stub.seq });
    }
    if (f.t !== "mutation") return;
    stub.requests.push(`ws ${f.name}`);
    const ack = { v: SYNC_VERSION, t: "ack" as const, clientId: f.clientId, n: f.n };
    if (stub.ackError && (stub.ackErrorOn === null || stub.ackErrorOn === f.name)) {
      const error = stub.ackError;
      stub.ackError = null;
      stub.ackErrorOn = null;
      return send(ws, { ...ack, error });
    }
    if (f.name === "grant") {
      const args = f.args as MutationArgs["grant"];
      // As the service: grantedAt stays while the token stays the same.
      const prev = p.acl.get(args.name);
      const grantedAt = prev && prev.tokenHash === args.tokenHash ? prev.row.grantedAt : Date.now();
      const row: AclRow = {
        v: SYNC_VERSION,
        type: "acl",
        id: args.name,
        seq: ++stub.seq,
        name: args.name,
        grantedAt,
        expiresAt: args.expiresAt,
        revoked: false,
        grant: grantId(args.tokenHash),
      };
      p.acl.set(args.name, { row, tokenHash: args.tokenHash });
      return send(ws, ack);
    }
    if (f.name === "revoke") {
      const a = p.acl.get((f.args as MutationArgs["revoke"]).name);
      if (!a)
        return send(ws, {
          ...ack,
          error: {
            code: "invalid",
            message: `invite ${(f.args as MutationArgs["revoke"]).name} does not exist`,
          },
        });
      a.row = { ...a.row, revoked: true, seq: ++stub.seq };
      return send(ws, ack);
    }
    if (f.name === "publish") {
      const args = f.args as MutationArgs["publish"];
      for (const sha of [args.html, ...args.packs.map((x) => x.sha256)]) {
        if (!stub.objects.has(sha))
          return send(ws, {
            ...ack,
            error: { code: "invalid", message: `object ${sha} was not uploaded` },
          });
      }
      stub.publishes.push(args);
      const { public: keep, ...rest } = args;
      const keeps = keep && !args.auto && !stub.noPublicPages;
      if (!keeps) p.public = false;
      const now = Date.now();
      p.row = {
        v: SYNC_VERSION,
        type: "page",
        id,
        seq: ++stub.seq,
        ...rest,
        unlisted: keeps ? !!p.row?.unlisted : args.unlisted,
        publishedAt: now,
        expiresAt: now + 30 * 86400000,
        deleted: false,
      };
      send(ws, ack);
      if (stub.closeAfterAck) ws.close(1001);
      stub.closeAfterAck = false;
      return;
    }
    if (f.name === "delete") {
      stub.pages.delete(id);
      send(ws, ack);
      return ws.close(1000);
    }
  });
}

before(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", async () => {
      const hook = stub.onRequest;
      stub.onRequest = null;
      await hook?.();
      const url = req.url ?? "";
      const raw = Buffer.concat(chunks);
      stub.wire.push(
        `${req.method} ${url} ${JSON.stringify(req.headers)} ${(req.headers["content-encoding"] === "gzip" ? zlib.gunzipSync(raw) : raw).toString("utf8")}`,
      );
      stub.requests.push(`${req.method} ${url}`);
      if (stub.fail) {
        const { status, error } = stub.fail;
        stub.fail = null;
        return json(res, status, { error });
      }
      const auth = /^Bearer (\S+)$/.exec(req.headers.authorization || "")?.[1] ?? "";
      if (!stub.owners.has(auth)) return json(res, 401, { error: "invalid token" });
      const obj = /^\/api\/objects\/([0-9a-f]{64})$/.exec(url);
      if (req.method === "PUT" && obj) {
        let data = Buffer.concat(chunks);
        if (req.headers["content-encoding"] === "gzip") data = zlib.gunzipSync(data);
        if (sha256(data) !== obj[1]) return json(res, 400, { error: "sha256 does not match" });
        stub.objects.set(obj[1], { type: String(req.headers["content-type"]), data });
        res.writeHead(204);
        return res.end();
      }
      if (req.method === "POST" && url === "/api/pages") {
        const id = stub.nextPageId ?? crypto.randomBytes(16).toString("base64url");
        stub.nextPageId = null;
        stub.pages.set(id, { owner: auth, row: null, public: false, notes: 0, acl: new Map() });
        return json(res, 201, { id, url: `${CLOUD}/p/${id}` });
      }
      if (req.method === "GET" && url === "/api/pages") {
        if (stub.thenListFails && stub.requests.some((r) => r.endsWith("/visibility")))
          return json(res, 503, { error: "down" });
        const pages = [...stub.pages]
          .filter(([, p]) => p.owner === auth && p.row)
          .map(([id, p]) => ({
            id,
            title: p.row?.title,
            url: `${CLOUD}/p/${id}`,
            expiresAt: p.row?.expiresAt,
            notes: p.notes,
            public: p.public,
          }));
        return json(res, 200, { pages });
      }
      const visibility = /^\/api\/pages\/([^/]+)\/visibility$/.exec(url);
      if (req.method === "PUT" && visibility) {
        const p = stub.pages.get(visibility[1]);
        if (stub.noPublicPages) return json(res, 404, { error: "not found" });
        if (stub.visibilityFails) {
          const { status, error, once } = stub.visibilityFails;
          if (once) stub.visibilityFails = null;
          return status ? json(res, status, { error }) : void req.socket.destroy();
        }
        if (!p || p.owner !== auth || !p.row) return json(res, 404, { error: "page not found" });
        if (p.row.auto) return json(res, 409, { error: "published with auto" });
        const body = JSON.parse(raw.toString("utf8"));
        stub.visibility.push(body);
        p.public = body.visibility === "public";
        p.row.unlisted = body.visibility !== "invite";
        return json(res, 200, {
          visibility: body.visibility,
          url: `${CLOUD}/${p.public ? "read" : "p"}/${visibility[1]}`,
        });
      }
      const login = /^\/api\/pages\/([^/]+)\/login$/.exec(url);
      if (req.method === "POST" && login) {
        const p = stub.pages.get(login[1]);
        if (!p || p.owner !== auth || !p.row) return json(res, 404, { error: "page not found" });
        return json(res, 200, { code: "c0de_".padEnd(43, "x"), ttlMs: 60_000 });
      }
      json(res, 404, { error: "not found" });
    });
  });
  server.on("upgrade", (req, socket, head) => {
    const u = new URL(req.url ?? "", "http://stub");
    // A server opens the device channel on its own; this stub is a service without one (an older
    // service), so the server keeps page sockets. Not counted: tests here count page traffic.
    if (u.pathname === "/api/devices/sync") return refuse(socket, 404, "not_found", "not found");
    const m = /^\/api\/pages\/([^/]+)\/sync$/.exec(u.pathname);
    const creds = readProtocols(req.headers["sec-websocket-protocol"]);
    stub.requests.push(`WS ${u.pathname}`);
    stub.wire.push(`WS ${req.url} ${JSON.stringify(req.headers)}`);
    if (stub.refuse) {
      const r = stub.refuse;
      stub.refuse = null;
      return refuse(socket, r.status, r.code, r.message);
    }
    if (!m || !creds.sync || u.searchParams.get("cli") !== VERSION)
      return refuse(socket, 426, "upgrade_required", "offer austere-sync.1 and ?cli=");
    const p = stub.pages.get(m[1]);
    const owner = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
    if (!stub.owners.has(owner))
      return refuse(socket, 403, "forbidden", "owner credential required");
    if (!p || p.owner !== owner) return refuse(socket, 404, "invalid", "page not found");
    wss.handleUpgrade(req, socket, head, (ws) => ownerSocket(ws, m[1]));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address: AddressInfo = server.address() as AddressInfo; // listening on TCP, not a pipe
  CLOUD = `http://127.0.0.1:${address.port}`;
  signIn(STATE);
});

after(() => {
  wss.close();
  server.close();
  fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

beforeEach(() => {
  stub.requests.length = 0;
  stub.publishes.length = 0;
  stub.visibility.length = 0;
  stub.visibilityFails = null;
  stub.noPublicPages = false;
  stub.thenListFails = false;
  stub.wire.length = 0;
  stub.fail = null;
  stub.ackError = null;
  stub.ackErrorOn = null;
  stub.refuse = null;
  stub.nextPageId = null;
  stub.closeBeforePull = false;
  stub.splitPull = false;
  stub.regrantBeforePull = null;
});

function cli(
  args: string[],
  env: Record<string, string> = {},
): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["src/cli/main.ts", ...args], {
      env: { ...BASE_ENV, AUSTERE_AXI_STATE_DIR: STATE, AUSTERE_AXI_CLOUD_URL: CLOUD, ...env },
    });
    let out = "";
    child.stdout.on("data", (c: Buffer) => (out += c));
    child.stderr.on("data", (c: Buffer) => (out += c));
    child.on("close", (code) => resolve({ code, out }));
  });
}

interface CloudJson {
  url: string;
  token?: string;
  account: { accessToken: string } | null;
  pages: Record<
    string,
    {
      id: string;
      auto: boolean;
      unlisted: boolean;
      presence: boolean;
      byline?: string;
      invites: Record<string, { token: string; expiresAt: number | null }>;
    }
  >;
}
const cloudState = (): CloudJson =>
  JSON.parse(fs.readFileSync(path.join(STATE, "cloud.json"), "utf8"));
/** A top-level output field, unquoted: a Windows path has backslashes, so the output JSON-quotes it. */
const field = (out: string, name: string) => {
  const v = new RegExp(`^${name}: (.*)$`, "m").exec(out)?.[1];
  return v?.startsWith('"') ? (JSON.parse(v) as string) : v;
};

// ── the command ──

test("publish uploads objects and sends the publish mutation; republish keeps the link; --new makes another; list and rm", async () => {
  const file = path.join(WORK, "plan.html");
  fs.writeFileSync(file, page('root = Stack([intro])\nintro = TextContent("hello")'));
  const abs = fs.realpathSync(file);
  // An id that starts with "--" reads like a flag; `publish rm <id>` below must still take it.
  stub.nextPageId = `--${crypto.randomBytes(15).toString("base64url")}`;

  let r = await cli(["publish", file]);
  assert.equal(r.code, 0, r.out);
  assert.equal(field(r.out, "status"), "published");
  assert.equal(field(r.out, "mode"), "hold");
  assert.match(
    field(r.out, "expires") ?? "",
    /^\d{4}-\d\d-\d\d \d\d:\d\d$/,
    "expiry comes from the page row",
  );
  const html = fs
    .readFileSync(file, "utf8")
    .replace(RUNTIME_TAG, `<script src="/rt/${VERSION}/austere.js"></script>`);
  const first = cloudState();
  const id = first.pages[abs].id;
  assert.deepEqual(stub.requests, [
    `PUT /api/objects/${sha256(html)}`,
    "POST /api/pages",
    `WS /api/pages/${id}/sync`,
    "ws publish",
    "ws pull 0",
  ]);
  assert.equal(
    stub.objects.get(sha256(html))?.data.toString(),
    html,
    "only the runtime tag changes",
  );
  assert.match(stub.objects.get(sha256(html))?.type ?? "", /^text\/html/);
  assert.deepEqual(stub.publishes, [
    {
      title: "Plan",
      cliVersion: VERSION,
      html: sha256(html),
      packs: [],
      auto: false,
      unlisted: false,
      presence: true,
      project: path.basename(WORK),
      relPath: "plan.html",
    },
  ]);
  assert.equal(field(r.out, "id"), id);
  assert.equal(
    field(r.out, "url"),
    undefined,
    "an invite-only page has no link to hand out without an invite",
  );
  assert.equal(field(r.out, "access"), "invite-only");
  assert.match(r.out, /Nobody can open this page yet: add --invite <name>, or --unlisted/);
  assert.equal(first.url, CLOUD);
  assert.equal(first.account?.accessToken, ACCESS, "the account stays as login left it");
  assert.deepEqual(first.pages[abs], {
    id,
    auto: false,
    unlisted: false,
    presence: true,
    invites: {},
  });
  if (process.platform !== "win32")
    assert.equal(fs.statSync(path.join(STATE, "cloud.json")).mode & 0o777, 0o600);

  // Republish: same id, no new page, the same credential on the socket.
  stub.requests.length = 0;
  r = await cli(["publish", file, "--auto", "--no-presence"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(field(r.out, "status"), "updated");
  assert.equal(field(r.out, "presence"), "off");
  assert.equal(field(r.out, "id"), id);
  assert.ok(!stub.requests.includes("POST /api/pages"));
  assert.ok(stub.requests.includes(`WS /api/pages/${id}/sync`));
  assert.equal(stub.publishes.at(-1)?.auto, true);
  assert.equal(stub.publishes.at(-1)?.presence, false);
  assert.match(field(r.out, "next") ?? "", /--auto --no-presence again/);
  assert.deepEqual(cloudState().pages[abs], {
    id,
    auto: true,
    unlisted: false,
    presence: false,
    invites: {},
  });

  // --new: a fresh page, and the file now maps to it.
  r = await cli(["publish", file, "--new"]);
  assert.equal(field(r.out, "status"), "published");
  const second = cloudState().pages[abs].id;
  assert.notEqual(second, id);
  assert.equal(field(r.out, "id"), second);

  // list: both pages, the current one mapped back to the file.
  r = await cli(["publish", "list"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out.match(/^ {2}- id: /gm)?.length, 2);
  assert.ok(r.out.includes(format({ file: abs })), r.out);

  // rm by id (the first page, no longer mapped, its id starting with "--"), then by file: each a delete mutation.
  assert.ok(id.startsWith("--"), id);
  r = await cli(["publish", "rm", "--not-a-page-id"]);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /starts with -- goes after --: austere-axi publish rm -- <id>/);
  stub.requests.length = 0;
  r = await cli(["publish", "rm", id]);
  assert.equal(r.code, 0, r.out);
  assert.equal(field(r.out, "status"), "removed");
  assert.deepEqual(stub.requests, [`WS /api/pages/${id}/sync`, "ws delete"]);
  r = await cli(["publish", "rm", file]);
  assert.equal(r.code, 0, r.out);
  assert.equal(field(r.out, "file"), abs);
  assert.deepEqual(cloudState().pages, {});
  assert.equal(stub.pages.size, 0);
  assert.match((await cli(["publish", "list"])).out, /pages: none/);
});

test("a page gone from the service: republish points at --new; rm drops the local record", async () => {
  const file = path.join(WORK, "gone.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  assert.equal((await cli(["publish", file])).code, 0);
  stub.pages.clear(); // expired
  let r = await cli(["publish", file]);
  assert.equal(r.code, 1);
  assert.match(r.out, /is gone from .*publish --new/);
  r = await cli(["publish", "rm", file]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /already gone/);
  assert.equal(cloudState().pages[fs.realpathSync(file)], undefined);
});

test("service errors print the service's message: HTTP, handshake and mutation ack", async () => {
  const file = path.join(WORK, "err.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  assert.equal((await cli(["publish", file])).code, 0);

  stub.fail = { status: 413, error: "object is 2000000 bytes; the limit is 1048576" };
  let r = await cli(["publish", file]);
  assert.equal(r.code, 1);
  assert.ok(r.out.includes("answered 413: object is 2000000 bytes; the limit is 1048576"), r.out);
  assert.match(r.out, /http: 413/);

  stub.refuse = {
    status: 426,
    code: "upgrade_required",
    message: "austere-axi 0.0.1 is below MIN_CLI_VERSION 9.9.9",
  };
  r = await cli(["publish", file]);
  assert.equal(r.code, 1);
  assert.ok(
    r.out.includes("answered 426: austere-axi 0.0.1 is below MIN_CLI_VERSION 9.9.9"),
    r.out,
  );
  assert.match(r.out, /code: upgrade_required/);

  stub.ackError = { code: "rate_limited", message: "20 publishes a day", retryAfter: 3600 };
  r = await cli(["publish", file]);
  assert.equal(r.code, 1);
  assert.ok(
    r.out.includes("rejected publish: rate_limited: 20 publishes a day (retry after 3600s)"),
    r.out,
  );
});

test("a socket lost after the publish ack still records the page, without an expiry", async () => {
  const file = path.join(WORK, "lost.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  stub.closeAfterAck = true;
  let r = await cli(["publish", file]);
  assert.equal(r.code, 0, r.out);
  assert.equal(field(r.out, "status"), "published");
  assert.equal(field(r.out, "expires"), undefined);
  const id = cloudState().pages[fs.realpathSync(file)].id;
  r = await cli(["publish", file]);
  assert.equal(
    field(r.out, "status"),
    "updated",
    "the next publish reuses the page instead of making another",
  );
  assert.equal(field(r.out, "id"), id);
});

test("an account for another service URL is not sent there", async () => {
  const state = tmp("austere-publish-other-");
  fs.writeFileSync(
    path.join(state, "cloud.json"),
    JSON.stringify({ url: "https://elsewhere.test", account: ACCOUNT, pages: {} }),
  );
  cloudOn(state);
  try {
    const r = await cli(["publish", "list"], { AUSTERE_AXI_STATE_DIR: state });
    assert.equal(r.code, 1);
    assert.match(r.out, /holds an account for https:\/\/elsewhere\.test/);
    assert.deepEqual(stub.requests, []);
  } finally {
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a page that cannot be bundled fails before any request", async () => {
  const file = path.join(WORK, "broken.html");
  fs.writeFileSync(file, page('root = Image("x", "nope.png")'));
  const r = await cli(["publish", file]);
  assert.equal(r.code, 1);
  assert.match(
    r.out,
    /images the hosted page could not show: nope\.png \(no such file next to the page\)/,
  );
  assert.deepEqual(stub.requests, []);
});

test("session ids stay on this machine: nothing publish sends carries the agent session the hub registered", async () => {
  const sid = "5e55d343-aaaa-4bbb-8ccc-0123456789ab";
  const env = { PI_SESSION_ID: sid, PI_SESSION_FILE: path.join(STATE, `${sid}.jsonl`) };
  const file = path.join(WORK, "session.html");
  fs.writeFileSync(file, page('root = Stack([intro])\nintro = TextContent("hello")'));
  const patched = await new Promise<string>((resolve) => {
    const child = spawn(process.execPath, ["src/cli/main.ts", "patch", file], {
      env: { ...BASE_ENV, AUSTERE_AXI_STATE_DIR: STATE, ...env },
    });
    let out = "";
    child.stdout.on("data", (c: Buffer) => (out += c));
    child.on("close", () => resolve(out));
    child.stdin.end('intro = TextContent("patched")\n');
  });
  assert.match(patched, /^session: omp 6789ab registered$/m);
  const db = new DatabaseSync(path.join(STATE, "hub.db"), { readOnly: true });
  try {
    assert.equal(
      (
        db.prepare("SELECT count(*) AS n FROM agent_sessions WHERE session_id = ?").get(sid) as {
          n: number;
        }
      ).n,
      1,
      "the session is registered here",
    );
  } finally {
    db.close();
  }

  const r = await cli(["publish", file, "--invite", "Ana"], env);
  assert.equal(r.code, 0, r.out);
  assert.ok(
    stub.wire.some((w) => w.includes("patched")),
    "the page itself went out",
  );
  for (const secret of [sid, "6789ab", env.PI_SESSION_FILE]) {
    assert.ok(!stub.wire.some((w) => w.includes(secret)), `${secret} reached the service`);
    assert.ok(!r.out.includes(secret), `${secret} is in the printed links`);
  }
});

test("publish sends the project and page path the local hub files the file under", async () => {
  const dir = path.join(WORK, "docs", "plans");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "deep.html");
  fs.writeFileSync(file, page('root = Stack([intro])\nintro = TextContent("deep")'));
  const r = await cli(["publish", file]);
  assert.equal(r.code, 0, r.out);
  const sent = stub.publishes.at(-1);
  assert.equal(sent?.relPath, "docs/plans/deep.html", "the path inside the project, with /");
  // The hub (what the local Pages view lists the page under) says the same.
  const db = new DatabaseSync(path.join(STATE, "hub.db"), { readOnly: true });
  try {
    const row = db
      .prepare(
        "SELECT p.name, g.rel_path FROM pages g JOIN projects p ON p.id = g.project_id WHERE g.rel_path = ?",
      )
      .get("docs/plans/deep.html") as { name: string; rel_path: string };
    assert.deepEqual(
      { project: sent?.project, relPath: sent?.relPath },
      {
        project: row.name,
        relPath: row.rel_path,
      },
    );
  } finally {
    db.close();
  }
});

test("publish without hub.db access sends neither project nor relPath", async () => {
  const state = tmp("austere-publish-nohub-");
  cloudOn(state);
  signIn(state);
  // hub.db is a directory: it cannot be opened, so the file has no placement.
  fs.mkdirSync(path.join(state, "hub.db"));
  const file = path.join(WORK, "nohub.html");
  fs.writeFileSync(file, page('root = Stack([intro])\nintro = TextContent("x")'));
  const r = await cli(["publish", file], { AUSTERE_AXI_STATE_DIR: state });
  assert.equal(r.code, 0, r.out);
  const sent = stub.publishes.at(-1);
  assert.equal(sent?.title, "Plan");
  assert.ok(!("project" in (sent ?? {})) && !("relPath" in (sent ?? {})), JSON.stringify(sent));
  fs.rmSync(state, { recursive: true, force: true });
});

// ── invites ──

const tokenHash = (token: string) => crypto.createHash("sha256").update(token).digest("base64url");
/** The `name: …` / `link: …` pairs of the printed invites list. */
const links = (out: string) =>
  Object.fromEntries(
    [...out.matchAll(/- name: (.+)\n((?: {4,}\S.*\n)*)/g)].flatMap((x) => {
      const link = / link: (\S+)/.exec(x[2]);
      // The printer quotes values it cannot leave bare (emoji, `: `); names come back as typed.
      return link ? [[x[1].startsWith('"') ? JSON.parse(x[1]) : x[1], link[1]]] : [];
    }),
  );

test("--invite grants each name on the publish socket and prints its own link; the same name keeps its link", async () => {
  const file = path.join(WORK, "invite.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  const abs = fs.realpathSync(file);
  const before = Date.now();
  let r = await cli(["publish", file, "--invite", "Ana", "--invite", "Ben", "--expires", "7d"]);
  assert.equal(r.code, 0, r.out);
  const id = cloudState().pages[abs].id;
  assert.deepEqual(
    stub.requests.filter((x) => x.startsWith("ws")),
    ["ws publish", "ws grant", "ws grant", "ws pull 0"],
  );
  assert.equal(field(r.out, "access"), "invite-only");
  assert.doesNotMatch(r.out, /Nobody can open/);
  const first = links(r.out);
  assert.deepEqual(Object.keys(first), ["Ana", "Ben"]);
  const acl = stub.pages.get(id)!.acl;
  for (const name of ["Ana", "Ben"]) {
    const m = new RegExp(`^${CLOUD}/p/${id}#i=([A-Za-z0-9_-]{43})$`).exec(first[name]);
    assert.ok(m, first[name]);
    assert.equal(acl.get(name)!.tokenHash, tokenHash(m[1]), "only the token's SHA-256 is sent");
    const expires = acl.get(name)!.row.expiresAt!;
    assert.ok(expires >= before + 7 * 86400000 && expires <= Date.now() + 7 * 86400000);
  }
  assert.notEqual(first.Ana, first.Ben);
  assert.deepEqual(Object.keys(cloudState().pages[abs].invites), ["Ana", "Ben"]);

  // Again with Ana: the same link and expiry; Ben stays; no --invite sends no grant.
  stub.requests.length = 0;
  r = await cli(["publish", file, "--invite", " Ana "]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(links(r.out), { Ana: first.Ana });
  assert.equal(acl.get("Ana")!.row.expiresAt, cloudState().pages[abs].invites.Ana.expiresAt);
  assert.ok(cloudState().pages[abs].invites.Ana.expiresAt! > Date.now());
  stub.requests.length = 0;
  r = await cli(["publish", file]);
  assert.deepEqual(
    stub.requests.filter((x) => x.startsWith("ws")),
    ["ws publish", "ws pull 0"],
  );
  assert.doesNotMatch(r.out, /Nobody can open/, "earlier invites still open it");

  // invites: both live, with this machine's links.
  r = await cli(["publish", "invites", file]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(links(r.out), first);
  assert.equal(r.out.match(/status: live/g)?.length, 2);

  // revoke Ben: a revoke mutation; Ben is listed as revoked, without a link, and forgotten locally.
  stub.requests.length = 0;
  r = await cli(["publish", "revoke", file, "Ben"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(field(r.out, "status"), "revoked");
  assert.deepEqual(stub.requests, [`WS /api/pages/${id}/sync`, "ws revoke"]);
  assert.equal(acl.get("Ben")!.row.revoked, true);
  assert.deepEqual(Object.keys(cloudState().pages[abs].invites), ["Ana"]);
  r = await cli(["publish", "invites", file]);
  assert.deepEqual(links(r.out), { Ana: first.Ana });
  assert.match(r.out, /- name: Ben\n\s+status: revoked\n/);

  r = await cli(["publish", "revoke", file, "Zoe"]);
  assert.equal(r.code, 1);
  assert.ok(r.out.includes("rejected revoke Zoe: invalid: invite Zoe does not exist"), r.out);
});

test("--unlisted publishes the open link and prints the page URL", async () => {
  const file = path.join(WORK, "open.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  const r = await cli(["publish", file, "--unlisted"]);
  assert.equal(r.code, 0, r.out);
  const id = cloudState().pages[fs.realpathSync(file)].id;
  assert.equal(stub.publishes.at(-1)?.unlisted, true);
  assert.equal(field(r.out, "url"), `${CLOUD}/p/${id}`);
  assert.match(field(r.out, "access") ?? "", /^"?unlisted/);
  assert.match(field(r.out, "next") ?? "", /--unlisted again/);
});

test("--public publishes with notes held, then makes the page public; the next publish without it takes that back first", async () => {
  const file = path.join(WORK, "public.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  const abs = fs.realpathSync(file);
  let r = await cli(["publish", file, "--public", "--by", " Ana "]);
  assert.equal(r.code, 0, r.out);
  const entry = cloudState().pages[abs];
  const id = entry.id;
  assert.deepEqual(stub.requests.slice(1), [
    "POST /api/pages",
    `WS /api/pages/${id}/sync`,
    "ws publish",
    "ws pull 0",
    `PUT /api/pages/${id}/visibility`,
  ]);
  const sent = stub.publishes.at(-1);
  assert.deepEqual(
    [sent?.public, sent?.unlisted, sent?.auto, sent?.presence],
    [true, false, false, false],
  );
  // Public is the version just published, never one published since.
  const html = sent?.html;
  assert.ok(html);
  assert.deepEqual(stub.visibility, [{ visibility: "public", byline: "Ana", html }]);
  assert.equal(field(r.out, "status"), "published");
  assert.equal(field(r.out, "url"), `${CLOUD}/read/${id}`);
  assert.match(field(r.out, "access") ?? "", /^public/);
  assert.equal(field(r.out, "expires"), undefined, "a public page does not expire");
  assert.match(field(r.out, "next") ?? "", /--public --by Ana again updates this link/);
  // The page's own row says who can open it now.
  assert.deepEqual(entry, {
    id,
    auto: false,
    unlisted: false,
    presence: false,
    byline: "Ana",
    invites: {},
  });

  r = await cli(["publish", "list"]);
  assert.ok(r.out.includes(`${CLOUD}/read/${id}`), r.out);
  assert.match(r.out, /^\s+public: true$/m);
  r = await cli(["publish", "invites", file]);
  assert.match(field(r.out, "access") ?? "", /^public/);
  assert.match(
    field(r.out, "next") ?? "",
    /--public --by Ana updates the page; .* publish \S+ --invite <name> makes it invite-only/,
  );

  // Again, without a name: the name goes.
  r = await cli(["publish", file, "--public"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(field(r.out, "status"), "updated");
  assert.deepEqual(stub.visibility.at(-1), { visibility: "public", html });
  assert.equal(cloudState().pages[abs].byline, undefined);

  // To unlisted: the page leaves search before the new version is uploaded.
  stub.requests.length = 0;
  r = await cli(["publish", file, "--unlisted"]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(stub.visibility.at(-1), { visibility: "link" });
  assert.ok(
    stub.requests.indexOf(`PUT /api/pages/${id}/visibility`) <
      stub.requests.findIndex((q) => q.startsWith("PUT /api/objects/")),
    stub.requests.join("\n"),
  );
  assert.equal(field(r.out, "url"), `${CLOUD}/p/${id}`);
  assert.match(field(r.out, "note") ?? "", /^This page was public; it is now unlisted\./);

  // To invite-only.
  assert.equal((await cli(["publish", file, "--public"])).code, 0);
  r = await cli(["publish", file]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(stub.visibility.at(-1), { visibility: "invite" });
  assert.equal(field(r.out, "access"), "invite-only");
  assert.match(field(r.out, "note") ?? "", /^This page was public; it is now invite-only\./);
});

test("a public page stops being public when the new version is refused, and the error says who can open the earlier one", async () => {
  const file = path.join(WORK, "public-limit.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  for (const [flags, visibility, access] of [
    [[], "invite", "invite-only"],
    [["--unlisted"], "link", "open to anyone with the link"],
  ] as const) {
    assert.equal((await cli(["publish", file, "--public"])).code, 0);
    stub.ackError = { code: "rate_limited", message: "20 publishes a day" };
    const r = await cli(["publish", file, ...flags]);
    assert.equal(r.code, 1, r.out);
    assert.deepEqual(stub.visibility.at(-1), { visibility });
    assert.equal(
      field(r.out, "error"),
      `${CLOUD} rejected publish: rate_limited: 20 publishes a day. The page is no longer public: its earlier version is now ${access}.`,
    );
    const { id } = cloudState().pages[fs.realpathSync(file)];
    assert.equal(stub.pages.get(id)?.public, false);
  }
});

test("--new on a public page says the earlier page is still public, and how to delete it", async () => {
  const file = path.join(WORK, "public-new.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  const abs = fs.realpathSync(file);
  assert.equal((await cli(["publish", file, "--public"])).code, 0);
  const first = cloudState().pages[abs].id;
  let r = await cli(["publish", file, "--new", "--invite", "Sam"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(
    field(r.out, "warning"),
    `this file's earlier page is still public: ${CLOUD}/read/${first}. austere-axi publish rm ${first} deletes it.`,
  );
  assert.doesNotMatch(field(r.out, "note") ?? "", /This page was public/);
  assert.deepEqual(
    stub.visibility,
    [{ visibility: "public", html: stub.publishes[0].html }],
    "the earlier page is left as it is",
  );

  // An earlier page that is not public needs no word.
  r = await cli(["publish", file, "--new", "--public"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(field(r.out, "warning"), undefined);
});

test("--public with --auto, --unlisted or --invite, and --by without it, are usage errors before any request", async () => {
  const file = path.join(WORK, "public-flags.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  for (const [args, msg] of [
    [["--public", "--auto"], /Drop --auto/],
    [["--public", "--unlisted"], /use --public for .*, --unlisted for/],
    [["--public", "--invite", "Ben"], /does not take --invite .* people sign in to write notes/],
    [["--public", "--expires", "7d"], /does not take --invite or --expires/],
    [["--by", "Ana"], /add --public, or drop --by/],
    [["--public", "--by", "N".repeat(81)], /up to 80 characters/],
  ] as const) {
    const r = await cli(["publish", file, ...args]);
    assert.equal(r.code, 2, r.out);
    assert.equal(field(r.out, "code"), "USAGE");
    assert.match(r.out, msg);
  }
  assert.deepEqual(stub.requests, []);
});

test("--public that the service does not take: the page is reported as not public, with why and who can open it", async () => {
  const file = path.join(WORK, "not-public.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  const abs = fs.realpathSync(file);
  // A service from before public pages makes the page invite-only, also one that was open by link.
  assert.equal((await cli(["publish", file, "--unlisted"])).code, 0);
  stub.noPublicPages = true;
  let r = await cli(["publish", file, "--public"]);
  assert.equal(r.code, 1, r.out);
  const { id, unlisted } = cloudState().pages[abs];
  assert.deepEqual([unlisted, stub.pages.get(id)?.row?.unlisted], [false, false]);
  assert.equal(
    field(r.out, "error"),
    `the page is published but not public: ${CLOUD} does not support public pages yet. It is now invite-only.`,
  );
  assert.equal(field(r.out, "url"), undefined);
  assert.equal(field(r.out, "access"), "invite-only");

  stub.noPublicPages = false;
  stub.visibilityFails = { status: 400, error: "this byline is reserved" };
  r = await cli(["publish", file, "--public", "--by", "austere"]);
  assert.equal(r.code, 1, r.out);
  assert.match(
    field(r.out, "error") ?? "",
    /published but not public: .* answered 400: this byline is reserved\. It is now invite-only\.$/,
  );
  // The next command leaves that name out, as does the next time one is suggested.
  assert.match(field(r.out, "next") ?? "", /--public again updates this link/);
  assert.equal(cloudState().pages[abs].byline, undefined);

  // A page that is open by link stays so.
  assert.equal((await cli(["publish", file, "--unlisted"])).code, 0);
  r = await cli(["publish", file, "--public"]);
  assert.equal(r.code, 1, r.out);
  assert.match(field(r.out, "error") ?? "", /It is now open to anyone with the link\.$/);
  assert.equal(field(r.out, "url"), `${CLOUD}/p/${id}`);
  assert.match(field(r.out, "access") ?? "", /^unlisted/);

  // A page that is public already stays so.
  stub.visibilityFails = null;
  assert.equal((await cli(["publish", file, "--public"])).code, 0);
  stub.visibilityFails = { status: 429, error: "too many changes" };
  r = await cli(["publish", file, "--public", "--by", "Ana"]);
  assert.equal(r.code, 1, r.out);
  assert.match(field(r.out, "error") ?? "", /^the page is published and public, but its name/);
  assert.equal(field(r.out, "url"), `${CLOUD}/read/${id}`);
});

test("--public sends the visibility call once more after a 5xx or a lost connection", async () => {
  const file = path.join(WORK, "public-again.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  const down = { status: 503, error: "down" };
  for (const [fails, calls, error] of [
    [down, 2, /published but not public: .* answered 503: down\. It is now invite-only\.$/],
    [{ status: 429, error: "too many changes" }, 1, /not public: .* answered 429/],
    [{ ...down, once: true }, 2, null],
    [{ status: 0, error: "", once: true }, 2, null],
  ] as const) {
    stub.requests.length = 0;
    stub.visibilityFails = fails;
    const r = await cli(["publish", file, "--public"]);
    assert.equal(r.code, error ? 1 : 0, r.out);
    if (error) assert.match(field(r.out, "error") ?? "", error);
    assert.equal(stub.requests.filter((q) => q.endsWith("/visibility")).length, calls);
  }
});

test("--public when a newer version was published meanwhile: it says so, and not how that one is published", async () => {
  const file = path.join(WORK, "overtaken.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  stub.visibilityFails = { status: 409, error: "this page has a newer version" };
  const r = await cli(["publish", file, "--public"]);
  assert.equal(r.code, 1, r.out);
  assert.match(
    field(r.out, "error") ?? "",
    /^a newer version of this page was published meanwhile, so this one was not made public\./,
  );
  assert.equal(field(r.out, "access"), undefined);
});

test("--public without a word on whether it worked: the page may be public, and how to check and undo it", async () => {
  const file = path.join(WORK, "maybe-public.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  stub.visibilityFails = { status: 503, error: "down" };
  stub.thenListFails = true;
  const unknown = async () => {
    const r = await cli(["publish", file, "--public"]);
    assert.equal(r.code, 1, r.out);
    const { id } = cloudState().pages[fs.realpathSync(file)];
    const error = field(r.out, "error") ?? "";
    assert.match(error, /^the page is published and may be public: the service did not say/);
    assert.match(error, /`austere-axi publish list` shows whether it is/);
    assert.match(error, /Publish it again as invite-only to make it private/);
    assert.equal(field(r.out, "url"), `${CLOUD}/p/${id}`);
    for (const guess of ["access", "expires"]) assert.equal(field(r.out, guess), undefined);
  };
  await unknown();
  // The same for a page that was public before.
  stub.visibilityFails = null;
  stub.thenListFails = false;
  assert.equal((await cli(["publish", file, "--public"])).code, 0);
  stub.requests.length = 0;
  stub.visibilityFails = { status: 503, error: "down" };
  stub.thenListFails = true;
  await unknown();
});

test("publish login prints the page's single-use owner sign-in link; an unpublished file or extra argument is an error", async () => {
  const file = path.join(WORK, "mine.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  let r = await cli(["publish", "login", file]);
  assert.equal(r.code, 1);
  assert.match(r.out, /has not been published from this machine/);
  assert.ok(
    !stub.requests.some((x) => x.includes("/login")),
    "nothing is asked before the page is published",
  );

  assert.equal((await cli(["publish", file])).code, 0);
  const id = cloudState().pages[fs.realpathSync(file)].id;
  r = await cli(["publish", "login", file]);
  assert.equal(r.code, 0, r.out);
  assert.ok(stub.requests.includes(`POST /api/pages/${id}/login`), stub.requests.join("\n"));
  assert.equal(field(r.out, "url"), `${CLOUD}/p/${id}?login=${"c0de_".padEnd(43, "x")}`);
  assert.match(field(r.out, "expires") ?? "", /after one use, or in 60s/);

  r = await cli(["publish", "login", file, "extra"]);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /login takes one file/);
});

test("invite flags are checked before any request; a failed grant still records the published page", async () => {
  const file = path.join(WORK, "flags.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  for (const [args, msg] of [
    [["--expires", "7d"], /--expires applies to the invites of this publish/],
    [["--invite", "Ana", "--expires", "soon"], /use a duration like 30m, 12h, 7d or 2w/],
    [["--invite", "  "], /must be 1-40 characters/],
    [["--invite", "N".repeat(41)], /must be 1-40 characters/],
    // The schema counts UTF-16 units: 21 emoji are 42, which the service would refuse after the publish.
    [["--invite", "😀".repeat(21)], /must be 1-40 characters/],
    // An agent session's signature: the reviewer's notes would read as that session's own.
    [["--invite", "Agent (claude x)"], /reserved for agents/],
    [["--invite", " agent"], /reserved for agents/],
  ] as const) {
    const r = await cli(["publish", file, ...args]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, msg);
  }
  assert.deepEqual(stub.requests, []);
  assert.match(
    (await cli(["publish", "invites", file])).out,
    /has not been published from this machine/,
  );

  stub.ackError = { code: "invalid", message: "grant.tokenHash belongs to another invite" };
  stub.ackErrorOn = "grant";
  let r = await cli(["publish", file, "--invite", "Ana"]);
  assert.equal(r.code, 1);
  assert.ok(
    r.out.includes("rejected grant Ana: invalid: grant.tokenHash belongs to another invite"),
    r.out,
  );
  const id = cloudState().pages[fs.realpathSync(file)].id;
  r = await cli(["publish", file, "--invite", "Ana"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(field(r.out, "status"), "updated");
  assert.equal(cloudState().pages[fs.realpathSync(file)].id, id);
});

test("invite edge cases: special names keep their link, missing sources can still revoke, re-grants elsewhere hide stale links, dead invites warn", async () => {
  const file = path.join(WORK, "edge.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  const abs = fs.realpathSync(file);
  const emoji = "😀".repeat(20); // 40 UTF-16 units: the limit

  // "__proto__" and "constructor" are names like any other: saved, and re-sent with the same link.
  let r = await cli([
    "publish",
    file,
    "--invite",
    "__proto__",
    "--invite",
    "constructor",
    "--invite",
    emoji,
  ]);
  assert.equal(r.code, 0, r.out);
  const first = links(r.out);
  assert.deepEqual(Object.keys(first), ["__proto__", "constructor", emoji]);
  assert.deepEqual(
    Object.keys(cloudState().pages[abs].invites).sort(),
    ["__proto__", "constructor", emoji].sort(),
  );
  r = await cli(["publish", file, "--invite", "__proto__", "--invite", "constructor"]);
  assert.equal(r.code, 0, r.out);
  // Entries, not object literals: `{ __proto__: … }` would set a prototype instead of a key.
  assert.deepEqual(Object.entries(links(r.out)), [
    ["__proto__", first["__proto__"]],
    ["constructor", first["constructor"]],
  ]);
  const id = cloudState().pages[abs].id;
  const acl = stub.pages.get(id)!.acl;

  // Another machine re-grants "constructor" (a new token): this machine no longer shows its old link.
  const other = acl.get("constructor")!;
  acl.set("constructor", {
    row: {
      ...other.row,
      grantedAt: other.row.grantedAt + 1,
      grant: "x".repeat(16),
      seq: ++stub.seq,
    },
    tokenHash: "x".repeat(43),
  });
  r = await cli(["publish", "invites", file]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(Object.entries(links(r.out)).sort(), [
    ["__proto__", first["__proto__"]],
    [emoji, first[emoji]],
  ]);
  assert.match(r.out, /- name: constructor\n\s+status: live\n/);

  // The source is gone: invites and revoke still work from the saved page entry.
  fs.renameSync(file, `${file}.moved`);
  try {
    r = await cli(["publish", "revoke", file, "constructor"]);
    assert.equal(r.code, 0, r.out);
    assert.equal(field(r.out, "status"), "revoked");
    r = await cli(["publish", "invites", file]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /- name: constructor\n\s+status: revoked\n/);
  } finally {
    fs.renameSync(`${file}.moved`, file);
  }

  // Every saved invite is revoked or expired: a publish without --invite warns that nobody can open the page.
  acl.get("__proto__")!.row.expiresAt = Date.now() - 1;
  acl.get(emoji)!.row.revoked = true;
  r = await cli(["publish", file]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Nobody can open this page yet/);
});

test("invites: the link shows only for the token the name has now, also when rows are lost or a re-grant races the pull", async () => {
  const file = path.join(WORK, "grant-id.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  // An unlisted, auto page: the suggested commands must keep both, or they would close the open link.
  let r = await cli(["publish", file, "--invite", "Ana", "--unlisted", "--auto"]);
  assert.equal(r.code, 0, r.out);
  const ana = links(r.out).Ana;
  const id = cloudState().pages[fs.realpathSync(file)].id;
  const acl = stub.pages.get(id)!.acl;
  assert.equal(
    acl.get("Ana")!.row.grant,
    grantId(acl.get("Ana")!.tokenHash),
    "the row names its token by a hash prefix",
  );

  // Ben new, but the socket drops before the rows come back: the link is still the live one.
  stub.closeBeforePull = true;
  r = await cli(["publish", file, "--invite", "Ben", "--unlisted", "--auto"]);
  assert.equal(r.code, 0, r.out);
  const ben = links(r.out).Ben;
  r = await cli(["publish", "invites", file]);
  assert.deepEqual(links(r.out), { Ana: ana, Ben: ben });

  // Another machine re-grants Ana between this run's ack and its pull: this machine's link is dead.
  stub.regrantBeforePull = "Ana";
  r = await cli(["publish", file, "--invite", "Ana", "--unlisted", "--auto"]);
  assert.equal(r.code, 0, r.out);
  r = await cli(["publish", "invites", file]);
  assert.deepEqual(links(r.out), { Ben: ben });
  // Output values are JSON-quoted when they hold quotes or backslashes (a Windows path does): decode before matching.
  const raw = /- name: Ana\n\s+status: live\n\s+note: (.*)\n/.exec(r.out)?.[1] ?? "";
  const note = raw.startsWith('"') ? (JSON.parse(raw) as string) : raw;
  const again =
    /^granted again from another machine, which has the link; austere-axi publish (.+) --auto --unlisted --invite Ana makes this machine's link the live one again/.exec(
      note,
    );
  assert.ok(again, note);
  assert.match(again[1], /grant-id\.html"?$/);
  assert.match(
    field(r.out, "next") ?? "",
    /grant-id\.html"? --auto --unlisted --invite <name> adds one/,
  );
});

test("a pull cut off after the page row leaves the invite count unknown: no false nobody-can-open warning", async () => {
  const file = path.join(WORK, "split-pull.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  assert.equal((await cli(["publish", file, "--invite", "Ana"])).code, 0);
  // The page row arrives with more:true, then the socket drops before the invites.
  stub.splitPull = true;
  const r = await cli(["publish", file]);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /Nobody can open/);
});

test(
  "revoke and invites find a deleted file published through a symlinked folder",
  { skip: process.platform === "win32" && "symlinks need privileges" },
  async () => {
    const real = fs.mkdtempSync(path.join(os.tmpdir(), "austere-publish-real-"));
    const link = path.join(WORK, `linked-${process.pid}`);
    fs.symlinkSync(real, link, "dir");
    try {
      const file = path.join(link, "plan.html");
      fs.writeFileSync(file, page('root = TextContent("x")'));
      assert.equal((await cli(["publish", file, "--invite", "Ana"])).code, 0);
      fs.rmSync(path.join(real, "plan.html"));
      let r = await cli(["publish", "invites", file]);
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /- name: Ana\n\s+status: live/);
      r = await cli(["publish", "revoke", file, "Ana"]);
      assert.equal(r.code, 0, r.out);
      assert.equal(field(r.out, "status"), "revoked");
    } finally {
      fs.rmSync(link, { force: true });
      fs.rmSync(real, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  },
);

// ── bundling ──

test("bundling: bundled packs get /rt/ tags after the runtime; relative images are inlined, unsafe ones are errors", () => {
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  fs.mkdirSync(path.join(WORK, "img"), { recursive: true });
  fs.writeFileSync(path.join(WORK, "img", "shot.png"), png);
  const abs = path.join(WORK, "flow.html");
  const out = bundlePage(
    abs,
    page('root = Stack([i, p])\ni = Image("Shot", "img/shot.png")\np = Progress(40)'),
  );
  const tags = [...out.html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tags, [`/rt/${VERSION}/austere.js`, `/rt/${VERSION}/packs/shadcn.js`]);
  assert.ok(out.html.includes(`Image("Shot", "data:image/png;base64,${png.toString("base64")}")`));
  assert.equal(out.images, 1);
  assert.equal(out.sha256, sha256(out.html));
  assert.equal(out.title, "Plan");

  assert.throws(
    () => bundlePage(abs, page('root = Image("x", "../outside.png")')),
    /outside the page's folder/,
  );
  assert.throws(
    () => bundlePage(abs, page('root = Image("x", "img/.hidden.png")')),
    /hidden files/,
  );
  assert.throws(() => bundlePage(abs, page('root = Image("x", "img/none.png")')), /no such file/);

  // Path-like text that is not an Image src stays text.
  const text =
    'root = Stack([t, c])\nt = FileTree(["img/shot.png", "src/missing.png"])\nc = CodeBlock("js", "Image(\\"x\\", \\"./logo.svg\\")")';
  assert.equal(bundlePage(abs, page(text)).images, 0);

  // A symlink beside the page that leads out of its folder is refused, as the local server refuses to serve it.
  if (process.platform !== "win32") {
    const secret = path.join(WORK, "..", `austere-publish-secret-${process.pid}.txt`);
    fs.writeFileSync(secret, "SECRET");
    fs.symlinkSync(secret, path.join(WORK, "img", "leak.png"));
    try {
      assert.throws(
        () => bundlePage(abs, page('root = Image("x", "img/leak.png")')),
        /outside the page's folder/,
      );
    } finally {
      fs.rmSync(secret, { force: true });
    }
  }
});

test("bundling: installed packs are objects named by SHA-256 and tagged /pk/; missing, mismatched or stale packs are errors", () => {
  const code = "/* pack */ AustereAxi.registerPack({});\n";
  const dir = path.join(STATE, "packs", "@acme+charts@1.2.0");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "pack.js"), code);
  fs.writeFileSync(
    path.join(dir, "catalog.json"),
    JSON.stringify({
      format: 1,
      pack: "@acme/charts",
      version: "1.2.0",
      groups: [],
      components: [],
    }),
  );
  fs.writeFileSync(
    path.join(STATE, "packs.json"),
    JSON.stringify({
      format: 1,
      packs: { "@acme/charts": { version: "1.2.0", integrity: "sha384-x", source: "folder" } },
    }),
  );
  try {
    const meta = (spec: string) => `<meta name="austere-packs" content="${spec}">\n`;
    const out = bundlePage(
      path.join(WORK, "c.html"),
      page('root = TextContent("x")', meta("@acme/charts@1.2.0 sha384-x")),
    );
    assert.deepEqual(out.packs, [
      { sha256: sha256(code), name: "@acme/charts", version: "1.2.0", code },
    ]);
    assert.ok(
      out.html.includes(
        `<script src="/rt/${VERSION}/austere.js"></script>\n<script src="/pk/${sha256(code)}.js"></script>`,
      ),
    );
    assert.ok(
      out.html.includes(meta("@acme/charts@1.2.0 sha384-x").trim()),
      "the page's declaration stays",
    );

    const x = 'root = TextContent("x")';
    assert.throws(
      () => bundlePage("/x.html", page(x, meta("@acme/other@1.0.0"))),
      /@acme\/other@1\.0\.0 is not installed/,
    );
    assert.throws(
      () => bundlePage("/x.html", page(x, meta("@acme/charts@2.0.0"))),
      /1\.2\.0 is installed/,
    );
    assert.throws(
      () => bundlePage("/x.html", page(x, meta("@acme/charts@1.2.0 sha384-other"))),
      /does not match the page's hash/,
    );
  } finally {
    fs.rmSync(path.join(STATE, "packs"), { recursive: true, force: true });
    fs.rmSync(path.join(STATE, "packs.json"), { force: true });
  }
});

// ── nothing else talks to the service ──

test("poll and feedback make no request to the service when nothing is published", async () => {
  const state = tmp("austere-publish-quiet-");
  cloudOn(state);
  const port = await freePort();
  const file = path.join(WORK, "quiet.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  const env = {
    ...BASE_ENV,
    AUSTERE_AXI_STATE_DIR: state,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_CLOUD_URL: CLOUD,
  };
  const run = (...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn(process.execPath, ["src/cli/main.ts", ...args], { env });
      let out = "";
      child.stdout.on("data", (c: Buffer) => (out += c));
      child.on("close", (code) => resolve({ code, out }));
    });
  try {
    let r = await run(file, "--no-open");
    assert.equal(r.code, 0, r.out);
    const id = (/\/s\/([\w-]+)/.exec(r.out) as RegExpExecArray)[1];
    const sent = await fetch(`http://127.0.0.1:${port}/s/${id}/send`, {
      method: "POST",
      headers: {
        ...ownerHeaders(state),
        host: `127.0.0.1:${port}`,
        origin: `http://127.0.0.1:${port}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ items: [{ kind: "message", text: "hi" }] }),
    });
    assert.equal(sent.status, 200);
    r = await run("poll", file);
    assert.match(r.out, /message: hi/);
    r = await run("feedback", file, "--all");
    assert.equal(r.code, 0, r.out);
    assert.equal(fs.existsSync(path.join(state, "cloud.json")), false);
    assert.deepEqual(stub.requests, []);
  } finally {
    await run("stop");
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("cloud off (the default): publish and clone refuse before any request, and a published page does not sync until cloud on", async () => {
  const state = tmp("austere-publish-off-");
  const port = await freePort();
  const file = path.join(WORK, "off.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  const run = (...args: string[]) =>
    cli(args, { AUSTERE_AXI_STATE_DIR: state, AUSTERE_AXI_PORT: String(port) });
  try {
    for (const args of [["publish", file], ["clone"], ["cloud", "whoami"]]) {
      const r = await run(...args);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /cloud features are off/);
    }
    assert.deepEqual(stub.requests, []);
    assert.equal(fs.existsSync(path.join(state, "cloud.json")), false, "nothing is written either");

    let r = await run("cloud", "on");
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /cloud: on/);
    assert.match(
      r.out,
      /^next: austere-axi cloud login$/m,
      "on but not signed in: cloud on names the next step",
    );
    signIn(state);
    r = await run("publish", file);
    assert.equal(r.code, 0, r.out);
    r = await run("cloud", "off");
    assert.match(r.out, /cloud: off/);
    assert.match(r.out, /^published: 1$/m);

    // Off: the server holds no socket to the published page, even for feedback, which pulls when on.
    stub.requests.length = 0;
    r = await run(file, "--no-open");
    assert.equal(r.code, 0, r.out);
    r = await run("feedback", file, "--all");
    assert.equal(r.code, 0, r.out);
    assert.match((await run("cloud", "status")).out, /cloud: off/);
    assert.deepEqual(stub.requests, []);

    // On again: the same feedback pulls the hosted page.
    await run("cloud", "on");
    r = await run("feedback", file, "--all");
    assert.equal(r.code, 0, r.out);
    assert.ok(
      (stub.requests as string[]).some((q) => q.startsWith("ws pull")),
      stub.requests.join("\n"),
    );
  } finally {
    await run("stop");
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("not signed in: every owner command refuses before any request, a pre-0.17 owner token too; help leaves publish and clone out until cloud login", async () => {
  const state = tmp("austere-publish-anon-");
  const file = path.join(WORK, "anon.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  const abs = fs.realpathSync(file);
  const run = (...args: string[]) => cli(args, { AUSTERE_AXI_STATE_DIR: state });
  try {
    // Cloud off: help shows the sign-in line; `cloud login` itself then says to turn cloud on.
    let r = await run("--help");
    assert.doesNotMatch(r.out, /austere-axi publish/);
    assert.match(
      r.out,
      /austere-axi cloud login +sign in to share pages, only when the user asks$/m,
    );

    // Cloud on, with only an owner token from an older version: still not signed in.
    cloudOn(state);
    const entry = { id: "p".repeat(22), auto: false, unlisted: false, presence: true, invites: {} };
    fs.writeFileSync(
      path.join(state, "cloud.json"),
      JSON.stringify({ url: CLOUD, token: "t".repeat(43), pages: { [abs]: entry } }),
      { mode: 0o600 },
    );
    r = await run("--help");
    assert.doesNotMatch(r.out, /austere-axi publish/);
    assert.match(
      r.out,
      /austere-axi cloud login +sign in to share pages, only when the user asks$/m,
    );
    r = await run("help", "all");
    assert.doesNotMatch(r.out, /^ {2}austere-axi (publish|clone)\b/m);
    assert.match(r.out, /^ {2}austere-axi cloud on/m);
    r = await run("publish", "--help");
    assert.equal(r.code, 0, r.out);
    assert.match(
      r.out,
      /NOT SIGNED IN\n {2}publish needs the hosted service's account on this machine: austere-axi cloud login/,
    );

    const owner = [
      ["publish", file],
      ["publish", file, "--invite", "Ana"],
      ["publish", "list"],
      ["publish", "invites", file],
      ["publish", "revoke", file, "Ana"],
      ["publish", "login", file],
      ["publish", "rm", file],
      ["publish", "rm", entry.id],
      ["clone"],
      ["clone", entry.id, path.join(WORK, "anon-clone.html")],
    ];
    for (const args of owner) {
      r = await run(...args);
      assert.equal(r.code, 1, `${args.join(" ")}: ${r.out}`);
      assert.match(
        r.out,
        /not signed in to the hosted service: run `austere-axi cloud login` first/,
        args.join(" "),
      );
      assert.match(r.out, /^code: login_required$/m, args.join(" "));
      assert.match(r.out, /^next: austere-axi cloud login$/m, args.join(" "));
    }
    assert.deepEqual(stub.requests, [], "nothing reaches the service, not even POST /api/owners");
    assert.equal(fs.existsSync(path.join(WORK, "anon-clone.html")), false);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(state, "cloud.json"), "utf8")),
      { url: CLOUD, token: "t".repeat(43), pages: { [abs]: entry } },
      "cloud.json is left alone",
    );

    // Signed in: publish and clone are back in help.
    signIn(state, { pages: { [abs]: entry } });
    r = await run("--help");
    assert.match(r.out, /^ {2}austere-axi publish <file> +hosted share link/m);
    assert.doesNotMatch(r.out, /sign in to share pages/);
    r = await run("help", "all");
    assert.match(r.out, /^ {2}austere-axi clone /m);
    r = await run("publish", "--help");
    assert.doesNotMatch(r.out, /NOT SIGNED IN/);
  } finally {
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

// ── the hub's Publish button: /hub/api/page/<id>/publish, /hosted, /hosted/revoke and the Hosted pages setting ──

test("hub publish: Hosted pages defaults from the account at first read, gates the route (not the CLI), and the routes are the owner's only", async () => {
  const state = tmp("austere-publish-hub-");
  cloudOn(state);
  signIn(state);
  const port = await freePort();
  fs.writeFileSync(path.join(WORK, "hub-publish.html"), page('root = TextContent("x")'));
  const file = fs.realpathSync(path.join(WORK, "hub-publish.html"));
  const env = {
    ...BASE_ENV,
    AUSTERE_AXI_STATE_DIR: state,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_CLOUD_URL: CLOUD,
  };
  const run = (...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn(process.execPath, ["src/cli/main.ts", ...args], { env });
      let out = "";
      child.stdout.on("data", (c: Buffer) => (out += c));
      child.stderr.on("data", (c: Buffer) => (out += c));
      child.on("close", (code) => resolve({ code, out }));
    });
  const same = { origin: `http://127.0.0.1:${port}` };
  const call = (
    method: string,
    route: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; data: string }> =>
    new Promise((resolve, reject) => {
      const r = http.request(
        {
          host: "127.0.0.1",
          port,
          method,
          path: route,
          headers: {
            "content-type": "application/json",
            host: `127.0.0.1:${port}`,
            ...ownerHeaders(state),
            ...same,
            ...headers,
          },
        },
        (res) => {
          let data = "";
          res.on("data", (c) => (data += c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, data }));
        },
      );
      r.on("error", reject);
      r.end(body === undefined ? undefined : JSON.stringify(body));
    });
  try {
    let r = await run(file, "--no-open");
    assert.equal(r.code, 0, r.out);
    const id = (/\/s\/([\w-]+)/.exec(r.out) as RegExpExecArray)[1];
    const publishRoute = `/hub/api/page/${id}/publish`;

    // First read: a machine that holds an account starts on, and the value is stored (signing out later does not flip it).
    const settings = async () => JSON.parse((await call("GET", "/hub/api/settings")).data).cloud;
    assert.equal((await settings()).hosted_pages, true);
    fs.writeFileSync(path.join(state, "cloud.json"), JSON.stringify({ url: CLOUD, pages: {} }));
    assert.equal((await settings()).hosted_pages, true, "stored at first read");
    signIn(state);

    // The owner's only: no cookie, another site.
    const nobody = { cookie: "", "x-austere-key": "" };
    for (const route of [publishRoute, `/hub/api/page/${id}/hosted/revoke`])
      for (const extra of [nobody, { origin: "https://evil.example" }] as Record<string, string>[])
        assert.equal((await call("POST", route, { invite: ["Ana"] }, extra)).status, 403, route);
    assert.equal((await call("GET", `/hub/api/page/${id}/hosted`, undefined, nobody)).status, 403);
    assert.equal(
      (
        await call("GET", `/hub/api/page/${id}/hosted`, undefined, {
          origin: "https://evil.example",
        })
      ).status,
      403,
    );
    assert.deepEqual(stub.requests, [], "no refusal reaches the service");

    // Off: the route refuses before any request; the CLI's publish is not affected.
    let off = await call("POST", "/hub/api/settings/hosted-pages", { on: false });
    assert.equal(off.status, 200, off.data);
    assert.equal((await settings()).hosted_pages, false);
    off = await call("POST", publishRoute, { invite: ["Ana"] });
    assert.equal(off.status, 409);
    assert.equal(JSON.parse(off.data).code, "hosted_pages_off");
    assert.deepEqual(stub.requests, []);
    assert.equal((await call("POST", "/hub/api/settings/hosted-pages", { on: "yes" })).status, 400);
    r = await run("publish", file);
    assert.equal(r.code, 0, r.out);
    assert.equal((await call("POST", "/hub/api/settings/hosted-pages", { on: true })).status, 200);
    assert.equal((await settings()).hosted_pages, true);

    // On: the same path as the CLI. The page is already published (updated); invites and options pass through.
    stub.requests.length = 0;
    assert.equal(
      (await call("POST", publishRoute, { invite: [3] })).status,
      400,
      "bad input is refused before any request",
    );
    assert.equal(
      (await call("POST", publishRoute, { expires: "7d" })).status,
      400,
      "--expires needs an invite",
    );
    assert.deepEqual(stub.requests, []);
    const pub = await call("POST", publishRoute, {
      invite: ["Ana"],
      expires: "7d",
      auto: true,
      unlisted: true,
    });
    assert.equal(pub.status, 200, pub.data);
    const done = JSON.parse(pub.data);
    const entry = (JSON.parse(fs.readFileSync(path.join(state, "cloud.json"), "utf8")) as CloudJson)
      .pages[file];
    assert.equal(done.ok, true);
    assert.equal(done.updated, true);
    assert.equal(done.url, `${CLOUD}/p/${entry.id}`);
    assert.deepEqual([done.unlisted, done.auto, done.presence], [true, true, true]);
    assert.equal(done.invites.length, 1);
    assert.equal(done.invites[0].name, "Ana");
    assert.equal(done.invites[0].link, `${CLOUD}/p/${entry.id}#i=${entry.invites.Ana.token}`);
    assert.ok(done.invites[0].expires_at > Date.now());
    assert.equal(stub.publishes.at(-1)?.unlisted, true);
    assert.equal(stub.publishes.at(-1)?.auto, true);
    assert.ok(!pub.data.includes(ownerKey(state)), "the owner key is not in the answer");

    // The link and its invites; revoke one.
    const hostedAnswer = await call("GET", `/hub/api/page/${id}/hosted`);
    assert.ok(!hostedAnswer.data.includes(ownerKey(state)), "nor in the hosted answer");
    let hosted = JSON.parse(hostedAnswer.data);
    assert.equal(hosted.signed_in, true);
    assert.equal(hosted.hosted_pages, true);
    assert.equal(hosted.hosted.id, entry.id);
    assert.equal(hosted.hosted.url, `${CLOUD}/p/${entry.id}`);
    assert.deepEqual(
      hosted.hosted.invites.map((i: { name: string; status: string; link: string | null }) => [
        i.name,
        i.status,
        i.link,
      ]),
      [["Ana", "live", done.invites[0].link]],
    );
    const gone = await call("POST", `/hub/api/page/${id}/hosted/revoke`, { name: "Ana" });
    assert.equal(gone.status, 200, gone.data);
    assert.deepEqual(JSON.parse(gone.data), { ok: true, name: "Ana" });
    assert.ok(!gone.data.includes(ownerKey(state)), "nor in the revoke answer");
    hosted = JSON.parse((await call("GET", `/hub/api/page/${id}/hosted`)).data);
    assert.deepEqual(
      hosted.hosted.invites.map((i: { status: string; link: string | null }) => [i.status, i.link]),
      [["revoked", null]],
    );
    assert.equal((await call("POST", `/hub/api/page/${id}/hosted/revoke`, {})).status, 400);
    assert.ok(!JSON.stringify(stub.wire).includes(ownerKey(state)), "the owner key never leaves");

    // Public: the form's third choice. The answers hold the /read link.
    for (const bad of [
      { public: true, auto: true },
      { public: true, invite: ["Ben"] },
      { byline: "Ana" },
      { public: "yes" },
    ])
      assert.equal((await call("POST", publishRoute, bad)).status, 400, JSON.stringify(bad));
    const open = await call("POST", publishRoute, { public: true, byline: "Ana" });
    assert.equal(open.status, 200, open.data);
    const opened = JSON.parse(open.data);
    assert.deepEqual([opened.public, opened.public_error], [true, null]);
    assert.equal(opened.url, `${CLOUD}/read/${entry.id}`);
    assert.deepEqual(stub.visibility.at(-1), {
      visibility: "public",
      byline: "Ana",
      html: stub.publishes.at(-1)?.html,
    });
    hosted = JSON.parse((await call("GET", `/hub/api/page/${id}/hosted`)).data).hosted;
    assert.deepEqual([hosted.public, hosted.url], [true, opened.url]);
    stub.visibilityFails = { status: 409, error: "this page has a newer version" };
    const overtaken = await call("POST", publishRoute, { public: true });
    assert.match(JSON.parse(overtaken.data).error, /^a newer version of this page was published/);
    stub.visibilityFails = null;
    assert.equal((await call("POST", publishRoute, {})).status, 200);
    stub.noPublicPages = true;
    const refusedPublic = JSON.parse((await call("POST", publishRoute, { public: true })).data);
    assert.deepEqual([refusedPublic.public, refusedPublic.unlisted], [false, false]);
    assert.match(refusedPublic.public_error, /published but not public: .* It is now invite-only/);
    assert.equal(refusedPublic.url, `${CLOUD}/p/${entry.id}`);
    stub.requests.length = 0;
    stub.thenListFails = true;
    const maybePublic = JSON.parse((await call("POST", publishRoute, { public: true })).data);
    assert.deepEqual([maybePublic.public, maybePublic.expires_at], [null, null]);
    assert.match(maybePublic.public_error, /may be public/);
    stub.thenListFails = false;

    // `auto` while an agent is attached: refused before any request, and the answer holds no key.
    assert.equal(
      (await call("POST", publishRoute, {})).status,
      200,
      "back to hold: attach may turn on",
    );
    assert.equal((await call("POST", `/s/${id}/attach`, { state: "on" })).status, 200);
    stub.requests.length = 0;
    const publishedBefore = stub.publishes.length;
    const attached = await call("POST", publishRoute, { auto: true });
    assert.equal(attached.status, 409, attached.data);
    assert.equal(JSON.parse(attached.data).code, "attach_on");
    assert.ok(!attached.data.includes(ownerKey(state)), "nor in an error answer");
    // An attached page keeps its page socket open (no device channel here) and pulls over it: that
    // is not the publish. Every other frame, a publish among them, still counts.
    assert.deepEqual(
      (stub.requests as string[]).filter(
        (r) => !/^WS \/api\/pages\/[^/]+\/sync$/.test(r) && !/^ws pull \d+$/.test(r),
      ),
      [],
    );
    assert.equal(stub.publishes.length, publishedBefore, "attach_on: the publish did not run");
    assert.equal((await call("POST", `/s/${id}/attach`, { state: "off" })).status, 200);

    // Attach turns on while the publish is in flight: the page IS published, and the answer says so with its link.
    stub.onRequest = async () => {
      assert.equal((await call("POST", `/s/${id}/attach`, { state: "on" })).status, 200);
    };
    const raced = await call("POST", publishRoute, { auto: true });
    assert.equal(raced.status, 409, raced.data);
    const racedBody = JSON.parse(raced.data);
    assert.equal(racedBody.code, "published_attach_on");
    assert.equal(typeof racedBody.url, "string");
    assert.ok(racedBody.url.startsWith(`${CLOUD}/p/`), racedBody.url);
    assert.ok(stub.publishes.length > publishedBefore, "published_attach_on: the publish ran");
    assert.ok(!raced.data.includes(ownerKey(state)), "nor in the race answer");
    assert.equal((await call("POST", `/s/${id}/attach`, { state: "off" })).status, 200);

    // The service failing is a 502 that carries its status.
    stub.fail = { status: 500, error: "boom" };
    const broken = await call("POST", publishRoute, {});
    assert.equal(broken.status, 502, broken.data);
    assert.equal(JSON.parse(broken.data).http, 500);

    // A page never published: nothing listed without asking the service; revoke says so.
    fs.writeFileSync(path.join(WORK, "hub-unpublished.html"), page('root = TextContent("y")'));
    const other = fs.realpathSync(path.join(WORK, "hub-unpublished.html"));
    r = await run(other, "--no-open");
    const otherId = (/\/s\/([\w-]+)/.exec(r.out) as RegExpExecArray)[1];
    stub.requests.length = 0;
    hosted = JSON.parse((await call("GET", `/hub/api/page/${otherId}/hosted`)).data);
    assert.equal(hosted.hosted, null);
    assert.deepEqual(stub.requests, []);
    const nope = await call("POST", `/hub/api/page/${otherId}/hosted/revoke`, { name: "Ana" });
    assert.equal(nope.status, 404);
    assert.equal(JSON.parse(nope.data).code, "not_published");
    assert.equal((await call("GET", "/hub/api/page/000000000000/hosted")).status, 404);

    // Cloud off: publish says so (409 cloud_off), nothing reaches the service.
    await run("cloud", "off");
    stub.requests.length = 0;
    const cloudOff = await call("POST", publishRoute, {});
    assert.equal(cloudOff.status, 409);
    assert.equal(JSON.parse(cloudOff.data).code, "cloud_off");
    assert.deepEqual(stub.requests, []);
  } finally {
    await run("stop");
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("hub publish: a machine with no account starts with Hosted pages off, and signing in later does not turn it on", async () => {
  const state = tmp("austere-publish-hub-anon-");
  cloudOn(state);
  const port = await freePort();
  const file = path.join(WORK, "hub-anon.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  const env = {
    ...BASE_ENV,
    AUSTERE_AXI_STATE_DIR: state,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_CLOUD_URL: CLOUD,
  };
  const run = (...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn(process.execPath, ["src/cli/main.ts", ...args], { env });
      let out = "";
      child.stdout.on("data", (c: Buffer) => (out += c));
      child.stderr.on("data", (c: Buffer) => (out += c));
      child.on("close", (code) => resolve({ code, out }));
    });
  const get = async () =>
    JSON.parse(
      await (
        await fetch(`http://127.0.0.1:${port}/hub/api/settings`, {
          headers: { ...ownerHeaders(state), host: `127.0.0.1:${port}` },
        })
      ).text(),
    ).cloud;
  try {
    const r = await run(file, "--no-open");
    assert.equal(r.code, 0, r.out);
    assert.equal((await get()).hosted_pages, false);
    signIn(state);
    assert.equal((await get()).hosted_pages, false, "only the user changes it now");

    // On by the user, but signed out: publish and revoke say login_required before any request; nothing is listed.
    const post = (route: string, body: unknown, extra: Record<string, string> = {}) =>
      fetch(`http://127.0.0.1:${port}${route}`, {
        method: "POST",
        headers: {
          ...ownerHeaders(state),
          host: `127.0.0.1:${port}`,
          origin: `http://127.0.0.1:${port}`,
          "content-type": "application/json",
          ...extra,
        },
        body: JSON.stringify(body),
      });
    fs.rmSync(path.join(state, "cloud.json"));
    assert.equal(
      (
        await post(
          "/hub/api/settings/hosted-pages",
          { on: true },
          { origin: "https://evil.example" },
        )
      ).status,
      403,
      "a foreign Origin cannot switch it",
    );
    assert.equal((await get()).hosted_pages, false);
    assert.equal((await post("/hub/api/settings/hosted-pages", { on: true })).status, 200);
    const id = (/\/s\/([\w-]+)/.exec(r.out) as RegExpExecArray)[1];
    for (const [route, body] of [
      [`/hub/api/page/${id}/publish`, {}],
      [`/hub/api/page/${id}/hosted/revoke`, { name: "Ana" }],
    ] as const) {
      const out = await post(route, body);
      assert.equal(out.status, 409, route);
      assert.equal(JSON.parse(await out.text()).code, "login_required", route);
    }
    const listed = await fetch(`http://127.0.0.1:${port}/hub/api/page/${id}/hosted`, {
      headers: { ...ownerHeaders(state), host: `127.0.0.1:${port}` },
    });
    assert.deepEqual(JSON.parse(await listed.text()), {
      hosted: null,
      hosted_pages: true,
      signed_in: false,
    });
    assert.deepEqual(stub.requests, []);
  } finally {
    await run("stop");
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("hub publish: a service that cannot be reached is a 502 with code unreachable", async () => {
  const state = tmp("austere-publish-hub-dead-");
  cloudOn(state);
  const dead = `http://127.0.0.1:${await freePort()}`;
  signIn(state, { url: dead });
  const port = await freePort();
  const file = path.join(WORK, "hub-dead.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  const env = {
    ...BASE_ENV,
    AUSTERE_AXI_STATE_DIR: state,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_CLOUD_URL: dead,
  };
  const run = (...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn(process.execPath, ["src/cli/main.ts", ...args], { env });
      let out = "";
      child.stdout.on("data", (c: Buffer) => (out += c));
      child.stderr.on("data", (c: Buffer) => (out += c));
      child.on("close", (code) => resolve({ code, out }));
    });
  try {
    const r = await run(file, "--no-open");
    assert.equal(r.code, 0, r.out);
    const id = (/\/s\/([\w-]+)/.exec(r.out) as RegExpExecArray)[1];
    const out = await fetch(`http://127.0.0.1:${port}/hub/api/page/${id}/publish`, {
      method: "POST",
      headers: {
        ...ownerHeaders(state),
        host: `127.0.0.1:${port}`,
        origin: `http://127.0.0.1:${port}`,
        "content-type": "application/json",
      },
      body: "{}",
    });
    assert.equal(out.status, 502);
    const answer = JSON.parse(await out.text());
    assert.equal(answer.code, "unreachable");
    assert.match(answer.error, /could not reach/);
  } finally {
    await run("stop");
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

const PUBLISH_TOOLS = [
  "publish",
  "publish_invites",
  "publish_revoke",
  "publish_login",
  "publish_list",
  "publish_rm",
];

interface McpTool {
  name: string;
  inputSchema: { properties: Record<string, { type: string }>; required?: string[] };
  annotations: { readOnlyHint: boolean; openWorldHint: boolean };
}

/** `austere-axi mcp` on a state dir, against the stub: tools/list and tools/call over stdio. */
function mcpServer(state: string) {
  const server = spawn(process.execPath, [path.resolve("src/cli/main.ts"), "mcp"], {
    env: { ...BASE_ENV, AUSTERE_AXI_STATE_DIR: state, AUSTERE_AXI_CLOUD_URL: CLOUD },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const waiting = new Map<number, (result: unknown) => void>();
  readline.createInterface({ input: server.stdout }).on("line", (line) => {
    const msg = JSON.parse(line) as { id: number; result: unknown };
    waiting.get(msg.id)?.(msg.result);
  });
  let nextId = 1;
  const rpc = (method: string, params: Record<string, unknown>) => {
    const id = nextId++;
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return new Promise<unknown>((resolve) => waiting.set(id, resolve));
  };
  return {
    list: async () => ((await rpc("tools/list", {})) as { tools: McpTool[] }).tools,
    call: async (name: string, args: Record<string, unknown>) => {
      const r = (await rpc("tools/call", { name, arguments: args })) as {
        isError: boolean;
        content: { text: string }[];
      };
      return { isError: r.isError, out: r.content[0].text };
    },
    close: async () => {
      const exited = new Promise((done) => server.once("exit", done));
      server.stdin.end();
      await exited;
    },
  };
}

test("over MCP: the publish tools are listed only with cloud on and signed in, as help lists publish", async () => {
  const off = tmp("austere-publish-mcp-off-");
  const signedOut = tmp("austere-publish-mcp-out-");
  cloudOn(signedOut);
  const offSignedIn = tmp("austere-publish-mcp-off-in-");
  signIn(offSignedIn);
  try {
    for (const state of [off, signedOut, offSignedIn]) {
      const server = mcpServer(state);
      try {
        const names = (await server.list()).map((x) => x.name);
        assert.ok(names.includes("patch"), state);
        assert.deepEqual(
          names.filter((n) => n.startsWith("publish")),
          [],
          state,
        );
        // Not listed, still not a way round the switch: the command refuses before any request.
        const r = await server.call("publish_list", {});
        assert.equal(r.isError, true, r.out);
        assert.match(r.out, state === signedOut ? /cloud login/ : /cloud features are off/);
      } finally {
        await server.close();
      }
    }
    assert.deepEqual(stub.requests, []);
  } finally {
    for (const dir of [off, signedOut, offSignedIn])
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("over MCP: the publish tools run publish, invites, login, revoke, list and rm; bad combinations are refused before any request", async () => {
  const file = path.join(WORK, "mcp.html");
  fs.writeFileSync(file, page('root = TextContent("x")'));
  const abs = fs.realpathSync(file);
  const { list, call, close } = mcpServer(STATE);
  try {
    // Signed in with cloud on: the publish tools are listed, read-only only where they change nothing.
    const tools = await list();
    const tool = (name: string) => tools.find((x) => x.name === name)!;
    assert.deepEqual(
      tools.map((x) => x.name).filter((n) => n.startsWith("publish")),
      PUBLISH_TOOLS,
    );
    for (const name of PUBLISH_TOOLS) {
      assert.equal(tool(name).annotations.openWorldHint, true, name);
      assert.equal(
        tool(name).annotations.readOnlyHint,
        name === "publish_invites" || name === "publish_list",
        name,
      );
    }
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(tool("publish").inputSchema.properties).map(([k, v]) => [k, v.type]),
      ),
      {
        file: "string",
        invite: "array",
        expires: "string",
        unlisted: "boolean",
        public: "boolean",
        by: "string",
        auto: "boolean",
        no_presence: "boolean",
        new: "boolean",
      },
    );
    assert.deepEqual(tool("publish").inputSchema.required, ["file"]);
    assert.deepEqual(tool("publish_revoke").inputSchema.required, ["file", "name"]);
    assert.deepEqual(Object.keys(tool("publish_rm").inputSchema.properties), ["file", "id"]);

    for (const [args, message] of [
      [{ file, public: true, invite: ["Ana"] }, /--public does not take --invite/],
      [{ file, public: true, auto: true }, /--public and --auto do not go together/],
      [{ file, by: "Ana" }, /--by is the name shown on a public page/],
      [{ file, invite: "Ana" }, /invite must be an array of strings/],
      [{ invite: ["Ana"] }, /file is required/],
    ] as const) {
      const r = await call("publish", args);
      assert.equal(r.isError, true, r.out);
      assert.match(r.out, message);
    }
    assert.match((await call("publish_revoke", { file })).out, /name is required/);
    assert.match((await call("publish_invites", {})).out, /file is required/);
    assert.match((await call("publish_login", { file: 1 })).out, /file is required/);
    assert.match((await call("publish_rm", {})).out, /pass the published file, or a page id/);
    assert.match((await call("publish_rm", { file, id: "x" })).out, /a file or an id, not both/);
    assert.match((await call("publish_list", { file })).out, /unknown argument: file/);
    assert.deepEqual(stub.requests, [], "refused before any request");

    let r = await call("publish", {
      file,
      invite: ["Ana", "Ben"],
      expires: "7d",
      no_presence: true,
    });
    assert.equal(r.isError, false, r.out);
    assert.equal(field(r.out, "status"), "published");
    assert.equal(field(r.out, "presence"), "off");
    const id = cloudState().pages[abs].id;
    assert.deepEqual(Object.keys(links(r.out)), ["Ana", "Ben"]);
    assert.equal(stub.publishes.at(-1)?.presence, false);

    r = await call("publish", { file, unlisted: true, auto: true });
    assert.equal(r.isError, false, r.out);
    assert.equal(field(r.out, "status"), "updated");
    assert.equal(field(r.out, "mode"), "auto");
    assert.equal(field(r.out, "url"), `${CLOUD}/p/${id}`);

    r = await call("publish_invites", { file });
    assert.equal(r.isError, false, r.out);
    assert.equal(r.out.match(/status: live/g)?.length, 2);

    r = await call("publish_login", { file });
    assert.equal(r.isError, false, r.out);
    assert.equal(field(r.out, "url"), `${CLOUD}/p/${id}?login=${"c0de_".padEnd(43, "x")}`);

    r = await call("publish_revoke", { file, name: "Ben" });
    assert.equal(r.isError, false, r.out);
    assert.equal(field(r.out, "status"), "revoked");
    assert.equal(stub.pages.get(id)!.acl.get("Ben")!.row.revoked, true);

    r = await call("publish_list", {});
    assert.equal(r.isError, false, r.out);
    assert.ok(r.out.includes(`id: ${id}`), r.out);

    r = await call("publish", { file, public: true, by: "Ana" });
    assert.equal(r.isError, false, r.out);
    assert.equal(field(r.out, "status"), "updated");
    assert.match(field(r.out, "access") ?? "", /^public/);
    assert.equal(stub.visibility.at(-1)?.visibility, "public");
    assert.equal(stub.visibility.at(-1)?.byline, "Ana");

    r = await call("publish", { file, new: true });
    assert.equal(r.isError, false, r.out);
    assert.equal(field(r.out, "status"), "published");
    const fresh = cloudState().pages[abs].id;
    assert.notEqual(fresh, id, "new makes another link");

    // The earlier page by its id, the current one by its file.
    r = await call("publish_rm", { id });
    assert.equal(r.isError, false, r.out);
    assert.equal(field(r.out, "status"), "removed");
    assert.equal(stub.pages.has(id), false);
    r = await call("publish_rm", { file });
    assert.equal(r.isError, false, r.out);
    assert.equal(field(r.out, "id"), fresh);
    assert.equal(cloudState().pages[abs], undefined);
    r = await call("publish_rm", { id: "not-a-page-id" });
    assert.equal(r.isError, true, r.out);
    assert.match(r.out, /is not a published file or a page id/);
  } finally {
    await close();
  }
});
