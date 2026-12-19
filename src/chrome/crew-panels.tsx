// The Cards view's rail: the Tasks panel (the cards as tasks, with the First mate's presence and every live crewmate)
// and the Activity panel (what happened in each firstmate home, newest last). Both read what the server works out from
// firstmate's records (fleet-view.ts) and follow the ledgers and the crewmates' session files as they grow (the pulse's `fleet`).
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import type {
  ActivityLine,
  ActivityResponse,
  CrewMember,
  CrewResponse,
  HubCard,
} from "../shared/hub-api.ts";
import { needsYou } from "./cards-order.ts";
import { draftStalled } from "../shared/card-draft.ts";
import { basename, joinText, since } from "./format.ts";
import { get } from "./hub-http.ts";
import { useLoad } from "./hub-load.ts";
import { useHub } from "./hub-store.ts";
import { useIsMobile } from "@/chrome/hooks/use-mobile";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/chrome/ui/tooltip";

// The ledgers and the sessions of the First mate and the crewmates are files: the pulse says when they grow.
const loadActivity = (_: { fleet: string }, signal: AbortSignal) =>
  get<ActivityResponse>("/hub/api/activity", signal);
const loadCrew = (_: { fleet: string; chat: string }, signal: AbortSignal) =>
  get<CrewResponse>("/hub/api/crew", signal);

/** The clock, so ages move while nothing else does. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** How many of the newest done cards the panel lists. */
const DONE_ROWS = 5;
const ROWS = 20;

const STATE_WORD: Record<string, string> = {
  working: "Working",
  idle: "Idle",
  parked: "Parked",
  done: "Done",
  blocked: "Blocked",
  paused: "Paused",
  failed: "Failed",
  unknown: "Unknown",
  gone: "Gone",
};

/** A crewmate the home has not described yet (no snapshot since its start) is taken to be working. */
const stateWord = (m: CrewMember): string => STATE_WORD[m.state ?? "working"] ?? m.state!;

function stateTone(state: string | null): string {
  if (state === null || state === "working") return "working";
  return state === "failed" || state === "blocked" ? "stuck" : "idle";
}

/** A status line's lead word; "working" says nothing the state above it does not. */
const reportLead = (state: string | null): string | null =>
  state === "working" ? null : state === "needs-decision" ? "asks" : state;

const CHECKS_WORD: Record<NonNullable<NonNullable<CrewMember["pr"]>["checks"]>, string> = {
  passing: "checks passed",
  failing: "checks failing",
  running: "checks running",
  conflicts: "conflicts",
  merged: "merged",
  closed: "closed",
};

/**
 * The rail stands beside the grid from this width (cards.css), with the grid's room to its left for a summary. Below it
 * the rail is the window's full width, with no room beside a row.
 */
const RAIL_BESIDE = 1100;

const prNumber = (url: string): string => /\/pull\/(\d+)/.exec(url)?.[1] ?? "";

/** The agent as one line: the harness and the model, without repeating the harness in the model's own name. */
function agentLine(m: CrewMember): string {
  const model = m.model ?? "";
  if (m.harness && model.startsWith(`${m.harness}-`)) return model;
  return joinText([m.harness, model]);
}

