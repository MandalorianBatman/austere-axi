// Cloud mode (`server --cloud`, docs/cloud-mode.md): a real server with a cloud listener, reached the way
// Railway's edge reaches it: plain HTTP on the cloud port, Host and Origin of the HTTPS address, X-Real-IP.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { OWNER_COOKIE, ownerKey } from "../src/cli/invites.ts";
import { CLOUD_CSP, route, tokenNotice } from "../src/cli/cloud-listener.ts";
import { redactTokens } from "../src/cli/server.ts";
import { FakePasskey } from "./passkey.ts";
import { ownerHeaders } from "./owner.ts";
import { freePort } from "./port.ts";

const PORT = await freePort();
const CLOUD_PORT = await freePort();
const HOST = "austere.example.test";
const ORIGIN = `https://${HOST}`;
const TOKEN = "s".repeat(44);
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-cloud-"));
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "austere-cloud-work-"));
const FILE = path.join(WORK, "secret-plan.html");
const TITLE = "Quarterly secret plan";
let server: ChildProcess | undefined;
let pageId = "";

interface Res {
  status: number;
  body: string;
  json: Record<string, unknown>;
  headers: IncomingHttpHeaders;
}

/** A request to the cloud listener, as from the internet through the edge. */
function cloud(
  method: string,
  route: string,
  {
    body,
    headers = {},
    ip = "203.0.113.10",
  }: { body?: unknown; headers?: Record<string, string>; ip?: string } = {},
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request(
      {
        host: "127.0.0.1",
        port: CLOUD_PORT,
        method,
        path: route,
        headers: {
          host: HOST,
          "x-real-ip": ip,
          ...(payload ? { "content-type": "application/json" } : {}),
          ...(method !== "GET" && method !== "HEAD" ? { origin: ORIGIN } : {}),
          ...headers,
        },
      },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          let json: Record<string, unknown> = {};
          try {
            json = JSON.parse(data);
          } catch {}
          resolve({ status: res.statusCode ?? 0, body: data, json, headers: res.headers });
        });
      },
    );
    r.on("error", reject);
    r.end(payload);
  });
}

/** The CLI's call to the loopback control API, with the owner key. */
function api(method: string, route: string, body?: unknown): Promise<Res> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request(
      {
        host: "127.0.0.1",
        port: PORT,
        method,
        path: route,
        headers: { "content-type": "application/json", ...ownerHeaders(STATE) },
      },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: data,
            json: (() => {
              try {
                return JSON.parse(data);
              } catch {
                return {};
              }
            })(),
            headers: res.headers,
          }),
        );
      },
    );
    r.on("error", reject);
    r.end(payload);
  });
}

function sessionCookie(res: Res): string {
  const set = (res.headers["set-cookie"] ?? []).find((c) =>
    c.startsWith("__Host-austere_session="),
  );
  assert.ok(set, `no session cookie: ${res.status} ${res.body}`);
  return set.split(";")[0];
}

async function enroll(device: FakePasskey, token = TOKEN, ip?: string): Promise<string> {
  const o = await cloud("POST", "/cloud/enroll/options", { body: { token }, ip });
  assert.equal(o.status, 200, o.body);
  const pk = o.json.publicKey as Record<string, unknown>;
  const done = await cloud("POST", "/cloud/enroll", {
    body: {
      challengeId: o.json.challengeId,
      credential: device.register(String(pk.challenge)),
      name: "Mac",
    },
    ip,
  });
  assert.equal(done.status, 200, done.body);
  return sessionCookie(done);
}

async function signIn(device: FakePasskey): Promise<string> {
  const o = await cloud("POST", "/cloud/signin/options", { body: {} });
  const pk = o.json.publicKey as Record<string, unknown>;
  const done = await cloud("POST", "/cloud/signin", {
    body: { challengeId: o.json.challengeId, credential: device.sign(String(pk.challenge)) },
  });
  assert.equal(done.status, 200, done.body);
  return sessionCookie(done);
}

