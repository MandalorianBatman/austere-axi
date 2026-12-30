// The owner's app: the home page and the review pages, in one document (the server gives it to the owner at / and at /s/<id>).
// The router swaps what is shown: the one list of pages (list.tsx), Settings (settings.tsx), or a review page
// (review-app.tsx's ReviewPage, with its own data from /s/<id>/boot). Search (palette.tsx) opens over any of them.
// React over one store (hub-store.ts), toasts for what a change says. The server answers only the owner (the cookie);
// this page holds no secret of its own.
import { useEffect, useLayoutEffect, useRef } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { Search, Settings } from "lucide-react";
import {
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
  useRouterState,
} from "@tanstack/react-router";
import { BOOT } from "./hub-env.ts";
import { PageList } from "./list.tsx";
import { LogoMark } from "./logo-mark.tsx";
import { Palette } from "./palette.tsx";
import { ReviewPage } from "./review-app.tsx";
import { SID, setOpen, shortcut } from "./review-env.ts";
import { drawAhead } from "./review-frame-ahead.ts";
import { openSwitcher } from "./review-nav.ts";
import { S, useReview } from "./review-store.ts";
import { useSide } from "./review-side.ts";
import { REVIEW_IO } from "./review-io.ts";
import type { Boot } from "./review-types.ts";
import { focusView } from "./hub-parts.tsx";
import { SettingsView } from "./settings.tsx";
import { followUrl, reload, start, useHub } from "./hub-store.ts";
import { Toaster } from "@/chrome/ui/sonner";
import { HubDialogs } from "./hub-dialog.tsx";
import { startTheme } from "./theme.ts";
import { startWatch } from "./hub-watch.ts";
import { nameTab } from "./tab-title.ts";

/** The home page's header: the way back to the list, search, and Settings with the people waiting there. */
function TopBar(): ReactElement {
  const waiting = useHub((s) => s.waitingPeople);
  const inSettings = useHub((s) => s.state.view === "settings");
  return (
    <header className="top">
      <a className="brand" href="/" aria-label="austere-axi, all pages">
        <LogoMark size={20} />
        <span className="max-xs:hidden">austere-axi</span>
      </a>
      <button
        type="button"
        className="search-btn"
        aria-keyshortcuts="Control+K Meta+K"
        onClick={(e) => openSwitcher(e.currentTarget)}
      >
        <Search aria-hidden="true" />
        <span>Search pages and chats</span>
        <kbd aria-hidden="true">{shortcut("K")}</kbd>
      </button>
      <a
        className="top-link"
        href="/?view=settings"
        aria-current={inSettings ? "page" : undefined}
        aria-label={waiting ? `Settings, ${waiting} waiting for you` : "Settings"}
      >
        <Settings aria-hidden="true" />
        <span className="max-xs:hidden">Settings</span>
        {waiting ? <span className="n">{waiting}</span> : null}
      </a>
    </header>
  );
}

function Home(): ReactElement {
  const view = useHub((s) => s.state.view);
  return (
    <>
      <TopBar />
      <main className="content" id="content" tabIndex={-1}>
        {view === "settings" ? <SettingsView /> : <PageList />}
      </main>
    </>
  );
}

function Shell(): ReactElement {
  // The review page drawn, or null on the home page: what the router shows, not an address still loading.
  const pageId = useRouterState({
    select: (s) =>
      (s.matches.find((m) => m.routeId === pageRoute.id)?.params as { id?: string })?.id ?? null,
  });
  const pageTitle = useRouterState({
    select: (s) =>
      (s.matches.find((m) => m.routeId === pageRoute.id)?.loaderData as Boot | undefined)?.title ??
      "",
  });
  const label = useHub((s) =>
    s.state.view === "settings" ? "Settings" : s.state.archived ? "Archived pages" : "Pages",
  );
  // A move inside the app is no page load: a screen reader hears what is now shown (not on the first load).
  const said = useRef<HTMLParagraphElement>(null);
  const first = useRef(true);
  useEffect(() => {
    // A review page names itself (review-viewer.tsx).
    if (!pageId) nameTab(`${label} · austere-axi`);
    if (first.current) first.current = false;
    else if (said.current) said.current.textContent = pageId ? pageTitle : label;
  }, [label, pageId, pageTitle]);

  // The stylesheet keeps each route's rules to its own markup (review.css, hub.css): set before the first paint.
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("route-page", !!pageId);
    document.documentElement.classList.toggle("route-hub", !pageId);
  }, [pageId]);

  return (
    <div className={pageId ? "review-shell" : "hub"}>
      <a className="skip-link" href="#content">
        {pageId ? "Skip to the page" : "Skip to content"}
      </a>
      <p ref={said} role="status" aria-live="polite" aria-atomic="true" className="sr-only" />
      <Outlet />
      <Palette />
      <Toaster
        position="bottom-center"
        offset={{ bottom: 28 }}
        mobileOffset={{ bottom: 16 }}
        toastOptions={{ classNames: { toast: "hub-toast", actionButton: "hub-toast-undo" } }}
      />
      <HubDialogs />
    </div>
  );
}

/** The boot the server inlined, for the page this document was opened at: good for that first showing only. */
let inline = (window as Window & { __AUSTERE__?: Boot }).__AUSTERE__;

