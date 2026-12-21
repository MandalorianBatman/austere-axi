// The Chats view: the list of chats (GET /hub/api/chats), and the chat the URL names (`?chat=`) with the cards it
// posted, the one `?card=` names open over them. The Inbox opens a card here when a chat posted it. This is the
// screen's frame: the conversation and the ticket beside it are built on it, not here.
import { useEffect } from "react";
import type { ReactElement } from "react";
import type { CardsResponse, ChatsResponse, HubCard } from "../shared/hub-api.ts";
import { KIND_LABEL, OpenCard, markSeen, useDrafts } from "./hub-cards.tsx";
import { since } from "./format.ts";
import { get } from "./hub-http.ts";
import { useLoad } from "./hub-load.ts";
import { Empty, ViewBody, ViewHeader } from "./hub-parts.tsx";
import { Loaded } from "./hub-views.tsx";
import { go, useHub } from "./hub-store.ts";

const load = async (_a: null, signal: AbortSignal) => {
  const [chats, cards] = await Promise.all([
    get<ChatsResponse>("/hub/api/chats", signal),
    get<CardsResponse>("/hub/api/cards", signal),
  ]);
  return { chats: chats.chats, cards: cards.groups.flatMap((g) => g.cards) };
};

export function ChatsView(): ReactElement {
  const { chat, card } = useHub((s) => s.state);
  const result = useLoad(null, load);
  const every = result.loaded?.data.cards ?? [];
  const answers = useDrafts(every);
  // A card opened by its link (the Inbox's click, a pasted address) counts as seen, as one opened in place does.
  const opened = card ? every.find((c) => c.id === card && c.chat === chat) : undefined;
  useEffect(() => {
    if (opened) void markSeen(opened);
  }, [opened?.id]);
  return (
    <Loaded result={result} title="Chats">
      {(_a, data) => {
        const mine = data.cards.filter((c) => c.chat === chat);
        const chosen = data.chats.find((c) => c.id === chat);
        const open = card ? mine.find((c) => c.id === card) : undefined;
        const openIt = (c: HubCard) => {
          go(null, { chat, card: c.id }, false);
        };
        return (
          <>
            <ViewHeader
              title="Chats"
              summary={
                chosen
                  ? chosen.title
                  : `${data.chats.length} ${data.chats.length === 1 ? "chat" : "chats"}`
              }
            />
            <ViewBody>
              <div className="chats-body">
                <nav className="chats-list" aria-label="Chats">
                  {data.chats.length ? (
                    <ul>
                      {data.chats.map((c) => (
                        <li key={c.id}>
                          <a
                            href={`/?view=chats&chat=${encodeURIComponent(c.id)}`}
                            data-chat={c.id}
                            aria-current={c.id === chat ? "true" : undefined}
                            onClick={(e) => go(e, { chat: c.id })}
                          >
                            <span
                              className={`tdot ${c.status === "ended" ? "offline" : c.status}`}
                              aria-hidden="true"
                            />
                            <span className="chat-title">{c.title}</span>
                            <span className="chat-meta">
                              {c.status} · {since(c.updated_at)}
                              {c.waiting ? ` · ${c.waiting} waiting` : ""}
                            </span>
                          </a>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <Empty>
                      No chats yet. A Claude Code session with the austere-axi plugin shows up here.
                    </Empty>
                  )}
                </nav>
                <section className="chats-cards" aria-label="Cards of the chat">
                  {!chat ? (
                    <Empty>Pick a chat to see the cards it posted.</Empty>
                  ) : !mine.length ? (
                    <Empty>This chat has posted no card.</Empty>
                  ) : (
                    <ul>
                      {mine.map((c) => (
                        <li key={c.id}>
                          <button
                            type="button"
                            data-card={c.id}
                            aria-current={open?.id === c.id ? "true" : undefined}
                            onClick={() => openIt(c)}
                          >
                            <span className="chat-kind">{KIND_LABEL[c.kind]}</span>
                            <span className="chat-title">{c.title}</span>
                            <span className="chat-meta">{c.state}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            </ViewBody>
            {open ? (
              <OpenCard
                cards={mine}
                card={open}
                answers={answers}
                onGo={openIt}
                onClose={() => {
                  go(null, { chat, card: "" }, false);
                }}
              />
            ) : null}
          </>
        );
      }}
    </Loaded>
  );
}
