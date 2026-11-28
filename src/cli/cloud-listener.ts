// The cloud listener (docs/cloud-mode.md): `server --cloud` also listens on every interface at $PORT, behind
// an HTTPS edge such as Railway's. Everything on it is treated as coming from the internet, sibling
// services included. This gate runs before any other route there:
//   - deny by default: only the routes in `route()` exist; `/api/*` and the rest answer 404;
//   - the owner is a passkey session (cloud-signin.ts), nothing else: the owner cookie, `?key=` and
//     `?login=` are refused, and no reviewer, share link or access request works (owner-only v1);
//   - strict headers on every answer (CSP without inline script, no framing), a 1 MB body cap, a same-origin
//     `Origin` on every state-changing request, and the client address from the edge's `X-Real-IP`.
import http from "node:http";
import net from "node:net";
import { escapeHtml } from "./artifact.ts";
import { OWNER_COOKIE, tokenFromCookie } from "./invites.ts";
import { SESSION_COOKIE, SESSION_MAX_AGE_MS, SignInRefused } from "./cloud-signin.ts";
import type { CloudSignIn, SessionRow, Who } from "./cloud-signin.ts";

/** The policy for every page the cloud listener serves; the artifact frame keeps its own sandbox policy. */
export const CLOUD_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
/** The largest request body the cloud listener reads. */
export const CLOUD_BODY_MAX = 1024 * 1024;
const JSON_BODY_MAX = 64 * 1024;

/** A banner about the Multica token's expiry (MULTICA_PAT_EXPIRES_AT, set by hand with the token). */
export interface TokenNotice {
  level: "warn" | "error";
  text: string;
}

/**
 * The banner due for a token that expires on `expiresAt` (YYYY-MM-DD): always when the date is unknown
 * or past, else in its last 14 days (from day 76 of a 90-day token); null before that.
 */
export function tokenNotice(expiresAt: string | undefined, now = Date.now()): TokenNotice | null {
  const date = String(expiresAt || "").trim();
  const at = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : NaN;
  if (!Number.isFinite(at))
    return {
      level: "warn",
      text: "The Multica token's expiry is unknown. Set MULTICA_PAT_EXPIRES_AT=YYYY-MM-DD on the austere service when you create the token (docs/railway.md).",
    };
  const days = Math.ceil((at - now) / 86_400_000);
  if (days <= 0)
    return {
      level: "error",
      text: `The Multica token expired on ${date}. Rotate it now (docs/railway.md).`,
    };
  if (days > 14) return null;
  return {
    level: "warn",
    text: `The Multica token expires in ${days} ${days === 1 ? "day" : "days"} (${date}). Rotate it (docs/railway.md).`,
  };
}

/** Paths that exist on the cloud listener but are refused there in v1: reviewers and settings that send data away. */
const OWNER_ONLY_V1 = [
  /^\/hub\/api\/people(\/|$)/,
  /^\/hub\/api\/settings\/(cloud|network)$/,
  /^\/s\/[a-f0-9]{12}\/(join|request|share)$/,
];

/**
 * The gate in front of every request accepted on the cloud listener. `signin` is null until
 * AUSTERE_AXI_LINK_URL names the HTTPS address: then only the health check answers.
 */
export class CloudListener {
  readonly #signin: CloudSignIn | null;
  readonly #host: string | null;
  readonly #origin: string | null;
  readonly #version: string;
  readonly #log: (...a: unknown[]) => void;
  readonly #notice: () => TokenNotice | null;
  readonly #ended: (sessionIds: string[]) => void;

  constructor({
    signin,
    link,
    version,
    log,
    notice,
    ended,
  }: {
    signin: CloudSignIn | null;
    link: { base: string; host: string } | null;
    version: string;
    log: (...a: unknown[]) => void;
    notice: () => TokenNotice | null;
    /** Sessions just revoked: what they still hold open (event streams) closes now. */
    ended: (sessionIds: string[]) => void;
  }) {
    this.#ended = ended;
    this.#signin = signin;
    this.#host = link ? link.host.toLowerCase() : null;
    this.#origin = link ? new URL(link.base).origin : null;
    this.#version = version;
    this.#log = log;
    this.#notice = notice;
  }

  /** The client's address: the edge's `X-Real-IP` when it is an address, else the socket's. A label, never a credential. */
  static clientIp(req: http.IncomingMessage): string | null {
    const real = String(req.headers["x-real-ip"] || "").trim();
    if (net.isIP(real)) return real;
    return req.socket.remoteAddress?.replace(/^::ffff:/, "") || null;
  }

