// The projects sidebar: every project with its pages, foldable, with the counts that need the owner.
// shadcn's Sidebar parts, so it must sit inside a <SidebarProvider>; the rest is props (data in, callbacks
// out; no store, no page globals). `AppSidebar` is the whole sidebar (name, search, views, projects): the hub and
// the review page both mount it.
import type { ComponentProps, MouseEvent, ReactElement, ReactNode } from "react";
import { useRef, useState } from "react";
import type { DragEvent, KeyboardEvent } from "react";
import type { MenuPage, MoveTarget } from "./page-actions.ts";
import { carriesPage, draggedFrom, droppedPage, pageDrag } from "./page-drag.ts";
import type {
  CloudPage,
  CloudPagesResponse,
  ProjectSummary,
  ShellPage,
  SidebarInbox,
  SidebarProjects,
  SidebarRow,
} from "../shared/hub-api.ts";
import {
  Archive,
  ChevronDown,
  Cloud,
  ExternalLink,
  Files,
  Folder,
  Inbox,
  LayoutGrid,
  MessageSquare,
  PanelLeft,
  Search,
  Settings,
} from "lucide-react";
import { cn } from "cn";
import { sidebarReason } from "../shared/hub-reason.ts";
import { expiryNote } from "./expiry.tsx";
import { plural, since, titleOf } from "./format.ts";
import { Icon } from "./icon.tsx";
import { LogoMark } from "./logo-mark.tsx";
import { MenuRow } from "./page-menu.tsx";
import { ThemeSwitch } from "./theme-switch.tsx";
import type { PageMenuItems } from "./page-menu.tsx";
import { VIEWS } from "./views.ts";
import type { NavView, SideStatus, View } from "./views.ts";
import type { IconName } from "./icons.ts";
import { Alert, AlertDescription, AlertTitle } from "@/chrome/ui/alert";
import { Button } from "@/chrome/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/chrome/ui/sidebar";

export interface ProjectsSidebarProps {
  projects: readonly ProjectSummary[];
  /** Every page of every project: each project lists its own. */
  pages: readonly ShellPage[];
  /** The project the owner narrowed to: its id, name or folder; "" for every project. */
  selected: string;
  /** Ids of the projects the owner folded. */
  collapsed: readonly string[];
  /** Where a project's link goes (a real URL: it still works with a modifier key held). */
  projectHref(id: string): string;
  /** Where "All projects" goes. */
  allHref: string;
  /** The owner chose a project (`id`) or all of them (""). */
  onSelect(e: MouseEvent, id: string): void;
  onToggle(id: string): void;
  /** Where a page opens; the default is the hub's. */
  pageHref?(page: { open_id: string }): string;
  /** The page open now (the review page): the id of any of its copies. It is marked, and its project too while folded. */
  currentId?: string;
  /** Whether the lists are on their way or could not be read; with projects already shown, an error is not shown. */
  status?: SideStatus;
  /** Read the lists again (the error's Retry). */
  onRetry?(): void;
  /** What the sidebar says with no project; the default is the local hub's. */
  empty?: ReactNode;
  /** What could not be reached, in the error's words. */
  service?: string;
  /** The items of a page's ⋯ menu; none, no menu on its rows. */
  pageMenu?(page: ShellPage): PageMenuItems;
}

/** What the row's icon says on hover. A reason a newer server adds shows as it is. */
const REASONS: Record<string, string> = {
  failed_run: "The last run failed",
  changed: "Changed since you looked",
  held_notes: "Notes held for you",
  listening: "Waiting on the agent: it is listening",
  attach_on: "Waiting on the agent: attach is on",
  nobody: "Waiting on the agent: nobody is taking the notes",
  quiet: "Nothing for you to do",
};

/**
 * The 16px status icon of a page row, in the sidebar and in the lists: failed (a red ring with "!"), then needs you (an
 * accent dot), then a run (a spinning ring), then waiting on the agent (a ring, half filled), else quiet (a ring).
 */
export function StatusIcon({
  row,
}: {
  row: Pick<SidebarRow, "group" | "failed" | "run_active" | "reason">;
}): ReactElement {
  const label = REASONS[row.reason] ?? row.reason;
  const svg = "size-4 shrink-0";
  let glyph: ReactElement;
  if (row.failed)
    glyph = (
      <svg className={svg} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="5.25" fill="none" stroke="var(--destructive)" strokeWidth="1.5" />
        <path d="M8 5.4v3.2" stroke="var(--destructive)" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="8" cy="10.75" r="0.85" fill="var(--destructive)" />
      </svg>
    );
  else if (row.group === "needs_you")
    glyph = (
      <svg className={svg} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="5" fill="var(--primary)" />
      </svg>
    );
  else if (row.run_active)
    glyph = (
      <svg
        className={`${svg} animate-spin [animation-duration:1.1s] motion-reduce:animate-none`}
        viewBox="0 0 16 16"
        fill="none"
        strokeWidth="1.5"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="4.75" stroke="var(--border-strong)" />
        <path d="M4.64 4.64a4.75 4.75 0 0 1 6.72 6.72" stroke="var(--primary)" />
      </svg>
    );
  else if (row.group === "waiting_on_agent")
    glyph = (
      <svg className={svg} viewBox="0 0 16 16" aria-hidden="true">
        <path d="M8 3a5 5 0 0 0 0 10z" fill="var(--muted-foreground)" />
        <circle
          cx="8"
          cy="8"
          r="4.25"
          fill="none"
          stroke="var(--muted-foreground)"
          strokeWidth="1.5"
        />
      </svg>
    );
  else
    glyph = (
      <svg className={svg} viewBox="0 0 16 16" aria-hidden="true">
        <circle
          cx="8"
          cy="8"
          r="4.25"
          fill="none"
          stroke="var(--faint-foreground)"
          strokeWidth="1.5"
        />
      </svg>
    );
  return (
    <span className="inline-flex size-4 shrink-0" role="img" aria-label={label} title={label}>
      {glyph}
    </span>
  );
}

export interface InboxSectionProps {
  inbox: SidebarInbox;
  /** Pages that need the owner: the count in the header. */
  needsYou: number;
  /** Where a page opens; the default is the hub's. */
  pageHref?(page: { open_id: string }): string;
  /** The Inbox view ("Show N more"), and Pages → Archived. */
  inboxHref: string;
  archivedHref: string;
  onInbox?(e: MouseEvent): void;
  onArchived?(e: MouseEvent): void;
  /** The items of a row's ⋯ menu; none, no menu on its rows. */
  pageMenu?(row: SidebarRow): PageMenuItems;
  /** Rows can be dragged onto a project (the Projects section takes the drop). */
  movable?: boolean;
  /** Folded, and the toggle that folds it; no toggle where the owner cannot keep the choice. */
  collapsed?: boolean;
  onToggle?(): void;
  /** The page open now (the review page). */
  currentId?: string;
}

