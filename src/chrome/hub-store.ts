// The hub's view state in one store (zustand): which view and filters the URL names, the frame's lists, the
// status line. URL sync is here too: `go` pushes the URL, `popstate` reads it back. Views load their own data
// in effects (hub-load.ts) and read again when `version` moves, or `pulses` for a view that follows the pulse.
import { create } from "zustand";
import type { AccessRequestsResponse } from "../cli/server.ts";
import type {
  CloudPagesResponse,
  PagesResponse,
  PagesView,
  ProjectSummary,
  ProjectsResponse,
  SharedResponse,
  ShellPage,
  SidebarInbox,
  SidebarResponse,
  SidebarRow,
} from "../shared/hub-api.ts";
import { CLOUD_VIEWS, LEGACY_VIEWS, isView } from "./views.ts";
import type { SideStatus, View } from "./views.ts";
import { CLOUD } from "./hub-env.ts";
import { loadHostedPages } from "./hosted-state.ts";
import { get } from "./hub-http.ts";
import { sharedPage } from "./review-side.ts";
import { pinMark, pinsAfterRead } from "./page-actions.ts";
import { CLOSED_PROJECTS, flip, store, stored } from "./side-state.ts";

/** The view the hub opened on last. */
const LAST_VIEW = "austere:hub:view";

/**
 * The view the hub opens on with no other say: the Inbox (everything agents need from the owner, cards and review
 * pages), and on austere-cloud (no cards) the pages.
 */
const HOME: View = CLOUD ? "pages" : "inbox";
const views = CLOUD ? CLOUD_VIEWS : undefined;

export interface State {
  view: View;
  /** `?project=`: a project's name, id or folder; "" for every project. */
  project: string;
  pagesView: PagesView;
  /** The search (view search) or the notes filter (view notes). */
  q: string;
  status: string;
  author: string;
  device: string;
  /** `?chat=`: the chat the Inbox is filtered to, or the Chats view has open; "" for none. */
  chat: string;
  /** `?card=`: the card the Chats view opens its chat at; "" for none. */
  card: string;
  /** `?agent=`: the subagent of that chat whose conversation is shown, read only. */
  agent: string;
  /** `?pane=ticket`: on a phone, the ticket instead of the chat (no chat: the list). */
  pane: string;
}

function fromUrl(): State {
  const p = new URLSearchParams(location.search);
  const asked = p.get("view");
  const pagesView: PagesView = p.has("all") ? "all" : p.has("archived") ? "archived" : "open";
  let view: View;
  if (asked === "search" || isView(asked, views)) view = asked;
  // Links from before the Chats and Inbox tabs: the Cards view is the Inbox now, the Mothership's view a chat.
  else if (!CLOUD && asked && Object.hasOwn(LEGACY_VIEWS, asked)) view = LEGACY_VIEWS[asked];
  // Links from before the shell: `/?q=…` searched, `/?all=1` and `/?archived=1` were the page lists.
  else if (p.get("q")) view = "search";
  else if (pagesView !== "open") view = "pages";
  else {
    const last = stored<string>(LAST_VIEW, HOME);
    view = isView(last, views)
      ? last
      : !CLOUD && Object.hasOwn(LEGACY_VIEWS, last)
        ? LEGACY_VIEWS[last]
        : HOME;
  }
  return {
    view,
    project: p.get("project") || "",
    pagesView,
    q: p.get("q") || "",
    status: p.get("status") || "",
    author: p.get("author") || "",
    device: p.get("device") || "",
    chat: p.get("chat") || "",
    card: p.get("card") || "",
    agent: p.get("agent") || "",
    pane: p.get("pane") || "",
  };
}

export function toUrl(s: State): string {
  const p = new URLSearchParams();
  p.set("view", s.view);
  if (s.project) p.set("project", s.project);
  if ((s.view === "chats" || s.view === "inbox") && s.chat) p.set("chat", s.chat);
  if (s.view === "chats" && s.chat && s.card) p.set("card", s.card);
  if (s.view === "pages" && s.pagesView !== "open") p.set(s.pagesView, "1");
  if ((s.view === "search" || s.view === "notes") && s.q) p.set("q", s.q);
  if (s.view === "notes") {
    if (s.status) p.set("status", s.status);
    if (s.author) p.set("author", s.author);
    if (s.device) p.set("device", s.device);
  }
  if (s.view === "chats" && s.chat) {
    if (s.agent) p.set("agent", s.agent);
    if (s.pane === "ticket") p.set("pane", "ticket");
  }
  return `/?${p}`;
}

/**
 * Whose read the lists came from: the owner's (a move, a change they made, coming back to the tab) or the pulse's
 * (hub-watch.ts: something changed while nobody asked).
 */
