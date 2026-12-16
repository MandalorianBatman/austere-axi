// The hub's views: Inbox · Pages · Notes · Runs · Search. Each reads its own data (/hub/api) in an effect
// and draws it; the URL's filters come from the store.
import type { ComponentProps, ReactElement, ReactNode } from "react";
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
import { MessageSquare } from "lucide-react";
import { CloudGroup } from "./cloud-group.tsx";
import { basename, joinText, plural, since, titleOf, when } from "./format.ts";
import { get, openLink, query } from "./hub-http.ts";
import { useLoad } from "./hub-load.ts";
import {
  Empty,
  ListRow,
  PageRow,
  PageStatus,
  ProjectPicker,
  Section,
  ViewBody,
  ViewHeader,
  ViewLink,
  ViewSkeleton,
  hubReorderPins,
  joined,
} from "./hub-parts.tsx";
import { usePinReorder } from "./pin-reorder.ts";
import type { RowDrag } from "./pin-reorder.ts";
import { Icon } from "./icon.tsx";
import { Alert, AlertDescription, AlertTitle } from "@/chrome/ui/alert";
import { Button } from "@/chrome/ui/button";
import { Label } from "@/chrome/ui/label";
import { Input } from "@/chrome/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/chrome/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/chrome/ui/tabs";
import { useIsMobile } from "@/chrome/hooks/use-mobile";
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
        <ViewHeader title={title} />
        <ViewBody>{alert}</ViewBody>
      </>
    ) : (
      <ViewSkeleton title={title} />
    );
  return (
    <>
      {alert ? <div className="view-alert">{alert}</div> : null}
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
      <div className="grp-h">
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
    <ul className="rows">
      {list.map((p) => (
        <PageRow key={p.id} p={p} showProject={showProject} notes={p.notes} />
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
        const filter = <ProjectPicker asked={a.project} project={data.project} />;
        if (!all)
          return (
            <>
              <ViewHeader title="Inbox" filter={filter} />
              <ViewBody>
                <Empty>
                  {a.project ? "Nothing is open for review in this project." : NO_PAGES}
                </Empty>
              </ViewBody>
            </>
          );
        const waiting = data.waiting_on_agent.length;
        const showProject = !a.project;
        return (
          <>
            <ViewHeader
              title="Inbox"
              filter={filter}
              summary={joined([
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
            />
            <ViewBody>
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
            </ViewBody>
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

/** On a wide screen the Pages row's menu opens 4px under the 36px row (its ⋯ is 6px above the row's foot), its edge 6px past the ⋯ (HubPages). */
export const PAGES_MENU_OFFSET = { side: 10, align: -6 };

/** A row of the Pages list: status icon, title, the unseen dot, unanswered notes, project, time; ⋯ on hover. */
function PagesRow({
  p,
  archived,
  menuOffset,
  drag,
}: {
  p: ShellPage;
  archived: boolean;
  menuOffset?: { side: number; align: number };
  /** A pinned row's place (pin-reorder.ts). */
  drag?: { row: RowDrag; title: ComponentProps<"a"> };
}) {
  const main = p.copies.find((c) => c.id === p.open_id) ?? p.copies[0];
  const waiting = plural(p.unanswered, "unanswered note");
  return (
    <ListRow p={p} archived={archived} className="prow" menuOffset={menuOffset} drag={drag?.row}>
      <PageStatus p={p} />
      <a className="row-title" href={openLink(p.open_id)} title={main?.file ?? ""} {...drag?.title}>
        {titleOf(p)}
      </a>
      {p.changed ? (
        <span className="unseen" role="img" aria-label="A version you have not opened" />
      ) : null}
      {p.unanswered ? (
        <span className="t-count" title={waiting}>
          <MessageSquare aria-hidden="true" />
          {p.unanswered}
          <span className="sr-only"> unanswered {p.unanswered === 1 ? "note" : "notes"}</span>
        </span>
      ) : null}
      <span className="grow" aria-hidden="true" />
      <span className="pj-cell">
        {p.project_id ? (
          <span className="row-project" title={p.project ?? undefined}>
            <ViewLink next={{ project: p.project_id }}>{p.project}</ViewLink>
          </span>
        ) : null}
      </span>
      <time className="when" dateTime={new Date(p.activity).toISOString()} title={when(p.activity)}>
        {since(p.activity)}
      </time>
    </ListRow>
  );
}

/** The pinned pages, in the owner's order, above the rest of the Open list. */
function PinnedGroup({
  pins,
  shown,
  menuOffset,
}: {
  /** Every pinned page's id, in order: a project filter shows a part of them. */
  pins: readonly string[];
  shown: readonly ShellPage[];
  menuOffset?: { side: number; align: number };
}): ReactElement {
  const { said, dragOf } = usePinReorder(shown, (ids) => {
    // A move among the rows shown leaves the hidden pins in their places.
    const moved = [...ids];
    const on = new Set(ids);
    hubReorderPins(pins.map((id) => (on.has(id) ? moved.shift()! : id)));
  });
  return (
    <section className="grp pinned-group" aria-labelledby="h-pinned">
      <h2 id="h-pinned">
        Pinned<span className="n">{shown.length}</span>
      </h2>
      <p role="status" aria-live="polite" className="sr-only">
        {said}
      </p>
      <ul className="rows pages-list" aria-label="Pinned pages">
        {shown.map((p, i) => (
          <PagesRow key={p.id} p={p} archived={false} menuOffset={menuOffset} drag={dragOf(p, i)} />
        ))}
      </ul>
    </section>
  );
}

export function PagesView(): ReactElement {
  const narrow = useIsMobile();
  const project = useHub((s) => s.state.project);
  const pagesView = useHub((s) => s.state.pagesView);
  const pins = useHub((s) => s.sidePins);
  const result = useLoad({ project, pagesView }, (a, signal) =>
    get<PagesResponse>(`/hub/api/pages${query({ project: a.project, view: a.pagesView })}`, signal),
  );
  return (
    <Loaded result={result} title="Pages">
      {(a, data) => {
        const { counts } = data;
        const head = (
          <ViewHeader
            title="Pages"
            tabs={
              <TabsList aria-label="Which pages" className="tabs">
                {PAGE_VIEWS.map((v) => (
                  <TabsTrigger key={v.id} value={v.id} className="tab">
                    {v.label} <span className="n">{counts[v.count]}</span>
                  </TabsTrigger>
                ))}
              </TabsList>
            }
            filter={<ProjectPicker asked={a.project} project={data.project} />}
          />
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
            <TabsContent value={pagesView}>
              <ViewBody>
                {body}
                {/* Under every project's pages, open or all of them: the account's pages that are only on austere cloud. */}
                {a.project || a.pagesView === "archived" ? null : <CloudGroup />}
              </ViewBody>
            </TabsContent>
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
        // Every pinned page has a copy open for review (Hub.pins), so the Open list holds each one the filter keeps.
        const pinned =
          a.pagesView === "open"
            ? pins.flatMap((pin) => data.pages.find((p) => p.id === pin.id) ?? [])
            : [];
        const rest = pinned.length ? data.pages.filter((p) => !pinned.includes(p)) : data.pages;
        const menuOffset = narrow ? undefined : PAGES_MENU_OFFSET;
        const list = (): ReactElement => (
          <ul className="rows pages-list" aria-label="Pages">
            {rest.map((p) => (
              <PagesRow
                key={p.id}
                p={p}
                archived={a.pagesView === "archived"}
                menuOffset={menuOffset}
              />
            ))}
          </ul>
        );
        return wrap(
          <>
            <div className="colh" aria-hidden="true">
              <span className="c-st" />
              <span className="grow">Page</span>
              <span className="pj-cell">Project</span>
              <span className="c-tm">Updated</span>
            </div>
            {pinned.length ? (
              <>
                <PinnedGroup pins={pins.map((r) => r.id)} shown={pinned} menuOffset={menuOffset} />
                {rest.length ? (
                  <section className="grp" aria-labelledby="h-other-pages">
                    <h2 id="h-other-pages">
                      Other pages<span className="n">{rest.length}</span>
                    </h2>
                    {list()}
                  </section>
                ) : null}
              </>
            ) : (
              list()
            )}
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
            <ViewHeader
              title="Notes"
              summary={`${filtered ? "Newest first" : "Every note on every page, newest first"} · ${plural(data.notes.length, "note")}${waiting ? ` · ${waiting} unanswered` : ""}`}
              filter={<ProjectPicker asked={a.project} project={data.project} />}
            />
            <ViewBody>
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
            </ViewBody>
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
          <ViewHeader
            title="Runs"
            summary="Agent runs your notes started on pages where the agent is on, newest first"
            filter={<ProjectPicker asked={a.project} project={data.project} />}
          />
          <ViewBody>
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
          </ViewBody>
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
            <ViewHeader
              title={
                <>
                  Search: <q>{data.q}</q>
                </>
              }
            />
            <ViewBody>
              <Section title="Pages" count={data.pages.length} cls="grp">
                {data.pages.length ? (
                  <ul className="rows">
                    {data.pages.map((p) => (
                      <PageRow key={p.id} p={p} showProject />
                    ))}
                  </ul>
                ) : (
                  <Empty>No page title, path or project matches.</Empty>
                )}
              </Section>
              <Section title="Parts" count={data.parts.length} cls="grp">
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
            </ViewBody>
          </>
        )}
      </Loaded>
    </>
  );
}
