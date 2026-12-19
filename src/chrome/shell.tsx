// The owner's app: the hub and the review pages, in one document (the local server serves it at / and at /s/<id> to the
// owner; austere-cloud at / and, with HubBoot.pageApp, at /p/<id> to an account with access to the page). The local
// server's has a top bar (top-bar.tsx), austere cloud's a sidebar of projects and their pages; it stays drawn while the
// router swaps what is under or beside it:
// the hub's views Inbox (default) · Pages · Notes · Runs · Settings (settings.tsx) and search over /hub/api
// (src/cli/hub-api.ts), or a review page (review-app.tsx's ReviewPage, with its own data from /s/<id>/boot).
// React over one store (hub-store.ts), shadcn's Sidebar for austere cloud's frame, toasts for what a change says. The server
// answers only the owner (the cookie); this page holds no secret of its own.
import "./zod-jitless.ts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
  useRouterState,
} from "@tanstack/react-router";
import { BOOT, CLOUD, PAGE_APP, newerRelease } from "./hub-env.ts";
import { ReviewPage, SHEET_BELOW } from "./review-app.tsx";
import { SID, setOpen } from "./review-env.ts";
import { drawAhead } from "./review-frame-ahead.ts";
import { askTokenEarly } from "./review-hosted.ts";
import { S, useReview } from "./review-store.ts";
import { SHARED, sharedGroup, useSide } from "./review-side.ts";
import { REVIEW_IO } from "./review-sidebar.tsx";
import type { Boot } from "./review-types.ts";
import { InboxView, NotesView, PagesView, RunsView, SearchView } from "./hub-views.tsx";
import { CardsView } from "./hub-cards.tsx";
import { ChatView } from "./hub-chat.tsx";
import { CoreChat } from "./core-chat.tsx";
import { useCoreRunning } from "./core-client.ts";
import { TasksView } from "./core-tasks.tsx";
import type { ProjectSummary, ShellPage } from "../shared/hub-api.ts";
import { askSearchFocus, focusView, takeSearchFocus } from "./hub-parts.tsx";
import { AppSidebar, SearchField, TabBar } from "./projects-sidebar.tsx";
import { TopBar, closePhoneSearch, openPhoneSearch } from "./top-bar.tsx";
import { SettingsView } from "./settings.tsx";
import { useSidebarOpen } from "./side-state.ts";
import {
  followUrl,
  go,
  loadSide,
  needsYou as needsYouCount,
  reload,
  setNavigate,
  start,
  toUrl,
  toggleProject,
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
import { fail } from "./hub-toast.ts";
import { Toaster } from "@/chrome/ui/sonner";
import { SidebarInset, SidebarProvider, useSidebar } from "@/chrome/ui/sidebar";
import { TooltipProvider } from "@/chrome/ui/tooltip";
import { HubDialogs } from "./hub-dialog.tsx";
import { serviceKeepsTheme, startTheme } from "./theme.ts";
import { startWatch } from "./hub-watch.ts";
import { nameTab } from "./tab-title.ts";

/** The views there are: the local hub's, or on austere-cloud the ones D1 can fill. */
const SHELL_VIEWS = CLOUD ? CLOUD_VIEWS : VIEWS;

/**
 * The search box: a pause in typing searches; emptying it goes back to the view before it. Ctrl+K (⌘K) focuses it, or
 * asks `reveal` to show it first where it is not drawn (false: there is nothing to do).
 */
function SearchBox({ reveal }: { reveal(): boolean }): ReactElement {
  // Searching is the hub's search view on screen: on a review page the box starts empty and a search opens the view.
  const onHub = useRouterState({ select: (s) => s.location.pathname === "/" });
  const searching = useHub((s) => s.state.view === "search") && onHub;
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
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key.toLowerCase() !== "k" || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey)
        return;
      // A review page has its own Ctrl/Cmd+K: the switcher (review-nav.tsx).
      if (location.pathname !== "/") return;
      const box = document.querySelector<HTMLInputElement>(".search input[name=q]");
      if (box?.checkVisibility()) {
        e.preventDefault();
        return box.select();
      }
      if (reveal()) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reveal]);
  return (
    <form
      className="search"
      role="search"
      onKeyDown={(e) => {
        // A phone's box covers the header it was opened from: Escape puts it away.
        if (e.key === "Escape" && !text) closePhoneSearch();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        clearTimeout(timer.current);
        const asked = text.trim();
        if (asked) go(null, { view: "search", q: asked }, !searching);
      }}
    >
      <SearchField
        ref={(el: HTMLInputElement | null) => {
          if (el && takeSearchFocus()) el.focus();
        }}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const asked = e.target.value.trim();
          clearTimeout(timer.current);
          // A move to another view or page (a click, Back) before the pause is over cancels this search.
          const typedAt = useHub.getState().state;
          const typedOn = location.href;
          timer.current = window.setTimeout(() => {
            const { state, previous } = useHub.getState();
            if (state !== typedAt || location.href !== typedOn) return;
            const onSearch = location.pathname === "/" && state.view === "search";
            if (asked) go(null, { view: "search", q: asked }, !onSearch);
            else if (onSearch) go(null, { view: previous, q: "" });
          }, 200);
        }}
      />
    </form>
  );
}

