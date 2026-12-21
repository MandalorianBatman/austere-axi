// Cards a chat's own record makes (no tokens spent): a subagent, the agent's task list, and what a turn edited. The
// reader (primary-read.ts) feeds this each tool call and its result, in the order Claude Code wrote them. A card
// for a change is made when the call's result says it happened: a call that failed or is still waiting for a
// permission makes none. Only a subagent's card is made at the call, so a long run shows while it runs.
import type { FilesCard, RecordCard, SubtaskCard, TodoCard } from "../shared/hub-api.ts";

const MAX_DIFF = 8000;
/** How much of an agent's last words a card keeps. */
export const MAX_RESULT = 600;

type Input = Record<string, unknown>;
type Item = TodoCard["items"][number];
const obj = (v: unknown): Input => (v && typeof v === "object" ? (v as Input) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const inputLines = (t: string, mark: string): string[] =>
  t
    ? t
        .replace(/\r?\n$/, "")
        .split(/\r?\n/)
        .map((l) => `${mark}${l}`)
    : [];
const finished = (t: TodoCard): boolean => t.items.every((x) => x.status === "completed");

/** A tool result's words: a string, or the text blocks of a list. */
export function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b: unknown) => str(obj(b).text))
    .filter(Boolean)
    .join("\n");
}

interface Edit {
  path: string;
  added: number;
  removed: number;
  /** The lines of its hunks: ` ` context, `-` and `+`. */
  lines: string[];
}

const STATUS: Record<string, Item["status"]> = {
  pending: "pending",
  in_progress: "in_progress",
  completed: "completed",
};

export class RecordCards {
  private todo: TodoCard | null = null;
  /** Tasks Claude Code numbered (`TaskCreate` answers "Task #3 created"), by number, in the current list. */
  private numbered = new Map<string, Item>();
  private files: FilesCard | null = null;
  private edits: Edit[] = [];
  private subtasks = new Map<string, SubtaskCard>();
  private calls = new Map<string, { name: string; input: Input; at: number }>();

  /** The owner spoke, or a wake started the agent's next turn: what it edits next is that turn's. */
  nextTurn(): void {
    this.files = null;
    this.edits = [];
  }

  /**
   * A tool call. Null when it makes no card from its result; otherwise `card` is the one made now (a subagent's),
   * null for a call whose card its result makes.
   */
  use(id: string, name: string, input: unknown, at: number): { card: SubtaskCard | null } | null {
    const i = obj(input);
    if (name === "Agent" || name === "Task") {
      const goal = str(i.description).trim() || str(i.prompt).trim().split("\n")[0] || "Subagent";
      const card: SubtaskCard = {
        kind: "subtask",
        id,
        at,
        goal: goal.slice(0, 200),
        state: "running",
        result: null,
        agent: null,
      };
      this.subtasks.set(id, card);
      return { card };
    }
    if (name === "TodoWrite" || name === "TaskCreate") {
      this.calls.set(id, { name, input: i, at });
      return { card: null };
    }
    if (name === "TaskUpdate") {
      this.calls.set(id, { name, input: i, at });
      return { card: null };
    }
    if (name === "Edit" || name === "Write" || name === "MultiEdit") {
      this.calls.set(id, { name, input: i, at });
      return { card: null };
    }
    return null;
  }

