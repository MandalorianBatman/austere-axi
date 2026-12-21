// The Chats view: the chats list, the chat read from its record, and its ticket. Each Claude Code session with the
// plugin on is one chat (GET /hub/api/chats, /hub/api/chats/<id>). The view only reads: there is no composer, you type
// in the terminal, and answering a card here sends the answer that the chat reads with its next message.
// Wide, the three sit side by side; on a phone one at a time, stepping list, chat, ticket.
import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import { ChevronLeft, PanelRight } from "lucide-react";
import type {
  CardsResponse,
  ChatAgentResponse,
  ChatDetailResponse,
  ChatsResponse,
  HubCard,
} from "../shared/hub-api.ts";
import { useIsMobile } from "@/chrome/hooks/use-mobile";
import { waitsOnYou } from "./chat-card.tsx";
import { ChatList, waitingSummary } from "./chats-list.tsx";
import { Thread } from "./chats-thread.tsx";
import type { Mode } from "./chats-thread.tsx";
import { Ticket } from "./chats-ticket.tsx";
import { get } from "./hub-http.ts";
import { markSeen, useDrafts } from "./hub-cards.tsx";
import { useLoad } from "./hub-load.ts";
import { Empty, ViewHeader } from "./hub-parts.tsx";
import { go, useHub } from "./hub-store.ts";
import { Loaded } from "./hub-views.tsx";
import { STATUS_WORD, StatusDot } from "./chats-list.tsx";

const loadChats = (_: { tick: string }, signal: AbortSignal) =>
  get<ChatsResponse>("/hub/api/chats", signal);
const loadCards = (_: object, signal: AbortSignal) => get<CardsResponse>("/hub/api/cards", signal);
const loadDetail = (a: { id: string | null; tick: string }, signal: AbortSignal) =>
  a.id
    ? get<ChatDetailResponse>(`/hub/api/chats/${encodeURIComponent(a.id)}`, signal)
    : Promise.resolve(null);
const loadAgent = (
  a: { id: string | null; agent: string | null; tick: string },
  signal: AbortSignal,
) =>
  a.id && a.agent
    ? get<ChatAgentResponse>(
        `/hub/api/chats/${encodeURIComponent(a.id)}?agent=${encodeURIComponent(a.agent)}`,
        signal,
      )
    : Promise.resolve(null);

type Step = "list" | "chat" | "ticket";

