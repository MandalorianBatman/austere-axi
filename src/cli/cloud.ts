// Hosted share links on austere-cloud (docs/sync-protocol.md): `publish` and its owner
// socket, and cloud.json. The local server's sync peer (peer.ts) opens the same owner socket;
// nothing else talks to the service.
//
// A publish uploads the page HTML and its packs as SHA-256-addressed objects, then sends the
// `publish` mutation over the owner socket. Frames, mutations and rows come from the shared
// schema module (src/shared/sync.ts); nothing here redefines them.
//
// State: <state>/cloud.json (mode 0600)
//   { url, owner, account, pages: { "<absolute path>": { id, auto, unlisted, presence, byline?, invites: { "<name>": { token, expiresAt } } } } }
// Invite tokens are kept so a republish or `publish invites` can print the same links; the service
// only ever sees their SHA-256. `account` is the signed-in WorkOS account (`cloud login`): its access
// token is the only owner credential, so every owner command needs it. `owner` is the account (user
// id) the `pages` map belongs to: a login as another account starts the map over. The anonymous owner
// token of a version before 0.17 (`token`) is ignored and dropped at the next write; the service no
// longer accepts it, and its pages are taken down.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import WebSocket from "ws";
import { CDN_RUNTIME_URL, readArtifact, rewriteRuntime } from "./artifact.ts";
import { inlineImages } from "./export.ts";
import { previewImage } from "./render-check.ts";
import { agentSignature } from "./invites.ts";
import { VERSION, msEnv, stateDir } from "./paths.ts";
import { bundledPacks, implicitPacks, pagePacks } from "./packs.ts";
import {
  LIMITS,
  SYNC_VERSION,
  grantId,
  mutation,
  parseServerFrame,
  syncProtocols,
} from "../shared/sync.ts";
import type {
  AclRow,
  MutationArgs,
  MutationName,
  PackRef,
  PageRow,
  PullFrame,
  ReceivedFrame,
  Row,
  SyncError,
} from "../shared/sync.ts";

export const DEFAULT_CLOUD_URL = "https://austere.blundertech.com";

/** Page ids are 16 random bytes, base64url. */
export const PAGE_ID_RE = /^[A-Za-z0-9_-]{22}$/;

/** How long one socket exchange (handshake to the answer) may take. */
const SOCKET_TIMEOUT_MS = 30_000;

export function cloudUrl(): string {
  return (process.env.AUSTERE_AXI_CLOUD_URL || DEFAULT_CLOUD_URL).replace(/\/+$/, "");
}

export function cloudFile(): string {
  return path.join(stateDir(), "cloud.json");
}

export interface InviteEntry {
  token: string;
  expiresAt: number | null;
}

export interface PageEntry {
  id: string;
  auto: boolean;
  unlisted: boolean;
  presence: boolean;
  /** The name on a public page, so a suggested re-publish keeps it. Whether a page is public, only the service says. */
  byline?: string;
  invites: Record<string, InviteEntry>;
}

/** An invite name: 1–40 UTF-16 units after trimming, the shared schema's `LIMITS.nameChars`. */
const MAX_INVITE_NAME = LIMITS.nameChars;
const INVITE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export interface Account {
  /** The WorkOS client and API the service named at login (`GET /auth/config`); refreshes go there. */
  clientId: string;
  apiBase: string;
  accessToken: string;
  /** Works once: every refresh stores the new one. */
  refreshToken: string;
  user: { id: string; email: string; name: string };
}

export interface CloudState {
  url: string;
  /** The account (WorkOS user id) the pages map belongs to; "" when unknown. Written only by login. */
  owner: string;
  /** Written only by the account functions (login, logout, refresh) under the lock: `writeCloud` keeps the file's. */
  account: Account | null;
  pages: Record<string, PageEntry>;
}

/** `owner` of a pre-0.17 file whose pages an anonymous owner token published: no account holds them. */
const ANONYMOUS = "(anonymous)";

const str = (o: object, k: string): string | null =>
  k in o && typeof (o as Record<string, unknown>)[k] === "string"
    ? ((o as Record<string, unknown>)[k] as string)
    : null;

function accountOf(raw: unknown): Account | null {
  if (
    !raw ||
    typeof raw !== "object" ||
    !("user" in raw) ||
    !raw.user ||
    typeof raw.user !== "object"
  )
    return null;
  const [clientId, apiBase, accessToken, refreshToken] = [
    "clientId",
    "apiBase",
    "accessToken",
    "refreshToken",
  ].map((k) => str(raw, k));
  const [id, email, name] = ["id", "email", "name"].map((k) => str(raw.user as object, k));
  if (!clientId || !apiBase || !accessToken || !refreshToken || !id || !email) return null;
  return { clientId, apiBase, accessToken, refreshToken, user: { id, email, name: name ?? "" } };
}

/** cloud.json as written by writeCloud; anything malformed is dropped rather than trusted. */
export function readCloud(): CloudState {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(cloudFile(), "utf8"));
  } catch {
    // none yet, or unreadable: start empty
  }
  const state: CloudState = { url: "", owner: "", account: null, pages: {} };
  if (!raw || typeof raw !== "object") return state;
  if ("url" in raw && typeof raw.url === "string") state.url = raw.url;
  if ("account" in raw) state.account = accountOf(raw.account);
  // A file from before 0.17 names no owner: its pages are the signed-in account's, else the anonymous token's.
  if ("owner" in raw && typeof raw.owner === "string") state.owner = raw.owner;
  else if (state.account) state.owner = state.account.user.id;
  else if ("token" in raw && typeof raw.token === "string" && raw.token) state.owner = ANONYMOUS;
  const pages = "pages" in raw && raw.pages && typeof raw.pages === "object" ? raw.pages : {};
  for (const [file, e] of Object.entries(pages)) {
    if (!e || typeof e !== "object" || !("id" in e) || typeof e.id !== "string") continue;
    // Names are user text ("__proto__" included): a dictionary without a prototype stores any of them.
    const invites: Record<string, InviteEntry> = Object.create(null);
    const raw = "invites" in e && e.invites && typeof e.invites === "object" ? e.invites : {};
    for (const [name, i] of Object.entries(raw)) {
      if (
        !i ||
        typeof i !== "object" ||
        !("token" in i) ||
        typeof i.token !== "string" ||
        !INVITE_TOKEN_RE.test(i.token)
      )
        continue;
      const expiresAt = "expiresAt" in i && typeof i.expiresAt === "number" ? i.expiresAt : null;
      invites[name] = { token: i.token, expiresAt };
    }
    state.pages[file] = {
      id: e.id,
      auto: "auto" in e && e.auto === true,
      unlisted: "unlisted" in e && e.unlisted === true,
      presence: !("presence" in e && e.presence === false),
      byline: str(e, "byline") ?? undefined,
      invites,
    };
  }
  return state;
}

