// The hub shell: the owner's home page, a small client app over /hub/api (src/cli/hub-api.ts).
// A sidebar of projects and their pages; the views Inbox (default) · Pages · Notes · Runs · Settings (settings.tsx);
// search over pages and parts. React over one store (hub-store.ts), shadcn's Sidebar for the frame, toasts
// for what a change says. The server answers only the owner (the cookie); this page holds no secret of its own.
import "./zod-jitless.ts";
import { useEffect, useRef, useState } from "react";
import type { ReactElement, RefObject } from "react";
import { createRoot } from "react-dom/client";
import { BOOT, CLOUD } from "./hub-env.ts";
import { InboxView, NotesView, PagesView, RunsView, SearchView } from "./hub-views.tsx";
import type { SidebarRow } from "../shared/hub-api.ts";
import { openLink } from "./hub-http.ts";
import type { PageMenuItems } from "./page-menu.tsx";
import { hubMovePage, hubPageMenu, hubReorderPins } from "./hub-parts.tsx";
import { Icon } from "./icon.tsx";
import { AppSidebar, SearchField, TabBar } from "./projects-sidebar.tsx";
import { SettingsView } from "./settings.tsx";
import { useSidebarOpen } from "./side-state.ts";
import {
  go,
  loadMoreProject,
  loadSide,
  start,
  toUrl,
  toggleProject,
  toggleSection,
  useHub,
} from "./hub-store.ts";
import { CLOUD_VIEWS, TAB_VIEWS, VIEWS } from "./views.ts";
import {
  AccountFooter,
  CloudPagesView,
  CloudSearchView,
  PeopleDialog,
  SharedView,
  pageHref,
} from "./cloud-views.tsx";
import { Toaster } from "@/chrome/ui/sonner";
import { SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from "@/chrome/ui/sidebar";
import { HubDialogs } from "./hub-dialog.tsx";
import { Button } from "@/chrome/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/chrome/ui/tooltip";

/** The views listed: the local hub's, or on austere-cloud the ones D1 can fill. */
const SHELL_VIEWS = CLOUD ? CLOUD_VIEWS : VIEWS;

function useCounts(): { needsYou: number; waiting: number } {
  const needsYou = useHub((s) => s.projects.reduce((n, p) => n + p.needs_you, 0));
  const waiting = useHub((s) => s.waitingPeople);
  return { needsYou, waiting };
}

/** Set by the top bar's search button: the search box takes focus once the drawer has drawn it. */
let focusSearchNext = false;

/** The sidebar's search: a pause in typing searches; emptying the box goes back to the view before it. */
function SearchBox(): ReactElement {
  const searching = useHub((s) => s.state.view === "search");
  const q = useHub((s) => s.state.q);
  const shown = searching ? q : "";
  const [text, setText] = useState(shown);
  const [seen, setSeen] = useState(shown);
  const timer = useRef(0);
  // The URL decides what the box shows (a click on another view, Back).
  if (seen !== shown) {
    setSeen(shown);
    setText(shown);
  }
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <form
      className="search"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        clearTimeout(timer.current);
        const asked = text.trim();
        if (asked) go(null, { view: "search", q: asked }, !searching);
      }}
    >
      <SearchField
        ref={(el: HTMLInputElement | null) => {
          if (el && focusSearchNext) {
            focusSearchNext = false;
            el.focus();
          }
        }}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const asked = e.target.value.trim();
          clearTimeout(timer.current);
          // A move to another view (a click, Back) before the pause is over cancels this search.
          const typedAt = useHub.getState().state;
          timer.current = window.setTimeout(() => {
            const { state, previous } = useHub.getState();
            if (state !== typedAt) return;
            if (asked) go(null, { view: "search", q: asked }, state.view !== "search");
            else if (state.view === "search") go(null, { view: previous, q: "" });
          }, 200);
        }}
      />
    </form>
  );
}

