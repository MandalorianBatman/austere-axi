// The local owner's top bar, above the hub's views and above a review page (shell.tsx): the mark and name, the two
// tabs (Chats and Inbox), then search, the theme switch, Settings and the menu of Pages, Notes and Runs. At 480 px and under the hub's tab bar (projects-sidebar.tsx TabBar)
// holds the views, and the bar is only the search box, there while the owner searches.
import { useEffect } from "react";
import type { MouseEvent, ReactElement, ReactNode } from "react";
import { flushSync } from "react-dom";
import { create } from "zustand";
import { Ellipsis, Inbox, MessageSquare, Settings } from "lucide-react";
import { LogoMark } from "./logo-mark.tsx";
import { ThemeSwitch } from "./theme-switch.tsx";
import { plural } from "./format.ts";
import { ViewsMenu } from "./views-menu.tsx";
import { MENU_VIEWS } from "./views.ts";
import type { NavView, View } from "./views.ts";

/** A phone's search box is shown from the press on a view header's search button until it is left empty. */
const useBar = create(() => ({ search: false }));

export function openPhoneSearch(): void {
  // Drawn before the press is over: a phone shows its keyboard only for a focus made within it.
  flushSync(() => useBar.setState({ search: true }));
  document.querySelector<HTMLInputElement>("#topbar .search input")?.focus();
}

export function closePhoneSearch(): void {
  useBar.setState({ search: false });
}

const TABS = [
  { id: "chats", label: "Chats", Icon: MessageSquare },
  { id: "inbox", label: "Inbox", Icon: Inbox },
] as const;

export interface TopBarProps {
  /** The build's version, in the name's tooltip. */
  version: string;
  /** The view the page is on; "" on a review page. */
  view: View | "";
  viewHref(view: NavView): string;
  onView(e: MouseEvent | null, view: NavView): void;
  /** What needs the owner (Inbox) and people waiting for access (Settings). */
  counts: { inbox: number; settings: number };
  search: ReactNode;
  /** Where the server keeps the owner's theme (serviceKeepsTheme); `onFail` says a refused save. */
  themeSwitch?: { onFail(text: string): void };
}

export function TopBar({
  version,
  view,
  viewHref,
  onView,
  counts,
  search,
  themeSwitch,
}: TopBarProps): ReactElement {
  const asked = useBar((s) => s.search);
  const searching = asked || view === "search";
  // Another view ends the phone's search; typing moves to the search view and keeps it.
  useEffect(() => {
    if (view !== "search") closePhoneSearch();
  }, [view]);
  const link = (id: NavView) => ({
    href: viewHref(id),
    "data-view": id,
    "aria-current": view === id ? ("page" as const) : undefined,
    onClick: (e: MouseEvent) => onView(e, id),
  });
  const waiting = counts.settings;
  return (
    <header id="topbar" className="topbar" data-search={searching || undefined}>
      <a className="tb-brand" {...link("inbox")} data-view={undefined} aria-current={undefined}>
        <LogoMark />
        <span className="tb-name" title={version ? `austere-axi ${version}` : undefined}>
          austere-axi
        </span>
      </a>
      <nav className="tb-tabs" aria-label="Views">
        {TABS.map(({ id, label, Icon }) => (
          <a key={id} className="tb-tab" {...link(id)}>
            <Icon aria-hidden="true" />
            <span className="label">{label}</span>
            {id === "inbox" && counts.inbox ? (
              <span className="tb-count">
                <span aria-hidden="true">{counts.inbox}</span>
                <span className="sr-only">
                  {plural(counts.inbox, "page needs", "pages need")} you
                </span>
              </span>
            ) : null}
          </a>
        ))}
      </nav>
      <div
        className="tb-search"
        onBlur={(e) => {
          if (!e.currentTarget.querySelector("input")?.value) closePhoneSearch();
        }}
      >
        {search}
      </div>
      {themeSwitch ? <ThemeSwitch className="tb-btn" onFail={themeSwitch.onFail} /> : null}
      <a className="tb-btn tb-settings" title="Settings" {...link("settings")}>
        <Settings aria-hidden="true" />
        <span className="sr-only">Settings</span>
        {waiting ? (
          <span className="tb-count">
            <span aria-hidden="true">{waiting}</span>
            <span className="sr-only">
              {plural(waiting, "person asks", "people ask")} for access
            </span>
          </span>
        ) : null}
      </a>
      <ViewsMenu view={view} onPick={(v) => onView(null, v)}>
        <button
          type="button"
          className="tb-btn tb-menu"
          title="Menu"
          data-active={MENU_VIEWS.some((v) => v.id === view) || undefined}
        >
          <Ellipsis aria-hidden="true" />
          <span className="sr-only">Menu: Pages, Notes, Runs</span>
        </button>
      </ViewsMenu>
    </header>
  );
}
