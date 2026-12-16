// The First mate view: the conversation with firstmate's first mate as one page (GET /hub/api/chat), live with the
// pulse. The owner's turns and the first mate's, its tool calls folded into one line, the cards it raised drawn whole
// (one with no body as a one-line link), each opening the focused card, a "working" line while it is busy, and the box
// to write in (POST /hub/api/chat, which goes in through firstmate's inbox). Selecting words in a turn, or clicking one
// with the Annotate tool, quotes it in the reply.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactElement } from "react";
import { ArrowDown, ArrowRight, X } from "lucide-react";
import type { CardsResponse, ChatResponse, ChatTurn, HubCard } from "../shared/hub-api.ts";
import { CardFace, markSeen, OpenCard, KIND_LABEL, standing, useDrafts } from "./hub-cards.tsx";
import { needsYou } from "./cards-order.ts";
import { plural, since } from "./format.ts";
import { get, send } from "./hub-http.ts";
import { useLoad } from "./hub-load.ts";
import { Empty, ViewHeader } from "./hub-parts.tsx";
import { reload, useHub } from "./hub-store.ts";
import { fail } from "./hub-toast.ts";
import { Loaded } from "./hub-views.tsx";
import { Markdown } from "./review-markdown.tsx";
import { useIsMobile } from "@/chrome/hooks/use-mobile";

const loadChat = (_: { tick: string }, signal: AbortSignal) =>
  get<ChatResponse>("/hub/api/chat", signal);
const loadCards = (_: object, signal: AbortSignal) => get<CardsResponse>("/hub/api/cards", signal);

/** How near the end (px) still counts as reading the end: new turns then scroll into view. */
const NEAR_END = 80;
/** The longest quote a reply carries. */
const QUOTE_MAX = 600;

const time = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function day(at: number): string {
  const d = new Date(at);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
}

