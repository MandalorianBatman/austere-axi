// austere cloud's sidebar (the local hub and the owner's review pages have the top bar, top-bar.tsx): the views, then
// every project with its pages, foldable. shadcn's Sidebar parts, so it must sit inside a <SidebarProvider>; the rest
// is props (data in, callbacks out; no store, no page globals). The phone's tab bar and the pages' status icon, which
// the local hub shares, are here too.
import type { ComponentProps, MouseEvent, ReactElement, ReactNode } from "react";
import type { ProjectSummary, ShellPage, SidebarRow } from "../shared/hub-api.ts";
import {
  ChevronDown,
  Ellipsis,
  Files,
  Folder,
  Inbox,
  MessageSquare,
  PanelLeft,
  Search,
  Settings,
} from "lucide-react";
import { cn } from "cn";
import { sidebarReason } from "../shared/hub-reason.ts";
import { plural, since, titleOf } from "./format.ts";
import { Icon } from "./icon.tsx";
import { LogoMark } from "./logo-mark.tsx";
import { ThemeSwitch } from "./theme-switch.tsx";
import { ViewsMenu } from "./views-menu.tsx";
import { MENU_VIEWS } from "./views.ts";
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
  /** Where a page opens. */
  pageHref(page: { open_id: string }): string;
  /** The page open now (the review page): the id of any of its copies. It is marked, and its project too while folded. */
  currentId?: string;
  /** Whether the lists are on their way or could not be read; with projects already shown, an error is not shown. */
  status?: SideStatus;
  /** Read the lists again (the error's Retry). */
  onRetry?(): void;
  /** What the sidebar says with no project. */
  empty: ReactNode;
  /** What could not be reached, in the error's words. */
  service: string;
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
 * The 16px status icon of a page row, in the cloud's sidebar and in the hub's lists: failed (a red ring with "!"), then needs you (an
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

/** A sidebar row: 29px, 13px, the hover and the current page on --secondary. */
const ROW =
  "h-[29px] gap-2 rounded-sm px-2 text-sm text-[var(--secondary-foreground)] transition-colors duration-(--dur-hover) hover:bg-[var(--secondary)] hover:text-[var(--foreground)] hover:duration-0 data-[active=true]:bg-[var(--secondary)] data-[active=true]:text-[var(--foreground)]";
/** "Show N more", "All projects": a quiet 26px link under a list. */
const MORE =
  "h-[26px] rounded-sm px-2 pl-8 text-xs font-normal text-[var(--muted-foreground)] hover:bg-transparent hover:text-[var(--secondary-foreground)] active:bg-transparent";
/** A section's group: no padding of its own; the sections sit 12px apart. */
const GROUP = "p-0";
/** A section's header: 26px, 12px. */
const HEAD =
  "h-[26px] gap-1.5 rounded-none pr-1 pl-2 text-xs font-medium text-[var(--muted-foreground)] [&>svg]:size-3";
/** The chevron that folds a project: it turns -90° when folded. */
const chevron = (collapsed: boolean): string =>
  cn(
    "chev size-3 shrink-0 text-[var(--faint-foreground)] transition-transform duration-150 ease-(--ease-out) motion-reduce:transition-none",
    collapsed && "-rotate-90",
  );
/** A small icon button (24px) in the sidebar's top row. */
const ICON_BTN =
  "grid size-6 shrink-0 place-items-center rounded-sm text-[var(--muted-foreground)] transition-colors duration-(--dur-hover) hover:bg-[var(--secondary)] hover:text-[var(--foreground)] active:scale-[0.97]";
/** The brand row's buttons on a phone, where the row heads the drawer: the 44px touch target (--touch), not 24px. */
const PHONE_ROW_BTN = "max-sm:size-11";

/** A plain count at a row's right (a project's open pages, All pages): 11px, --muted-foreground. */
const COUNT =
  "top-[4.5px] right-1 text-2xs font-normal text-[var(--muted-foreground)] peer-hover/menu-button:text-[var(--muted-foreground)] peer-data-[active=true]/menu-button:text-[var(--muted-foreground)] peer-data-[size=default]/menu-button:top-[4.5px]";

/** A project's row: the chevron (its own button, over the padding), a folder, the name. */
const PROJ_ROW = cn(ROW, "pl-[26px] [&>svg]:size-4");
const PROJ_TOGGLE =
  "proj-toggle top-[4.5px] right-auto left-0.5 size-5 w-5 rounded-sm text-[var(--faint-foreground)] after:hidden hover:bg-transparent hover:text-[var(--secondary-foreground)] [&>svg]:size-3";
/** A project's pages: 28px in, no rule beside them. */
const SUB = "proj-pages mx-0 translate-x-0 gap-0 border-l-0 px-0 py-0";

/** A count in a pill, on the tab bar: the Inbox's pages that need the owner, Settings' access requests. */
const PILL =
  "rounded-full bg-[var(--primary-soft)] px-1.5 text-2xs leading-4 font-medium text-[var(--primary-hover)] tabular-nums";

/** One page row under its project, 29px: status icon, title, the unseen dot, the time. */
function PageRow({
  row,
  href,
  currentId,
}: {
  row: SidebarRow;
  href: string;
  currentId?: string;
}): ReactElement {
  const here = !!currentId && (row.id === currentId || row.open_id === currentId);
  return (
    <SidebarMenuSubItem className="inbox-row">
      <SidebarMenuSubButton asChild isActive={here} className={cn(ROW, "translate-x-0 pl-7")}>
        <a href={href} title={row.rel_path} aria-current={here ? "page" : undefined}>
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
              className="ml-auto shrink-0 text-2xs text-[var(--muted-foreground)] tabular-nums"
            >
              {since(row.activity)}
            </time>
          ) : null}
        </a>
      </SidebarMenuSubButton>
    </SidebarMenuSubItem>
  );
}

