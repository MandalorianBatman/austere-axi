// The home page's state in one store (zustand): what the URL asks for, the pages and how reading them went. The router
// (shell.tsx) owns the address: a link moves it, `followUrl` reads it back. Settings loads its own data (hub-load.ts)
// and reads again when `version` moves.
import { create } from "zustand";
import type { AccessRequestsResponse } from "../cli/server.ts";
import type { PagesResponse, PageStatus, ShellPage } from "../shared/hub-api.ts";
import { get } from "./hub-http.ts";

/** What the address asks for. Any other `?view=` (the hub's screens before the one list) is the list. */
export interface State {
  view: "list" | "settings";
  /** A project's id, "none" for the pages without one, "" for every page. */
  project: string;
  /** A chat's id: the pages it made or wrote last. */
  chat: string;
  archived: boolean;
}

function fromUrl(): State {
  const p = new URLSearchParams(location.search);
  return {
    view: p.get("view") === "settings" ? "settings" : "list",
    project: p.get("project") || "",
    chat: p.get("chat") || "",
    archived: p.has("archived"),
  };
}

/** The address of the list with some filters. */
export function listUrl(s: Partial<State>): string {
  const p = new URLSearchParams();
  if (s.archived) p.set("archived", "1");
  if (s.project) p.set("project", s.project);
  if (s.chat) p.set("chat", s.chat);
  return p.size ? `/?${p}` : "/";
}

/**
 * Whose read the lists came from: the owner's (a move, a change they made, coming back to the tab) or the pulse's
 * (hub-watch.ts: something changed while nobody asked).
 */
export type ReadCause = "owner" | "pulse";

interface Hub {
  state: State;
  /** Every page open for review. */
  pages: ShellPage[];
  /** The archived ones; null until the owner asks for them. */
  archived: ShellPage[] | null;
  /** Every project a page can be moved to. */
  projects: PagesResponse["projects"];
  /** Copies open for review whose file is gone. */
  missing: number;
  /** Access requests waiting for the owner: a count on Settings. */
  waitingPeople: number;
  /** Whether the lists have been read, are on their way, or could not be. */
  status: "loading" | "ready" | "error";
  /** The lists were read at least once: a later read that fails leaves them as they were. */
  listed: boolean;
  /** Whose read the lists on screen came from. */
  cause: ReadCause;
  /** Moves when Settings should read again. */
  version: number;
}

export const useHub = create<Hub>(() => ({
  state: fromUrl(),
  pages: [],
  archived: null,
  projects: [],
  missing: 0,
  waitingPeople: 0,
  status: "loading",
  listed: false,
  cause: "owner",
  version: 0,
}));

const set = useHub.setState;
const read = useHub.getState;

let loading: AbortController | null = null;
/** A read for the owner has not landed yet: the next one that lands is theirs, whoever asked for it. */
let ownerWaits = false;

/** Read the lists. A newer read drops an older one that is still on its way. */
export async function loadPages(cause: ReadCause = "owner"): Promise<void> {
  loading?.abort();
  const mine = (loading = new AbortController());
  if (cause === "owner") ownerWaits = true;
  try {
    const [open, archived, asks] = await Promise.all([
      get<PagesResponse>("/hub/api/pages", mine.signal),
      read().state.archived
        ? get<PagesResponse>("/hub/api/pages?view=archived", mine.signal)
        : null,
      get<AccessRequestsResponse>("/hub/api/people/requests", mine.signal),
    ]);
    if (mine.signal.aborted) return;
    set({
      pages: open.pages,
      archived: archived?.pages ?? null,
      projects: open.projects,
      missing: open.missing,
      status: "ready",
      listed: true,
      cause: ownerWaits ? "owner" : "pulse",
      waitingPeople: asks.waiting.length,
    });
    ownerWaits = false;
  } catch {
    if (mine.signal.aborted) return;
    set({ status: "error" });
    // The owner's read ended, in an error they can see: what a later read finds is not theirs.
    ownerWaits = false;
  }
}

const NEEDS_YOU = new Set<PageStatus>(["asks", "held", "new", "changed"]);
/** The page is in the list's first group. */
export const needsYou = (p: ShellPage): boolean => NEEDS_YOU.has(p.status);

/** Read the lists and Settings again (a change was made; the owner came back to the tab). */
export function reload(): void {
  set((s) => ({ version: s.version + 1 }));
  void loadPages();
}

/**
 * The same read, asked for by the pulse (hub-watch.ts): something changed while nobody asked. After the server
 * restarted, Settings reads again too: the server it describes is another one.
 */
export function reloadForPulse(restarted = false): void {
  if (restarted) set((s) => ({ version: s.version + 1 }));
  void loadPages("pulse");
}

/** The router moved the address (a link, Back): on the home page's own address, the view follows it. */
export function followUrl(): void {
  if (location.pathname !== "/") return;
  const state = fromUrl();
  const archived = state.archived && !read().state.archived;
  set({ state });
  if (archived) void loadPages();
}

/** Read the lists, and again each time the owner comes back to the tab. */
export function start(): void {
  document.addEventListener("visibilitychange", () => {
    // Pages change while the tab sits in the background.
    if (document.visibilityState === "visible") reload();
  });
  void loadPages();
}
