// Wait for a server child to answer /api/health. The server is another process with no
// ready signal but that route, so poll it until a deadline; if the child exits first, fail
// at once with its exit code. Either failure carries the tail of the child's stderr, so a
// slow or broken start on CI says why. Spawn with stderr piped (`stdio: ["ignore",
// "ignore", "pipe"]`) to get it; the helper keeps reading it, so the pipe never fills.
import type { ChildProcess } from "node:child_process";
import http from "node:http";

const TAIL = 4000;
const tails = new WeakMap<ChildProcess, { text: string }>();

/** The last few KB the child wrote to stderr; starts collecting on the first call. */
function stderrTail(child: ChildProcess): { text: string } {
  let tail = tails.get(child);
  if (!tail) {
    const t = { text: "" };
    tail = t;
    tails.set(child, t);
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (c: string) => {
      t.text = (t.text + c).slice(-TAIL);
    });
  }
  return tail;
}

function healthy(port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const r = http.get(
      { host: "127.0.0.1", port, path: "/api/health", agent: false, timeout: timeoutMs },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      },
    );
    r.on("timeout", () => r.destroy());
    r.on("error", () => resolve(false));
  });
}

function exitOf(child: ChildProcess): string | null {
  if (child.exitCode !== null) return `exited with code ${child.exitCode}`;
  if (child.signalCode !== null) return `was killed by ${child.signalCode}`;
  return null;
}

function failure(child: ChildProcess, what: string, tail: { text: string }): Error {
  const text = tail.text.trim();
  const said = !child.stderr
    ? "its stderr was not piped"
    : text
      ? `its stderr ends:\n${text}`
      : "it wrote nothing to stderr";
  return new Error(`server ${what}; ${said}`);
}

export async function waitForHealth(
  port: number,
  child: ChildProcess,
  { timeoutMs = 30_000 }: { timeoutMs?: number } = {},
): Promise<void> {
  const tail = stderrTail(child);
  const deadline = Date.now() + timeoutMs;
  // `close` comes after the child's pipes have drained, so the tail is whole by then.
  const closed = new Promise<void>((r) => child.once("close", () => r()));
  for (;;) {
    const exited = exitOf(child);
    if (exited) {
      await Promise.race([closed, new Promise((r) => setTimeout(r, 1000))]);
      throw failure(child, `${exited} before it answered /api/health`, tail);
    }
    const left = deadline - Date.now();
    if (left <= 0)
      throw failure(
        child,
        `did not answer /api/health on port ${port} within ${timeoutMs} ms`,
        tail,
      );
    if (await healthy(port, Math.min(left, 2000))) return;
    await new Promise((r) => setTimeout(r, 50));
  }
}