/** A sidebar row: 29px, 13px, the hover and the current page on --sidebar-accent. */
const ROW =
  "h-[29px] gap-2 rounded-sm px-2 text-sm text-[var(--sidebar-foreground)] transition-colors duration-(--dur-hover) hover:bg-[var(--sidebar-accent)] hover:text-[var(--sidebar-accent-foreground)] hover:duration-0 data-[active=true]:bg-[var(--sidebar-accent)] data-[active=true]:text-[var(--sidebar-accent-foreground)]";
/** "Show N more", "Load more", "All N projects": a quiet 26px link under a list. */
const MORE =
  "h-[26px] rounded-sm px-2 pl-8 text-xs font-normal text-[var(--muted-foreground)] hover:bg-transparent hover:text-[var(--sidebar-foreground)] active:bg-transparent";
/** A section's group: no padding of its own; the sections sit 12px apart. */
const GROUP = "p-0";
/** A section's header: 26px, 12px, the chevron and the name. */
const HEAD =
  "h-[26px] gap-1.5 rounded-none pr-1 pl-2 text-xs font-medium text-[var(--muted-foreground)] [&>svg]:size-3";
/** The chevron that folds a section or a project: it turns -90° when folded. */
const chevron = (collapsed: boolean): string =>
  cn(
    "chev size-3 shrink-0 text-[var(--faint-foreground)] transition-transform duration-150 ease-(--ease-out) motion-reduce:transition-none",
    collapsed && "-rotate-90",
  );
/** A small icon button (24px) in a section's header or the sidebar's top row. */
const ICON_BTN =
  "grid size-6 shrink-0 place-items-center rounded-sm text-[var(--muted-foreground)] transition-colors duration-(--dur-hover) hover:bg-[var(--sidebar-accent)] hover:text-[var(--sidebar-accent-foreground)] active:scale-[0.97]";
/** The brand row's buttons on a phone, where the row heads the drawer: the 44px touch target (--touch), not 24px. */
const PHONE_ROW_BTN = "max-sm:size-11";

/** The chevron that folds a section, with the section's name beside it (`children`) when the name is not a link. */
function SectionToggle({
  label,
  collapsed,
  onToggle,
  children,
}: {
  label: string;
  collapsed: boolean;
  onToggle?(): void;
  children?: ReactNode;
}): ReactElement | null {
  if (!onToggle) return children ? <span>{children}</span> : null;
  return (
    <button
      type="button"
      className="section-toggle -ml-0.5 flex h-6 items-center gap-1.5 rounded-sm px-0.5 hover:text-[var(--sidebar-foreground)]"
      aria-expanded={!collapsed}
      aria-label={`${collapsed ? "Show" : "Hide"} ${label}`}
      onClick={onToggle}
    >
      <ChevronDown className={chevron(collapsed)} aria-hidden="true" />
      {children}
    </button>
  );
}

/** A plain count at a row's right (a project's open pages, All pages): 11px, --muted-foreground. */
const COUNT =
  "top-[4.5px] right-1 text-2xs font-normal text-[var(--muted-foreground)] peer-hover/menu-button:text-[var(--muted-foreground)] peer-data-[active=true]/menu-button:text-[var(--muted-foreground)] peer-data-[size=default]/menu-button:top-[4.5px]";

/** A project's row: the chevron (its own button, over the padding), a folder, the name; lit while a page is dragged over it. */
const PROJ_ROW = cn(
  ROW,
  "pl-[26px] [&>svg]:size-4 group-data-[drop=over]/menu-item:bg-[var(--primary-wash)] group-data-[drop=over]/menu-item:text-[var(--foreground)] group-data-[drop=over]/menu-item:shadow-[inset_0_0_0_1px_var(--primary-line)]",
);
const PROJ_TOGGLE =
  "proj-toggle top-[4.5px] right-auto left-0.5 size-5 w-5 rounded-sm text-[var(--faint-foreground)] after:hidden hover:bg-transparent hover:text-[var(--sidebar-foreground)] [&>svg]:size-3";
/** A project's pages: 28px in, no rule beside them. */
const SUB = "proj-pages mx-0 translate-x-0 gap-0 border-l-0 px-0 py-0";

/** A count in a pill: the Inbox's pages that need the owner, Settings' access requests. */
const PILL =
  "rounded-full bg-[var(--primary-soft)] px-1.5 text-2xs leading-4 font-medium text-[var(--primary-hover)] tabular-nums";

/** One page row, 29px: status icon, title, the unseen dot, the time. `sub`: inside a project's list. */
function PageRow({
  row,
  href,
  sub = false,
  currentId,
  menu,
  drag,
  movable = false,
}: {
  row: SidebarRow;
  href: string;
  sub?: boolean;
  currentId?: string;
  /** The items of the row's ⋯ menu; none, no menu. */
  menu?: PageMenuItems;
  /** Handlers for a row the owner can reorder (the Pinned section). */
  drag?: ComponentProps<"a">;
  /** The row can be dragged onto a project. */
  movable?: boolean;
}): ReactElement {
  const here = !!currentId && (row.id === currentId || row.open_id === currentId);
  const Item = sub ? SidebarMenuSubItem : SidebarMenuItem;
  const Button = sub ? SidebarMenuSubButton : SidebarMenuButton;
  return (
    <MenuRow
      as={Item}
      className="inbox-row data-[lifted]:opacity-40 max-md:[&_.row-menu-btn]:bg-transparent max-md:[&_.row-menu-btn]:text-[var(--muted-foreground)] [&_.row-menu-btn]:right-1 [&_.row-menu-btn]:size-5 [&_.row-menu-btn]:rounded-[calc(var(--radius)*0.5)] [&_.row-menu-btn]:text-[var(--sidebar-foreground)]"
      name={row.title || row.rel_path}
      items={menu}
      drag={movable ? pageDrag(row) : undefined}
    >
      <Button
        asChild
        isActive={here}
        className={cn(
          ROW,
          sub ? "translate-x-0 pl-7" : "group-has-data-[sidebar=menu-action]/menu-item:pr-2",
          "group-data-[lifted]/row:bg-[var(--sidebar-accent)] group-data-[lifted]/row:outline group-data-[lifted]/row:-outline-offset-1 group-data-[lifted]/row:outline-dashed group-data-[lifted]/row:outline-[var(--border-strong)]",
        )}
      >
        <a href={href} title={row.rel_path} aria-current={here ? "page" : undefined} {...drag}>
          <StatusIcon row={row} />
          <span className="truncate">{row.title || row.rel_path}</span>
          {row.unseen_version ? (
            <span
              className="unseen size-1.5 shrink-0 rounded-full bg-[var(--primary)]"
              role="img"
              aria-label="A version you have not opened"
            />
          ) : null}
          {row.activity ? (
            <time
              dateTime={new Date(row.activity).toISOString()}
              title={new Date(row.activity).toLocaleString()}
              className={cn(
                "ml-auto shrink-0 text-2xs text-[var(--muted-foreground)] in-data-[active=true]:text-[var(--sidebar-accent-foreground)] tabular-nums md:group-focus-within/row:invisible md:group-hover/row:invisible md:group-has-[[data-state=open]]/row:invisible",
                menu && "max-md:mr-6",
              )}
            >
              {since(row.activity)}
            </time>
          ) : null}
        </a>
      </Button>
    </MenuRow>
  );
}