/** austere cloud's box is in the drawer on a narrow screen: it opens, and the box takes focus once drawn. */
function DrawerSearchBox(): ReactElement {
  const { isMobile, setOpenMobile } = useSidebar();
  const reveal = useCallback(() => {
    if (!isMobile) return false;
    askSearchFocus();
    setOpenMobile(true);
    return true;
  }, [isMobile, setOpenMobile]);
  return <SearchBox reveal={reveal} />;
}

/** The local bar's box is out of sight on a phone only. */
const revealBarSearch = (): boolean => {
  openPhoneSearch();
  return true;
};

function Content(): ReactElement | null {
  const view = useHub((s) => s.state.view);
  const coreRunning = useCoreRunning();
  switch (view) {
    case "cards":
      return <CardsView />;
    case "chat":
      // With the core off or absent, a firstmate home's chat shows as before.
      return coreRunning ? <CoreChat /> : <ChatView />;
    case "tasks":
      return <TasksView />;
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

/** The review page drawn, or null on the hub: what the router shows, not an address still loading. */
const usePageId = (): string | null =>
  useRouterState({
    select: (s) =>
      (s.matches.find((m) => m.routeId === pageRoute.id)?.params as { id?: string })?.id ?? null,
  });

/** What both frames say and set as the view or the page changes; the status line a screen reader hears. */
function useFrame(pageId: string | null): ReactNode {
  const view = useHub((s) => s.state.view);
  const pageTitle = useRouterState({
    select: (s) =>
      (s.matches.find((m) => m.routeId === pageRoute.id)?.loaderData as Boot | undefined)?.title ??
      "",
  });
  // A move inside the app is no page load: a screen reader hears what is now shown (not on the first load).
  const said = useRef<HTMLParagraphElement>(null);
  const first = useRef(true);
  useEffect(() => {
    const label = view === "search" ? "Search" : SHELL_VIEWS.find((v) => v.id === view)?.label;
    // A review page names itself (review-viewer.tsx).
    if (!pageId) nameTab(`${label} · ${CLOUD ? "austere cloud" : "austere-axi hub"}`);
    if (first.current) first.current = false;
    else if (said.current) said.current.textContent = (pageId ? pageTitle : label) ?? "";
  }, [view, pageId, pageTitle]);

  // The stylesheet keeps each route's rules to its own markup (review.css, hub.css): set before the first paint.
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("route-page", !!pageId);
    document.documentElement.classList.toggle("route-hub", !pageId);
  }, [pageId]);
  return (
    <>
      <a className="skip-link" href="#content">
        {pageId ? "Skip to the page" : "Skip to content"}
      </a>
      <p ref={said} role="status" aria-live="polite" aria-atomic="true" className="sr-only" />
    </>
  );
}

/** A hub view under either frame, with the phone's tab bar. */
function HubView({ counts }: { counts: { inbox: number; settings: number } }): ReactElement {
  const state = useHub((s) => s.state);
  const firstMate = useHub((x) => !!x.firstMate?.on);
  return (
    <>
      <div className="content" id="content" tabIndex={-1}>
        <Outlet />
      </div>
      <TabBar
        view={state.view}
        viewHref={(v) => toUrl({ ...state, view: v })}
        onView={(e, v) => go(e, { view: v })}
        counts={counts}
        views={CLOUD ? CLOUD_VIEWS : TAB_VIEWS.filter((v) => v.id !== "tasks" || firstMate)}
      />
    </>
  );
}

