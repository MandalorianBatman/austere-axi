// The owner's way between pages: the data and actions behind search (palette.tsx, Ctrl/Cmd+K everywhere), the review
// header's crumb and copy switcher, and "Next page with unanswered notes". Its routes (/hub/api/*) answer the owner only.
import { create } from "zustand";
import type { CopySummary, PagesResponse, SearchResponse } from "../shared/hub-api.ts";
import { chatName } from "../shared/chat-name.ts";
import { statusText } from "./format.ts";
import { openLink } from "./hub-http.ts";
import { flash } from "./review-banner.ts";
import { showShare } from "./review-share.ts";
import { post } from "./review-bridge.ts";
import { SID, onPageLeave, openHref, thisPage } from "./review-env.ts";

interface NavState {
  /** This page and its copies in other worktrees; null until the hub answers. */
  page: CopySummary | null;
  /** The quick switcher is open. */
  switcher: boolean;
}

export const useNav = create<NavState>()(() => ({ page: null, switcher: false }));

/** What had focus when the switcher opened: the dialog has no trigger, so it gives focus back to this. */
let returnFocus: Element | null = null;

export function openSwitcher(from?: Element | null): void {
  if (useNav.getState().switcher) return;
  returnFocus = from ?? document.activeElement;
  useNav.setState({ switcher: true });
}
export const closeSwitcher = (): void => useNav.setState({ switcher: false });
export const toggleSwitcher = (): void =>
  useNav.getState().switcher ? closeSwitcher() : openSwitcher();

/** The switcher has closed: focus what had it (the frame, a button, the ⋯ menu's button). */
export function restoreFocus(event: Event): void {
  event.preventDefault();
  if (returnFocus instanceof HTMLElement && returnFocus.isConnected) returnFocus.focus();
  returnFocus = null;
}

/** The statement a search hit opened this page at, outlined once the frame has rendered. */
let part: string | null = null;

// The page is left: its summary, its switcher and the part it was asked to outline are not the next page's.
onPageLeave(() => {
  useNav.setState({ page: null, switcher: false });
  returnFocus = null;
  part = null;
});

/** Read what the address says to do (`#part=` outlines a statement, `#share` brings the Share section), then drop it. */
function readFragment(): void {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const asked = ["part", "share"].filter((k) => fragment.has(k));
  if (!asked.length) return;
  part = fragment.get("part") ?? part;
  for (const k of asked) fragment.delete(k);
  history.replaceState(
    history.state,
    "",
    `${location.pathname}${location.search}${fragment.size ? `#${fragment}` : ""}`,
  );
  if (asked.includes("share")) showShare();
}

/** The owner's page only. A search hit on this very page changes only the fragment: that is heard too. */
export function startNav(): () => void {
  readFragment();
  window.addEventListener("hashchange", readFragment);
  return () => window.removeEventListener("hashchange", readFragment);
}

/** The frame has rendered: outline the part a search hit named, once. */
export function frameReady(): void {
  if (!part) return;
  post({ type: "highlight", ids: [part], scroll: true });
  part = null;
}

/** A page the owner opened lately, newest first: what the quick switcher lists before anything is typed. */
export interface Recent {
  id: string;
  title: string;
  project: string;
  rel_path: string;
}

const RECENT = "austere:recent-pages";
export const RECENT_MAX = 12;

export function recents(): Recent[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(RECENT) || "[]");
    return Array.isArray(raw)
      ? raw
          .filter(
            (r): r is Recent =>
              !!r &&
              typeof r === "object" &&
              typeof r.id === "string" &&
              typeof r.title === "string",
          )
          .slice(0, RECENT_MAX)
      : [];
  } catch {
    return [];
  }
}

function remember(r: Recent): void {
  // One entry a page: a copy in another worktree replaces it.
  const list = [
    r,
    ...recents().filter(
      (x) => x.id !== r.id && !(x.project === r.project && x.rel_path === r.rel_path),
    ),
  ].slice(0, RECENT_MAX);
  try {
    localStorage.setItem(RECENT, JSON.stringify(list));
  } catch {
    // private mode: no recents
  }
}

