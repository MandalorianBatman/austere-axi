// GET /hub/api/cloud/pages against a stub of austere-cloud: the account's pages for the local hub's list. Cloud off
// and signed out ask nothing; a page published from a file the hub knows is left out (it is the local page); the answer
// is kept a short while and a slow or failing service is neither waited on nor asked again at once; the token and the
// service's own links never reach the answer.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { CloudPagesResponse, PagesResponse } from "../src/shared/hub-api.ts";
import { waitForHealth } from "./health.ts";
import { cloudOn, ownerHeaders } from "./owner.ts";
import { freePort } from "./port.ts";

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const WORK = tmp("austere-cloud-pages-work-");
fs.mkdirSync(path.join(WORK, ".git"));

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
/** An access token: the CLI reads only `exp`; the stub takes this one as the account's. */
const jwt = (expIn: number) =>
  `${b64({ alg: "RS256", kid: "k" })}.${b64({ sub: "user_ana", exp: Math.floor(Date.now() / 1000) + expIn })}.sig`;
const ACCESS = jwt(86400);
const DAY = 86_400_000;
const EXPIRES = Date.now() + 30 * DAY;
/** Hosted page ids are 22 base64url characters. */
const pid = (c: string) => c.repeat(22);

interface StubPage {
  id: unknown;
  title?: unknown;
  url?: string;
  expiresAt?: unknown;
  notes?: number;
  public?: boolean;
}

const stub = {
  /** "METHOD /path" of each HTTP request, and its Authorization header. */
  requests: [] as string[],
  auth: [] as string[],
  pages: [] as (StubPage | null)[],
  /** Hold each answer of the pages list this long. */
  delayMs: 0,
  /** The pages list answers this status instead. */
  fail: 0,
};
let CLOUD = "";
let cloud: http.Server;

const listed = (): number => stub.requests.filter((r) => r === "GET /api/pages").length;

