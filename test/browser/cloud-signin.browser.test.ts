// Opt-in browser test (npm run test:browser; needs Chrome or CHROME_PATH): cloud mode's passkey sign-in in a
// real browser. Chrome reaches https://austere.example.test, which this test hands to the server's cloud
// listener as Railway's edge would (Host, X-Real-IP, plain HTTP behind it); a virtual authenticator holds the
// passkey. It enrolls with the setup token, opens the hub and a review page under the cloud CSP with no
// violation, signs out and signs in again, and finds People, Network and Cloud gone from Settings.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page, Route } from "playwright-core";
import { launchBrowser } from "../../scripts/lib/browser.ts";
import { ownerHeaders } from "../owner.ts";
import { freePort } from "../port.ts";

const PORT = await freePort();
const CLOUD_PORT = await freePort();
const HOST = "austere.example.test";
const ORIGIN = `https://${HOST}`;
const TOKEN = "b".repeat(44);
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "austere-cloud-browser-"));
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "austere-cloud-browser-work-"));
const FILE = path.join(WORK, "plan.html");
let server: ChildProcess | undefined;
let browser: Browser | null = null;
let skip: string | undefined;
let pageId = "";

/** Railway's edge, played by the test: the browser's https request, sent on to the cloud listener. */
async function edge(route: Route): Promise<void> {
  const req = route.request();
  const url = new URL(req.url());
  const headers = { ...(await req.allHeaders()), host: HOST, "x-real-ip": "198.51.100.77" };
  const body = req.postDataBuffer();
  const res = await new Promise<{ status: number; headers: Record<string, string>; body: Buffer }>(
    (resolve, reject) => {
      const r = http.request(
        {
          host: "127.0.0.1",
          port: CLOUD_PORT,
          method: req.method(),
          path: url.pathname + url.search,
          headers,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const out: Record<string, string> = {};
            for (const [k, v] of Object.entries(res.headers))
              if (v != null) out[k] = Array.isArray(v) ? v.join("\n") : String(v);
            resolve({ status: res.statusCode ?? 0, headers: out, body: Buffer.concat(chunks) });
          });
        },
      );
      r.on("error", reject);
      r.end(body ?? undefined);
    },
  );
  await route.fulfill(res);
}

before(async () => {
  ({ browser, reason: skip } = await launchBrowser());
  if (!browser) return;
  fs.writeFileSync(
    FILE,
    `<!doctype html><html><head><title>Cloud plan</title><script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>
<body><script type="text/openui">
root = Stack([intro])
intro = TextContent("hello from the cloud")
</script></body></html>`,
  );
  server = spawn(process.execPath, ["dist/cli.mjs", "server", "--cloud", "--port", String(PORT)], {
    env: {
      ...process.env,
      AUSTERE_AXI_STATE_DIR: STATE,
      AUSTERE_AXI_NO_TAILSCALE: "1",
      OPENUI_TELEMETRY_DISABLED: "1",
      AUSTERE_AXI_CLOUD_PORT: String(CLOUD_PORT),
      AUSTERE_AXI_LINK_URL: ORIGIN,
      AUSTERE_AXI_CLOUD_SETUP_TOKEN: TOKEN,
      MULTICA_PAT_EXPIRES_AT: "",
    },
    stdio: "ignore",
  });
  for (let i = 0; i < 200; i++) {
    const ok = await new Promise<boolean>((resolve) => {
      const r = http.request(
        {
          host: "127.0.0.1",
          port: PORT,
          method: "POST",
          path: "/api/open",
          headers: { "content-type": "application/json", ...ownerHeaders(STATE) },
        },
        (res) => {
          let data = "";
          res.on("data", (c) => (data += c));
          res.on("end", () => {
            if (res.statusCode === 200) pageId = JSON.parse(data).session.id;
            resolve(res.statusCode === 200);
          });
        },
      );
      r.on("error", () => resolve(false));
      r.end(JSON.stringify({ file: FILE }));
    });
    if (ok) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(pageId, "the server opened the page");
});

after(async () => {
  await browser?.close();
  if (server && server.exitCode === null) {
    const child = server;
    const exited = new Promise((r) => child.once("exit", r));
    child.kill();
    await exited;
  }
  fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

/** Console errors, page errors and CSP violations, as they happen. */
function watchProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console: ${m.text()}`);
  });
  return problems;
}

test("enroll with the setup token, use the hub and a page under the cloud CSP, sign out, sign in again", async (t) => {
  if (!browser) return t.skip(skip);
  const context = await browser.newContext();
  await context.route(`${ORIGIN}/**`, edge);
  await context.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) =>
      console.error(`CSP ${e.violatedDirective}: ${e.blockedURI} ${e.sample}`),
    );
  });
  const page = await context.newPage();
  const problems = watchProblems(page);
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  try {
    await page.goto(`${ORIGIN}/`);
    await page.getByRole("button", { name: "Sign in with a passkey" }).waitFor();
    assert.ok(!(await page.content()).includes("Cloud plan"), "signed out: no page title");
    // First time: the setup token makes the passkey and signs in.
    await page.getByText("Set up a passkey with a setup token").click();
    await page.getByLabel("Setup token").fill(TOKEN);
    await page.getByLabel("Name for this passkey").fill("Test Chrome");
    await page.getByRole("button", { name: "Set up passkey" }).click();
    await page.waitForURL(`${ORIGIN}/`);
    await page.getByText("Cloud plan").first().waitFor({ timeout: 15_000 });
    // The token banner: MULTICA_PAT_EXPIRES_AT is not set.
    await page.getByText(/expiry is unknown/).waitFor();
    // The review page and its sandboxed frame.
    await page.goto(`${ORIGIN}/s/${pageId}`);
    await page
      .frameLocator("iframe")
      .first()
      .getByText("hello from the cloud")
      .waitFor({ timeout: 15_000 });
    // Settings: Sign-in instead of People; no Network or Cloud.
    await page.goto(`${ORIGIN}/?view=settings`);
    await page.getByRole("link", { name: "Passkeys and sessions" }).waitFor({ timeout: 15_000 });
    assert.equal(await page.getByRole("heading", { name: "People and access" }).count(), 0);
    assert.equal(await page.getByRole("heading", { name: "Network" }).count(), 0);
    assert.equal(await page.getByRole("heading", { name: "Cloud", exact: true }).count(), 0);
    // The account page lists the passkey and this session; sign out from there.
    await page.getByRole("link", { name: "Passkeys and sessions" }).click();
    await page.getByText("Test Chrome", { exact: true }).waitFor();
    await page.getByText("This browser", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Sign out" }).first().click();
    await page.getByRole("button", { name: "Sign in with a passkey" }).waitFor();
    // Everything so far loaded without a CSP violation or an error; the two refusals below log their status.
    assert.deepEqual(problems, []);
    const hub = await page.evaluate(async () => (await fetch("/hub/api/pages")).status);
    assert.equal(hub, 401, "signed out: the hub API refuses");
    // Signed in again with the same passkey (discoverable: the page names no credential).
    await page.getByRole("button", { name: "Sign in with a passkey" }).click();
    await page.getByText("Cloud plan").first().waitFor({ timeout: 15_000 });
    // The setup token is spent: it cannot enroll a second time.
    await page.goto(`${ORIGIN}/cloud/account`);
    const again = await page.evaluate(async (token) => {
      const r = await fetch("/cloud/enroll/options", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      return r.status;
    }, TOKEN);
    assert.equal(again, 403);
    assert.deepEqual(
      problems.filter((p) => !/status of (401|403)/.test(p)),
      [],
    );
  } finally {
    await context.close();
  }
});
