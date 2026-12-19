// The Cards view: every card in hub.db (GET /hub/api/cards) as a Keep-style grid, the cards that need the owner in full
// colour and the rest dimmed, under the six groups when sorted by attention. Each card's body is drawn by the runtime in
// a sandboxed frame (/hub/card/<id>, card density). The grid follows the pulse (useLoad), but never moves a card the
// owner is looking at (cards-order.ts `hold`). Beside it the Tasks and Activity panels (crew-panels.tsx).
import { CoreCardView, coreGroup, coreKind } from "./core-cards.tsx";
import type { CoreCard } from "./core-cards.tsx";
import { useCore } from "./core-client.ts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactElement } from "react";
import { ChevronDown, Check } from "lucide-react";
import type { CardAnswersResult, CardKind, CardsResponse, HubCard } from "../shared/hub-api.ts";
import {
  EMPTY_DRAFT,
  draftFor,
  isReady,
  keptDrafts,
  settleHeld,
  toAnswer,
  waitingDecision,
} from "./card-answer.ts";
import type { Draft } from "./card-answer.ts";
import { CardFocus, SendBar } from "./card-focus.tsx";
import { DraftTag, useDraftStall } from "./draft-tag.tsx";
import { draftStalled } from "../shared/card-draft.ts";
import {
  CARD_SORTS,
  KINDS,
  arrange,
  firstLine,
  hold,
  join,
  lastReply,
  moveCard,
  needsYou,
  unread,
} from "./cards-order.ts";
import { ActivityPanel, TasksPanel, type CoreRows } from "./crew-panels.tsx";
import type { CardSection, CardSort, Placed } from "./cards-order.ts";
import { plural, since } from "./format.ts";
import { get, query, send } from "./hub-http.ts";
import { useLoad } from "./hub-load.ts";
import { PrLine } from "./pr-line.tsx";
import { Empty, ViewHeader } from "./hub-parts.tsx";
import { TaskKey } from "./task-key.tsx";
import { go, reload } from "./hub-store.ts";
import { useLiveBody } from "./card-live.ts";
import { fail } from "./hub-toast.ts";
import { Loaded } from "./hub-views.tsx";
import { store, stored } from "./side-state.ts";
import { useIsMobile } from "@/chrome/hooks/use-mobile";
import { currentTheme, onTheme } from "./theme.ts";
import type { FrameMessage } from "./review-types.ts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/chrome/ui/dropdown-menu";

/** Kept per browser (localStorage): the sort, and the manual order of card ids. */
const SORT_KEY = "austere:cards:sort";
const ORDER_KEY = "austere:cards:order";
/** The answers not sent yet, by card id (this browser only). */
const DRAFTS_KEY = "austere:cards:drafts";

export const KIND_LABEL = Object.fromEntries(KINDS.map((k) => [k.id, k.label])) as Record<
  CardKind,
  string
>;

/** The grid's rows are this many px: a card spans as many as its height needs (masonry in reading order). */
const ROW = 4;
const GAP = 12;

/**
 * A card posted while the grid is on screen is drawn off to the side, unseen, and takes its place in one step once its
 * body has said how tall it is: no empty frame, no card that shrinks as its body lands, and no animation. A card that
 * never says (a frame that did not load) shows after ARRIVAL_WAIT_MS all the same. Long enough that a busy machine's
 * slow frame still lands first: a card that is shown at the placeholder's height and then resizes is the flash itself.
 */
const ARRIVAL_WAIT_MS = 4000;
/** The ids in this view's first read of the cards (none, if it had none), null until that read: a card not in it arrives. */
let known: Set<string> | null = null;

/** What a card's foot says about where it stands. */
function standing(c: HubCard): string {
  if (c.draft && c.state !== "done")
    return draftStalled(c.draft.at) ? "Stopped before it was finished" : "Still being written";
  if (c.state === "done") return "Done";
  if (c.state === "working") return "Working";
  if (c.state === "sent") return "Sent";
  if (c.stopped) return "Stopped until you answer";
  if (c.holds) return `Holding up ${plural(c.holds, "task")}`;
  return c.kind === "note" ? "" : "Waiting on you";
}