function Overlays(): ReactElement {
  return (
    <>
      <Toaster
        position="bottom-center"
        offset={{ bottom: 28 }}
        mobileOffset={{ bottom: "calc(var(--tabbar-h) + var(--spacing) * 3)" }}
        toastOptions={{ classNames: { toast: "hub-toast", actionButton: "hub-toast-undo" } }}
      />
      <HubDialogs />
      {CLOUD ? <PeopleDialog /> : null}
    </>
  );
}

const themeSwitch = () =>
  serviceKeepsTheme() ? { onFail: (text: string) => void fail(text) } : undefined;

/** The local server's frame: the top bar over the hub's view or the review page. */
function LocalShell(): ReactElement {
  const pageId = usePageId();
  const state = useHub((s) => s.state);
  const needsYou = useHub(needsYouCount);
  const waiting = useHub((s) => s.waitingPeople);
  const said = useFrame(pageId);
  const counts = { inbox: needsYou, settings: waiting };
  return (
    <TooltipProvider delayDuration={0}>
      <div className={`top-shell ${pageId ? "review-shell" : "hub"}`}>
        {said}
        <TopBar
          version={BOOT.version}
          view={pageId ? "" : state.view}
          viewHref={(v) => toUrl({ ...state, view: v, project: "" })}
          onView={(e, v) => go(e, { view: v, project: "" })}
          counts={counts}
          search={<SearchBox reveal={revealBarSearch} />}
          themeSwitch={themeSwitch()}
        />
        {/* A review page lays itself out under the bar (review-app.tsx). */}
        {pageId ? (
          <Outlet />
        ) : (
          <main className="main">
            <HubView counts={counts} />
          </main>
        )}
        <Overlays />
      </div>
    </TooltipProvider>
  );
}

/** The drawer closes on every move the router starts, a tap on the address already shown too. (Focus goes back to the toggle: ui/sidebar.tsx.) */
function DrawerWatch(): null {
  const { setOpenMobile } = useSidebar();
  useEffect(
    () => router.subscribe("onBeforeNavigate", () => setOpenMobile(false)),
    [setOpenMobile],
  );
  return null;
}

/** austere cloud's frame: the sidebar beside the hub's view or the review page. */
function CloudShell(): ReactElement {
  const pageId = usePageId();
  const state = useHub((s) => s.state);
  const projects = useHub((s) => s.projects);
  const sidePages = useHub((s) => s.sidePages);
  const closedProjects = useHub((s) => s.closedProjects);
  const sideStatus = useHub((s) => s.sideStatus);
  // The pages shared with this account, a group of their own under the account's projects.
  const sharedPages = useHub((s) => s.sharedPages);
  const side = useSidebarOpen(true);
  const said = useFrame(pageId);
  // On a review page no view is current; its row is: the page whose copies hold the one open.
  const view = pageId ? "" : state.view;
  const currentId = pageId
    ? (sidePages.find(
        (p) => p.id === pageId || p.open_id === pageId || p.copies.some((c) => c.id === pageId),
      )?.id ?? pageId)
    : undefined;
  return (
    <SidebarProvider
      className={pageId ? "review-shell min-h-0" : "hub"}
      style={{ "--sidebar-width": "240px" } as CSSProperties}
      // The review header needs about 900 px of its own: under SHEET_BELOW its sidebar is a sheet over the page.
      breakpoint={pageId ? SHEET_BELOW : undefined}
      {...side}
    >
      {said}
      <AppSidebar
        themeSwitch={themeSwitch()}
        version={BOOT.version}
        view={view}
        views={CLOUD_VIEWS}
        viewHref={(v) => toUrl({ ...state, view: v })}
        onView={(e, v) => go(e, { view: v })}
        search={<DrawerSearchBox />}
        footer={<AccountFooter />}
        // A cloud page has no tab bar under it: on a phone its views are in the sidebar, as on the page's own document.
        phoneViews={!!pageId}
        projects={{
          projects: [...projects, ...sharedGroup(sharedPages.length)],
          pages: [...sidePages, ...sharedPages],
          // Only Pages is by project here: on Shared or Search no project is the current one.
          selected: view === "pages" ? state.project : "",
          currentId,
          collapsed: closedProjects,
          // Pages is the one view by project: a project, or All projects, opens it from Shared or Search too. The
          // Shared group opens the Shared view.
          projectHref: (id) =>
            id === SHARED
              ? toUrl({ ...state, view: "shared", project: "" })
              : toUrl({ ...state, view: "pages", project: id }),
          allHref: toUrl({ ...state, view: "pages", project: "" }),
          onSelect: (e, id) =>
            id === SHARED
              ? go(e, { view: "shared", project: "" })
              : go(e, { view: "pages", project: id }),
          onToggle: toggleProject,
          status: sideStatus,
          onRetry: () => void loadSide(),
          pageHref,
          service: "austere cloud",
          empty: (
            <>
              No pages yet. Run <code>austere-axi publish &lt;file&gt;</code>.
            </>
          ),
        }}
      />
      <DrawerWatch />
      {/* A review page lays itself out beside the sidebar (review-app.tsx); the hub's views sit in the inset. */}
      {pageId ? (
        <Outlet />
      ) : (
        <SidebarInset className="main">
          <HubView counts={{ inbox: 0, settings: 0 }} />
        </SidebarInset>
      )}
      <Overlays />
    </SidebarProvider>
  );
}

