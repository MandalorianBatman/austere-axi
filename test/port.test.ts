// A port from freePort() stays its test's own until the server binds it. A Publish run failed on
// peer.test.ts because another test file's server had taken the port in between ("port 43627 is
// in use by something that is not austere-axi").
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import type { AddressInfo } from "node:net";
import path from "node:path";
import readline from "node:readline";
import test from "node:test";
import { freePort } from "./port.ts";

// Enough ports that handing out numbers the OS picks and forgets repeats some on every Linux run:
// it picks from about 7,000 there (the odd ones in the lower half of its range).
const FILES = 4;
const PORTS_EACH = 150;
const TEST_FILE = `
  import { freePort } from "./test/port.ts";
  const ports = [];
  while (ports.length < ${PORTS_EACH}) ports.push(await freePort());
  console.log(JSON.stringify(ports));
  process.stdin.resume();
`;

test("test files running at once are never handed the same port", async () => {
  const files = Array.from({ length: FILES }, () =>
    spawn(process.execPath, ["--input-type=module", "-e", TEST_FILE], {
      cwd: path.resolve(import.meta.dirname, ".."),
      stdio: ["pipe", "pipe", "inherit"],
    }),
  );
  try {
    const handed = await Promise.all(
      files.map(async (f) => {
        for await (const line of readline.createInterface({ input: f.stdout }))
          return JSON.parse(line) as number[];
        throw new Error("a test file ended before it printed its ports");
      }),
    );
    assert.equal(new Set(handed.flat()).size, FILES * PORTS_EACH);
  } finally {
    for (const f of files) f.kill();
  }
});

test("a server that asks the OS for any port is not given one a test was handed", async () => {
  const handed = new Set<number>();
  while (handed.size < 300) handed.add(await freePort());
  const servers: net.Server[] = [];
  try {
    while (servers.length < 300) {
      const s = net.createServer().listen(0, "127.0.0.1");
      await once(s, "listening");
      servers.push(s);
    }
    const taken = servers
      .map((s) => (s.address() as AddressInfo).port)
      .filter((p) => handed.has(p));
    assert.deepEqual(taken, []);
  } finally {
    for (const s of servers) s.close();
  }
});
