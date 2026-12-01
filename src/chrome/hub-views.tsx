// The hub's views: Inbox · Pages · Notes · Runs · Search. Each reads its own data (/hub/api) in an effect
// and draws it; the URL's filters come from the store.
import type { ReactElement, ReactNode } from "react";
import type {
  HubRunsResponse,
  InboxPage,
  InboxResponse,
  NoteRow,
  NotesResponse,
  PagesResponse,
  PagesView,
  PartHit,
  RunItem,
  SearchResponse,
  ShellPage,
} from "../shared/hub-api.ts";
import { basename, joinText, plural, titleOf, when } from "./format.ts";
import { get, openLink, query } from "./hub-http.ts";
import { useLoad } from "./hub-load.ts";
import {
  Empty,
  ListRow,
  PageRow,
  PageStatus,
  ProjectFilter,
  Section,
  ViewLink,
  ViewSkeleton,
  joined,
} from "./hub-parts.tsx";
import { Icon } from "./icon.tsx";
import { Alert, AlertDescription, AlertTitle } from "@/chrome/ui/alert";
import { Button } from "@/chrome/ui/button";
import { Label } from "@/chrome/ui/label";
import { Input } from "@/chrome/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/chrome/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/chrome/ui/tabs";
import { go, reload, useHub } from "./hub-store.ts";

/** The loaded answer, or its error; nothing while the first read is on its way. An error never replaces the h1: `title` stands in for it, and a failed refresh shows above the answer already on screen. */
/** Selector of what takes focus when the Notes filter form remounts after a changed filter. */
let refocusFilter: string | null = null;

export function Loaded<A, T>({
  result,
  title,
  children,
}: {
  result: { loaded: { args: A; data: T } | null; error: string | null };
  title: string;
  children: (args: A, data: T) => ReactNode;
}): ReactElement | null {
  const alert = result.error ? (
    <Alert variant="destructive" className="mb-4">
      <AlertTitle>Could not load {title}</AlertTitle>
      <AlertDescription>
        <p>{result.error}</p>
        <Button type="button" variant="secondary" size="sm" className="mt-2" onClick={reload}>
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  ) : null;
  if (!result.loaded)
    return result.error ? (
      <>
        <header className="view-h">
          <h1>{title}</h1>
        </header>
        {alert}
      </>
    ) : (
      <ViewSkeleton />
    );
  return (
    <>
      {alert}
      {children(result.loaded.args, result.loaded.data)}
    </>
  );
}

const NO_PAGES = (
  <>
    No pages yet. Run <code>austere-axi open &lt;file&gt;</code> and the page shows up here.
  </>
);

// ── Inbox ──

function Group({
  title,
  count,
  hint,
  cls,
  children,
}: {
  title: string;
  count: number;
  hint: string;
  cls: string;
  children: ReactNode;
}) {
  const id = `h-${title.toLowerCase().replace(/[^a-z]+/g, "-")}`;
  return (
    <section className={cls} aria-labelledby={id}>
      <div className="sec-h">
        <h2 id={id}>
          {title}
          <span className="n">{count}</span>
        </h2>
        <p className="hint">{hint}</p>
      </div>
      {children}
    </section>
  );
}

function InboxRows({ list, showProject }: { list: InboxPage[]; showProject: boolean }) {
  return (
    <ul className="rows flex flex-col overflow-hidden rounded-lg border border-[var(--line)] bg-[var(--bg-2)] [&>li+li]:border-t [&>li+li]:border-[var(--line)] max-xs:gap-2 max-xs:overflow-visible max-xs:rounded-none max-xs:border-0 max-xs:bg-transparent">
      {list.map((p) => (
        <PageRow key={p.id} p={p} showProject={showProject} notes={p.notes} card />
      ))}
    </ul>
  );
}