  /** A tool's answer. Returns a card that this result made (`fresh`) or changed, null when it made none. */
  result(
    call: string,
    text: string,
    failed: boolean,
    meta: unknown,
  ): { card: RecordCard; fresh: boolean } | null {
    const m = obj(meta);
    const sub = this.subtasks.get(call);
    if (sub) {
      this.subtasks.delete(call);
      // Claude Code's own words open the result's text; the agent's are in the result record.
      // Without the result record (a subagent's own file has none) the text opens with a preamble of Claude Code's:
      // the agent's words then come from its own record (chats-read.ts).
      const words = resultText(m.content) || (/^\[Subagent hand-back\]/.test(text) ? "" : text);
      sub.agent = str(m.agentId) || /\bagentId: ([\w-]+)/.exec(text)?.[1] || null;
      const launched = m.isAsync === true || /^Async agent launched/i.test(text);
      if (failed) sub.state = "failed";
      else if (!launched) sub.state = "done";
      if (!launched && words.trim())
        sub.result =
          words
            .replace(/^agentId: .*$/gm, "")
            .trim()
            .slice(0, MAX_RESULT) || null;
      return null;
    }
    const pending = this.calls.get(call);
    this.calls.delete(call);
    if (!pending || failed) return null;
    const { name, input, at } = pending;
    if (name === "Edit" || name === "Write" || name === "MultiEdit")
      return this.edited(call, at, m, input);
    if (name === "TaskUpdate") {
      const item = this.numbered.get(str(input.taskId) || String(input.taskId ?? ""));
      if (!item || !this.todo) return null;
      if (input.status === "deleted") this.todo.items = this.todo.items.filter((x) => x !== item);
      else if (STATUS[str(input.status)]) item.status = STATUS[str(input.status)];
      if (str(input.subject).trim()) item.text = str(input.subject).trim();
      return { card: this.todo, fresh: false };
    }
    let items: Item[];
    let created: Item | null = null;
    if (name === "TodoWrite") {
      if (!Array.isArray(input.todos)) return null;
      items = input.todos.flatMap((t: unknown) => {
        const text = str(obj(t).content).trim();
        return text ? [{ text, status: STATUS[str(obj(t).status)] ?? "pending" }] : [];
      });
    } else {
      const text = (str(input.subject) || str(input.description)).trim();
      if (!text) return null;
      created = { text, status: "pending" };
      items = [created];
    }
    if (!items.length) return null;
    const open = !!this.todo && !finished(this.todo);
    if (open && this.todo) {
      // `TodoWrite` writes the list whole each time: the card ticks, until a finished list is followed by another.
      this.todo.items = created ? [...this.todo.items, created] : items;
    } else {
      this.numbered.clear();
      this.todo = { kind: "todo", id: call, at, items };
    }
    const n = /Task #(\d+)/.exec(text)?.[1];
    if (created && n) this.numbered.set(n, created);
    return { card: this.todo as TodoCard, fresh: !open };
  }

  /** What the edit changed, as Claude Code's own result says: its hunks, or for a created file its content. */
  private edited(
    call: string,
    at: number,
    m: Input,
    input: Input,
  ): { card: RecordCard; fresh: boolean } | null {
    const path = str(m.filePath);
    let lines = (Array.isArray(m.structuredPatch) ? m.structuredPatch : []).flatMap((h: unknown) =>
      (Array.isArray(obj(h).lines) ? (obj(h).lines as unknown[]) : []).filter(
        (l): l is string => typeof l === "string",
      ),
    );
    if (!lines.length && m.type === "create" && str(m.content))
      lines = str(m.content)
        .replace(/\r?\n$/, "")
        .split(/\r?\n/)
        .map((l) => `+${l}`);
    // A subagent's own record has no result record: what the call asked for is then all there is to show.
    if (!lines.length && !Array.isArray(m.structuredPatch)) {
      const one = (o: Input) => [
        ...inputLines(str(o.old_string), "-"),
        ...inputLines(str(o.new_string), "+"),
      ];
      lines = Array.isArray(input.edits)
        ? input.edits.flatMap((e: unknown) => one(obj(e)))
        : "content" in input
          ? inputLines(str(input.content), "+")
          : one(input);
    }
    const file = path || str(input.file_path);
    if (!file || !lines.length) return null;
    this.edits.push({
      path: file,
      lines,
      added: lines.filter((l) => l.startsWith("+")).length,
      removed: lines.filter((l) => l.startsWith("-")).length,
    });
    const fresh = !this.files;
    this.files ??= { kind: "files", id: call, at, files: [] };
    this.files.files = this.gather();
    return { card: this.files, fresh };
  }

  private gather(): FilesCard["files"] {
    const by = new Map<string, FilesCard["files"][number]>();
    for (const e of this.edits) {
      const f = by.get(e.path) ?? { path: e.path, added: 0, removed: 0, diff: "" };
      by.set(e.path, f);
      f.added += e.added;
      f.removed += e.removed;
      if (f.diff.length < MAX_DIFF) {
        f.diff = `${f.diff ? `${f.diff}\n` : ""}${e.lines.join("\n")}`;
        if (f.diff.length > MAX_DIFF) f.diff = `${f.diff.slice(0, MAX_DIFF)}\n…`;
      }
    }
    return [...by.values()];
  }
}