export type ReadCause = "owner" | "pulse";

interface Hub {
  state: State;
  /** The view search returns to when its box is emptied. */
  previous: View;
  projects: ProjectSummary[];
  sidePages: ShellPage[];
  /** austere cloud: the pages other accounts shared with this one, its sidebar's "Shared with you" group (empty locally). */
  sharedPages: ShellPage[];
  /** The server's Inbox summary, whose count the Inbox tab shows; null on austere cloud, which has no such route. */
  sideInbox: SidebarInbox | null;
  /** The pinned pages in the owner's order, Pages' Pinned group; empty hides it (and on austere cloud). */
  sidePins: SidebarRow[];
  /**
   * The local hub: the account's pages on austere cloud that are not pages here, for the "On austere cloud" group of
   * Pages. Null until the server has answered (and on austere cloud itself, whose own lists these are).
   */
  cloudPages: CloudPagesResponse | null;
  /** Whether the lists behind the top bar or the sidebar have been read, are on their way, or could not be. */
  sideStatus: SideStatus;
  /** Whose read the lists on screen came from. */
  sideCause: ReadCause;
  /** Access requests waiting for the owner: a count on Settings. */
  waitingPeople: number;
  /** Projects the owner folded: they show their pages until then. */
  closedProjects: string[];
  /** Moves when every view should read again. */
  version: number;
  /** Moves when the pulse found a change: the views that follow it read again (hub-load.ts), Settings does not. */
  pulses: number;
  /** The pulse's `chats`: moves as a chat's session record grows or its process ends; the Chats view follows it. */
  chatsTick: string;
}

const initial = fromUrl();

export const useHub = create<Hub>(() => ({
  state: initial,
  previous: initial.view === "search" ? HOME : initial.view,
  projects: [],
  sidePages: [],
  sharedPages: [],
  sideInbox: null,
  sidePins: [],
  cloudPages: null,
  sideStatus: "loading",
  sideCause: "owner",
  waitingPeople: 0,
  closedProjects: stored<string[]>(CLOSED_PROJECTS, []),
  version: 0,
  pulses: 0,
  chatsTick: "",
}));

const set = useHub.setState;
const read = useHub.getState;

type ClickLike = {
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  button: number;
  preventDefault(): void;
};

/** How the hub moves the address: the owner's app (shell.tsx) hands its router here, so every move is one it sees. */
let navigate = (href: string, replace: boolean): void =>
  replace ? history.replaceState(null, "", href) : history.pushState(null, "", href);
export function setNavigate(fn: (href: string, replace: boolean) => void): void {
  navigate = fn;
}

/** Move to another view or filter; `e`: the click that asked, whose default this replaces. */
export function go(e: ClickLike | null, next: Partial<State>, push = true): void {
  if (e && (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1)) return;
  e?.preventDefault();
  const now = read();
  let state = { ...now.state, ...next };
  if (next.view && next.view !== "notes" && next.view !== "search")
    state = { ...state, q: "", status: "", author: "", device: "" };
  // A chat, a card, a subagent and the phone's ticket belong to the view that named them; a move to a view alone, or to
  // another chat (the Inbox's click on a card names both), leaves them unless the move names them again.
  if (next.view && next.chat === undefined)
    state = { ...state, chat: "", card: "", agent: "", pane: "" };
  else if (next.chat !== undefined)
    state = {
      ...state,
      card: next.card ?? "",
      agent: next.agent ?? "",
      pane: next.pane ?? "",
    };
  if (state.view !== "search") store(LAST_VIEW, state.view);
  navigate(toUrl(state), !push);
  set({
    state,
    previous: now.state.view === "search" ? now.previous : now.state.view,
  });
}

export function toggleProject(id: string): void {
  set({ closedProjects: flip(CLOSED_PROJECTS, read().closedProjects, id) });
}

/** The pinned rows in `ids` order, before the server has said so. */
export function setPinOrder(ids: string[]): void {
  const byId = new Map(read().sidePins.map((r) => [r.id, r]));
  set({ sidePins: ids.flatMap((id) => byId.get(id) ?? []) });
}

let cloudLoad: AbortController | null = null;

/**
 * The account's pages on austere cloud. Read apart from the other lists: the server waits a few seconds on the
 * service, and nothing else waits with it. A read that fails (the local server is gone, or is an older one with no
 * such route) keeps what is shown.
 */
async function loadCloudPages(): Promise<void> {
  if (CLOUD) return;
  cloudLoad?.abort();
  const mine = (cloudLoad = new AbortController());
  try {
    const cloudPages = await get<CloudPagesResponse>("/hub/api/cloud/pages", mine.signal);
    if (!mine.signal.aborted) set({ cloudPages });
  } catch {
    // keep the last answer
  }
}

