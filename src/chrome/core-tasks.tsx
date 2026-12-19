// The Tasks view: the First mate's board grouped by project, and one task's record with its
// crewmate's lines, Steer, Stop, Run and Close.
import { useState } from "react";
import type { ReactElement } from "react";
import { core, useCore, useCoreRunning } from "./core-client.ts";
import { errorText } from "./hub-http.ts";
import { Empty, ViewHeader } from "./hub-parts.tsx";
import { go } from "./hub-store.ts";
import { fail } from "./hub-toast.ts";

interface BoardTask {
  id: string;
  key: string;
  projectId: string;
  title: string;
  status: "open" | "active" | "done" | "dropped";
  activity: string | null;
  blockedBy: string[];
}

interface Board {
  projects: { id: string; name: string }[];
  tasks: BoardTask[];
}

interface TaskDetail extends BoardTask {
  goal: string | null;
  brief: string;
  outcome: string | null;
  modelLabel: string | null;
  /** Which of the core's lifecycle moves the task allows now. */
  moves?: Partial<Record<"start-task" | "start-again" | "drop-task", { ok: boolean }>>;
  /** What dropping never-started work touches; the drop sends back what was shown. */
  dropEffects?: Record<"parts" | "waiting" | "underway", { key: string; title: string }[]>;
  events: { id?: number | string; at?: number; kind?: string; text?: string; summary?: string }[];
  activityLog: { id?: number | string; at?: number; text?: string; line?: string }[];
}

const STATUS: Record<BoardTask["status"], string> = {
  active: "Working",
  open: "Waiting",
  done: "Done",
  dropped: "Dropped",
};
const ORDER: BoardTask["status"][] = ["active", "open", "done", "dropped"];

function Record({ id, onClose }: { id: string; onClose(): void }): ReactElement {
  const { data: task, error } = useCore<TaskDetail>("inf:tasks:detail", [id]);
  const [steer, setSteer] = useState("");
  const [busy, setBusy] = useState(false);
  const [dropping, setDropping] = useState(false);
  const run = (work: () => Promise<unknown>) => {
    setBusy(true);
    work()
      .then((answer) => {
        const refused = answer as { ok?: boolean; text?: string; reason?: string } | null;
        if (refused?.ok === false)
          fail(refused.text ?? refused.reason ?? "The First mate refused.");
      })
      .catch((e: unknown) => fail(errorText(e)))
      .finally(() => setBusy(false));
  };
  if (!task) return <Empty>{error ?? "Reading the task."}</Empty>;
  const lines = [...task.activityLog].slice(-12);
  const live = task.status === "active";
  const start = task.moves?.["start-task"]?.ok
    ? "start-task"
    : task.moves?.["start-again"]?.ok
      ? "start-again"
      : null;
  const drop = task.moves?.["drop-task"]?.ok ? task.dropEffects : undefined;
  const keys = (rows: { key: string }[]) => rows.map((r) => r.key).sort();
  return (
    <section className="core-record" aria-label={`Task ${task.key}`}>
      <header>
        <h3>
          <span className="core-key">{task.key}</span> {task.title}
        </h3>
        <button type="button" className="btn sm ghost" onClick={onClose}>
          Back
        </button>
      </header>
      <p className="core-meta">
        {STATUS[task.status]}
        {task.activity ? ` · ${task.activity}` : ""}
        {task.modelLabel ? ` · ${task.modelLabel}` : ""}
      </p>
      {task.goal ? <p>{task.goal}</p> : null}
      {task.outcome ? <p>{task.outcome}</p> : null}
      {lines.length ? (
        <ul className="core-lines" aria-label="Crewmate activity">
          {lines.map((l, i) => (
            <li key={l.id ?? i}>{l.text ?? l.line}</li>
          ))}
        </ul>
      ) : null}
      <details>
        <summary>Brief and history</summary>
        <pre>{task.brief}</pre>
        <ul>
          {task.events.map((e, i) => (
            <li key={e.id ?? i}>{e.summary ?? e.text ?? e.kind}</li>
          ))}
        </ul>
      </details>
      {live ? (
        <textarea
          rows={2}
          value={steer}
          aria-label="Words for the crewmate"
          placeholder="Steer the crewmate"
          onChange={(e) => setSteer(e.target.value)}
        />
      ) : null}
      <footer>
        {live ? (
          <>
            <button
              type="button"
              className="btn sm primary"
              disabled={busy || !steer.trim()}
              onClick={() =>
                run(async () => {
                  const answer = await core("inf:task:steer", task.id, steer.trim());
                  setSteer("");
                  return answer;
                })
              }
            >
              Steer
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() => run(() => core("inf:task:interrupt", task.id))}
            >
              Stop
            </button>
          </>
        ) : null}
        {start ? (
          <button
            type="button"
            className="btn sm primary"
            disabled={busy}
            onClick={() => run(() => core("inf:task:run", task.id, start))}
          >
            Run
          </button>
        ) : null}
        {live ? (
          <button
            type="button"
            className="btn sm"
            disabled={busy}
            onClick={() => run(() => core("inf:task:close-done", task.id))}
          >
            Close
          </button>
        ) : drop && !dropping ? (
          <button type="button" className="btn sm" onClick={() => setDropping(true)}>
            Close
          </button>
        ) : null}
        {drop && dropping ? (
          <>
            <span className="core-meta">
              Drop {task.key}?
              {drop.waiting.length ? ` Waiting on it: ${keys(drop.waiting).join(", ")}.` : ""}
            </span>
            <button
              type="button"
              className="btn sm danger"
              disabled={busy}
              onClick={() =>
                run(() =>
                  core("inf:task:run", task.id, "drop-task", {
                    parts: keys(drop.parts),
                    waiting: keys(drop.waiting),
                    underway: keys(drop.underway),
                  }),
                )
              }
            >
              Drop task
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setDropping(false)}>
              Keep
            </button>
          </>
        ) : null}
      </footer>
    </section>
  );
}

export function TasksView(): ReactElement {
  const running = useCoreRunning();
  const { data, error } = useCore<Board>("inf:tasks:board");
  const [open, setOpen] = useState<string | null>(null);
  const tasks = data?.tasks ?? [];
  return (
    <>
      <ViewHeader
        title="Tasks"
        summary={data ? `${tasks.filter((t) => t.status === "active").length} working` : undefined}
      />
      <div className="core-tasks">
        {!running ? (
          <Empty>
            The First mate is off.{" "}
            <button type="button" className="btn sm" onClick={() => go(null, { view: "settings" })}>
              Open Settings
            </button>
          </Empty>
        ) : null}
        {error && !data ? <Empty>{error}</Empty> : null}
        {data && !tasks.length ? (
          <Empty>No tasks yet. Ask the First mate for something and it files them here.</Empty>
        ) : null}
        {open ? (
          <Record id={open} onClose={() => setOpen(null)} />
        ) : (
          data?.projects.map((p) => {
            const mine = tasks
              .filter((t) => t.projectId === p.id)
              .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
            if (!mine.length) return null;
            return (
              <section key={p.id} aria-label={p.name}>
                <h2>{p.name}</h2>
                <ul className="core-board">
                  {mine.map((t) => (
                    <li key={t.id}>
                      <button type="button" onClick={() => setOpen(t.id)}>
                        <span className="core-key">{t.key}</span>
                        <span className="ttl">{t.title}</span>
                        <span className="core-meta">
                          {t.blockedBy.length ? "Blocked" : STATUS[t.status]}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })
        )}
      </div>
    </>
  );
}
