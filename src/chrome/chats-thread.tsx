// The Chats view's middle: a chat read from Claude Code's own record. The agent's replies are markdown with its
// thinking and tool calls folded; the cards it posted sit where it posted them, the one that waits open and answerable,
// the rest one line. Everything shows all of it, Cards only just the cards. A subagent's chat is read only.
import { useLayoutEffect, useRef } from "react";
import type { ReactElement, ReactNode } from "react";
import type { ChatTurn, HubCard } from "../shared/hub-api.ts";
import { plural, since } from "./format.ts";
import { FoldedCard, OpenInlineCard, waitsOnYou } from "./chat-card.tsx";
import type { useDrafts } from "./hub-cards.tsx";
import { RecordCardView } from "./chat-records.tsx";
import { Markdown } from "./review-markdown.tsx";

export type Mode = "all" | "cards";

const time = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** "7 tool calls · Bash ×4, Read ×3". */
function toolSummary(tools: string[]): string {
  const counts = new Map<string, number>();
  for (const t of tools) {
    const name = t.split(":")[0];
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return `${plural(tools.length, "tool call")} · ${[...counts].map(([n, c]) => (c > 1 ? `${n} ×${c}` : n)).join(", ")}`;
}

function Words({ turn: t, who }: { turn: ChatTurn; who: string }): ReactElement | null {
  if (t.who === "note")
    return (
      <div className="ch-note">
        <details>
          <summary>{t.text || "Updated the summary"}</summary>
          {t.detail ? <p>{t.detail}</p> : null}
        </details>
      </div>
    );
  if (!t.text && !t.tools?.length && !t.thinking) return null;
  return (
    <div className={`ch-turn ${t.who === "you" ? "you" : "mate"}`} data-turn={t.id}>
      <div className="g">
        <b>{t.who === "you" ? "You" : who}</b>
        <time dateTime={new Date(t.at).toISOString()}>{time(t.at)}</time>
      </div>
      <div className="t">
        {t.text ? (
          <div className="ch-text">
            {t.who === "you" ? <p className="plain">{t.text}</p> : <Markdown source={t.text} />}
          </div>
        ) : null}
        {t.thinking ? (
          <details className="ch-fold">
            <summary>Thinking</summary>
            <p>{t.thinking}</p>
          </details>
        ) : null}
        {t.tools?.length ? (
          <details className="ch-fold">
            <summary>{toolSummary(t.tools)}</summary>
            <ul>
              {t.tools.map((x, i) => (
                <li key={i}>{x}</li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
    </div>
  );
}

/** Whether what scrolls stands at its end, near enough to follow what arrives. */
const nearEnd = (el: HTMLElement): boolean =>
  el.scrollHeight - el.scrollTop - el.clientHeight < 120;

export function Thread({
  turns,
  who,
  mode,
  cards,
  openId,
  answers,
  onOpen,
  onFold,
  onAgent,
  working,
  left,
  linked,
  more,
  scroller,
  after,
}: {
  turns: ChatTurn[];
  who: string;
  mode: Mode;
  /** The chat's cards by id (a subagent's turns name none). */
  cards: Map<string, HubCard>;
  openId: string | null;
  answers: ReturnType<typeof useDrafts>;
  onOpen(c: HubCard): void;
  onFold(c: HubCard): void;
  /** Open a subagent's chat. */
  onAgent(id: string): void;
  working: { since: number; doing: string | null } | null;
  /** The chat's cards posted before the part of its record that was read, one line each above the first turn. */
  left: HubCard[];
  /** The open card, when a link names it (the Inbox's click): brought into view as one opened by hand. */
  linked: string | null;
  more: boolean;
  /** The element that scrolls the thread. */
  scroller(): HTMLElement | null;
  /** What the agent is doing now, drawn after the last turn so the thread follows it. */
  after?: ReactNode;
}): ReactElement {
  const root = useRef<HTMLDivElement>(null);
  // Following the end: set from the first read of a chat until the owner scrolls up, so turns arriving and a card's
  // frame growing as it draws keep the end in view; not while they read further up.
  const follow = useRef(!linked);
  const reveal = useRef<string | null>(linked);
  const shownOpen = useRef<string | null | undefined>(undefined);
  useLayoutEffect(() => {
    const tall = root.current;
    // The pane's ref is attached after this child's layout effect when both mount in one commit.
    const el = scroller() ?? tall?.closest<HTMLElement>(".ch-scroll") ?? null;
    if (!el || !tall) return;
    const onScroll = () => {
      follow.current = nearEnd(el);
    };
    const target: HTMLElement | Window = el === document.scrollingElement ? window : el;
    target.addEventListener("scroll", onScroll, { passive: true });
    const grew = new ResizeObserver(() => {
      if (follow.current) el.scrollTop = el.scrollHeight;
    });
    grew.observe(tall);
    el.scrollTop = el.scrollHeight;
    // A card a link named starts in view instead (a plain card has already called shown, before this ref was set).
    const card = linked ? tall.querySelector(`[data-card="${linked}"]`) : null;
    if (card) {
      card.scrollIntoView({ block: "nearest", behavior: "instant" });
      follow.current = nearEnd(el);
    }
    return () => {
      target.removeEventListener("scroll", onScroll);
      grew.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A card that opens is brought into view once it has taken its place, wherever in the chat it sits, when it replaces
  // one that was answered or the owner opened it by hand. One the agent merely posted does not pull a reader away from
  // further up: it is followed only by one who is at the end.
  const byHand = useRef<string | null>(linked);
  // The browser's Back can name a card again in a chat already on screen.
  const named = useRef(linked);
  if (named.current !== linked) {
    named.current = linked;
    if (linked) byHand.current = linked;
  }
  const revealed = useRef<string | null>(null);
  const bringsIn = (id: string, was: string | null | undefined): boolean => {
    const after = byHand.current === id || (!!was && cards.get(was)?.state === "sent");
    byHand.current = null;
    if (after) follow.current = false;
    return after || follow.current;
  };
  useLayoutEffect(() => {
    if (shownOpen.current && openId && shownOpen.current !== openId && revealed.current !== openId)
      reveal.current = bringsIn(openId, shownOpen.current) ? openId : null;
    shownOpen.current = openId;
    revealed.current = null;
  }, [openId]);
  const shown = (id: string) => {
    // A plain card mounts already placed, so this runs in the commit that opens it, before the effect above has
    // recorded it: it replaced the card shown until now.
    const justOpened = !!shownOpen.current && shownOpen.current !== id;
    if (justOpened) {
      revealed.current = id;
      if (!bringsIn(id, shownOpen.current)) return;
    } else if (reveal.current !== id) return;
    reveal.current = null;
    root.current
      ?.querySelector(`[data-card="${id}"]`)
      ?.scrollIntoView({ block: "nearest", behavior: "instant" });
    // A chat that fits its pane never scrolls, so nothing else would turn following back on for words that outgrow it.
    const el = scroller() ?? root.current?.closest<HTMLElement>(".ch-scroll");
    if (el) follow.current = nearEnd(el);
  };

  const cardsOf = (t: ChatTurn) => (t.cards ?? []).flatMap((id) => cards.get(id) ?? []);
  const drawCard = (c: HubCard) =>
    c.id === openId ? (
      <OpenInlineCard
        key={c.id}
        card={c}
        answers={answers}
        onShown={() => shown(c.id)}
        onFold={waitsOnYou(c) ? undefined : () => onFold(c)}
        scroller={scroller}
      />
    ) : (
      <FoldedCard
        key={c.id}
        card={c}
        onOpen={(x) => {
          byHand.current = x.id;
          onOpen(x);
        }}
      />
    );
  const visible = turns.filter((t) => mode === "all" || cardsOf(t).length || t.records?.length);
  return (
    <div className="ch-thread" ref={root}>
      {more && mode === "all" ? <p className="ch-more">Earlier turns are not shown.</p> : null}
      {left.map(drawCard)}
      {mode === "cards" && !visible.length && !left.length ? (
        <p className="ch-empty">This chat has posted no cards.</p>
      ) : null}
      {visible.map((t) => (
        <div key={t.id}>
          {mode === "all" ? <Words turn={t} who={who} /> : null}
          {t.records?.map((r) => (
            <RecordCardView key={r.id} card={r} onAgent={onAgent} />
          ))}
          {cardsOf(t).map(drawCard)}
        </div>
      ))}
      {working && mode === "all" ? (
        <p className="ch-working" role="status">
          working{working.doing ? ` · ${working.doing}` : ""} · {since(working.since)}
        </p>
      ) : null}
      {after}
    </div>
  );
}