function writeFile(state: CloudState): void {
  const file = cloudFile();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Writes `state`, but the account and owner as the file has them: another process may have rotated its refresh token, or signed in, since `state` was read. */
export function writeCloud(state: CloudState): void {
  const cur = readCloud();
  writeFile({ ...state, account: cur.account, owner: cur.owner });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs `fn` holding `cloud.json.lock` (a directory), so two processes (a command and the local
 * server) never spend the same refresh token. A lock older than 30 s is taken as left behind.
 */
async function withCloudLock<T>(fn: () => Promise<T>): Promise<T> {
  const dir = `${cloudFile()}.lock`;
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      fs.mkdirSync(dir);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const age = Date.now() - (fs.statSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > 30_000) fs.rmSync(dir, { recursive: true, force: true });
      else if (Date.now() > deadline)
        throw new CloudError(`${dir} is held by another austere-axi; remove it if none is running`);
      else await sleep(50);
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Sets (or, with null, removes) the account in cloud.json, as a refresh or logout does; call under the lock. */
function saveAccount(account: Account | null): void {
  const cur = readCloud();
  cur.account = account;
  writeFile(cur);
}

export class CloudError extends Error {
  status: number | undefined;
  code: string | undefined;
  /** How many of a session's mutations were acked (applied) before it failed. */
  applied = 0;
  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// ── the switch ──

/**
 * <state>/settings.json: `{ "cloud": true }` turns the cloud features on (`publish`, `clone`,
 * `cloud login|whoami`, the server's sync peer). Off (false, no file, or an unreadable one) is the
 * default: only local features work and nothing here reaches the service. A file, not hub.db, because
 * cloud commands run without a server; Cloud features in Settings › About and `cloud on|off` write it through the server.
 */
export function settingsFile(): string {
  return path.join(stateDir(), "settings.json");
}

export function cloudEnabled(): boolean {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(settingsFile(), "utf8"));
    return !!raw && typeof raw === "object" && "cloud" in raw && raw.cloud === true;
  } catch {
    return false;
  }
}

export function setCloudEnabled(on: boolean): void {
  const file = settingsFile();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ cloud: on }, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** CloudError.code when the switch is off. */
export const CLOUD_OFF = "cloud_off";

/** CloudError.code when this machine is not signed in to the hosted service. */
export const LOGIN_REQUIRED = "login_required";

/** CloudError.code when the service cannot be reached at all (no HTTP status). */
export const UNREACHABLE = "unreachable";

const NOT_SIGNED_IN =
  "not signed in to the hosted service: run `austere-axi cloud login` first (once per machine), then try again";

/** Every request and socket to the service goes through here first. */
export function requireCloud(): void {
  if (!cloudEnabled())
    throw new CloudError(
      "cloud features are off, so only local review works: turn them on in Settings › About (Cloud features), or run `austere-axi cloud on`",
      undefined,
      CLOUD_OFF,
    );
}

/** The state for the current service URL. A credential belongs to one service, so another URL is an error, not a silent mix. */
function stateFor(url: string): CloudState {
  requireCloud();
  const state = readCloud();
  if (state.account && state.url && state.url !== url) {
    throw new CloudError(
      `${cloudFile()} holds an account for ${state.url}, not ${url}. Set AUSTERE_AXI_CLOUD_URL=${state.url}, use another AUSTERE_AXI_STATE_DIR for ${url}, or, if ${state.url} is gone, move ${cloudFile()} aside to start over on ${url}.`,
    );
  }
  state.url = url;
  return state;
}

/** The state for an owner command: the account is the only credential, so a machine that is not signed in stops here, before any request. */
function ownerState(url: string): CloudState {
  const state = stateFor(url);
  if (!state.account) throw new CloudError(NOT_SIGNED_IN, undefined, LOGIN_REQUIRED);
  return state;
}

// ── bundling ──

export interface UploadPack extends PackRef {
  code: string;
}

export interface Bundle {
  html: string;
  /** SHA-256 (hex) of the UTF-8 html: the object the `publish` mutation names. */
  sha256: string;
  title: string;
  packs: UploadPack[];
  images: number;
}

export function sha256Hex(data: string | Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/**
 * What `publish` uploads for a page: the runtime tag pointed at the service's pinned runtime,
 * bundled packs tagged from there too, installed packs as content-addressed objects, and relative
 * images inlined by the rules `export` uses. Everything else stays byte for byte.
 * @param abs absolute path of the page
 * @param version the CLI version the service serves the runtime for
 */
export function bundlePage(abs: string, html: string, version = VERSION): Bundle {
  const art = readArtifact(html);
  if (art.program == null) throw new CloudError('no <script type="text/openui"> block');

  const bundledNames = new Set(bundledPacks().map((p) => p.name));
  const pp = pagePacks(html);
  const problems = [
    ...pp.missing
      .filter((p) => !bundledNames.has(p.name))
      .map(
        (p) =>
          `${p.name}@${p.version} is not installed (austere-axi components add ${p.name}@${p.version})`,
      ),
    ...pp.mismatched.map(
      (p) =>
        `${p.name}@${p.version} is declared, but ${p.installedVersion} is installed (austere-axi check --fix)`,
    ),
    ...pp.stale.map(
      (p) =>
        `${p.name}@${p.version}: the installed build does not match the page's hash (austere-axi check --fix)`,
    ),
  ];
  if (problems.length)
    throw new CloudError(
      `the hosted page cannot load its packs from a CDN: ${problems.join("; ")}`,
    );

  // A hosted page has no folder to read images from: an image that cannot be inlined is an error.
  const skipped: string[] = [];
  const images = inlineImages(art.program, path.dirname(abs), (src, why) =>
    skipped.push(`${src} (${why})`),
  );
  if (skipped.length)
    throw new CloudError(
      `images the hosted page could not show: ${[...new Set(skipped)].join("; ")}`,
    );
  const withImages = html.slice(0, art.programStart) + images.program + html.slice(art.programEnd);

  // The runtime, then packs: they register with it. Bundled packs need a tag because the
  // service allow-lists /rt/<v>/packs/<id>.js, not the runtime's own packs/<id>/pack.js.
  const rt = `/rt/${version}`;
  const srcs = [
    `${rt}/austere.js`,
    ...implicitPacks(art.program).map((p) => `${rt}/packs/${p.id}.js`),
  ];
  const packs = pp.installed.map((p) => {
    const code = fs.readFileSync(path.join(p.dir, "pack.js"), "utf8");
    return { sha256: sha256Hex(code), name: p.name, version: p.version, code };
  });
  for (const p of packs) srcs.push(`/pk/${p.sha256}.js`);

  const out = rewriteRuntime(withImages, () =>
    srcs.map((src) => `<script src="${src}"></script>`).join("\n"),
  );
  return {
    html: out,
    sha256: sha256Hex(out),
    title: art.title || path.basename(abs),
    packs,
    images: images.inlined,
  };
}

// ── HTTP ──

/** The service's message from an error body: `{ error: "…" }` (HTTP routes) or `{ error: { code, message } }` (handshakes). */
function errorOf(text: string, fallback: string): { message: string; code?: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    // not JSON: the text itself
  }
  const error = data && typeof data === "object" && "error" in data ? data.error : undefined;
  if (typeof error === "string") return { message: error };
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return {
      message: error.message,
      code: "code" in error && typeof error.code === "string" ? error.code : undefined,
    };
  }
  return { message: text.trim().slice(0, 200) || fallback };
}

interface CallOptions {
  token?: string;
  json?: unknown;
  /** A raw body (an object upload), with its content type. */
  body?: { type: string; data: string | Buffer };
  /** The answer is text (page HTML), not JSON. */
  text?: boolean;
  /** Give up after this long, as if the service could not be reached: for a read nobody should wait on. */
  timeoutMs?: number;
}

async function call<T>(
  base: string,
  method: string,
  route: string,
  opts: CallOptions = {},
): Promise<T | null> {
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": `austere-axi/${VERSION}`,
  };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let payload: BodyInit | undefined;
  if (opts.json !== undefined) {
    payload = JSON.stringify(opts.json);
    headers["content-type"] = "application/json";
  } else if (opts.body) {
    payload = zlib.gzipSync(opts.body.data);
    headers["content-type"] = opts.body.type;
    headers["content-encoding"] = "gzip";
  }
  requireCloud();
  let res: Response;
  let text: string;
  try {
    res = await fetch(base + route, {
      method,
      headers,
      body: payload,
      redirect: "error",
      signal: opts.timeoutMs ? AbortSignal.timeout(opts.timeoutMs) : undefined,
    });
    // The body too: an answer cut off, or one the timeout ends, is the service not reached.
    text = await res.text();
  } catch (caught) {
    const err = caught as { message?: string; cause?: { message?: string } };
    throw new CloudError(
      `could not reach ${base}: ${err.cause?.message || err.message}`,
      undefined,
      UNREACHABLE,
    );
  }
  if (!res.ok) {
    const e = errorOf(text, res.statusText);
    throw new CloudError(`${base} answered ${res.status}: ${e.message}`, res.status, e.code);
  }
  if (opts.text) return text as T;
  return text ? (JSON.parse(text) as T) : null;
}

