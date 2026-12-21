// A scripted model for tests that run the real Claude Code: a local server that speaks the Messages API
// (ANTHROPIC_BASE_URL points Claude Code at it), answers from a script, and streams the answer as server-sent events.
// It proves how Claude Code and austere-axi behave around a model; it says nothing of a real model's judgment.
import http from "node:http";

export type Block =
  /** Last: the block before it streams and then stays open, as a model still writing it. */
  | { type: "hold" }
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> };

interface Msg {
  role: string;
  content: string | { type: string; text?: string; tool_use_id?: string; content?: unknown }[];
}

/** What the script sees: the owner's newest words, and the results of the tool calls made since. */
export interface Turn {
  words: string;
  results: { id: string; text: string; error: boolean }[];
}

/** `hang`: the request is never answered, as a model that thinks for a long time (until the client gives up). */
export type Script = (turn: Turn, tools: string[]) => Block[] | "hang";

const text = (c: unknown): string =>
  typeof c === "string"
    ? c
    : Array.isArray(c)
      ? c
          .map((x) =>
            x && typeof x === "object" && "text" in x ? String((x as { text: unknown }).text) : "",
          )
          .join("")
      : "";

function turnOf(messages: Msg[]): Turn {
  // Claude Code merges consecutive user messages and puts tool results first in them, so a newer message of words can
  // sit after the results of an earlier call: the words are the newest text block that is not its own reminder, and the
  // results are all of them (the caller keeps those of this turn's calls).
  const blocks = messages
    .filter((m) => m.role === "user")
    .flatMap((m) =>
      typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content,
    );
  const words = blocks.findLast(
    (b) =>
      b.type === "text" && String(b.text).trim() && !/^\s*<system-reminder>/.test(String(b.text)),
  );
  const results: Turn["results"] = blocks.flatMap((b) =>
    b.type === "tool_result"
      ? [
          {
            id: String(b.tool_use_id),
            text: text(b.content),
            error: (b as { is_error?: boolean }).is_error === true,
          },
        ]
      : [],
  );
  return { words: words ? String(words.text) : "", results };
}

function sse(res: http.ServerResponse, model: string, blocks: Block[]): void {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const send = (event: string, data: object) =>
    res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
  send("message_start", {
    message: {
      id: "msg_fake",
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      usage: { input_tokens: 10, output_tokens: 1 },
    },
  });
  blocks.forEach((b, index) => {
    if (b.type === "hold") return;
    if (b.type === "text") {
      send("content_block_start", { index, content_block: { type: "text", text: "" } });
      for (const part of b.text.match(/.{1,12}/gs) ?? [])
        send("content_block_delta", { index, delta: { type: "text_delta", text: part } });
    } else if (b.type === "thinking") {
      send("content_block_start", { index, content_block: { type: "thinking", thinking: "" } });
      for (const part of b.thinking.match(/.{1,12}/gs) ?? [])
        send("content_block_delta", { index, delta: { type: "thinking_delta", thinking: part } });
      send("content_block_delta", { index, delta: { type: "signature_delta", signature: "sig" } });
    } else {
      send("content_block_start", {
        index,
        content_block: { type: "tool_use", id: b.id, name: b.name, input: {} },
      });
      send("content_block_delta", {
        index,
        delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) },
      });
    }
    // A block before a hold is still being written: it is never ended.
    if (blocks[index + 1]?.type !== "hold") send("content_block_stop", { index });
  });
  if (blocks.some((b) => b.type === "hold")) return;
  send("message_delta", {
    delta: {
      stop_reason: blocks.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
      stop_sequence: null,
    },
    usage: { output_tokens: 20 },
  });
  send("message_stop", {});
  res.end();
}

/** Start the scripted model on an ephemeral loopback port. `seen` collects every request body it was sent. */
export async function fakeAnthropic(
  script: Script,
): Promise<{ url: string; seen: Record<string, unknown>[]; close: () => Promise<void> }> {
  const seen: Record<string, unknown>[] = [];
  /** The words each tool call answered, so a result is told from one of an earlier turn. */
  const issued = new Map<string, string>();
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const url = req.url ?? "";
      if (url.includes("count_tokens")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ input_tokens: 10 }));
      }
      if (!/\/v1\/messages/.test(url) || req.method !== "POST") {
        res.writeHead(404, { "content-type": "application/json" });
        return res.end("{}");
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
        model?: string;
        stream?: boolean;
        messages?: Msg[];
        tools?: { name: string }[];
        system?: unknown;
      };
      seen.push(body as Record<string, unknown>);
      const model = body.model ?? "claude-haiku-5-5";
      const tools = (body.tools ?? []).map((t) => t.name);
      // Claude Code's own side calls (a chat title, a topic check) carry no tools; they get a short plain answer.
      const turn = turnOf(body.messages ?? []);
      turn.results = turn.results.filter((r) => issued.get(r.id) === turn.words);
      const blocks: Block[] | "hang" = tools.length
        ? script(turn, tools)
        : [{ type: "text", text: '{"title":"Scripted chat"}' }];
      if (blocks === "hang") return;
      for (const b of blocks) if (b.type === "tool_use") issued.set(b.id, turn.words);
      if (body.stream === false) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(
          JSON.stringify({
            id: "msg_fake",
            type: "message",
            role: "assistant",
            model,
            content: blocks,
            stop_reason: "end_turn",
            usage: { input_tokens: 10, output_tokens: 20 },
          }),
        );
      }
      sse(res, model, blocks);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
