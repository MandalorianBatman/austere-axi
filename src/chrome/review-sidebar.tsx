// The owner's sidebar on the review page: the hub's own (projects-sidebar.tsx AppSidebar: name, search, views, projects
// and pages) with this page marked. The owner on the local server, or a hosted viewer signed in to an account (then the
// cloud's views and its own pages, as the cloud hub draws them): /hub/api/* answers nobody else. Open or closed is side-state.ts's.
import { useEffect } from "react";
import type { ReactElement } from "react";
import { useHostedPages } from "./hosted-state.ts";
import { savePinOrder, sidebarPageMenu } from "./page-actions.ts";
import type { PageIO, Undo } from "./page-actions.ts";
import type { PageMenuItems } from "./page-menu.tsx";
import type { SidebarRow } from "../shared/hub-api.ts";
import { AppSidebar, SearchField } from "./projects-sidebar.tsx";
import { copyText } from "./review-clipboard.ts";
import { bannerText, showBanner } from "./review-banner.ts";
import { ACCOUNT, SID } from "./review-env.ts";
import { AccountFooter, pageHref } from "./cloud-views.tsx";
import { openUrl } from "./review-nav.ts";
import {
  SHARED,
  loadMoreProject,
  loadSide,
  setPinOrder,
  toggleClosed,
  toggleSection,
  useSide,
} from "./review-side.ts";
import { serviceKeepsTheme } from "./theme.ts";
import { CLOUD_VIEWS } from "./views.ts";

/** The review page speaks in its banner: one message at a time, as the hub's toast. */
let latest = 0;
let latestText = "";
const say = (text: string, undo?: Undo): number => {
  showBanner(text, undo ? [{ label: undo.label, onClick: () => void undo.onClick() }] : []);
  latestText = text;
  return ++latest;
};
export const REVIEW_IO: PageIO = {
  say,
  fail: say,
  // Only while the banner is still the message the change put up: a newer one stays.
  clear: (numbers) => {
    if (numbers.includes(latest) && bannerText() === latestText) showBanner("");
  },
  reload: () => void loadSide(new AbortController().signal),
  copy: (text, what) => void copyText(text, what),
};

/** Keeps the sidebar's data current. Always mounted: the phone's sheet draws its content only while open. */
export function SideData(): null {
  useEffect(() => {
    const ctl = new AbortController();
    void loadSide(ctl.signal);
    // Pages and counts change while the tab is in the background.
    const onVisible = (): void => {
      if (document.visibilityState === "visible") void loadSide(ctl.signal);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      ctl.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return null;
}

export function ReviewSidebar(): ReactElement {
  const projects = useSide((s) => s.projects);
  const pages = useSide((s) => s.pages);
  const inbox = useSide((s) => s.inbox);
  const closed = useSide((s) => s.closed);
  const status = useSide((s) => s.status);
  const sideProjects = useSide((s) => s.sideProjects);
  const closedSections = useSide((s) => s.closedSections);
  const pins = useSide((s) => s.pins);
  const pinned = new Set(pins.map((r) => r.id));
  const hostedPages = useHostedPages((s) => s.on);
  const rowMenu = (row: SidebarRow): PageMenuItems =>
    sidebarPageMenu(
      pages.find((p) => p.id === row.id) ?? row,
      (p) => openUrl(p.open_id),
      REVIEW_IO,
      pinned.has(row.id),
      projects,
      hostedPages !== false,
    );
  const waiting = useSide((s) => s.waiting);
  // A page's row opens one of its copies: this page is the row whose page has the open session among its copies.
  const here = pages.find(
    (p) => p.id === SID || p.open_id === SID || p.copies.some((c) => c.id === SID),
  )?.id;
  return (
    <AppSidebar
      themeSwitch={
        serviceKeepsTheme() ? { onFail: (text) => void REVIEW_IO.fail(text) } : undefined
      }
      version=""
      view=""
      {...(ACCOUNT
        ? {
            views: CLOUD_VIEWS,
            phoneViews: true,
            brand: { name: "austere cloud", href: "/" },
            footer: <AccountFooter account={ACCOUNT} />,
          }
        : {})}
      viewHref={(v) => `/?view=${v}`}
      counts={{ inbox: projects.reduce((n, p) => n + p.needs_you, 0), settings: waiting }}
      search={
        // The hub's search is a page of the hub: this form goes there.
        <form className="search" role="search" action="/" method="get">
          <input type="hidden" name="view" value="search" />
          <SearchField />
        </form>
      }
      inbox={
        inbox
          ? {
              inbox,
              needsYou: projects.reduce((n, p) => n + p.needs_you, 0),
              pageHref: (p) => openUrl(p.open_id),
              pageMenu: ACCOUNT ? undefined : rowMenu,
              inboxHref: "/?view=inbox",
              archivedHref: "/?view=pages&archived=1",
              currentId: here,
              collapsed: closedSections.includes("inbox"),
              onToggle: () => toggleSection("inbox"),
            }
          : undefined
      }
      local={
        ACCOUNT
          ? undefined
          : {
              cards: { href: "/?view=cards" },
              chat: { href: "/?view=chat" },
              allPages: { count: inbox?.total, href: "/?view=pages" },
              pinned: {
                rows: pins,
                pageHref: (p) => openUrl(p.open_id),
                pageMenu: rowMenu,
                currentId: here,
                collapsed: closedSections.includes("pinned"),
                onToggle: () => toggleSection("pinned"),
                onReorder: (ids) => {
                  setPinOrder(ids);
                  void savePinOrder(ids, REVIEW_IO);
                },
              },
              settings: { href: "/?view=settings" },
              projects: {
                projects: sideProjects,
                status,
                onRetry: () => void loadSide(new AbortController().signal),
                collapsed: closedSections.includes("projects"),
                onToggle: () => toggleSection("projects"),
                closed,
                onToggleProject: toggleClosed,
                selected: "",
                projectHref: (id) => `/?project=${encodeURIComponent(id)}`,
                onSelect: () => {},
                allHref: "/?view=pages",
                onMore: loadMoreProject,
                pageMenu: rowMenu,
                pageHref: (p) => openUrl(p.open_id),
                currentId: here,
              },
            }
      }
      projects={{
        projects,
        pages,
        selected: "",
        collapsed: closed,
        // The shared group is the cloud's Shared view, not a project of the hub. The rest name Pages: without a view
        // the cloud hub opens the last one used, which may be Shared.
        projectHref: (id) =>
          id === SHARED ? "/?view=shared" : `/?view=pages&project=${encodeURIComponent(id)}`,
        allHref: "/?view=pages",
        onSelect: () => {},
        onToggle: toggleClosed,
        pageHref: (p) => openUrl(p.open_id),
        pageMenu: ACCOUNT
          ? undefined
          : (p) =>
              sidebarPageMenu(
                p,
                (q) => openUrl(q.open_id),
                REVIEW_IO,
                pinned.has(p.id),
                projects,
                hostedPages !== false,
              ),
        currentId: SID,
        status,
        onRetry: () => void loadSide(new AbortController().signal),
        ...(ACCOUNT
          ? {
              pageHref,
              service: "austere cloud",
              // A reviewer has no pages of their own to publish: no command here.
              empty: <>No pages yet.</>,
            }
          : {}),
      }}
    />
  );
}