export function InboxView(): ReactElement {
  const project = useHub((s) => s.state.project);
  const result = useLoad({ project }, (a, signal) =>
    get<InboxResponse>(`/hub/api/inbox${query({ project: a.project })}`, signal),
  );
  return (
    <Loaded result={result} title="Inbox">
      {(a, data) => {
        const all = data.needs_you.length + data.waiting_on_agent.length + data.quiet.length;
        if (!all)
          return (
            <>
              <header className="view-h">
                <h1>Inbox</h1>
              </header>
              <ProjectFilter asked={a.project} project={data.project} />
              <Empty>{a.project ? "Nothing is open for review in this project." : NO_PAGES}</Empty>
            </>
          );
        const waiting = data.waiting_on_agent.length;
        const showProject = !a.project;
        return (
          <>
            <header className="view-h">
              <h1>Inbox</h1>
              <p className="summary">
                {joined([
                  data.needs_you.length ? (
                    <span className="need">
                      {plural(data.needs_you.length, "page needs", "pages need")} you
                    </span>
                  ) : (
                    "nothing needs you"
                  ),
                  waiting ? `${waiting} ${waiting === 1 ? "waits" : "wait"} on an agent` : null,
                  data.quiet.length ? `${data.quiet.length} quiet` : null,
                  data.held ? `${plural(data.held, "note")} held for release` : null,
                  data.failed_runs.length ? plural(data.failed_runs.length, "failed run") : null,
                ])}
              </p>
            </header>
            <ProjectFilter asked={a.project} project={data.project} />
            <Group
              title="Needs you"
              count={data.needs_you.length}
              hint="The agent changed the page, a teammate's notes wait for you, or a run failed"
              cls="inbox-group needs"
            >
              {data.needs_you.length ? (
                <InboxRows list={data.needs_you} showProject={showProject} />
              ) : (
                <Empty>
                  Nothing changed since you looked, no note is held for you and no run failed.
                </Empty>
              )}
            </Group>
            <Group
              title="Waiting on agent"
              count={waiting}
              hint="Notes no agent has answered yet, and who takes them"
              cls="inbox-group waiting"
            >
              {waiting ? (
                <InboxRows list={data.waiting_on_agent} showProject={showProject} />
              ) : (
                <Empty>No unanswered notes.</Empty>
              )}
            </Group>
            <Group
              title="Quiet"
              count={data.quiet.length}
              hint="Open for review, nothing waiting"
              cls="inbox-group quiet"
            >
              {data.quiet.length ? (
                <InboxRows list={data.quiet} showProject={showProject} />
              ) : (
                <Empty>Every page has something going on.</Empty>
              )}
            </Group>
          </>
        );
      }}
    </Loaded>
  );
}

// ── Pages ──

const PAGE_VIEWS: { id: PagesView; label: string; count: "open" | "everything" | "archived" }[] = [
  { id: "open", label: "Open", count: "open" },
  { id: "all", label: "Everything", count: "everything" },
  { id: "archived", label: "Archived", count: "archived" },
];

/** A row of the Pages list: status icon, title, unanswered notes, project, time; ⋯ on hover. */
function PagesRow({ p, archived }: { p: ShellPage; archived: boolean }) {
  const main = p.copies.find((c) => c.id === p.open_id) ?? p.copies[0];
  const waiting = plural(p.unanswered, "unanswered note");
  return (
    <ListRow
      p={p}
      archived={archived}
      className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 pl-4 max-xs:pl-3"
    >
      <PageStatus p={p} />
      <a
        className="row-title min-w-0 flex-1 truncate xs:flex-initial"
        href={openLink(p.open_id)}
        title={main?.file ?? ""}
      >
        {titleOf(p)}
      </a>
      {p.unanswered ? (
        <span className="t-count shrink-0" title={waiting}>
          {p.unanswered}
          <span className="sr-only"> unanswered {p.unanswered === 1 ? "note" : "notes"}</span>
        </span>
      ) : null}
      <span className="ml-auto flex min-w-0 shrink-0 items-baseline gap-3 max-xs:ml-7 max-xs:basis-full">
        {p.project_id ? (
          <span className="row-project max-w-40 truncate max-xs:max-w-24">
            <ViewLink next={{ project: p.project_id }}>{p.project}</ViewLink>
          </span>
        ) : null}
        <span className="when">{when(p.activity)}</span>
      </span>
    </ListRow>
  );
}

