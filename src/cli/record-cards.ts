// Cards a chat's own record makes (no tokens spent): a subagent, the agent's task list, and what a turn edited. The
// reader (primary-read.ts) feeds this each tool call and its result, in the order Claude Code wrote them.
import type { FilesCard, RecordCard, SubtaskCard, TodoCard } from "../shared/hub-api.ts";

const MAX_DIFF = 8000;
const MAX_RESULT = 600;

type Input = Record<string, unknown>;
type Item = TodoCard["items"][number];
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const lines = (t: string): string[] => (t ? t.replace(/\r?\n$/, "").split(/\r?\n/) : []);
const finished = (t: TodoCard): boolean => t.items.every((x) => x.status === "completed");

interface Edit {
  /** The tool call, so an edit that failed can be taken back out. */
  call: string;
  path: string;
  removed: string[];
  added: string[];
}

const STATUS: Record<string, Item["status"]> = {
  pending: "pending",
  in_progress: "in_progress",
  completed: "completed",
};

export class RecordCards {
  private todo: TodoCard | null = null;
  /** Tasks Claude Code numbered (`TaskCreate` answers "Task #3 created"), by number. */
  private numbered = new Map<string, Item>();
  private pendingTask = new Map<string, Item>();
  private files: FilesCard | null = null;
  private edits: Edit[] = [];
  private subtasks = new Map<string, SubtaskCard>();

  /** The owner spoke: what the agent edits next is another turn's. */
  nextTurn(): void {
    this.files = null;
    this.edits = [];
  }

  /**
   * A tool call. Returns the card it made or changed, and whether the card is new (the reader places it here); null
   * for a call that makes none.
   */
  use(
    id: string,
    name: string,
    input: unknown,
    at: number,
  ): { card: RecordCard; fresh: boolean } | null {
    const i = (input && typeof input === "object" ? input : {}) as Input;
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
      return { card, fresh: true };
    }
    if (name === "TodoWrite" && Array.isArray(i.todos)) {
      const items = (i.todos as Input[]).flatMap((t) => {
        const text = str(t.content).trim();
        return text ? [{ text, status: STATUS[str(t.status)] ?? "pending" }] : [];
      });
      if (!items.length) return null;
      // The list is written whole each time: the card ticks, until a finished list is followed by another.
      if (this.todo && !finished(this.todo)) {
        this.todo.items = items;
        return { card: this.todo, fresh: false };
      }
      this.numbered.clear();
      return { card: (this.todo = { kind: "todo", id, at, items }), fresh: true };
    }
    if (name === "TaskCreate") {
      const text = (str(i.subject) || str(i.description)).trim();
      if (!text) return null;
      const item: Item = { text, status: "pending" };
      this.pendingTask.set(id, item);
      if (this.todo && !finished(this.todo)) {
        this.todo.items.push(item);
        return { card: this.todo, fresh: false };
      }
      this.numbered.clear();
      return { card: (this.todo = { kind: "todo", id, at, items: [item] }), fresh: true };
    }
    if (name === "TaskUpdate" && this.todo) {
      const key = String(i.taskId ?? "");
      const item = this.numbered.get(key) ?? this.todo.items[Number(key) - 1];
      if (!item) return null;
      if (i.status === "deleted") this.todo.items = this.todo.items.filter((x) => x !== item);
      else if (STATUS[str(i.status)]) item.status = STATUS[str(i.status)];
      if (str(i.subject).trim()) item.text = str(i.subject).trim();
      return { card: this.todo, fresh: false };
    }
    const path = str(i.file_path);
    let edits: Edit[] = [];
    if (name === "Edit" && path)
      edits = [
        { call: id, path, removed: lines(str(i.old_string)), added: lines(str(i.new_string)) },
      ];
    else if (name === "Write" && path)
      edits = [{ call: id, path, removed: [], added: lines(str(i.content)) }];
    else if (name === "MultiEdit" && path && Array.isArray(i.edits))
      edits = (i.edits as Input[]).map((e) => ({
        call: id,
        path,
        removed: lines(str(e.old_string)),
        added: lines(str(e.new_string)),
      }));
    if (!edits.length) return null;
    this.edits.push(...edits);
    const fresh = !this.files;
    this.files ??= { kind: "files", id, at, files: [] };
    this.files.files = this.gather();
    return { card: this.files, fresh };
  }

  /** A tool's answer: a subagent's launch or result, a numbered task, or an edit that did not happen. */
  result(call: string, text: string, failed: boolean, meta: unknown): void {
    const sub = this.subtasks.get(call);
    if (sub) {
      const m = (meta && typeof meta === "object" ? meta : {}) as Input;
      sub.agent = str(m.agentId) || /\bagentId: ([\w-]+)/.exec(text)?.[1] || null;
      const launched = m.isAsync === true || /^Async agent launched/i.test(text);
      if (failed) sub.state = "failed";
      else if (!launched) sub.state = "done";
      // A launch only says it started; its words come from the subagent's own record (chats-read.ts).
      if (!launched && text.trim())
        sub.result =
          text
            .replace(/^agentId: .*$/gm, "")
            .trim()
            .slice(0, MAX_RESULT) || null;
      return;
    }
    const task = this.pendingTask.get(call);
    if (task) {
      this.pendingTask.delete(call);
      const n = /Task #(\d+)/.exec(text)?.[1];
      if (n) this.numbered.set(n, task);
      if (failed && this.todo) this.todo.items = this.todo.items.filter((x) => x !== task);
      return;
    }
    if (failed && this.files && this.edits.some((e) => e.call === call)) {
      this.edits = this.edits.filter((e) => e.call !== call);
      this.files.files = this.gather();
    }
  }

  private gather(): FilesCard["files"] {
    const by = new Map<string, FilesCard["files"][number]>();
    for (const e of this.edits) {
      const f = by.get(e.path) ?? { path: e.path, added: 0, removed: 0, diff: "" };
      by.set(e.path, f);
      f.added += e.added.length;
      f.removed += e.removed.length;
      if (f.diff.length < MAX_DIFF) {
        const hunk = [...e.removed.map((l) => `-${l}`), ...e.added.map((l) => `+${l}`)].join("\n");
        f.diff = `${f.diff ? `${f.diff}\n` : ""}${hunk}`;
        if (f.diff.length > MAX_DIFF) f.diff = `${f.diff.slice(0, MAX_DIFF)}\n…`;
      }
    }
    return [...by.values()];
  }
}