/** Reads this page's summary from the hub, for the breadcrumb and the copy switcher, and files it under "opened lately". */
export async function loadPage(signal: AbortSignal): Promise<void> {
  const visit = thisPage();
  try {
    const r = await fetch(`/hub/api/page/${visit.id}`, { signal });
    if (!r.ok) return;
    const page = (await r.json()) as CopySummary;
    // Another page is shown now: this summary is not its.
    if (!visit.live()) return;
    useNav.setState({ page });
    remember({
      id: page.id,
      title: page.title || page.rel_path,
      project: page.project?.name ?? "",
      rel_path: page.rel_path,
    });
  } catch {
    // the server is gone: the crumb still links to the hub
  }
}

/** One row of the quick switcher. */
export interface Item {
  href: string;
  title: string;
  sub: string;
  kind: "recent" | "page" | "part";
  /** A part's statement id, shown as a mono chip before it. */
  chip?: string;
  /** What a page holds for the owner or an agent, on the row's right. */
  status?: { text: string; loud: boolean };
}

/** The switcher's groups, in the order its items come. */
export const GROUPS: [Item["kind"], string][] = [
  ["recent", "Opened lately"],
  ["page", "Pages"],
  ["part", "Parts of pages"],
];

/** What the switcher lists before anything is typed: the pages opened lately, this one left out. */
export function recentItems(): Item[] {
  return recents()
    .filter((r) => !location.pathname.includes(r.id))
    .map((r) => ({
      href: openLink(r.id),
      title: r.title,
      sub: [r.project, r.rel_path].filter(Boolean).join(" / "),
      kind: "recent" as const,
    }));
}

/** Searches every page, chat name and part; null when austere-axi cannot be reached. */
export async function search(q: string, signal: AbortSignal): Promise<Item[] | null> {
  let data: SearchResponse;
  try {
    const r = await fetch(
      `/hub/api/search?${new URLSearchParams({ q, tz: Intl.DateTimeFormat().resolvedOptions().timeZone })}`,
      { signal },
    );
    if (!r.ok) throw new Error(String(r.status));
    data = (await r.json()) as SearchResponse;
  } catch {
    return null;
  }
  // Pages opened lately come first among the pages that match.
  const order = new Map(recents().map((r, i) => [`${r.project}\0${r.rel_path}`, i]));
  const rank = (key: string): number => order.get(key) ?? RECENT_MAX;
  const pages = [...data.pages].sort(
    (a, b) => rank(`${a.project}\0${a.rel_path}`) - rank(`${b.project}\0${b.rel_path}`),
  );
  return [
    ...pages.map((p): Item => {
      const { text, tone } = statusText(p);
      return {
        href: openLink(p.open_id),
        title: p.title || p.rel_path,
        sub: [p.chat ? chatName(p.chat) : "Unknown chat", p.project ?? p.rel_path].join(" · "),
        kind: "page",
        status: tone && { text, loud: tone !== "agent" },
      };
    }),
    ...data.parts.map((x): Item => {
      const page = x.title || x.file.split(/[\\/]/).pop() || x.file;
      return {
        href: `${openLink(x.artifact_id)}?part=${encodeURIComponent(x.statement)}`,
        title: x.snippet || page,
        sub: [x.component, `in ${page}`, x.copy].filter(Boolean).join(" · "),
        kind: "part",
        chip: x.statement,
      };
    }),
  ];
}

/** Opens the next page of the list with notes no agent answered, at the copy that holds them. */
export async function nextUnanswered(): Promise<void> {
  const page = thisPage();
  let list: PagesResponse;
  try {
    const r = await fetch("/hub/api/pages", { signal: page.signal });
    if (!r.ok) throw new Error(String(r.status));
    list = (await r.json()) as PagesResponse;
  } catch {
    if (page.live()) flash("Could not reach austere-axi.");
    return;
  }
  // The owner went to another page meanwhile: "next" was asked from this one.
  if (!page.live()) return;
  const pages = list.pages.filter((p) => p.unanswered > 0);
  const here = pages.findIndex((p) => p.copies.some((c) => c.id === page.id));
  const next = here < 0 ? pages[0] : pages.slice(here + 1).concat(pages.slice(0, here))[0];
  if (!next)
    return flash(
      here < 0 ? "No page has unanswered notes." : "No other page has unanswered notes.",
    );
  const copy = next.copies.find((c) => c.unanswered > 0 && !c.missing);
  openHref(openLink(copy?.id ?? next.open_id));
}