export function PagesView(): ReactElement {
  const project = useHub((s) => s.state.project);
  const pagesView = useHub((s) => s.state.pagesView);
  const result = useLoad({ project, pagesView }, (a, signal) =>
    get<PagesResponse>(`/hub/api/pages${query({ project: a.project, view: a.pagesView })}`, signal),
  );
  return (
    <Loaded result={result} title="Pages">
      {(a, data) => {
        const { counts } = data;
        const unanswered = data.pages.reduce((n, p) => n + p.unanswered, 0);
        const projectCount = new Set(
          data.pages.flatMap((p) => (p.project_id ? [p.project_id] : [])),
        ).size;
        const head = (
          <>
            <header className="view-h split">
              <div className="view-h-text">
                <h1>Pages</h1>
                <p className="summary">
                  {joinText([
                    `${plural(data.pages.length, "page")} in ${plural(projectCount, "project")}`,
                    unanswered ? plural(unanswered, "unanswered note") : null,
                  ])}
                </p>
              </div>
              <TabsList aria-label="Which pages">
                {PAGE_VIEWS.map((v) => (
                  <TabsTrigger key={v.id} value={v.id}>
                    {v.label} <span className="n">{counts[v.count]}</span>
                  </TabsTrigger>
                ))}
              </TabsList>
            </header>
            <ProjectFilter asked={a.project} project={data.project} />
          </>
        );
        // Manual activation: arrow keys move focus, Enter or Space picks (one history entry per choice).
        // The tab panel is what the tabs control: the list under the header.
        const wrap = (body: ReactNode) => (
          <Tabs
            // The filter the owner chose last, not the one on screen: choosing it again while a read is on its way starts a new read.
            value={pagesView}
            activationMode="manual"
            className="block"
            onValueChange={(id) => go(null, { pagesView: id as PagesView })}
          >
            {head}
            <TabsContent value={pagesView}>{body}</TabsContent>
          </Tabs>
        );
        if (!data.pages.length) {
          const others = PAGE_VIEWS.filter((v) => v.id !== a.pagesView && counts[v.count] > 0).map(
            (v) => (
              <ViewLink key={v.id} next={{ pagesView: v.id }}>
                {v.label} ({counts[v.count]})
              </ViewLink>
            ),
          );
          let body: ReactNode;
          if (counts.everything === 0 && !a.project) body = NO_PAGES;
          else if (a.pagesView === "archived")
            body = (
              <>
                No archived pages.
                {others.length ? <> See: {joined(others)}.</> : null}
              </>
            );
          else
            body = (
              <>
                Nothing is open for review.
                {counts.checked ? (
                  <>
                    {" "}
                    {plural(counts.checked, "page was", "pages were")} checked but never opened:{" "}
                    <ViewLink next={{ pagesView: "all" }}>show them</ViewLink>.
                  </>
                ) : null}
                {counts.archived ? (
                  <>
                    {" "}
                    {counts.archived} archived:{" "}
                    <ViewLink next={{ pagesView: "archived" }}>show</ViewLink>.
                  </>
                ) : null}
              </>
            );
          return wrap(<Empty>{body}</Empty>);
        }
        return wrap(
          <>
            <ul className="rows card pages-list" aria-label="Pages">
              {data.pages.map((p) => (
                <PagesRow key={p.id} p={p} archived={a.pagesView === "archived"} />
              ))}
            </ul>
            {a.pagesView === "open" && counts.checked ? (
              <p className="foot">
                {plural(counts.checked, "more page was", "more pages were")} checked but never
                opened for review. <ViewLink next={{ pagesView: "all" }}>Show them</ViewLink>
              </p>
            ) : null}
          </>,
        );
      }}
    </Loaded>
  );
}

// ── Notes ──

/** Radix Select has no empty item value: "no filter" is this. */
const ALL = "all";

const NOTE_STATE: Record<string, string> = {
  open: "Unanswered",
  received: "Unanswered",
  addressed: "Answered",
  held: "Held for you",
};