/** The boot the server inlined, for the page this document was opened at: good for that first showing only. */
let inline = (window as Window & { __AUSTERE__?: Boot }).__AUSTERE__;

/** A review page's boot, as the server has it now (a frame drawn ahead is shown only if the file is still the same). */
async function loadBoot(id: string, signal: AbortSignal): Promise<Boot> {
  const first = inline;
  inline = undefined;
  if (first?.id === id) return first;
  if (PAGE_APP) return loadCloudBoot(id, signal);
  const r = await fetch(`/s/${id}/boot`, { signal });
  if (r.ok) return ((await r.json()) as { boot: Boot }).boot;
  // Not the owner's here, a file that is gone, a page the server does not know: its full answer for the address says
  // so, in place of the app's entry for it (Back goes where it came from).
  location.replace(r.status === 410 ? `/hub/open/${id}` : `/s/${id}`);
  throw new Error(`Could not open the page (${r.status}).`);
}

interface BootAnswer {
  status: number;
  boot?: Boot;
}
const bootAnswer = (url: string, signal?: AbortSignal): Promise<BootAnswer> =>
  fetch(url, { signal }).then(async (r) => ({
    status: r.status,
    boot: r.ok ? ((await r.json()) as { boot: Boot }).boot : undefined,
  }));

/**
 * A cloud page's boot read while the pointer rested on its link: the click a moment later takes it. `failed` once it
 * came back with no answer or a 5xx, which is not kept: the next read asks again.
 */
let bootAhead: {
  id: string;
  at: number;
  answer: Promise<BootAnswer | null>;
  failed?: boolean;
} | null = null;
const BOOT_AHEAD_MS = 10_000;

/** A boot answer that says something about the page (a boot, or a 4xx), not a failure to reach the service. */
const answered = (a: BootAnswer | null): a is BootAnswer => !!a && (!!a.boot || a.status < 500);

/** The fresh, not failed read of `id`'s boot ahead, if any. */
const freshAhead = (id: string) =>
  bootAhead?.id === id && !bootAhead.failed && Date.now() - bootAhead.at < BOOT_AHEAD_MS
    ? bootAhead
    : null;

/**
 * An austere-cloud page's boot (`GET /p/<id>/boot`), with its frame token asked for at the same time. A page the account
 * may not open, or one published by a newer austere-axi than this app, opens as its own document instead: its answer
 * says why, or its review page is the one of its release (Back goes where it came from).
 */