/** Whether this machine is signed in to the hosted service: the account is the only owner credential. */
export function signedIn(state: CloudState): boolean {
  return state.account !== null;
}

/** Whether `publish` and `clone` can work here: cloud features on and this machine signed in. Reads files only; help and the MCP tool list show them only then. */
export function canShare(): boolean {
  return cloudEnabled() && signedIn(readCloud());
}

// ── account (WorkOS CLI Auth: RFC 8628 device flow; docs/team-review.md) ──

/** Refresh this long before the access token expires. */
const REFRESH_MARGIN_S = 60;

function tokenExp(jwt: string): number {
  try {
    const exp: unknown = JSON.parse(
      Buffer.from(jwt.split(".")[1], "base64url").toString("utf8"),
    ).exp;
    return typeof exp === "number" ? exp : 0;
  } catch {
    return 0;
  }
}

const fresh = (a: Account) => tokenExp(a.accessToken) - REFRESH_MARGIN_S > Date.now() / 1000;

/** A WorkOS answer: the JSON body, with its `error` code on a refusal. */
async function workos(
  apiBase: string,
  route: string,
  form: Record<string, string>,
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  requireCloud();
  let res: Response;
  try {
    res = await fetch(apiBase + route, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
        "user-agent": `austere-axi/${VERSION}`,
      },
      body: new URLSearchParams(form),
      redirect: "error",
    });
  } catch (caught) {
    const err = caught as { message?: string; cause?: { message?: string } };
    throw new CloudError(`could not reach ${apiBase}: ${err.cause?.message || err.message}`);
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, data: data && typeof data === "object" ? data : {} };
}

/** The account from a WorkOS authenticate answer (device code or refresh). */
function accountFrom(clientId: string, apiBase: string, data: Record<string, unknown>): Account {
  const u = (data.user ?? {}) as Record<string, unknown>;
  const account = accountOf({
    clientId,
    apiBase,
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    user: {
      id: u.id,
      email: u.email,
      name: [u.first_name, u.last_name].filter((s) => typeof s === "string" && s).join(" "),
    },
  });
  if (!account) throw new CloudError(`${apiBase} answered without tokens or a user`);
  return account;
}

/**
 * The credential for owner routes: the account's access token, refreshed when it expires within a
 * minute. The refresh token works once: the new one is stored before the access token is used.
 * `invalid_grant` (the session ended) signs this machine out.
 */
export async function credential(state: CloudState): Promise<string> {
  if (state.account && fresh(state.account)) return state.account.accessToken;
  return withCloudLock(async () => {
    // Another process (the local server, another command) may have refreshed it meanwhile.
    const cur = readCloud().account;
    if (!cur) throw new CloudError(NOT_SIGNED_IN, undefined, LOGIN_REQUIRED);
    state.account = cur;
    if (fresh(cur)) return cur.accessToken;
    const r = await workos(cur.apiBase, "/user_management/authenticate", {
      grant_type: "refresh_token",
      refresh_token: cur.refreshToken,
      client_id: cur.clientId,
    });
    if (!r.ok) {
      if (r.data.error === "invalid_grant") {
        saveAccount(null);
        state.account = null;
        throw new CloudError(
          "the austere account session has ended (signed out elsewhere, or expired): run austere-axi cloud login",
          401,
          "invalid_grant",
        );
      }
      throw new CloudError(
        `${cur.apiBase} refused the refresh (${r.status}${typeof r.data.error === "string" ? `: ${r.data.error}` : ""}); try again`,
        r.status,
      );
    }
    const next = accountFrom(cur.clientId, cur.apiBase, r.data);
    saveAccount(next);
    state.account = next;
    return next.accessToken;
  });
}

