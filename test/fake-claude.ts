// A stand-in for `claude -p --input-format stream-json --output-format stream-json`, for tests of the process code that
// run where Claude Code is not installed. It speaks only what the hub reads: a record file, partial messages, results,
// and the interrupt. It says nothing of Claude Code itself; test/hub-chats.test.ts runs the real one.
//
// The words of a turn steer it: HOLD streams some thinking and text and then waits for an interrupt, SLOW answers after
// a short wait, LONG after longer than the four seconds Stop gives a turn, CRASH exits at once, and UNICODE answers with a character whose bytes arrive in two writes.
// FAKE_CLAUDE_ABSORB makes every message sent mid-turn join the running turn, whatever its priority.
// FAKE_CLAUDE_LOG names a file that gets one JSON line when the process starts and one for each line it is sent.
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const flag = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const id = flag("--resume") ?? flag("--session-id");
const log = process.env.FAKE_CLAUDE_LOG;
const note = (what: object) => {
  if (log) fs.appendFileSync(log, `${JSON.stringify(what)}\n`);
};
note({
  start: { args: argv, cwd: process.cwd(), pid: process.pid, env: process.env },
});

const out = (m: object) => process.stdout.write(`${JSON.stringify(m)}\n`);
const home = process.env.CLAUDE_CONFIG_DIR ?? "";
const record = path.join(
  home,
  "projects",
  process.cwd().replace(/[^A-Za-z0-9]/g, "-"),
  `${id}.jsonl`,
);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Turns taken from stdin and not yet finished. Words that arrive then without priority "later" join one, as Claude Code does by default. */
let open = 0;
let held: (() => void) | null = null;
let chain: Promise<void> = Promise.resolve();

/** Claude Code says idle only once every waiting turn is done; this turn is still counted in `open`. */
function idle(): void {
  if (open === 1) out({ type: "system", subtype: "session_state_changed", state: "idle" });
}

async function turn(words: string): Promise<void> {
  try {
    await run(words);
  } finally {
    open--;
  }
}

async function run(words: string): Promise<void> {
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.appendFileSync(record, `${JSON.stringify({ type: "user", message: { content: words } })}\n`);
  out({ type: "system", subtype: "session_state_changed", state: "running" });
  out({ type: "stream_event", event: { type: "message_start" } });
  out({
    type: "stream_event",
    event: {
      type: "content_block_delta",
      delta: { type: "thinking_delta", thinking: `Considering ${words}` },
    },
  });
  if (/CRASH/.test(words)) process.exit(3);
  if (/HOLD/.test(words)) {
    out({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        delta: { type: "text_delta", text: "partial answer so far" },
      },
    });
    await new Promise<void>((r) => (held = r));
    held = null;
    // What an interrupted turn sends: a result marked as an error, then idle once nothing waits.
    out({
      type: "result",
      is_error: true,
      subtype: "error_during_execution",
      terminal_reason: "aborted_streaming",
      result: "Request was aborted",
    });
    idle();
    return;
  }
  if (/SLOW/.test(words)) await sleep(400);
  if (/LONG/.test(words)) await sleep(6000);
  const text = /UNICODE/.test(words) ? "caf\u00e9 \u2192 done" : `Echo: ${words}`;
  if (/UNICODE/.test(words)) {
    // The two bytes of é split across stdout writes, as a pipe may split them.
    const bytes = Buffer.from(
      `${JSON.stringify({ type: "result", is_error: false, result: text })}\n`,
      "utf8",
    );
    const at = bytes.indexOf(0xc3) + 1;
    process.stdout.write(bytes.subarray(0, at));
    await sleep(50);
    process.stdout.write(bytes.subarray(at));
    idle();
    return;
  }
  fs.appendFileSync(
    record,
    `${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } })}\n`,
  );
  out({
    type: "assistant",
    message: { role: "assistant", content: [{ type: "text", text }] },
  });
  out({ type: "result", is_error: false, result: text });
  idle();
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let at: number;
  while ((at = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line) as {
      type: string;
      request?: { subtype?: string };
      priority?: string;
      message?: { content?: { text?: string }[] };
    };
    note({ line: m });
    if (m.type === "control_request" && m.request?.subtype === "interrupt") held?.();
    else if (m.type === "user") {
      const words = m.message?.content?.map((b) => b.text ?? "").join("") ?? "";
      if (open > 0 && (m.priority !== "later" || process.env.FAKE_CLAUDE_ABSORB)) {
        note({ absorbed: words });
        fs.mkdirSync(path.dirname(record), { recursive: true });
        fs.appendFileSync(
          record,
          `${JSON.stringify({ type: "user", message: { content: words } })}\n`,
        );
      } else {
        open++;
        chain = chain.then(() => turn(words));
      }
    }
  }
});
process.stdin.on("end", () => process.exit(0));
