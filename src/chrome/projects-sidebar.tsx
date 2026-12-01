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
  ProjectSummary,
  ShellPage,
  SidebarInbox,
  SidebarProjects,
  SidebarRow,
} from "../shared/hub-api.ts";
import { ChevronRight, Settings } from "lucide-react";
import { cn } from "cn";
import { middle, plural, since, titleOf } from "./format.ts";
import { Icon } from "./icon.tsx";
import { MenuRow } from "./page-menu.tsx";
import type { PageMenuItems } from "./page-menu.tsx";
import { VIEWS } from "./views.ts";
import type { NavView, SideStatus, View } from "./views.ts";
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
  /** Where "All" goes. */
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

const NeedsDot = (): ReactElement => (
  <span
    className="size-2 shrink-0 rounded-full bg-[var(--amber)]"
    role="img"
    aria-label="Needs you"
  />
);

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

/** The 16px status icon of a page row, in the sidebar and in the lists: failed, then needs you, then a run, then waiting on the agent, else quiet. */
export function StatusIcon({
  row,
}: {
  row: Pick<SidebarRow, "group" | "failed" | "run_active" | "reason">;
}): ReactElement {
  const label = REASONS[row.reason] ?? row.reason;
  const svg = "size-4 shrink-0";
  let glyph: ReactElement;
  if (row.failed) glyph = <Icon name="alert" size={16} cls="text-[var(--red)]" />;
  else if (row.group === "needs_you")
    glyph = (
      <svg className={svg} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="5" fill="var(--accent)" />
      </svg>
    );
  else if (row.run_active)
    glyph = (
      <svg
        className={`${svg} animate-spin motion-reduce:animate-none`}
        viewBox="0 0 16 16"
        fill="none"
        stroke="var(--green)"
        strokeWidth="1.8"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="5.5" opacity=".25" />
        <path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5" />
      </svg>
    );
  else if (row.group === "waiting_on_agent")
    glyph = (
      <svg className={svg} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="5" fill="none" stroke="var(--faint)" strokeWidth="1.5" />
        <path d="M8 3a5 5 0 0 1 0 10z" fill="var(--faint)" />
      </svg>
    );
  else
    glyph = (
      <svg className={svg} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="5" fill="none" stroke="var(--faint)" strokeWidth="1.5" />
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

function SectionToggle({
  label,
  collapsed,
  onToggle,
}: {
  label: string;
  collapsed: boolean;
  onToggle?(): void;
}): ReactElement | null {
  if (!onToggle) return null;
  return (
    <button
      type="button"
      className="section-toggle -ml-1 grid size-6 place-items-center rounded-md text-muted-foreground hover:text-foreground"
      aria-expanded={!collapsed}
      aria-label={`${collapsed ? "Show" : "Hide"} ${label}`}
      onClick={onToggle}
    >
      <ChevronRight className={`size-4 transition-transform ${collapsed ? "" : "rotate-90"}`} />
    </button>
  );
}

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
      className="inbox-row"
      name={row.title || row.rel_path}
      items={menu}
      drag={movable ? pageDrag(row) : undefined}
    >
      <Button asChild isActive={here} className="h-[29px] gap-2 px-2 text-sidebar-foreground">
        <a href={href} title={row.rel_path} aria-current={here ? "page" : undefined} {...drag}>
          <StatusIcon row={row} />
          <span className="truncate">{row.title || row.rel_path}</span>
          {row.unseen_version ? (
            <span
              className="unseen size-1.5 shrink-0 rounded-full bg-[var(--accent)]"
              role="img"
              aria-label="A version you have not opened"
            />
          ) : null}
          <time
            dateTime={new Date(row.activity).toISOString()}
            className="ml-auto shrink-0 text-xs text-[var(--faint)] md:group-focus-within/row:invisible md:group-hover/row:invisible md:group-has-[[data-state=open]]/row:invisible max-md:mr-6"
          >
            {since(row.activity)}
          </time>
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
}: InboxSectionProps): ReactElement {
  const more = inbox.total - inbox.rows.length;
  return (
    <SidebarGroup className="inbox-side" role="group" aria-label="Inbox">
      <SidebarGroupLabel className="justify-between">
        <span className="flex items-center">
          <SectionToggle label="Inbox" collapsed={collapsed} onToggle={onToggle} />
          <span className="tracking-wider uppercase">
            Inbox
            {needsYou ? (
              <span className="ml-2 tracking-normal normal-case text-[var(--accent)]">
                {needsYou}
                <span className="sr-only"> need you</span>
              </span>
            ) : null}
          </span>
        </span>
        <a
          className="archive-link grid size-6 place-items-center rounded-md text-muted-foreground hover:text-foreground"
          href={archivedHref}
          aria-label="Archived pages"
          title="Archived pages"
          onClick={onArchived}
        >
          <Icon name="archive" size={14} width={1.8} />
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
                <SidebarMenuButton
                  asChild
                  className="show-more h-[29px] px-2 text-muted-foreground"
                >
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
            "data-[drop=before]:shadow-[inset_0_2px_0_var(--accent)] data-[drop=after]:shadow-[inset_0_-2px_0_var(--accent)]",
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
    <SidebarGroup className="pinned-side" role="group" aria-label="Pinned">
      <SidebarGroupLabel>
        <SectionToggle label="Pinned" collapsed={collapsed} onToggle={onToggle} />
        <span className="tracking-wider uppercase">Pinned</span>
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

/** "All pages" and how many: opens the Pages view. */
function AllPagesRow({
  count,
  href,
  onClick,
  active,
}: AllPagesRowProps & { active: boolean }): ReactElement {
  return (
    <SidebarGroup className="all-pages py-0">
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton asChild isActive={active} className="text-sidebar-foreground">
            <a
              href={href}
              data-view="pages"
              aria-current={active ? "page" : undefined}
              onClick={onClick}
            >
              <Icon name="file" />
              <span className="label">All pages</span>
            </a>
          </SidebarMenuButton>
          {count != null ? (
            <SidebarMenuBadge className="count text-[var(--faint)]">{count}</SidebarMenuBadge>
          ) : null}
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
      <SidebarMenuSubButton asChild className="load-more h-[29px] px-2 text-muted-foreground">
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
    <SidebarGroup className="projects-side" role="group" aria-label="Projects">
      <SidebarGroupLabel>
        <SectionToggle label="Projects" collapsed={collapsed} onToggle={onToggle} />
        <span className="tracking-wider uppercase">Projects</span>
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
                      className="proj rounded-md data-[drop=over]:bg-sidebar-accent data-[drop=over]:outline data-[drop=over]:outline-[var(--accent)]"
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
                      <SidebarMenuButton
                        asChild
                        isActive={isSelected}
                        className="ml-7 w-[calc(100%-1.75rem)] pl-2 text-sidebar-foreground"
                      >
                        <a
                          className="proj-link"
                          href={projectHref(p.id)}
                          aria-current={isSelected ? "true" : undefined}
                          onClick={(e) => onSelect(e, p.id)}
                        >
                          <span className="truncate">{p.name}</span>
                        </a>
                      </SidebarMenuButton>
                      <SidebarMenuAction
                        className="proj-toggle top-1 left-0.5 right-auto size-6 w-6 after:hidden"
                        aria-expanded={expanded}
                        aria-label={`${expanded ? "Hide" : "Show"} the pages of ${p.name}`}
                        onClick={() => onToggleProject(p.id)}
                      >
                        <ChevronRight
                          className={`transition-transform ${expanded ? "rotate-90" : ""}`}
                        />
                      </SidebarMenuAction>
                      <SidebarMenuBadge className="proj-count text-[var(--faint)]">
                        <span aria-hidden="true">{p.total}</span>
                        <span className="sr-only">{plural(p.total, "open page")}</span>
                      </SidebarMenuBadge>
                      {expanded ? (
                        <SidebarMenuSub className="proj-pages mr-0 gap-0 pr-0">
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
                    <SidebarMenuButton
                      asChild
                      className="all-projects h-[29px] px-2 text-muted-foreground"
                    >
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

export interface LocalSideProps {
  allPages: AllPagesRowProps;
  /** The Pinned section, between the All pages row and the projects. */
  pinned: PinnedSectionProps;
  /** Settings in the footer; its count is `counts.settings`. */
  settings: { href: string; onClick?(e: MouseEvent): void };
  projects: ProjectsSectionProps;
}

const isCurrent = (p: ShellPage, id: string | undefined): boolean =>
  !!id && (p.id === id || p.open_id === id || p.copies.some((c) => c.id === id));

const hubOpen = (p: { open_id: string }): string => `/hub/open/${p.open_id}`;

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
    <SidebarGroup>
      <SidebarGroupLabel className="justify-between">
        <span className="tracking-wider uppercase">Projects</span>
        <a
          className="all-projects text-primary normal-case tracking-normal"
          href={allHref}
          hidden={!selected}
          onClick={(e) => onSelect(e, "")}
        >
          All
        </a>
      </SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu className="projects">
          {shown.length ? (
            shown.map((p) => {
              const isSelected = selected === p.id || selected === p.name;
              const expanded = !collapsed.includes(p.id);
              const list = byProject.get(p.id) ?? [];
              const holdsCurrent = !expanded && list.some((pg) => isCurrent(pg, currentId));
              return (
                <SidebarMenuItem key={p.id} className="proj">
                  <SidebarMenuButton
                    asChild
                    isActive={isSelected || holdsCurrent}
                    className="ml-7 w-[calc(100%-1.75rem)] pl-2 text-sidebar-foreground"
                  >
                    <a
                      className="proj-link"
                      href={projectHref(p.id)}
                      title={p.roots.join("\n")}
                      aria-current={isSelected ? "true" : undefined}
                      onClick={(e) => onSelect(e, p.id)}
                    >
                      <span className="truncate">{p.name}</span>
                    </a>
                  </SidebarMenuButton>
                  <SidebarMenuAction
                    className="proj-toggle top-1 left-0.5 right-auto size-6 w-6 after:hidden"
                    aria-expanded={expanded}
                    aria-label={`${expanded ? "Hide" : "Show"} the pages of ${p.name}`}
                    onClick={() => onToggle(p.id)}
                  >
                    <ChevronRight
                      className={`transition-transform ${expanded ? "rotate-90" : ""}`}
                    />
                  </SidebarMenuAction>
                  {p.unanswered ? (
                    <SidebarMenuBadge className={p.needs_you ? "text-[var(--amber)]" : undefined}>
                      <span aria-hidden="true">{p.unanswered}</span>
                      <span className="sr-only">{plural(p.unanswered, "unanswered note")}</span>
                    </SidebarMenuBadge>
                  ) : p.needs_you ? (
                    <SidebarMenuBadge>
                      <NeedsDot />
                    </SidebarMenuBadge>
                  ) : null}
                  {expanded && list.length ? (
                    <SidebarMenuSub className="proj-pages">
                      {list.map((pg) => {
                        const here = isCurrent(pg, currentId);
                        return (
                          <MenuRow
                            key={pg.id}
                            as={SidebarMenuSubItem}
                            name={titleOf(pg)}
                            items={pageMenu?.(pg)}
                          >
                            <SidebarMenuSubButton
                              asChild
                              isActive={here}
                              className={cn(
                                pg.needs_you && "need text-foreground",
                                pageMenu && "pr-7",
                              )}
                            >
                              <a
                                href={pageHref(pg)}
                                title={pg.rel_path}
                                aria-current={here ? "page" : undefined}
                              >
                                <span className="pg-title truncate">{titleOf(pg)}</span>
                                {pg.needs_you ? (
                                  <NeedsDot />
                                ) : pg.unanswered ? (
                                  <span className="ml-auto text-2xs text-muted-foreground">
                                    <span aria-hidden="true">{pg.unanswered}</span>
                                    <span className="sr-only">
                                      {plural(pg.unanswered, "unanswered note")}
                                    </span>
                                  </span>
                                ) : null}
                              </a>
                            </SidebarMenuSubButton>
                            {pg.copies.length > 1 ? (
                              <div className="mini-chips flex flex-wrap gap-1.5 py-0.5">
                                {pg.copies.map((c) => (
                                  <a
                                    key={c.id}
                                    className={`mini-chip inline-flex min-h-6 items-center rounded-sm border px-2 font-mono text-2xs ${c.unanswered ? "waiting border-[var(--amber-pill)] text-[var(--amber)]" : "text-muted-foreground"}`}
                                    href={pageHref({ open_id: c.id })}
                                    title={`${c.label} · ${c.file}`}
                                  >
                                    {middle(c.label, 18)}
                                  </a>
                                ))}
                              </div>
                            ) : null}
                          </MenuRow>
                        );
                      })}
                    </SidebarMenuSub>
                  ) : null}
                </SidebarMenuItem>
              );
            })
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

/** The austere-axi mark: decorative, the name beside it is the link's text. */
function LogoMark(): ReactElement {
  return (
    <svg className="logo shrink-0" width="24" height="24" viewBox="0 0 32 32" aria-hidden="true">
      <rect className="fill-[var(--surface)]" width="32" height="32" rx="7" />
      <rect
        className="fill-none stroke-[var(--line-3)]"
        x="1"
        y="1"
        width="30"
        height="30"
        rx="6"
      />
      <path
        className="fill-none stroke-[var(--accent)] stroke-[2.6] [stroke-linecap:round] [stroke-linejoin:round]"
        d="M9 23 16 8l7 15M11.5 18h9"
      />
    </svg>
  );
}

/** The sidebar's search box; the page decides what typing and submitting do. */
export function SearchField(props: ComponentProps<typeof SidebarInput>): ReactElement {
  return (
    <div className="relative">
      <Icon
        name="search"
        size={15}
        width={1.8}
        cls="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
      />
      <SidebarInput
        type="search"
        name="q"
        className="pl-8"
        placeholder="Search pages, parts"
        aria-label="Search pages and parts"
        autoComplete="off"
        {...props}
      />
    </div>
  );
}

export interface AppSidebarProps {
  /** The build's version, shown beside the name; "" where the page does not know it. */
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
  /** The local server's sidebar: no views list; All pages after the Inbox, the projects the server sends, Settings in the footer. */
  local?: LocalSideProps;
}

const needsTitle = (n: number): string => `${plural(n, "page needs", "pages need")} you`;
const waitingTitle = (n: number): string => `${plural(n, "person asks", "people ask")} for access`;

/** The one sidebar of both surfaces: name and search, the views, then the projects. */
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
  brand = { name: "austere-axi", href: "/?view=inbox" },
  footer,
  local,
}: AppSidebarProps): ReactElement {
  return (
    <Sidebar id="side" aria-label="Sidebar" role="complementary" className="side">
      <SidebarHeader className="gap-3 p-3">
        <div className="brand flex items-center gap-2 px-2">
          <LogoMark />
          <a href={brand.href} className="flex-1 text-sm font-semibold text-foreground">
            {brand.name}
          </a>
          {version ? (
            <small className="font-mono text-2xs text-[var(--faint)]">{version}</small>
          ) : null}
        </div>
        {search}
      </SidebarHeader>
      <SidebarContent className="px-1">
        {local ? (
          <>
            {inbox ? <InboxSection {...inbox} /> : null}
            <AllPagesRow
              {...local.allPages}
              active={view === "pages" && !local.projects.selected}
            />
            <PinnedSection {...local.pinned} />
            <ProjectsSection {...local.projects} />
          </>
        ) : (
          <>
            {/* A phone has the views in its tab bar (the hub); the drawer keeps search and projects. */}
            <SidebarMenu className={cn("views", !phoneViews && "max-xs:hidden")} aria-label="Views">
              {views.map((v) => {
                const n =
                  v.id === "inbox" ? counts.inbox : v.id === "settings" ? counts.settings : 0;
                return (
                  <SidebarMenuItem key={v.id}>
                    <SidebarMenuButton
                      asChild
                      isActive={view === v.id}
                      className="text-sidebar-foreground"
                    >
                      <a
                        href={viewHref(v.id)}
                        data-view={v.id}
                        aria-current={view === v.id ? "page" : undefined}
                        onClick={onView && ((e) => onView(e, v.id))}
                      >
                        <Icon name={v.icon} />
                        <span className="label">{v.label}</span>
                      </a>
                    </SidebarMenuButton>
                    {n ? (
                      <SidebarMenuBadge className="count need rounded-full bg-[var(--amber-pill)] px-2 text-[var(--amber)]">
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
            {inbox ? <InboxSection {...inbox} /> : null}
            <ProjectsSidebar {...projects} />
          </>
        )}
      </SidebarContent>
      {local ? (
        <SidebarFooter className="settings-foot border-t border-sidebar-border p-2">
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                asChild
                isActive={view === "settings"}
                className="text-sidebar-foreground"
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
                <SidebarMenuBadge className="count need rounded-full bg-[var(--amber-pill)] px-2 text-[var(--amber)]">
                  <span aria-hidden="true">{counts.settings}</span>
                  <span className="sr-only">{waitingTitle(counts.settings)}</span>
                </SidebarMenuBadge>
              ) : null}
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      ) : footer ? (
        <SidebarFooter className="border-t border-sidebar-border p-3">{footer}</SidebarFooter>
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
      className="fixed inset-x-0 bottom-0 z-15 hidden border-t border-[var(--line)] bg-[var(--bg-2)] px-1.5 pt-1.5 pb-[calc(var(--spacing)*2.5+env(safe-area-inset-bottom))] max-xs:flex"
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
            className="group relative flex min-h-12 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-md text-2xs font-medium text-muted-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground"
          >
            <Icon
              name={v.icon}
              size={20}
              width={1.8}
              cls="group-aria-[current=page]:text-primary"
            />
            <span className="label">{v.label}</span>
            {n ? (
              <span className="count need absolute top-1 left-[calc(50%+var(--spacing)*1.5)] min-w-5 rounded-full bg-[var(--amber-pill)] px-1 text-center text-2xs leading-4 font-semibold text-[var(--amber)]">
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