export interface DevicePrompt {
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
}

export interface LoggedIn {
  email: string;
  name: string;
  /** Published files this machine forgot: their pages belonged to another account, or to a pre-0.17 anonymous owner token. */
  forgotten: number;
}

/**
 * `cloud login`: WorkOS CLI Auth. Asks the service for its WorkOS client, starts a device
 * authorization (client id only: a public client holds no secret), shows the code through `prompt`,
 * and polls until the browser approves, then stores the tokens. The pages map belongs to one account:
 * signing in as another one starts it over, so `publish` makes new pages instead of failing on the
 * other account's.
 */
export async function login(prompt: (p: DevicePrompt) => void | Promise<void>): Promise<LoggedIn> {
  const base = cloudUrl();
  stateFor(base); // cloud on, and no account of another service here
  const config = await call<{ clientId?: unknown; apiBase?: unknown }>(base, "GET", "/auth/config");
  const clientId = typeof config?.clientId === "string" ? config.clientId : "";
  const apiBase =
    typeof config?.apiBase === "string" && /^https?:\/\//.test(config.apiBase)
      ? config.apiBase.replace(/\/+$/, "")
      : "";
  if (!clientId || !apiBase) throw new CloudError(`${base} did not say how to sign in`);

  const start = await workos(apiBase, "/user_management/authorize/device", { client_id: clientId });
  const d = start.data;
  if (
    !start.ok ||
    typeof d.device_code !== "string" ||
    typeof d.user_code !== "string" ||
    typeof d.verification_uri !== "string"
  ) {
    throw new CloudError(
      `${apiBase} did not start the sign-in (${start.status}${typeof d.error === "string" ? `: ${d.error}` : ""})`,
    );
  }
  const expiresIn = typeof d.expires_in === "number" ? d.expires_in : 300;
  await prompt({
    userCode: d.user_code,
    verificationUri: d.verification_uri,
    verificationUriComplete:
      typeof d.verification_uri_complete === "string"
        ? d.verification_uri_complete
        : d.verification_uri,
    expiresIn,
  });

  // RFC 8628: poll every `interval` seconds; `slow_down` adds 5 s. The env override is for tests.
  let wait = msEnv(
    "AUSTERE_AXI_DEVICE_POLL_MS",
    (typeof d.interval === "number" ? d.interval : 5) * 1000,
  );
  const step = msEnv("AUSTERE_AXI_DEVICE_POLL_MS", 5000);
  const deadline = Date.now() + expiresIn * 1000;
  let account: Account | null = null;
  while (!account) {
    if (Date.now() > deadline)
      throw new CloudError(
        "the sign-in code expired before it was approved: run austere-axi cloud login again",
      );
    await sleep(wait);
    const r = await workos(apiBase, "/user_management/authenticate", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: d.device_code,
      client_id: clientId,
    });
    if (r.ok) account = accountFrom(clientId, apiBase, r.data);
    else if (r.data.error === "authorization_pending") continue;
    else if (r.data.error === "slow_down") wait += step;
    else if (r.data.error === "access_denied")
      throw new CloudError("the sign-in was denied in the browser");
    else if (r.data.error === "expired_token")
      throw new CloudError(
        "the sign-in code expired before it was approved: run austere-axi cloud login again",
      );
    else
      throw new CloudError(
        `${apiBase} refused the sign-in (${r.status}${typeof r.data.error === "string" ? `: ${r.data.error}` : ""})`,
      );
  }
  let forgotten = 0;
  await withCloudLock(async () => {
    const cur = readCloud();
    if (cur.owner && cur.owner !== account.user.id) {
      forgotten = Object.keys(cur.pages).length;
      cur.pages = {};
    }
    writeFile({ ...cur, url: base, owner: account.user.id, account });
  });
  return { email: account.user.email, name: account.user.name, forgotten };
}

/** `cloud logout`: forgets the account's tokens on this machine. Returns the email it was, or null. */
export async function logout(): Promise<string | null> {
  return withCloudLock(async () => {
    const was = readCloud().account;
    if (was) saveAccount(null);
    return was?.user.email ?? null;
  });
}

/** `cloud whoami`: the account as the service sees it (the token is checked there), or null when signed out. */
export async function whoami(): Promise<{ email: string; name: string; pages: number } | null> {
  const base = cloudUrl();
  const state = stateFor(base);
  if (!state.account) return null;
  const me = await call<{ user?: { email?: unknown; name?: unknown } | null; pages?: unknown }>(
    base,
    "GET",
    "/api/me",
    { token: await credential(state) },
  );
  if (!me?.user || typeof me.user.email !== "string")
    throw new CloudError(`${base} did not recognise the account`);
  return {
    email: me.user.email,
    name: typeof me.user.name === "string" ? me.user.name : "",
    pages: typeof me.pages === "number" ? me.pages : 0,
  };
}

// ── owner socket ──

/**
 * A new owner socket to page `id`, the CLI version in `?cli=`. The credential (the account's access
 * token) rides in the upgrade's Authorization header.
 */
export function ownerSocket(base: string, credential: string, id: string): WebSocket {
  requireCloud();
  const url = `${base.replace(/^http/, "ws")}/api/pages/${encodeURIComponent(id)}/sync?cli=${encodeURIComponent(VERSION)}`;
  const headers = { "user-agent": `austere-axi/${VERSION}`, authorization: `Bearer ${credential}` };
  return new WebSocket(url, syncProtocols({}), { headers, followRedirects: false });
}

/**
 * Calls `done` when the handshake is refused: a plain HTTP response with its status and
 * `{ error: { code, message } }`, and `retryAfter` (seconds) from a 429's Retry-After.
 */
export function onRefusal(
  ws: WebSocket,
  base: string,
  done: (err: CloudError, retryAfter?: number) => void,
): void {
  ws.on("unexpected-response", (_req, res) => {
    let text = "";
    res.setEncoding("utf8");
    res.on("data", (c: string) => (text += c));
    res.on("end", () => {
      const e = errorOf(text, res.statusMessage || "");
      const retry = Number(res.headers["retry-after"]);
      done(
        new CloudError(`${base} answered ${res.statusCode}: ${e.message}`, res.statusCode, e.code),
        Number.isFinite(retry) && retry >= 0 ? retry : undefined,
      );
    });
  });
}

