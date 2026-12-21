// The Chats view's right side, the ticket: what austere-axi itself reads about a chat (its status, folder, branch,
// pull requests, subagents, model and spend) above the summary page the agent writes, which is a review page in its
// own frame, annotatable like any other. The chat's other pages are tabs beside it. A subagent has no summary page.
import { useState } from "react";
import type { ReactElement } from "react";
import type { ChatAgent, ChatDetailResponse } from "../shared/hub-api.ts";
import { PrLine } from "./pr-line.tsx";
import { arrowKeys } from "./roving.ts";
import { basename, plural } from "./format.ts";
import { STATUS_WORD, StatusDot } from "./chats-list.tsx";
import { send } from "./hub-http.ts";
import type { ChatActionResponse, HubChatInfo, HubChatSubchats } from "../shared/hub-api.ts";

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

const PLACE_WORD = {
  worktree: "A worktree of its own",
  folder: "The folder itself",
  readonly: "Read only",
} as const;

/**
 * What a hub chat was started with. Subchats can change: a process in place keeps the setting it started with, so the
 * server releases an idle one and the next words start it with the new setting.
 */
function HubFacts({ id, hub }: { id: string; hub: HubChatInfo }): ReactElement {
  const [error, setError] = useState<string | null>(null);
  const change = async (subchats: HubChatSubchats) => {
    const r = await send<ChatActionResponse>(`/hub/api/chats/${encodeURIComponent(id)}/settings`, {
      subchats,
    });
    setError(r.ok ? null : r.error);
  };
  return (
    <>
      <Fact name="Works in">{PLACE_WORD[hub.place]}</Fact>
      <Fact name="Subchats">
        <span>
          <select
            aria-label="Subchats"
            className="ch-select"
            value={hub.subchats}
            onChange={(e) => void change(e.target.value as HubChatSubchats)}
          >
            <option value="agent">Agent decides</option>
            <option value="ask">Only when I ask</option>
          </select>
          <small className="ch-hint"> applies from the next start</small>
          {error ? <span role="alert"> {error}</span> : null}
        </span>
      </Fact>
      {hub.error ? <Fact name="Last error">{hub.error}</Fact> : null}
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
  const folder = (
    <Fact name="Folder">
      <span title={chat.cwd ?? undefined}>
        {chat.cwd ? <code>{basename(chat.cwd)}</code> : "unknown"}
        {chat.worktree ? " · worktree" : ""}
      </span>
    </Fact>
  );
  // A subagent's own facts: what it is, whether it is done, whose it is and where it works. The chat's branch, pull
  // requests, model and spend are the chat's, on its ticket.
  if (agent)
    return (
      <dl className="ch-facts">
        <Fact name="Status">{agent.finished ? "Done" : "Working"}</Fact>
        <Fact name="Subagent">{`${agent.type} · read only`}</Fact>
        <Fact name="Parent">{chat.title}</Fact>
        {folder}
      </dl>
    );
  return (
    <dl className="ch-facts">
      <Fact name="Status">
        <span className="ch-status">
          <StatusDot status={chat.status} />
          {STATUS_WORD[chat.status]}
          {chat.waiting ? ` · ${chat.waiting} waiting` : ""}
        </span>
      </Fact>
      {folder}
      {chat.hub ? <HubFacts id={chat.id} hub={chat.hub} /> : null}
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

interface Tab {
  key: string;
  label: string;
  notes: number;
}

const PANEL = "ch-panel";
const tabId = (key: string) => `ch-tab-${key}`;

function PageTabs({
  tabs,
  picked,
  onPick,
}: {
  tabs: Tab[];
  picked: string;
  onPick(key: string): void;
}): ReactElement {
  return (
    <div className="ch-tabs" role="tablist" aria-label="Pages of this chat" onKeyDown={arrowKeys}>
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          id={tabId(t.key)}
          aria-controls={PANEL}
          aria-selected={t.key === picked}
          tabIndex={t.key === picked ? 0 : -1}
          onClick={() => onPick(t.key)}
        >
          {t.label}
          {t.notes ? <span className="n">{t.notes}</span> : null}
        </button>
      ))}
    </div>
  );
}

const SUMMARY = "summary";

export function Ticket({
  chat,
  agent,
}: {
  chat: ChatDetailResponse;
  agent: ChatAgent | null;
}): ReactElement {
  const [picked, setPicked] = useState(SUMMARY);
  const summary = chat.pages.find((p) => p.summary) ?? null;
  const others = chat.pages.filter((p) => !p.summary);
  // The Summary tab is always the first: a page that is not the summary never stands in for it.
  const tabs: Tab[] = [
    { key: SUMMARY, label: "Summary", notes: summary?.notes ?? 0 },
    ...others.map((p) => ({ key: p.id, label: p.title ?? p.file, notes: p.notes })),
  ];
  const current = tabs.some((t) => t.key === picked) ? picked : SUMMARY;
  const page = current === SUMMARY ? summary : (others.find((p) => p.id === current) ?? null);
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
          {others.length ? <PageTabs tabs={tabs} picked={current} onPick={setPicked} /> : null}
          <div
            className="ch-panel"
            {...(others.length
              ? { id: PANEL, role: "tabpanel", "aria-labelledby": tabId(current) }
              : {})}
          >
            {page ? (
              <>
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
                No summary yet. The agent writes it when its first turn ends, and keeps it up to
                date after turns that changed something.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