export function NotesView(): ReactElement {
  const project = useHub((s) => s.state.project);
  const q = useHub((s) => s.state.q);
  const status = useHub((s) => s.state.status);
  const author = useHub((s) => s.state.author);
  const device = useHub((s) => s.state.device);
  const result = useLoad({ project, q, status, author, device }, (a, signal) =>
    get<NotesResponse>(`/hub/api/notes${query(a)}`, signal),
  );
  return (
    <Loaded result={result} title="Notes">
      {(a, data) => {
        const waiting = data.notes.filter((n) => n.status !== "addressed").length;
        const filtered = a.q || a.project || a.author || a.device || a.status;
        return (
          <>
            <header className="view-h">
              <h1>Notes</h1>
              <p className="summary">
                {`${filtered ? "Newest first" : "Every note on every page, newest first"} · ${plural(data.notes.length, "note")}${waiting ? ` · ${waiting} unanswered` : ""}`}
              </p>
            </header>
            <form
              // The filters the URL names; typing is the form's own until it is submitted.
              key={JSON.stringify([a.q, a.status, a.author])}
              ref={(el) => {
                // The remount that follows a changed filter drops focus: put it back.
                if (!el || !refocusFilter) return;
                el.querySelector<HTMLElement>(refocusFilter)?.focus();
                refocusFilter = null;
              }}
              className="filters flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                const pick = (name: string): string => {
                  const x = String(f.get(name) ?? "");
                  return x === ALL ? "" : x;
                };
                // Reviewer names are the picker's values after a prefix, so a reviewer named "all" is not "everyone".
                const author = pick("author").replace(/^a:/, "");
                const q = String(f.get("q") ?? "");
                if (
                  JSON.stringify([q, pick("status"), author]) !==
                  JSON.stringify([a.q, a.status, a.author])
                )
                  refocusFilter =
                    document.activeElement?.getAttribute("name") === "q"
                      ? "input[name=q]"
                      : "button[type=submit]";
                go(null, {
                  q,
                  status: pick("status"),
                  author,
                });
              }}
            >
              <div className="relative min-w-0 flex-1 basis-64">
                <Icon
                  name="search"
                  size={15}
                  width={1.8}
                  cls="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  type="search"
                  name="q"
                  className="pl-8"
                  defaultValue={a.q}
                  placeholder="Search notes, targets, page titles"
                  aria-label="Search notes"
                />
              </div>
              <Label htmlFor="notes-status" className="text-muted-foreground">
                Status
              </Label>
              <Select name="status" defaultValue={a.status || ALL}>
                <SelectTrigger id="notes-status" className="min-w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All</SelectItem>
                  <SelectItem value="unanswered">Unanswered</SelectItem>
                  <SelectItem value="answered">Answered</SelectItem>
                </SelectContent>
              </Select>
              {data.authors.length ? (
                <>
                  <Label htmlFor="notes-author" className="text-muted-foreground">
                    Author
                  </Label>
                  <Select name="author" defaultValue={a.author ? `a:${a.author}` : ALL}>
                    <SelectTrigger id="notes-author" className="min-w-32">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ALL}>Everyone</SelectItem>
                      <SelectItem value="a:owner">Owner</SelectItem>
                      {data.authors.map((x) => (
                        <SelectItem key={x} value={`a:${x}`}>
                          {x}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </>
              ) : null}
              <Button type="submit">Filter</Button>
            </form>
            <ProjectFilter asked={a.project} project={data.project} />
            {data.device ? (
              <p className="notes-filter">
                Device {data.device.name} ({data.device.id}) ·{" "}
                <ViewLink next={{ device: "" }}>everyone</ViewLink>
              </p>
            ) : null}
            {data.notes.length ? (
              <ul className="notes card">
                {data.notes.map((n, i) => (
                  <Note key={`${n.artifact_id}:${i}`} n={n} />
                ))}
              </ul>
            ) : (
              <Empty>
                {filtered ? (
                  <>
                    No notes match.{" "}
                    <ViewLink next={{ q: "", status: "", author: "", device: "", project: "" }}>
                      Clear the filters
                    </ViewLink>
                  </>
                ) : (
                  "No notes yet. Notes you write on a page show up here."
                )}
              </Empty>
            )}
          </>
        );
      }}
    </Loaded>
  );
}

function Note({ n }: { n: NoteRow }) {
  const where = [n.project, n.label !== n.project ? n.label : null].filter(Boolean).join(" · ");
  const tone = n.status === "addressed" ? "done" : n.status === "held" ? "waiting held" : "waiting";
  const time = when(n.at);
  return (
    <li className="note">
      <span className={`st ${tone}`}>
        <span className="st-dot" aria-hidden="true" />
        {NOTE_STATE[n.status] ?? n.status}
      </span>
      <div className="note-main">
        <a href={openLink(n.artifact_id)} title={n.file}>
          <p className="quote">{n.text || "(no text)"}</p>
        </a>
        <span className="meta">
          {n.author ? <b className="by">{n.author}</b> : null}
          {n.remote ? <span>hosted page</span> : null}
          {n.target ? (
            <>
              <span>on</span>
              <code className="target">{n.target}</code>
            </>
          ) : null}
          <span>in</span>
          <a href={openLink(n.artifact_id)}>{n.title || basename(n.file)}</a>
          {where ? <span>{`· ${where}`}</span> : null}
        </span>
      </div>
      {time ? <span className="when">{time}</span> : null}
    </li>
  );
}

// ── Runs ──

const RUN_STATUS: Record<string, string> = {
  queued: "Queued",
  waiting_for_session: "Waiting for its session",
  running: "Running",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
  interrupted: "Interrupted",
};