async function markDone(id: string): Promise<void> {
  const r = await send(`/hub/api/cards/${id}/done`);
  if (!r.ok) void fail(r.error);
  reload();
}

export async function markSeen(c: HubCard): Promise<void> {
  if (!unread(c)) return;
  const r = await send("/hub/api/cards/seen", { ids: [c.id] });
  if (!r.ok) void fail(r.error);
  reload();
}

function openExternal(url: unknown): void {
  let u: URL;
  try {
    u = new URL(String(url));
  } catch {
    return;
  }
  if (!/^(https?|mailto):$/.test(u.protocol) || u.origin === location.origin) return;
  window.open(u.href, "_blank", "noopener");
}

/**
 * A card's body, drawn by the runtime from /hub/card/<id> in card density; the frame takes the page's height (its
 * "size" message), up to `max` px. Read-only: no notes, no annotating. The page loads once: a new body of the card goes
 * to the frame as a "source" message, which the runtime draws in place (open folds stay open, what changed is outlined),
 * and a frame still loading gets the newest body when it says ready. It loads again only when what it loads by
 * address changed: the card's pictures. The density is the grid's, always. Its form shows the owner's sent answer
 * (`answer.form`), or the body's defaults when there is none; an answer sent while it is on screen restarts the body
 * from it in place.
 */
function CardFrame({
  card,
  max,
  eager,
  onDrawn,
}: {
  card: HubCard;
  max?: number;
  /** The frame loads now, not when it nears the screen: a card arriving is off to the side until it has. */
  eager?: boolean;
  /** The frame has said how tall its page is. */
  onDrawn?: () => void;
}): ReactElement {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(0);
  const loadKey = card.pictures ?? "";
  const post = (msg: object) =>
    ref.current?.contentWindow?.postMessage({ austere: 1, ...msg }, "*");
  const form = card.answer?.form ?? null;
  const formKey = form ? JSON.stringify(form) : "";
  const sent = useRef({ form, key: formKey });
  sent.current = { form, key: formKey };
  // The form the frame was last handed, and whether it listens yet: one posted before its first render is lost.
  const given = useRef<string | null>(null);
  const listening = useRef(false);
  const give = () => {
    given.current = sent.current.key;
    return sent.current.form;
  };
  const live = useLiveBody(
    (program) => post({ type: "source", program, state: give() }),
    card.body,
    loadKey,
    card.updated_at,
  );
  const onReady = useRef(live.ready);
  onReady.current = live.ready;
  const catchUp = () => {
    if (listening.current && given.current !== sent.current.key)
      post({ type: "form", state: give() });
  };
  useEffect(() => {
    listening.current = false;
  }, [loadKey]);
  useEffect(catchUp, [formKey]);
  const drawn = useRef(onDrawn);
  drawn.current = onDrawn;
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!ref.current || e.source !== ref.current.contentWindow) return;
      const d = e.data as FrameMessage | null | undefined;
      if (d?.austere !== 1) return;
      if (d.type === "hello") {
        // "layout": a group draws here as the focused card draws it, but a press on the grid's card opens the card.
        post({
          type: "init",
          mode: "read",
          state: give(),
          scrollY: 0,
          readOnly: true,
          pictures: "layout",
        });
      } else if (d.type === "ready") {
        listening.current = true;
        const drawn = given.current;
        onReady.current(d.served);
        // A body sent to catch up may be the one already drawn, which the frame ignores, form and all: what it
        // draws is still init's form.
        given.current = drawn;
        catchUp();
      } else if (d.type === "size" && typeof d.height === "number" && d.height > 0) {
        setHeight(Math.ceil(d.height));
        drawn.current?.();
      } else if (d.type === "open-url") openExternal(d.url);
    };
    window.addEventListener("message", onMessage);
    const off = onTheme((theme) => post({ type: "theme", theme }));
    return () => {
      window.removeEventListener("message", onMessage);
      off();
    };
  }, []);
  const clipped = max != null && height > max;
  return (
    <div className={clipped ? "cc-body clipped" : "cc-body"}>
      <iframe
        key={loadKey}
        ref={ref}
        title={card.title}
        src={`/hub/card/${card.id}#austere-density=card&austere-theme=${currentTheme()}`}
        sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
        loading={eager ? "eager" : "lazy"}
        // In the grid the card opens on a click anywhere: the body is a picture of it.
        tabIndex={max != null ? -1 : undefined}
        style={{ height: height ? Math.min(height, max ?? height) : 96 }}
      />
    </div>
  );
}

