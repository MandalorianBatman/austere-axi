// Small pieces the hub views and Settings share: links that move inside the hub, empty states, page rows.
import { Fragment, useRef, useState } from "react";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { cn } from "cn";
import type { InboxPage, ShellPage } from "../shared/hub-api.ts";
import { sidebarReason } from "../shared/hub-reason.ts";
import { plural, titleOf, when } from "./format.ts";
import { Icon } from "./icon.tsx";
import { useHostedPages } from "./hosted-state.ts";
import { CLOUD, tilde } from "./hub-env.ts";
import { openLink } from "./hub-http.ts";
import { go, reload, setPinOrder, toUrl, useHub } from "./hub-store.ts";
import { clearSay, fail, say } from "./hub-toast.ts";
import { flipPage, movePage, savePinOrder, sidebarPageMenu } from "./page-actions.ts";
import type { MenuPage, MoveTarget, PageIO } from "./page-actions.ts";
import { pageDrag } from "./page-drag.ts";
import { MenuRow } from "./page-menu.tsx";
import type { PageMenuItems } from "./page-menu.tsx";
import { StatusIcon } from "./projects-sidebar.tsx";
import { Button } from "@/chrome/ui/button";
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

/** `asked`: the project the answer was read for, not the one the URL names now (a newer read may be on its way). */
export function ProjectFilter({
  asked,
  project,
}: {
  asked: string;
  project: { name: string; id: string } | null;
}) {
  if (!asked) return null;
  return (
    <p className="notes-filter">
      Project {project?.name ? tilde(project.name) : asked} ·{" "}
      <ViewLink next={{ project: "" }}>all projects</ViewLink>
    </p>
  );
}

// ── page rows ──

