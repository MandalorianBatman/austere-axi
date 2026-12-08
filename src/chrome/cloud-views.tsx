// The hub shell on austere-cloud (`HubBoot.mode` "cloud"): the views the Worker can fill from D1 (Pages, Shared,
// search over titles), the People dialog (grant and revoke by email) and the account footer. The frame, sidebar,
// type, colours and rows are the local hub's: a Pages row, with People, Notes and Expires where the hub has Updated.
// Only what a machine holds (inbox, notes, runs, settings, copies) is missing.
import { useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { cn } from "cn";
import { create } from "zustand";
import type {
  CloudAccount,
  CloudUngrouped,
  GrantResult,
  GrantsResponse,
  PagesResponse,
  SearchResponse,
  SharedResponse,
  ShellPage,
} from "../shared/hub-api.ts";
import { joinText, plural, titleOf } from "./format.ts";
import { BOOT } from "./hub-env.ts";
import { get, query, send } from "./hub-http.ts";
import { useLoad } from "./hub-load.ts";
import {
  Empty,
  HUB_IO,
  Li,
  PageStatus,
  ProjectPicker,
  ViewBody,
  ViewHeader,
  ViewLink,
} from "./hub-parts.tsx";
import { Loaded, PAGES_MENU_OFFSET } from "./hub-views.tsx";
import { useIsMobile } from "@/chrome/hooks/use-mobile";
import { reload, useHub } from "./hub-store.ts";
import { MenuRow } from "./page-menu.tsx";
import type { PageMenuItems } from "./page-menu.tsx";
import { StatusIcon } from "./projects-sidebar.tsx";
import { Button } from "@/chrome/ui/button";
import { Copy, Globe, MessageSquare, Users, XIcon } from "lucide-react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/chrome/ui/dialog";
import { Input } from "@/chrome/ui/input";
import { Label } from "@/chrome/ui/label";

export const INSTALL_GUIDE =
  "https://github.com/MandalorianBatman/austere-axi/blob/main/docs/install.md";

const DAY = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "23 Dec 2026", in the viewer's time zone. */
export function dateOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** The viewer's midnight that starts the day of `ms`. */
const dayStart = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0);

/**
 * When a page expires, short, by the viewer's calendar: "today", "tomorrow", "in 2 days"; `soon` from 3 days out
 * (amber, and the days say it too). Rounded, as a day with a clock change is 23 or 25 hours.
 */
export function expiryText(ms: number, now = Date.now()): { text: string; soon: boolean } {
  const days = Math.round((dayStart(ms) - dayStart(now)) / DAY);
  if (days <= 0) return { text: "today", soon: true };
  if (days === 1) return { text: "tomorrow", soon: true };
  return { text: `in ${plural(days, "day")}`, soon: days <= 3 };
}

/** The date the service gives a page that does not expire (a public one): the year 9999, which is no count of days. */
const NEVER = Date.UTC(9999, 0, 1);

/** A row's expiry in words: the Expires cell's title, and the foot of the row's ⋯ menu. */
const expiryNote = (ms: number): string =>
  ms >= NEVER ? "Does not expire" : `Expires ${dateOf(ms)}`;

/** The Expires cell, where the hub's rows have Updated: the date on hover, and in the row's ⋯ menu. */
function Expiry({ ms }: { ms: number }): ReactElement {
  if (ms >= NEVER)
    return (
      <span className="when c-exp" title={expiryNote(ms)}>
        <span className="sr-only">Does not expire</span>
        <span aria-hidden="true">never</span>
      </span>
    );
  const { text, soon } = expiryText(ms);
  return (
    <time
      className={cn("when c-exp", soon && "soon")}
      dateTime={new Date(ms).toISOString()}
      title={expiryNote(ms)}
    >
      <span className="sr-only">Expires </span>
      {text}
    </time>
  );
}

/** Where a page opens on the cloud. */
export const pageHref = (p: { open_id: string }): string => `/p/${p.open_id}`;

/** A public page's link to share: anyone can read it there, and search engines know it. */
export const readHref = (id: string): string => `/read/${id}`;

const title = (p: { title: string | null }): string => p.title?.trim() || "Untitled page";