type Send = { [N in MutationName]: { name: N; args: MutationArgs[N] } }[MutationName];

/**
 * A one-shot owner session: send `mutations` in order (n = 1, 2, …), wait for every ack, then
 * optionally pull. Resolves to the pulled rows (empty without `pull`) and whether the pull finished
 * (a frame without `more` arrived). Once every mutation is acked they are applied: a failure while
 * pulling still resolves, with whatever rows arrived and `complete: false`.
 */
async function ownerSession(
  base: string,
  token: string,
  id: string,
  mutations: Send[],
  { pull = false } = {},
): Promise<{ rows: Row[]; complete: boolean }> {
  // A one-shot command makes a fresh clientId per run (docs: Idempotency), so n counts from 1.
  const clientId = crypto.randomBytes(16).toString("base64url");
  const frames = mutations.map((m, i) => mutation(m.name, m.args as never, { clientId, n: i + 1 }));
  const what = mutations.length ? mutations.map((m) => m.name).join(", ") : "pull";
  const { promise, resolve, reject } = Promise.withResolvers<{ rows: Row[]; complete: boolean }>();
  const ws = ownerSocket(base, token, id);
  let settled = false;
  let acked = 0;
  let complete = false;
  const rows: Row[] = [];
  const finish = (err: Error | null) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    ws.removeAllListeners("close");
    ws.on("error", () => {}); // a late error while closing is not ours to report
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(1000);
    if (err && !(acked === mutations.length && mutations.length)) {
      if (err instanceof CloudError) err.applied = acked;
      reject(err);
    } else resolve({ rows, complete });
  };
  const timer = setTimeout(
    () =>
      finish(new CloudError(`${base} did not answer ${what} within ${SOCKET_TIMEOUT_MS / 1000}s`)),
    SOCKET_TIMEOUT_MS,
  );
  const failWith = (e: SyncError, where: string) => {
    const retry = e.retryAfter !== undefined ? ` (retry after ${e.retryAfter}s)` : "";
    finish(
      new CloudError(
        `${base} rejected ${where}: ${e.code}: ${e.message}${retry}`,
        undefined,
        e.code,
      ),
    );
  };
  const afterAcks = () => {
    if (!pull) return finish(null);
    // The ack only says applied; rows (the page's expiry, invites) arrive in the change feed.
    const frame: PullFrame = { v: SYNC_VERSION, t: "pull", after: 0 };
    ws.send(JSON.stringify(frame));
  };

  onRefusal(ws, base, (err) => finish(err));
  ws.on("error", (err) => finish(new CloudError(`could not reach ${base}: ${err.message}`)));
  ws.on("close", (code, reason) => {
    finish(
      new CloudError(
        `${base} closed the connection (${code}${reason.length ? `: ${reason.toString()}` : ""}) before answering ${what}`,
      ),
    );
  });
  ws.on("open", () => {
    for (const f of frames) ws.send(JSON.stringify(f));
    if (!frames.length) afterAcks();
  });
  ws.on("message", (data, isBinary) => {
    if (isBinary) return;
    const parsed = parseServerFrame(data.toString());
    if (!parsed.ok) return failWith(parsed.error, "a frame from the service");
    const f: ReceivedFrame | null = parsed.value;
    if (!f) return; // a frame type this version does not know
    if (f.t === "error") return failWith(f, what);
    if (f.t === "ack") {
      if (f.clientId !== clientId || f.n !== acked + 1) return;
      const m = mutations[acked];
      if (f.error)
        return failWith(
          f.error,
          m.name === "grant" || m.name === "revoke" ? `${m.name} ${m.args.name}` : m.name,
        );
      if (++acked === mutations.length) afterAcks();
      return;
    }
    if (f.t === "changes" && acked === mutations.length && pull) {
      rows.push(...f.rows);
      if (f.more) return;
      complete = true;
      finish(null);
    }
  });
  return promise;
}

/** The latest row of each (type, id) among `rows`. */
function latest(rows: Row[]): Row[] {
  const by = new Map<string, Row>();
  for (const r of rows) {
    const k = `${r.type}\u0000${r.id}`;
    const prev = by.get(k);
    if (!prev || prev.seq < r.seq) by.set(k, r);
  }
  return [...by.values()];
}

// ── invites ──

/**
 * A new invite's name: `name` trimmed, or an error for one the service would refuse (see
 * `invitedName`) or that reads as an agent session's signature (`Agent (…)`), which no reviewer may take.
 */
export function inviteName(name: string): string {
  const n = invitedName(name);
  if (agentSignature(n))
    throw new CloudError(
      `invite name ${JSON.stringify(n)} is reserved for agents; pick another name`,
    );
  return n;
}

/** `name` trimmed, or an error for one the service would refuse (the same UTF-16 length rule as the schema). Revoking takes any name an invite may have, one made before the agent rule too. */
function invitedName(name: string): string {
  const n = name.trim();
  if (!n || n.length > MAX_INVITE_NAME)
    throw new CloudError(
      `invite name ${JSON.stringify(name)} must be 1-${MAX_INVITE_NAME} characters (emoji count as 2)`,
    );
  return n;
}

/** `30m`, `12h`, `7d` or `2w` from now, in epoch ms. */
export function expiryOf(text: string, now = Date.now()): number {
  const m = /^(\d{1,4})([mhdw])$/.exec(text.trim());
  if (!m || Number(m[1]) === 0)
    throw new CloudError(
      `--expires ${JSON.stringify(text)}: use a duration like 30m, 12h, 7d or 2w`,
    );
  const unit = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[
    m[2] as "m" | "h" | "d" | "w"
  ];
  return now + Number(m[1]) * unit;
}

/** The token's SHA-256 as base64url: what `grant` sends (docs: Access). */
function tokenHash(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("base64url");
}

/** An invite link: the token rides in the fragment, which browsers never send to the server. */
export function inviteLink(base: string, id: string, token: string): string {
  return `${base}/p/${id}#i=${token}`;
}

/** `grant`s for `names`, reusing each name's stored token so its link stays the same. */
function grants(entry: PageEntry, names: string[], expiresAt: number | null | undefined): Send[] {
  return names.map((name) => {
    const prev = entry.invites[name];
    const invite: InviteEntry = {
      token: prev?.token ?? crypto.randomBytes(32).toString("base64url"),
      expiresAt: expiresAt === undefined ? (prev?.expiresAt ?? null) : expiresAt,
    };
    entry.invites[name] = invite;
    return {
      name: "grant",
      args: { name, tokenHash: tokenHash(invite.token), expiresAt: invite.expiresAt },
    };
  });
}

