// The hub's pulse, asked for (GET /hub/api/pulse) or pushed (GET /hub/api/events): a tick that moves when hub.db is
// written, by the server or by another process, and not when it is read; neither way keeps an idle server up.
// And the owner's app as an installable web app: its manifest and icons.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { ICON_SIZES, MANIFEST_PATH, webManifest } from "../src/cli/manifest.ts";
import { FAVICON_INLINE_LINK, FAVICON_LINK, FAVICON_PATH } from "../src/shared/brand.ts";
import { registerChatSession } from "../src/cli/chats.ts";
import { ChangeCounter, openDatabase } from "../src/cli/hub.ts";
import type {
  CardAnswersResult,
  CardsResponse,
  ChatResponse,
  CrewResponse,
  HubBoot,
  PulseResponse,
} from "../src/shared/hub-api.ts";
import { waitForHealth } from "./health.ts";
import { ownerHeaders } from "./owner.ts";
import { freePort } from "./port.ts";
import { crewHome } from "./crew-home.ts";

interface Server {
  port: number;
  state: string;
  child: ChildProcess;
  env: NodeJS.ProcessEnv;
}

interface Res {
  status: number;
  data: string;
  bytes: Buffer;
  type: string;
  location: string;
  headers: http.IncomingHttpHeaders;
}

const SERVERS: Server[] = [];
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "austere-pulse-work-"));