/** "7 tool calls · Bash ×4, Read ×3". */
function toolSummary(tools: string[]): string {
  const counts = new Map<string, number>();
  for (const t of tools) {
    const name = t.split(":")[0];
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return `${plural(tools.length, "tool call")} · ${[...counts].map(([n, c]) => (c > 1 ? `${n} ×${c}` : n)).join(", ")}`;
}

/** The reply's words with the quote above them, as a markdown quote. */
export function quoted(quote: string | null, text: string): string {
  if (!quote) return text;
  const q = quote.length > QUOTE_MAX ? `${quote.slice(0, QUOTE_MAX - 1)}…` : quote;
  return `${q
    .split("\n")
    .map((l) => `> ${l}`.trimEnd())
    .join("\n")}\n\n${text}`;
}

/** The scroller the view sits in: the content pane on a wide screen, the document on a phone. */
function scroller(phone: boolean): HTMLElement | null {
  return phone
    ? (document.scrollingElement as HTMLElement | null)
    : document.getElementById("content");
}

function CardLink({ card, onOpen }: { card: HubCard; onOpen(c: HubCard): void }): ReactElement {
  const state =
    card.state === "done"
      ? "done"
      : card.state === "sent"
        ? "sent"
        : card.kind === "note"
          ? "note"
          : "waits on you";
  return (
    <button
      type="button"
      className={`chat-card k-${card.kind}${card.state === "done" ? " idle" : ""}`}
      onClick={() => onOpen(card)}
    >
      <span className="cc-kind">{KIND_LABEL[card.kind]}</span>
      {card.task_key ? <span className="cc-key">{card.task_key}</span> : null}
      <span className="ttl">{card.title}</span>
      <span className="st">{state}</span>
      <ArrowRight className="go" aria-hidden="true" />
    </button>
  );
}

type OnResize = (card: HTMLElement, grew: number) => void;

/**
 * A raised card that has a body, drawn whole as the grid draws it; its frame loads once scrolled into view.
 * `onResize`: it took its place (`grew` 0) or changed height by `grew` px.
 */
function DrawnCard({
  card: c,
  onOpen,
  onResize,
}: {
  card: HubCard;
  onOpen(c: HubCard): void;
  onResize: OnResize;
}): ReactElement {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let height: number | null = null;
    const ro = new ResizeObserver(() => {
      const grew = height === null ? 0 : el.offsetHeight - height;
      height = el.offsetHeight;
      onResize(el, grew);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [onResize]);
  const words = standing(c);
  return (
    <article
      ref={ref}
      className={`cc chat-drawn k-${c.kind}${needsYou(c) ? " needs" : c.state === "done" ? " idle" : ""}`}
      data-card={c.id}
    >
      <CardFace card={c} whenSeen onOpen={onOpen} />
      {words ? (
        <div className="cc-foot">
          <span className="cc-state">{words}</span>
        </div>
      ) : null}
    </article>
  );
}

function Turn({
  turn: t,
  cards,
  onOpen,
  onResize,
}: {
  turn: ChatTurn;
  cards: Map<string, HubCard>;
  onOpen(c: HubCard): void;
  onResize: OnResize;
}): ReactElement {
  return (
    <article className={`chat-turn ${t.who === "you" ? "you" : "mate"}`} data-turn={t.id}>
      <div className="g">
        <b>{t.who === "you" ? "you" : "first mate"}</b>
        <time dateTime={new Date(t.at).toISOString()}>{time(t.at)}</time>
        {t.via === "hub" && t.taken_at !== undefined ? (
          <span className="chat-taken">
            {t.taken_at ? "taken" : t.unwoken ? "saved, not woken yet" : "sent"}
          </span>
        ) : null}
      </div>
      <div className="t">
        {t.text ? (
          <div className="chat-text">
            {t.who === "you" ? <p className="plain">{t.text}</p> : <Markdown source={t.text} />}
          </div>
        ) : null}
        {t.tools?.length ? (
          <details className="chat-tools">
            <summary>{toolSummary(t.tools)}</summary>
            <ul>
              {t.tools.map((x, i) => (
                <li key={i}>{x}</li>
              ))}
            </ul>
          </details>
        ) : null}
        {(t.cards ?? []).map((id) => {
          const c = cards.get(id);
          if (!c) return null;
          return c.body_default ? (
            <CardLink key={id} card={c} onOpen={onOpen} />
          ) : (
            <DrawnCard key={id} card={c} onOpen={onOpen} onResize={onResize} />
          );
        })}
      </div>
    </article>
  );
}

export function ChatView(): ReactElement {
  // Read again as the conversation grows (the pulse's `chat`), and with the pulse for what the hub writes.
  const chatTick = useHub((s) => s.chatTick);
  const result = useLoad({ tick: chatTick }, loadChat);
  const cardsResult = useLoad({}, loadCards);
  const phone = useIsMobile();
  const all = cardsResult.loaded?.data.groups.flatMap((g) => g.cards) ?? [];
  const answers = useDrafts(all);
  const [open, setOpen] = useState<HubCard | null>(null);
  const [text, setText] = useState("");
  const [quote, setQuote] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [annotating, setAnnotating] = useState(false);
  // Where the owner selected words in a turn: the button that quotes them sits there.
  const [picked, setPicked] = useState<{ text: string; x: number; y: number } | null>(null);
  const [unseen, setUnseen] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const seenTurns = useRef<number | null>(null);
  // The view's height when it was last measured, and whether the next turns are followed whatever the scroll (a send).
  const height = useRef(0);
  const follow = useRef(false);
  // Whether the owner is reading the end, and where they were at the last scroll.
  const atEnd = useRef(true);
  const lastTop = useRef(0);
  const id = useRef<string | null>(null);

  const chat = result.loaded?.data ?? null;
  const turns = chat?.turns ?? [];
  const byId = new Map(all.map((c) => [c.id, c]));
  // The pager walks the cards of the conversation, in its order.
  const linked = turns.flatMap((t) => t.cards ?? []).flatMap((x) => byId.get(x) ?? []);
  const openCard = open ? (byId.get(open.id) ?? open) : null;

  const toEnd = () => {
    const el = scroller(phone);
    if (el) {
      el.scrollTop = el.scrollHeight;
      lastTop.current = el.scrollTop;
    }
    atEnd.current = true;
    setUnseen(0);
  };
  // A frame takes its height only once on screen (an off-screen sandboxed one runs its scripts, but no layout
  // callbacks to measure itself), so a card grows after the view has scrolled to it. An owner reading the end stays
  // there. Further up, a card whose head is on screen grows downwards, and what is below a card that starts above the
  // view stays where it is: the browser's scroll anchoring does that only for a card above the turn it anchored on, not
  // inside it, so the view does it where the browser has not moved.
  const onCardResize = useCallback<OnResize>(
    (card, grew) => {
      const el = scroller(phone);
      if (!el) return;
      const view = phone ? { top: 0, bottom: window.innerHeight } : el.getBoundingClientRect();
      const box = card.getBoundingClientRect();
      if (atEnd.current) {
        el.scrollTop = el.scrollHeight;
        lastTop.current = el.scrollTop;
      } else if (
        grew &&
        Math.abs(el.scrollTop - lastTop.current) < 1 &&
        box.top < view.top &&
        box.bottom - grew < view.bottom
      ) {
        el.scrollTop += grew;
        lastTop.current = el.scrollTop;
      }
      height.current = el.scrollHeight;
    },
    [phone],
  );
  // Reading the end: follow it. Scrolled up: count what came in instead ("N new").
  // Measured here, before the browser paints: where the owner was reading against the height before these turns.
  useLayoutEffect(() => {
    const el = scroller(phone);
    if (!chat || !el) return;
    const before = seenTurns.current;
    seenTurns.current = turns.length;
    const wasAtEnd = el.scrollTop + el.clientHeight >= height.current - NEAR_END;
    if (before === null || follow.current || (wasAtEnd && turns.length >= before)) {
      follow.current = false;
      toEnd();
    } else if (turns.length > before) setUnseen((n) => n + turns.length - before);
    height.current = el.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat]);
  useEffect(() => {
    const el = scroller(phone);
    const target: HTMLElement | Window | null = phone ? window : el;
    if (!el || !target) return;
    const onScroll = () => {
      height.current = el.scrollHeight;
      // Only a move up leaves the end: a card can grow before the event of an earlier scroll to the end arrives.
      if (el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END) {
        atEnd.current = true;
        setUnseen(0);
      } else if (el.scrollTop < lastTop.current) atEnd.current = false;
      lastTop.current = el.scrollTop;
    };
    target.addEventListener("scroll", onScroll, { passive: true });
    return () => target.removeEventListener("scroll", onScroll);
  }, [phone]);
  // Selecting words in a turn offers to quote them.
  useEffect(() => {
    const onUp = () =>
      requestAnimationFrame(() => {
        const sel = window.getSelection();
        const words = sel?.toString().trim() ?? "";
        const node = sel?.anchorNode;
        const inTurn =
          node && (node instanceof Element ? node : node.parentElement)?.closest(".chat-turn");
        if (!words || !inTurn || !list.current?.contains(inTurn) || !sel?.rangeCount)
          return setPicked(null);
        const r = sel.getRangeAt(0).getBoundingClientRect();
        setPicked({ text: words, x: r.left + r.width / 2, y: r.top });
      });
    // However the words were selected: the pointer, the keyboard, or a double click.
    document.addEventListener("selectionchange", onUp);
    return () => document.removeEventListener("selectionchange", onUp);
  }, []);

  // Other words are another message: a retry keeps its id only while the words and the quote stay as they were.
  useEffect(() => {
    id.current = null;
  }, [text, quote]);
  const quoteIt = (words: string) => {
    setQuote(words);
    setPicked(null);
    setAnnotating(false);
    window.getSelection()?.removeAllRanges();
    box.current?.focus();
  };
  const sendIt = async () => {
    const words = text.trim();
    if (!words || sending) return;
    setSending(true);
    // The same id on a retry of this message: firstmate takes it once.
    id.current ??= crypto.randomUUID();
    const r = await send("/hub/api/chat", { id: id.current, text: quoted(quote, words) });
    setSending(false);
    if (!r.ok) return void fail(r.error);
    id.current = null;
    setText("");
    setQuote(null);
    follow.current = true;
    reload();
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void sendIt();
    } else if (e.key === "Escape" && quote) {
      e.preventDefault();
      setQuote(null);
    }
  };
  const openIt = (c: HubCard) => {
    setOpen(c);
    void markSeen(c);
  };

  return (
    <Loaded result={result} title="the first mate's conversation">
      {(_, data) => {
        const summary = data.home
          ? data.working
            ? "working"
            : data.mate === "unknown"
              ? "one conversation · every project"
              : `${data.mate} · one conversation, every project`
          : "no firstmate home";
        let lastDay = "";
        return (
          <div className={`chat-view${annotating ? " annotating" : ""}`}>
            <ViewHeader
              title="First mate"
              summary={summary}
              filter={
                data.home ? (
                  <button
                    type="button"
                    className="btn sm"
                    aria-pressed={annotating}
                    onClick={() => setAnnotating((a) => !a)}
                  >
                    Annotate
                  </button>
                ) : null
              }
            />
            {!data.home ? (
              <Empty>
                No firstmate home is read yet. Add one with <code>austere-axi card firstmate</code>{" "}
                and the first mate&apos;s conversation shows here.
              </Empty>
            ) : (
              <div
                className="chat-col"
                ref={list}
                onClick={(e) => {
                  if (!annotating) return;
                  const t = (e.target as HTMLElement).closest<HTMLElement>(".chat-turn");
                  const words = t?.querySelector(".chat-text")?.textContent?.trim();
                  if (words) quoteIt(words);
                }}
              >
                {data.more ? <p className="chat-more">Earlier turns are not shown.</p> : null}
                {data.error && !turns.length ? <Empty>{data.error}</Empty> : null}
                {turns.map((t) => {
                  const d = day(t.at);
                  const head = d !== lastDay ? <div className="chat-day">{d}</div> : null;
                  lastDay = d;
                  return (
                    <div key={t.id}>
                      {head}
                      <Turn turn={t} cards={byId} onOpen={openIt} onResize={onCardResize} />
                    </div>
                  );
                })}
                {data.working ? (
                  <p className="chat-working" role="status">
                    working{data.working.doing ? ` · ${data.working.doing}` : ""} ·{" "}
                    {since(data.working.since)}
                  </p>
                ) : null}
              </div>
            )}
            {data.home ? (
              <div className="chat-input">
                {unseen ? (
                  <button type="button" className="chat-new" onClick={toEnd}>
                    <ArrowDown aria-hidden="true" /> {unseen} new
                  </button>
                ) : null}
                {quote ? (
                  <div className="chat-quote">
                    <blockquote>{quote}</blockquote>
                    <button
                      type="button"
                      className="btn sm ghost"
                      aria-label="Remove the quote"
                      onClick={() => setQuote(null)}
                    >
                      <X aria-hidden="true" />
                    </button>
                  </div>
                ) : null}
                <textarea
                  ref={box}
                  rows={1}
                  value={text}
                  disabled={sending}
                  placeholder="Tell your first mate"
                  aria-label="Message to the first mate"
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={onKey}
                />
                <span className="chat-hint" aria-hidden="true">
                  Enter sends · Shift+Enter new line
                </span>
              </div>
            ) : null}
            {picked ? (
              <button
                type="button"
                className="btn sm chat-pick"
                style={{ left: picked.x, top: picked.y }}
                // Before the click clears the selection.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => quoteIt(picked.text)}
              >
                Quote in reply
              </button>
            ) : null}
            {openCard ? (
              <OpenCard
                cards={linked}
                card={openCard}
                answers={answers}
                onGo={openIt}
                onClose={() => setOpen(null)}
              />
            ) : null}
          </div>
        );
      }}
    </Loaded>
  );
}