/** An `acl` row that still lets its invitee in. */
function liveAcl(r: AclRow, now: number): boolean {
  return !r.revoked && (r.expiresAt === null || r.expiresAt > now);
}

// ── public pages (austere-cloud's docs/public-pages.md) ──

/** A page's link: a public page's is the one search engines know. */
const pageLink = (base: string, id: string, isPublic: boolean): string =>
  `${base}/${isPublic ? "read" : "p"}/${id}`;

/** Whether the owner's page is public now. Asked each time: another machine may have changed it. */
async function pageIsPublic(base: string, token: string, id: string): Promise<boolean> {
  const data = await call<{ pages?: ListedPage[] }>(base, "GET", "/api/pages", { token });
  return !!data?.pages?.some((p) => p.id === id && p.public === true);
}

async function setVisibility(
  base: string,
  token: string,
  id: string,
  to:
    | { visibility: "invite" | "link" }
    | { visibility: "public"; byline?: string; preview?: string; html: string },
): Promise<void> {
  const send = () =>
    call(base, "PUT", `/api/pages/${encodeURIComponent(id)}/visibility`, { token, json: to });
  await send().catch((err: CloudError) => {
    // No status: the connection was lost.
    if ((err.status ?? 500) < 500) throw err;
    return send();
  });
}

/** Uploads a public page's preview image and returns its object; undefined when there is none or the service refused it. */
async function uploadPreview(
  base: string,
  token: string,
  image: Buffer | null,
): Promise<string | undefined> {
  if (!image) return undefined;
  const sha256 = sha256Hex(image);
  try {
    await call(base, "PUT", `/api/objects/${sha256}`, {
      token,
      body: { type: "image/jpeg", data: image },
    });
    return sha256;
  } catch {
    return undefined;
  }
}

// ── commands ──

export interface Published {
  updated: boolean;
  id: string;
  url: string;
  /** Null when unknown, and for a public page, which does not expire. */
  expiresAt: number | null;
  auto: boolean;
  /** Anyone can find the page in search; `unlisted` is true too. Null: the service did not say (`publicError`). */
  public: boolean | null;
  wasPublic: boolean;
  /** The file's earlier page, which `fresh` leaves public. */
  leftPublic: { id: string; url: string } | null;
  /** The service did not do what `public` asked: how the page is published now, and why. */
  publicError: string | null;
  /** The name to publish a public page with again: never one the service refused. */
  byline?: string;
  unlisted: boolean;
  presence: boolean;
  /** The invites this publish granted, with their links. */
  invites: { name: string; link: string; expiresAt: number | null }[];
  /** Other live invites on the page (from its `acl` rows); null when the rows did not arrive. */
  otherInvites: number | null;
  packs: number;
  images: number;
}

export interface PublishOptions {
  auto?: boolean;
  /** A new link even when the file has one. */
  fresh?: boolean;
  /** The open link: anyone with the URL may review. */
  unlisted?: boolean;
  /** Anyone may find the page in search. Not with `auto`; presence is off. */
  public?: boolean;
  /** The name shown on a public page. */
  byline?: string;
  /** Viewers see each other on the page (Q17); false is `--no-presence`. */
  presence?: boolean;
  /** Names to invite (or re-send, with the same link). */
  invite?: string[];
  /** Expiry for the invites named here, epoch ms. */
  expiresAt?: number;
  /** The local hub's project name for the file, and its path in the project: the cloud hub's group and path. */
  project?: string;
  relPath?: string;
}

/**
 * Upload (or republish) a page, then grant the invites it names.
 * @param abs canonical absolute path
 */
