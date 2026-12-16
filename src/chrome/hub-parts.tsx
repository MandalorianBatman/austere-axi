// Small pieces the hub views and Settings share: links that move inside the hub, empty states, page rows.
import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { cn } from "cn";
import { Check, ChevronDown, Menu, PanelLeft, Search } from "lucide-react";
import type { InboxPage, ShellPage } from "../shared/hub-api.ts";
import { sidebarReason } from "../shared/hub-reason.ts";
import { plural, since, titleOf, when } from "./format.ts";
import { Icon } from "./icon.tsx";
import { useHostedPages } from "./hosted-state.ts";
import { CLOUD, tilde } from "./hub-env.ts";
import { openLink } from "./hub-http.ts";
import { go, reload, setPinOrder, toUrl, useHub } from "./hub-store.ts";
import { clearSay, fail, say } from "./hub-toast.ts";
import { flipPage, savePinOrder, sidebarPageMenu } from "./page-actions.ts";
import type { MenuPage, PageIO } from "./page-actions.ts";
import type { RowDrag } from "./pin-reorder.ts";
import { MenuRow } from "./page-menu.tsx";
import type { PageMenuItems } from "./page-menu.tsx";
import { StatusIcon } from "./projects-sidebar.tsx";
import { serviceKeepsTheme } from "./theme.ts";
import { ThemeSwitch } from "./theme-switch.tsx";
import { openPhoneSearch } from "./top-bar.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/chrome/ui/dropdown-menu";
import { useSidebar } from "@/chrome/ui/sidebar";
import { Skeleton } from "@/chrome/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/chrome/ui/tooltip";
import type { State } from "./hub-store.ts";

/** Move focus to the view when what had it is gone; `#content` takes focus (tabIndex -1). */
export function focusView(): void {
  document.getElementById("content")?.focus({ preventScroll: true });
}

/** A link to another view or filter: a real URL, and a click moves inside the hub. */
export function ViewLink({
  next,
  current,
  children,
}: {
  next: Partial<State>;
  current?: boolean;
  children: ReactNode;
}) {
  const state = useHub((s) => s.state);
  return (
    <a
      href={toUrl({ ...state, ...next })}
      onClick={(e) => {
        go(e, next);
        // The link is inside the view, which this click replaces.
        if (!e.defaultPrevented) return;
        focusView();
      }}
      aria-current={current ? "page" : undefined}
    >
      {children}
    </a>
  );
}

export function Empty({ children }: { children: ReactNode }): ReactElement {
  return <p className="empty">{children}</p>;
}

/** The non-empty parts with a middle dot between. */
export function joined(parts: ReactNode[]): ReactNode[] {
  const kept = parts.filter((x) => x != null && x !== false && x !== "");
  return kept.map((x, i) => (
    <Fragment key={i}>
      {i ? " · " : null}
      {x}
    </Fragment>
  ));
}

export function Section({
  title,
  count,
  children,
  cls = "",
}: {
  title: string;
  count: number | null;
  children: ReactNode;
  cls?: string;
}): ReactElement {
  const id = `h-${title.toLowerCase().replace(/[^a-z]+/g, "-")}`;
  return (
    <section className={cls} aria-labelledby={id}>
      <h2 id={id}>
        {title}
        {count == null ? null : <span className="n">{count}</span>}
      </h2>
      {children}
    </section>
  );
}

/** Set by the header's search button on austere cloud's narrow screens: the sidebar's search takes focus once the drawer has drawn it. */
let focusSearchNext = false;

/** The sidebar's search box takes focus the next time it is drawn (the drawer opening). */
export function askSearchFocus(): void {
  focusSearchNext = true;
}

/** Whether the search box should take focus now (once: the flag is cleared). */
export function takeSearchFocus(): boolean {
  const asked = focusSearchNext;
  focusSearchNext = false;
  return asked;
}

/** Apple platforms say ⌘ for the sidebar's shortcut; the others Ctrl. */
const SIDEBAR_KEYS =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform)
    ? "⌘B"
    : "Ctrl+B";

/**
 * The sidebar's toggle (Ctrl+B too) at the head of the view: on a narrow screen it opens the drawer; on a wide one it is
 * there only while the sidebar is folded (the sidebar's own header folds it).
 */