interface CardProps {
  card: HubCard;
  /** It was not in this view's first read of the cards (read once, when the card first shows). */
  unplaced?: boolean;
  manual: boolean;
  onOpen(c: HubCard): void;
  onLook(id: string, on: boolean, how: "hover" | "focus"): void;
  onMove(id: string, target: string, after: boolean): void;
  onStep(id: string, by: -1 | 1): void;
}

/** Sets a cell's span from the height of the card in it. */
function useSpan(cell: { current: HTMLLIElement | null }): void {
  useEffect(() => {
    const li = cell.current;
    const el = li?.firstElementChild;
    if (!li || !el) return;
    const ro = new ResizeObserver(() => {
      li.style.gridRowEnd = `span ${Math.ceil((el.getBoundingClientRect().height + GAP) / ROW)}`;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [cell]);
}

type CorePlaced = Placed & { card: CoreCard };

/** First mate cards already placed in this view: a sort that remounts one does not make it arrive again. */
const drawn = new Set<string>();

function CoreCell({ card, onLook }: { card: CoreCard; onLook: CardProps["onLook"] }): ReactElement {
  const cell = useRef<HTMLLIElement>(null);
  const [arriving, setArriving] = useState(() => !drawn.has(card.id));
  const place = () => {
    drawn.add(card.id);
    setArriving(false);
  };
  const placed = useRef(place);
  placed.current = place;
  useArrivalHold(cell, arriving, placed);
  useSpan(cell);
  return (
    <li ref={cell} className={arriving ? "cc-cell arriving" : "cc-cell"}>
      <CoreCardView card={card} onLook={onLook} onDrawn={place} />
    </li>
  );
}

interface BoardTask {
  id: string;
  key: string;
  projectId: string;
  title: string;
  kind: string;
  status: string;
}

/** A First mate card as the Tasks panel lists it: waiting on the owner while it offers buttons. */
function coreRows(
  cards: CorePlaced[],
  tasks: (BoardTask & { project: string | null })[],
  project: string,
): CoreRows {
  const asking = cards.filter(
    (c) => (!project || c.project === project) && c.card.actions.length > 0,
  );
  const show = (id: string) => () => {
    const card = document.querySelector(`[data-core-card="${id}"]`);
    card?.scrollIntoView({ block: "nearest" });
    card?.querySelector("textarea")?.focus();
  };
  const listed = tasks.filter(
    (t) => (!project || t.project === project) && !asking.some((c) => c.card.taskId === t.id),
  );
  const row = (t: BoardTask) => ({
    id: t.id,
    key: t.key,
    title: t.title,
    open: () => go(null, { view: "tasks" }),
  });
  return {
    waiting: asking.map((c) => ({
      id: c.id,
      key: tasks.find((t) => t.id === c.card.taskId)?.key ?? null,
      title: c.card.title,
      open: show(c.id),
    })),
    // Operations are the First mate's own chores, not work the owner follows.
    working: listed.filter((t) => t.status === "active" && t.kind !== "operation").map(row),
    done: listed.filter((t) => t.status === "done" && t.kind === "work").map(row),
  };
}

/** The First mate's cards with what the grid's filters ask of them. */
function useCoreCards(): {
  cards: CorePlaced[];
  tasks: (BoardTask & { project: string | null })[];
  error: string | null;
} {
  const list = useCore<CoreCard[]>("inf:cards:list");
  const board = useCore<{
    projects: { id: string; name: string }[];
    tasks: BoardTask[];
  }>("inf:tasks:board");
  const tasks = useMemo(
    () =>
      (board.data?.tasks ?? []).map((t) => ({
        ...t,
        project: board.data?.projects.find((p) => p.id === t.projectId)?.name ?? null,
      })),
    [board.data],
  );
  const cards = useMemo(
    () =>
      (list.data ?? []).map((card) => {
        const task = board.data?.tasks.find((t) => t.id === card.taskId);
        const text = new DOMParser().parseFromString(card.body, "text/html").body.textContent;
        return {
          card,
          id: card.id,
          group: coreGroup(card),
          kind: coreKind(card),
          project: board.data?.projects.find((p) => p.id === task?.projectId)?.name ?? null,
          words: `${card.title} ${task?.key ?? ""} ${text}`,
        };
      }),
    [list.data, board.data],
  );
  return { cards, tasks, error: list.data ? null : list.error };
}

/** Keeps an arriving card's cell off the grid until it has drawn, or has been waited on long enough. */
function useArrivalHold(
  cellRef: { current: HTMLLIElement | null },
  arriving: boolean,
  placedRef: { current: () => void },
): void {
  // Off to the side at the width of a cell, so its body is laid out as it will be.
  useLayoutEffect(() => {
    const li = cellRef.current;
    if (!arriving || !li?.parentElement) return;
    const column = getComputedStyle(li.parentElement).gridTemplateColumns.split(" ")[0];
    li.style.width = /^[\d.]+px$/.test(column) ? column : "260px";
    // Unseen, so unreachable by keys and by screen readers too.
    li.inert = true;
    // A hidden tab draws no frame, so the wait runs only while the tab is shown and starts over on each showing.
    let late: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
      clearTimeout(late);
      if (document.visibilityState === "hidden") return;
      late = setTimeout(() => placedRef.current(), ARRIVAL_WAIT_MS);
    };
    document.addEventListener("visibilitychange", wait);
    wait();
    return () => {
      li.style.width = "";
      li.inert = false;
      document.removeEventListener("visibilitychange", wait);
      clearTimeout(late);
    };
  }, [arriving, cellRef, placedRef]);
}

/** One card in the grid; its cell spans as many grid rows as the card is tall. */
function Card({
  card: c,
  unplaced,
  manual,
  onOpen,
  onLook,
  onMove,
  onStep,
}: CardProps): ReactElement {
  const cell = useRef<HTMLLIElement>(null);
  const [arrived] = useState(!!unplaced);
  const [arriving, setArriving] = useState(arrived);
  // Placed for good in this view: a sort that remounts the card in another section does not make it arrive again.
  const place = () => {
    known?.add(c.id);
    setArriving(false);
  };
  const placed = useRef(place);
  placed.current = place;
  useArrivalHold(cell, arriving, placed);
  useSpan(cell);
  useDraftStall(c);
  const needs = needsYou(c);
  const isNew = unread(c);
  const words = standing(c);
  const reply = lastReply(c);
  const onKey = (e: KeyboardEvent) => {
    // Manual order: Alt+arrows move the card one place.
    if (!manual || !e.altKey) return;
    const by =
      e.key === "ArrowLeft" || e.key === "ArrowUp"
        ? -1
        : e.key === "ArrowRight" || e.key === "ArrowDown"
          ? 1
          : 0;
    if (!by) return;
    e.preventDefault();
    onStep(c.id, by);
  };
  return (
    <li ref={cell} className={arriving ? "cc-cell arriving" : "cc-cell"}>
      <article
        // A card being written is watched, so it is not dimmed as one that waits for nothing.
        className={`cc k-${c.kind} ${needs ? "needs" : c.draft && c.state !== "done" && !draftStalled(c.draft.at) ? "writing" : "idle"}`}
        data-card={c.id}
        draggable={manual}
        onPointerEnter={() => onLook(c.id, true, "hover")}
        onPointerLeave={() => onLook(c.id, false, "hover")}
        onFocus={() => onLook(c.id, true, "focus")}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null))
            onLook(c.id, false, "focus");
        }}
        onKeyDown={onKey}
        onDragStart={(e) => {
          e.dataTransfer.setData("text/x-austere-card", c.id);
          e.dataTransfer.effectAllowed = "move";
        }}
        onDragOver={(e) => {
          if (manual && e.dataTransfer.types.includes("text/x-austere-card")) e.preventDefault();
        }}
        onDrop={(e) => {
          const from = e.dataTransfer.getData("text/x-austere-card");
          if (!from) return;
          e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          onMove(from, c.id, e.clientY > box.top + box.height / 2);
        }}
      >
        <button
          type="button"
          className="cc-open"
          aria-label={`${c.title}. ${KIND_LABEL[c.kind]}${c.project ? `, ${c.project}` : ""}${isNew ? ", new" : ""}`}
          onClick={() => onOpen(c)}
        />
        <div className="cc-head">
          <span className="cc-kind">{KIND_LABEL[c.kind]}</span>
          {c.task_key ? <TaskKey name={c.task_key} /> : null}
          {c.project ? <span className="cc-proj">{c.project}</span> : null}
          <DraftTag card={c} />
          <span className="grow" />
          {isNew ? <span className="cc-dot" title="New since you looked" /> : null}
          <time dateTime={new Date(c.updated_at).toISOString()}>{since(c.updated_at)}</time>
        </div>
        {/* The plain body says the title itself. */}
        {c.body_default ? null : <h3 className="cc-title">{c.title}</h3>}
        <CardFrame card={c} max={320} eager={arrived} onDrawn={arriving ? place : undefined} />
        {c.pr ? <PrLine pr={c.pr} /> : null}
        {reply ? (
          <p className="cc-reply">
            <b>{reply.who === "crewmate" ? "Crewmate" : "First mate"}</b> {firstLine(reply.text)}
          </p>
        ) : c.answers_next ? (
          <p className="cc-reply waiting">
            {c.answers_next === "crewmate"
              ? c.thread.findLast((m) => m.who === "you")?.taken_at
                ? "The crewmate took it"
                : "Waiting for the crewmate"
              : "Waiting for the First mate"}
          </p>
        ) : null}
        {words || c.state !== "done" ? (
          <div className="cc-foot">
            <span className="cc-state">{words}</span>
            {c.state !== "done" && !waitingDecision(c) ? (
              <button type="button" className="btn sm cc-done" onClick={() => void markDone(c.id)}>
                Done
              </button>
            ) : null}
          </div>
        ) : null}
      </article>
    </li>
  );
}