export async function publish(abs: string, opts: PublishOptions = {}): Promise<Published> {
  const { auto = false, fresh = false, byline } = opts;
  const unlisted = !!opts.unlisted;
  const presence = !opts.public && opts.presence !== false;
  const names = [...new Set((opts.invite ?? []).map(inviteName))];
  if (opts.expiresAt !== undefined && !names.length)
    throw new CloudError("--expires applies to the invites of this publish: add --invite <name>");
  const base = cloudUrl();
  const state = ownerState(base);
  // Everything that can fail locally fails before the first request.
  const html = fs.readFileSync(abs, "utf8");
  const bundle = bundlePage(abs, html);
  const token = await credential(state);
  // Drawn while the page uploads, so the publish hardly waits for it.
  const preview = opts.public ? previewImage(html, path.dirname(abs)) : null;

  const last = state.pages[abs];
  const prev = fresh ? undefined : last;
  const lastPublic = !!last && (await pageIsPublic(base, token, last.id));
  const wasPublic = !fresh && lastPublic;
  // Taken back first: the service may refuse the publish.
  const takenBack = wasPublic && !opts.public;
  if (takenBack)
    await setVisibility(base, token, last.id, {
      visibility: unlisted ? "link" : "invite",
    }).catch((err: CloudError) => {
      err.message += ". The page may still be public.";
      throw err;
    });
  const failed = (err: Error): never => {
    if (takenBack)
      err.message += `. The page is no longer public: its earlier version is now ${unlisted ? "open to anyone with the link" : "invite-only"}.`;
    throw err;
  };

  await call(base, "PUT", `/api/objects/${bundle.sha256}`, {
    token,
    body: { type: "text/html; charset=utf-8", data: bundle.html },
  }).catch(failed);
  for (const p of bundle.packs)
    await call(base, "PUT", `/api/objects/${p.sha256}`, {
      token,
      body: { type: "text/javascript; charset=utf-8", data: p.code },
    }).catch(failed);

  let id = prev?.id;
  let url = id ? `${base}/p/${id}` : "";
  if (!id) {
    const created = await call<{ id?: unknown; url?: unknown }>(base, "POST", "/api/pages", {
      token,
    });
    if (!created || typeof created.id !== "string" || !PAGE_ID_RE.test(created.id))
      throw new CloudError(`${base} returned no page id`);
    id = created.id;
    url = typeof created.url === "string" ? created.url : `${base}/p/${id}`;
  }

  const args: MutationArgs["publish"] = {
    title: bundle.title,
    cliVersion: VERSION,
    html: bundle.sha256,
    packs: bundle.packs.map(({ sha256, name, version }) => ({ sha256, name, version })),
    auto,
    // Invite-only unless --unlisted (Q16); presence on unless --no-presence (Q17).
    unlisted,
    presence,
    ...(opts.project !== undefined && opts.relPath !== undefined
      ? { project: opts.project.slice(0, 200), relPath: opts.relPath.slice(-1000) }
      : {}),
    public: opts.public || undefined,
  };
  const entry: PageEntry = {
    id,
    auto,
    unlisted,
    presence,
    byline,
    invites: Object.assign(Object.create(null), prev?.invites),
  };
  const sends = [{ name: "publish", args } as Send, ...grants(entry, names, opts.expiresAt)];
  let session: { rows: Row[]; complete: boolean };
  try {
    session = await ownerSession(base, token, id, sends, { pull: true });
  } catch (err) {
    if (prev && err instanceof CloudError && err.status === 404) {
      throw new CloudError(
        `the hosted page for this file (${prev.id}) is gone from ${base}: it expired or was deleted. publish --new makes a new link.`,
        404,
      );
    }
    // The page was published but an invite failed: keep the link, so a retry updates it.
    if (err instanceof CloudError && err.applied > 0) {
      state.pages[abs] = entry;
      writeCloud(state);
      throw err;
    }
    return failed(err as Error);
  }
  const latestRows = latest(session.rows);
  const acl = latestRows.filter((r): r is AclRow => r.type === "acl");
  const row = latestRows.find((r): r is PageRow => r.type === "page" && r.id === id);
  // Until it is public, the page keeps who can open it.
  if (opts.public) entry.unlisted = !!(row ?? prev)?.unlisted;
  state.pages[abs] = entry;
  writeCloud(state);
  let isPublic: boolean | null = false;
  let publicError: string | null = null;
  if (opts.public) {
    const image = await uploadPreview(base, token, await preview);
    try {
      await setVisibility(base, token, id, {
        visibility: "public",
        byline,
        preview: image,
        html: bundle.sha256,
      });
      isPublic = true;
    } catch (caught) {
      const err = caught as CloudError;
      // The page was just published the way the service asks for, so only a later publish can be in the way.
      if (err.status === 409)
        throw new CloudError(
          "a newer version of this page was published meanwhile, so this one was not made public. `austere-axi publish list` shows whether the page is public now.",
          409,
        );
      // The only part of the request that it refuses is the name: the page keeps the one it had.
      if (err.status === 400) {
        entry.byline = prev?.byline;
        const saved = readCloud();
        saved.pages[abs] = entry;
        writeCloud(saved);
      }
      const why = err.status === 404 ? `${base} does not support public pages yet` : err.message;
      // A page that was public stays so, and an answer can be lost on the way: only the service knows.
      isPublic = await pageIsPublic(base, token, id).catch(() => null);
      publicError =
        isPublic === null
          ? `the page is published and may be public: the service did not say (${why}). \`austere-axi publish list\` shows whether it is. Publish it again as invite-only to make it private.`
          : isPublic
            ? `the page is published and public, but its name and preview may not be the new ones: ${why}`
            : `the page is published but not public: ${why}. It is now ${entry.unlisted ? "open to anyone with the link" : "invite-only"}.`;
    }
  }
  const now = Date.now();
  return {
    updated: !!prev,
    id,
    url: isPublic ? pageLink(base, id, true) : url,
    expiresAt: row && isPublic === false ? row.expiresAt : null,
    auto,
    public: isPublic,
    wasPublic,
    leftPublic: fresh && lastPublic ? { id: last.id, url: pageLink(base, last.id, true) } : null,
    publicError,
    byline: entry.byline,
    unlisted: !!isPublic || entry.unlisted,
    presence,
    invites: names.map((name) => ({
      name,
      link: inviteLink(base, id, entry.invites[name].token),
      expiresAt: entry.invites[name].expiresAt,
    })),
    // Only a finished pull says how many invites there are: a partial one could be missing some.
    otherInvites: session.complete
      ? acl.filter((r) => !names.includes(r.name) && liveAcl(r, now)).length
      : null,
    packs: bundle.packs.length,
    images: bundle.images,
  };
}

export interface InviteInfo {
  name: string;
  /** The link, when this machine made the invite and it is live. */
  link?: string;
  /** Live, but under a token this machine does not hold (granted again from another machine). */
  replaced?: boolean;
  grantedAt: number;
  expiresAt: number | null;
  status: "live" | "expired" | "revoked";
}

/** The page entry of a published file, or an error naming what to do. */
function entryOf(state: CloudState, abs: string): PageEntry {
  const entry = state.pages[abs];
  if (!entry)
    throw new CloudError(
      `${abs} has not been published from this machine (see austere-axi publish list)`,
    );
  return entry;
}

/** The page's invites, as the service has them (`acl` rows), with this machine's links. */
export async function listInvites(abs: string): Promise<{
  id: string;
  url: string;
  public: boolean;
  byline?: string;
  unlisted: boolean;
  auto: boolean;
  presence: boolean;
  invites: InviteInfo[];
}> {
  const base = cloudUrl();
  const state = ownerState(base);
  const entry = entryOf(state, abs);
  const token = await credential(state);
  const rows = latest((await ownerSession(base, token, entry.id, [], { pull: true })).rows);
  const page = rows.find((r): r is PageRow => r.type === "page");
  const unlisted = page?.unlisted ?? entry.unlisted;
  const isPublic = await pageIsPublic(base, token, entry.id);
  const now = Date.now();
  const invites = rows
    .filter((r): r is AclRow => r.type === "acl")
    .sort((a, b) => a.grantedAt - b.grantedAt)
    .map((r): InviteInfo => {
      const status = r.revoked ? "revoked" : liveAcl(r, now) ? "live" : "expired";
      // The link only for the token the name has now: the row's `grant` names it (a hash prefix, never the token).
      const local = entry.invites[r.name];
      const mine =
        local !== undefined && r.grant !== undefined && r.grant === grantId(tokenHash(local.token));
      const link = status === "live" && mine ? inviteLink(base, entry.id, local.token) : undefined;
      const replaced = status === "live" && local !== undefined && !mine ? true : undefined;
      return {
        name: r.name,
        link,
        replaced,
        grantedAt: r.grantedAt,
        expiresAt: r.expiresAt,
        status,
      };
    });
  // `auto`, `unlisted` and `presence` as the page has them now, so a suggested re-publish keeps them.
  return {
    id: entry.id,
    url: pageLink(base, entry.id, isPublic),
    public: isPublic,
    byline: entry.byline,
    unlisted,
    auto: page?.auto ?? entry.auto,
    presence: page?.presence ?? entry.presence,
    invites,
  };
}