async function loadCloudBoot(id: string, signal: AbortSignal): Promise<Boot> {
  const base = `/p/${id}`;
  // This load's move (onBeforeNavigate counted it before the loader ran): a later one supersedes it.
  const move = opening;
  const superseded = (): boolean => signal.aborted || opening !== move;
  askTokenEarly(base, id);
  const ahead = freshAhead(id);
  bootAhead = null;
  const early = ahead ? await ahead.answer : null;
  // A read ahead that failed (no answer, a 5xx) is tried again now; an abort (the owner moved on) ends here.
  const got =
    answered(early) || superseded()
      ? early
      : await bootAnswer(`${base}/boot`, signal).catch((e: unknown) => {
          if (signal.aborted) throw e;
          return null;
        });
  // The owner moved on while it waited (Back, then a view): this load neither shows the page nor leaves the app for it.
  if (superseded()) throw new DOMException("A later move took over.", "AbortError");
  if (got?.boot && !newerRelease(got.boot.version, BOOT.version)) return got.boot;
  // A 5xx or no answer: the app says it could not reach the service (PageError), and a retry may work.
  if (!got || (got.status >= 500 && !got.boot)) throw new Error("Could not reach austere cloud.");
  location.replace(base);
  throw new Error(`Opening the page on its own (${got.status}).`);
}

function PageRoute(): ReactElement {
  const boot = pageRoute.useLoaderData();
  return <ReviewPage key={boot.id} boot={boot} />;
}

function PageError(): ReactElement {
  return (
    <main className="stage" id="content" tabIndex={-1}>
      <p className="p-6 text-[var(--muted-foreground)]">
        {CLOUD
          ? "Could not reach austere cloud to open this page. Check your connection, then "
          : "Could not reach austere-axi to open this page. Check that it is still running, then "}
        <a href={location.href} onClick={() => location.reload()}>
          try again
        </a>
        .
      </p>
    </main>
  );
}

const rootRoute = createRootRoute({ component: CLOUD ? CloudShell : LocalShell });
const hubRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: Content });
const pageRoute = createRoute({
  getParentRoute: () => rootRoute,
  // austere-cloud's pages are at /p/<id> (and open here only when the service says so: HubBoot.pageApp).
  path: PAGE_APP ? "/p/$id" : "/s/$id",
  loader: ({ params, abortController }) => loadBoot(params.id, abortController.signal),
  // Read once each time the page is opened, and never again while it is shown.
  staleTime: Infinity,
  gcTime: 0,
  component: PageRoute,
  errorComponent: PageError,
});
// The hub's links open a copy through the server (/hub/open/<id>, as copied links still do): in the app, a copy's id
// is its page's id, and `?part=` and `?attach=1` become the fragment the page reads (review-nav.ts). The link's own
// fragment (#share, #publish from a row's menu) goes along, as a browser keeps it through the server's redirect.
const openRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/hub/open/$id",
  beforeLoad: ({ params, location: at }) => {
    const asked = new URLSearchParams(at.searchStr);
    const fragment = new URLSearchParams(at.hash.replace(/^#/, ""));
    const part = asked.get("part") || "";
    if (/^[A-Za-z_][\w$-]{0,199}$/.test(part)) fragment.set("part", part);
    if (asked.get("attach") === "1") fragment.set("attach", "1");
    throw redirect({
      href: `/s/${params.id}${fragment.size ? `#${fragment}` : ""}`,
      replace: true,
    });
  },
});
// On austere-cloud the pages are /p/<id>, opened here when the service has the boot route and serves this app there
// (HubBoot.pageApp); a service without them keeps its pages documents of their own, and this app is the hub only.
// The hub owns its query's format (hub-store.ts toUrl, fromUrl): plain strings, never the router's JSON (a search for
// 0.30 must stay "0.30").
const router = createRouter({
  routeTree: rootRoute.addChildren(
    CLOUD ? (PAGE_APP ? [hubRoute, pageRoute] : [hubRoute]) : [hubRoute, pageRoute, openRoute],
  ),
  parseSearch: (s) => Object.fromEntries(new URLSearchParams(s)),
  stringifySearch: (o) => {
    const query = new URLSearchParams(o as Record<string, string>).toString();
    return query ? `?${query}` : "";
  },
});

/** The addresses the app draws itself; any other link is the browser's (a download, the server's own pages). */
const APP_PATH = PAGE_APP
  ? // The service answers /p/<id>/ with a 404: only the bare address is a page.
    /^\/(?:p\/[A-Za-z0-9_-]{22})?$/
  : CLOUD
    ? /^\/$/
    : /^\/(?:s\/[a-f0-9]{12}\/?|hub\/open\/[a-f0-9]{12})?$/;