function Content(): ReactElement | null {
  const view = useHub((s) => s.state.view);
  switch (view) {
    case "inbox":
      return <InboxView />;
    case "pages":
      return CLOUD ? <CloudPagesView /> : <PagesView />;
    case "shared":
      return <SharedView />;
    case "notes":
      return <NotesView />;
    case "runs":
      return <RunsView />;
    case "settings":
      return <SettingsView />;
    case "search":
      return CLOUD ? <CloudSearchView /> : <SearchView />;
  }
}

/** The drawer follows navigation: it closes when the view or filter changes. (Focus goes back to the toggle: ui/sidebar.tsx.) */
function DrawerWatch(): null {
  const { setOpenMobile } = useSidebar();
  const state = useHub((s) => s.state);
  const seen = useRef(state);
  useEffect(() => {
    if (state === seen.current) return;
    seen.current = state;
    setOpenMobile(false);
  }, [state, setOpenMobile]);
  return null;
}

/** Apple platforms say ⌘ for the sidebar's shortcut; the others Ctrl. */
const SIDEBAR_KEYS =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform)
    ? "⌘B"
    : "Ctrl+B";

/** The top bar: the sidebar's toggle (Ctrl+B too), and on a narrow screen a way to its search. */
function TopBar(): ReactElement {
  const { isMobile, setOpenMobile, openMobile } = useSidebar();
  return (
    <header className="top sticky top-0 z-5 flex items-center justify-between gap-2 border-b bg-background px-3 py-1.5 md:border-b-0">
      {/* No tooltip on a phone: the trigger is the drawer's toggle and the tooltip layer swallows the first Esc. */}
      <Tooltip open={isMobile ? false : undefined}>
        <TooltipTrigger asChild>
          <SidebarTrigger
            className="side-toggle"
            aria-controls="side"
            aria-label="Toggle the sidebar"
          />
        </TooltipTrigger>
        <TooltipContent>{`Toggle sidebar (${SIDEBAR_KEYS})`}</TooltipContent>
      </Tooltip>
      {isMobile ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="hover:bg-[var(--surface)]"
          aria-label="Search pages and parts"
          onClick={() => {
            focusSearchNext = !openMobile;
            setOpenMobile(true);
          }}
        >
          <Icon name="search" size={16} width={1.8} />
        </Button>
      ) : null}
    </header>
  );
}

const hubPageHref = (p: { open_id: string }): string => openLink(p.open_id);