/** Revoke invite `name`: its link stops working and its open pages are disconnected at once. */
export async function revokeInvite(
  abs: string,
  name: string,
): Promise<{ id: string; name: string }> {
  const base = cloudUrl();
  const state = ownerState(base);
  const entry = entryOf(state, abs);
  const n = invitedName(name);
  await ownerSession(base, await credential(state), entry.id, [
    { name: "revoke", args: { name: n } },
  ]);
  delete entry.invites[n];
  writeCloud(state);
  return { id: entry.id, name: n };
}

/**
 * A single-use sign-in link for the owner's browser: the service swaps its code for an owner
 * cookie scoped to this page, so the owner can open the hosted page without an invite.
 */
export async function ownerLogin(abs: string): Promise<{ id: string; url: string; ttlMs: number }> {
  const base = cloudUrl();
  const state = ownerState(base);
  const entry = entryOf(state, abs);
  const data = await call<{ code?: unknown; ttlMs?: unknown }>(
    base,
    "POST",
    `/api/pages/${encodeURIComponent(entry.id)}/login`,
    { token: await credential(state) },
  );
  if (
    !data ||
    typeof data.code !== "string" ||
    !/^[A-Za-z0-9_-]+$/.test(data.code) ||
    typeof data.ttlMs !== "number"
  ) {
    throw new CloudError(`${base} did not return a sign-in code`);
  }
  return { id: entry.id, url: `${base}/p/${entry.id}?login=${data.code}`, ttlMs: data.ttlMs };
}

export interface ListedPage {
  id: string;
  title: string;
  url: string;
  /** Not a public page's: it does not expire. */
  expiresAt: number;
  notes: number;
  /** Absent from a service without public pages. */
  public?: boolean;
  file?: string;
}

/** The owner's live pages, with the local file each came from. `timeoutMs`: how long the service has to answer the list (a token refresh before it is not cut short). */
export async function listPages({ timeoutMs }: { timeoutMs?: number } = {}): Promise<ListedPage[]> {
  const base = cloudUrl();
  const state = ownerState(base);
  const data = await call<{ pages?: ListedPage[] }>(base, "GET", "/api/pages", {
    token: await credential(state),
    timeoutMs,
  });
  const fileOf = new Map(Object.entries(state.pages).map(([file, e]) => [e.id, file]));
  // The answer is the service's: a row that is no object is left out, and does not take the others with it.
  const rows = Array.isArray(data?.pages) ? data.pages : [];
  return rows
    .filter((p) => p && typeof p === "object")
    .map((p) => ({
      ...p,
      url: p.public ? pageLink(base, p.id, true) : p.url,
      file: fileOf.get(p.id),
    }));
}

/**
 * Delete a hosted page now, with the `delete` mutation.
 * @param key a page id, or a published file's canonical path
 * @returns gone: the service no longer had it
 */
export async function removePage(
  key: string,
): Promise<{ id: string; file?: string; gone: boolean }> {
  const base = cloudUrl();
  const state = ownerState(base);
  let file = state.pages[key] ? key : undefined;
  const id = file ? state.pages[key].id : key;
  if (!file) file = Object.keys(state.pages).find((f) => state.pages[f].id === id);
  if (!file && !PAGE_ID_RE.test(id))
    throw new CloudError(
      `${key} is not a published file or a page id (see austere-axi publish list)`,
    );
  let gone = false;
  try {
    await ownerSession(base, await credential(state), id, [{ name: "delete", args: {} }]);
  } catch (err) {
    if (!(err instanceof CloudError && (err.status === 404 || err.status === 410))) throw err;
    gone = true;
  }
  if (file) {
    delete state.pages[file];
    writeCloud(state);
  }
  if (gone && !file) throw new CloudError(`no page ${id} of yours on ${base}`, 404);
  return { id, file, gone };
}

/** The script tags `bundlePage` adds for packs (bundled from /rt/, installed from /pk/): a local copy loads its packs itself. */
const HOSTED_PACK_TAG_RE =
  /<script\b[^>]*\bsrc\s*=\s*["'](?:\/rt\/[^/"']+\/packs\/[a-z0-9-]+\.js|\/pk\/[0-9a-f]{64}\.js)["'][^>]*>\s*<\/script\s*>\n?/gi;

/** A hosted page's HTML as a local file: the runtime from the CDN again, the hosted pack tags gone. */
export function localCopy(html: string): string {
  return rewriteRuntime(
    html.replace(HOSTED_PACK_TAG_RE, ""),
    `<script src="${CDN_RUNTIME_URL}"></script>`,
  );
}

/**
 * `clone <id> <file>`: writes one of the owner's hosted pages to a new local file and attaches it,
 * as if this machine had published it: `publish <file>` updates that link, and the local server
 * syncs its notes. Works for any page the credential owns (an account's pages from any machine).
 * @param abs canonical absolute path of a file that does not exist yet
 */
export async function clonePage(
  id: string,
  abs: string,
): Promise<{ id: string; file: string; url: string; title: string }> {
  if (!PAGE_ID_RE.test(id)) throw new CloudError(`${id} is not a page id (see austere-axi clone)`);
  const base = cloudUrl();
  const state = ownerState(base);
  const other = Object.keys(state.pages).find((f) => state.pages[f].id === id);
  if (other) throw new CloudError(`page ${id} is already attached to ${other}`);
  if (fs.existsSync(abs)) throw new CloudError(`${abs} exists already: clone writes a new file`);
  const token = await credential(state);
  const html = await call<string>(base, "GET", `/api/pages/${encodeURIComponent(id)}/html`, {
    token,
    text: true,
  });
  if (!html) throw new CloudError(`${base} returned no html for ${id}`);
  // The page row says how the page is published, so a later `publish <file>` keeps it so.
  const rows = latest((await ownerSession(base, token, id, [], { pull: true })).rows);
  const page = rows.find((r): r is PageRow => r.type === "page" && r.id === id);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, localCopy(html), { flag: "wx" });
  state.pages[abs] = {
    id,
    auto: page?.auto ?? false,
    unlisted: page?.unlisted ?? false,
    presence: page?.presence ?? true,
    invites: Object.create(null),
  };
  writeCloud(state);
  return { id, file: abs, url: `${base}/p/${id}`, title: page?.title ?? readArtifact(html).title };
}