  static who(req: http.IncomingMessage): Who {
    const ua = req.headers["user-agent"];
    return { ip: CloudListener.clientIp(req), ua: typeof ua === "string" ? ua : null };
  }

  /** The live session behind the request's cookie, or null. */
  session(req: http.IncomingMessage): SessionRow | null {
    if (!this.#signin) return null;
    return this.#signin.sessions.bySecret(
      tokenFromCookie(req.headers.cookie, SESSION_COOKIE),
      CloudListener.who(req),
    );
  }

  /**
   * Answer `req`, or hand it to `owner` (the hub, pages, assets) once it may go on: `session` is its live
   * session, the only way it is the owner, or null.
   */
  async handle(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    owner: (session: SessionRow | null) => Promise<unknown>,
  ): Promise<void> {
    const url = new URL(String(req.url), "http://x");
    const method = req.method || "GET";
    const read = method === "GET" || method === "HEAD";
    this.#headers(res, url.pathname);
    // Railway's health check sends its own Host (healthcheck.railway.app): the version is all it learns.
    if (url.pathname === "/cloud/health" && read)
      return this.#json(res, 200, { ok: true, version: this.#version });
    if (!this.#signin || !this.#host || hostOf(req) !== this.#host)
      return this.#text(res, 404, "not found");
    if (!read) {
      const length = Number(req.headers["content-length"] ?? NaN);
      if (req.headers["transfer-encoding"] && !Number.isFinite(length))
        return this.#text(res, 411, "length required");
      if (length > CLOUD_BODY_MAX) return this.#text(res, 413, "payload too large");
      // A state-changing request must say it comes from this site; a missing Origin is refused too.
      if (req.headers.origin !== this.#origin)
        return this.#json(res, 403, { error: "cross-origin request refused" });
    }
    // The local listener's owner credentials have no meaning here; the cookie is cleared.
    if (tokenFromCookie(req.headers.cookie, OWNER_COOKIE) != null)
      return this.#text(res, 403, "This sign-in does not work here. Sign in with your passkey.", {
        "set-cookie": `${OWNER_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
      });
    if (
      url.searchParams.has("key") ||
      url.searchParams.has("login") ||
      url.searchParams.has("invite")
    )
      return this.#text(res, 403, "This link does not work here. Sign in with your passkey.");
    // Only the session cookie goes on: no reviewer or request cookie can change who this is.
    const secret = tokenFromCookie(req.headers.cookie, SESSION_COOKIE);
    req.headers.cookie = secret ? `${SESSION_COOKIE}=${secret}` : "";
    if (url.pathname.startsWith("/cloud/")) return this.#cloudRoute(req, res, url, method);
    const kind = route(url.pathname, method);
    if (kind === "none" || OWNER_ONLY_V1.some((re) => re.test(url.pathname)))
      return this.#text(res, 404, "not found");
    if (kind === "public") return void (await owner(null));
    const session = this.session(req);
    if (!session) {
      // Signed out: the root is the sign-in page, with nothing of the hub on it.
      if (url.pathname === "/" && read) return this.#page(res, "signin", req);
      return this.#text(res, 401, "Sign in first: open / and use your passkey.");
    }
    await owner(session);
  }

  // ── /cloud/* ──

  async #cloudRoute(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    method: string,
  ): Promise<void> {
    const signin = this.#signin as CloudSignIn;
    const who = CloudListener.who(req);
    const p = url.pathname;
    try {
      if (method === "POST") {
        const body = await this.#body(req);
        if (p === "/cloud/signin/options") return this.#json(res, 200, signin.signInOptions());
        if (p === "/cloud/signin") return this.#signedIn(res, signin.signIn(body, who));
        if (p === "/cloud/enroll/options")
          return this.#json(res, 200, signin.enrollOptions(body.token, who));
        if (p === "/cloud/enroll") return this.#signedIn(res, signin.enroll(body, who));
        const session = this.session(req);
        if (!session) return this.#json(res, 401, { error: "sign in first" });
        if (p === "/cloud/recheck/options")
          return this.#json(res, 200, signin.recheckOptions(session));
        if (p === "/cloud/recheck") {
          signin.recheck(session, body, who);
          return this.#json(res, 200, { ok: true });
        }
        if (p === "/cloud/passkeys/options")
          return this.#json(res, 200, signin.addOptions(session));
        if (p === "/cloud/passkeys") {
          const added = signin.addPasskey(session, body, who);
          this.#log("cloud-passkey-added", added.id);
          return this.#json(res, 200, { ok: true, id: added.id, name: added.name });
        }
        const removed = /^\/cloud\/passkeys\/(pk[a-f0-9]{12})\/remove$/.exec(p);
        if (removed) {
          const ended = signin.removePasskey(session, removed[1], who);
          this.#ended(ended);
          // The passkey signed this session in: it ended with it.
          const self = ended.includes(session.id);
          return this.#json(
            res,
            200,
            { ok: true, signedOut: self },
            self ? { "set-cookie": clearSession() } : {},
          );
        }
        const revoked = /^\/cloud\/sessions\/(cs[a-f0-9]{12})\/revoke$/.exec(p);
        if (revoked) {
          this.#ended(signin.revokeSession(session, revoked[1], who));
          const self = revoked[1] === session.id;
          return this.#json(res, 200, { ok: true }, self ? { "set-cookie": clearSession() } : {});
        }
        if (p === "/cloud/signout") {
          this.#ended(signin.revokeSession(session, session.id, who));
          return this.#json(res, 200, { ok: true }, { "set-cookie": clearSession() });
        }
        return this.#text(res, 404, "not found");
      }
      if (method !== "GET" && method !== "HEAD") return this.#text(res, 404, "not found");
      const session = this.session(req);
      if (p === "/cloud/account") {
        if (!session) return this.#text(res, 401, "Sign in first: open / and use your passkey.");
        return this.#page(res, "account", req);
      }
      if (p === "/cloud/api/account") {
        if (!session) return this.#json(res, 401, { error: "sign in first" });
        return this.#json(res, 200, { ...signin.account(session), notice: this.#notice() });
      }
      return this.#text(res, 404, "not found");
    } catch (err) {
      if (err instanceof SignInRefused) return this.#json(res, err.status, { error: err.message });
      throw err;
    }
  }

  #signedIn(res: http.ServerResponse, made: { session: SessionRow; secret: string }): void {
    this.#log("cloud-signin", made.session.id);
    const maxAge = Math.max(0, Math.floor((made.session.expires_at - Date.now()) / 1000));
    this.#json(
      res,
      200,
      { ok: true },
      {
        "set-cookie": `${SESSION_COOKIE}=${made.secret}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.min(maxAge, SESSION_MAX_AGE_MS / 1000)}`,
      },
    );
  }

  /** A small JSON body; the content type must say JSON, so a plain HTML form cannot post here. */
  async #body(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    if (!/^application\/json\b/i.test(String(req.headers["content-type"] || "")))
      throw new SignInRefused("a JSON body is expected", 415);
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const c of req as AsyncIterable<Buffer>) {
      size += c.length;
      if (size > JSON_BODY_MAX) throw new SignInRefused("payload too large", 413);
      chunks.push(c);
    }
    if (!size) return {};
    try {
      const v: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
    } catch {
      // below
    }
    throw new SignInRefused("bad JSON", 400);
  }

  // ── answers ──

  #headers(res: http.ServerResponse, pathname: string): void {
    // The artifact frame is framed by the review page on this origin and carries its own sandbox policy.
    const frame = /^\/s\/[a-f0-9]{12}\/a\//.test(pathname);
    if (!frame) res.setHeader("content-security-policy", CLOUD_CSP);
    res.setHeader("x-frame-options", frame ? "SAMEORIGIN" : "DENY");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "same-origin");
    res.setHeader("strict-transport-security", "max-age=31536000");
    res.setHeader("cross-origin-opener-policy", "same-origin");
    res.setHeader("permissions-policy", "camera=(), microphone=(), geolocation=()");
  }

  #json(
    res: http.ServerResponse,
    status: number,
    body: unknown,
    headers: http.OutgoingHttpHeaders = {},
  ): void {
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    });
    res.end(JSON.stringify(body));
  }

  #text(
    res: http.ServerResponse,
    status: number,
    text: string,
    headers: http.OutgoingHttpHeaders = {},
  ): void {
    res.writeHead(status, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    });
    res.end(text);
  }

  /** The sign-in or account page: static markup, the data comes from /cloud/api/account. */
  #page(res: http.ServerResponse, page: "signin" | "account", req: http.IncomingMessage): void {
    const stale = tokenFromCookie(req.headers.cookie, SESSION_COOKIE) != null && page === "signin";
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      ...(stale ? { "set-cookie": clearSession() } : {}),
    });
    res.end(cloudPage(page, this.#version));
  }
}

function clearSession(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function hostOf(req: http.IncomingMessage): string {
  return String(req.headers.host || "")
    .toLowerCase()
    .replace(/:\d+$/, "");
}

/**
 * What a path is on the cloud listener: `public` (static assets, and the artifact frame's files, whose
 * token in the path is their credential), `owner` (needs a session), or `none` (404). Deny by default.
 */
export function route(pathname: string, method: string): "public" | "owner" | "none" {
  const read = method === "GET" || method === "HEAD";
  if (read && (pathname.startsWith("/__austere/") || pathname === "/favicon.ico")) return "public";
  if (read && /^\/s\/[a-f0-9]{12}\/a\/[A-Za-z0-9_-]{43}\//.test(pathname)) return "public";
  if (pathname === "/" || pathname === "/notes") return read ? "owner" : "none";
  if (pathname.startsWith("/hub/")) return "owner";
  if (/^\/s\/[a-f0-9]{12}(\/.*)?$/.test(pathname)) return "owner";
  return "none";
}

const PAGE_CSS = `
:root{color-scheme:dark;--bg:#0b0d10;--fg:#e6e8eb;--muted:#9aa3ad;--line:#262b31;--accent:#7cc4ff;--warn:#f5c26b;--err:#ff8a80}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:720px;margin:0 auto;padding:48px 20px}h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:32px 0 8px}
p{color:var(--muted);margin:8px 0}button{font:inherit;min-height:44px;padding:8px 16px;border-radius:8px;border:1px solid var(--line);background:#161a1f;color:var(--fg);cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:#04121f;font-weight:600}button:disabled{opacity:.6;cursor:default}
input{font:inherit;min-height:44px;width:100%;padding:8px 12px;border-radius:8px;border:1px solid var(--line);background:#11151a;color:var(--fg)}
label{display:block;margin:12px 0 4px}details{margin-top:32px;border-top:1px solid var(--line);padding-top:16px}summary{cursor:pointer;min-height:44px;display:flex;align-items:center}
ul{list-style:none;padding:0;margin:0}li{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap;border-bottom:1px solid var(--line);padding:10px 0}
li span{color:var(--muted);font-size:13px}.status{min-height:24px}.status[data-level=error]{color:var(--err)}.notice{border:1px solid var(--warn);color:var(--warn);border-radius:8px;padding:10px 12px}
.notice[data-level=error]{border-color:var(--err);color:var(--err)}a{color:var(--accent)}
`;

/** The markup of `/` signed out and of `/cloud/account`: no title or data of any page, no inline script. */
export function cloudPage(page: "signin" | "account", version: string): string {
  const head = `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<title>${page === "signin" ? "Sign in" : "Passkeys and sessions"} · austere</title>
<style>${PAGE_CSS}</style>
<script src="/__austere/chrome/cloud-signin.js?v=${escapeHtml(version)}" defer></script>
</head>`;
  if (page === "signin")
    return `${head}
<body data-page="signin">
<main>
<h1>austere</h1>
<p>Sign in with the passkey you set up for this address.</p>
<p class="status" id="status" role="status" aria-live="polite"></p>
<button type="button" class="primary" id="signin">Sign in with a passkey</button>
<details>
<summary>Set up a passkey with a setup token</summary>
<p>The first time, or to recover: the value of <code>AUSTERE_AXI_CLOUD_SETUP_TOKEN</code> on the service. A token works once.</p>
<form id="enroll">
<label for="token">Setup token</label>
<input id="token" name="token" type="password" autocomplete="off" required>
<label for="name">Name for this passkey</label>
<input id="name" name="name" maxlength="60" placeholder="Mac">
<p><button type="submit" class="primary">Set up passkey</button></p>
</form>
</details>
<noscript><p>Signing in needs JavaScript.</p></noscript>
</main>
</body>
</html>`;
  return `${head}
<body data-page="account">
<main>
<p><a href="/">← Hub</a></p>
<h1>Passkeys and sessions</h1>
<div id="notice"></div>
<p class="status" id="status" role="status" aria-live="polite"></p>
<h2>Passkeys</h2>
<ul id="passkeys"></ul>
<label for="name">Name for a new passkey</label>
<input id="name" maxlength="60" placeholder="Phone">
<p><button type="button" id="add">Add a passkey</button></p>
<h2>Sessions</h2>
<ul id="sessions"></ul>
<p><button type="button" id="signout">Sign out</button></p>
<h2>Sign-in log</h2>
<ul id="audit"></ul>
<h2>Failed tries</h2>
<ul id="failed"></ul>
<noscript><p>This page needs JavaScript.</p></noscript>
</main>
</body>
</html>`;
}