const isCurrent = (p: ShellPage, id: string | undefined): boolean =>
  !!id && (p.id === id || p.open_id === id || p.copies.some((c) => c.id === id));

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
  pageHref,
  currentId,
  status = "ready",
  onRetry,
  empty,
  service,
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
                            row={sideRow(pg)}
                            href={pageHref(pg)}
                            // The row of the page open now, or of the page it is a copy of (as `holdsCurrent`).
                            currentId={isCurrent(pg, currentId) ? pg.id : undefined}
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
            <li className="side-empty px-2 py-1 text-sm text-muted-foreground">{empty}</li>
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
        className="h-[30px] rounded-md border-[var(--border-subtle)] bg-transparent pr-14 pl-7 text-sm text-ellipsis text-[var(--secondary-foreground)] shadow-none transition-colors duration-(--dur-hover) placeholder:text-[var(--muted-foreground)] hover:border-[var(--border-strong)] hover:bg-[var(--card)] max-xs:text-[16px] dark:bg-transparent [&::-webkit-search-cancel-button]:hidden"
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
  /** The views listed. */
  views: readonly { id: NavView; label: string; icon: IconName }[];
  /** The views stay in the phone's drawer: the page has no tab bar to hold them (the review page). */
  phoneViews?: boolean;
  /** Below the projects: the account, on austere-cloud. */
  footer?: ReactNode;
  /** The search box: a live one on the hub, a form to the hub's search on the review page. */
  search: ReactNode;
  projects: ProjectsSidebarProps;
  /**
   * The sun/moon switch beside the fold button, where the page's service keeps the viewer's theme (serviceKeepsTheme).
   * `onFail` says a refused save where the page speaks (toast, banner).
   */
  themeSwitch?: { onFail(text: string): void };
}

const needsTitle = (n: number): string => `${plural(n, "item needs", "items need")} you`;
const waitingTitle = (n: number): string => `${plural(n, "person asks", "people ask")} for access`;

/** austere cloud's sidebar, on its hub and beside a signed-in viewer's page: name and search, the views, the projects. */
export function AppSidebar({
  version,
  view,
  viewHref,
  onView,
  search,
  projects,
  views,
  phoneViews = false,
  footer,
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
            href="/"
            title={version ? `austere cloud ${version}` : undefined}
            className="min-w-0 flex-1 truncate text-[var(--foreground)] hover:text-[var(--foreground)]"
          >
            austere cloud
          </a>
          {themeSwitch ? (
            <ThemeSwitch className={cn(ICON_BTN, PHONE_ROW_BTN)} onFail={themeSwitch.onFail} />
          ) : null}
          <CollapseButton />
        </div>
        {/* Flush under the 36px brand row (Sidebar, PhoneDrawer). */}
        <div>{search}</div>
      </SidebarHeader>
      <SidebarContent className="side-lists gap-3 px-2 pb-6 [mask-image:linear-gradient(to_bottom,#000_calc(100%-28px),transparent)]">
        {/* A phone has the views in its tab bar (the hub); the drawer keeps search and projects. */}
        <SidebarMenu
          className={cn("views gap-0", !phoneViews && "max-xs:hidden")}
          aria-label="Views"
        >
          {views.map((v) => (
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
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
        <ProjectsSidebar {...projects} />
      </SidebarContent>
      {footer ? (
        <SidebarFooter className="border-t border-[var(--border-subtle)] p-3">
          {footer}
        </SidebarFooter>
      ) : null}
    </Sidebar>
  );
}

/** Phones: the hub's views as a tab bar along the bottom. */
export function TabBar({
  view,
  viewHref,
  onView,
  counts,
  views,
  menu,
}: {
  view: View | "";
  viewHref(view: NavView): string;
  onView?(e: MouseEvent | null, view: NavView): void;
  /** Pages that need the owner (Inbox) and people waiting for access (Settings). */
  counts: { inbox: number; settings: number };
  views: readonly { id: NavView; label: string; icon: IconName }[];
  /** Ends the bar with the menu of the views that have no tab (Pages, Notes, Runs). */
  menu?: boolean;
}): ReactElement {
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
      {menu ? (
        <ViewsMenu view={view} onPick={(v) => onView?.(null, v)} side="top">
          <button
            type="button"
            data-view="menu"
            aria-current={MENU_VIEWS.some((v) => v.id === view) ? "page" : undefined}
            className="group relative flex min-w-0 flex-1 flex-col items-center justify-center gap-[3px] text-2xs text-[var(--muted-foreground)] transition-colors duration-(--dur-hover) aria-[current=page]:text-[var(--foreground)]"
          >
            <Ellipsis className="size-5" aria-hidden="true" />
            <span className="label">Menu</span>
          </button>
        </ViewsMenu>
      ) : null}
    </nav>
  );
}

/** The tab bar's icons, 20px: the inbox tray, the stacked pages, the gear; another view's own (the cloud's Shared). */
function TabIcon({ view, icon }: { view: NavView; icon: IconName }): ReactElement {
  const cls = "size-5";
  if (view === "pages") return <Files className={cls} aria-hidden="true" />;
  if (view === "settings") return <Settings className={cls} aria-hidden="true" />;
  if (view === "inbox") return <Inbox className={cls} aria-hidden="true" />;
  if (view === "chats") return <MessageSquare className={cls} aria-hidden="true" />;
  return <Icon name={icon} size={20} width={1.8} />;
}
