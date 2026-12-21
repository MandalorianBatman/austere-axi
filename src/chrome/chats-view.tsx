// The Chats view: the chats list, the chat read from its record, and its ticket. Each Claude Code session with the
// plugin on is one chat (GET /hub/api/chats, /hub/api/chats/<id>), and New chat starts one the hub runs itself. A
// session in a terminal is read only here: you type in the terminal, and answering a card sends the answer that the chat
// reads with its next message. A hub chat has a composer, a Stop button and New subchat.
// Wide, the three sit side by side; on a phone one at a time, stepping list, chat, ticket. Where it stands is in the
// address (?chat=, ?agent=, ?pane=ticket), so the browser's Back steps back and a link opens the same place.
import { useEffect, useRef, useState } from "react";
import type { FocusEvent, ReactElement } from "react";
import { ChevronLeft, GitBranchPlus, PanelRight } from "lucide-react";
import type {
  ChatAgentResponse,
  ChatDetailResponse,
  ChatsResponse,
  HubCard,
} from "../shared/hub-api.ts";
import { useIsMobile } from "@/chrome/hooks/use-mobile";
import { draftFor, isReady } from "./card-answer.ts";
import { waitsOnYou } from "./chat-card.tsx";
import { ChatList, STATUS_WORD, StatusDot, waitingSummary } from "./chats-list.tsx";
import { Composer, LiveLine, NewChatDialog, SubchatDialog, useLive } from "./chats-new.tsx";
import { Thread } from "./chats-thread.tsx";
import type { Mode } from "./chats-thread.tsx";
import { Ticket } from "./chats-ticket.tsx";
import { get } from "./hub-http.ts";
import { markSeen, useDrafts } from "./hub-cards.tsx";
import { useLoad } from "./hub-load.ts";
import { Empty, ViewHeader } from "./hub-parts.tsx";
import { go, useHub } from "./hub-store.ts";
import { Loaded } from "./hub-views.tsx";
import { arrowKeys } from "./roving.ts";

