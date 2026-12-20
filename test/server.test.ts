import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import type { ChildProcess } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import crypto from "node:crypto";
import { LoginCodes, ownerCookieName } from "../src/cli/invites.ts";
import { VERSION } from "../src/cli/paths.ts";
import { ownerHeaders } from "./owner.ts";
import { freePort } from "./port.ts";
import { waitForHealth } from "./health.ts";

const PORT = await freePort();
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-test-"));
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "austere-work-"));
const FILE = path.join(WORK, "plan.html");
let server: ChildProcess | undefined;
const OWNER = ownerHeaders(STATE);

/** The JSON bodies the server answers with, as far as these tests read them. */
interface ApiData {
  status: string;
  session: { id: string; archived: boolean };
  items: { kind: string; text?: string }[];
  cursor?: number;
  links: { local: string; remote?: string };
  proof?: string;
}

interface Res<T> {
  status: number | undefined;
  data: T;
  headers: IncomingHttpHeaders;
}

/** As the owner: the CLI's key header and the owner cookie. */
function req<T = ApiData>(
  method: string,
  route: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Res<T>> {
  return bare<T>(method, route, body, { ...OWNER, ...headers });
}

/** As any local process: loopback, and no owner key. */
function bare<T = ApiData>(
  method: string,
  route: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Res<T>> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request(
      {
        host: "127.0.0.1",
        port: PORT,
        method,
        path: route,
        headers: { "content-type": "application/json", ...headers },
      },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          let parsed: unknown = data;
          try {
            parsed = JSON.parse(data);
          } catch {}
          resolve({ status: res.statusCode, data: parsed as T, headers: res.headers });
        });
      },
    );
    r.on("error", reject);
    if (payload) r.write(payload);
    r.end();
  });
}