function Hub(): ReactElement {
  const state = useHub((s) => s.state);
  const projects = useHub((s) => s.projects);
  const sidePages = useHub((s) => s.sidePages);
  const sideInbox = useHub((s) => s.sideInbox);
  const sideProjects = useHub((s) => s.sideProjects);
  const closedProjects = useHub((s) => s.closedProjects);
  const closedSections = useHub((s) => s.closedSections);
  const sideStatus = useHub((s) => s.sideStatus);
  const sidePins = useHub((s) => s.sidePins);
  const pinned = new Set(sidePins.map((r) => r.id));
  const rowMenu = (row: SidebarRow): PageMenuItems =>
    hubPageMenu(sidePages.find((p) => p.id === row.id) ?? row, hubPageHref, pinned.has(row.id));
  const counts = useCounts();
  const side = useSidebarOpen(true);

  useEffect(() => {
    const label =
      state.view === "search" ? "Search" : SHELL_VIEWS.find((v) => v.id === state.view)?.label;
    document.title = `${label} · ${CLOUD ? "austere cloud" : "austere-axi hub"}`;
  }, [state.view]);

  return (
    <SidebarProvider className="hub" {...side}>
      <a className="skip-link" href="#content">
        Skip to content
      </a>
      <AppSidebar
        version={BOOT.version}
        view={state.view}
        viewHref={(v) => toUrl({ ...state, view: v })}
        onView={(e, v) => go(e, { view: v })}
        counts={{ inbox: counts.needsYou, settings: counts.waiting }}
        search={<SearchBox />}
        views={SHELL_VIEWS}
        brand={CLOUD ? { name: "austere cloud", href: "/" } : undefined}
        footer={CLOUD ? <AccountFooter /> : undefined}
        inbox={
          sideInbox
            ? {
                inbox: sideInbox,
                needsYou: counts.needsYou,
                inboxHref: toUrl({ ...state, view: "inbox", project: "" }),
                archivedHref: toUrl({
                  ...state,
                  view: "pages",
                  pagesView: "archived",
                  project: "",
                }),
                onInbox: (e) => go(e, { view: "inbox", project: "" }),
                onArchived: (e) => go(e, { view: "pages", pagesView: "archived", project: "" }),
                // austere cloud's pages are not the owner's to archive from here.
                pageMenu: CLOUD ? undefined : rowMenu,
                movable: !CLOUD,
                collapsed: closedSections.includes("inbox"),
                onToggle: () => toggleSection("inbox"),
              }
            : undefined
        }
        local={
          CLOUD
            ? undefined
            : {
                allPages: {
                  count: sideInbox?.total,
                  href: toUrl({ ...state, view: "pages", pagesView: "open", project: "" }),
                  onClick: (e) => go(e, { view: "pages", pagesView: "open", project: "" }),
                },
                pinned: {
                  rows: sidePins,
                  pageMenu: rowMenu,
                  collapsed: closedSections.includes("pinned"),
                  onToggle: () => toggleSection("pinned"),
                  onReorder: hubReorderPins,
                  movable: true,
                },
                settings: {
                  href: toUrl({ ...state, view: "settings" }),
                  onClick: (e) => go(e, { view: "settings" }),
                },
                projects: {
                  projects: sideProjects,
                  status: sideStatus,
                  onRetry: () => void loadSide(),
                  collapsed: closedSections.includes("projects"),
                  onToggle: () => toggleSection("projects"),
                  closed: closedProjects,
                  onToggleProject: toggleProject,
                  selected: state.project,
                  projectHref: (id) => toUrl({ ...state, project: id }),
                  onSelect: (e, id) => go(e, { project: id }),
                  allHref: toUrl({ ...state, view: "pages", pagesView: "open", project: "" }),
                  onAll: (e) => go(e, { view: "pages", pagesView: "open", project: "" }),
                  onMore: loadMoreProject,
                  pageMenu: rowMenu,
                  onDropPage: hubMovePage,
                },
              }
        }
        projects={{
          projects,
          pages: sidePages,
          selected: state.project,
          collapsed: closedProjects,
          projectHref: (id) => toUrl({ ...state, project: id }),
          allHref: toUrl({ ...state, project: "" }),
          onSelect: (e, id) => go(e, { project: id }),
          onToggle: toggleProject,
          status: sideStatus,
          onRetry: () => void loadSide(),
          pageMenu: CLOUD ? undefined : (p) => hubPageMenu(p, hubPageHref, pinned.has(p.id)),
          ...(CLOUD
            ? {
                pageHref,
                service: "austere cloud",
                empty: (
                  <>
                    No pages yet. Run <code>austere-axi publish &lt;file&gt;</code>.
                  </>
                ),
              }
            : {}),
        }}
      />
      <DrawerWatch />
      <SidebarInset className="main min-w-0">
        <TopBar />
        <div
          className="content mx-auto w-full max-w-(--content-w) min-w-0 px-8 pt-8 pb-12 focus:outline-none max-md:px-4 max-md:pt-4 max-md:pb-12 max-xs:px-3 max-xs:pt-1 max-xs:pb-[calc(var(--tabbar-h)+var(--spacing)*6)]"
          id="content"
          tabIndex={-1}
        >
          <Content />
        </div>
        <TabBar
          view={state.view}
          viewHref={(v) => toUrl({ ...state, view: v })}
          onView={(e, v) => go(e, { view: v })}
          counts={{ inbox: counts.needsYou, settings: counts.waiting }}
          views={CLOUD ? CLOUD_VIEWS : TAB_VIEWS}
        />
      </SidebarInset>
      <Toaster
        theme="dark"
        position="bottom-right"
        mobileOffset={{ bottom: "calc(var(--tabbar-h) + var(--spacing) * 2)" }}
      />
      <HubDialogs />
      {CLOUD ? <PeopleDialog /> : null}
    </SidebarProvider>
  );
}

const container = document.createElement("div");
container.style.display = "contents";
document.body.append(container);
start();
createRoot(container).render(<Hub />);
