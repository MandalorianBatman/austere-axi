// Ports for the servers tests start. A test gets its port here and the server binds it later, up
// to seconds after, so until then nothing else may be given the same number:
// - another test file (they run in parallel): this process holds the port's UDP side until it
//   exits. That leaves the TCP side to the server, and the OS drops it however the process ends.
// - a listen(0) or an outgoing connection: the range is below the ports the OS picks for those
//   (from 32768 on Linux, from 49152 on Windows and macOS).
import dgram from "node:dgram";
import net from "node:net";
import { randomInt } from "node:crypto";

const FIRST = 20_000;
const LAST = 32_767;

/** Settles once `s` is bound: true, or false when the port is taken or the OS keeps it for itself (EACCES, Windows). */
function bound(s: net.Server | dgram.Socket, bind: () => void): Promise<boolean> {
  return new Promise((resolve, reject) => {
    s.once("listening", () => resolve(true));
    s.once("error", (err: NodeJS.ErrnoException) =>
      err.code === "EADDRINUSE" || err.code === "EACCES" ? resolve(false) : reject(err),
    );
    bind();
  });
}

/** The socket that holds `port` for this process, or null when another process holds it. */
async function claim(port: number): Promise<dgram.Socket | null> {
  const s = dgram.createSocket("udp4");
  if (await bound(s, () => s.bind(port, "127.0.0.1"))) return s.unref();
  s.close();
  return null;
}

async function unused(port: number): Promise<boolean> {
  const s = net.createServer();
  if (!(await bound(s, () => s.listen(port, "127.0.0.1")))) return false;
  await new Promise((r) => s.close(r));
  return true;
}

/** A TCP port on 127.0.0.1 that is this process's until it exits. */
export async function freePort(): Promise<number> {
  const size = LAST - FIRST + 1;
  const start = randomInt(size);
  for (let i = 0; i < size; i++) {
    const port = FIRST + ((start + i) % size);
    // Claimed before it is probed: a probe binds the port, which could fail the server of the test that holds it.
    const claimed = await claim(port);
    if (!claimed) continue;
    if (await unused(port)) return port;
    claimed.close();
  }
  throw new Error(`no free port from ${FIRST} to ${LAST}`);
}