/** A cloud row's ⋯ menu: open the page, copy its link (a public page's, the one to share; its review page is Open),
 * and on your own pages People…, the row's People button again (on a phone that button is a bare count). */
const cloudMenu = (id: string, people?: PeoplePage): PageMenuItems => {
  const href = pageHref({ open_id: id });
  return {
    open: { label: "Open", href },
    "copy-link": people?.public
      ? {
          label: "Copy public link",
          cmd: "copy-public-link",
          onSelect: () => HUB_IO.copy(location.origin + readHref(id), "Public link"),
        }
      : {
          label: "Copy link",
          onSelect: () => HUB_IO.copy(location.origin + href, "Link"),
        },
    ...(people
      ? { share: { label: "People…", cmd: "people", onSelect: () => openPeople(people) } }
      : {}),
  };
};

/** A row of the cloud's lists: the hub's Pages row (one 36px line, ⋯ on hover over the last column). `narrow`: the
 * phone layout, where the ⋯ menu hangs from its button as everywhere else. The menu ends with the expiry date, which
 * the ⋯ hides on hover. */
function CloudRow({
  id,
  name,
  expires,
  people,
  narrow,
  className,
  children,
}: {
  id: string;
  name: string;
  expires: number | undefined;
  /** Your own page: its menu has People…. */
  people?: PeoplePage;
  narrow: boolean;
  className?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <MenuRow
      as={Li}
      data-page={id}
      name={name}
      items={cloudMenu(id, people)}
      note={expires === undefined ? undefined : expiryNote(expires)}
      menuOffset={narrow ? undefined : PAGES_MENU_OFFSET}
      // A phone's 44px ⋯ ends at the screen's edge: its menu keeps 8px in.
      edge={8}
      className={cn("row page-row prow cloud-row", className)}
    >
      {children}
    </MenuRow>
  );
}

/**
 * A cloud list: the hub's column header (hidden from screen readers: each cell says what it is), then the rows. Its
 * box is a size container: where it is too narrow for a row on one line, each row takes two (hub.css, `.cloud-list`),
 * the cells after the title (a row's `.l2`) forming the second, under the title.
 */
function CloudList({
  label,
  cols,
  children,
}: {
  label: string;
  cols: [string, string][];
  children: ReactNode;
}): ReactElement {
  return (
    <div className="cloud-list">
      <div className="colh cloud-colh" aria-hidden="true">
        <span className="c-st" />
        <span className="grow">Page</span>
        {cols.map(([cls, text]) => (
          <span key={text} className={cls}>
            {text}
          </span>
        ))}
      </div>
      <ul className="rows pages-list" aria-label={label}>
        {children}
      </ul>
    </div>
  );
}

// ── People dialog ──

interface PeoplePage {
  id: string;
  title: string;
  public?: boolean;
}

const useWho = create<{ page: PeoplePage | null; opener: Element | null }>(() => ({
  page: null,
  opener: null,
}));

/** Open the People dialog for a page; focus goes back to `opener` (the button) when it closes. */
export function openPeople(page: PeoplePage): void {
  useWho.setState({ page, opener: document.activeElement });
}

/** Whom the People list names: on a public page, only who can open it once it is invite-only. */
const whoOpens = (name: string, isPublic?: boolean): string =>
  `People who can open ${name}${isPublic ? " when it is invite-only" : ""}`;

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

const SAID = {
  granted: "Access granted. They open the page after they sign in with that email.",
  exists: "That email already has access.",
  revoked: "Access revoked. Any tab they have open on this page loses access now.",
  email: "Enter an email address, like name@example.com.",
} as const;

type Line = { role: "status" | "alert"; text: string } | null;

