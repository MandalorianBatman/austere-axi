// A second reporter for `node --test`, loaded by scripts/test-unit.ts: when a test file shows no sign of life for too
// long it says which file, which test, and what its processes were doing, ends the file's whole process tree and fails
// the run. Without it the runner waits for a hung file with no limit and prints nothing about it: it reports a file's
// finished tests only when the file ends.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** What a Node 22 or 23 file may go without an event. Their events reach the runner only when a file ends, so a healthy long file is silent for 180 s. */
const SILENCE_MS =
  Number(process.env.AUSTERE_AXI_TEST_SILENCE_MS) ||
  (Number(process.versions.node.split(".")[0]) >= 24 ? 180_000 : 600_000);

interface Event {
  type: string;
  data: { name?: string; file?: string; nesting?: number };
}

interface Seen {
  /** When the file last started, finished or began a test. */
  at: number;
  running: Map<string, number>;
  finished: number;
  done: boolean;
  told: boolean;
}

interface Proc {
  pid: number;
  ppid: number;
  args: string;
}

const slash = (p: string): string => p.replaceAll("\\", "/");

function processes(): Proc[] {
  if (process.platform === "win32") {
    const script =
      'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CommandLine)" }';
    const out = execFileSync("powershell", ["-NoProfile", "-Command", script], {
      encoding: "utf8",
      maxBuffer: 64e6,
    });
    return out.split(/\r?\n/).flatMap((l) => {
      const m = /^(\d+) (\d+) ?(.*)$/.exec(l);
      return m ? [{ pid: +m[1], ppid: +m[2], args: m[3] }] : [];
    });
  }
  const out = execFileSync("ps", ["-A", "-ww", "-o", "pid=,ppid=,command="], {
    encoding: "utf8",
    maxBuffer: 64e6,
  });
  return out.split("\n").flatMap((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
    return m ? [{ pid: +m[1], ppid: +m[2], args: m[3] }] : [];
  });
}

/** The processes under `root`, itself first. */
function treeOf(all: Proc[], root: Proc): Proc[] {
  const tree = [root];
  for (const p of tree) tree.push(...all.filter((q) => q.ppid === p.pid && !tree.includes(q)));
  return tree;
}

function threadsOf(pid: number): string {
  const dir = `/proc/${pid}/task`;
  const read = (f: string): string => {
    try {
      return fs.readFileSync(f, "utf8").trim();
    } catch {
      return "?";
    }
  };
  try {
    return fs
      .readdirSync(dir)
      .map((id) => `${read(`${dir}/${id}/comm`)}:${read(`${dir}/${id}/wchan`)}`)
      .join(" ");
  } catch {
    return "";
  }
}

/** Ends every process of the tree. A process one scan missed is caught by the next, so a child forked meanwhile does not survive. */
function endTree(rootPid: number): void {
  for (let round = 0; round < 3; round++) {
    const all = processes();
    const root = all.find((p) => p.pid === rootPid);
    if (!root) return;
    // The file's own process first: a test waiting on a child that is killed first would otherwise carry on and pass.
    for (const p of treeOf(all, root)) {
      try {
        if (process.platform === "win32")
          execFileSync("taskkill", ["/PID", String(p.pid), "/T", "/F"], { stdio: "ignore" });
        else process.kill(p.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }
}

export default async function* watcher(source: AsyncIterable<Event>): AsyncGenerator<string> {
  const files = new Map<string, Seen>();
  const out: string[] = [];
  let wake = (): void => {};
  let ended = false;

  const timer = setInterval(
    () => {
      for (const [file, f] of files) {
        if (f.done || f.told || Date.now() - f.at <= SILENCE_MS) continue;
        f.told = true;
        const running = [...f.running.keys()];
        const where = running.length
          ? `in "${running.at(-1)}"`
          : `after its last test (${f.finished} finished)`;
        let text = "";
        let rootPid = 0;
        try {
          const all = processes();
          // The runner starts a file under the name it was given, relative or absolute.
          const names = [slash(file), slash(path.relative(process.cwd(), file))];
          const root = all.find(
            (p) => p.ppid === process.pid && names.some((n) => slash(p.args).endsWith(n)),
          );
          if (root) {
            rootPid = root.pid;
            text = treeOf(all, root)
              .map((p) => {
                const threads = threadsOf(p.pid);
                return `  process ${p.pid} (parent ${p.ppid}) ${p === root ? slash(path.relative(process.cwd(), file)) : p.args.slice(0, 120)}${threads ? `\n    threads ${threads}` : ""}`;
              })
              .join("\n");
          } else text = "  its process is gone";
        } catch (e) {
          text = `  its processes could not be read: ${String(e)}`;
        }
        out.push(
          `\nSTUCK: ${slash(path.relative(process.cwd(), file))} did nothing for ${Math.round(SILENCE_MS / 1000)} s ${where}\n${text}\nEnding it and failing the run.\n`,
        );
        process.exitCode = 1;
        // The run's exit code is the runner's own, which a file that still ends well would leave at 0.
        if (process.env.AUSTERE_AXI_TEST_STUCK_FILE)
          fs.appendFileSync(process.env.AUSTERE_AXI_TEST_STUCK_FILE, `${file}\n`);
        wake();
        if (rootPid) endTree(rootPid);
        else {
          // The runner has no process to wait for, so nothing will end the run by itself.
          setTimeout(() => process.exit(1), 5000).unref();
        }
      }
    },
    Math.min(1000, SILENCE_MS),
  );
  timer.unref();

  void (async () => {
    for await (const { type, data } of source) {
      if (type !== "test:dequeue" && type !== "test:complete") continue;
      // A file is reported as a test of its own whose name is its path; the tests inside name it in `file`.
      const own = data.nesting === 0 && /\.test\.(ts|mjs|js)$/.test(data.name ?? "");
      const named = own ? data.name : data.file;
      if (!named) continue;
      const file = path.resolve(named);
      const f = files.get(file) ?? {
        at: 0,
        running: new Map(),
        finished: 0,
        done: false,
        told: false,
      };
      files.set(file, f);
      f.at = Date.now();
      if (own) {
        f.done = type === "test:complete";
        continue;
      }
      if (type === "test:dequeue") f.running.set(data.name ?? "", f.at);
      else {
        f.running.delete(data.name ?? "");
        f.finished++;
      }
    }
    ended = true;
    wake();
  })();

  while (!ended || out.length) {
    const next = out.shift();
    if (next !== undefined) yield next;
    else await new Promise<void>((r) => (wake = r));
  }
}
