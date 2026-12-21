// Cards a chat's own record makes (RecordCard): a subagent, the agent's task list, and what a turn edited. Drawn at
// once from what the chat read already, with no frame to wait for, so one never shows empty and then changes size.
// They ask nothing, so they have no buttons but the link to a subagent's chat.
import type { ReactElement } from "react";
import { Check, Circle, LoaderCircle } from "lucide-react";
import type { FilesCard, RecordCard, SubtaskCard, TodoCard } from "../shared/hub-api.ts";
import { plural } from "./format.ts";

const STATE: Record<SubtaskCard["state"], string> = {
  running: "running",
  done: "done",
  failed: "failed",
  ended: "stopped",
};

function Subtask({
  card: c,
  onAgent,
}: {
  card: SubtaskCard;
  onAgent(id: string): void;
}): ReactElement {
  return (
    <section
      className={`ch-rec k-subtask s-${c.state}`}
      data-record={c.id}
      aria-label={`Subtask: ${c.goal}`}
    >
      <header>
        <span className="cc-kind">Subtask</span>
        <span className="ttl">{c.goal}</span>
        <span className="st">{STATE[c.state]}</span>
        {c.agent ? (
          <button type="button" className="btn sm ghost" onClick={() => onAgent(c.agent as string)}>
            Open chat
          </button>
        ) : null}
      </header>
      {c.result ? <p className="rec-result">{c.result}</p> : null}
    </section>
  );
}

function Todo({ card: c }: { card: TodoCard }): ReactElement {
  const done = c.items.filter((x) => x.status === "completed").length;
  return (
    <section className="ch-rec k-todo" data-record={c.id} aria-label="To-do list">
      <header>
        <span className="cc-kind">To-do</span>
        <span className="ttl">
          {c.items.find((x) => x.status === "in_progress")?.text ?? "Task list"}
        </span>
        <span className="st">
          {done} of {c.items.length}
        </span>
      </header>
      <ul className="rec-todo">
        {c.items.map((x, i) => (
          <li key={i} className={x.status}>
            {x.status === "completed" ? (
              <Check aria-label="done" />
            ) : x.status === "in_progress" ? (
              <LoaderCircle aria-label="in progress" />
            ) : (
              <Circle aria-label="not started" />
            )}
            <span>{x.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The file's last two path segments: the card says where, the full path is its tooltip. */
const tail = (path: string): string => path.split(/[\\/]/).slice(-2).join("/");

function Files({ card: c }: { card: FilesCard }): ReactElement {
  const added = c.files.reduce((n, f) => n + f.added, 0);
  const removed = c.files.reduce((n, f) => n + f.removed, 0);
  return (
    <section className="ch-rec k-files" data-record={c.id} aria-label="Files changed">
      <header>
        <span className="cc-kind">Files changed</span>
        <span className="ttl">{plural(c.files.length, "file")}</span>
        <span className="st">
          +{added} −{removed}
        </span>
      </header>
      {c.files.map((f) => (
        <details key={f.path} className="rec-file">
          <summary title={f.path}>
            <span className="path">{tail(f.path)}</span>
            <span className="add">+{f.added}</span>
            <span className="del">−{f.removed}</span>
          </summary>
          <pre className="rec-diff">
            {f.diff.split("\n").map((l, i) => (
              <span key={i} className={l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : ""}>
                {l}
                {"\n"}
              </span>
            ))}
          </pre>
        </details>
      ))}
    </section>
  );
}

export function RecordCardView({
  card,
  onAgent,
}: {
  card: RecordCard;
  onAgent(id: string): void;
}): ReactElement {
  return card.kind === "subtask" ? (
    <Subtask card={card} onAgent={onAgent} />
  ) : card.kind === "todo" ? (
    <Todo card={card} />
  ) : (
    <Files card={card} />
  );
}