async function start(env: Record<string, string>): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    ["src/cli/main.ts", "server", "--cloud", "--port", String(PORT)],
    {
      env: {
        ...process.env,
        AUSTERE_AXI_STATE_DIR: STATE,
        AUSTERE_AXI_NO_TAILSCALE: "1",
        OPENUI_TELEMETRY_DISABLED: "1",
        AUSTERE_AXI_CLOUD_PORT: String(CLOUD_PORT),
        MULTICA_PAT_EXPIRES_AT: "",
        ...env,
      },
      stdio: "ignore",
    },
  );
  for (let i = 0; i < 200; i++) {
    try {
      if ((await cloud("GET", "/cloud/health")).status === 200) return child;
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("server did not start");
}

async function stop(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((r) => child.once("exit", r));
  child.kill();
  await exited;
}

before(async () => {
  fs.writeFileSync(
    FILE,
    `<!doctype html><html><head><title>${TITLE}</title><script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>
<body><script type="text/openui">
root = Stack([intro])
intro = TextContent("hello")
</script></body></html>`,
  );
  server = await start({ AUSTERE_AXI_LINK_URL: ORIGIN, AUSTERE_AXI_CLOUD_SETUP_TOKEN: TOKEN });
  const open = await api("POST", "/api/open", { file: FILE });
  assert.equal(open.status, 200, open.body);
  pageId = (open.json.session as { id: string }).id;
  // Cloud mode: no link carries the owner key to the public address.
  assert.equal((open.json.links as { remote?: string }).remote, undefined);
});

after(async () => {
  await stop(server);
  fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

/** Every route the server knows, read from its source: a route added later is walked too. */
function knownRoutes(): string[] {
  const src = fs.readFileSync("src/cli/server.ts", "utf8");
  const api = [...src.matchAll(/route === "([a-z/_-]+)"/g)].map((m) => m[1]);
  const subs = [...src.matchAll(/sub === "(\/[a-z/_-]*)"/g)].map((m) => m[1]);
  const paths = [...src.matchAll(/url\.pathname(?: ===|\.startsWith\()\s*"(\/[a-z/_.-]*)"/g)].map(
    (m) => m[1],
  );
  const out = new Set<string>();
  for (const r of api) {
    out.add(`/api/${r}`);
    out.add(`/hub/api/${r}`);
  }
  for (const s of subs) out.add(`/s/${pageId}${s}`);
  for (const p of paths) out.add(p);
  for (const p of ["/hub/open/x", "/hub/archive/x", "/api/sessions/x/wake-poll", "/s/000000000000"])
    out.add(p);
  for (const p of ["/cloud/", "/cloud/x", "/.env", "/state/hub.db", "/owner.key", "/x"]) out.add(p);
  return [...out];
}

test("route walk, signed out: /api/* is 404, the hub and pages are 401, nothing names a page, and only / is the sign-in page", async () => {
  const routes = knownRoutes();
  assert.ok(routes.length > 60, `walked ${routes.length} routes`);
  for (const r of routes) {
    for (const method of ["GET", "POST"]) {
      const res = await cloud(method, r, method === "POST" ? { body: {} } : {});
      const kind = route(new URL(r, "http://x").pathname, method);
      const where = `${method} ${r} → ${res.status}`;
      assert.ok(
        !res.body.includes(TITLE) && !res.body.includes("secret-plan"),
        `${where} names the page`,
      );
      assert.equal(res.headers["content-security-policy"], CLOUD_CSP, `${where}: CSP`);
      assert.equal(res.headers["x-frame-options"], "DENY", `${where}: framing`);
      if (r.startsWith("/api/")) assert.equal(res.status, 404, where);
      else if (r === "/" && method === "GET") assert.equal(res.status, 200, where);
      else if (r.startsWith("/__austere/") || r === "/favicon.ico")
        assert.ok(method === "GET" ? res.status !== 401 : res.status === 404, where);
      else if (
        kind === "owner" &&
        !/\/(join|request|share)$|\/hub\/api\/(people|settings\/(cloud|network))/.test(r)
      )
        assert.equal(res.status, 401, where);
      else assert.ok(res.status === 404 || res.status === 401, where);
    }
  }
});

test("unauthenticated GET / is the empty sign-in shell: no inline script, no page title", async () => {
  const res = await cloud("GET", "/");
  assert.equal(res.status, 200);
  assert.match(res.body, /Sign in with a passkey/);
  assert.ok(!res.body.includes(TITLE));
  assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>/.test(res.body), "no inline script");
  assert.equal(res.headers["content-security-policy"], CLOUD_CSP);
  assert.match(String(res.headers["content-security-policy"]), /script-src 'self';/);
  assert.match(String(res.headers["content-security-policy"]), /frame-ancestors 'none'/);
  assert.equal(res.headers["strict-transport-security"], "max-age=31536000");
});

test("the health check answers any Host with the version only; another Host gets nothing else", async () => {
  const health = await cloud("GET", "/cloud/health", {
    headers: { host: "healthcheck.railway.app" },
  });
  assert.equal(health.status, 200);
  assert.deepEqual(Object.keys(health.json).sort(), ["ok", "version"]);
  assert.equal((await cloud("GET", "/", { headers: { host: "evil.example" } })).status, 404);
  assert.equal((await cloud("GET", "/api/health")).status, 404);
});

test("the owner cookie, ?key, ?login and ?invite are refused on the cloud listener, signed in or not", async () => {
  const key = ownerKey(STATE);
  const owner = ownerHeaders(STATE);
  const cookie = await enroll(new FakePasskey(ORIGIN), TOKEN);
  for (const extra of ["", `; ${cookie}`]) {
    const withOwnerCookie = await cloud("GET", "/", {
      headers: { cookie: `${owner.cookie}${extra}` },
    });
    assert.equal(withOwnerCookie.status, 403);
    assert.ok(
      (withOwnerCookie.headers["set-cookie"] ?? []).some((c) => c.startsWith(`${OWNER_COOKIE}=;`)),
      "the owner cookie is cleared",
    );
    const hub = await cloud("GET", "/hub/api/pages", {
      headers: { cookie: `${owner.cookie}${extra}` },
    });
    assert.equal(hub.status, 403);
  }
  for (const q of [`key=${key}`, "login=abc", "invite=abc"]) {
    assert.equal((await cloud("GET", `/?${q}`)).status, 403, q);
    assert.equal((await cloud("GET", `/s/${pageId}?${q}`, { headers: { cookie } })).status, 403, q);
  }
  // The control API is not on the cloud listener, whatever credential comes with it.
  const withKey = await cloud("GET", "/api/sessions", {
    headers: { "x-austere-key": key, cookie },
  });
  assert.equal(withKey.status, 404);
});

test("signed in: the hub and the page open with JSON boot and the CSP; reviewer routes and data-leaving settings are 404", async () => {
  const device = new FakePasskey(ORIGIN, "ed25519");
  const cookie = await (async () => {
    // The first test spent the token: a fresh one is how a second device enrolls when signed out (recovery).
    await stop(server);
    server = await start({
      AUSTERE_AXI_LINK_URL: ORIGIN,
      AUSTERE_AXI_CLOUD_SETUP_TOKEN: "r".repeat(44),
    });
    return enroll(device, "r".repeat(44));
  })();
  const hub = await cloud("GET", "/", { headers: { cookie } });
  assert.equal(hub.status, 200);
  assert.match(hub.body, /<script type="application\/json" id="austere-hub-boot">/);
  assert.ok(
    !/<script(?![^>]*\ssrc=)(?![^>]*type="application\/json")[^>]*>/.test(hub.body),
    "no inline script",
  );
  const boot = JSON.parse(/id="austere-hub-boot">(.*?)<\/script>/.exec(hub.body)![1]);
  assert.equal(boot.listener, "cloud");
  assert.equal(
    boot.notice.level,
    "warn",
    "MULTICA_PAT_EXPIRES_AT is not set: the expiry is unknown",
  );
  const pages = await cloud("GET", "/hub/api/pages", { headers: { cookie } });
  assert.equal(pages.status, 200);
  assert.ok(pages.body.includes(TITLE));
  const page = await cloud("GET", `/s/${pageId}`, { headers: { cookie } });
  assert.equal(page.status, 200);
  assert.match(page.body, /<script type="application\/json" id="austere-boot">/);
  assert.equal(page.headers["content-security-policy"], CLOUD_CSP);
  // The frame: framed by this origin only, with the artifact's sandbox.
  const frameUrl = JSON.parse(/id="austere-boot">(.*?)<\/script>/.exec(page.body)![1]).artifactUrl;
  const frame = await cloud("GET", frameUrl);
  assert.equal(frame.status, 200, "the frame's token is its credential, without a cookie");
  assert.equal(frame.headers["x-frame-options"], "SAMEORIGIN");
  assert.match(String(frame.headers["content-security-policy"]), /^sandbox /);
  assert.equal(
    (await cloud("GET", frameUrl.replace(/\/a\/[^/]+\//, `/a/${"x".repeat(43)}/`))).status,
    404,
  );
  for (const [method, r] of [
    ["POST", `/s/${pageId}/share`],
    ["POST", `/s/${pageId}/join`],
    ["GET", `/s/${pageId}/request`],
    ["GET", "/hub/api/people"],
    ["GET", "/hub/api/people/requests"],
    ["POST", "/hub/api/settings/cloud"],
    ["POST", "/hub/api/settings/network"],
  ])
    assert.equal(
      (await cloud(method, r, { headers: { cookie }, body: method === "POST" ? {} : undefined }))
        .status,
      404,
      r,
    );
  // The CLI in the container cannot make a share link either: it would point at the cloud listener.
  const share = await api("POST", "/api/share", { file: FILE, name: "Ann" });
  assert.equal(share.status, 409, share.body);
  assert.match(share.body, /owner-only/);
  const cloudOn = await api("POST", "/api/settings/cloud", { on: true });
  assert.equal(cloudOn.status, 409, cloudOn.body);
});

test("state-changing requests need this site's Origin, a JSON body, and at most 1 MB", async () => {
  const device = new FakePasskey(ORIGIN);
  // Sign-in options are public; each refusal below happens before any of them.
  assert.equal(
    (
      await cloud("POST", "/cloud/signin/options", {
        body: {},
        headers: { origin: "https://evil.example" },
      })
    ).status,
    403,
  );
  const noOrigin = await new Promise<number>((resolve, reject) => {
    const r = http.request(
      {
        host: "127.0.0.1",
        port: CLOUD_PORT,
        method: "POST",
        path: "/cloud/signin/options",
        headers: { host: HOST, "content-type": "application/json" },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    r.on("error", reject);
    r.end("{}");
  });
  assert.equal(noOrigin, 403);
  assert.equal(
    (await cloud("POST", "/cloud/signin/options", { headers: { "content-type": "text/plain" } }))
      .status,
    415,
  );
  const big = await cloud("POST", "/cloud/signin/options", {
    headers: { "content-length": String(2 * 1024 * 1024) },
  }).catch(() => ({ status: 413 }));
  assert.equal(big.status, 413);
  void device;
});

test("a second passkey can be added from a session after a passkey check; it then signs in", async () => {
  const mac = new FakePasskey(ORIGIN);
  const phone = new FakePasskey(ORIGIN, "rs256");
  await stop(server);
  server = await start({
    AUSTERE_AXI_LINK_URL: ORIGIN,
    AUSTERE_AXI_CLOUD_SETUP_TOKEN: "p".repeat(44),
  });
  const cookie = await enroll(mac, "p".repeat(44));
  // The setup token is spent: it cannot add the phone.
  assert.equal(
    (await cloud("POST", "/cloud/enroll/options", { body: { token: "p".repeat(44) } })).status,
    403,
  );
  const check = await cloud("POST", "/cloud/recheck/options", { headers: { cookie }, body: {} });
  const cpk = check.json.publicKey as Record<string, unknown>;
  const checked = await cloud("POST", "/cloud/recheck", {
    headers: { cookie },
    body: { challengeId: check.json.challengeId, credential: mac.sign(String(cpk.challenge)) },
  });
  assert.equal(checked.status, 200, checked.body);
  const o = await cloud("POST", "/cloud/passkeys/options", { headers: { cookie }, body: {} });
  assert.equal(o.status, 200, o.body);
  const pk = o.json.publicKey as Record<string, unknown>;
  const added = await cloud("POST", "/cloud/passkeys", {
    headers: { cookie },
    body: {
      challengeId: o.json.challengeId,
      credential: phone.register(String(pk.challenge)),
      name: "Phone",
    },
  });
  assert.equal(added.status, 200, added.body);
  const phoneCookie = await signIn(phone);
  assert.equal(
    (await cloud("GET", "/hub/api/pages", { headers: { cookie: phoneCookie } })).status,
    200,
  );
  const account = await cloud("GET", "/cloud/api/account", { headers: { cookie: phoneCookie } });
  assert.deepEqual((account.json.passkeys as { name: string }[]).map((p) => p.name).slice(-2), [
    "Mac",
    "Phone",
  ]);
});

test("a revoked session gets 401 on its next request; signing out does the same", async () => {
  const mac = new FakePasskey(ORIGIN);
  await stop(server);
  server = await start({
    AUSTERE_AXI_LINK_URL: ORIGIN,
    AUSTERE_AXI_CLOUD_SETUP_TOKEN: "v".repeat(44),
  });
  const first = await enroll(mac, "v".repeat(44));
  const second = await signIn(mac);
  assert.equal((await cloud("GET", "/hub/api/pages", { headers: { cookie: second } })).status, 200);
  const account = await cloud("GET", "/cloud/api/account", { headers: { cookie: first } });
  const other = (account.json.sessions as { id: string; current: boolean }[]).find(
    (s) => !s.current,
  )!;
  const revoked = await cloud("POST", `/cloud/sessions/${other.id}/revoke`, {
    headers: { cookie: first },
    body: {},
  });
  assert.equal(revoked.status, 200, revoked.body);
  assert.equal((await cloud("GET", "/hub/api/pages", { headers: { cookie: second } })).status, 401);
  assert.equal((await cloud("GET", `/s/${pageId}`, { headers: { cookie: second } })).status, 401);
  assert.equal(
    (await cloud("GET", "/cloud/api/account", { headers: { cookie: second } })).status,
    401,
  );
  // Signed out on / is the sign-in page again, and the dead cookie is cleared.
  const root = await cloud("GET", "/", { headers: { cookie: second } });
  assert.match(root.body, /Sign in with a passkey/);
  assert.ok(
    (root.headers["set-cookie"] ?? []).some((c) => c.startsWith("__Host-austere_session=;")),
  );
  assert.equal(
    (await cloud("POST", "/cloud/signout", { headers: { cookie: first }, body: {} })).status,
    200,
  );
  assert.equal((await cloud("GET", "/hub/api/pages", { headers: { cookie: first } })).status, 401);
});

test("the session cookie is __Host-, HttpOnly, Secure, SameSite=Lax and lasts 30 days", async () => {
  await stop(server);
  server = await start({
    AUSTERE_AXI_LINK_URL: ORIGIN,
    AUSTERE_AXI_CLOUD_SETUP_TOKEN: "c".repeat(44),
  });
  const o = await cloud("POST", "/cloud/enroll/options", { body: { token: "c".repeat(44) } });
  const device = new FakePasskey(ORIGIN);
  const pk = o.json.publicKey as Record<string, unknown>;
  const done = await cloud("POST", "/cloud/enroll", {
    body: { challengeId: o.json.challengeId, credential: device.register(String(pk.challenge)) },
  });
  const set = (done.headers["set-cookie"] ?? []).find((c) =>
    c.startsWith("__Host-austere_session="),
  )!;
  assert.match(set, /; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=(\d+)$/);
  const age = Number(/Max-Age=(\d+)/.exec(set)![1]);
  assert.ok(age > 30 * 86_400 - 60 && age <= 30 * 86_400, String(age));
  assert.ok(!/Domain=/i.test(set));
});

test("rate limits and the audit log use the client address from X-Real-IP, never X-Forwarded-For", async () => {
  await stop(server);
  const token = "z".repeat(44);
  server = await start({ AUSTERE_AXI_LINK_URL: ORIGIN, AUSTERE_AXI_CLOUD_SETUP_TOKEN: token });
  const tries = (ip: string, xff: string) =>
    cloud("POST", "/cloud/enroll/options", {
      body: { token: "wrong" },
      ip,
      headers: { "x-forwarded-for": xff },
    });
  for (let i = 0; i < 5; i++)
    assert.equal((await tries("198.51.100.1", `10.0.0.${i}`)).status, 403);
  // The sixth from the same X-Real-IP is limited, whatever X-Forwarded-For says; the right token too.
  assert.equal((await tries("198.51.100.1", "10.9.9.9")).status, 429);
  assert.equal(
    (await cloud("POST", "/cloud/enroll/options", { body: { token }, ip: "198.51.100.1" })).status,
    429,
  );
  // Another client address is its own bucket: one attacker cannot lock the owner out.
  assert.equal((await tries("198.51.100.2", "198.51.100.1")).status, 403);
  const cookie = await enroll(new FakePasskey(ORIGIN), token, "192.0.2.44");
  const account = await cloud("GET", "/cloud/api/account", {
    headers: { cookie },
    ip: "192.0.2.44",
  });
  const audit = account.json.audit as { event: string; ip: string }[];
  assert.equal(audit.find((a) => a.event === "enroll")?.ip, "192.0.2.44");
  const failed = account.json.failed as { event: string; ip: string }[];
  assert.ok(failed.some((a) => a.event === "setup-refused" && a.ip === "198.51.100.1"));
  assert.equal((account.json.sessions as { ip: string }[])[0].ip, "192.0.2.44");
});

test("the server log never holds a setup token, a session secret or a Multica token", async () => {
  const log = fs.readFileSync(path.join(STATE, "server.log"), "utf8");
  for (const t of ["s", "r", "p", "v", "c", "z"])
    assert.ok(!log.includes(t.repeat(44)), `token ${t}`);
  assert.ok(!/__Host-austere_session=[A-Za-z0-9_-]{20}/.test(log));
  assert.equal(
    redactTokens("login mul_7f22c3aa9d3b239f3ccf36e9fd18b97e59a47a81 ok"),
    "login mul_…7a81 ok",
  );
  assert.equal(redactTokens("mcn_abcdefgh1234 mat_short"), "mcn_…1234 mat_short");
});

test("the token banner: unknown, near (from day 76 of 90) and past; none before that", () => {
  const day = 86_400_000;
  const now = Date.parse("2026-12-01T12:00:00Z");
  assert.equal(tokenNotice(undefined, now)?.level, "warn");
  assert.match(tokenNotice("next year", now)!.text, /unknown/);
  assert.equal(tokenNotice("2027-02-28", now), null);
  assert.match(tokenNotice("2026-12-14", now)!.text, /in 13 days/);
  assert.equal(tokenNotice("2026-12-01", now)?.level, "error");
  assert.ok(tokenNotice("2026-12-15", now + day));
});

test("without AUSTERE_AXI_LINK_URL the cloud listener answers its health check and nothing else; an http link URL does not start", async () => {
  await stop(server);
  server = await start({ AUSTERE_AXI_LINK_URL: "" });
  assert.equal((await cloud("GET", "/cloud/health")).status, 200);
  for (const r of ["/", "/hub/api/pages", "/cloud/signin/options", `/s/${pageId}`])
    assert.equal((await cloud("GET", r)).status, 404, r);
  await stop(server);
  const bad = spawn(
    process.execPath,
    ["src/cli/main.ts", "server", "--cloud", "--port", String(PORT)],
    {
      env: {
        ...process.env,
        AUSTERE_AXI_STATE_DIR: STATE,
        AUSTERE_AXI_NO_TAILSCALE: "1",
        AUSTERE_AXI_CLOUD_PORT: String(CLOUD_PORT),
        AUSTERE_AXI_LINK_URL: `http://${HOST}`,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let err = "";
  bad.stdout?.on("data", (c) => (err += c));
  bad.stderr?.on("data", (c) => (err += c));
  const code = await new Promise((r) => bad.once("exit", r));
  assert.notEqual(code, 0);
  assert.match(err, /https AUSTERE_AXI_LINK_URL/);
  server = undefined;
});

/** Open the page's event stream as `cookie`; resolves once the snapshot came, with a promise of the stream's end. */
function openStream(cookie: string): Promise<{ ended: Promise<void>; events: string[] }> {
  return new Promise((resolve, reject) => {
    const events: string[] = [];
    const r = http.get(
      {
        host: "127.0.0.1",
        port: CLOUD_PORT,
        path: `/s/${pageId}/events`,
        headers: { host: HOST, cookie, "x-real-ip": "203.0.113.10" },
      },
      (res) => {
        if (res.statusCode !== 200) return reject(new Error(`events: ${res.statusCode}`));
        const ended = new Promise<void>((done) => res.on("close", () => done()));
        res.setEncoding("utf8");
        res.on("data", (c: string) => {
          events.push(c);
          if (c.includes("event: snapshot")) resolve({ ended, events });
        });
      },
    );
    r.on("error", reject);
  });
}

test("a revoked session's open event stream is closed, and its frame link stops working; the owner key's frame token never works here", async () => {
  const mac = new FakePasskey(ORIGIN);
  await stop(server);
  server = await start({
    AUSTERE_AXI_LINK_URL: ORIGIN,
    AUSTERE_AXI_CLOUD_SETUP_TOKEN: "e".repeat(44),
  });
  const owner = await enroll(mac, "e".repeat(44));
  const thief = await signIn(mac);
  const page = await cloud("GET", `/s/${pageId}`, { headers: { cookie: thief } });
  const frameUrl = JSON.parse(/id="austere-boot">(.*?)<\/script>/.exec(page.body)![1]).artifactUrl;
  assert.equal((await cloud("GET", frameUrl)).status, 200);
  // The frame token of the local listeners (derived from the owner key alone) does not open the frame here.
  const fixed = crypto
    .createHmac("sha256", ownerKey(STATE))
    .update(`austere-axi asset\0${pageId}\0owner`)
    .digest("base64url");
  assert.equal((await cloud("GET", frameUrl.replace(/\/a\/[^/]+\//, `/a/${fixed}/`))).status, 404);
  const stream = await openStream(thief);
  const account = await cloud("GET", "/cloud/api/account", { headers: { cookie: owner } });
  const id = (account.json.sessions as { id: string; current: boolean }[]).find(
    (s) => !s.current,
  )!.id;
  assert.equal(
    (await cloud("POST", `/cloud/sessions/${id}/revoke`, { headers: { cookie: owner }, body: {} }))
      .status,
    200,
  );
  const closed = await Promise.race([
    stream.ended.then(() => true),
    new Promise<boolean>((r) => setTimeout(() => r(false), 3000)),
  ]);
  assert.ok(closed, "the revoked session's stream is closed at once");
  assert.equal((await cloud("GET", frameUrl)).status, 404, "its frame link died with it");
  // The owner's own session still opens the page and a stream.
  const mine = await openStream(owner);
  assert.ok(mine.events.join("").includes("event: snapshot"));
});