function People({ page, opener }: { page: PeoplePage; opener: Element | null }) {
  const [data, setData] = useState<GrantsResponse | null>(null);
  const [line, setLine] = useState<Line>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const route = `/hub/api/pages/${page.id}/grants`;
  const close = (): void => useWho.setState({ page: null, opener: null });

  useEffect(() => {
    const ctl = new AbortController();
    get<GrantsResponse>(route, ctl.signal).then(setData, (err: unknown) => {
      if (!ctl.signal.aborted)
        setLine({ role: "alert", text: err instanceof Error ? err.message : "Could not load." });
    });
    return () => ctl.abort();
  }, [route]);

  async function change(path: string, who: string): Promise<GrantResult | null> {
    setBusy(true);
    const r = await send<GrantResult>(`${route}${path}`, { email: who });
    setBusy(false);
    if (!r.ok) {
      setLine({
        role: "alert",
        text:
          data && data.grants.length >= data.limit && path === ""
            ? `This page has ${data.limit} grants, the most it can have. Revoke one first.`
            : r.error,
      });
      return null;
    }
    setData(r.data);
    const said = SAID[r.data.status];
    // What follows the first sentence is about who can open the page: a public one, anyone.
    setLine({
      role: "status",
      text: page.public ? said.slice(0, said.indexOf(".") + 1) : said,
    });
    // The table's People count reads again.
    reload();
    return r.data;
  }

  const invalid = line?.role === "alert" && line.text === SAID.email;
  const name = page.title || "Untitled page";
  return (
    <Dialog open onOpenChange={(open) => open || close()}>
      <DialogContent
        showCloseButton={false}
        // Wider than the hub's other dialogs, for a public page's link: see PublicLink.
        className="max-h-[90vh] overflow-y-auto sm:max-w-(--dialog-w-people)"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          // The People button; opened from the ⋯ menu, whose item has gone, the row's ⋯.
          const back = [
            opener,
            document.querySelector(`.cloud-row[data-page="${CSS.escape(page.id)}"] .row-menu-btn`),
            document.getElementById("content"),
          ].find((el) => el instanceof HTMLElement && el.isConnected);
          if (back instanceof HTMLElement) back.focus();
        }}
      >
        <DialogClose className="people-close absolute top-2 right-2 inline-flex size-11 items-center justify-center rounded-md opacity-70 hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden sm:top-3 sm:right-3 sm:size-9">
          <XIcon className="size-4" />
          <span className="sr-only">Close</span>
        </DialogClose>
        <DialogHeader>
          <DialogTitle>People</DialogTitle>
          <DialogDescription className="break-words">
            {page.public
              ? `${name} is public: anyone can find it and read it at this link.`
              : `Who can open ${name}.`}
          </DialogDescription>
        </DialogHeader>
        {page.public ? (
          <>
            <PublicLink id={page.id} say={setLine} />
            <p className="text-sm text-muted-foreground">
              When it is invite-only, these accounts can open it:
            </p>
          </>
        ) : null}
        {data ? (
          <table className="people w-full text-sm">
            <caption className="sr-only">{whoOpens(name, page.public)}</caption>
            <thead className="max-xs:hidden text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="py-1 font-normal">
                  Account
                </th>
                <th scope="col" className="py-1 font-normal">
                  Access
                </th>
                <th scope="col" className="py-1">
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-t border-[var(--line)] max-xs:grid max-xs:grid-cols-[1fr_auto] max-xs:items-center max-xs:gap-x-2">
                <th
                  scope="row"
                  className="py-2 pr-2 text-left font-normal [overflow-wrap:anywhere] max-xs:col-span-2 max-xs:pb-0"
                >
                  {data.owner}
                </th>
                <td className="py-2 pr-2 whitespace-nowrap">Owner</td>
                <td />
              </tr>
              {data.grants.length ? (
                data.grants.map((g) => (
                  <tr
                    key={g.email}
                    className="border-t border-[var(--line)] max-xs:grid max-xs:grid-cols-[1fr_auto] max-xs:items-center max-xs:gap-x-2"
                  >
                    <th
                      scope="row"
                      className="py-2 pr-2 text-left font-normal [overflow-wrap:anywhere] max-xs:col-span-2 max-xs:pb-0"
                    >
                      {g.email}
                    </th>
                    <td className="py-2 pr-2 whitespace-nowrap max-xs:text-muted-foreground">
                      Added {dateOf(g.added_at)}
                    </td>
                    <td className="py-1 text-right">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        className="max-xs:h-11"
                        aria-label={`Revoke access for ${g.email}`}
                        onClick={() => void change("/remove", g.email)}
                      >
                        Revoke
                      </Button>
                    </td>
                  </tr>
                ))
              ) : (
                <tr className="border-t border-[var(--line)]">
                  <td colSpan={3} className="py-2 text-muted-foreground">
                    No accounts granted.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        ) : line ? null : (
          <p className="text-sm text-muted-foreground" role="status">
            Loading…
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Invite links you make with the CLI are not listed here.
        </p>
        <form
          className="grid gap-2"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const who = email.trim().toLowerCase();
            if (!EMAIL.test(who)) {
              setLine({ role: "alert", text: SAID.email });
              return;
            }
            void change("", who).then((done) => done && setEmail(""));
          }}
        >
          <Label htmlFor="grant-email">Grant access by email</Label>
          <div className="flex gap-2 max-xs:flex-col">
            <Input
              id="grant-email"
              type="email"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              aria-invalid={invalid ? true : undefined}
              aria-describedby="grant-help"
              onChange={(e) => setEmail(e.target.value)}
              className="min-w-0 flex-1 max-xs:h-11 max-xs:flex-none"
            />
            <Button type="submit" disabled={busy || !data} className="max-xs:h-11">
              Grant
            </Button>
          </div>
          <p id="grant-help" className="text-xs text-muted-foreground">
            {page.public ? "When the page is invite-only, they" : "They"} sign in with this email
            (email code, Google, GitHub or a passkey) to open the page.
          </p>
        </form>
        {line ? (
          <p
            role={line.role}
            className={`text-sm font-medium ${line.role === "alert" ? "text-destructive" : ""}`}
          >
            {line.text}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * A public page's link in its People dialog, whole, with Copy. It says it copied in the dialog's status line: the
 * modal hides the page's toasts from screen readers.
 */
function PublicLink({ id, say }: { id: string; say(line: Line): void }): ReactElement {
  const url = location.origin + readHref(id);
  return (
    // The dialog is wide enough at desktop (--dialog-w-people) for the service's link on one line beside Copy. Where
    // it is not (a phone, a longer host), the link wraps anywhere rather than cut its page id: the dialog is a grid,
    // whose one column would grow to a one-line link's length, past a phone's edge (min-w-0 keeps it from that too).
    // The link and Copy are as tall as each other: Copy is h-auto (the sm button's h-8 would hold it at 32px), at
    // least 32px, 44px on a phone, and grows with a wrapped link.
    <div className="flex min-w-0 items-stretch gap-2">
      <code
        className="public-url flex min-w-0 flex-1 items-center rounded-md border border-[var(--line-3)] bg-[var(--bg-2)] px-2 py-1 font-mono text-xs break-all text-[var(--text-2)]"
        title={url}
      >
        {location.host + readHref(id)}
      </code>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-auto min-h-8 max-xs:min-h-11"
        aria-label="Copy public link"
        onClick={() => {
          // No Clipboard API over plain HTTP on a network address: show the link instead of doing nothing.
          const byHand = (): void => say({ role: "status", text: `Copy it by hand: ${url}` });
          if (!navigator.clipboard) return byHand();
          navigator.clipboard
            .writeText(url)
            .then(() => say({ role: "status", text: "Public link is copied." }), byHand);
        }}
      >
        <Copy aria-hidden="true" />
        Copy
      </Button>
    </div>
  );
}

/** Mounted once: draws the People dialog of the page asked for. */
export function PeopleDialog(): ReactElement | null {
  const { page, opener } = useWho();
  // `key`: another page starts a fresh read.
  return page ? <People key={page.id} page={page} opener={opener} /> : null;
}

// ── Pages ──

/** The sidebar footer: who is signed in, and Sign out (a form POST: the Worker ends the session and answers a redirect). */
export function AccountFooter({
  account = BOOT.account,
}: {
  account?: CloudAccount;
}): ReactElement | null {
  if (!account) return null;
  return (
    <div className="account flex flex-col gap-2">
      <div className="min-w-0 text-sm">
        <span className="block truncate font-medium text-foreground">
          {account.name || account.email}
        </span>
        {account.name ? (
          <span className="block truncate text-xs text-muted-foreground">{account.email}</span>
        ) : null}
      </div>
      <form method="post" action="/auth/logout">
        <Button type="submit" variant="outline" size="sm" className="account-out w-full">
          Sign out
        </Button>
      </form>
    </div>
  );
}

function Cmd({ children }: { children: string }): ReactElement {
  return (
    <div className="cmd">
      <span aria-hidden="true">$</span> <code>{children}</code>
    </div>
  );
}

/** No page at all: how to publish the first one. */
function NoPages(): ReactElement {
  return (
    <div className="empty cloud-empty">
      <h2>No pages yet.</h2>
      <p>
        Pages you publish while the CLI is signed in as {BOOT.account?.email ?? "you"} show up here.
      </p>
      <Cmd>austere-axi cloud login</Cmd>
      <Cmd>austere-axi publish &lt;file&gt;</Cmd>
      <p>
        <a href={INSTALL_GUIDE}>New to austere-axi? Install guide</a>
      </p>
    </div>
  );
}

/** The Worker's project for pages published outside one: no Project cell. */
const UNGROUPED: CloudUngrouped = "~ungrouped";

/** Pages and Search: Page · Project · People · Notes · Expires, newest first as the Worker sends them. */
function PageRows({ pages, label }: { pages: ShellPage[]; label: string }): ReactElement {
  const narrow = useIsMobile();
  return (
    <CloudList
      label={label}
      cols={[
        ["pj-cell", "Project"],
        ["c-people", "People"],
        ["c-notes", "Notes"],
        ["c-exp", "Expires"],
      ]}
    >
      {pages.map((p) => (
        <PageRow key={p.id} p={p} narrow={narrow} />
      ))}
    </CloudList>
  );
}

function PageRow({ p, narrow }: { p: ShellPage; narrow: boolean }): ReactElement {
  const facts = p.cloud;
  // The hub's name for a page, as its sidebar row has it: the title, else the file's name.
  const name = titleOf(p);
  const people: PeoplePage | undefined = facts
    ? { id: p.id, title: name, public: facts.public }
    : undefined;
  return (
    <CloudRow id={p.id} name={name} expires={facts?.expires_at} people={people} narrow={narrow}>
      <PageStatus p={p} />
      <a className="row-title" href={pageHref(p)} title={p.rel_path || undefined}>
        {name}
      </a>
      <span className="grow" aria-hidden="true" />
      <span className="l2">
        <span className="pj-cell">
          {p.project_id && p.project_id !== UNGROUPED ? (
            <span className="row-project" title={p.project ?? undefined}>
              <ViewLink next={{ view: "pages", project: p.project_id }}>{p.project}</ViewLink>
            </span>
          ) : null}
        </span>
        {facts ? (
          <>
            <span className="c-people">
              {/* Who can open the page: on a public one, anyone. Its accounts, for when it is invite-only, are in
                  the dialog, with the link to share. */}
              <button
                type="button"
                className="people-btn"
                aria-label={`${facts.public ? "Public. " : ""}${whoOpens(name, facts.public)}: ${facts.people}`}
                onClick={() => people && openPeople(people)}
              >
                {facts.public ? (
                  <>
                    <Globe aria-hidden="true" />
                    Public
                  </>
                ) : (
                  <>
                    <Users aria-hidden="true" />
                    {facts.people}
                  </>
                )}
              </button>
            </span>
            <span
              className={cn("c-notes", !facts.notes && "none")}
              title={plural(facts.notes, "note")}
            >
              {facts.notes ? (
                <>
                  <MessageSquare aria-hidden="true" />
                  {facts.notes}
                  <span className="sr-only"> {facts.notes === 1 ? "note" : "notes"}</span>
                </>
              ) : (
                <>
                  <span aria-hidden="true">–</span>
                  <span className="sr-only">No notes</span>
                </>
              )}
            </span>
            <Expiry ms={facts.expires_at} />
          </>
        ) : null}
      </span>
    </CloudRow>
  );
}

export function CloudPagesView(): ReactElement {
  const project = useHub((s) => s.state.project);
  const result = useLoad({ project }, (a, signal) =>
    get<PagesResponse>(`/hub/api/pages${query({ project: a.project })}`, signal),
  );
  return (
    <Loaded result={result} title="Pages">
      {(a, data) => {
        const groups = new Set(data.pages.map((p) => p.project_id)).size;
        const notes = data.pages.reduce((n, p) => n + (p.cloud?.notes ?? 0), 0);
        return (
          <>
            <ViewHeader
              title="Pages"
              summary={
                data.pages.length
                  ? joinText([
                      // A picked project by name: a phone's header has no picker to say it.
                      `${plural(data.pages.length, "page")} in ${data.project?.name || plural(groups, "project")}`,
                      notes ? plural(notes, "note") : null,
                    ])
                  : null
              }
              filter={<ProjectPicker asked={a.project} project={data.project} />}
            />
            <ViewBody>
              {data.pages.length ? (
                <PageRows pages={data.pages} label="Pages" />
              ) : a.project ? (
                <Empty>
                  No pages in this project. <ViewLink next={{ project: "" }}>All projects</ViewLink>
                </Empty>
              ) : (
                <NoPages />
              )}
            </ViewBody>
          </>
        );
      }}
    </Loaded>
  );
}

// ── Shared with you ──

export function SharedView(): ReactElement {
  const narrow = useIsMobile();
  const result = useLoad({}, (_, signal) => get<SharedResponse>("/hub/api/shared", signal));
  return (
    <Loaded result={result} title="Shared with you">
      {(_, data) => (
        <>
          <ViewHeader title="Shared with you" summary={plural(data.pages.length, "page")} />
          <ViewBody>
            {data.pages.length ? (
              <CloudList
                label="Shared with you"
                cols={[
                  ["pj-cell owner", "Owner"],
                  ["c-exp", "Expires"],
                ]}
              >
                {data.pages.map((p) => (
                  <CloudRow
                    key={p.id}
                    id={p.id}
                    name={title(p)}
                    expires={p.expires_at}
                    narrow={narrow}
                    className="shared-row"
                  >
                    {/* The hub's ring, for the row's shape: it has nothing to say of someone else's page. */}
                    <span className="status flex shrink-0 items-center" aria-hidden="true">
                      <StatusIcon
                        row={{
                          group: "quiet",
                          failed: false,
                          run_active: false,
                          reason: "quiet",
                        }}
                      />
                    </span>
                    <a className="row-title" href={pageHref({ open_id: p.id })}>
                      {title(p)}
                    </a>
                    <span className="grow" aria-hidden="true" />
                    <span className="l2">
                      <span className="pj-cell owner" title={p.owner ?? undefined}>
                        {p.owner ? (
                          <>
                            <span className="sr-only">Owner </span>
                            {p.owner}
                          </>
                        ) : (
                          <>
                            <span aria-hidden="true">–</span>
                            <span className="sr-only">Owner unknown</span>
                          </>
                        )}
                      </span>
                      <Expiry ms={p.expires_at} />
                    </span>
                  </CloudRow>
                ))}
              </CloudList>
            ) : (
              <Empty>
                Nothing shared with you yet. When an owner grants {BOOT.account?.email ?? "you"},
                the page shows up here.
              </Empty>
            )}
          </ViewBody>
        </>
      )}
    </Loaded>
  );
}

// ── Search ──

/** Search on the cloud reads page titles (and their project and path) only: the content is in each page's own object. */
export function CloudSearchView(): ReactElement {
  const q = useHub((s) => s.state.q);
  const result = useLoad({ q }, (a, signal) =>
    get<SearchResponse>(`/hub/api/search${query({ q: a.q })}`, signal),
  );
  const { loaded } = result;
  const status: ReactNode = loaded ? plural(loaded.data.pages.length, "page") + " match" : "";
  return (
    <>
      <p role="status" className="sr-only">
        {status}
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
              summary={plural(data.pages.length, "page")}
            />
            <ViewBody>
              {data.pages.length ? (
                <PageRows pages={data.pages} label="Pages that match" />
              ) : (
                <Empty>No page title, path or project matches.</Empty>
              )}
            </ViewBody>
          </>
        )}
      </Loaded>
    </>
  );
}
