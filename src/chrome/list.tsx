// The home page: every page in one list. First the ones that need the owner, then the ones with notes no agent answered,
// then the rest by the day they last changed. Each row says which agent chat wrote the page and copies the command that
// opens that chat again.
import { Fragment, useEffect, useRef } from "react";
import type { ReactElement } from "react";
import { Copy, X } from "lucide-react";
import type { ActionResult, ShellPage } from "../shared/hub-api.ts";
import { chatName } from "../shared/chat-name.ts";
import { day, plural, since, statusText, titleOf, when } from "./format.ts";
import { HUB_IO, ViewSkeleton, focusView } from "./hub-parts.tsx";
import { openLink, send } from "./hub-http.ts";
import { listUrl, loadPages, needsYou, reload, useHub } from "./hub-store.ts";
import type { State } from "./hub-store.ts";
import { fail, say } from "./hub-toast.ts";
import { copyCommand, rowMenu } from "./page-actions.ts";
import { RowMenu } from "./page-menu.tsx";
import { openHref } from "./review-env.ts";
import { useNow } from "./review-hooks.ts";
import { Alert, AlertDescription } from "@/chrome/ui/alert";
import { Button } from "@/chrome/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/chrome/ui/select";

/** The chat that wrote the page: its name shows the chat's other pages. */
function Chat({ p, state }: { p: ShellPage; state: State }): ReactElement {
  const { chat } = p;
  if (!chat) return <span>Unknown chat</span>;
  const name = chatName(chat);
  return (
    <>
      <a
        className="row-chat"
        href={listUrl({ ...state, chat: chat.id })}
        title={`${name}\nShow the pages this chat made or last wrote`}
      >
        {name}
      </a>
      <span className="row-agent">{[chat.agent, chat.folder].filter(Boolean).join(" · ")}</span>
    </>
  );
}

function Row({ p, state }: { p: ShellPage; state: State }): ReactElement {
  const projects = useHub((s) => s.projects);
  const status = statusText(p);
  const title = titleOf(p);
  const { chat } = p;
  return (
    <li className="page-row" data-page={p.id} data-status={p.status}>
      <span className="row-status" data-tone={status.tone}>
        {status.text}
      </span>
      <a className="row-title" href={openLink(p.open_id)}>
        {title}
      </a>
      <span className="row-from">
        <Chat p={p} state={state} />
      </span>
      <span className="row-project" data-none={p.project ? undefined : ""}>
        {p.project}
      </span>
      <time
        className="row-when"
        dateTime={new Date(p.changed_at).toISOString()}
        title={`Last changed ${when(p.changed_at)}`}
      >
        {since(p.changed_at)}
      </time>
      <span className="row-reopen">
        {chat?.resume ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            aria-label={`Copy command that reopens the chat ${chatName(chat)}`}
            title="Copy the command that reopens this chat. Paste it in a terminal."
            onClick={() => void copyCommand(chat.resume!, say)}
          >
            <Copy aria-hidden="true" />
            Copy command
          </Button>
        ) : null}
      </span>
      <RowMenu name={title} items={rowMenu(p, HUB_IO, projects)} />
    </li>
  );
}

