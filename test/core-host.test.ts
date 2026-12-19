// The First mate's core in the hub: who may ask it, what may be asked, and that it starts and stops.
// Intent: the owner turns it on; only the owner, on this computer and from the hub's own origin, reaches
// its view requests. The starting test needs Node 24 and a full build (dist/core).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { cardFrame, scriptHashes, type FrameModule } from "../src/cli/core-frames.ts";
import { FirstMate } from "../src/cli/core-host.ts";
import { lanAddresses } from "../src/cli/net.ts";
import { CORE_PROTOCOL_VERSION, HUB_CORE_CHANNELS } from "../src/shared/core-channels.ts";
import type { CoreInvokeResult, FirstMateStatus } from "../src/shared/hub-api.ts";
import { waitForHealth } from "./health.ts";
import { ownerHeaders } from "./owner.ts";
import { freePort } from "./port.ts";

const CORE = path.resolve("dist/core/host.js");
const NO_CORE =
  Number(process.versions.node.split(".")[0]) < 24
    ? "the First mate needs Node 24"
    : !fs.existsSync(CORE) && "dist/core is not built (npm run build)";

test(
  "every request the hub may forward is one the pinned core offers its views",
  { skip: NO_CORE },
  async () => {
    const core = (await import(pathToFileURL(CORE).href)) as {
      PROTOCOL_VERSION: string;
      VIEW_INVOKE_CHANNELS: readonly string[];
    };
    assert.equal(core.PROTOCOL_VERSION, CORE_PROTOCOL_VERSION);
    const offered = new Set(core.VIEW_INVOKE_CHANNELS);
    assert.deepEqual(
      HUB_CORE_CHANNELS.filter((channel) => !offered.has(channel)),
      [],
    );
  },
);

test("a card's frame may run every script it carries", { skip: NO_CORE }, async () => {
  const core = (await import(pathToFileURL(CORE).href)) as FrameModule;
  // The body of the core's own sign-in card.
  const frame = cardFrame(
    core,
    "Your first mate needs a signed-in subscription.",
    "dark",
    new Map(),
  );
  const scripts = scriptHashes(frame.html);
  assert.ok(scripts.length > 0, "the frame carries its bridge");
  assert.deepEqual(
    scripts.filter((hash) => !frame.csp.includes(`'${hash}'`)),
    [],
  );
});

// Intent: a card the core raises with a picture shows it in the hub. The core reads a picture by its
// file name, so the body's address has to be asked for as that name.
test("a card's frame carries the picture its body names", async () => {
  const png = "iVBORw0KGgo=";
  const firstMate = new FirstMate({
    stateDir: os.tmpdir(),
    log: () => {},
    onPush: () => {},
    onStatus: () => {},
  });
  Object.assign(firstMate, {
    core: {
      dispatch: async (channel: string, args: unknown[]) => {
        if (channel === "inf:cards:list")
          return [{ id: "card-1", body: '<img src="app-frame://images/a1b2.png" alt="Shot">' }];
        assert.deepEqual([channel, args], ["inf:cards:picture", ["a1b2.png"]]);
        return { contentType: "image/png", data: png };
      },
    },
    module: {
      cardBodyMarkup: (body: string) => ({ html: body }),
      frameCsp: () => "",
      buildFrameDocument: (parts: { html: string }) => parts.html,
      frameStylesheet: () => "",
    },
  });
  const frame = await firstMate.cardFrame("card-1", "dark");
  assert.equal(frame?.html, `<img src="data:image/png;base64,${png}" alt="Shot">`);
});