/** A review page's boot, as the server has it now (a frame drawn ahead is shown only if the file is still the same). */
async function loadBoot(id: string, signal: AbortSignal): Promise<Boot> {
  const first = inline;
  inline = undefined;
  if (first?.id === id) return first;
  const r = await fetch(`/s/${id}/boot`, { signal });
  if (r.ok) return ((await r.json()) as { boot: Boot }).boot;
  // Not the owner's here, a file that is gone, a page the server does not know: its full answer for the address says
  // so, in place of the app's entry for it (Back goes where it came from).
  location.replace(r.status === 410 ? `/hub/open/${id}` : `/s/${id}`);
  throw new Error(`Could not open the page (${r.status}).`);
}

function PageRoute(): ReactElement {
  const boot = pageRoute.useLoaderData();
  return <ReviewPage key={boot.id} boot={boot} />;
}

function PageError(): ReactElement {
  return (
    <main className="stage" id="content" tabIndex={-1}>
      <p className="p-6 text-[var(--muted-foreground)]">
        {"Could not reach austere-axi to open this page. Check that it is still running, then "}
        <a href={location.href} onClick={() => location.reload()}>
          try again
        </a>
        .
      </p>
    </main>
  );
}

const rootRoute = createRootRoute({ component: Shell });
const hubRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: Home });
const pageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/s/$id",
  loader: ({ params, abortController }) => loadBoot(params.id, abortController.signal),
  // Read once each time the page is opened, and never again while it is shown.
  staleTime: Infinity,
  gcTime: 0,
  component: PageRoute,
  errorComponent: PageError,
});
// The hub's links open a copy through the server (/hub/open/<id>, as copied links still do): in the app, a copy's id
// is its page's id, and `?part=` becomes the fragment the page reads (review-nav.ts). The link's own
// fragment (#share from a row's menu) goes along, as a browser keeps it through the server's redirect.
const openRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/hub/open/$id",
  beforeLoad: ({ params, location: at }) => {
    const asked = new URLSearchParams(at.searchStr);
    const fragment = new URLSearchParams(at.hash.replace(/^#/, ""));
    const part = asked.get("part") || "";
    if (/^[A-Za-z_][\w$-]{0,199}$/.test(part)) fragment.set("part", part);
    throw redirect({
      href: `/s/${params.id}${fragment.size ? `#${fragment}` : ""}`,
      replace: true,
    });
  },
});
// The home page owns its query's format (hub-store.ts listUrl, fromUrl): plain strings, never the router's JSON (a search for
// 0.30 must stay "0.30").
const router = createRouter({
  routeTree: rootRoute.addChildren([hubRoute, pageRoute, openRoute]),
  parseSearch: (s) => Object.fromEntries(new URLSearchParams(s)),
  stringifySearch: (o) => {
    const query = new URLSearchParams(o as Record<string, string>).toString();
    return query ? `?${query}` : "";
  },
});

/** The addresses the app draws itself; any other link is the browser's (a download, the server's own pages). */
const APP_PATH = /^\/(?:s\/[a-f0-9]{12}\/?|hub\/open\/[a-f0-9]{12})?$/;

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
  // Only the fragment moves: the browser's own jump, whose hashchange the page reads (#share, #part=...).
  if (url.pathname === location.pathname && url.search === location.search && url.hash) return null;
  return url.pathname + url.search + url.hash;
}

/** The review page an address of the app opens, or null for the hub. */
const pageIn = (href: string): string | null =>
  /^\/(?:s|hub\/open)\/([a-f0-9]{12})/.exec(href)?.[1] ?? null;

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
function openInApp(href: string): void {
  const id = pageIn(href);
  const move = (): Promise<void> => router.navigate({ href });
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
  transition();
}
/** The review page reads the lists from review-side.ts: here they are the home page's. */
const shareSide = (s: ReturnType<typeof useHub.getState>): void =>
  useSide.setState({ projects: s.projects, pages: s.pages });

startTheme(BOOT.theme);
// Before the lists are first read (start): its first ask is then the older of the two.
startWatch({ open: (href) => openInApp(href), shown: () => pageIn(location.pathname) });
start();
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
shareSide(useHub.getState());
useHub.subscribe(shareSide);
// A change made from the review page's ⋯ menu reads the list again.
REVIEW_IO.reload = reload;
// The rows, crumbs, switcher and banners are plain links: every one opens in the app, none reloads the document.
document.addEventListener("click", (e) => {
  const href = appHref(e);
  if (!href) return;
  e.preventDefault();
  // The page opens now: a frame not begun yet is begun by the page itself.
  clearTimeout(intent);
  intent = 0;
  openInApp(href);
});
// A pointer that rests on a link to a page has that page's frame drawn out of sight: the frame's start is most of what
// opening a page takes, and the click comes a moment later. The server does nothing else for it (`?preload=1`).
let intent = 0;
document.addEventListener("mouseover", (e) => {
  clearTimeout(intent);
  const id = pageIn(appHref(e) ?? "");
  if (!id || id === pageIn(location.pathname)) return;
  const mine = window.setTimeout(async () => {
    const r = await fetch(`/s/${id}/boot?preload=1`).catch(() => null);
    if (r?.ok && intent === mine) drawAhead(((await r.json()) as { boot: Boot }).boot);
  }, 50);
  intent = mine;
});
const container = document.createElement("div");
container.style.display = "contents";
document.body.append(container);
createRoot(container).render(<RouterProvider router={router} />);