function SideToggle(): ReactElement | null {
  const { isMobile, state, openMobile, toggleSidebar } = useSidebar();
  const btn = useRef<HTMLButtonElement>(null);
  const was = useRef(state);
  useEffect(() => {
    const before = was.current;
    was.current = state;
    if (isMobile || before === state) return;
    const active = document.activeElement;
    const lost = !active || active === document.body;
    // Opened from here (a press, Ctrl+B): this button is gone with the focus it had. The sidebar's fold button takes it.
    if (state === "expanded") {
      if (lost)
        document
          .querySelector<HTMLElement>('[data-slot="sidebar-container"] .side-collapse')
          ?.focus();
      return;
    }
    // Folded from inside the sidebar (its button, Ctrl+B): focus would stay in a part that is gone. It comes here.
    if (lost || active.closest('[data-slot="sidebar-container"]')) btn.current?.focus();
  }, [isMobile, state]);
  if (!isMobile && state !== "collapsed") return null;
  return (
    // No tooltip on a phone: the button is the drawer's toggle and the tooltip layer swallows the first Esc.
    <Tooltip open={isMobile ? false : undefined}>
      <TooltipTrigger asChild>
        <button
          ref={btn}
          type="button"
          data-sidebar="trigger"
          className="side-toggle icon-btn"
          aria-controls="side"
          aria-expanded={isMobile ? openMobile : false}
          aria-keyshortcuts="Control+B Meta+B"
          aria-label="Toggle the sidebar"
          onClick={toggleSidebar}
        >
          {isMobile ? <Menu aria-hidden="true" /> : <PanelLeft aria-hidden="true" />}
        </button>
      </TooltipTrigger>
      <TooltipContent>{`Toggle sidebar (${SIDEBAR_KEYS})`}</TooltipContent>
    </Tooltip>
  );
}

/** On a narrow screen, a way to the sidebar's search: it opens the drawer with the box focused. */
function PhoneSearch(): ReactElement | null {
  const { isMobile, openMobile, setOpenMobile } = useSidebar();
  if (!isMobile) return null;
  return (
    <button
      type="button"
      className="phone-search icon-btn"
      aria-label="Search pages and parts"
      onClick={() => {
        focusSearchNext = !openMobile;
        setOpenMobile(true);
      }}
    >
      <Search aria-hidden="true" />
    </button>
  );
}

/** The local hub's phone header buttons: the search box, and the theme switch the bar has on wider screens. */
function BarButtons(): ReactElement {
  return (
    <>
      <button
        type="button"
        className="phone-search icon-btn"
        aria-label="Search pages and parts"
        onClick={openPhoneSearch}
      >
        <Search aria-hidden="true" />
      </button>
      {serviceKeepsTheme() ? (
        <ThemeSwitch className="phone-theme icon-btn" onFail={(text) => void fail(text)} />
      ) : null}
    </>
  );
}

/** The phone layout (tailwind.css `max-xs`): the header is a top bar and the summary drops under it. */
const PHONE = "(width <= 480px)";
const onPhoneChange = (done: () => void): (() => void) => {
  const mq = window.matchMedia(PHONE);
  mq.addEventListener("change", done);
  return () => mq.removeEventListener("change", done);
};
export const usePhone = (): boolean =>
  useSyncExternalStore(onPhoneChange, () => window.matchMedia(PHONE).matches);

/**
 * A view's 44px header: the title, what it holds in a few words, its tabs, the project filter. The local hub's title is
 * for screen readers, the top bar's tab naming the view (hub.css), and a header with nothing else is not drawn. On a
 * phone it is the top bar (the title, search, the theme switch) and the summary moves below it.
 */
export function ViewHeader({
  title,
  summary,
  tabs,
  filter,
}: {
  title: ReactNode;
  summary?: ReactNode;
  tabs?: ReactNode;
  filter?: ReactNode;
}): ReactElement {
  // One summary: in the header's row, or under the top bar on a phone.
  const phone = usePhone();
  if (!CLOUD && !phone && !summary && !tabs && !filter) return <h1 className="sr-only">{title}</h1>;
  return (
    <>
      <header className="view-h">
        {CLOUD ? <SideToggle /> : null}
        <h1>{title}</h1>
        {tabs}
        {summary && !phone ? <p className="summary sum">{summary}</p> : null}
        <span className="grow" aria-hidden="true" />
        {filter}
        {CLOUD ? <PhoneSearch /> : phone ? <BarButtons /> : null}
      </header>
      {summary && phone ? <p className="summary sum sum-phone">{summary}</p> : null}
    </>
  );
}