describe("the hub's First mate routes", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "austere-core-state-"));
  // The core looks for agent clients and their sign-ins under the home: never the real one.
  const home = path.join(dir, "home");
  let port = 0;
  let child: ChildProcess;

  before(async () => {
    fs.mkdirSync(home);
    port = await freePort();
    child = spawn(process.execPath, ["src/cli/main.ts", "server", "--port", String(port)], {
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        APPDATA: path.join(home, "appdata"),
        LOCALAPPDATA: path.join(home, "localappdata"),
        CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
        CODEX_HOME: path.join(home, ".codex"),
        AUSTERE_AXI_STATE_DIR: dir,
        AUSTERE_AXI_PORT: String(port),
        AUSTERE_AXI_NO_TAILSCALE: "1",
        AUSTERE_AXI_NO_OPEN: "1",
        AUSTERE_AXI_PERSIST: "",
        OPENUI_TELEMETRY_DISABLED: "1",
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    await waitForHealth(port, child);
  });

  after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
  });

  const owner = () => ({
    cookie: ownerHeaders(dir).cookie,
    origin: `http://127.0.0.1:${port}`,
  });

  function call(
    method: string,
    route: string,
    body?: unknown,
    headers: Record<string, string> = owner(),
    host = "127.0.0.1",
  ): Promise<{ status: number; data: unknown }> {
    return new Promise((resolve, reject) => {
      const r = http.request(
        {
          host,
          port,
          method,
          path: route,
          agent: false,
          headers: { "content-type": "application/json", host: `${host}:${port}`, ...headers },
        },
        (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (c: string) => (text += c));
          res.on("end", () => {
            let data: unknown = text;
            try {
              data = JSON.parse(text);
            } catch {
              // A page, not JSON.
            }
            resolve({ status: res.statusCode ?? 0, data });
          });
        },
      );
      r.on("error", reject);
      r.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }

  const invoke = (channel: string, headers?: Record<string, string>, host?: string) =>
    call("POST", "/hub/api/core/invoke", { channel, args: [] }, headers, host);
  const status = async () => (await call("GET", "/hub/api/core/status")).data as FirstMateStatus;

  test("it is off until the owner turns it on, and asking it then is refused", async () => {
    const off = await status();
    assert.deepEqual([off.on, off.state], [false, "off"]);
    assert.equal((await invoke("inf:cards:list")).status, 409);
  });

  test("only the owner's own hub reaches it", async () => {
    const nobody = await invoke("inf:cards:list", {});
    assert.ok([401, 403].includes(nobody.status), `nobody: ${nobody.status}`);
    const foreign = await invoke("inf:cards:list", {
      ...owner(),
      origin: "https://example.com",
    });
    assert.equal(foreign.status, 403);
  });

  test("a request outside the list is refused before the core sees it", async () => {
    // Real requests of the core's that the hub must never forward.
    for (const channel of ["inf:repos:clone-anything", "inf:plugins:install", "inf:app:quit"]) {
      const refused = await invoke(channel);
      assert.equal(refused.status, 403, channel);
    }
  });

  const lan = lanAddresses().find((a) => net.isIPv4(a.address))?.address;
  test(
    "the local-network listener refuses it, even with the owner's cookie",
    { skip: !lan && "this computer has no local-network IPv4 address" },
    async () => {
      const on = await call("POST", "/api/settings/lan", { lan }, ownerHeaders(dir));
      assert.equal(on.status, 200, JSON.stringify(on.data));
      const refused = await invoke(
        "inf:cards:list",
        { cookie: owner().cookie, origin: `http://${lan}:${port}` },
        lan,
      );
      assert.equal(refused.status, 403);
      await call("POST", "/api/settings/lan", { lan: null }, ownerHeaders(dir));
    },
  );

  test(
    "turned on, the core starts and answers; turned off, it stops",
    { skip: NO_CORE, timeout: 120_000 },
    async () => {
      const until = async (want: FirstMateStatus["state"]) => {
        for (;;) {
          const now = await status();
          if (now.state === want) return;
          assert.notEqual(now.state, "failed", now.reason ?? "");
          await new Promise((r) => setTimeout(r, 250));
        }
      };
      await call("POST", "/hub/api/settings/first-mate", { on: true });
      await until("running");
      const cards = await invoke("inf:cards:list");
      assert.equal(cards.status, 200, JSON.stringify(cards.data));
      assert.deepEqual((cards.data as CoreInvokeResult & { ok: true }).value, []);
      await call("POST", "/hub/api/settings/first-mate", { on: false });
      await until("off");
      assert.equal((await invoke("inf:cards:list")).status, 409);
    },
  );
});