const loadChats = (_: { tick: string }, signal: AbortSignal) =>
  get<ChatsResponse>("/hub/api/chats", signal);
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
  const askedAgent = useHub((s) => s.state.agent);
  const pane = useHub((s) => s.state.pane);
  const linkedCard = useHub((s) => s.state.card);
  const phone = useIsMobile();
  const list = useLoad({ tick }, loadChats);
  const [mode, setMode] = useState<Mode>("all");
  // A card the owner opened by hand, and how it stood: a card answered since folds again.
  const [picked, setPicked] = useState<{ id: string; state: string } | null>(null);
  // A card the owner folded by hand, and how it stood.
  const [closed, setClosed] = useState<{ id: string; state: string } | null>(null);
  // The card's link that has been opened, "" once the address names none, and how each card stood when its link first
  // opened it.
  const [links, setLinks] = useState<{ at: string; stood: Record<string, string> }>({
    at: "",
    stood: {},
  });
  // The card the owner has the keyboard in, if any.
  const [focused, setFocused] = useState<string | null>(null);
  const pane_ = useRef<HTMLDivElement>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [subOf, setSubOf] = useState<string | null>(null);
  // A chat just made is in the address before the list that holds it has been read again.
  const [madeId, setMadeId] = useState<string | null>(null);

  const chats = list.loaded?.data.chats ?? [];
  // A phone with no chat in its address is on the list. Wide, the list is never the only thing shown: the chat that
  // was most recent when the view opened goes into the address (below), so what is read stays while another chat
  // writes.
  const known = chats.some((c) => c.id === asked) || (!!asked && asked === madeId);
  const pinTo = !phone && !known ? (chats[0]?.id ?? null) : null;
  const chatId = known ? asked : pinTo;
  useEffect(() => {
    if (pinTo) go(null, { view: "chats", chat: pinTo, agent: "", pane: "" }, false);
  }, [pinTo]);
  const summary = chats.find((c) => c.id === chatId) ?? null;
  // A subagent of a chat that is gone, or never was, is no selection.
  const agentId = summary?.subagents.some((a) => a.id === askedAgent) ? askedAgent : null;
  const step: Step = phone ? (!chatId ? "list" : pane === "ticket" ? "ticket" : "chat") : "chat";

  const read = useLoad({ id: chatId, tick }, loadDetail);
  const agentLoad = useLoad({ id: chatId, agent: agentId, tick }, loadAgent);
  // What was read is for the chat asked: until the new one arrives the old one stays, with its own id.
  const detail = read.loaded?.data ?? null;
  const chat = detail && detail.id === chatId ? detail : null;
  const agentRead =
    agentId && agentLoad.loaded?.args.agent === agentId && agentLoad.loaded.args.id === chatId
      ? agentLoad.loaded.data
      : null;
  const byId = new Map((chat?.cards ?? []).map((c) => [c.id, c]));
  const answers = useDrafts(chat?.cards ?? []);

  const to = (next: { chat?: string; agent?: string; pane?: string }) =>
    go(null, { view: "chats", chat: "", card: "", agent: "", pane: "", ...next }, true);
  const pick = (id: string, agent: string | null) => {
    setPicked(null);
    setClosed(null);
    to({ chat: id, agent: agent ?? "" });
  };

  const linked = (chat?.turns ?? [])
    .flatMap((t) => t.cards ?? [])
    .flatMap((id) => byId.get(id) ?? []);
  // A card posted before the part of the record that was read is in no turn: it is drawn above the first turn, so it
  // can still be opened, answered and read as Sent.
  const inTurns = new Set(linked.map((c) => c.id));
  const left = (chat?.cards ?? []).filter((c) => !inTurns.has(c.id));
  const drawn = [...left, ...linked];
  // A card's link (the Inbox's click, a pasted address, the browser's Back) opens that card in its chat, once each time
  // the address comes to name it. Set while rendering, not in an effect: the card that would open without the link is
  // never on screen, where it would count as seen.
  const link = linkedCard && chatId === asked ? `${chatId}:${linkedCard}` : "";
  if (links.at !== link) {
    const c = link ? byId.get(linkedCard) : undefined;
    if (c) {
      const stood = links.stood[link] ?? c.state;
      setLinks({ at: link, stood: { ...links.stood, [link]: stood } });
      // Back to a card answered or put away since its link opened it leaves the card that waits open.
      if (stood === c.state || waitsOnYou(c)) {
        setClosed(null);
        setPicked({ id: c.id, state: c.state });
      }
    } else if (links.at) setLinks({ ...links, at: "" });
  }
  const stands = (m: { id: string; state: string } | null) => {
    const c = m ? byId.get(m.id) : undefined;
    return c && c.state === m?.state ? c : undefined;
  };
  const handOpen = stands(picked);
  const folded = stands(closed);
  // The card being answered stays open while the owner has the keyboard in it or an answer on it, though a newer
  // card now waits.
  // The keyboard in the card's body frame sends the page no focus event, but it is the active element there.
  const inCard = (id: string) =>
    (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-card]")?.dataset
      .card === id;
  const opening = useRef<string | null>(null);
  const held = opening.current ? byId.get(opening.current) : undefined;
  const holding =
    held && drawn.includes(held) && waitsOnYou(held)
      ? focused === held.id || inCard(held.id) || isReady(draftFor(answers.drafts, held))
      : false;
  // The card that waits opens; with none waiting, the last one, unless it was answered (it shows as Sent), put away or
  // folded.
  const last = drawn.at(-1);
  const openId =
    handOpen?.id ??
    (holding ? held?.id : undefined) ??
    drawn.findLast(waitsOnYou)?.id ??
    (last && last.state !== "sent" && last.state !== "done" && last.id !== folded?.id
      ? last.id
      : null);
  useEffect(() => {
    opening.current = openId;
  });
  const open = (c: HubCard) => {
    setClosed(null);
    setPicked({ id: c.id, state: c.state });
    void markSeen(c);
  };
  const fold = (c: HubCard) => {
    setPicked(null);
    setClosed({ id: c.id, state: c.state });
  };
  // The open card counts as seen while it is on screen: the chat's pane is shown (a phone may show the list or the
  // ticket) and it is the chat's own thread, not a subagent's.
  const onScreen = step === "chat" && !agentId;
  const seen = useRef("");
  useEffect(() => {
    const c = onScreen && openId ? byId.get(openId) : undefined;
    if (c && seen.current !== `${c.id}:${c.updated_at}`) {
      seen.current = `${c.id}:${c.updated_at}`;
      void markSeen(c);
    }
  });
  const focusIn = (e: FocusEvent<HTMLElement>) =>
    setFocused((e.target as HTMLElement).closest<HTMLElement>("[data-card]")?.dataset.card ?? null);

  const scroller = () =>
    phone ? (document.scrollingElement as HTMLElement | null) : pane_.current;
  const agent = agentRead?.agent ?? null;
  const hubOwn = summary?.hub && !agentId ? summary : null;
  const live = useLive(hubOwn?.id ?? null, hubOwn?.hub?.turn === true);
  const folders = [
    ...new Set(chats.flatMap((c) => (c.hub?.folder ? [c.hub.folder] : c.cwd ? [c.cwd] : []))),
  ];
  const made = (id: string) => {
    setNewOpen(false);
    setSubOf(null);
    setMadeId(id);
    to({ chat: id });
  };
  const who = agent ? "Subagent" : "Claude";
  // A thread is drawn only for what was asked and has been read: never the chat's turns in place of a subagent's, and
  // on a phone only while its step shows (it scrolls the page to its end, which would be the list's).
  const turns = agentId ? agentRead?.turns : chat?.turns;
  const failed = agentId ? agentLoad.error : read.error;

  return (
    <Loaded result={list} title="the chats">
      {() => (
        <div className="chats-view" data-step={step}>
          <ViewHeader title="Chats" summary={waitingSummary(chats)} />
          <div className="chats">
            <aside className="ch-side ch-left" aria-label="Chats">
              <ChatList
                chats={chats}
                chatId={chatId}
                agentId={agentId}
                onPick={pick}
                onNew={() => setNewOpen(true)}
              />
            </aside>
            <section className="ch-mid" aria-label="Chat">
              {!summary ? (
                <Empty>
                  No chat is open. Start one with New chat, or open a Claude Code session with the
                  austere-axi plugin on.
                </Empty>
              ) : (
                <>
                  <header className="ch-head">
                    <button
                      type="button"
                      className="btn sm ghost ch-back"
                      aria-label="Back to the chats"
                      onClick={() => to({})}
                    >
                      <ChevronLeft aria-hidden="true" />
                    </button>
                    <StatusDot status={summary.status} />
                    <h2 title={summary.title}>
                      {agentId ? agent?.description || agent?.type || "Subagent" : summary.title}
                    </h2>
                    <span className="ch-state">
                      {agentId ? "read only" : STATUS_WORD[summary.status]}
                    </span>
                    <span className="grow" />
                    {agentId ? null : (
                      <div
                        className="ch-switch"
                        role="radiogroup"
                        aria-label="Show"
                        onKeyDown={arrowKeys}
                      >
                        {(["all", "cards"] as const).map((m) => (
                          <button
                            key={m}
                            type="button"
                            role="radio"
                            aria-checked={mode === m}
                            tabIndex={mode === m ? 0 : -1}
                            onClick={() => setMode(m)}
                          >
                            {m === "all" ? "Everything" : "Cards only"}
                          </button>
                        ))}
                      </div>
                    )}
                    {hubOwn ? (
                      <button type="button" className="btn sm" onClick={() => setSubOf(hubOwn.id)}>
                        <GitBranchPlus aria-hidden="true" /> New subchat
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn sm ch-ticket-btn"
                      onClick={() => to({ chat: summary.id, agent: agentId ?? "", pane: "ticket" })}
                    >
                      <PanelRight aria-hidden="true" /> Ticket
                    </button>
                  </header>
                  <div
                    className="ch-scroll"
                    ref={pane_}
                    onFocus={focusIn}
                    onBlur={(e) => {
                      // Moving between the card's own controls is not leaving it.
                      const to = (e.relatedTarget as HTMLElement | null)?.closest("[data-card]");
                      setFocused(to instanceof HTMLElement ? (to.dataset.card ?? null) : null);
                    }}
                  >
                    {failed && !turns ? <Empty>{failed}</Empty> : null}
                    {turns && step === "chat" ? (
                      <Thread
                        key={`${chatId}/${agentId ?? ""}`}
                        turns={turns}
                        who={who}
                        mode={agentId ? "all" : mode}
                        cards={byId}
                        openId={agentId ? null : openId}
                        answers={answers}
                        onOpen={open}
                        onFold={fold}
                        onAgent={(a) => to({ chat: summary?.id ?? "", agent: a })}
                        working={agentId ? null : (chat?.working ?? null)}
                        left={agentId ? [] : left}
                        linked={!agentId && openId === linkedCard ? openId : null}
                        more={agentRead?.more ?? chat?.more ?? false}
                        scroller={scroller}
                        after={live && mode === "all" ? <LiveLine live={live} /> : undefined}
                      />
                    ) : failed ? null : (
                      <p className="ch-empty">Reading the chat…</p>
                    )}
                  </div>
                  {hubOwn && step === "chat" ? (
                    <Composer key={hubOwn.id} id={hubOwn.id} working={hubOwn.hub?.turn === true} />
                  ) : null}
                </>
              )}
            </section>
            <aside className="ch-side ch-right" aria-label="Ticket">
              {summary ? (
                <>
                  <button
                    type="button"
                    className="btn sm ghost ch-back"
                    onClick={() => to({ chat: summary.id, agent: agentId ?? "" })}
                  >
                    <ChevronLeft aria-hidden="true" /> Chat
                  </button>
                  {chat && (!agentId || agent) ? (
                    <Ticket chat={chat} agent={agent} />
                  ) : failed ? (
                    <Empty>{failed}</Empty>
                  ) : (
                    <p className="ch-empty">Reading the chat…</p>
                  )}
                </>
              ) : null}
            </aside>
          </div>
          <NewChatDialog
            open={newOpen}
            folders={folders}
            onClose={() => setNewOpen(false)}
            onMade={made}
          />
          <SubchatDialog parent={subOf} onClose={() => setSubOf(null)} onMade={made} />
        </div>
      )}
    </Loaded>
  );
}