/** A plain left click on a link to one of the app's addresses opens it in the app; null for anything else. */
function appHref(e: MouseEvent): string | null {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
    return null;
  const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
  if (
    !(a instanceof HTMLAnchorElement) ||
    (a.target && a.target !== "_self") ||
    a.hasAttribute("download")
  )
    return null;
  const url = new URL(a.href);
  if (url.origin !== location.origin || !APP_PATH.test(url.pathname)) return null;
  // The cloud's owner sign-in link (`?login=<code>`) is the service's to answer: it sets a cookie and redirects.
  if (PAGE_APP && url.searchParams.has("login")) return null;
  // Only the fragment moves: the browser's own jump, whose hashchange the page reads (#share, #part=...).
  if (url.pathname === location.pathname && url.search === location.search && url.hash) return null;
  return url.pathname + url.search + url.hash;
}

/** The review page an address of the app opens, or null for the hub. */
const pageIn = (href: string): string | null =>
  (PAGE_APP
    ? /^\/p\/([A-Za-z0-9_-]{22})(?=$|[?#])/.exec(href)
    : /^\/(?:s|hub\/open)\/([a-f0-9]{12})/.exec(href)
  )?.[1] ?? null;

/** Resolves once page `id` is shown and its frame has drawn (it said "ready"), or after `ms`. */
function frameDrawn(id: string, ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const drawn = (): boolean => SID === id && S().frameReady;
  const finish = (): void => {
    clearTimeout(timer);
    stop();
    resolve();
  };
  const timer = setTimeout(finish, ms);
  const stop = useReview.subscribe(() => drawn() && finish());
  if (drawn()) finish();
  return promise;
}

/**
 * Open an address in the app. To a review page, the page on screen stays there until the new page's frame has drawn
 * (a second at most), then the two crossfade (shell.css): no blank stage, no half-drawn page, no flash.
 */
function openInApp(href: string, replace = false): void {
  const id = pageIn(href);
  const seq = ++opening;
  const move = (): Promise<void> => router.navigate({ href, replace });
  if (!id) return void move();
  const transition = (): void => {
    if (typeof document.startViewTransition !== "function") return void move();
    // A transition skipped (a second click, a hidden tab) still moves: only its animation is dropped.
    void document
      .startViewTransition(async () => {
        await move();
        await frameDrawn(id, 1000);
      })
      .ready.catch(() => {});
  };
  if (!PAGE_APP) return transition();
  // The page already shown (its own row, a crumb): nothing to read, and no token to wake its object for.
  if (id === pageIn(location.pathname)) return void move();
  // austere-cloud: the boot and the frame's token are asked for now, together, and the transition starts once the boot
  // is in. The page on screen stays live meanwhile: a transition holds a still picture of it until it is done.
  askTokenEarly(`/p/${id}`, id);
  void readAhead(id).then((got) => {
    // The owner moved on meanwhile (another click, a view, Back): this page does not open.
    if (seq !== opening) return;
    // A page the app does not open (refused, gone, or of a newer release) loads as its own document, in a new entry: the
    // router's loader must not replace an entry it has not pushed yet. A 5xx or no answer is the loader's to show.
    if (got && (got.boot ? newerRelease(got.boot.version, BOOT.version) : got.status < 500))
      return location.assign(href);
    transition();
  });
}
/**
 * Moves since the last openInApp: every one of its own, and every move the router starts (a view, a project, Back), so an
 * open still waiting for its boot does not move once anything else has.
 */
let opening = 0;
router.subscribe("onBeforeNavigate", () => void opening++);

/** The cloud page `id`'s boot, read now unless a read of it is fresh. */
function readAhead(id: string): Promise<BootAnswer | null> {
  const fresh = freshAhead(id);
  if (fresh) return fresh.answer;
  const read: NonNullable<typeof bootAhead> = {
    id,
    at: Date.now(),
    answer: bootAnswer(`/p/${id}/boot`).catch(() => null),
  };
  bootAhead = read;
  void read.answer.then((a) => {
    if (!answered(a)) read.failed = true;
  });
  return read.answer;
}

/** What shareSide last built its lists from (the hub's own, and the cloud's shared pages), and the lists. */
let sideFrom: {
  projects: ProjectSummary[] | null;
  pages: ShellPage[] | null;
  shared: ShellPage[] | null;
  lists: { projects: ProjectSummary[]; pages: ShellPage[] };
} = { projects: null, pages: null, shared: null, lists: { projects: [], pages: [] } };

/** The review page reads these lists from review-side.ts (its ⋯ menu, Move, the crumb): here they are the hub's. */
function shareSide(s: ReturnType<typeof useHub.getState>): void {
  // The lists are built again only when one they come from changed: the page's readers redraw for nothing else.
  if (
    s.projects !== sideFrom.projects ||
    s.sidePages !== sideFrom.pages ||
    s.sharedPages !== sideFrom.shared
  ) {
    const shared = s.sharedPages;
    sideFrom = {
      projects: s.projects,
      pages: s.sidePages,
      shared,
      lists: {
        projects: shared.length ? [...s.projects, ...sharedGroup(shared.length)] : s.projects,
        pages: shared.length ? [...s.sidePages, ...shared] : s.sidePages,
      },
    };
  }
  useSide.setState({ ...sideFrom.lists, pins: s.sidePins, status: s.sideStatus });
}

startTheme(BOOT.theme);
// Before the lists are first read (start): its first ask is then the older of the two.
startWatch({
  open: (href) => openInApp(href),
  shown: () => pageIn(location.pathname),
  onMove: (moved) => void router.subscribe("onResolved", moved),
});
// The local server writes the route's class on <html>; austere cloud's hub document may come without one.
if (CLOUD && !pageIn(location.pathname)) document.documentElement.classList.add("route-hub");
// Before the router reads the address: the hub's own address is put in its full form first.
start();
setNavigate((href, replace) => void router.navigate({ href, replace }));
setOpen((href) => openInApp(href));
router.subscribe("onResolved", (e) => {
  followUrl();
  // The router moves the address with pushState: a fragment it gives the page already open (#share from its row's
  // menu, #part from a switcher hit on it) fires no hashchange of its own, so the page is told.
  if (!e.pathChanged && e.hashChanged && pageIn(e.toLocation.pathname))
    window.dispatchEvent(new HashChangeEvent("hashchange"));
});
// A move that took away what had focus (a row of the view replaced, the switcher, Back) gives it to the view drawn.
// Not the first render: the document's own load leaves focus where the browser puts it (the skip link first).
router.subscribe("onRendered", (e) => {
  if (!e.fromLocation || !e.hrefChanged) return;
  const had = document.activeElement;
  if (!had || had === document.body || !had.isConnected) focusView();
});
// The page's crumb finds its project in these lists (the cloud's Shared group included).
if (!CLOUD || PAGE_APP) {
  shareSide(useHub.getState());
  useHub.subscribe(shareSide);
}
// A change made from the review page's ⋯ menu reads the hub's lists again.
if (!CLOUD) REVIEW_IO.reload = reload;
// The rows, crumbs, switcher and banners are plain links: every one opens in the app, none reloads the document.
document.addEventListener("click", (e) => {
  const href = appHref(e);
  if (!href) return;
  e.preventDefault();
  // The page opens now: a frame not begun yet is begun by the page itself (a cloud boot read ahead is kept).
  clearTimeout(intent);
  intent = 0;
  openInApp(href);
});
// A pointer that rests on a link to a page has that page's frame drawn out of sight: the frame's start is most of what
// opening a page takes, and the click comes a moment later. The server does nothing else for it (`?preload=1`).
// On austere-cloud only the boot is read ahead (a read, like the page's own address); the frame's token, which wakes
// the page's object, is asked for on the click.
let intent = 0;
document.addEventListener("mouseover", (e) => {
  clearTimeout(intent);
  const id = pageIn(appHref(e) ?? "");
  if (!id || id === pageIn(location.pathname)) return;
  const mine = window.setTimeout(async () => {
    if (PAGE_APP) return void readAhead(id);
    const r = await fetch(`/s/${id}/boot?preload=1`).catch(() => null);
    if (r?.ok && intent === mine) drawAhead(((await r.json()) as { boot: Boot }).boot);
  }, 50);
  intent = mine;
});
const container = document.createElement("div");
container.style.display = "contents";
document.body.append(container);
createRoot(container).render(<RouterProvider router={router} />);