function Group({
  title,
  pages,
  state,
}: {
  title: string;
  pages: ShellPage[];
  state: State;
}): ReactElement | null {
  if (!pages.length) return null;
  const id = `g-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>
        {title} <span className="n">{pages.length}</span>
      </h2>
      <ul className="rows">
        {pages.map((p) => (
          <Row key={p.id} p={p} state={state} />
        ))}
      </ul>
    </section>
  );
}

/** Pages by the day they last changed; they come newest first. */
function byDay(pages: ShellPage[]): [string, ShellPage[]][] {
  const days = new Map<string, ShellPage[]>();
  for (const p of pages) {
    const key = day(p.changed_at);
    const of = days.get(key);
    if (of) of.push(p);
    else days.set(key, [p]);
  }
  return [...days];
}

/** The project filter: every project with a page in the list, and the pages without one. */
function ProjectFilter({ pages, state }: { pages: ShellPage[]; state: State }): ReactElement {
  const known = useHub((s) => s.projects);
  const names = new Map(
    pages.flatMap((p) => (p.project_id ? [[p.project_id, p.project ?? ""] as const] : [])),
  );
  // A link to a project none of whose pages is listed still names it.
  if (state.project && state.project !== "none" && !names.has(state.project))
    names.set(
      state.project,
      known.find((p) => p.id === state.project)?.name ?? "A project that is gone",
    );
  return (
    <Select
      value={state.project || "all"}
      onValueChange={(v) => openHref(listUrl({ ...state, project: v === "all" ? "" : v }))}
    >
      <SelectTrigger size="sm" className="max-w-56 min-w-0" aria-label="Project">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper">
        <SelectItem value="all">All projects</SelectItem>
        {[...names]
          .sort((a, b) => a[1].localeCompare(b[1]))
          .map(([id, name]) => (
            <SelectItem key={id} value={id}>
              {name}
            </SelectItem>
          ))}
        <SelectItem value="none">No project</SelectItem>
      </SelectContent>
    </Select>
  );
}

/** Pages whose file is gone, and the one press that puts them all away. */
function Missing({ count }: { count: number }): ReactElement {
  const archive = async (): Promise<void> => {
    const r = await send<ActionResult>("/hub/api/archive-missing");
    if (!r.ok) return void fail(`Could not archive them. ${r.error}`);
    say(r.data.message);
    reload();
  };
  return (
    <p className="list-foot">
      {`${plural(count, "page")} here ${count === 1 ? "has a file that is" : "have files that are"} gone. `}
      <Button type="button" size="xs" variant="outline" onClick={() => void archive()}>
        {count === 1 ? "Archive it" : "Archive them"}
      </Button>
    </p>
  );
}

export function PageList(): ReactElement {
  const state = useHub((s) => s.state);
  const open = useHub((s) => s.pages);
  const archived = useHub((s) => s.archived);
  const status = useHub((s) => s.status);
  const missing = useHub((s) => s.missing);
  // "Today" is yesterday after midnight, though nothing else changed.
  useNow(60_000);
  const all = state.archived ? archived : open;
  const pages = (all ?? []).filter(
    (p) =>
      (!state.project || (p.project_id ?? "none") === state.project) &&
      (!state.chat || p.chat?.id === state.chat || p.made_by?.id === state.chat),
  );

  // A row archived or moved out of the list takes the focus it had with it: the list takes it.
  const focused = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const was = focused.current;
    if (was && !was.isConnected && document.activeElement === document.body) focusView();
  }, [all]);

  const loading = all === null || (status === "loading" && !all.length);
  const of = (all ?? []).flatMap((p) => [p.chat, p.made_by]).find((c) => c && c.id === state.chat);
  const chat = of ? chatName(of) : "one chat";
  return (
    <div className="list" onFocusCapture={(e) => (focused.current = e.target)}>
      <div className="list-head">
        <h1>{state.archived ? "Archived pages" : "Pages"}</h1>
        <ProjectFilter pages={all ?? []} state={state} />
        {state.chat ? (
          <a className="chip" href={listUrl({ ...state, chat: "" })}>
            <span className="truncate">{`Chat: ${chat}`}</span>
            <X aria-hidden="true" />
            <span className="sr-only">Show every chat</span>
          </a>
        ) : null}
        <a className="list-view" href={listUrl({ ...state, archived: !state.archived })}>
          {state.archived ? "Back to open pages" : "Archived"}
        </a>
      </div>
      {status === "error" ? (
        <Alert variant="destructive">
          <AlertDescription>
            <p>Could not reach austere-axi. Check that it is still running.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void loadPages()}>
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {loading ? (
        status === "error" ? null : (
          <ViewSkeleton />
        )
      ) : state.archived ? (
        <Group title="Archived" pages={pages} state={state} />
      ) : (
        <>
          <Group title="Needs you" pages={pages.filter(needsYou)} state={state} />
          <Group
            title="Waiting for an agent"
            pages={pages.filter((p) => p.status === "notes")}
            state={state}
          />
          {byDay(pages.filter((p) => p.status === "quiet")).map(([title, of]) => (
            <Fragment key={title}>
              <Group title={title} pages={of} state={state} />
            </Fragment>
          ))}
        </>
      )}
      {!loading && status !== "error" && !pages.length ? (
        <p className="empty">
          {state.project || state.chat ? (
            <>
              {"No page matches. "}
              <a href={listUrl({ archived: state.archived })}>Show all</a>
            </>
          ) : state.archived ? (
            "Nothing is archived."
          ) : (
            "No pages yet. Ask your agent for a plan or a comparison as a page, and it shows up here."
          )}
        </p>
      ) : null}
      {missing && !loading && !state.archived && !state.project && !state.chat ? (
        <Missing count={missing} />
      ) : null}
    </div>
  );
}