/** The sidebar's first section: the pages that most need the owner, 29px rows, then the rest as a link. */
export function InboxSection({
  inbox,
  needsYou,
  pageHref = hubOpen,
  inboxHref,
  archivedHref,
  onInbox,
  onArchived,
  pageMenu,
  movable,
  collapsed = false,
  onToggle,
  currentId,
  current = false,
}: InboxSectionProps & { current?: boolean }): ReactElement {
  const more = inbox.total - inbox.rows.length;
  return (
    <SidebarGroup className={cn("inbox-side", GROUP)} role="group" aria-label="Inbox">
      <SidebarGroupLabel className={HEAD}>
        <SectionToggle label="Inbox" collapsed={collapsed} onToggle={onToggle} />
        <a
          className="inbox-link text-[var(--sidebar-foreground)] hover:text-[var(--sidebar-accent-foreground)] aria-[current=page]:text-[var(--sidebar-accent-foreground)]"
          href={inboxHref}
          aria-current={current ? "page" : undefined}
          onClick={onInbox}
        >
          Inbox
        </a>
        {needsYou ? (
          <span className={PILL}>
            {needsYou}
            <span className="sr-only"> need you</span>
          </span>
        ) : null}
        <span className="flex-1" />
        <a
          className={cn("archive-link", ICON_BTN)}
          href={archivedHref}
          aria-label="Archived pages"
          title="Archived pages"
          onClick={onArchived}
        >
          <Archive className="size-3.5" aria-hidden="true" />
        </a>
      </SidebarGroupLabel>
      {collapsed ? null : (
        <SidebarGroupContent>
          <SidebarMenu className="gap-0">
            {inbox.rows.map((r) => (
              <PageRow
                key={r.id}
                row={r}
                href={pageHref(r)}
                currentId={currentId}
                menu={pageMenu?.(r)}
                movable={movable}
              />
            ))}
            {more > 0 ? (
              <SidebarMenuItem>
                <SidebarMenuButton asChild className={cn("show-more", MORE)}>
                  <a href={inboxHref} onClick={onInbox}>
                    Show {more} more
                  </a>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ) : null}
          </SidebarMenu>
        </SidebarGroupContent>
      )}
    </SidebarGroup>
  );
}

export interface PinnedSectionProps {
  /** The pinned pages in the owner's order; none, no section. */
  rows: readonly SidebarRow[];
  pageHref?(page: { open_id: string }): string;
  pageMenu?(row: SidebarRow): PageMenuItems;
  collapsed?: boolean;
  onToggle?(): void;
  currentId?: string;
  /** Rows can be dragged onto a project (the Projects section takes the drop). */
  movable?: boolean;
  /** The owner moved a row (drag, or Alt+ArrowUp/Down): every pinned id in the new order. */
  onReorder?(ids: string[]): void;
}

/** The pinned pages, between the Inbox and the projects: the Inbox's rows, which the owner can move. */
export function PinnedSection({
  rows,
  pageHref = hubOpen,
  pageMenu,
  collapsed = false,
  onToggle,
  currentId,
  onReorder,
  movable,
}: PinnedSectionProps): ReactElement | null {
  const from = useRef<string | null>(null);
  // Where a drop would land: the row, and which edge the line shows on.
  const [over, setOver] = useState<{ id: string; edge: "before" | "after" } | null>(null);
  // One polite live region for the section; its text is replaced on each move.
  const [said, setSaid] = useState("");
  if (!rows.length) return null;
  const move = (id: string, to: number): void => {
    const ids = rows.map((r) => r.id);
    const i = ids.indexOf(id);
    if (i < 0 || to < 0 || to >= ids.length || i === to) return;
    ids.splice(i, 1);
    ids.splice(to, 0, id);
    const r = rows[i];
    setSaid(`Moved ${r.title || r.rel_path} to position ${to + 1} of ${ids.length}`);
    onReorder?.(ids);
  };
  const dragOf = (r: SidebarRow, i: number): ComponentProps<"a"> | undefined =>
    onReorder
      ? {
          "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown",
          // A static line at the slot the dragged row takes: above when it comes from below, below when from above.
          className:
            "data-[drop=before]:shadow-[inset_0_2px_0_var(--primary)] data-[drop=after]:shadow-[inset_0_-2px_0_var(--primary)]",
          ...(over?.id === r.id ? { "data-drop": over.edge } : {}),
          onDragStart: (e: DragEvent) => {
            from.current = r.id;
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", r.id);
          },
          onDragOver: (e: DragEvent) => {
            if (!from.current) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            const f = rows.findIndex((x) => x.id === from.current);
            const edge = f < 0 || f === i ? null : f > i ? "before" : "after";
            setOver((o) =>
              !edge ? null : o?.id === r.id && o.edge === edge ? o : { id: r.id, edge },
            );
          },
          onDragLeave: () => setOver((o) => (o?.id === r.id ? null : o)),
          onDrop: (e: DragEvent) => {
            e.preventDefault();
            const id = from.current;
            from.current = null;
            setOver(null);
            if (id) move(id, i);
          },
          onDragEnd: () => {
            from.current = null;
            setOver(null);
          },
          onKeyDown: (e: KeyboardEvent<HTMLAnchorElement>) => {
            if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
            e.preventDefault();
            const a = e.currentTarget;
            move(r.id, i + (e.key === "ArrowUp" ? -1 : 1));
            // The row moves in the DOM; keep the keyboard on it.
            requestAnimationFrame(() => a.focus());
          },
        }
      : undefined;
  return (
    <SidebarGroup className={cn("pinned-side", GROUP)} role="group" aria-label="Pinned">
      <SidebarGroupLabel className={HEAD}>
        <SectionToggle label="Pinned" collapsed={collapsed} onToggle={onToggle}>
          Pinned
        </SectionToggle>
      </SidebarGroupLabel>
      <div role="status" aria-live="polite" className="sr-only">
        {said}
      </div>
      {collapsed ? null : (
        <SidebarGroupContent>
          <SidebarMenu className="gap-0">
            {rows.map((r, i) => (
              <PageRow
                key={r.id}
                row={r}
                href={pageHref(r)}
                currentId={currentId}
                menu={pageMenu?.(r)}
                drag={dragOf(r, i)}
                movable={movable}
              />
            ))}
          </SidebarMenu>
        </SidebarGroupContent>
      )}
    </SidebarGroup>
  );
}

