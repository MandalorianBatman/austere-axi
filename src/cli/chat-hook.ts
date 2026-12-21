// `austere-axi chat hook <event>`, what the plugin's hooks (hooks/hooks.json) run in a Claude Code session: it keeps
// the session as a chat in hub.db (no server needed) and hands Claude Code the context to add. SessionStart says how
// to reach the owner; UserPromptSubmit adds what the owner answered and noted since, to their next message.
//
// Claude Code waits for a hook, so this gives up before the hook's own 2 seconds, and a failure says nothing: the turn
// goes on either way.
import path from "node:path";
import { callerReport, keyLineage, sessionKey } from "./agent-sessions.ts";
import { answerText } from "./cards.ts";
import { callerProcess, type Caller } from "./caller.ts";
import {
  chatId,
  pagesWithUnreadNotes,
  pruneChatSessions,
  registerChatSession,
  takeAnswer,
  untakenAnswers,
} from "./chats.ts";
import { request, serverIfRunning } from "./client.ts";
import { openHubDirect } from "./hub.ts";
import { lockStateDir } from "./lock.ts";
import { stateDir } from "./paths.ts";
import { configDir, processRecord } from "./primary-read.ts";
import type { FeedbackResponse } from "./server.ts";
import { SessionStore, type FeedbackEntry } from "./sessions.ts";
import type { CardAnswer } from "../shared/hub-api.ts";

const EVENTS = { start: "SessionStart", prompt: "UserPromptSubmit" } as const;
export type ChatHookEvent = keyof typeof EVENTS;

export function isChatHookEvent(v: unknown): v is ChatHookEvent {
  return v === "start" || v === "prompt";
}

/** Under hooks.json's 2 s timeout, with room for the CLI to start. */
const DEADLINE_MS = 1500;
/** Notes come from a server that may not answer: what is owed besides them must still get through. */
const NOTES_MS = 900;
/** A locked hub.db blocks the thread, so the deadline's timer cannot run while SQLite waits. */
const BUSY_MS = 500;
/** Kept of the deadline to write what there is: opening hub.db already waited, if a hung server holds its port. */
const WRITE_MS = 200;

const CONTEXT = [
  "This session is shown as a chat in the owner's austere-axi hub.",
  'Decisions the owner has to make, plans, merges and blockers are posted there as cards: `austere-axi card post --title "<what is needed>" --body -` (`austere-axi card --help` lists the options).',
  "Replies in the conversation itself stay plain markdown.",
  "The owner's answers to those cards, and their notes on pages this session opened, arrive with their next message; `austere-axi card answer <id> --wait 30m` waits for one answer.",
].join(" ");

/** A prompt Claude Code wrote itself (a background task, another agent's message): the owner is not there. */
const NOT_THE_OWNER = /^\s*<(task-notification|agent-message|teammate-message)\b/;

interface HookInput {
  session_id?: unknown;
  transcript_path?: unknown;
  cwd?: unknown;
  source?: unknown;
  prompt?: unknown;
  /** Set inside a subagent. */
  agent_id?: unknown;
}

type DescribeNotes = (file: string, entries: FeedbackEntry[]) => object[];

interface PageNotes {
  file: string;
  entries: FeedbackEntry[];
  /** The last note read. */
  cursor: number;
}

/** Without `peek`, reading acknowledges the notes up to each page's `upTo`. */
async function readNotes(
  pages: { file: string; upTo?: number }[],
  peek: boolean,
  caller: Caller,
  cwd: string,
): Promise<PageNotes[]> {
  const found: PageNotes[] = [];
  // A note still unanswered was already given to the agent: only the new ones are added.
  const add = (file: string, entries: FeedbackEntry[], cursor: number | undefined) => {
    const fresh = entries.filter((e) => e.status === "open");
    if (fresh.length && cursor != null) found.push({ file, entries: fresh, cursor });
  };
  if (await serverIfRunning()) {
    for (const { file, upTo } of pages) {
      const r = await request<FeedbackResponse>(
        "POST",
        "/api/feedback",
        { file, peek, upTo, session: callerReport(caller, null, cwd) },
        { timeoutMs: NOTES_MS },
      );
      if (r.status === 200) add(file, r.data.entries, r.data.cursor);
    }
    return found;
  }
  // No server: the state dir's lock keeps one from starting on hub.db meanwhile.
  const release = await lockStateDir(stateDir(), { wait: 200 });
  try {
    const store = await SessionStore.open(stateDir(), BUSY_MS);
    try {
      for (const { file, upTo } of pages) {
        const s = store.byFile(file);
        if (!s) continue;
        const own = keyLineage(store.db, sessionKey(caller));
        const read = store.feedback(s, { peek, upTo, own });
        add(file, read.entries, read.cursor);
      }
    } finally {
      store.close();
    }
  } finally {
    release();
  }
  return found;
}

