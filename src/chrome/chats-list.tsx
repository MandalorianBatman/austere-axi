// The Chats view's left column: every chat, the most recently active first, each with the dot of its status and the
// subagents it started nested under it. New chat is drawn, marked as coming later: starting a chat from the hub needs
// hub chats, which come after the submission.
import type { ReactElement } from "react";
import { Plus } from "lucide-react";
import type { ChatStatus, ChatSummary } from "../shared/hub-api.ts";
import { plural, since } from "./format.ts";

export const STATUS_WORD: Record<ChatStatus, string> = {
  working: "Working",
  waiting: "Needs you",
  idle: "Idle",
  ended: "Ended",
};

export function StatusDot({ status }: { status: ChatStatus }): ReactElement {
  return <span className={`ch-dot s-${status}`} role="img" aria-label={STATUS_WORD[status]} />;
}

export function ChatList({
  chats,
  chatId,
  agentId,
  onPick,
}: {
  chats: ChatSummary[];
  chatId: string | null;
  agentId: string | null;
  onPick(chat: string, agent: string | null): void;
}): ReactElement {
  return (
    <nav className="ch-list" aria-label="Chats">
      <div className="ch-new">
        <button type="button" className="btn sm" disabled aria-describedby="ch-new-why">
          <Plus aria-hidden="true" /> New chat
        </button>
        <small id="ch-new-why">after the submission</small>
      </div>
      {chats.length ? (
        <ul>
          {chats.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className="ch-row"
                aria-current={c.id === chatId && !agentId ? "true" : undefined}
                onClick={() => onPick(c.id, null)}
              >
                <StatusDot status={c.status} />
                <span className="ttl">{c.title}</span>
                <span className="meta">
                  {c.waiting ? `${c.waiting} waiting · ` : ""}
                  {since(c.updated_at)}
                </span>
              </button>
              {c.subagents.length ? (
                <ul className="ch-agents" aria-label={`Subagents of ${c.title}`}>
                  {c.subagents.map((a) => (
                    <li key={a.id}>
                      <button
                        type="button"
                        className="ch-row sub"
                        aria-current={c.id === chatId && a.id === agentId ? "true" : undefined}
                        onClick={() => onPick(c.id, a.id)}
                      >
                        <span
                          className={`ch-dot s-${a.finished ? "ended" : "working"}`}
                          aria-hidden="true"
                        />
                        <span className="ttl">{a.description || a.type}</span>
                        <span className="meta">{a.finished ? "done" : "working"} · read only</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="ch-empty">
          No chats yet. A Claude Code session with the austere-axi plugin on shows here once it says
          something.
        </p>
      )}
    </nav>
  );
}

export const waitingSummary = (chats: ChatSummary[]): string => {
  const n = chats.reduce((a, c) => a + c.waiting, 0);
  return `${plural(chats.length, "chat")}${n ? ` · ${n} waiting on you` : ""}`;
};