before(async () => {
  cloud = http.createServer((req, res) => {
    const url = (req.url ?? "").split("?")[0];
    stub.requests.push(`${req.method} ${url}`);
    stub.auth.push(req.headers.authorization ?? "");
    const json = (status: number, body: unknown): void => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    req.resume();
    // WorkOS, for a refresh: the session has ended.
    if (url === "/user_management/authenticate") return json(400, { error: "invalid_grant" });
    if (req.headers.authorization !== `Bearer ${ACCESS}`)
      return json(401, { error: "invalid token" });
    if (req.method === "GET" && url === "/api/pages") {
      const answer = (): void =>
        stub.fail
          ? json(stub.fail, { error: "the service is down" })
          : json(200, { pages: stub.pages });
      return void (stub.delayMs ? setTimeout(answer, stub.delayMs) : answer());
    }
    json(404, { error: "not found" });
  });
  // No device channel and no page sockets: the list is all this stub serves.
  cloud.on("upgrade", (_req, socket) => {
    socket.end("HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
  });
  await new Promise<void>((r) => cloud.listen(0, "127.0.0.1", r));
  CLOUD = `http://127.0.0.1:${(cloud.address() as AddressInfo).port}`;
});

after(() => {
  cloud.closeAllConnections();
  cloud.close();
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

beforeEach(() => {
  stub.requests = [];
  stub.auth = [];
  stub.pages = [];
  stub.delayMs = 0;
  stub.fail = 0;
});

interface Hub {
  state: string;
  port: number;
  child: ChildProcess;
  /** As the owner's browser: the cookie and a same-origin Origin, over `headers`. */
  get(
    route: string,
    headers?: Record<string, string>,
    method?: string,
  ): Promise<{ status: number; text: string }>;
  cloudPages(): Promise<CloudPagesResponse>;
  stop(): Promise<void>;
}

/** A local server on a scratch state dir and a free port, pointed at the stub. */
async function startHub(extra: Record<string, string> = {}): Promise<Hub> {
  const state = tmp("austere-cloud-pages-state-");
  const port = await freePort();
  const child = spawn(process.execPath, ["src/cli/main.ts", "server", "--port", String(port)], {
    env: {
      ...process.env,
      AUSTERE_AXI_STATE_DIR: state,
      AUSTERE_AXI_PORT: String(port),
      AUSTERE_AXI_CLOUD_URL: CLOUD,
      AUSTERE_AXI_NO_TAILSCALE: "1",
      AUSTERE_AXI_NO_OPEN: "1",
      OPENUI_TELEMETRY_DISABLED: "1",
      ...extra,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  await waitForHealth(port, child);
  const get: Hub["get"] = async (route, headers = {}, method = "GET") => {
    const r = await fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: {
        cookie: ownerHeaders(state).cookie,
        origin: `http://127.0.0.1:${port}`,
        ...headers,
      },
    });
    return { status: r.status, text: await r.text() };
  };
  return {
    state,
    port,
    child,
    get,
    cloudPages: async () => {
      const r = await get("/hub/api/cloud/pages");
      assert.equal(r.status, 200, r.text);
      return JSON.parse(r.text) as CloudPagesResponse;
    },
    stop: async () => {
      if (child.exitCode === null) {
        const exited = new Promise((r) => child.once("exit", r));
        child.kill();
        await exited;
      }
      fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    },
  };
}

/** Sign a state dir in, as `cloud login` leaves cloud.json; `pages`: the files this machine published. */
function signIn(
  state: string,
  pages: Record<string, { id: string }> = {},
  account: Record<string, unknown> = {},
): void {
  fs.writeFileSync(
    path.join(state, "cloud.json"),
    JSON.stringify({
      url: CLOUD,
      account: {
        clientId: "client_test",
        apiBase: CLOUD,
        accessToken: ACCESS,
        refreshToken: "rt_secret",
        user: { id: "user_ana", email: "ana@example.com", name: "Ana" },
        ...account,
      },
      pages,
    }),
    { mode: 0o600 },
  );
}

const setCloud = (state: string, on: boolean): void =>
  fs.writeFileSync(path.join(state, "settings.json"), JSON.stringify({ cloud: on }));

function writePage(name: string, title: string): string {
  const file = path.join(WORK, name);
  fs.writeFileSync(
    file,
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>\n<script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>\n<body><script type="text/openui">\nroot = TextContent("x")\n</script></body></html>\n`,
  );
  return file;
}

/** Open `file` for review on the hub, as `austere-axi open` does. */
async function open(hub: Hub, file: string): Promise<void> {
  const r = await fetch(`http://127.0.0.1:${hub.port}/api/open`, {
    method: "POST",
    headers: { "content-type": "application/json", ...ownerHeaders(hub.state) },
    body: JSON.stringify({ file }),
  });
  assert.equal(r.status, 200, await r.text());
}

test("cloud off and signed out ask nothing; signed in, the list leaves out what is local here, and is the owner's only", async () => {
  const hub = await startHub();
  try {
    // Off, the default: nothing reaches the service.
    assert.deepEqual(await hub.cloudPages(), {
      state: "off",
      service: CLOUD,
      account: null,
      pages: [],
    });
    // On, but this machine holds no account.
    cloudOn(hub.state);
    assert.deepEqual(await hub.cloudPages(), {
      state: "signed_out",
      service: CLOUD,
      account: null,
      pages: [],
    });
    // An account for another service is not one for this service.
    signIn(hub.state);
    const elsewhere = JSON.parse(fs.readFileSync(path.join(hub.state, "cloud.json"), "utf8"));
    fs.writeFileSync(
      path.join(hub.state, "cloud.json"),
      JSON.stringify({ ...elsewhere, url: "https://other.example" }),
    );
    assert.equal((await hub.cloudPages()).state, "signed_out");
    assert.deepEqual(stub.requests, [], "nothing was asked of the service");

    // Signed in. One page is open here; one file was published from here but the hub never saw it; one is from
    // another machine; one is public; and the service's list has rows that are not pages.
    const here = writePage("here.html", "Open here");
    const unseen = writePage("unseen.html", "Published, never opened");
    await open(hub, here);
    signIn(hub.state, { [here]: { id: pid("a") }, [unseen]: { id: pid("b") } });
    stub.pages = [
      { id: pid("a"), title: "Open here", url: `${CLOUD}/p/${pid("a")}`, expiresAt: EXPIRES },
      { id: pid("b"), title: "Published, never opened", expiresAt: EXPIRES, notes: 4 },
      // The service's own link is not passed on.
      {
        id: pid("c"),
        title: "  From the laptop  ",
        url: "https://evil.example/x",
        expiresAt: EXPIRES,
      },
      { id: pid("d"), title: "", expiresAt: 1, public: true },
      { id: "../../etc", title: "Not an id", expiresAt: EXPIRES },
      { id: pid("e"), title: "No expiry" },
      { id: 7, title: "Not a string" },
      { id: pid("f"), title: "No such date", expiresAt: -1e17 },
      null,
    ];
    const first = await hub.cloudPages();
    assert.deepEqual(first, {
      state: "ok",
      service: CLOUD,
      account: "ana@example.com",
      pages: [
        {
          id: pid("b"),
          title: "Published, never opened",
          url: `${CLOUD}/p/${pid("b")}`,
          expires_at: EXPIRES,
          public: false,
        },
        {
          id: pid("c"),
          title: "From the laptop",
          url: `${CLOUD}/p/${pid("c")}`,
          expires_at: EXPIRES,
          public: false,
        },
        {
          id: pid("d"),
          title: null,
          url: `${CLOUD}/p/${pid("d")}`,
          expires_at: null,
          public: true,
        },
      ],
    });
    assert.equal(listed(), 1);
    assert.ok(
      stub.auth.every((a) => a === `Bearer ${ACCESS}`),
      "asked with the account's token",
    );
    // The page that is open here is in the hub's own list, once.
    const local = JSON.parse((await hub.get("/hub/api/pages")).text) as PagesResponse;
    assert.deepEqual(
      local.pages.map((p) => p.title),
      ["Open here"],
    );

    // Kept for a while: a second read does not ask the service. What is local is decided on every read: once the hub
    // has the published file, its page is the local one.
    await open(hub, unseen);
    const second = await hub.cloudPages();
    assert.deepEqual(
      second.pages.map((p) => p.id),
      [pid("c"), pid("d")],
    );
    assert.equal(listed(), 1, "the answer was kept");

    // Nothing of the credential is in an answer.
    const raw = (await hub.get("/hub/api/cloud/pages")).text;
    for (const secret of [ACCESS, "rt_secret", "evil.example"])
      assert.ok(!raw.includes(secret), `${secret} is not in the answer`);

    // The owner's only, GET only: no cookie, another site's page, a POST.
    assert.equal((await hub.get("/hub/api/cloud/pages", { cookie: "" })).status, 403);
    assert.equal(
      (await hub.get("/hub/api/cloud/pages", { origin: "https://evil.example" })).status,
      403,
    );
    assert.equal((await hub.get("/hub/api/cloud/pages", {}, "POST")).status, 405);
    assert.equal(listed(), 1);

    // Off again: the service is not asked, and nothing of the account is answered.
    setCloud(hub.state, false);
    assert.deepEqual(await hub.cloudPages(), {
      state: "off",
      service: CLOUD,
      account: null,
      pages: [],
    });
    assert.equal(listed(), 1);
  } finally {
    await hub.stop();
  }
});

test("a slow or failing service: the hub waits a short while only, does not ask again at once, and shows no old list", async () => {
  // The hub waits half a second; an answer is kept 3 s and a failure 1 s.
  const hub = await startHub({
    AUSTERE_AXI_CLOUD_PAGES_WAIT_MS: "500",
    AUSTERE_AXI_CLOUD_PAGES_KEEP_MS: "3000",
  });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  try {
    cloudOn(hub.state);
    signIn(hub.state);
    stub.pages = [{ id: pid("c"), title: "From the laptop", expiresAt: EXPIRES }];
    const unreachable = {
      state: "unreachable",
      service: CLOUD,
      account: "ana@example.com",
      pages: [],
    };

    // The service takes 5 s: the hub answers without it.
    stub.delayMs = 5000;
    const began = Date.now();
    const [one, two] = await Promise.all([hub.cloudPages(), hub.cloudPages()]);
    assert.ok(Date.now() - began < 3000, `answered in ${Date.now() - began} ms`);
    assert.deepEqual(one, unreachable);
    assert.deepEqual(two, unreachable);
    assert.equal(listed(), 1, "two reads at once are one request");
    // Not asked again straight away.
    assert.deepEqual(await hub.cloudPages(), unreachable);
    assert.equal(listed(), 1, "a failure is remembered for a moment");

    // The service is back: after that moment the next read has the list.
    stub.delayMs = 0;
    await sleep(1300);
    const back = await hub.cloudPages();
    assert.equal(back.state, "ok");
    assert.deepEqual(
      back.pages.map((p) => p.id),
      [pid("c")],
    );
    assert.equal(listed(), 2);

    // It fails once the kept answer is past its time: no list is shown as if it were current.
    stub.fail = 503;
    await sleep(3200);
    assert.deepEqual(await hub.cloudPages(), unreachable);
    assert.equal(listed(), 3);

    // The session ended elsewhere: the refresh is refused, this machine is signed out, and the answer says so.
    stub.fail = 0;
    signIn(
      hub.state,
      {},
      { accessToken: jwt(-60), user: { id: "user_bo", email: "bo@example.com", name: "" } },
    );
    assert.deepEqual(await hub.cloudPages(), {
      state: "signed_out",
      service: CLOUD,
      account: null,
      pages: [],
    });
    assert.ok(stub.requests.includes("POST /user_management/authenticate"));
    assert.equal(listed(), 3, "the list was not asked for without a token");
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(hub.state, "cloud.json"), "utf8")).account,
      null,
    );
    assert.equal((await hub.cloudPages()).account, null);
  } finally {
    await hub.stop();
  }
});