function SortMenu({ sort, onSort }: { sort: CardSort; onSort(s: CardSort): void }): ReactElement {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="filter cards-sort">
          <span className="truncate">Sort: {CARD_SORTS.find((s) => s.id === sort)?.label}</span>
          <ChevronDown aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="hub-menu" aria-label="Sort">
        {CARD_SORTS.map((s) => (
          <DropdownMenuItem
            key={s.id}
            role="menuitemradio"
            aria-checked={s.id === sort}
            className="hub-mi cards-sort-item"
            onSelect={() => onSort(s.id)}
          >
            <span className="grid">
              <span>{s.label}</span>
              <small>{s.hint}</small>
            </span>
            {s.id === sort ? <Check className="chk" aria-hidden="true" /> : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The answers not sent yet (this browser's, kept in localStorage), and sending them. `shown`: the cards on screen as last read. */
export function useDrafts(
  shown: HubCard[],
  /** Every card that can be open, `shown` or not: its answer sends. */
  every: HubCard[] = shown,
): {
  drafts: Record<string, Draft>;
  setDraft(c: HubCard, f: (d: Draft) => Draft | null): void;
  sendAnswers(ids: string[]): Promise<void>;
  readyIds: string[];
} {
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => stored(DRAFTS_KEY, {}));
  // The drafts as of the last change, ahead of a render: two frame messages in a row (a note, then Ctrl+Enter) each
  // build on the one before.
  const draftsNow = useRef(drafts);
  const putDrafts = (drafts: Record<string, Draft>) => {
    const next = keptDrafts(drafts);
    draftsNow.current = next;
    store(DRAFTS_KEY, next);
    setDrafts(next);
  };
  useEffect(() => {
    const next = settleHeld(draftsNow.current, every);
    if (next) putDrafts(next);
  }, [every]);
  /** Change a card's draft from its newest one (`null` drops it). */
  const setDraft = (c: HubCard, f: (d: Draft) => Draft | null) => {
    const next = { ...draftsNow.current };
    const d = f(draftFor(next, c));
    // Put back at the end: the drafts stay in the order last changed (keptDrafts).
    delete next[c.id];
    if (d) next[c.id] = d;
    putDrafts(next);
  };
  /** Send the drafts of `ids` in one request; each one sent leaves the drafts, a refused one stays with its reason. */
  const sendAnswers = async (ids: string[]) => {
    const sent = draftsNow.current;
    // Only drafts for the card as it is now; one for an older version stays unsent.
    const go = every
      .filter((c) => ids.includes(c.id) && isReady(draftFor(sent, c), c))
      .map((c) => ({ card: c, draft: draftFor(sent, c) }));
    if (!go.length) return;
    const r = await send<CardAnswersResult>("/hub/api/cards/answers", {
      answers: go.map(({ card, draft }) => ({
        id: card.id,
        version: draft.version,
        // The form as the body shows it goes along, so the sent card shows it again (CardAnswer.form).
        answer: { ...toAnswer(draft, card), ...(draft.state ? { form: draft.state } : {}) },
      })),
    });
    if (!r.ok) return void fail(r.error);
    const next = { ...draftsNow.current };
    for (const x of r.data.results) {
      // A draft changed while it was sending keeps the change, to send again.
      if (x.sent && next[x.id] === sent[x.id]) {
        // The sent card still shows what was picked: a required question stores no default to fall back on.
        const { state, questions } = sent[x.id];
        delete next[x.id];
        if (questions?.length && x.version)
          next[x.id] = { ...EMPTY_DRAFT, state, version: x.version };
      } else if (x.sent && next[x.id] && x.version)
        next[x.id] = { ...next[x.id], version: x.version };
      else if (!x.sent) void fail(`Not sent: ${x.error ?? "refused"}`);
    }
    putDrafts(next);
    reload();
  };
  const readyIds = shown.filter((c) => isReady(draftFor(drafts, c), c)).map((c) => c.id);
  return { drafts, setDraft, sendAnswers, readyIds };
}

/** The focused card over a view: the pager walks `cards`; answers are `answers`' drafts. */
export function OpenCard(p: {
  cards: HubCard[];
  card: HubCard;
  answers: ReturnType<typeof useDrafts>;
  onGo(c: HubCard): void;
  onClose(): void;
}): ReactElement {
  useDraftStall(p.card);
  return (
    <CardFocus
      cards={p.cards}
      card={p.card}
      kindLabel={KIND_LABEL}
      drafts={p.answers.drafts}
      setDraft={p.answers.setDraft}
      onGo={p.onGo}
      onClose={p.onClose}
      onSend={p.answers.sendAnswers}
      onDone={(id) => void markDone(id)}
      standing={standing}
      openUrl={openExternal}
    />
  );
}

// A search narrows the cards and the Tasks panel; Activity keeps every line, so it needs every task's card.
// One load answers both, so neither is ever drawn against the other's older answer.
const loadCards = async (a: { q: string }, signal: AbortSignal) => {
  const read = (q: string) => get<CardsResponse>(`/hub/api/cards${query({ q })}`, signal);
  const [shown, every] = await Promise.all([read(a.q), a.q ? read("") : null]);
  return { shown, every: every ?? shown };
};

export function CardsView(): ReactElement {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 200);
    return () => clearTimeout(t);
  }, [text]);
  const result = useLoad({ q }, loadCards);
  const [project, setProject] = useState("");
  const [kind, setKind] = useState<CardKind | "">("");
  const [sort, setSortState] = useState<CardSort>(() => {
    const s = stored<string>(SORT_KEY, "attention");
    return CARD_SORTS.some((x) => x.id === s) ? (s as CardSort) : "attention";
  });
  const [order, setOrder] = useState<string[]>(() => stored<string[]>(ORDER_KEY, []));
  const [hover, setHover] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [open, setOpen] = useState<HubCard | null>(null);
  const phone = useIsMobile();
  const core = useCoreCards();

  const data = result.loaded?.data.shown ?? null;
  const next = useMemo(
    () => (data ? arrange(data, { project, kind }, sort, order) : []),
    [data, project, kind, sort, order],
  );
  // While the owner looks at a card the grid is drawn from the cards as they were when they started looking (each
  // with its newest data), so a change that comes in moves nothing; their own sorting, filtering and moving still do.
  const looking = hover !== null || focus !== null || open !== null;
  const [before, setBefore] = useState(data);
  if (!looking && before !== data) setBefore(data);
  const base = useMemo(
    () => (before ? arrange(before, { project, kind }, sort, order) : []),
    [before, project, kind, sort, order],
  );
  const { sections, held } = looking ? hold(base, next, true) : { sections: next, held: 0 };
  // A First mate card stays put while a card is looked at, too.
  const [coreBefore, setCoreBefore] = useState(core.cards);
  if (!looking && coreBefore !== core.cards) setCoreBefore(core.cards);
  const coreNow = looking
    ? coreBefore.map((c) => core.cards.find((n) => n.id === c.id) ?? c)
    : core.cards;
  const joined = join(sections, coreNow, { project, kind, q }, sort);

  const all = data ? data.groups.flatMap((g) => g.cards) : [];
  const every = result.loaded?.data.every.groups.flatMap((g) => g.cards) ?? [];
  const answers = useDrafts(all, every);
  const loaded = !!result.loaded;
  useEffect(() => {
    if (loaded && !known) known = new Set(every.map((c) => c.id));
  });
  useEffect(
    () => () => {
      known = null;
      drawn.clear();
    },
    [],
  );
  const inProject = all.filter((c) => !project || c.project === project);
  const projects = [
    ...new Set([...all, ...core.cards].map((c) => c.project).filter((p): p is string => !!p)),
  ].sort();
  const shownIds = sections.flatMap((s) => s.cards.map((c) => c.id));
  // An open card shows its newest data.
  const openCard = open
    ? (all.find((c) => c.id === open.id) ?? every.find((c) => c.id === open.id) ?? open)
    : null;

  const setSort = (s: CardSort) => {
    setSortState(s);
    store(SORT_KEY, s);
  };
  const saveOrder = (o: string[]) => {
    setOrder(o);
    store(ORDER_KEY, o);
  };
  const look = (id: string, on: boolean, how: "hover" | "focus") => {
    const set = how === "hover" ? setHover : setFocus;
    set((cur) => (on ? id : cur === id ? null : cur));
  };
  const openIt = (c: HubCard) => {
    setOpen(c);
    void markSeen(c);
  };
  const step = (id: string, by: -1 | 1) => {
    const i = shownIds.indexOf(id);
    const target = shownIds[i + by];
    if (!target) return;
    saveOrder(moveCard(order, shownIds, id, target, by > 0));
    // The card stays focused where it lands.
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-card="${id}"] .cc-open`)?.focus(),
    );
  };

  return (
    <Loaded result={result} title="Cards">
      {() => {
        const mine = core.cards.filter((c) => !project || c.project === project);
        const needing =
          inProject.filter(needsYou).length + mine.filter((c) => c.card.actions.length).length;
        const working = inProject.filter((c) => c.state === "working").length;
        return (
          <>
            <ViewHeader
              title="Cards"
              summary={`${plural(all.length + core.cards.length, "card")} · ${needing} need you`}
              filter={
                <>
                  <span className="cards-break" aria-hidden="true" />
                  <input
                    type="search"
                    className="cards-search"
                    placeholder="Search cards"
                    aria-label="Search cards"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                  />
                  <SortMenu sort={sort} onSort={setSort} />
                </>
              }
            />
            <div className="cards-bar" role="toolbar" aria-label="Filter cards">
              <span className="cards-pill">
                {project || "All projects"}
                <span className="n" title="Need you">
                  <span className="tdot waiting" aria-hidden="true" />
                  {needing}
                  <span className="sr-only"> need you</span>
                </span>
                <span className="n" title="Working">
                  <span className="tdot working" aria-hidden="true" />
                  {working}
                  <span className="sr-only"> working</span>
                </span>
              </span>
              <button
                type="button"
                className="fchip"
                aria-pressed={!project}
                onClick={() => setProject("")}
              >
                All
              </button>
              {projects.map((p) => (
                <button
                  key={p}
                  type="button"
                  className="fchip"
                  aria-pressed={project === p}
                  onClick={() => setProject(project === p ? "" : p)}
                >
                  {p}
                </button>
              ))}
              <span className="sep" aria-hidden="true" />
              {KINDS.map((k) => (
                <button
                  key={k.id}
                  type="button"
                  className={`fchip k-${k.id}`}
                  aria-pressed={kind === k.id}
                  onClick={() => setKind(kind === k.id ? "" : k.id)}
                >
                  <i className="sw" aria-hidden="true" />
                  {k.label}
                </button>
              ))}
              {held ? (
                <span className="cards-held" role="status">
                  {held} new · they show when you look away
                </span>
              ) : null}
            </div>
            <div className="cards-body">
              <div className="cards-main">
                {core.error ? <p className="core-refusal">{core.error}</p> : null}
                {!all.length && !q && !core.cards.length ? (
                  <Empty>
                    No cards yet. Agents post them with <code>austere-axi card post</code>, and{" "}
                    <code>austere-axi card firstmate &lt;home&gt;</code> reads a firstmate home.
                  </Empty>
                ) : !joined.length ? (
                  <Empty>No card matches.</Empty>
                ) : (
                  joined.map((s) => (
                    <CardGrid
                      key={s.title ?? "all"}
                      section={s}
                      manual={sort === "manual"}
                      onOpen={openIt}
                      onLook={look}
                      onMove={(id, target, after) =>
                        saveOrder(moveCard(order, shownIds, id, target, after))
                      }
                      onStep={step}
                    />
                  ))
                )}
              </div>
              {/* On a phone the panels sit under the grid, folded. */}
              <aside className="cards-rail" aria-label="Panels" key={phone ? "phone" : "wide"}>
                <TasksPanel
                  firstMate={coreRows(coreNow, core.tasks, project)}
                  cards={inProject}
                  searching={!!q}
                  project={project}
                  open={!phone}
                  onOpen={openIt}
                />
                <ActivityPanel all={every} project={project} open={!phone} onOpen={openIt} />
              </aside>
            </div>
            {openCard ? (
              <OpenCard
                cards={sections.flatMap((s) => s.cards)}
                card={openCard}
                answers={answers}
                onGo={openIt}
                onClose={() => {
                  setOpen(null);
                  // The pointer left whatever card it was on while the focused card covered the grid.
                  setHover(null);
                }}
              />
            ) : answers.readyIds.length ? (
              <SendBar
                count={answers.readyIds.length}
                onSend={() => answers.sendAnswers(answers.readyIds)}
              />
            ) : null}
          </>
        );
      }}
    </Loaded>
  );
}

function CardGrid({
  section: s,
  ...card
}: { section: CardSection & { extra: CorePlaced[] } } & Omit<CardProps, "card">): ReactElement {
  const list = (
    <ul className="cards-grid">
      {s.extra.map((c) => (
        <CoreCell key={c.id} card={c.card} onLook={card.onLook} />
      ))}
      {s.cards.map((c) => (
        <Card key={c.id} card={c} unplaced={known !== null && !known.has(c.id)} {...card} />
      ))}
    </ul>
  );
  if (!s.title) return list;
  const id = `cg-${s.title.toLowerCase().replace(/[^a-z]+/g, "-")}`;
  return (
    <section className="cards-group" aria-labelledby={id}>
      <h2 id={id}>
        {s.title} <span className="n">{s.cards.length + s.extra.length}</span>
      </h2>
      {list}
    </section>
  );
}