/** A view's body under its header: the list column, centred. */
export function ViewBody({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="list">
      <div className="list-in">{children}</div>
    </div>
  );
}

/** The header's project filter: every project, or one. `asked`: the project the answer was read for. */
export function ProjectPicker({
  asked,
  project,
}: {
  asked: string;
  project: { name: string; id: string } | null;
}): ReactElement {
  const projects = useHub((s) => s.projects);
  const current = project?.id || asked;
  const label = asked ? (project?.name ? tilde(project.name) : asked) : "All projects";
  const shown = projects.filter((p) => p.pages > 0 || p.id === current);
  const item = (id: string, name: string) => {
    const on = id === current;
    return (
      <DropdownMenuItem
        key={id || "all"}
        role="menuitemradio"
        aria-checked={on}
        className="hub-mi"
        onSelect={() => go(null, { project: id })}
      >
        <span className="truncate">{name}</span>
        {on ? <Check className="chk" aria-hidden="true" /> : null}
      </DropdownMenuItem>
    );
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="filter">
          <span className="truncate">{label}</span>
          <ChevronDown aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="hub-menu" aria-label="Project">
        {item("", "All projects")}
        {shown.length ? <DropdownMenuSeparator className="hub-msep" /> : null}
        {shown.map((p) => item(p.id, p.name))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ── page rows ──

const TAKER: Record<string, string> = {
  listening: "an agent is listening",
  nobody: "nobody is taking them",
};

/** What is worth saying about a page's state beyond its notes: gone, archived, only checked, an agent listening. A quiet page says nothing. */
function stateWords(p: ShellPage): ReactNode[] {
  const only = p.copies.length === 1 ? p.copies[0] : null;
  if (!only) {
    const out: ReactNode[] = [plural(p.copies.length, "copy", "copies")];
    if (p.copies.every((c) => c.missing)) out.push(<em className="gone">missing</em>);
    else if (p.copies.some((c) => c.listening)) out.push(<em className="live">agent listening</em>);
    return out;
  }
  return [
    only.missing ? <em className="gone">missing</em> : null,
    only.archived ? <em>archived</em> : null,
    only.checked ? <em>checked</em> : null,
    only.listening ? <em className="live">agent listening</em> : null,
  ];
}

/**
 * The row's second line, as the inbox says it: what went wrong or is under way first, then the newest note
 * (`.previews`: who · what; left out after a run's state, as Main and PhoneInbox draw it), then why the page is in its
 * group (`.why`). On a phone a row nobody takes ends its line with Turn agent on (PhoneInbox), in place of the step
 * button, unless its run failed.
 */
function RowLine({ p, notes }: { p: ShellPage; notes: InboxPage["notes"] }) {
  const phone = usePhone();
  const run = p.failed ? p.copies.find((c) => c.failed_run)?.failed_run : undefined;
  const waiting = p.unanswered - p.held;
  const working = p.taker === "attach_on" && p.run_active;
  // Only when nothing comes before it: after a failed run the line could cut it off, so the button stays (NextStep).
  const ask = phone && p.taker === "nobody" && !p.failed;
  const lead: ReactNode[] = [];
  const why: ReactNode[] = [];
  if (p.failed)
    lead.push(
      <span className="fail">
        Agent run failed{run?.reason ? ` (${run.reason.replace(/_/g, " ")})` : ""}
      </span>,
    );
  if (working) lead.push(<span className="working">A run is working on them</span>);
  const note = lead.length || ask ? undefined : notes[0];
  if (ask)
    why.push(
      <>
        Nobody is taking them ·{" "}
        <a className="pv-step" href={openLink(p.open_id, { attach: "1" })}>
          Turn agent on
        </a>
      </>,
    );
  if (p.changed)
    why.push(
      note || ask ? (
        `changed since you looked: ${plural(p.changed, "revision")}`
      ) : (
        <>
          <b>Agent</b> · Changed since you looked: {plural(p.changed, "revision")}
        </>
      ),
    );
  if (p.held)
    why.push(<span className="held">{plural(p.held, "note")} held for you to release</span>);
  // A row nobody takes already said so, first.
  if (working) why.push(plural(waiting, "note"));
  else if (!ask && p.failed && waiting > 0)
    why.push(`your ${plural(waiting, "note")} ${waiting === 1 ? "is" : "are"} still waiting`);
  else if (!ask && p.taker)
    why.push(
      `${plural(waiting, "unanswered note")} · ${p.taker === "attach_on" ? "agent on: your next note starts a run" : TAKER[p.taker]}`,
    );
  const parts = [
    lead.length ? <span className="lead">{joined(lead)}</span> : null,
    note ? (
      <span className="previews">
        <b>{note.author || "You"}</b> · <span className="quote">{note.text || "(no text)"}</span>
      </span>
    ) : null,
    why.length ? <span className="why">{joined(why)}</span> : null,
  ];
  if (!parts.some(Boolean)) return null;
  return <p className="pv">{joined(parts)}</p>;
}

/** The one next step a row offers, when there is one. Each opens the page (or turns its agent on). */
function NextStep({ p }: { p: ShellPage }) {
  if (p.taker === "nobody")
    return (
      <a
        className={p.failed ? "btn sm next keep" : "btn sm next"}
        href={openLink(p.open_id, { attach: "1" })}
      >
        Turn agent on
      </a>
    );
  if (p.group !== "needs_you") return null;
  if (p.changed)
    return (
      <a className="btn ink sm next" href={openLink(p.open_id)}>
        Review changes
      </a>
    );
  if (p.held)
    return (
      <a className="btn ink sm next" href={openLink(p.open_id)}>
        Open held notes
      </a>
    );
  if (p.failed)
    return (
      <a className="btn sm next" href={openLink(p.open_id)}>
        Open run
      </a>
    );
  return null;
}

export function ArchiveButton({ p }: { p: ShellPage }): ReactElement {
  // One request at a time: a second click would archive again and take the first Undo's place.
  // The row comes back from the next read, and the button with it.
  const [busyFor, setBusyFor] = useState<ShellPage | null>(null);
  const busy = busyFor === p;
  const btn = useRef<HTMLButtonElement>(null);
  const title =
    p.copies.length > 1
      ? "Put every copy of this page away; its notes are kept"
      : "Put this page away; its notes are kept";
  const flipIt = async (): Promise<void> => {
    if (busy) return;
    setBusyFor(p);
    // The row goes away with the change: hand focus to its neighbour first (or the view).
    const row = btn.current?.closest("li");
    const next = row?.nextElementSibling ?? row?.previousElementSibling;
    const ok = await flipPage(p, "archive", HUB_IO);
    if (!ok) {
      setBusyFor(null);
      return;
    }
    const target = next?.querySelector<HTMLElement>(".row-title");
    if (target) target.focus();
    else focusView();
  };
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          ref={btn}
          aria-label={`Archive ${titleOf(p)}`}
          // On hover or focus on a desktop; the ⋯ menu has it where there is no hover.
          className="archive icon-btn sm"
          disabled={busy}
          onClick={() => void flipIt()}
        >
          <Icon name="archive" size={16} width={1.8} />
        </button>
      </TooltipTrigger>
      <TooltipContent>{title}</TooltipContent>
    </Tooltip>
  );
}

/** How the hub speaks, copies and reads again, for a page's actions (page-actions.ts) and the cloud's rows. */
export const HUB_IO: PageIO = {
  say: (text, undo) => say(text, undo && { action: undo }),
  fail: (text, undo) => fail(text, undo && { action: undo }),
  clear: clearSay,
  reload,
  copy: (text, what) => {
    // No Clipboard API over plain HTTP on a network address: show the text instead of doing nothing.
    const by = (): void => void say(`Copy it by hand: ${text}`);
    if (!navigator.clipboard) return by();
    void navigator.clipboard.writeText(text).then(() => say(`${what} is copied.`), by);
  },
};

export const hubPageHref = (p: { open_id: string }): string => openLink(p.open_id);

/** The ⋯ menu's items for a page in the hub's lists and the cloud's sidebar; Move to project… lists every project the hub knows. `archived`: Unarchive replaces Archive and Pin is omitted. */
export const hubPageMenu = (
  p: MenuPage,
  pageHref: (page: { open_id: string }) => string,
  pinned: boolean,
  archived = false,
): PageMenuItems => {
  const items = sidebarPageMenu(
    p,
    pageHref,
    HUB_IO,
    pinned,
    useHub.getState().projects,
    // Share… and Publish are the local owner's; Publish is locked while Hosted pages is off.
    CLOUD ? undefined : useHostedPages.getState().on !== false,
  );
  if (!archived) return items;
  const { pin: _pin, share: _share, publish: _publish, ...rest } = items;
  return {
    ...rest,
    archive: {
      label: "Unarchive",
      title: "Bring this page back to the lists",
      cmd: "unarchive",
      onSelect: () => void flipPage(p, "unarchive", HUB_IO),
    },
  };
};

/** The Pinned group's drag or Alt+arrow: show the new order now, keep it on the server. */
export function hubReorderPins(ids: string[]): void {
  setPinOrder(ids);
  void savePinOrder(ids, HUB_IO);
}

/** A plain `li` for `MenuRow`. */
export const Li = (props: ComponentProps<"li">): ReactElement => <li {...props} />;

/** A row of the hub's lists (Inbox, Pages, Search): its `li` with the ⋯ button in the right padding, and the right-click menu. */
export function ListRow({
  p,
  archived = false,
  className,
  menuOffset,
  drag,
  children,
}: {
  p: ShellPage;
  archived?: boolean;
  className?: string;
  /** Where the ⋯ menu hangs from its button (`MenuRow`). */
  menuOffset?: { side: number; align: number };
  /** A pinned row's drag (pin-reorder.ts). */
  drag?: RowDrag;
  children: ReactNode;
}): ReactElement {
  const pinned = useHub((s) => s.sidePins.some((r) => r.id === p.id));
  return (
    <MenuRow
      as={Li}
      data-page={p.id}
      name={titleOf(p)}
      items={hubPageMenu(p, hubPageHref, pinned, archived)}
      menuOffset={menuOffset}
      drag={drag}
      className={cn(`row page-row ${p.group}`, className)}
    >
      {children}
    </MenuRow>
  );
}

/** The row's status icon: it says why the page is where it is on hover. */
export function PageStatus({ p }: { p: ShellPage }): ReactElement {
  return (
    <span className="status flex shrink-0 items-center">
      <StatusIcon
        row={{
          group: p.group,
          failed: p.failed > 0,
          run_active: p.run_active,
          reason: sidebarReason(p),
        }}
      />
    </span>
  );
}

/**
 * A row of the Inbox and of Search: status icon, title, the unseen dot and the project; the next step, Archive (on
 * hover) and the time at the right; under them one line on why the page is here. On a phone the step drops below.
 */
export function PageRow({
  p,
  showProject = false,
  notes = [],
}: {
  p: ShellPage;
  showProject?: boolean;
  notes?: InboxPage["notes"];
}): ReactElement {
  const main = p.copies.find((c) => c.id === p.open_id) ?? p.copies[0];
  const facts = joined(stateWords(p));
  return (
    <ListRow p={p} className="irow">
      <PageStatus p={p} />
      <div className="l1">
        <a className="row-title" href={openLink(p.open_id)} title={main?.file ?? ""}>
          {titleOf(p)}
        </a>
        {p.changed ? (
          <span className="unseen" role="img" aria-label="A version you have not opened" />
        ) : null}
        {showProject && p.project ? <span className="row-project">{p.project}</span> : null}
        {facts.length ? <span className="meta">{facts}</span> : null}
      </div>
      <div className="acts">
        <NextStep p={p} />
        <ArchiveButton p={p} />
        {p.activity ? (
          <time
            className="when"
            dateTime={new Date(p.activity).toISOString()}
            title={when(p.activity)}
          >
            {since(p.activity)}
          </time>
        ) : null}
      </div>
      <RowLine p={p} notes={notes} />
    </ListRow>
  );
}

/** What a view shows while its first read is on its way. */
export function ViewSkeleton({ title }: { title: string }): ReactElement {
  return (
    <>
      <ViewHeader title={title} />
      <ViewBody>
        <div
          role="status"
          aria-busy="true"
          aria-label="Loading"
          className="flex flex-col gap-2 pt-5"
        >
          <Skeleton className="h-4 w-72" />
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-11 w-full" />
          ))}
        </div>
      </ViewBody>
    </>
  );
}