export interface AllPagesRowProps {
  /** Pages open for review; unknown until the sidebar is read. */
  count?: number;
  href: string;
  onClick?(e: MouseEvent): void;
}

/** "Cards" and, under it, "First mate" (the chat): open those views. */
function CardsRow({
  cards,
  chat,
  view,
}: {
  cards: LocalSideProps["cards"];
  chat: LocalSideProps["chat"];
  view: string;
}): ReactElement {
  const row = (
    id: string,
    label: string,
    icon: ReactElement,
    { href, onClick }: LocalSideProps["cards"],
  ) => (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={view === id} className={ROW}>
        <a
          href={href}
          data-view={id}
          aria-current={view === id ? "page" : undefined}
          onClick={onClick}
        >
          {icon}
          <span className="label">{label}</span>
        </a>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
  return (
    <SidebarGroup className={cn("cards-row", GROUP)}>
      <SidebarMenu>
        {row(
          "cards",
          "Cards",
          <LayoutGrid className="text-[var(--muted-foreground)]" aria-hidden="true" />,
          cards,
        )}
        {row(
          "chat",
          "First mate",
          <MessageSquare className="text-[var(--muted-foreground)]" aria-hidden="true" />,
          chat,
        )}
      </SidebarMenu>
    </SidebarGroup>
  );
}

/** "All pages" and how many: opens the Pages view. */
function AllPagesRow({
  count,
  href,
  onClick,
  active,
}: AllPagesRowProps & { active: boolean }): ReactElement {
  return (
    <SidebarGroup className={cn("all-pages", GROUP)}>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton asChild isActive={active} className={ROW}>
            <a
              href={href}
              data-view="pages"
              aria-current={active ? "page" : undefined}
              onClick={onClick}
            >
              <Files className="text-[var(--muted-foreground)]" aria-hidden="true" />
              <span className="label">All pages</span>
            </a>
          </SidebarMenuButton>
          {count != null ? <SidebarMenuBadge className={COUNT}>{count}</SidebarMenuBadge> : null}
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  );
}

export interface ProjectsSectionProps {
  /** The server's projects with open pages; null while they are read or when they could not be. */
  projects: SidebarProjects | null;
  status?: SideStatus;
  onRetry?(): void;
  collapsed: boolean;
  onToggle(): void;
  /** Ids of the projects the owner folded. */
  closed: readonly string[];
  onToggleProject(id: string): void;
  /** The project the owner narrowed to: its id, name or folder. */
  selected: string;
  projectHref(id: string): string;
  onSelect(e: MouseEvent, id: string): void;
  /** "All N projects": the Pages view of every project. */
  allHref: string;
  onAll?(e: MouseEvent): void;
  /** Reads the project's next 5 pages; rejects when it could not. */
  onMore(id: string): Promise<void>;
  pageHref?(page: { open_id: string }): string;
  currentId?: string;
  /** The items of a row's ⋯ menu; none, no menu on its rows. */
  pageMenu?(row: SidebarRow): PageMenuItems;
  /** A page was dropped on a project: move it there. Without it, no row drags. */
  onDropPage?(page: MenuPage, to: MoveTarget): void;
}

function LoadMore({ onMore }: { onMore(): Promise<void> }): ReactElement {
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  return (
    <SidebarMenuSubItem>
      <SidebarMenuSubButton asChild className={cn("load-more", MORE, "translate-x-0 pl-[52px]")}>
        <button
          type="button"
          disabled={state === "busy"}
          onClick={() => {
            setState("busy");
            onMore().then(
              () => setState("idle"),
              () => setState("failed"),
            );
          }}
        >
          {state === "failed" ? "Could not load. Retry" : "Load more"}
        </button>
      </SidebarMenuSubButton>
    </SidebarMenuSubItem>
  );
}

/** The sidebar's Projects section: each project with its open pages (5, then Load more), and "All N projects". */
export function ProjectsSection({
  projects,
  status = "ready",
  onRetry,
  collapsed,
  onToggle,
  closed,
  onToggleProject,
  selected,
  projectHref,
  onSelect,
  allHref,
  onAll,
  onMore,
  pageHref = hubOpen,
  currentId,
  pageMenu,
  onDropPage,
}: ProjectsSectionProps): ReactElement {
  // The project a dragged page is over.
  const [over, setOver] = useState<string | null>(null);
  return (
    <SidebarGroup className={cn("projects-side", GROUP)} role="group" aria-label="Projects">
      <SidebarGroupLabel className={HEAD}>
        <SectionToggle label="Projects" collapsed={collapsed} onToggle={onToggle}>
          Projects
        </SectionToggle>
      </SidebarGroupLabel>
      {collapsed ? null : (
        <SidebarGroupContent>
          <SidebarMenu className="projects gap-0">
            {projects ? (
              <>
                {projects.items.map((p) => {
                  const isSelected = selected === p.id || selected === p.name;
                  const expanded = !closed.includes(p.id);
                  return (
                    <SidebarMenuItem
                      key={p.id}
                      className="proj"
                      data-drop={over === p.id ? "over" : undefined}
                      onDragOver={
                        onDropPage &&
                        ((e) => {
                          if (!carriesPage(e) || draggedFrom(p.id)) return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                          setOver(p.id);
                        })
                      }
                      onDragLeave={
                        onDropPage &&
                        ((e) => {
                          if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                            setOver(null);
                        })
                      }
                      onDrop={
                        onDropPage &&
                        ((e) => {
                          setOver(null);
                          const page = droppedPage(e);
                          if (!page) return;
                          e.preventDefault();
                          // Dropped on the project it is in: nothing moves.
                          if (page.project_id === p.id) return;
                          onDropPage(page, { id: p.id, name: p.name });
                        })
                      }
                    >
                      <SidebarMenuButton asChild isActive={isSelected} className={PROJ_ROW}>
                        <a
                          className="proj-link"
                          href={projectHref(p.id)}
                          aria-current={isSelected ? "true" : undefined}
                          onClick={(e) => onSelect(e, p.id)}
                        >
                          <Folder className="text-[var(--muted-foreground)]" aria-hidden="true" />
                          <span className="truncate">{p.name}</span>
                        </a>
                      </SidebarMenuButton>
                      <SidebarMenuAction
                        className={PROJ_TOGGLE}
                        aria-expanded={expanded}
                        aria-label={`${expanded ? "Hide" : "Show"} the pages of ${p.name}`}
                        onClick={() => onToggleProject(p.id)}
                      >
                        <ChevronDown className={chevron(!expanded)} aria-hidden="true" />
                      </SidebarMenuAction>
                      <SidebarMenuBadge className={cn("proj-count", COUNT)}>
                        <span aria-hidden="true">{p.total}</span>
                        <span className="sr-only">{plural(p.total, "open page")}</span>
                      </SidebarMenuBadge>
                      {expanded ? (
                        <SidebarMenuSub className={SUB}>
                          {p.rows.map((r) => (
                            <PageRow
                              key={r.id}
                              sub
                              row={r}
                              href={pageHref(r)}
                              currentId={currentId}
                              menu={pageMenu?.(r)}
                              movable={!!onDropPage}
                            />
                          ))}
                          {p.next ? <LoadMore onMore={() => onMore(p.id)} /> : null}
                        </SidebarMenuSub>
                      ) : null}
                    </SidebarMenuItem>
                  );
                })}
                {projects.items.length === 0 ? (
                  <li className="side-empty px-2 py-1 text-sm text-muted-foreground">
                    {projects.total === 0 ? (
                      <>
                        No projects yet. Open a page with <code>austere-axi open &lt;file&gt;</code>
                        .
                      </>
                    ) : (
                      "No project has open pages."
                    )}
                  </li>
                ) : null}
                {projects.total > 0 ? (
                  <SidebarMenuItem>
                    <SidebarMenuButton asChild className={cn("all-projects", MORE, "pl-2")}>
                      <a href={allHref} onClick={onAll}>
                        All {plural(projects.total, "project")}
                      </a>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ) : null}
              </>
            ) : status === "error" ? (
              <li>
                <Alert variant="destructive" className="px-3 py-2">
                  <AlertTitle>Could not load projects</AlertTitle>
                  <AlertDescription>
                    <p>Could not reach austere-axi.</p>
                    {onRetry ? (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="mt-2"
                        onClick={onRetry}
                      >
                        Retry
                      </Button>
                    ) : null}
                  </AlertDescription>
                </Alert>
              </li>
            ) : (
              <li role="status" aria-busy="true" className="flex flex-col gap-1">
                <span className="sr-only">Loading projects</span>
                {[0, 1, 2].map((i) => (
                  <SidebarMenuSkeleton key={i} />
                ))}
              </li>
            )}
          </SidebarMenu>
        </SidebarGroupContent>
      )}
    </SidebarGroup>
  );
}

/** The name of the group of pages on austere cloud, in the sidebar and in Pages. */
export const CLOUD_GROUP = "On austere cloud";

/** A cloud page's name in a row. */
export const cloudTitle = (p: Pick<CloudPage, "title">): string =>
  p.title?.trim() || "Untitled page";

/** What a cloud page's link says of itself to a screen reader, after its title: it leaves the hub. */
export const CLOUD_OPENS = "opens on austere cloud, in a new tab";

/**
 * Whether the group is drawn. Not while cloud features are off or this machine is signed out, and not when the account
 * has no page besides the ones here. A state this build does not know is drawn as the service not reached.
 */
export const cloudShown = (c: CloudPagesResponse | null): c is CloudPagesResponse =>
  !!c && c.state !== "off" && c.state !== "signed_out" && (c.state !== "ok" || c.pages.length > 0);

/** The group's one plain line when the service did not answer. */
export const CLOUD_UNREACHABLE = "Could not reach austere cloud.";

export interface CloudSectionProps {
  /** The server's answer (GET /hub/api/cloud/pages); null until there is one. */
  cloud: CloudPagesResponse | null;
  collapsed?: boolean;
  onToggle?(): void;
}

/**
 * A cloud page's row: the sidebar's 29px row, a cloud where a local page has its status, and no time (the service has
 * none). Its tooltip is the expiry, which Pages shows in the row.
 */
function CloudPageRow({ p }: { p: CloudPage }): ReactElement {
  const expires = p.public
    ? "Public: does not expire"
    : p.expires_at != null
      ? expiryNote(p.expires_at)
      : undefined;
  return (
    <SidebarMenuItem className="cloud-page">
      <SidebarMenuButton asChild className={ROW}>
        {/* Another origin, which refuses a frame: a link out, as the hub's other outside links are. */}
        <a href={p.url} target="_blank" rel="noopener noreferrer" title={expires}>
          <Cloud className="text-[var(--muted-foreground)]" aria-hidden="true" />
          <span className="truncate">{cloudTitle(p)}</span>
          <span className="ml-auto grid shrink-0 text-[var(--faint-foreground)]" aria-hidden="true">
            <ExternalLink className="size-3" />
          </span>
          <span className="sr-only"> ({CLOUD_OPENS})</span>
        </a>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/**
 * The account's pages on austere cloud that are not pages of this hub, under the local lists: 5, then the rest on
 * request. The service tells nothing of unread notes, so a row has no status and the section no count.
 */
export function CloudSection({
  cloud,
  collapsed = false,
  onToggle,
}: CloudSectionProps): ReactElement | null {
  const [all, setAll] = useState(false);
  if (!cloudShown(cloud)) return null;
  const ok = cloud.state === "ok";
  const rows = all ? cloud.pages : cloud.pages.slice(0, SIDE_PAGES);
  const more = cloud.pages.length - rows.length;
  return (
    <SidebarGroup className={cn("cloud-side", GROUP)} role="group" aria-label={CLOUD_GROUP}>
      <SidebarGroupLabel
        className={HEAD}
        title={
          cloud.account
            ? `Pages of ${cloud.account} on austere cloud that are not on this computer`
            : undefined
        }
      >
        <SectionToggle label={CLOUD_GROUP} collapsed={collapsed} onToggle={onToggle}>
          {CLOUD_GROUP}
        </SectionToggle>
      </SidebarGroupLabel>
      {collapsed ? null : (
        <SidebarGroupContent>
          {ok ? (
            <SidebarMenu className="gap-0">
              {rows.map((p) => (
                <CloudPageRow key={p.id} p={p} />
              ))}
              {more > 0 ? (
                <SidebarMenuItem>
                  <SidebarMenuButton asChild className={cn("show-more", MORE)}>
                    <button
                      type="button"
                      onClick={(e) => {
                        // The button goes with the click: the first row it brought takes the keyboard.
                        const menu = e.currentTarget.closest("ul");
                        setAll(true);
                        requestAnimationFrame(() =>
                          menu?.querySelectorAll<HTMLElement>(".cloud-page a")[SIDE_PAGES]?.focus(),
                        );
                      }}
                    >
                      Show {more} more
                    </button>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ) : null}
            </SidebarMenu>
          ) : (
            <p className="cloud-note px-2 py-1 text-sm text-muted-foreground">
              {CLOUD_UNREACHABLE}
            </p>
          )}
        </SidebarGroupContent>
      )}
    </SidebarGroup>
  );
}

export interface LocalSideProps {
  /** The Cards row, above the Inbox. */
  cards: { href: string; onClick?(e: MouseEvent): void };
  /** The First mate row (the chat), under Cards. */
  chat: { href: string; onClick?(e: MouseEvent): void };
  allPages: AllPagesRowProps;
  /** The Pinned section, between the All pages row and the projects. */
  pinned: PinnedSectionProps;
  /** Settings in the footer; its count is `counts.settings`. */
  settings: { href: string; onClick?(e: MouseEvent): void };
  projects: ProjectsSectionProps;
  /** The pages on austere cloud, under the local lists; none where the page has not read them. */
  cloud?: CloudSectionProps;
}

const isCurrent = (p: ShellPage, id: string | undefined): boolean =>
  !!id && (p.id === id || p.open_id === id || p.copies.some((c) => c.id === id));

const hubOpen = (p: { open_id: string }): string => `/hub/open/${p.open_id}`;

/** A project's pages in the sidebar: the first 5, as the hub lists them, and the page open now if it is further down. */
const SIDE_PAGES = 5;
const firstPages = (list: readonly ShellPage[], currentId: string | undefined): ShellPage[] => {
  const head = list.slice(0, SIDE_PAGES);
  const here = list.slice(SIDE_PAGES).find((pg) => isCurrent(pg, currentId));
  return here ? [...head, here] : head;
};

/** A list page as a sidebar row (`PageRow`): the cloud's sidebar draws its pages as the hub's. */
const sideRow = (p: ShellPage): SidebarRow => ({
  id: p.id,
  open_id: p.open_id,
  title: titleOf(p),
  rel_path: p.rel_path,
  project_id: p.project_id,
  project: p.project,
  activity: p.activity,
  group: p.group,
  reason: sidebarReason(p),
  failed: p.failed > 0,
  run_active: p.run_active,
  unseen_version: p.changed > 0,
});

export function ProjectsSidebar({
  projects,
  pages,
  selected,
  collapsed,
  projectHref,
  allHref,
  onSelect,
  onToggle,
  pageHref = hubOpen,
  currentId,
  status = "ready",
  onRetry,
  empty,
  service = "austere-axi",
  pageMenu,
}: ProjectsSidebarProps): ReactElement {
  const byProject = new Map<string, ShellPage[]>();
  for (const p of pages) {
    let list = byProject.get(p.project_id ?? "");
    if (!list) byProject.set(p.project_id ?? "", (list = []));
    list.push(p);
  }
  const shown = projects.filter((p) => p.pages > 0 || selected === p.id || selected === p.name);
  return (
    <SidebarGroup className={GROUP}>
      <SidebarGroupLabel className={HEAD}>
        <span>Projects</span>
      </SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu className="projects gap-0">
          {shown.length ? (
            <>
              {shown.map((p) => {
                const isSelected = selected === p.id || selected === p.name;
                const expanded = !collapsed.includes(p.id);
                const list = byProject.get(p.id) ?? [];
                const rows = firstPages(list, currentId);
                const holdsCurrent = !expanded && list.some((pg) => isCurrent(pg, currentId));
                return (
                  <SidebarMenuItem key={p.id} className="proj">
                    <SidebarMenuButton
                      asChild
                      isActive={isSelected || holdsCurrent}
                      className={PROJ_ROW}
                    >
                      <a
                        className="proj-link"
                        href={projectHref(p.id)}
                        // Its folders; the cloud's projects have none: the whole name, which the row may cut.
                        title={p.roots.join("\n") || p.name}
                        aria-current={isSelected ? "true" : undefined}
                        onClick={(e) => onSelect(e, p.id)}
                      >
                        <Folder className="text-[var(--muted-foreground)]" aria-hidden="true" />
                        <span className="truncate">{p.name}</span>
                      </a>
                    </SidebarMenuButton>
                    <SidebarMenuAction
                      className={PROJ_TOGGLE}
                      aria-expanded={expanded}
                      aria-label={`${expanded ? "Hide" : "Show"} the pages of ${p.name}`}
                      onClick={() => onToggle(p.id)}
                    >
                      <ChevronDown className={chevron(!expanded)} aria-hidden="true" />
                    </SidebarMenuAction>
                    <SidebarMenuBadge className={cn("proj-count", COUNT)}>
                      <span aria-hidden="true">{p.pages}</span>
                      <span className="sr-only">{plural(p.pages, "page")}</span>
                    </SidebarMenuBadge>
                    {expanded && rows.length ? (
                      <SidebarMenuSub className={SUB}>
                        {rows.map((pg) => (
                          <PageRow
                            key={pg.id}
                            sub
                            row={sideRow(pg)}
                            href={pageHref(pg)}
                            // The row of the page open now, or of the page it is a copy of (as `holdsCurrent`).
                            currentId={isCurrent(pg, currentId) ? pg.id : undefined}
                            menu={pageMenu?.(pg)}
                          />
                        ))}
                        {list.length > rows.length ? (
                          <SidebarMenuSubItem>
                            <SidebarMenuSubButton
                              asChild
                              className={cn("more-pages", MORE, "translate-x-0 pl-[52px]")}
                            >
                              <a href={projectHref(p.id)} onClick={(e) => onSelect(e, p.id)}>
                                Show {list.length - rows.length} more
                              </a>
                            </SidebarMenuSubButton>
                          </SidebarMenuSubItem>
                        ) : null}
                      </SidebarMenuSub>
                    ) : null}
                  </SidebarMenuItem>
                );
              })}
              <SidebarMenuItem>
                <SidebarMenuButton asChild className={cn("all-projects", MORE, "pl-2")}>
                  <a href={allHref} onClick={(e) => onSelect(e, "")}>
                    All projects
                  </a>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </>
          ) : status === "loading" ? (
            <li role="status" aria-busy="true" className="flex flex-col gap-1">
              <span className="sr-only">Loading projects</span>
              {[0, 1, 2].map((i) => (
                <SidebarMenuSkeleton key={i} />
              ))}
            </li>
          ) : status === "error" ? (
            <li>
              <Alert variant="destructive" className="px-3 py-2">
                <AlertTitle>Could not load projects</AlertTitle>
                <AlertDescription>
                  <p>Could not reach {service}.</p>
                  {onRetry ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="mt-2"
                      onClick={onRetry}
                    >
                      Retry
                    </Button>
                  ) : null}
                </AlertDescription>
              </Alert>
            </li>
          ) : (
            <li className="side-empty px-2 py-1 text-sm text-muted-foreground">
              {empty ?? (
                <>
                  No projects yet. Open a page with <code>austere-axi open &lt;file&gt;</code>.
                </>
              )}
            </li>
          )}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

/** The sidebar's own fold button, in its top row (on a phone it closes the drawer). The view's header opens it again. */
function CollapseButton(): ReactElement {
  const { isMobile, toggleSidebar } = useSidebar();
  const label = isMobile ? "Close the sidebar" : "Collapse sidebar";
  return (
    <button
      type="button"
      className={cn("side-collapse", ICON_BTN, PHONE_ROW_BTN)}
      aria-controls="side"
      aria-expanded="true"
      aria-label={label}
      title={label}
      onClick={toggleSidebar}
    >
      <PanelLeft className="size-4" aria-hidden="true" />
    </button>
  );
}

/** The sidebar's search box (Ctrl K); the page decides what typing and submitting do. Its text never wraps. */
export function SearchField(props: ComponentProps<typeof SidebarInput>): ReactElement {
  return (
    <div className="relative">
      <Search
        className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-[var(--muted-foreground)]"
        aria-hidden="true"
      />
      <SidebarInput
        type="search"
        name="q"
        className="h-[30px] rounded-md border-[var(--border-subtle)] bg-transparent pr-14 pl-7 text-sm text-ellipsis text-[var(--sidebar-foreground)] shadow-none transition-colors duration-(--dur-hover) placeholder:text-[var(--muted-foreground)] hover:border-[var(--border-strong)] hover:bg-[var(--sidebar-accent)] max-xs:text-[16px] dark:bg-transparent [&::-webkit-search-cancel-button]:hidden"
        placeholder="Search pages, parts"
        aria-label="Search pages and parts"
        aria-keyshortcuts="Control+K Meta+K"
        autoComplete="off"
        {...props}
      />
      <kbd
        className="pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2 rounded-[calc(var(--radius)*0.5)] border border-[var(--border-strong)] bg-[var(--card)] px-[5px] font-sans text-2xs leading-4 whitespace-nowrap text-[var(--muted-foreground)]"
        aria-hidden="true"
      >
        {SEARCH_KEYS}
      </kbd>
    </div>
  );
}

/** Apple platforms say ⌘K for the search; the others Ctrl K. */
const SEARCH_KEYS =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform)
    ? "⌘K"
    : "Ctrl K";

export interface AppSidebarProps {
  /** The build's version, in the name's tooltip; "" where the page does not know it. */
  version: string;
  /** The view the page is on; "" where there is none (the review page). */
  view: View | "";
  viewHref(view: NavView): string;
  onView?(e: MouseEvent, view: NavView): void;
  /** The views listed; the local hub's by default. */
  views?: typeof VIEWS;
  /** The views stay in the phone's drawer: the page has no tab bar to hold them (the review page on austere-cloud). */
  phoneViews?: boolean;
  /** The name beside the mark and where it goes; the local hub's by default. */
  brand?: { name: string; href: string };
  /** Below the projects: the account, on austere-cloud. */
  footer?: ReactNode;
  /** Pages that need the owner (Inbox) and people waiting for access (Settings). */
  counts: { inbox: number; settings: number };
  /** The search box: a live one on the hub, a form to the hub's search on the review page. */
  search: ReactNode;
  /** The Inbox section above the projects; none where the server has no sidebar route (austere cloud). */
  inbox?: InboxSectionProps;
  projects: ProjectsSidebarProps;
  /** The local server's sidebar: no views list; Inbox, Pinned, the projects the server sends, All pages, Settings in the footer. */
  local?: LocalSideProps;
  /**
   * The sun/moon switch beside the fold button, where the page's service keeps the viewer's theme (serviceKeepsTheme):
   * the local server, and austere-cloud. `onFail` says a refused save where the page speaks (toast, banner).
   */
  themeSwitch?: { onFail(text: string): void };
}

const needsTitle = (n: number): string => `${plural(n, "page needs", "pages need")} you`;
const waitingTitle = (n: number): string => `${plural(n, "person asks", "people ask")} for access`;

/** The one sidebar of both surfaces: name and search, the views, then the projects. On the page background, 240px. */
export function AppSidebar({
  version,
  view,
  viewHref,
  onView,
  counts,
  search,
  inbox,
  projects,
  views = VIEWS,
  phoneViews = false,
  brand = { name: "austere-axi", href: "/?view=cards" },
  footer,
  local,
  themeSwitch,
}: AppSidebarProps): ReactElement {
  return (
    <Sidebar
      id="side"
      aria-label="Sidebar"
      role="complementary"
      className="side group-data-[side=left]:border-r-0"
    >
      <SidebarHeader className="gap-0 px-2 pt-2 pb-0">
        <div className="brand flex h-9 items-center gap-2 px-2 text-title font-semibold max-sm:h-11">
          <LogoMark />
          <a
            href={brand.href}
            title={version ? `${brand.name} ${version}` : undefined}
            className="min-w-0 flex-1 truncate text-[var(--foreground)] hover:text-[var(--foreground)]"
          >
            {brand.name}
          </a>
          {themeSwitch ? (
            <ThemeSwitch className={cn(ICON_BTN, PHONE_ROW_BTN)} onFail={themeSwitch.onFail} />
          ) : null}
          <CollapseButton />
        </div>
        {/* Flush under the 36px brand row, the Inbox head straight after it (Sidebar, PhoneDrawer). */}
        <div>{search}</div>
      </SidebarHeader>
      <SidebarContent className="side-lists gap-3 px-2 pb-6 [mask-image:linear-gradient(to_bottom,#000_calc(100%-28px),transparent)]">
        {local ? (
          <>
            <CardsRow cards={local.cards} chat={local.chat} view={view ?? ""} />
            {inbox ? <InboxSection {...inbox} current={view === "inbox"} /> : null}
            <PinnedSection {...local.pinned} />
            <ProjectsSection {...local.projects} />
            <AllPagesRow
              {...local.allPages}
              active={view === "pages" && !local.projects.selected}
            />
            {local.cloud ? <CloudSection {...local.cloud} /> : null}
          </>
        ) : (
          <>
            {/* A phone has the views in its tab bar (the hub); the drawer keeps search and projects. */}
            <SidebarMenu
              className={cn("views gap-0", !phoneViews && "max-xs:hidden")}
              aria-label="Views"
            >
              {views.map((v) => {
                const n =
                  v.id === "inbox" ? counts.inbox : v.id === "settings" ? counts.settings : 0;
                return (
                  <SidebarMenuItem key={v.id}>
                    <SidebarMenuButton asChild isActive={view === v.id} className={ROW}>
                      <a
                        href={viewHref(v.id)}
                        data-view={v.id}
                        aria-current={view === v.id ? "page" : undefined}
                        onClick={onView && ((e) => onView(e, v.id))}
                      >
                        <Icon name={v.icon} cls="text-[var(--muted-foreground)]" />
                        <span className="label">{v.label}</span>
                      </a>
                    </SidebarMenuButton>
                    {n ? (
                      <SidebarMenuBadge className={cn("count need top-[6.5px] right-2 h-4", PILL)}>
                        <span aria-hidden="true">{n}</span>
                        <span className="sr-only">
                          {v.id === "inbox" ? needsTitle(n) : waitingTitle(n)}
                        </span>
                      </SidebarMenuBadge>
                    ) : null}
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
            {inbox ? <InboxSection {...inbox} current={view === "inbox"} /> : null}
            <ProjectsSidebar {...projects} />
          </>
        )}
      </SidebarContent>
      {local ? (
        <SidebarFooter className="settings-foot gap-0 border-t border-[var(--border-subtle)] p-0">
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                asChild
                isActive={view === "settings"}
                className="h-11 gap-2 rounded-none px-4 text-sm text-[var(--sidebar-foreground)] transition-colors duration-(--dur-hover) hover:bg-[var(--sidebar-accent)] hover:text-[var(--sidebar-accent-foreground)] data-[active=true]:bg-[var(--sidebar-accent)] data-[active=true]:font-normal data-[active=true]:text-[var(--sidebar-accent-foreground)]"
              >
                <a
                  href={local.settings.href}
                  data-view="settings"
                  aria-current={view === "settings" ? "page" : undefined}
                  onClick={local.settings.onClick}
                >
                  <Settings />
                  <span className="label">Settings</span>
                </a>
              </SidebarMenuButton>
              {counts.settings ? (
                <SidebarMenuBadge className={cn("count need top-[14px] right-4 h-4", PILL)}>
                  <span aria-hidden="true">{counts.settings}</span>
                  <span className="sr-only">{waitingTitle(counts.settings)}</span>
                </SidebarMenuBadge>
              ) : null}
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      ) : footer ? (
        <SidebarFooter className="border-t border-[var(--border-subtle)] p-3">
          {footer}
        </SidebarFooter>
      ) : null}
    </Sidebar>
  );
}

/** Phones: the views as a tab bar along the bottom; the drawer keeps search and projects. Same props as AppSidebar's views. */
export function TabBar({
  view,
  viewHref,
  onView,
  counts,
  views = VIEWS,
}: Pick<AppSidebarProps, "view" | "viewHref" | "onView" | "counts" | "views">): ReactElement {
  return (
    <nav
      aria-label="Views"
      className="tabbar fixed inset-x-0 bottom-0 z-15 hidden h-(--tabbar-h) border-t border-[var(--border-subtle)] bg-[var(--page)] px-2 pt-1 pb-[max(20px,env(safe-area-inset-bottom))] max-xs:flex"
    >
      {views.map((v) => {
        const n = v.id === "inbox" ? counts.inbox : v.id === "settings" ? counts.settings : 0;
        return (
          <a
            key={v.id}
            href={viewHref(v.id)}
            data-view={v.id}
            aria-current={view === v.id ? "page" : undefined}
            onClick={onView && ((e) => onView(e, v.id))}
            className="group relative flex min-w-0 flex-1 flex-col items-center justify-center gap-[3px] text-2xs text-[var(--muted-foreground)] transition-colors duration-(--dur-hover) aria-[current=page]:text-[var(--foreground)]"
          >
            <TabIcon view={v.id} icon={v.icon} />
            <span className="label">{v.label}</span>
            {n ? (
              <span className={cn("count need absolute top-0.5 left-[calc(50%+6px)]", PILL)}>
                <span aria-hidden="true">{n}</span>
                <span className="sr-only">
                  {v.id === "inbox" ? needsTitle(n) : waitingTitle(n)}
                </span>
              </span>
            ) : null}
          </a>
        );
      })}
    </nav>
  );
}

/** The tab bar's icons, 20px: the inbox tray, the stacked pages, the gear; another view's own (the cloud's Shared). */
function TabIcon({ view, icon }: { view: NavView; icon: IconName }): ReactElement {
  const cls = "size-5";
  if (view === "pages") return <Files className={cls} aria-hidden="true" />;
  if (view === "settings") return <Settings className={cls} aria-hidden="true" />;
  if (view === "inbox") return <Inbox className={cls} aria-hidden="true" />;
  if (view === "cards") return <LayoutGrid className={cls} aria-hidden="true" />;
  if (view === "chat") return <MessageSquare className={cls} aria-hidden="true" />;
  return <Icon name={icon} size={20} width={1.8} />;
}