function CrewSummary({
  m,
  title,
  now,
}: {
  m: CrewMember;
  title: string;
  now: number;
}): ReactElement {
  const agent = agentLine(m);
  return (
    <div className="crew-sum">
      <p className="crew-sum-head">
        <span className="tkey">{m.task}</span>
        <span className={`tdot ${stateTone(m.state)}`} aria-hidden="true" />
        <span>{stateWord(m)}</span>
      </p>
      <dl>
        <dt>Task</dt>
        <dd>{title}</dd>
        {m.project ? (
          <>
            <dt>Project</dt>
            <dd>{basename(m.project)}</dd>
          </>
        ) : null}
        {m.now ? (
          <>
            <dt>Now</dt>
            <dd>
              <span>
                {m.now.live
                  ? m.now.text
                  : [reportLead(m.report?.state ?? null), m.now.text].filter(Boolean).join(": ")}
              </span>
              <span className="age">{since(m.now.at, now)}</span>
            </dd>
          </>
        ) : null}
        {m.now?.live && m.report ? (
          <>
            <dt>Report</dt>
            <dd>
              <span>{[reportLead(m.report.state), m.report.text].filter(Boolean).join(": ")}</span>
              <span className="age">{since(m.report.at, now)}</span>
            </dd>
          </>
        ) : null}
        {m.detail ? (
          <>
            <dt>Status</dt>
            <dd>{m.detail}</dd>
          </>
        ) : null}
      </dl>
      {agent || m.pr || m.since ? (
        <dl className="crew-sum-foot">
          {agent ? (
            <div>
              <dt>Agent</dt>
              <dd>{agent}</dd>
            </div>
          ) : null}
          {m.pr ? (
            <div>
              <dt>Pull request</dt>
              <dd>
                {joinText([
                  prNumber(m.pr.url) ? `#${prNumber(m.pr.url)}` : m.pr.url,
                  m.pr.checks && CHECKS_WORD[m.pr.checks],
                ])}
              </dd>
            </div>
          ) : null}
          {m.since ? (
            <div>
              <dt>Since</dt>
              <dd>{since(m.since, now)}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
    </div>
  );
}

function CrewRow({
  m,
  card,
  now,
  onOpen,
}: {
  m: CrewMember;
  card: HubCard | undefined;
  now: number;
  onOpen(c: HubCard): void;
}): ReactElement {
  const title = m.title ?? card?.title ?? m.task;
  // Under its row on a full-width rail (above it, when the window ends first).
  const side = useIsMobile(RAIL_BESIDE) ? "bottom" : "left";
  const state = m.state === null || m.state === "working" ? null : stateWord(m).toLowerCase();
  const words = joinText([state, m.now?.text]) || "no report yet";
  return (
    <li>
      {/* Read only, so it closes as the pointer leaves the row. */}
      <Tooltip disableHoverableContent>
        <TooltipTrigger asChild>
          <button
            type="button"
            className={`trow crew k-${card?.kind ?? "note"}`}
            onClick={() => card && onOpen(card)}
          >
            <span className={`tdot ${stateTone(m.state)}`} aria-hidden="true" />
            <span className="tkey" title={m.task}>
              {m.task}
            </span>
            <span className="ttl">{title}</span>
            <span className="tline">{words}</span>
            <span className="age">{m.now ? since(m.now.at, now) : ""}</span>
          </button>
        </TooltipTrigger>
        <TooltipContent side={side} align="start" className="crew-tip">
          <CrewSummary m={m} title={title} now={now} />
        </TooltipContent>
      </Tooltip>
    </li>
  );
}

function CardRowButton({
  c,
  tone,
  onOpen,
}: {
  c: HubCard;
  tone: string;
  onOpen(c: HubCard): void;
}): ReactElement {
  return (
    <li>
      <button type="button" className={`trow k-${c.kind}`} onClick={() => onOpen(c)}>
        <span className={`tdot ${tone}`} aria-hidden="true" />
        {c.task_key ? <span className="tkey">{c.task_key}</span> : null}
        <span className="ttl">{c.title}</span>
      </button>
    </li>
  );
}

const PRESENCE = { ready: "ready", away: "away", offline: "offline" } as const;

function Presence({ crew }: { crew: CrewResponse }): ReactElement | null {
  if (crew.mate === "unknown") return null;
  // Offline, a last tool step in the session would read as work going on.
  const doing = crew.mate === "offline" ? null : crew.working?.doing;
  const words = joinText([`First mate ${PRESENCE[crew.mate]}`, doing]);
  return (
    <p className="crew-presence" title={words}>
      <span className={`tdot ${crew.mate}`} aria-hidden="true" />
      <span className="ttl">{words}</span>
    </p>
  );
}

/** The First mate's tasks, listed beside the hub's own. */
export interface CoreRows {
  waiting: CoreRow[];
  working: CoreRow[];
  done: CoreRow[];
}

interface CoreRow {
  id: string;
  key: string | null;
  title: string;
  open(): void;
}

function CoreRowButton({ r, tone }: { r: CoreRow; tone: string }): ReactElement {
  return (
    <li>
      <button type="button" className="trow" onClick={r.open}>
        <span className={`tdot ${tone}`} aria-hidden="true" />
        {r.key ? <span className="tkey">{r.key}</span> : null}
        <span className="ttl">{r.title}</span>
      </button>
    </li>
  );
}

/**
 * The cards as tasks: Waiting on you, Working and Done. Working lists every live crewmate (but those waiting on you),
 * then the other cards an agent is on. `cards` and `project` are the view's filter; while `searching`, a crewmate is
 * listed only if its card is among them.
 */
export function TasksPanel({
  firstMate,
  cards,
  searching,
  project,
  open,
  onOpen,
}: {
  firstMate: CoreRows;
  cards: HubCard[];
  searching: boolean;
  project: string;
  open: boolean;
  onOpen(c: HubCard): void;
}): ReactElement {
  const fleet = useHub((s) => s.fleetTick);
  const chat = useHub((s) => s.chatTick);
  const { loaded } = useLoad({ fleet, chat }, loadCrew);
  const now = useNow();
  const crew = loaded?.data ?? null;
  const waiting = cards.filter(needsYou);
  const byId = new Map(cards.map((c) => [c.id, c]));
  const members = (crew?.crew ?? []).filter((m) => {
    const card = m.card ? byId.get(m.card) : undefined;
    if (card) return !needsYou(card);
    return !searching && (!project || m.project === project);
  });
  const crewCards = new Set(members.map((m) => m.card));
  const rest = cards.filter((c) => !needsYou(c) && !crewCards.has(c.id));
  const others = rest.filter(
    (c) =>
      c.state === "working" || (c.state !== "done" && c.draft && !draftStalled(c.draft.at, now)),
  );
  const done = rest.filter((c) => c.state === "done");
  const working = members.length + others.length + firstMate.working.length;
  const waits = waiting.length + firstMate.waiting.length;
  return (
    <details className="cards-panel tasks" open={open}>
      <summary>
        <span className="cards-panel-label">Tasks</span>
        <span className="cards-panel-sum">
          {waits} waiting · {working} working
        </span>
      </summary>
      {crew ? <Presence crew={crew} /> : null}
      <section className="tgroup" aria-label="Waiting on you">
        <h3>
          Waiting on you <span className="n">{waits}</span>
        </h3>
        <ul>
          {waiting.slice(0, ROWS).map((c) => (
            <CardRowButton key={c.id} c={c} tone="waiting" onOpen={onOpen} />
          ))}
          {firstMate.waiting.slice(0, ROWS).map((r) => (
            <CoreRowButton key={r.id} r={r} tone="waiting" />
          ))}
        </ul>
      </section>
      <section className="tgroup" aria-label="Working">
        <h3>
          Working <span className="n">{working}</span>
        </h3>
        <TooltipProvider delayDuration={200}>
          <ul>
            {members.map((m) => (
              <CrewRow
                key={`${m.home}\0${m.task}`}
                m={m}
                card={m.card ? byId.get(m.card) : undefined}
                now={now}
                onOpen={onOpen}
              />
            ))}
            {others.slice(0, ROWS).map((c) => (
              <CardRowButton key={c.id} c={c} tone="working" onOpen={onOpen} />
            ))}
            {firstMate.working.slice(0, ROWS).map((r) => (
              <CoreRowButton key={r.id} r={r} tone="working" />
            ))}
          </ul>
        </TooltipProvider>
      </section>
      <section className="tgroup" aria-label="Done">
        <h3>
          Done <span className="n">{done.length + firstMate.done.length}</span>
        </h3>
        <ul>
          {done.slice(0, DONE_ROWS).map((c) => (
            <CardRowButton key={c.id} c={c} tone="done" onOpen={onOpen} />
          ))}
          {firstMate.done.slice(0, DONE_ROWS).map((r) => (
            <CoreRowButton key={r.id} r={r} tone="done" />
          ))}
        </ul>
      </section>
    </details>
  );
}

/** This near the end (px), the reader is following: a new line scrolls into view. */
const AT_END = 8;

function Line({
  line: l,
  card,
  now,
  onOpen,
}: {
  line: ActivityLine;
  card: HubCard | undefined;
  now: number;
  onOpen(c: HubCard): void;
}): ReactElement {
  return (
    <li className={`aline a-${l.kind}`}>
      <span className="adot" aria-hidden="true" />
      {card && l.task ? (
        <button type="button" className="tkey" title={l.task} onClick={() => onOpen(card)}>
          {l.task}
        </button>
      ) : l.task ? (
        <span className="tkey" title={l.task}>
          {l.task}
        </span>
      ) : null}
      {/* A line with no button takes focus itself, to be read whole without a pointer. */}
      <span className="words" tabIndex={card && l.task ? undefined : 0}>
        {l.text}
      </span>
      <span className="age">{since(l.at, now)}</span>
    </li>
  );
}

export function ActivityPanel({
  all,
  project,
  open,
  onOpen,
}: {
  all: HubCard[];
  project: string;
  open: boolean;
  onOpen(c: HubCard): void;
}): ReactElement {
  const fleet = useHub((s) => s.fleetTick);
  const { loaded, error } = useLoad({ fleet }, loadActivity);
  const now = useNow();
  // A message of the First mate view has no task, so no project: it shows whatever the filter.
  const lines = (loaded?.data.lines ?? []).filter(
    (l) => !project || l.task === null || l.project === project,
  );
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  // Where the list was last seen: a scroll event can arrive after the list has already shrunk under an unmoved reader,
  // and only one that went up is the reader's.
  const top = useRef(0);
  const pin = () => {
    const el = scroller.current;
    if (!el || !pinned.current) return;
    el.scrollTop = el.scrollHeight;
    top.current = el.scrollTop;
  };
  const newest = lines[lines.length - 1]?.id;
  useLayoutEffect(pin, [newest, project]);
  // Stay at the end too when the box shrinks (the Tasks panel above grew, the window shrank) or a line grows (read
  // whole under the pointer).
  const listed = lines.length > 0;
  useLayoutEffect(() => {
    if (!scroller.current) return;
    const watch = new ResizeObserver(pin);
    watch.observe(scroller.current);
    watch.observe(scroller.current.firstElementChild!);
    return () => watch.disconnect();
    // `pin` reads only refs.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [listed]);
  return (
    <details className="cards-panel activity" open={open} onToggle={pin}>
      <summary>
        <span className="cards-panel-label">Activity</span>
      </summary>
      {lines.length ? (
        <div
          className="activity-scroll"
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < AT_END;
            if (atEnd || el.scrollTop < top.current) pinned.current = atEnd;
            top.current = el.scrollTop;
          }}
        >
          <ol>
            {lines.map((l) => (
              <Line
                key={l.id}
                line={l}
                card={all.find((c) => c.id === l.card)}
                now={now}
                onOpen={onOpen}
              />
            ))}
          </ol>
        </div>
      ) : (
        <p className="cards-panel-later">
          {loaded ? "Nothing yet." : error ? "Activity could not be read." : null}
        </p>
      )}
    </details>
  );
}