let sideLoad: AbortController | null = null;
/** A read for the owner has not landed yet: the next one that lands is theirs, whoever asked for it. */
let ownerWaits = false;

/** The lists behind the top bar or the sidebar. A newer read drops an older one that is still on its way. */
export async function loadSide(cause: ReadCause = "owner"): Promise<void> {
  sideLoad?.abort();
  const mine = (sideLoad = new AbortController());
  if (cause === "owner") ownerWaits = true;
  const forOwner = ownerWaits;
  const mark = pinMark();
  // Not for a read the pulse asked for: a change on this machine says nothing about the account's pages on the
  // service, and a tab left in the background would have the server ask the service on its own.
  if (forOwner) void loadCloudPages();
  try {
    const [p, pages, asks, side, , shared] = await Promise.all([
      get<ProjectsResponse>("/hub/api/projects", mine.signal),
      // The counts and pins come from /hub/api/sidebar; the pages are read for the cloud's tree and a row's ⋯ menu (its copies).
      get<PagesResponse>("/hub/api/pages", mine.signal),
      // Access requests are the local server's: the cloud has none.
      CLOUD
        ? { waiting: [] }
        : get<AccessRequestsResponse>("/hub/api/people/requests", mine.signal),
      CLOUD ? null : get<SidebarResponse>("/hub/api/sidebar", mine.signal),
      // The Publish item's lock in every menu; never rejects. Only the owner changes it, in Settings: a read the pulse
      // asked for keeps the last answer (reading Settings also has the server ask Tailscale again).
      CLOUD || !forOwner ? null : loadHostedPages(mine.signal),
      // The cloud's pages shared with this account, as a page's own sidebar lists them. A failure lists none.
      CLOUD ? get<SharedResponse>("/hub/api/shared", mine.signal).catch(() => null) : null,
    ]);
    if (mine.signal.aborted) return;
    set({
      projects: p.projects,
      sidePages: pages.pages,
      sharedPages: shared ? shared.pages.map(sharedPage) : read().sharedPages,
      sideInbox: side?.inbox ?? null,
      // A save of the pin order on its way, or landed since this read began: the owner's order stands.
      sidePins: pinsAfterRead(mark, read().sidePins, side?.pins),
      sideStatus: "ready",
      sideCause: ownerWaits ? "owner" : "pulse",
      waitingPeople: asks.waiting.length,
    });
    ownerWaits = false;
  } catch {
    if (mine.signal.aborted) return;
    set({ sideStatus: "error" });
    // The owner's read ended, in an error they can see: what a later read finds is not theirs.
    ownerWaits = false;
  }
}

/**
 * What needs the owner, the Inbox's number: the cards waiting on them plus the pages that need them (the Inbox count
 * over every open page; a server from before it sent one: the projects' sum, which leaves out a page with no project).
 */
export const needsYou = (s: Hub): number =>
  (s.sideInbox?.cards_need ?? 0) +
  (s.sideInbox?.needs_you ?? s.projects.reduce((n, p) => n + p.needs_you, 0));

/** Read the open view and the frame's lists again (a change was made; the owner came back to the tab). */
export function reload(): void {
  set((s) => ({ version: s.version + 1 }));
  void loadSide();
}

/**
 * The same read, asked for by the pulse (hub-watch.ts): something changed while nobody asked. After the server
 * restarted, `version` moves too, so a view that does not follow the pulse (Settings) reads again: the server it
 * describes is another one. One `set`, so a view that follows both reads once.
 */
export function reloadForPulse(restarted = false): void {
  set((s) =>
    restarted ? { pulses: s.pulses + 1, version: s.version + 1 } : { pulses: s.pulses + 1 },
  );
  void loadSide("pulse");
}

/** The router moved the address (Back, a link): on the hub's own address, the view follows it. */
export function followUrl(): void {
  if (location.pathname !== "/") return;
  const next = fromUrl();
  if (toUrl(next) !== toUrl(read().state)) set({ state: next });
}

/** Start syncing with the URL and the tab. Returns what undoes it. */
export function start(): () => void {
  // The hub's own address names its view in full; a review page's address is left as it is.
  if (location.pathname === "/") navigate(toUrl(read().state), true);
  if (read().state.view !== "search") store(LAST_VIEW, read().state.view);
  const onVisible = (): void => {
    // Pages change while the tab sits in the background.
    if (document.visibilityState === "visible") reload();
  };
  document.addEventListener("visibilitychange", onVisible);
  void loadSide();
  return () => {
    document.removeEventListener("visibilitychange", onVisible);
    sideLoad?.abort();
    cloudLoad?.abort();
  };
}
