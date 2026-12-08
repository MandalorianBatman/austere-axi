// Headless Chrome that cannot start (src/cli/render-check.ts). What it renders is in test/browser/render-check.browser.test.ts.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { previewImage, renderCheck } from "../src/cli/render-check.ts";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "austere-no-chrome-"));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

test("a browser the system refuses to start leaves no server and no profile behind", async (t) => {
  const html = `<!doctype html><html><head><title>t</title><script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head><body><script type="text/openui">\nroot = TextContent("x")\n</script></body></html>`;
  const env = process.env;
  // os.tmpdir() reads these: the profile goes to ROOT.
  process.env = { ...env, TMPDIR: ROOT, TEMP: ROOT, TMP: ROOT, CHROME_PATH: process.execPath };
  // Node throws at once, rather than emit "error", for most reasons a program cannot start.
  const spawn = t.mock.method(childProcess, "spawn", () => {
    throw Object.assign(new Error("spawn EPERM"), { code: "EPERM" });
  });
  syncBuiltinESMExports();
  try {
    assert.equal(await previewImage(html, ROOT), null);
    assert.deepEqual(await renderCheck(html, ROOT), {
      status: "unavailable",
      reason: "spawn EPERM",
    });
    assert.equal(spawn.mock.callCount(), 2);
    assert.deepEqual(fs.readdirSync(ROOT), []);
    // A server still listening would keep `publish` from exiting.
    const listening = () => process.getActiveResourcesInfo().includes("TCPServerWrap");
    for (let i = 0; i < 100 && listening(); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(!listening());
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    process.env = env;
  }
});