export function ChatsView(): ReactElement {
  const tick = useHub((s) => s.chatsTick);
  const asked = useHub((s) => s.state.chat);
  const phone = useIsMobile();
  const list = useLoad({ tick }, loadChats);
  const cardsRead = useLoad({}, loadCards);
  const [pickedAgent, setAgentId] = useState<string | null>(null);
  const [step, setStep] = useState<Step>("list");
  const [mode, setMode] = useState<Mode>("all");
  // A card the owner opened by hand, and how it stood: a card answered since folds again.
  const [picked, setPicked] = useState<{ id: string; state: string } | null>(null);
  const pane = useRef<HTMLDivElement>(null);

  const chats = list.loaded?.data.chats ?? [];
  const chatId = chats.find((c) => c.id === asked)?.id ?? chats[0]?.id ?? null;
  const summary = chats.find((c) => c.id === chatId) ?? null;
  // A subagent of a chat that is gone, or never was, is no selection.
  const agentId = summary?.subagents.some((a) => a.id === pickedAgent) ? pickedAgent : null;

  const read = useLoad({ id: chatId, tick }, loadDetail);
  const agentLoad = useLoad({ id: chatId, agent: agentId, tick }, loadAgent);
  const all = cardsRead.loaded?.data.groups.flatMap((g) => g.cards) ?? [];
  const answers = useDrafts(all);
  const byId = new Map(all.map((c) => [c.id, c]));

  // What was read is for the chat asked: until the new one arrives the old one stays, with its own id.
  const detail = read.loaded?.data ?? null;
  const chat = detail && detail.id === chatId ? detail : null;
  const agentRead =
    agentId && agentLoad.loaded?.args.agent === agentId ? agentLoad.loaded.data : null;
  const pick = (id: string, agent: string | null) => {
    setAgentId(agent);
    setPicked(null);
    go(null, { view: "chats", chat: id }, true);
    setStep("chat");
  };

  const linked = (chat?.turns ?? [])
    .flatMap((t) => t.cards ?? [])
    .flatMap((id) => byId.get(id) ?? []);
  const pickedCard = picked ? byId.get(picked.id) : undefined;
  const handOpen = pickedCard && pickedCard.state === picked?.state ? pickedCard : undefined;
  // The card that waits opens; with none waiting, the last one, unless it was answered (it shows as Sent).
  const last = linked.at(-1);
  const openId =
    handOpen?.id ??
    linked.findLast(waitsOnYou)?.id ??
    (last && last.state !== "sent" ? last.id : null);
  const open = (c: HubCard) => {
    setPicked({ id: c.id, state: c.state });
    void markSeen(c);
  };
  // The card on screen counts as seen, as in the focused card.
  const seen = useRef("");
  useEffect(() => {
    const c = openId ? byId.get(openId) : undefined;
    if (c && seen.current !== `${c.id}:${c.updated_at}`) {
      seen.current = `${c.id}:${c.updated_at}`;
      void markSeen(c);
    }
  });

  const scroller = () => (phone ? (document.scrollingElement as HTMLElement | null) : pane.current);
  const turns = agentRead?.turns ?? chat?.turns ?? [];
  const agent = agentRead?.agent ?? null;
  const who = agent ? "Subagent" : "Claude";

  return (
    <Loaded result={list} title="the chats">
      {() => (
        <div className="chats-view" data-step={step}>
          <ViewHeader title="Chats" summary={waitingSummary(chats)} />
          <div className="chats">
            <aside className="ch-side ch-left" aria-label="Chats">
              <ChatList chats={chats} chatId={chatId} agentId={agentId} onPick={pick} />
            </aside>
            <section className="ch-mid" aria-label="Chat">
              {!summary ? (
                <Empty>
                  No chat is open. A Claude Code session with the austere-axi plugin on shows here
                  once it says something.
                </Empty>
              ) : (
                <>
                  <header className="ch-head">
                    <button
                      type="button"
                      className="btn sm ghost ch-back"
                      aria-label="Back to the chats"
                      onClick={() => setStep("list")}
                    >
                      <ChevronLeft aria-hidden="true" />
                    </button>
                    <StatusDot status={summary.status} />
                    <h2 title={summary.title}>
                      {agent ? agent.description || agent.type : summary.title}
                    </h2>
                    <span className="ch-state">
                      {agent ? "read only" : STATUS_WORD[summary.status]}
                    </span>
                    <span className="grow" />
                    {agent ? null : (
                      <div className="ch-switch" role="radiogroup" aria-label="Show">
                        {(["all", "cards"] as const).map((m) => (
                          <button
                            key={m}
                            type="button"
                            role="radio"
                            aria-checked={mode === m}
                            onClick={() => setMode(m)}
                          >
                            {m === "all" ? "Everything" : "Cards only"}
                          </button>
                        ))}
                      </div>
                    )}
                    <button
                      type="button"
                      className="btn sm ch-ticket-btn"
                      onClick={() => setStep("ticket")}
                    >
                      <PanelRight aria-hidden="true" /> Ticket
                    </button>
                  </header>
                  <div className="ch-scroll" ref={pane}>
                    {read.error && !detail ? <Empty>{read.error}</Empty> : null}
                    <Thread
                      turns={turns}
                      who={who}
                      mode={agent ? "all" : mode}
                      cards={byId}
                      openId={openId}
                      answers={answers}
                      onOpen={open}
                      onFold={() => setPicked(null)}
                      working={agent ? null : (chat?.working ?? null)}
                      more={agentRead?.more ?? chat?.more ?? false}
                      scroller={scroller}
                    />
                  </div>
                </>
              )}
            </section>
            <aside className="ch-side ch-right" aria-label="Ticket">
              {summary ? (
                <>
                  <button
                    type="button"
                    className="btn sm ghost ch-back"
                    onClick={() => setStep("chat")}
                  >
                    <ChevronLeft aria-hidden="true" /> Chat
                  </button>
                  {chat ? (
                    <Ticket chat={chat} agent={agent} />
                  ) : (
                    <p className="ch-empty">Reading the chat…</p>
                  )}
                </>
              ) : null}
            </aside>
          </div>
        </div>
      )}
    </Loaded>
  );
}