before(async () => {
  fs.writeFileSync(
    FILE,
    `<!doctype html><html><head><title>Plan</title><script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>
<body><script type="text/openui">
root = Stack([intro])
intro = TextContent("hello")
</script></body></html>`,
  );
  fs.writeFileSync(path.join(WORK, "shot.png"), "png");
  server = spawn(process.execPath, ["src/cli/main.ts", "server", "--port", String(PORT)], {
    env: {
      ...process.env,
      AUSTERE_AXI_STATE_DIR: STATE,
      AUSTERE_AXI_NO_TAILSCALE: "1",
      OPENUI_TELEMETRY_DISABLED: "1",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  await waitForHealth(PORT, server);
});

after(async () => {
  if (server && server.exitCode === null) {
    const child = server;
    const exited = new Promise((r) => child.once("exit", r));
    server.kill();
    await exited;
  }
  fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test("open, poll, send, reply, archive", async () => {
  const open = await req("POST", "/api/open", { file: FILE });
  assert.equal(open.status, 200);
  assert.equal(open.data.session.archived, false);
  const id = open.data.session.id;

  const older = req("POST", "/api/poll", { file: FILE });
  await new Promise((r) => setTimeout(r, 100));
  const pollP = req("POST", "/api/poll", { file: FILE });
  assert.equal((await older).data.status, "replaced", "the newest listener wins");

  const host = { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}` };
  const sent = await req(
    "POST",
    `/s/${id}/send`,
    {
      items: [
        { kind: "annotation", target: "intro", component: "TextContent", note: "louder" },
        { kind: "message", text: "thanks" },
      ],
    },
    host,
  );
  assert.equal(sent.status, 200);
  const poll = await pollP;
  assert.equal(poll.data.status, "feedback");
  assert.deepEqual(
    poll.data.items.map((i) => i.kind),
    ["annotation", "message"],
  );

  const reply = await req("POST", "/api/reply", { file: FILE, text: "Made it louder." });
  assert.equal(reply.status, 200);

  const crossOrigin = await req(
    "POST",
    `/s/${id}/archive`,
    {},
    { ...host, origin: "http://evil.example" },
  );
  assert.equal(crossOrigin.status, 403);

  assert.equal((await req("POST", `/s/${id}/archive`, {}, host)).status, 200);
  assert.equal(
    (await req("POST", `/s/${id}/send`, { items: [{ kind: "message", text: "late" }] }, host))
      .status,
    409,
    "an archived page refuses notes",
  );
  const reopened = await req("POST", "/api/open", { file: FILE });
  assert.equal(reopened.data.session.archived, true, "open leaves it archived");
  assert.equal((await req("POST", "/api/unarchive", { file: FILE })).status, 200);
  assert.equal(
    (await req("POST", `/s/${id}/send`, { items: [{ kind: "message", text: "back" }] }, host))
      .status,
    200,
  );
  const back = await req("POST", "/api/poll", { file: FILE });
  assert.equal(back.data.items[0].text, "back");
  await req("POST", "/api/reply", { file: FILE, text: "ok", cursor: back.data.cursor }); // acknowledge it, so later tests start clean
});

test("feedback sent while no agent listens waits for the next poll", async () => {
  const open = await req("POST", "/api/open", { file: FILE });
  const id = open.data.session.id;
  const host = { host: `127.0.0.1:${PORT}` };
  await req(
    "POST",
    `/s/${id}/send`,
    { items: [{ kind: "message", text: "queued while away" }] },
    host,
  );
  const poll = await req("POST", "/api/poll", { file: FILE });
  assert.equal(poll.data.status, "feedback");
  assert.equal(poll.data.items[0].text, "queued while away");
});

test("serves the artifact with a local runtime and confines sibling files", async () => {
  const open = await req("POST", "/api/open", { file: FILE });
  const id = open.data.session.id;
  const host = { host: `127.0.0.1:${PORT}` };
  const page = await req<string>("GET", `/s/${id}/a/plan.html`, undefined, host);
  assert.equal(page.status, 200);
  assert.match(page.data, /src="\/__austere\/austere\.js/);
  assert.doesNotMatch(page.data, /jsdelivr/);
  assert.equal((await req("GET", `/s/${id}/a/shot.png`, undefined, host)).status, 200);
  assert.equal(
    (await req("GET", `/s/${id}/a/..%2F..%2Fetc%2Fpasswd`, undefined, host)).status,
    404,
  );
  assert.equal(
    (await req("GET", `/s/${id}/a/plan.html`, undefined, { host: "evil.example" })).status,
    403,
  );
});

test("an exported copy is served as it is, without a second runtime", async () => {
  const file = path.join(path.dirname(FILE), "plan.export.html");
  const html = fs
    .readFileSync(FILE, "utf8")
    .replace(
      /<script src="[^"]*"><\/script>/,
      '<script type="application/x-austere-gzip" data-austere-inline="austere.js">AAAA</script>',
    );
  fs.writeFileSync(file, html);
  const id = (await req("POST", "/api/open", { file })).data.session.id;
  const page = await req<string>("GET", `/s/${id}/a/plan.export.html`, undefined, {
    host: `127.0.0.1:${PORT}`,
  });
  assert.equal(page.status, 200);
  assert.equal(page.data, html);
});

test("runtime assets: gzip when accepted, 304 when unchanged", async () => {
  const host = { host: `127.0.0.1:${PORT}` };
  const plain = await bare<string>("GET", "/__austere/spec.json", undefined, host);
  assert.equal(plain.status, 200);
  assert.equal(plain.headers["content-encoding"], undefined);
  const gz = await bare<string>("GET", "/__austere/spec.json", undefined, {
    ...host,
    "accept-encoding": "gzip, br",
  });
  assert.equal(gz.headers["content-encoding"], "gzip");
  assert.ok(Number(gz.headers["content-length"]) < Number(plain.headers["content-length"]));
  assert.notEqual(gz.headers.etag, plain.headers.etag);
  const again = await bare<string>("GET", "/__austere/spec.json", undefined, {
    ...host,
    "accept-encoding": "gzip",
    "if-none-match": String(gz.headers.etag),
  });
  assert.equal(again.status, 304);
  assert.equal(again.data, "");
});

// ── the owner key on loopback ──

const posix = process.platform !== "win32";
const mode = (p: string) => fs.statSync(p).mode & 0o777;

function cli(
  env: Record<string, string>,
  ...args: string[]
): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["src/cli/main.ts", ...args], {
      env: {
        ...process.env,
        AUSTERE_AXI_NO_TAILSCALE: "1",
        OPENUI_TELEMETRY_DISABLED: "1",
        ...env,
      },
    });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ code, out }));
  });
}

test("another local process without the owner key cannot read files, sessions or pages", async () => {
  const secret = path.join(WORK, "credentials");
  fs.writeFileSync(secret, "DUMMY-SECRET\n", { mode: 0o600 });
  fs.mkdirSync(path.join(WORK, "sub"), { recursive: true });
  fs.writeFileSync(path.join(WORK, "sub", "private.txt"), "DUMMY-SIBLING\n");

  const json = { "content-type": "application/json" };
  assert.equal(
    (await bare("POST", "/api/open", { file: secret })).status,
    403,
    "/api/open needs the key",
  );
  assert.equal(
    (await bare("POST", "/api/open", { file: secret }, { "x-austere-key": "wrong" })).status,
    403,
    "a wrong key is refused",
  );
  assert.equal((await bare("GET", "/api/sessions")).status, 403, "/api/sessions needs the key");
  assert.equal((await bare("POST", "/api/shutdown", {})).status, 403);

  // The owner opened the file; a keyless peer still cannot read it or its directory.
  const open = await req("POST", "/api/open", { file: secret });
  assert.equal(open.status, 200);
  const id = open.data.session.id;
  assert.equal(
    open.data.links.local,
    `http://127.0.0.1:${PORT}/s/${id}`,
    "the local link carries no key",
  );
  assert.equal(open.data.links.remote, undefined);
  const host = { host: `127.0.0.1:${PORT}`, ...json };
  for (const p of [
    `/s/${id}/a/credentials`,
    `/s/${id}/a/sub/private.txt`,
    `/s/${id}`,
    `/s/${id}/events`,
    "/",
  ]) {
    const r = await bare("GET", p, undefined, host);
    assert.equal(r.status, 403, `${p} is refused without the owner cookie`);
    assert.doesNotMatch(String(r.data), /DUMMY/);
  }
  assert.match(
    (await bare<string>("GET", `/s/${id}`, undefined, host)).data,
    /austere-axi login/,
    "the owner is told how to get in",
  );
  assert.match(
    (await req<string>("GET", `/s/${id}/a/credentials`, undefined, host)).data,
    /DUMMY-SECRET/,
    "the owner still can",
  );
  assert.equal((await req("GET", "/api/sessions")).status, 200);
});

test("health proves the server holds the owner key without giving it away", async () => {
  const key = OWNER["x-austere-key"];
  const r = await bare("GET", "/api/health?nonce=abc123");
  assert.equal(r.status, 200);
  assert.equal(
    r.data.proof,
    crypto.createHmac("sha256", key).update(`${PORT}:abc123`).digest("base64url"),
    "bound to the server's port",
  );
  assert.ok(!JSON.stringify(r.data).includes(key));
  assert.equal((await bare("GET", "/api/health")).data.proof, undefined);
});

/**
 * A listener on a free port that answers health like austere-axi, and records every request.
 * `healthBody` may be a function of the request URL, for a listener that relays another server.
 */
async function fakeServer(
  healthBody: object | ((url: string) => Promise<unknown>),
  { stays = false } = {},
) {
  const port = await freePort();
  const seen: { method: string | undefined; url: string; key: string | string[] | undefined }[] =
    [];
  const fake = http.createServer(async (rq, rs) => {
    if (rq.url === undefined) throw new Error("request without a url");
    seen.push({ method: rq.method, url: rq.url, key: rq.headers["x-austere-key"] });
    rs.setHeader("content-type", "application/json");
    if (rq.url.startsWith("/api/health"))
      return rs.end(
        JSON.stringify(typeof healthBody === "function" ? await healthBody(rq.url) : healthBody),
      );
    if (rq.url === "/api/shutdown" && !stays) {
      rs.end(JSON.stringify({ ok: true }));
      fake.close();
      fake.closeAllConnections();
      return;
    }
    rs.end(
      JSON.stringify({
        status: "feedback",
        items: [{ kind: "message", text: "DUMMY-INJECTED" }],
        links: { local: "http://attacker.invalid/" },
      }),
    );
  });
  await new Promise<void>((r) => fake.listen(port, "127.0.0.1", r));
  return {
    port,
    seen,
    close: () => new Promise<void>((r) => (fake.listening ? fake.close(() => r()) : r())),
  };
}

test("the CLI refuses a port squatter that cannot prove it holds the owner key", async () => {
  const state = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "austere-squat-")), "state");
  try {
    for (const proof of ["AAAA", crypto.randomBytes(32).toString("base64url")]) {
      const fake = await fakeServer({
        name: "austere-axi",
        version: "999.0.0",
        stateDir: state,
        proof,
        listen: ["127.0.0.1"],
        hub: false,
        hubWanted: false,
      });
      try {
        const env = {
          AUSTERE_AXI_STATE_DIR: state,
          AUSTERE_AXI_PORT: String(fake.port),
          AUSTERE_AXI_NO_OPEN: "1",
        };
        for (const args of [[FILE], ["poll", FILE], ["feedback", FILE]]) {
          const r = await cli(env, ...args);
          assert.doesNotMatch(
            r.out,
            /DUMMY-INJECTED|attacker\.invalid/,
            `${args[0]}: nothing from the squatter reaches the agent`,
          );
        }
        assert.ok(fake.seen.length > 0);
        assert.ok(
          fake.seen.every((x) => x.url.startsWith("/api/health?nonce=")),
          `only health was asked: ${JSON.stringify(fake.seen)}`,
        );
        assert.ok(
          fake.seen.every((x) => x.key === undefined),
          "the key never went to the squatter",
        );
        assert.match((await cli(env, FILE)).out, /not austere-axi/);
      } finally {
        await fake.close();
      }
    }
    if (posix) {
      assert.equal(mode(state), 0o700, "a new state dir is the owner's only");
      assert.equal(mode(path.join(state, "owner.key")), 0o600);
    }
  } finally {
    fs.rmSync(path.dirname(state), {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    });
  }
});

test("a squatter that relays the real server's health proof is still refused", async () => {
  // Same state dir, so the same key: only the port in the proof tells the relay from the server.
  const fake = await fakeServer(async (url: string) => (await bare<unknown>("GET", url)).data);
  try {
    const env = {
      AUSTERE_AXI_STATE_DIR: STATE,
      AUSTERE_AXI_PORT: String(fake.port),
      AUSTERE_AXI_NO_OPEN: "1",
    };
    const r = await cli(env, FILE);
    assert.match(r.out, /not austere-axi/, r.out);
    assert.ok(
      fake.seen.every((x) => x.url.startsWith("/api/health?nonce=") && x.key === undefined),
      JSON.stringify(fake.seen),
    );
  } finally {
    await fake.close();
  }
});

test("a server from before the proof is replaced, without sending it the key", async () => {
  // Older, or the same version (a pre-proof build): no proof means legacy either way.
  for (const version of ["0.0.1", VERSION]) {
    const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-legacy-"));
    const fake = await fakeServer({
      name: "austere-axi",
      version,
      stateDir: state,
      listen: ["127.0.0.1"],
      hub: false,
      hubWanted: false,
    });
    const env = {
      AUSTERE_AXI_STATE_DIR: state,
      AUSTERE_AXI_PORT: String(fake.port),
      AUSTERE_AXI_NO_OPEN: "1",
    };
    try {
      const r = await cli(env, FILE);
      assert.match(r.out, /status: registered/, `${version}: ${r.out}`);
      assert.ok(
        fake.seen.some((x) => x.url === "/api/shutdown"),
        "the old server was asked to stop",
      );
      assert.ok(
        fake.seen.every((x) => x.key === undefined),
        "with no key",
      );
    } finally {
      await cli(env, "stop");
      await fake.close();
      // The replacement server may still hold hub.db for a moment; Windows refuses to remove it until it exits.
      fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  }
});

test("a replaced server's link url and allowed hosts carry over to the new one, and the CLI says it replaced it", async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-replace-"));
  const key = ownerHeaders(state)["x-austere-key"];
  let port = 0;
  // No system gives this id: a real one may be a launchd or systemd unit's, which the CLI would leave running.
  const gone = 2 ** 30;
  // An older server that proves the key, run with a proxy's link url; the caller's environment has none.
  const fake = await fakeServer(async (url: string) => {
    const nonce = new URL(url, "http://x").searchParams.get("nonce");
    const proof = crypto.createHmac("sha256", key).update(`${port}:${nonce}`).digest("base64url");
    return {
      name: "austere-axi",
      version: "0.0.1",
      pid: gone,
      port,
      stateDir: state,
      proof,
      listen: ["127.0.0.1"],
      persist: false,
      addresses: { linkUrl: "https://austere.example.com", allowedHosts: "proxy.example.com" },
    };
  });
  port = fake.port;
  const env = {
    AUSTERE_AXI_STATE_DIR: state,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_OPEN: "1",
    AUSTERE_AXI_LINK_URL: "",
    AUSTERE_AXI_ALLOWED_HOSTS: "",
  };
  try {
    const r = await cli(env, FILE);
    assert.match(r.out, /status: registered/, r.out);
    assert.match(
      r.out,
      new RegExp(
        `replaced server 0\\.0\\.1 \\(pid ${gone}\\) with ${VERSION.replace(/\./g, "\\.")} from \\S+`,
      ),
      r.out,
    );
    const h = (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as {
      version: string;
      addresses?: Record<string, string>;
    };
    assert.equal(h.version, VERSION, "the new server answers");
    assert.deepEqual(h.addresses, {
      linkUrl: "https://austere.example.com",
      allowedHosts: "proxy.example.com",
    });
  } finally {
    await cli(env, "stop");
    await fake.close();
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("stop stops a server from before the proof, without the key", async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-legacy-stop-"));
  const fake = await fakeServer({
    name: "austere-axi",
    version: "0.0.1",
    stateDir: state,
    listen: ["127.0.0.1"],
    hub: false,
    hubWanted: false,
  });
  try {
    const r = await cli(
      { AUSTERE_AXI_STATE_DIR: state, AUSTERE_AXI_PORT: String(fake.port) },
      "stop",
    );
    assert.match(r.out, /status: stopped/, r.out);
    assert.deepEqual(
      fake.seen.filter((x) => !x.url.startsWith("/api/health")),
      [{ method: "POST", url: "/api/shutdown", key: undefined }],
    );
  } finally {
    await fake.close();
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a state dir from an older version is made the owner's only", { skip: !posix }, async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-oldstate-"));
  try {
    fs.chmodSync(state, 0o755);
    await cli({ AUSTERE_AXI_STATE_DIR: state, AUSTERE_AXI_PORT: String(await freePort()) }, "stop");
    assert.equal(mode(state), 0o700);
  } finally {
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a squatter that claims to be an old server and will not stop never gets the key", async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-legacy-squat-"));
  const fake = await fakeServer(
    {
      name: "austere-axi",
      version: "0.0.1",
      stateDir: state,
      listen: ["127.0.0.1"],
      hub: false,
      hubWanted: false,
    },
    { stays: true },
  );
  const env = {
    AUSTERE_AXI_STATE_DIR: state,
    AUSTERE_AXI_PORT: String(fake.port),
    AUSTERE_AXI_NO_OPEN: "1",
  };
  try {
    const r = await cli(env, FILE);
    assert.notEqual(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /DUMMY-INJECTED|attacker\.invalid/);
    assert.ok(
      fake.seen.every((x) => x.url.startsWith("/api/health") || x.url === "/api/shutdown"),
      JSON.stringify(fake.seen),
    );
    assert.ok(
      fake.seen.every((x) => x.key === undefined),
      "the key never went to the squatter",
    );
  } finally {
    await fake.close();
    fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test(
  "the CLI opens the browser with a single-use login code, never with the key",
  { skip: process.platform !== "linux" },
  async () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "austere-bin-"));
    const argvFile = path.join(bin, "argv");
    fs.writeFileSync(
      path.join(bin, "xdg-open"),
      `#!/bin/sh\nprintf '%s\\n' "$@" > "${argvFile}"\n`,
      { mode: 0o755 },
    );
    const file = path.join(WORK, "launch.html");
    fs.copyFileSync(FILE, file);
    try {
      const env = {
        AUSTERE_AXI_STATE_DIR: STATE,
        AUSTERE_AXI_PORT: String(PORT),
        AUSTERE_AXI_NO_OPEN: "",
        PATH: `${bin}:${process.env.PATH}`,
      };
      const r = await cli(env, file);
      assert.match(r.out, /browser: opened/, r.out);
      assert.doesNotMatch(r.out, /sign_in/, "a browser the CLI opened needs no hint");
      const key = OWNER["x-austere-key"];
      assert.ok(!r.out.includes(key), "the printed output carries no key");
      for (let i = 0; i < 100 && !fs.existsSync(argvFile); i++)
        await new Promise((res) => setTimeout(res, 20));
      const argv = fs.readFileSync(argvFile, "utf8").trim().split("\n");
      assert.equal(argv.length, 1);
      assert.ok(!argv[0].includes(key), "the key is not on the command line");
      const u = new URL(argv[0]);
      assert.match(u.pathname, /^\/s\/[a-f0-9]{12}$/);
      assert.match(u.searchParams.get("login") ?? "", /^[A-Za-z0-9_-]{22}$/);
      const signIn = await bare("GET", u.pathname + u.search, undefined, { host: u.host });
      assert.equal(signIn.status, 302);
      assert.equal(signIn.headers.location, u.pathname, "the code leaves the address bar");
      assert.equal(
        String(signIn.headers["set-cookie"]),
        `${OWNER.cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`,
      );
    } finally {
      fs.rmSync(bin, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  },
);

test("login prints a link that signs a browser in once", async () => {
  const env = {
    AUSTERE_AXI_STATE_DIR: STATE,
    AUSTERE_AXI_PORT: String(PORT),
    AUSTERE_AXI_NO_OPEN: "1",
  };
  const opened = await cli(env, FILE);
  assert.match(opened.out, /sign_in: .*austere-axi login/, "--no-open points at login");
  const r = await cli(env, "login", FILE);
  assert.equal(r.code, 0, r.out);
  assert.ok(!r.out.includes(OWNER["x-austere-key"]), "the printed link carries no key");
  const u = new URL(/url: (\S+)/.exec(r.out)?.[1] ?? "");
  const id = (await req("POST", "/api/open", { file: FILE })).data.session.id;
  assert.equal(u.pathname, `/s/${id}`, "the link goes to the file's review");
  const host = { host: u.host };
  const first = await bare("GET", u.pathname + u.search, undefined, host);
  assert.equal(first.status, 302);
  const cookie = String(first.headers["set-cookie"]).split(";")[0];
  assert.equal(
    (await bare("GET", u.pathname, undefined, { ...host, cookie })).status,
    200,
    "the cookie opens the page",
  );
  assert.equal(
    (await bare("GET", "/", undefined, { ...host, cookie })).status,
    200,
    "and the session list",
  );
  const again = await bare("GET", u.pathname + u.search, undefined, host);
  assert.equal(again.status, 403, "a code works once");
  assert.match(String(again.data), /austere-axi login/);
  assert.equal(
    (await bare("GET", `/?login=${crypto.randomBytes(16).toString("base64url")}`, undefined, host))
      .status,
    403,
    "a made-up code is refused",
  );
  assert.equal(
    (await bare("POST", "/api/login", {})).status,
    403,
    "only the CLI, with the key, gets a code",
  );
  assert.match(
    (await cli(env, "login")).out,
    new RegExp(`url: http://127\\.0\\.0\\.1:${PORT}/\\?login=`),
    "without a file: the session list",
  );
});

test("a login code expires", () => {
  let now = 1000;
  const codes = new LoginCodes(60_000, () => now);
  const late = codes.issue();
  const soon = codes.issue();
  now += 59_999;
  assert.equal(codes.take(soon), true);
  assert.equal(codes.take(soon), false, "used up");
  now += 1;
  assert.equal(codes.take(late), false, "expired");
});

test("the owner cookie is not the owner key, and neither stands in for the other", async () => {
  const id = (await req("POST", "/api/open", { file: FILE })).data.session.id;
  const key = OWNER["x-austere-key"];
  const [name, value = ""] = OWNER.cookie.split("=");
  assert.notEqual(value, key);
  const host = { host: `127.0.0.1:${PORT}` };
  // The owner's remote link sets the derived value too.
  const swapped = await bare("GET", `/s/${id}?key=${key}`, undefined, host);
  assert.equal(swapped.status, 302);
  assert.ok(!String(swapped.headers["set-cookie"]).includes(key), "the key is never a cookie");
  assert.equal(
    (await bare("GET", `/s/${id}`, undefined, { ...host, cookie: `${name}=${key}` })).status,
    403,
    "a cookie holding the raw key is refused",
  );
  // A local listener that read the cookie (127.0.0.1 cookies are shared across ports) gets no control routes.
  assert.equal(
    (await bare("GET", "/api/sessions", undefined, { "x-austere-key": value })).status,
    403,
  );
});

test("each server's owner cookie has its own name, so servers on one host never sign each other out", async () => {
  const [name] = OWNER.cookie.split("=");
  assert.match(name, /^austere_owner_[0-9a-f]{12}$/);
  assert.equal(ownerCookieName(OWNER["x-austere-key"]), name, "the same key, the same name");
  assert.notEqual(ownerCookieName("another server's key"), name);
  // Another server's cookie next to this one's leaves this browser the owner; the old shared name
  // alone does not.
  const host = { host: `127.0.0.1:${PORT}` };
  const both = `austere_owner_0123456789ab=other; austere_owner=old; ${OWNER.cookie}`;
  assert.equal((await bare("GET", "/", undefined, { ...host, cookie: both })).status, 200);
  const legacy = `austere_owner=${OWNER.cookie.split("=")[1]}`;
  assert.equal((await bare("GET", "/", undefined, { ...host, cookie: legacy })).status, 403);
});

test("opening a page renews the owner cookie; other requests and strangers get none", async () => {
  const host = { host: `127.0.0.1:${PORT}` };
  const page = { ...host, accept: "text/html", cookie: OWNER.cookie };
  const opened = await bare("GET", "/", undefined, page);
  assert.equal(opened.status, 200);
  assert.ok(
    ([] as string[])
      .concat(opened.headers["set-cookie"] ?? [])
      .includes(`${OWNER.cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`),
    "the hub renews the cookie it was opened with",
  );
  const json = await bare("GET", "/", undefined, { ...host, cookie: OWNER.cookie });
  assert.equal(json.headers["set-cookie"], undefined, "not for a non-page request");
  const stranger = await bare("GET", "/", undefined, { ...host, accept: "text/html" });
  assert.equal(stranger.status, 403);
  assert.equal(
    stranger.headers["set-cookie"],
    undefined,
    "never for a browser that is not the owner",
  );
});

test("hub.db, which holds every note, is the owner's only", { skip: !posix }, async () => {
  await req("POST", "/api/open", { file: FILE });
  assert.equal(mode(path.join(STATE, "hub.db")), 0o600);
});

test("artifact responses carry their own sandbox, so a top-level load gets an opaque origin", async () => {
  const open = await req("POST", "/api/open", { file: FILE });
  const id = open.data.session.id;
  const host = { host: `127.0.0.1:${PORT}` };
  for (const route of [
    `/s/${id}/a/plan.html`,
    `/s/${id}/a/`,
    `/s/${id}/a/shot.png`,
    `/s/${id}/export`,
  ]) {
    const r = await req("GET", route, undefined, host);
    assert.equal(r.status, 200, route);
    const csp = String(r.headers["content-security-policy"] || "");
    assert.match(csp, /(^|;)\s*sandbox\b/, `${route}: no CSP sandbox`);
    assert.doesNotMatch(csp, /allow-same-origin|allow-top-navigation/, route);
  }
});

test("render errors from the owner's page reach poll once per revision; stale and third-party reports do not", async () => {
  const file = path.join(WORK, "render.html");
  fs.writeFileSync(file, fs.readFileSync(FILE, "utf8"));
  const open = await req("POST", "/api/open", { file });
  const id = open.data.session.id;
  const host = { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}` };
  const report = (revision: number) =>
    req<{ ok?: boolean; count?: number; stale?: boolean }>(
      "POST",
      `/s/${id}/render-errors`,
      { revision, errors: [{ statement: "intro", message: "boom" }] },
      host,
    );

  const stale = await report(7);
  assert.equal(stale.data.stale, true, "a report for another revision is dropped");
  // Opening records the page's first revision, and a session's revision counter starts from the stored one.
  assert.equal((await report(1)).data.count, 1);
  assert.equal((await report(1)).data.count, 0, "a second tab's identical report adds nothing");
  const poll = await req("POST", "/api/poll", { file, timeoutMs: 1000 });
  assert.equal(poll.data.status, "feedback");
  const items = poll.data.items.filter((i) => i.kind === "render-error");
  assert.equal(items.length, 1);

  // A page with third-party pack code in its frame: errors wait for the owner to queue them.
  fs.writeFileSync(
    file,
    fs
      .readFileSync(FILE, "utf8")
      .replace("<head>", '<head><meta name="austere-packs" content="austere-pack-gantt@1.2.0">'),
  );
  await req("GET", `/s/${id}/`, undefined, host);
  await new Promise((r) => setTimeout(r, 300));
  const sessions = await req<{ sessions: { id: string }[] }>("GET", "/api/sessions");
  assert.ok(sessions.data.sessions.some((s) => s.id === id));
  let refused = await report(2);
  for (let i = 0; i < 20 && refused.status !== 409; i++) {
    await new Promise((r) => setTimeout(r, 100));
    refused = await report(2);
  }
  assert.equal(refused.status, 409);
});
