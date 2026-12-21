// The Chats view's left column: every chat, the most recently active first, each with the dot of its status and the
// subagents it started nested under it, and a subchat under the chat that started it. New chat opens the dialog that
// starts a chat from the hub.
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
  onNew,
}: {
  chats: ChatSummary[];
  chatId: string | null;
  agentId: string | null;
  onPick(chat: string, agent: string | null): void;
  onNew(): void;
}): ReactElement {
  // A subchat is listed under its parent while the parent is in the list; otherwise it stands alone.
  const known = new Set(chats.map((c) => c.id));
  const under = (id: string) => chats.filter((c) => c.hub?.parent === id);
  const top = chats.filter((c) => !(c.hub?.parent && known.has(c.hub.parent)));
  const row = (c: ChatSummary, sub: boolean): ReactElement => (
    <li key={c.id}>
      <button
        type="button"
        className={sub ? "ch-row sub" : "ch-row"}
        aria-current={c.id === chatId && !agentId ? "true" : undefined}
        onClick={() => onPick(c.id, null)}
      >
        <StatusDot status={c.status} />
        <span className="ttl">{c.title}</span>
        <span className="meta">
          {sub ? "subchat · " : ""}
          {c.waiting ? `${c.waiting} waiting · ` : ""}
          {since(c.updated_at)}
        </span>
      </button>
      {under(c.id).length ? (
        <ul className="ch-agents" aria-label={`Subchats of ${c.title}`}>
          {under(c.id).map((x) => row(x, true))}
        </ul>
      ) : null}
      {sub ? null : agents(c)}
    </li>
  );
  const agents = (c: ChatSummary): ReactElement | null =>
    c.subagents.length ? (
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
    ) : null;
  return (
    <nav className="ch-list" aria-label="Chats">
      <div className="ch-new">
        <button type="button" className="btn sm" onClick={onNew}>
          <Plus aria-hidden="true" /> New chat
        </button>
      </div>
      {chats.length ? (
        <ul>{top.map((c) => row(c, false))}</ul>
      ) : (
        <p className="ch-empty">
          No chats yet. Start one with New chat, or open a Claude Code session with the austere-axi
          plugin on.
        </p>
      )}
    </nav>
  );
}

export const waitingSummary = (chats: ChatSummary[]): string => {
  const n = chats.reduce((a, c) => a + c.waiting, 0);
  return `${plural(chats.length, "chat")}${n ? ` · ${n} waiting on you` : ""}`;
};