async function run(
  event: ChatHookEvent,
  input: HookInput,
  env: NodeJS.ProcessEnv,
  describe: DescribeNotes,
  deadline: number,
): Promise<void> {
  const session = chatId(input.session_id);
  const transcript = typeof input.transcript_path === "string" ? input.transcript_path : "";
  if (!session || !path.isAbsolute(transcript) || input.agent_id) return;
  const cwd = typeof input.cwd === "string" ? input.cwd : null;
  const source = typeof input.source === "string" ? input.source : "";
  const caller: Caller = { harness: "claude", sessionId: session };
  const named = Number(env.CLAUDE_PID);
  let pid = Number.isInteger(named) && named > 0 ? named : null;
  let procStart = pid ? (processRecord(configDir(transcript), pid)?.procStart ?? null) : null;
  if (!procStart) {
    const proc = callerProcess(caller);
    if (proc) ({ pid, start: procStart } = proc);
  }

  const context: string[] = [];
  const owed: { id: string; sentAt: number | undefined }[] = [];
  const hub = await openHubDirect({ write: true, busyTimeout: BUSY_MS });
  let files: string[] = [];
  let notes: PageNotes[] = [];
  try {
    const known = hub.db.prepare("SELECT 1 FROM chat_sessions WHERE session = ?").get(session);
    const chat = registerChatSession(hub.db, {
      session,
      transcript,
      cwd,
      pid,
      procStart,
      source: event === "start" ? source : undefined,
    });
    if (event === "start") pruneChatSessions(hub.db);
    // A session whose SessionStart was missed (the plugin turned on in it, say) is told with its first message.
    if (event === "start" || !known) context.push(CONTEXT);
    const prompt = typeof input.prompt === "string" ? input.prompt : "";
    if (event === "prompt" && !NOT_THE_OWNER.test(prompt)) {
      for (const c of untakenAnswers(hub.db, chat)) {
        const answer = JSON.parse(c.answer) as CardAnswer;
        context.push(
          `The owner answered your card "${c.title}" (card ${c.id}):\n${answerText(answer)}`,
        );
        owed.push({ id: c.id, sentAt: answer.sent_at });
      }
      files = pagesWithUnreadNotes(hub.db, chat);
    }
    const wait = Math.min(NOTES_MS, deadline - Date.now() - WRITE_MS);
    if (files.length && wait > 0) {
      notes = await Promise.race([
        readNotes(
          files.map((file) => ({ file })),
          true,
          caller,
          cwd ?? process.cwd(),
        ).catch(() => []),
        new Promise<[]>((resolve) => setTimeout(resolve, wait, []).unref()),
      ]);
      for (const { file, entries } of notes)
        context.push(
          `The owner left notes on ${file}:\n${describe(file, entries)
            .map((n) => JSON.stringify(n))
            .join(
              "\n",
            )}\nReply on the page with \`austere-axi reply ${JSON.stringify(file)} --agent-reply "<reply>"\`.`,
        );
    }
    if (!context.length) return;
    const out = JSON.stringify({
      hookSpecificOutput: {
        hookEventName: EVENTS[event],
        additionalContext: context.join("\n\n"),
      },
    });
    await new Promise<void>((resolve) => process.stdout.write(out, () => resolve()));
    // Only once it is written: an answer or note handed over twice is better than one lost.
    for (const { id, sentAt } of owed) takeAnswer(hub.db, id, sentAt);
    if (notes.length)
      await readNotes(
        notes.map((n) => ({ file: n.file, upTo: n.cursor })),
        false,
        caller,
        cwd ?? process.cwd(),
      );
  } finally {
    hub.close();
  }
}

/** Run one hook on its JSON input. Never fails, and never outlasts the hook's timeout. */
export async function chatHook(
  event: ChatHookEvent,
  stdin: () => Promise<string>,
  describe: DescribeNotes,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  // A dispatched run is not a chat the owner is in.
  if (env.AUSTERE_AXI_RUN_ID || env.AUSTERE_AXI_RUN_ISOLATED) return;
  const deadline = Date.now() + DEADLINE_MS;
  setTimeout(() => process.exit(0), DEADLINE_MS).unref();
  try {
    await run(event, JSON.parse(await stdin()) as HookInput, env, describe, deadline);
  } catch {
    // Claude Code shows a failed hook to the owner on every turn: a broken or missing hub is not worth that.
  }
}