async function startServer(extra: Record<string, string> = {}, state?: string): Promise<Server> {
  const port = await freePort();
  const dir = state ?? fs.mkdtempSync(path.join(os.tmpdir(), "austere-pulse-state-"));
  const env = {
    ...process.env,
    AUSTERE_AXI_STATE_DIR: dir,
    AUSTERE_AXI_PORT: String(port),
    AUSTERE_AXI_NO_TAILSCALE: "1",
    // Cards here name made-up pull requests: never ask the real gh about them.
    AUSTERE_AXI_NO_PR_STATUS: "1",
    AUSTERE_AXI_NO_OPEN: "1",
    AUSTERE_AXI_PERSIST: "",
    OPENUI_TELEMETRY_DISABLED: "1",
    // Claude Code's sessions (the Mothership's chat) are looked for here, never in the real ~/.claude.
    CLAUDE_CONFIG_DIR: path.join(dir, "claude"),
    ...extra,
  };
  const child = spawn(process.execPath, ["src/cli/main.ts", "server", "--port", String(port)], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  const srv = { port, state: dir, child, env };
  SERVERS.push(srv);
  await waitForHealth(port, child);
  return srv;
}

async function stop(srv: Server): Promise<void> {
  if (srv.child.exitCode === null && srv.child.signalCode === null) {
    const exited = once(srv.child, "exit");
    srv.child.kill();
    await exited;
  }
}

after(async () => {
  for (const srv of SERVERS) await stop(srv);
  for (const dir of new Set(SERVERS.map((s) => s.state)))
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

/** A request to the loopback listener. `as`: the owner's browser (cookie, same origin), the CLI (key), or nobody. */
function call(
  srv: Server,
  method: string,
  route: string,
  {
    as = "owner",
    body,
    headers = {},
  }: { as?: "owner" | "cli" | "nobody"; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Res> {
  const owner = ownerHeaders(srv.state);
  const who: Record<string, string> =
    as === "owner"
      ? { cookie: owner.cookie, origin: `http://127.0.0.1:${srv.port}` }
      : as === "cli"
        ? { "x-austere-key": owner["x-austere-key"] }
        : {};
  return new Promise((resolve, reject) => {
    const r = http.request(
      {
        host: "127.0.0.1",
        port: srv.port,
        method,
        path: route,
        // One connection per request: a kept-alive socket would outlive a server that exits.
        agent: false,
        headers: {
          "content-type": "application/json",
          host: `127.0.0.1:${srv.port}`,
          ...who,
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const bytes = Buffer.concat(chunks);
          resolve({
            status: res.statusCode ?? 0,
            data: bytes.toString("utf8"),
            bytes,
            type: String(res.headers["content-type"] ?? ""),
            location: String(res.headers.location ?? ""),
            headers: res.headers,
          });
        });
      },
    );
    r.on("error", reject);
    r.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function pulse(srv: Server): Promise<PulseResponse> {
  const r = await call(srv, "GET", "/hub/api/pulse");
  assert.equal(r.status, 200, r.data);
  const answer = JSON.parse(r.data) as PulseResponse;
  assert.equal(typeof answer.tick, "string");
  assert.equal(typeof answer.run, "string");
  return answer;
}

async function tick(srv: Server): Promise<string> {
  return (await pulse(srv)).tick;
}

function page(name: string, title: string): string {
  const file = path.join(WORK, "shop", "docs", name);
  fs.mkdirSync(path.join(WORK, "shop", ".git"), { recursive: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `<!doctype html><html><head><title>${title}</title><script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>
<body><script type="text/openui">
root = Stack([intro])
intro = TextContent("${title}")
</script></body></html>`,
  );
  return file;
}

/** What the owner's app reads when it loads its lists and views. */
const READS = [
  "/hub/api/projects",
  "/hub/api/pages",
  "/hub/api/people/requests",
  "/hub/api/people",
  "/hub/api/sidebar",
  "/hub/api/settings",
  "/hub/api/inbox",
  "/hub/api/notes",
  "/hub/api/runs",
  "/hub/api/cloud/pages",
  "/hub/api/search?q=plan",
  "/hub/api/cards",
  "/hub/api/chat",
  "/hub/api/chats",
  "/hub/api/activity",
  "/hub/api/crew",
  "/",
];

interface Stream {
  res: http.IncomingMessage;
  /** The pulses heard, in order. */
  heard: PulseResponse[];
  /** Resolves once the server or the test ended the stream. */
  ended: Promise<void>;
  /** The first pulse heard from now on that `is` accepts. Fails after `ms`. */
  next(is: (p: PulseResponse) => boolean, ms?: number): Promise<PulseResponse>;
  close(): void;
}

/** The owner's GET /hub/api/events, as an EventSource holds it; resolves at its first pulse. */
function events(srv: Server): Promise<Stream> {
  const owner = ownerHeaders(srv.state);
  return new Promise((resolve, reject) => {
    const r = http.get(
      {
        host: "127.0.0.1",
        port: srv.port,
        path: "/hub/api/events",
        agent: false,
        headers: { host: `127.0.0.1:${srv.port}`, cookie: owner.cookie },
      },
      (res) => {
        const heard: PulseResponse[] = [];
        const waiting = new Set<() => void>();
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          text += chunk;
          const blocks = text.split("\n\n");
          text = blocks.pop() ?? "";
          for (const block of blocks) {
            const data = /^event: pulse\ndata: (.*)$/.exec(block)?.[1];
            if (data) heard.push(JSON.parse(data) as PulseResponse);
          }
          for (const look of waiting) look();
          if (heard.length) resolve(stream);
        });
        const ended = new Promise<void>((done) => res.on("close", done));
        res.on("error", () => {});
        const stream: Stream = {
          res,
          heard,
          ended,
          next(is, ms = 5000) {
            const from = heard.length;
            return new Promise((found, failed) => {
              const timer = setTimeout(() => {
                waiting.delete(look);
                failed(new Error(`no such pulse in ${ms} ms: ${JSON.stringify(heard)}`));
              }, ms);
              const look = (): void => {
                const hit = heard.slice(from).find(is);
                if (!hit) return;
                clearTimeout(timer);
                waiting.delete(look);
                found(hit);
              };
              waiting.add(look);
            });
          },
          close: () => r.destroy(),
        };
      },
    );
    r.on("error", reject);
  });
}

test("ChangeCounter: moves when another connection commits, not when one reads; 0 when there is no database", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "austere-pulse-db-"));
  const file = path.join(dir, "hub.db");
  const counter = new ChangeCounter();
  try {
    assert.equal(await counter.read(file), 0, "no database yet");
    const db = await openDatabase(file);
    try {
      const first = await counter.read(file);
      assert.ok(first > 0, "opened once the database is there");
      db.prepare("SELECT COUNT(*) FROM artifacts").get();
      assert.equal(await counter.read(file), first, "a read moves nothing");
      db.exec("UPDATE access_settings SET requests = 1 WHERE scope = 'nothing-has-this'");
      assert.equal(await counter.read(file), first, "a write that changes no row moves nothing");
      db.exec("INSERT INTO access_settings (scope, scope_id, requests) VALUES ('test', '', 1)");
      assert.notEqual(await counter.read(file), first, "a commit moves it");
    } finally {
      db.close();
    }
  } finally {
    counter.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("the pulse: the owner's only; its tick moves on a write by the server or by another process, never on a read; its run only on a restart", async () => {
  const srv = await startServer({ AUSTERE_AXI_PERSIST: "1" });
  // The owner's cookie, from this site: as every /hub/api route.
  assert.equal((await call(srv, "GET", "/hub/api/pulse", { as: "nobody" })).status, 403);
  assert.equal(
    (await call(srv, "GET", "/hub/api/pulse", { headers: { origin: "http://evil.example" } }))
      .status,
    403,
    "another site's page cannot ask",
  );
  assert.equal((await call(srv, "POST", "/hub/api/pulse", { body: {} })).status, 405);

  // A chat to read, registered as the plugin's hooks do, from a recorded session.
  const db = await openDatabase(path.join(srv.state, "hub.db"));
  try {
    registerChatSession(db, {
      session: "seeded",
      transcript: path.join(import.meta.dirname, "fixtures", "chats", "session.jsonl"),
      cwd: null,
      pid: null,
      procStart: null,
    });
  } finally {
    db.close();
  }

  // The first read of Settings stores a default; after it, reading the hub writes nothing.
  for (const route of READS) assert.equal((await call(srv, "GET", route)).status, 200, route);
  const quiet = await tick(srv);
  const { run } = await pulse(srv);
  // The hub's document names the same run: a tab's first answer of the pulse is no restart.
  const doc = await call(srv, "GET", "/");
  assert.equal(doc.status, 200, doc.data);
  const boot = /window\.__AUSTERE_HUB__=(\{.*?\})<\/script>/.exec(doc.data);
  assert.ok(boot, "the document carries the boot object");
  assert.equal((JSON.parse(boot[1]) as HubBoot).run, run);
  for (const route of [...READS, "/hub/api/chats/seeded"])
    assert.equal((await call(srv, "GET", route)).status, 200, route);
  assert.equal(await tick(srv), quiet, "reading the hub's lists and views does not move the tick");
  assert.equal(await tick(srv), quiet, "nor does asking");

  // The server writes: an agent opens a page for review.
  const plan = page("plan.html", "Checkout plan");
  const opened = await call(srv, "POST", "/api/open", { as: "cli", body: { file: plan } });
  assert.equal(opened.status, 200, opened.data);
  const afterOpen = await tick(srv);
  assert.notEqual(afterOpen, quiet, "a page opened through the server");

  // Another process writes hub.db itself: `check` registers a page without the server.
  const other = page("other.html", "Other plan");
  const checked = spawnSync(process.execPath, ["src/cli/main.ts", "check", other], {
    env: srv.env,
    encoding: "utf8",
  });
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  const afterCheck = await tick(srv);
  assert.notEqual(afterCheck, afterOpen, "a page checked by another process");

  assert.equal((await pulse(srv)).run, run, "writes move the tick, not the run");

  // A restart is a change too: the numbers of two runs do not compare, so each run has its own name. The answer
  // names the run apart, for Settings, which reads again on a restart and not on a write.
  await stop(srv);
  const again = await startServer({ AUSTERE_AXI_PERSIST: "1" }, srv.state);
  assert.notEqual((await tick(again)).split(".")[0], afterCheck.split(".")[0]);
  assert.notEqual((await pulse(again)).run, run, "a restart moves the run");
});

// The task's intent: a card posted by any process reaches the open hub at once, over a stream that is the owner's only.
test("the events stream: the owner's only; the pulse on connect, then what another process wrote within a second; silent while nothing changes", async () => {
  const srv = await startServer({ AUSTERE_AXI_PERSIST: "1" });
  assert.equal((await call(srv, "GET", "/hub/api/events", { as: "nobody" })).status, 403);
  assert.equal(
    (await call(srv, "GET", "/hub/api/events", { headers: { origin: "http://evil.example" } }))
      .status,
    403,
    "another site's page cannot listen",
  );
  assert.equal((await call(srv, "POST", "/hub/api/events", { body: {} })).status, 405);

  for (const route of READS) assert.equal((await call(srv, "GET", route)).status, 200, route);
  const asked = await pulse(srv);
  const stream = await events(srv);
  try {
    assert.equal(stream.res.statusCode, 200);
    assert.equal(stream.res.headers["content-type"], "text/event-stream");
    assert.deepEqual(stream.heard, [asked], "what the pulse answers, once, on connect");
    // Several of the server's checks later, nothing: following writes nothing.
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(stream.heard.length, 1, "nothing changed, nothing sent");

    const next = stream.next((p) => p.tick !== asked.tick, 10_000);
    const posted = spawnSync(
      process.execPath,
      ["src/cli/main.ts", "card", "post", "--title", "Ship it?", "--detail", "d"],
      { env: srv.env, encoding: "utf8" },
    );
    assert.equal(posted.status, 0, posted.stdout + posted.stderr);
    // From the command's exit: its write is committed by then.
    const exited = Date.now();
    await next;
    assert.ok(Date.now() - exited < 1000, `heard ${Date.now() - exited} ms after card post`);
  } finally {
    stream.close();
  }
});

// The ledger and the first mate's session are files, not hub.db: the stream is sent when only one of them moves.
test(
  "the events stream: a firstmate file that grows is sent with no write to hub.db",
  { skip: process.platform === "win32" && "firstmate's scripts are POSIX shell" },
  async () => {
    const home = path.join(WORK, "fm-events");
    fs.cpSync(path.join(import.meta.dirname, "fixtures", "firstmate", "home"), home, {
      recursive: true,
    });
    const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-pulse-state-"));
    const add = spawnSync(process.execPath, ["src/cli/main.ts", "card", "firstmate", home], {
      env: { ...process.env, AUSTERE_AXI_STATE_DIR: state },
      encoding: "utf8",
    });
    assert.equal(add.status, 0, add.stdout + add.stderr);
    // No pass over the home within the test: the server writes nothing of its own.
    const srv = await startServer({ AUSTERE_AXI_CARD_POLL_MS: "3600000" }, state);
    const stream = await events(srv);
    try {
      const first = stream.heard[0];
      const pushed = stream.next((p) => p.fleet !== first.fleet);
      fs.appendFileSync(
        path.join(home, "state", "fleet-ledger.jsonl"),
        '{"v":1,"ts":1790134000,"event":"task.pr_ready","task":"docs","pr":"https://github.com/acme/shop/pull/3"}\n',
      );
      assert.equal((await pushed).tick, first.tick, "only the ledger moved");
    } finally {
      stream.close();
    }
    await stop(srv);
  },
);

test("a tab that only asks the pulse does not keep an idle server up; reading the hub's lists does", async () => {
  // An agent is attached somewhere while the server starts, so a slow start cannot let it idle out before the test
  // reaches it (a health probe is not use); the test then detaches it, and only requests keep the server up.
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-pulse-state-"));
  const db = await openDatabase(path.join(state, "hub.db"));
  db.exec("INSERT INTO attach_settings (scope, scope_id, state) VALUES ('page', 'p1', 'on')");
  try {
    const srv = await startServer({ AUSTERE_AXI_IDLE_TIMEOUT_MS: "1000" }, state);
    const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
    assert.equal((await call(srv, "GET", "/hub/api/sidebar")).status, 200);
    db.exec("UPDATE attach_settings SET state = 'off'");
    // A tab the owner uses reads the lists: over several idle timeouts the server stays.
    for (const until = Date.now() + 3500; Date.now() < until; await pause(100))
      assert.equal((await call(srv, "GET", "/hub/api/sidebar")).status, 200);
    assert.equal(srv.child.exitCode, null, "the server idle-exited while its lists were read");

    // A tab left open only asks the pulse, far more often than the idle timeout: the server answers, and idles out.
    let answered = 0;
    for (
      const until = Date.now() + 20_000;
      Date.now() < until && srv.child.exitCode === null;
      await pause(100)
    ) {
      const r = await call(srv, "GET", "/hub/api/pulse").catch(() => null);
      if (r?.status === 200) answered++;
    }
    assert.ok(answered >= 3, `the pulse was answered ${answered} times before the server stopped`);
    assert.notEqual(
      srv.child.exitCode,
      null,
      "the server did not idle out while a tab asked the pulse",
    );
  } finally {
    db.close();
  }
});

test("an open events stream does not keep an idle server up", async () => {
  // Attached as above, until the stream is open.
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-pulse-state-"));
  const db = await openDatabase(path.join(state, "hub.db"));
  db.exec("INSERT INTO attach_settings (scope, scope_id, state) VALUES ('page', 'p1', 'on')");
  try {
    const srv = await startServer({ AUSTERE_AXI_IDLE_TIMEOUT_MS: "1000" }, state);
    const stream = await events(srv);
    const exited = once(srv.child, "exit");
    db.exec("UPDATE attach_settings SET state = 'off'");
    // A server the stream keeps up would idle out too once the test let go of it: it must be the server that ends.
    let gaveUp = false;
    const late = setTimeout(() => {
      gaveUp = true;
      stream.close();
    }, 20_000);
    await stream.ended;
    clearTimeout(late);
    assert.equal(gaveUp, false, "the server did not idle out while the stream was open");
    await exited;
    assert.equal(srv.child.exitCode, 0, "it stopped as an idle server does");
  } finally {
    db.close();
  }
});

test("the app manifest: public on this computer, a standalone window at the hub, with icons that exist; only the owner's documents link it", async () => {
  const srv = await startServer({ AUSTERE_AXI_PERSIST: "1" });
  const r = await call(srv, "GET", MANIFEST_PATH, { as: "nobody" });
  assert.equal(r.status, 200, "a browser asks for a manifest without the cookie");
  assert.match(r.type, /^application\/manifest\+json/);
  const m = JSON.parse(r.data) as {
    name: string;
    start_url: string;
    scope: string;
    display: string;
    icons: { src: string; sizes: string; type: string }[];
  };
  assert.deepEqual([m.start_url, m.scope, m.display], ["/", "/", "standalone"]);
  assert.equal(m.name, "austere-axi hub");
  assert.deepEqual(
    m.icons.map((i) => i.sizes),
    ["192x192", "512x512"],
    "the two sizes an install asks for",
  );
  const health = JSON.parse((await call(srv, "GET", "/api/health", { as: "nobody" })).data) as {
    version: string;
  };
  assert.equal(r.data, webManifest(health.version));
  for (const size of ICON_SIZES) {
    // The committed PNG the build copies to dist/chrome/icons: its header says its size.
    const png = fs.readFileSync(path.join("src/chrome/icons", `hub-${size}.png`));
    assert.equal(png.toString("latin1", 1, 4), "PNG");
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [size, size]);
    const icon = m.icons.find((i) => i.sizes === `${size}x${size}`);
    assert.ok(
      icon?.src.startsWith(`/__austere/chrome/icons/hub-${size}.png?v=`),
      String(icon?.src),
    );
  }
  assert.equal((await call(srv, "POST", MANIFEST_PATH, { body: {} })).status, 404);

  // The owner's documents link it and say how often to ask the pulse; the door a stranger gets does not.
  const hub = await call(srv, "GET", "/", { headers: { accept: "text/html" } });
  assert.equal(hub.status, 200);
  assert.ok(hub.data.includes(`<link rel="manifest" href="${MANIFEST_PATH}">`));
  assert.match(hub.data, /"pulse":5000,"events":true/);
  const door = await call(srv, "GET", "/", { as: "nobody", headers: { accept: "text/html" } });
  assert.equal(door.status, 403);
  assert.doesNotMatch(door.data, /rel="manifest"/);

  // Both carry the favicon: the hub links the served one (from FAVICON_SVG, no build needed), the door has it inline.
  assert.ok(hub.data.includes(FAVICON_LINK));
  assert.ok(door.data.includes(FAVICON_INLINE_LINK));
  const icon = await call(srv, "GET", FAVICON_PATH, { as: "nobody" });
  assert.equal(icon.status, 200);
  assert.match(icon.type, /^image\/svg\+xml/);
});

test("cards: a card frame with pictures is served by the token in its address, to the owner who asked for it", async () => {
  const srv = await startServer();
  const shot = path.resolve("docs/social-preview.png");
  const post = (title: string, task: string, picture: string) => {
    const r = spawnSync(
      process.execPath,
      // prettier-ignore
      ["src/cli/main.ts", "card", "post", "--title", title, "--project", "shop", "--task", task, "--picture", picture, "--body", "-"],
      {
        // JSON, not the YAML output: YAML quotes an id that is all digits, as a random id is now and then.
        env: { ...srv.env, AUSTERE_AXI_FORMAT: "json" },
        input: `root = Stack([a])\na = Image("The screen", "${path.basename(picture)}")\n`,
        encoding: "utf8",
      },
    );
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return (JSON.parse(r.stdout) as { id: string }).id;
  };
  const id = post("Ship it?", "export", shot);
  const other = post("And this?", "import", path.resolve("src/chrome/icons/hub-192.png"));

  // The owner's browser is sent to the frame's tokened address; nobody else learns it.
  assert.equal((await call(srv, "GET", `/hub/card/${id}`, { as: "nobody" })).status, 403);
  const tick = async () =>
    (JSON.parse((await call(srv, "GET", "/hub/api/pulse")).data) as PulseResponse).tick;
  const before = await tick();
  const moved = await call(srv, "GET", `/hub/card/${id}?v=1`);
  assert.equal(moved.status, 302);
  const base = moved.location.replace(/\?v=1$/, "");
  assert.match(base, new RegExp(`^/hub/card/${id}/a/[\\w-]{43}/$`));
  const token = base.split("/")[5];

  // The frame is sandboxed: everything under the token works without the cookie.
  const page = await call(srv, "GET", base, { as: "nobody" });
  assert.equal(page.status, 200);
  assert.match(page.data, /Image\("The screen", "social-preview\.png"\)/);
  const picture = await call(srv, "GET", `${base}social-preview.png`, { as: "nobody" });
  assert.equal(picture.status, 200);
  assert.equal(picture.type, "image/png");
  assert.equal(picture.headers["x-content-type-options"], "nosniff");
  assert.match(String(picture.headers["content-security-policy"]), /^sandbox /);
  assert.ok(picture.bytes.equals(fs.readFileSync(shot)));
  assert.equal(await tick(), before, "showing a card writes nothing");

  const refused = async (route: string, status: number, method = "GET") => {
    const r = await call(srv, method, route, { as: "nobody" });
    assert.equal(r.status, status, `${method} ${route}`);
    assert.doesNotMatch(r.type, /^image\//);
  };
  // Without the token, with a wrong one, or with another card's: the owner-only hub.
  await refused(`/hub/card/${id}/social-preview.png`, 403);
  await refused(`/hub/card/${id}/a/${"A".repeat(43)}/social-preview.png`, 403);
  await refused(`/hub/card/${other}/a/${token}/hub-192.png`, 403);
  await refused(`${base}social-preview.png`, 403, "POST");
  // With it: only the names this card holds.
  await refused(`${base}hub-192.png`, 404);
  await refused(`${base}..%2F..%2Fowner.key`, 404);
  await refused(`${base}a/social-preview.png`, 404);
  await refused(`${base}%E0%A4%A`, 400);
});

test(
  "cards: the server reads a firstmate home on its own; /hub/api/cards lists every group; seen and done move the pulse",
  { skip: process.platform === "win32" && "firstmate's scripts are POSIX shell" },
  async () => {
    const home = path.join(WORK, "fm");
    fs.cpSync(path.join(import.meta.dirname, "fixtures", "firstmate", "home"), home, {
      recursive: true,
    });
    const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-pulse-state-"));
    const add = spawnSync(process.execPath, ["src/cli/main.ts", "card", "firstmate", home], {
      env: { ...process.env, AUSTERE_AXI_STATE_DIR: state },
      encoding: "utf8",
    });
    assert.equal(add.status, 0, add.stdout + add.stderr);
    const srv = await startServer({ AUSTERE_AXI_CARD_POLL_MS: "100" }, state);
    const cards = async (q = ""): Promise<CardsResponse> => {
      const r = await call(srv, "GET", `/hub/api/cards${q}`);
      assert.equal(r.status, 200, r.data);
      return JSON.parse(r.data) as CardsResponse;
    };
    const all = await cards();
    assert.deepEqual(
      all.groups.map((g) => `${g.group}: ${g.cards.map((c) => c.task_key).join(" ")}`),
      [
        "Stopped on you: flaky-ci auth-api pick-db",
        "Holding up work: pricing",
        "Waiting on you: ",
        "New since you looked: fix-login",
        "Sent: ",
        "Quiet: ",
      ],
    );
    assert.equal((await call(srv, "GET", "/hub/api/cards?group=Nope")).status, 400);
    // The server's first pass ends by storing firstmate's `ready` (each card's mate). Were the line below appended
    // before that pass read the ledger, the pass would write twice, and its second write could land between the two
    // ticks read below.
    let mate = all.groups[0].cards[0].mate;
    for (let i = 0; i < 100 && mate !== "ready"; i++) {
      await new Promise((r) => setTimeout(r, 50));
      mate = (await cards()).groups[0].cards[0].mate;
    }
    assert.equal(mate, "ready");
    // A line firstmate appends shows up on the server's next pass.
    // The Activity and Tasks panels follow the ledger's size, so they read again whether or not the server has.
    const ledger = (await pulse(srv)).fleet;
    assert.ok(ledger);
    fs.appendFileSync(
      path.join(home, "state", "fleet-ledger.jsonl"),
      '{"v":1,"ts":1790134000,"event":"task.pr_ready","task":"docs","pr":"https://github.com/acme/shop/pull/3"}\n',
    );
    assert.notEqual((await pulse(srv)).fleet, ledger);
    for (const route of ["/hub/api/activity", "/hub/api/crew"])
      assert.equal((await call(srv, "GET", route, { as: "nobody" })).status, 403, route);
    let merge;
    for (let i = 0; i < 100 && !merge; i++) {
      merge = (await cards("?kind=merge")).groups.flatMap((g) => g.cards)[0];
      if (!merge) await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(merge?.task_key, "docs");
    assert.equal(merge?.group, "Waiting on you");
    const login = all.groups[3].cards[0];
    const before = await tick(srv);
    // A card's body as a page for the grid's frame: sandboxed, the owner's only, and a read writes nothing.
    const page = await call(srv, "GET", `/hub/card/${login.id}`);
    assert.equal(page.status, 200, page.data);
    assert.match(page.data, /<script type="text\/openui">\nroot = Stack/);
    assert.match(page.data, /<script src="\/__austere\/austere\.js/);
    assert.equal((await call(srv, "GET", "/hub/card/000000000000")).status, 404);
    assert.equal((await call(srv, "GET", `/hub/card/${login.id}`, { as: "nobody" })).status, 403);
    assert.equal(await tick(srv), before, "reading a card's body writes nothing");
    // Text that would end the program's element early is written so that it cannot, and reads the same.
    const posted = spawnSync(
      process.execPath,
      ["src/cli/main.ts", "card", "post", "--title", "a </script> b <!-- c", "--detail", "d"],
      {
        // JSON: the YAML output quotes an all-digit id.
        env: { ...process.env, AUSTERE_AXI_STATE_DIR: state, AUSTERE_AXI_FORMAT: "json" },
        encoding: "utf8",
      },
    );
    assert.equal(posted.status, 0, posted.stdout + posted.stderr);
    const odd = (JSON.parse(posted.stdout) as { id: string }).id;
    const oddPage = await call(srv, "GET", `/hub/card/${odd}`);
    assert.match(oddPage.data, /TextContent\("a <\\\/script> b \\u003c!-- c"/);
    assert.equal(oddPage.data.split("</script>").length, 3, "only the two script elements end");
    const seen = await call(srv, "POST", "/hub/api/cards/seen", { body: { ids: [login.id] } });
    assert.deepEqual(JSON.parse(seen.data), { ok: true, seen: 1 });
    assert.notEqual(await tick(srv), before, "a write moves the pulse");
    assert.equal((await cards("?group=Quiet")).groups[5].cards[0].id, login.id);
    assert.equal((await call(srv, "POST", `/hub/api/cards/${merge!.id}/done`)).status, 200);
    assert.equal((await call(srv, "POST", "/hub/api/cards/000000000000/done")).status, 404);
    assert.equal(
      (await call(srv, "POST", "/hub/api/cards/seen", { body: { ids: "x" } })).status,
      400,
    );
    assert.equal(
      (
        await call(srv, "POST", "/hub/api/cards/seen", {
          body: { all: true },
          headers: { origin: "http://evil.example" },
        })
      ).status,
      403,
    );
    // Answers: an agent's card keeps it for `card answer`; a firstmate card's goes through firstmate's own commands.
    const byTask = new Map(all.groups.flatMap((g) => g.cards).map((c) => [c.task_key, c]));
    const version = async (id: string) =>
      (await cards()).groups.flatMap((g) => g.cards).find((c) => c.id === id)!.updated_at;
    const answer = async (id: string, a: object) =>
      JSON.parse(
        (
          await call(srv, "POST", "/hub/api/cards/answers", {
            body: { answers: [{ id, version: await version(id), answer: a }] },
          })
        ).data,
      ) as CardAnswersResult;
    const log = () => fs.readFileSync(path.join(home, "state", "answers.log"), "utf8");
    fs.writeFileSync(path.join(home, "FAIL_ANSWER"), "");
    const refused = await answer(byTask.get("pricing")!.id, { reply: "Keep the old price" });
    assert.match(refused.results[0].error ?? "", /^firstmate: task pricing is not held/);
    fs.rmSync(path.join(home, "FAIL_ANSWER"));
    const empty = await answer(odd, {});
    const v = { pricing: await version(byTask.get("pricing")!.id), odd: await version(odd) };
    const old = JSON.parse(
      (
        await call(srv, "POST", "/hub/api/cards/answers", {
          body: { answers: [{ id: odd, version: v.odd - 1, answer: { action: "Ship it" } }] },
        })
      ).data,
    ) as CardAnswersResult;
    assert.equal(old.results[0].error, "the card changed since you answered it");
    assert.equal(empty.results[0].error, "the answer is empty");
    const t0 = await tick(srv);
    const sent = JSON.parse(
      (
        await call(srv, "POST", "/hub/api/cards/answers", {
          body: {
            answers: [
              {
                id: byTask.get("pricing")!.id,
                version: v.pricing,
                answer: { reply: "Keep the old price" },
              },
              {
                id: byTask.get("auth-api")!.id,
                version: await version(byTask.get("auth-api")!.id),
                answer: { action: "JWT", notes: [{ note: "short-lived", quote: "tokens" }] },
              },
              {
                id: odd,
                version: v.odd,
                answer: { action: "Ship it", values: { db: "Postgres" } },
              },
              // Sent twice (a retry): the card has moved on, so it lands once.
              {
                id: odd,
                version: v.odd,
                answer: { action: "Ship it", values: { db: "Postgres" } },
              },
            ],
          },
        })
      ).data,
    ) as CardAnswersResult;
    assert.deepEqual(
      sent.results.map((r) => r.via ?? r.error),
      [
        "fm-captain-hold.sh answer",
        "fm-send.sh",
        "card answer",
        "the card changed since you answered it",
      ],
    );
    assert.match(
      log(),
      /^fm-captain-hold\.sh answer pricing --decision-file \S+\nKeep the old price\n/,
    );
    // auth-api's card is its crewmate's own: the answer goes to the crewmate, not into the first mate's inbox.
    assert.doesNotMatch(log(), /auth-api/);
    const sends = fs.readFileSync(path.join(home, "state", "sends.log"), "utf8");
    assert.match(sends, /^fm-send\.sh auth-api /);
    const record = fs.readFileSync(path.join(home, "state", "auth-api.inbox", "001.msg"), "utf8");
    assert.match(
      record,
      /^The captain answered on your card "JWT or opaque tokens\?":\nJWT\nNote on "tokens": short-lived\n/,
    );
    assert.match(record, /\naustere request austere-[a-f0-9]{12}-\d+-[a-f0-9]{12}$/);
    assert.notEqual(await tick(srv), t0, "an answer moves the pulse");
    const oddCard = (await cards()).groups.flatMap((g) => g.cards).find((c) => c.id === odd)!;
    assert.equal(
      `${oddCard.state} ${oddCard.group} ${oddCard.answer?.action}`,
      "sent Sent Ship it",
    );
    const read = spawnSync(process.execPath, ["src/cli/main.ts", "card", "answer", odd], {
      env: { ...process.env, AUSTERE_AXI_STATE_DIR: state },
      encoding: "utf8",
    });
    assert.match(read.stdout, /action: Ship it/);
    assert.match(read.stdout, /values: \{"db":"Postgres"\}/);
    assert.match(read.stdout, /next: .*card done/);
    assert.equal(
      (
        await call(srv, "POST", "/hub/api/cards/answers", {
          body: { answers: [{ id: odd, answer: { action: "x" } }] },
          headers: { origin: "http://evil.example" },
        })
      ).status,
      403,
    );
    await stop(srv);
  },
);

test(
  "crew: a crewmate's own session gives the crew read a live line, and reading it writes nothing",
  { skip: process.platform === "win32" && "firstmate's scripts are POSIX shell" },
  async () => {
    const home = crewHome(path.join(WORK, "fm-crew"));
    const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-pulse-state-"));
    const env = { ...process.env, AUSTERE_AXI_STATE_DIR: state };
    assert.equal(
      spawnSync(process.execPath, ["src/cli/main.ts", "card", "firstmate", home], { env }).status,
      0,
    );
    const srv = await startServer({ AUSTERE_AXI_CARD_POLL_MS: "100" }, state);
    // Where Claude Code keeps the session of a crewmate that works in a worktree (primary-read.ts's sessionDir),
    // under the server's CLAUDE_CONFIG_DIR.
    const dir = path.join(
      state,
      "claude",
      "projects",
      path.resolve("/srv/fleet/wt/TRL-9").replace(/[^a-zA-Z0-9]/g, "-"),
    );
    fs.mkdirSync(dir, { recursive: true });
    const session = path.join(dir, "session.jsonl");
    fs.copyFileSync(
      path.join(import.meta.dirname, "fixtures", "firstmate", "crew-session", "session.jsonl"),
      session,
    );
    const crew = async (): Promise<CrewResponse> => {
      const r = await call(srv, "GET", "/hub/api/crew");
      assert.equal(r.status, 200, r.data);
      return JSON.parse(r.data) as CrewResponse;
    };
    // The card pass reads the home's snapshot first; the crew appears once it has.
    let trail: CrewResponse["crew"][number] | undefined;
    for (let i = 0; i < 100 && !trail; i++) {
      trail = (await crew()).crew.find((m) => m.task === "TRL-9");
      if (!trail) await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(trail, "the crewmate is in the crew");
    const before = await tick(srv);
    const read = await crew();
    assert.equal(await tick(srv), before, "reading the crew writes nothing");
    const live = read.crew.find((m) => m.task === "TRL-9")!;
    assert.deepEqual(live.now, {
      text: "Read: firstmate.ts",
      at: Date.parse("2026-12-15T22:53:21.227Z"),
      live: true,
    });
    assert.equal(live.state, "working");
    assert.equal(live.model, "claude-opus-5-5");
    // The pulse follows the session file's size, so the panels read the crew again.
    const fleet = (await pulse(srv)).fleet;
    fs.appendFileSync(
      session,
      `${JSON.stringify({ type: "assistant", uuid: "u-late", timestamp: "2026-12-15T22:54:00.000Z", message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "Reading the poller now." }] } })}\n`,
    );
    assert.notEqual((await pulse(srv)).fleet, fleet, "the session grew");
    await stop(srv);
  },
);

test(
  "chat: the Mothership's session read as turns with the cards raised meanwhile; a message goes in through fm-inbox.sh note; the pulse follows the session",
  { skip: process.platform === "win32" && "firstmate's scripts are POSIX shell" },
  async () => {
    const home = path.join(WORK, "fm-chat");
    fs.cpSync(path.join(import.meta.dirname, "fixtures", "firstmate", "home"), home, {
      recursive: true,
    });
    const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-pulse-state-"));
    const env = { ...process.env, AUSTERE_AXI_STATE_DIR: state };
    assert.equal(
      spawnSync(process.execPath, ["src/cli/main.ts", "card", "firstmate", home], { env }).status,
      0,
    );
    // Where Claude Code keeps a session started in the home (chat.ts sessionDir), under the server's CLAUDE_CONFIG_DIR.
    const dir = path.join(
      state,
      "claude",
      "projects",
      path.resolve(home).replace(/[^a-zA-Z0-9]/g, "-"),
    );
    fs.mkdirSync(dir, { recursive: true });
    const session = path.join(dir, "5d1c2b9e.jsonl");
    fs.copyFileSync(
      path.join(import.meta.dirname, "fixtures", "firstmate", "claude", "session.jsonl"),
      session,
    );
    const srv = await startServer({ AUSTERE_AXI_CARD_POLL_MS: "100" }, state);
    const chat = async (): Promise<ChatResponse> => {
      const r = await call(srv, "GET", "/hub/api/chat");
      assert.equal(r.status, 200, r.data);
      return JSON.parse(r.data) as ChatResponse;
    };
    let c = await chat();
    assert.equal(c.home, home);
    assert.deepEqual(
      c.turns.map((t) => `${t.who}: ${t.text.split("\n")[0] || t.tools?.join(", ")}`),
      [
        "you: Pull my bank transactions into ledger every night so I stop typing them in.",
        "mate: Started **LDG-22**. It needs your bank key before the first run, so it will ask you:",
        "mate: I asked LDG-14 to drop bills from part 1. The card updates in place and marks what changed.",
        "you: Why is the calendar task taking so long?",
        "mate: Read: TRL-9.log",
      ],
    );
    assert.deepEqual(c.working, {
      since: Date.parse("2026-12-14T12:24:00Z"),
      doing: "Read: TRL-9.log",
    });
    // Each card firstmate raised goes with the Mothership's turn it came during (from firstmate's own times).
    const cards = (
      JSON.parse((await call(srv, "GET", "/hub/api/cards")).data) as CardsResponse
    ).groups.flatMap((g) => g.cards);
    const mates = c.turns.filter((t) => t.who === "mate");
    for (const t of mates)
      assert.deepEqual(
        new Set(t.cards ?? []),
        new Set(
          cards
            .filter(
              (x) =>
                x.created_at >= t.at && !mates.some((m) => m.at > t.at && m.at <= x.created_at),
            )
            .map((x) => x.id),
        ),
      );
    assert.ok(
      mates.some((t) => t.cards?.length),
      "some cards are in the conversation",
    );
    // The session growing moves the pulse's `chat`, not its `tick` (the other views need not read again); reading it
    // moves nothing.
    const t0 = await tick(srv);
    const c0 = (await pulse(srv)).chat;
    await chat();
    assert.equal(await tick(srv), t0, "a read writes nothing");
    fs.appendFileSync(
      session,
      `${JSON.stringify({ type: "assistant", uuid: "u-last", timestamp: "2026-12-14T12:25:00.000Z", message: { role: "assistant", content: [{ type: "text", text: "TRL-9 is stuck on a rebase." }] } })}\n`,
    );
    const p1 = await pulse(srv);
    assert.notEqual(p1.chat, c0, "the session grew");
    assert.equal(p1.tick, t0, "only the chat moved");
    c = await chat();
    assert.equal(c.working, null, "it said its last words");
    // Sending: firstmate's inbox note, with the message's id as the request id; a retry lands once.
    const say = (body: object, headers = {}) =>
      call(srv, "POST", "/hub/api/chat", { body, headers });
    assert.equal(
      (await say({ id: "m-0001-abcd", text: "  Drop it and start over.  " })).status,
      200,
    );
    assert.equal((await say({ id: "m-0001-abcd", text: "Drop it and start over." })).status, 200);
    assert.match(
      fs.readFileSync(path.join(home, "state", "answers.log"), "utf8"),
      /^fm-inbox\.sh note --request-id austere-chat-m-0001-abcd --json -\nDrop it and start over\.$/m,
    );
    c = await chat();
    assert.deepEqual(
      c.turns.filter((t) => t.via === "hub").map((t) => t.text),
      ["Drop it and start over."],
    );
    assert.equal((await say({ id: "x", text: "hi" })).status, 400);
    assert.equal((await say({ id: "m-0002-abcd", text: " " })).status, 400);
    assert.equal(
      (await say({ id: "m-0003-abcd", text: "hi" }, { origin: "http://evil.example" })).status,
      403,
    );
    await stop(srv);
  },
);

// Intent (ledger-now): "Apply firstmate's status lines within half a second instead of up to 15 s".
test(
  "at the default poll setting, a line appended to firstmate's ledger reaches its card within 1 s",
  { skip: process.platform === "win32" && "firstmate's scripts are POSIX shell" },
  async () => {
    const home = path.join(WORK, "fm-now");
    fs.cpSync(path.join(import.meta.dirname, "fixtures", "firstmate", "home"), home, {
      recursive: true,
    });
    const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-pulse-state-"));
    const add = spawnSync(process.execPath, ["src/cli/main.ts", "card", "firstmate", home], {
      env: { ...process.env, AUSTERE_AXI_STATE_DIR: state },
      encoding: "utf8",
    });
    assert.equal(add.status, 0, add.stdout + add.stderr);
    // Empty is the default, whatever the shell running the tests has set.
    const srv = await startServer({ AUSTERE_AXI_CARD_POLL_MS: "" }, state);
    const merge = async () =>
      (
        JSON.parse((await call(srv, "GET", "/hub/api/cards?kind=merge")).data) as CardsResponse
      ).groups.flatMap((g) => g.cards)[0];
    assert.equal(await merge(), undefined);
    fs.appendFileSync(
      path.join(home, "state", "fleet-ledger.jsonl"),
      '{"v":1,"ts":1790134000,"event":"task.pr_ready","task":"docs","pr":"https://github.com/acme/shop/pull/3"}\n',
    );
    const appended = performance.now();
    let card = await merge();
    while (!card && performance.now() - appended < 1000) {
      await new Promise((r) => setTimeout(r, 25));
      card = await merge();
    }
    assert.equal(card?.task_key, "docs");
  },
);

// Attached files are the owner's alone, and no address the card's frame knows opens one.
test("cards: an attached file is served to the owner only, by its own token, in ranges, and never to the card frame", async () => {
  const srv = await startServer({ AUSTERE_AXI_PERSIST: "1" });
  const changelog = fs.readFileSync("CHANGELOG.md");
  const log = path.join(WORK, "release run's (1).log");
  fs.writeFileSync(log, changelog);
  const shot = path.resolve("docs/social-preview.png");
  const post = (title: string, args: string[], input?: string) => {
    const r = spawnSync(
      process.execPath,
      ["src/cli/main.ts", "card", "post", "--title", title, ...args],
      {
        env: srv.env,
        input,
        encoding: "utf8",
      },
    );
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return /^id: "?([a-f0-9]{12})"?$/m.exec(r.stdout)![1];
  };
  const id = post(
    "Ship it?",
    ["--file", log, "--file", shot, "--picture", shot, "--body", "-"],
    'root = Stack([a])\na = Image("The screen", "social-preview.png")\n',
  );
  const other = post("Ship that?", ["--file", shot]);
  const name = encodeURIComponent("release run's (1).log");
  const open = `/hub/card/${id}/file/${name}`;

  assert.equal((await call(srv, "GET", open, { as: "nobody" })).status, 403);
  const moved = await call(srv, "GET", `${open}?save`);
  assert.equal(moved.status, 302);
  const address = moved.location;
  const token = new RegExp(`^/hub/card/${id}/f/([\\w-]{43})/`).exec(address)![1];
  const before = await tick(srv);

  const saved = await call(srv, "GET", address, { as: "nobody" });
  assert.equal(saved.status, 200);
  assert.ok(saved.bytes.equals(changelog));
  assert.equal(
    saved.headers["content-disposition"],
    "attachment; filename=\"release run's (1).log\"; filename*=UTF-8''release%20run%27s%20%281%29.log",
  );
  const viewed = await call(srv, "GET", address.replace("?save", ""), { as: "nobody" });
  assert.match(String(viewed.headers["content-disposition"]), /^inline; /);
  assert.equal(viewed.type, "text/plain; charset=utf-8");
  assert.equal(viewed.headers["x-content-type-options"], "nosniff");
  assert.equal(viewed.headers["content-security-policy"], "sandbox");

  const part = (range: string) => call(srv, "GET", address, { as: "nobody", headers: { range } });
  const size = changelog.length;
  for (const [range, from, to] of [
    ["bytes=0-9", 0, 9],
    ["bytes=10-", 10, size - 1],
    ["bytes=-5", size - 5, size - 1],
  ] as const) {
    const r = await part(range);
    assert.equal(r.status, 206, range);
    assert.equal(r.headers["content-range"], `bytes ${from}-${to}/${size}`);
    assert.ok(r.bytes.equals(changelog.subarray(from, to + 1)), range);
  }
  assert.equal((await part(`bytes=${size}-`)).status, 416);

  // The card's frame knows the token in its own address: it opens the card's page and pictures, no file.
  const frame = (await call(srv, "GET", `/hub/card/${id}`)).location;
  const frameToken = /\/a\/([\w-]{43})\/$/.exec(frame)![1];
  assert.equal((await call(srv, "GET", `${frame}${name}`, { as: "nobody" })).status, 404);
  for (const refused of [
    `/hub/card/${id}/f/${frameToken}/${name}`,
    `/hub/card/${id}/f/${"A".repeat(43)}/${name}`,
    `/hub/card/${other}/f/${token}/social-preview.png`,
  ])
    assert.equal((await call(srv, "GET", refused, { as: "nobody" })).status, 403, refused);
  assert.equal((await call(srv, "GET", `/hub/card/${id}/f/${token}/gone.log`)).status, 404);
  assert.equal(await tick(srv), before, "reading a file writes nothing");
});
