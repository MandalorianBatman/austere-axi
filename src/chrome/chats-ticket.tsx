// The Chats view's right side, the ticket: what austere-axi itself reads about a chat (its status, folder, branch,
// pull requests, subagents, model and spend) above the summary page the agent writes, which is a review page in its
// own frame, annotatable like any other. The chat's other pages are tabs beside it. A subagent has no summary page.
import { useState } from "react";
import type { ReactElement } from "react";
import type { ChatAgent, ChatDetailResponse, ChatPage } from "../shared/hub-api.ts";
import { PrLine } from "./pr-line.tsx";
import { basename, plural } from "./format.ts";
import { STATUS_WORD, StatusDot } from "./chats-list.tsx";

/** "38 min", "2 h 5 min". */
function span(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

function Fact({ name, children }: { name: string; children: ReactElement | string }): ReactElement {
  return (
    <>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </>
  );
}

function Facts({
  chat,
  agent,
}: {
  chat: ChatDetailResponse;
  agent: ChatAgent | null;
}): ReactElement {
  const live = chat.subagents.filter((a) => !a.finished).length;
  return (
    <dl className="ch-facts">
      <Fact name="Status">
        <span className="ch-status">
          <StatusDot status={chat.status} />
          {STATUS_WORD[chat.status]}
          {chat.waiting ? ` · ${chat.waiting} waiting` : ""}
        </span>
      </Fact>
      {agent ? (
        <Fact name="Subagent">{`${agent.type} · ${agent.finished ? "done" : "working"} · read only`}</Fact>
      ) : null}
      <Fact name="Folder">
        <span title={chat.cwd ?? undefined}>
          {chat.cwd ? <code>{basename(chat.cwd)}</code> : "unknown"}
          {chat.worktree ? " · worktree" : ""}
        </span>
      </Fact>
      <Fact name="Branch">
        {chat.branch ? (
          <span>
            <code>{chat.branch}</code>
            {chat.ahead !== null ? ` · ${chat.ahead} ahead` : ""}
          </span>
        ) : (
          "none"
        )}
      </Fact>
      <Fact name="PRs">
        {chat.prs.length ? (
          <span className="ch-prs">
            {chat.prs.map((p) => (
              <PrLine key={p.url} pr={p} />
            ))}
          </span>
        ) : (
          "none"
        )}
      </Fact>
      <Fact name="Subagents">
        {chat.subagents.length
          ? `${plural(chat.subagents.length, "subagent")}${live ? ` · ${live} working` : ""}`
          : "none"}
      </Fact>
      <Fact name="Model">{chat.model ?? "unknown"}</Fact>
      <Fact name="Spent">
        {chat.spent ? (
          <span title="Claude Code's estimate at API prices; a subscription is not billed this amount">
            ${chat.spent.usd.toFixed(2)} · {span(chat.spent.ms)}
          </span>
        ) : (
          <span title="Claude Code writes it when a session is cleared or ends">
            counted when the session ends
          </span>
        )}
      </Fact>
    </dl>
  );
}

function PageTabs({
  pages,
  id,
  onPick,
}: {
  pages: ChatPage[];
  id: string;
  onPick(id: string): void;
}): ReactElement {
  return (
    <div className="ch-tabs" role="tablist" aria-label="Pages of this chat">
      {pages.map((p) => (
        <button
          key={p.id}
          type="button"
          role="tab"
          aria-selected={p.id === id}
          onClick={() => onPick(p.id)}
        >
          {p.summary ? "Summary" : (p.title ?? p.file)}
          {p.notes ? <span className="n">{p.notes}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function Ticket({
  chat,
  agent,
}: {
  chat: ChatDetailResponse;
  agent: ChatAgent | null;
}): ReactElement {
  const [picked, setPicked] = useState<string | null>(null);
  const pages = agent ? [] : chat.pages;
  const page = pages.find((p) => p.id === picked) ?? pages[0] ?? null;
  return (
    <div className="ch-ticket">
      <h2 className="ch-h">Read by austere-axi</h2>
      <Facts chat={chat} agent={agent} />
      {agent ? (
        <p className="ch-empty">
          A subagent has no summary page: the chat that started it keeps one.
        </p>
      ) : (
        <>
          <h2 className="ch-h">Summary · the agent writes it</h2>
          {page ? (
            <>
              {pages.length > 1 ? <PageTabs pages={pages} id={page.id} onPick={setPicked} /> : null}
              <iframe
                key={page.id}
                className="ch-page"
                title={page.summary ? "Summary" : (page.title ?? page.file)}
                src={`/s/${page.id}?embed=1`}
              />
              <a className="ch-open" href={`/s/${page.id}`}>
                Open the page
              </a>
            </>
          ) : (
            <p className="ch-empty">
              No summary yet. The agent writes it when its first turn ends, and keeps it up to date
              after turns that changed something.
            </p>
          )}
        </>
      )}
    </div>
  );
}