const TAKER: Record<string, string> = {
  listening: "an agent is listening",
  nobody: "nobody is taking them",
};
const STATUS_LABEL: Record<string, string> = {
  open: "unanswered",
  received: "unanswered",
  addressed: "answered",
  held: "held for you",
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

function counts(p: ShellPage): ReactNode[] {
  return [
    p.unanswered ? <b className="open">{p.unanswered} unanswered</b> : null,
    p.addressed ? `${p.addressed} answered` : null,
  ];
}

/** Why a page is in its inbox group, in words. */
function Reasons({ p }: { p: ShellPage }) {
  const run = p.failed ? p.copies.find((c) => c.failed_run)?.failed_run : undefined;
  const waiting = p.unanswered - p.held;
  const lines: ReactElement[] = [];
  if (p.changed)
    lines.push(
      <li key="changed" className="need">
        Changed since you looked: {plural(p.changed, "revision")}
      </li>,
    );
  if (p.held)
    lines.push(
      <li key="held" className="need">
        {plural(p.held, "note")} held for you to release
      </li>,
    );
  if (p.failed)
    lines.push(
      <li key="failed" className="need fail">
        Agent run failed{run?.reason ? ` (${run.reason.replace(/_/g, " ")})` : ""}
        {run?.ended_at ? ` · ${when(run.ended_at)}` : ""}
      </li>,
    );
  if (p.taker)
    lines.push(
      <li key="taker" className={`wait ${p.taker}${p.run_active ? " active" : ""}`}>
        <span className="lead">{plural(waiting, "unanswered note")}</span>
        {` · ${p.taker === "attach_on" ? (p.run_active ? "agent on: a run is working on them" : "agent on: your next note starts a run") : TAKER[p.taker]}`}
      </li>,
    );
  return lines.length ? <ul className="why">{lines}</ul> : null;
}

function NotePreview({ notes }: { notes: InboxPage["notes"] }) {
  if (!notes.length) return null;
  return (
    <ul className="previews">
      {notes.map((n, i) => (
        <li key={i} className={`flex flex-col gap-1${i ? " max-xs:hidden" : ""}`}>
          <span className="quote">{n.text || "(no text)"}</span>
          <span className="by">
            {joined([
              n.author || "You",
              n.target ? (
                <span>
                  on <code className="target">{n.target}</code>
                </span>
              ) : null,
              n.label,
              STATUS_LABEL[n.status] ?? n.status,
            ])}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The one next step a row offers, when there is one. Each opens the page (or turns its agent on). */
function NextStep({ p }: { p: ShellPage }) {
  if (p.taker === "nobody")
    return (
      <Button asChild variant="secondary" size="sm">
        <a href={openLink(p.open_id, { attach: "1" })}>Turn agent on</a>
      </Button>
    );
  if (p.group !== "needs_you") return null;
  if (p.changed)
    return (
      <Button asChild variant="secondary" size="sm">
        <a href={openLink(p.open_id)}>Review changes</a>
      </Button>
    );
  if (p.held)
    return (
      <Button asChild variant="secondary" size="sm">
        <a href={openLink(p.open_id)}>Open held notes</a>
      </Button>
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
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          ref={btn}
          aria-label={`Archive ${titleOf(p)}`}
          // On hover or focus on a desktop; always there where there is no hover.
          className="focus-visible:opacity-100 group-focus-within/row:opacity-100 group-hover/row:opacity-100 md:opacity-0"
          disabled={busy}
          onClick={() => void flipIt()}
        >
          <Icon name="archive" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{title}</TooltipContent>
    </Tooltip>
  );
}

/** How the hub speaks, copies and reads again, for a page's actions (page-actions.ts). */
const HUB_IO: PageIO = {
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

/** The ⋯ menu's items for a page in the hub's sidebar and lists; Move to project… lists every project the hub knows. `archived`: Unarchive replaces Archive and Pin is omitted. */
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
    // Share… and Publish… are the local owner's; Publish is locked while Hosted pages is off.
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

/** The Pinned section's drag or Alt+arrow: show the new order now, keep it on the server. */
export function hubReorderPins(ids: string[]): void {
  setPinOrder(ids);
  void savePinOrder(ids, HUB_IO);
}

/** A page was dropped on a project of the sidebar. */
export const hubMovePage = (p: MenuPage, to: MoveTarget): void => void movePage(p, to, HUB_IO);

const Li = (props: ComponentProps<"li">): ReactElement => <li {...props} />;

/** A row of the hub's lists (Inbox, Pages, Search): its `li` with the ⋯ button in the right padding, and the right-click menu. */
export function ListRow({
  p,
  archived = false,
  className,
  children,
}: {
  p: ShellPage;
  archived?: boolean;
  className?: string;
  children: ReactNode;
}): ReactElement {
  const pinned = useHub((s) => s.sidePins.some((r) => r.id === p.id));
  return (
    <MenuRow
      as={Li}
      data-page={p.id}
      name={titleOf(p)}
      items={hubPageMenu(p, hubPageHref, pinned, archived)}
      drag={CLOUD ? undefined : pageDrag(p)}
      className={cn(`row page-row ${p.group} relative pr-10`, className)}
    >
      {children}
    </MenuRow>
  );
}

/** The row's status icon: it says why the page is where it is on hover. */
export function PageStatus({ p }: { p: ShellPage }): ReactElement {
  return (
    <span className="flex h-6 shrink-0 items-center">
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

export function PageRow({
  p,
  showProject = false,
  notes = [],
  card = false,
}: {
  p: ShellPage;
  showProject?: boolean;
  notes?: InboxPage["notes"];
  /** On a phone the row is a card of its own (the Inbox); elsewhere it stays a row of the list. */
  card?: boolean;
}): ReactElement {
  const main = p.copies.find((c) => c.id === p.open_id) ?? p.copies[0];
  const facts = joined([...stateWords(p), ...counts(p)]);
  const time = when(p.activity);
  const quiet = p.group === "quiet";
  return (
    <ListRow
      p={p}
      className={`flex flex-wrap gap-3 pl-4 max-xs:pl-3 ${quiet ? "items-center py-2 max-xs:py-2" : "items-start py-3 max-xs:py-3"}${card ? " max-xs:rounded-lg max-xs:border max-xs:border-[var(--line)] max-xs:bg-[var(--bg-2)]" : ""}`}
    >
      <PageStatus p={p} />
      <div
        className={`row-main flex min-w-0 flex-[1_1_15rem] ${quiet ? "flex-row flex-wrap items-baseline gap-x-3 gap-y-1" : "flex-col gap-1"}`}
      >
        <a className="row-title max-xs:text-md" href={openLink(p.open_id)} title={main?.file ?? ""}>
          {titleOf(p)}
        </a>
        <span className="path">
          {showProject && p.project ? `${p.project} / ${p.rel_path}` : p.rel_path}
        </span>
        {facts.length ? <span className="meta">{facts}</span> : null}
        <Reasons p={p} />
        <NotePreview notes={notes} />
      </div>
      <div className="row-actions ml-auto shrink-0 items-center gap-2 max-xs:basis-full max-xs:justify-end">
        {time ? <span className="when">{time}</span> : null}
        <NextStep p={p} />
        <ArchiveButton p={p} />
      </div>
    </ListRow>
  );
}

/** What a view shows while its first read is on its way. */
export function ViewSkeleton(): ReactElement {
  return (
    <div role="status" aria-busy="true" aria-label="Loading" className="flex flex-col gap-4">
      <Skeleton className="h-7 w-40" />
      <Skeleton className="h-4 w-72" />
      <div className="flex flex-col gap-2 pt-2">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-16 w-full" />
        ))}
      </div>
    </div>
  );
}