function Run({ r }: { r: RunItem }) {
  const took =
    r.started_at && r.ended_at
      ? `${Math.max(1, Math.round((r.ended_at - r.started_at) / 1000))} s`
      : "";
  return (
    <li className={`run ${r.status}`} role="row">
      <span className={`rstat ${r.status}`} role="cell">
        <span className="st-dot" aria-hidden="true" />
        {RUN_STATUS[r.status] ?? r.status}
      </span>
      <div className="run-main" role="cell">
        {r.artifact_id ? (
          <a href={openLink(r.artifact_id)} title={r.file ?? ""}>
            {r.title || basename(r.file ?? r.artifact_id)}
          </a>
        ) : (
          <span>{r.kind === "trigger" ? "Trigger run" : "Run"}</span>
        )}
        {r.reason ? <span className="run-why">{r.reason.replace(/_/g, " ")}</span> : null}
      </div>
      <span className="agent" role="cell">
        {joinText([r.harness, r.mode])}
      </span>
      <span className="when" role="cell">
        {when(r.started_at)}
      </span>
      <span className="took" role="cell">
        {took}
      </span>
    </li>
  );
}

export function RunsView(): ReactElement {
  const project = useHub((s) => s.state.project);
  const result = useLoad({ project }, (a, signal) =>
    get<HubRunsResponse>(`/hub/api/runs${query({ project: a.project })}`, signal),
  );
  return (
    <Loaded result={result} title="Runs">
      {(a, data) => (
        <>
          <header className="view-h">
            <h1>Runs</h1>
            <p className="summary">
              Agent runs your notes started on pages where the agent is on, newest first
            </p>
          </header>
          <ProjectFilter asked={a.project} project={data.project} />
          {data.runs.length ? (
            <div className="table card runs-table" role="table" aria-label="Runs">
              <div className="thead" role="row">
                {["Status", "Page", "Agent", "Started", "Took"].map((t) => (
                  <span key={t} role="columnheader">
                    {t}
                  </span>
                ))}
              </div>
              <ul className="runs" role="rowgroup">
                {data.runs.map((r, i) => (
                  <Run key={`${r.artifact_id}:${r.started_at}:${i}`} r={r} />
                ))}
              </ul>
            </div>
          ) : (
            <Empty>
              No runs yet. Turn an agent on in a page's Agent menu, then write a note there and it
              starts one.
            </Empty>
          )}
        </>
      )}
    </Loaded>
  );
}

// ── Search ──

function Part({ hit }: { hit: PartHit }) {
  return (
    <li className="part">
      <a href={openLink(hit.artifact_id, { part: hit.statement })} title={hit.file}>
        <span className="part-title">{`${hit.title || basename(hit.file)} · ${hit.statement}`}</span>
        <span className="snippet">{hit.snippet}</span>
      </a>
      <span className="meta">{joinText([hit.component, hit.copy])}</span>
    </li>
  );
}

export function SearchView(): ReactElement {
  const q = useHub((s) => s.state.q);
  const result = useLoad({ q }, (a, signal) =>
    get<SearchResponse>(`/hub/api/search${query({ q: a.q })}`, signal),
  );
  const { loaded } = result;
  return (
    <>
      <p role="status" className="sr-only">
        {loaded
          ? `${plural(loaded.data.pages.length, "page")}, ${plural(loaded.data.parts.length, "part")} match`
          : ""}
      </p>
      <Loaded result={result} title="Search">
        {(_, data) => (
          <>
            <header className="view-h">
              <h1>
                Search: <q>{data.q}</q>
              </h1>
            </header>
            <Section title="Pages" count={data.pages.length}>
              {data.pages.length ? (
                <ul className="rows card">
                  {data.pages.map((p) => (
                    <PageRow key={p.id} p={p} showProject />
                  ))}
                </ul>
              ) : (
                <Empty>No page title, path or project matches.</Empty>
              )}
            </Section>
            <Section title="Parts" count={data.parts.length}>
              {data.parts.length ? (
                <ul className="parts card">
                  {data.parts.map((hit, i) => (
                    <Part key={`${hit.artifact_id}:${hit.statement}:${i}`} hit={hit} />
                  ))}
                </ul>
              ) : (
                <Empty>
                  No part of a page says that.{" "}
                  <ViewLink next={{ view: "notes", q: loaded?.args.q ?? "" }}>
                    Search the notes instead
                  </ViewLink>
                </Empty>
              )}
            </Section>
          </>
        )}
      </Loaded>
    </>
  );
}
