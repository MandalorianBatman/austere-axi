// What the page knows: the boot object the server (or, hosted, the shell's JSON) hands it, who is looking, and the
// browser storage helpers. Which page is shown (BOOT, SID, BASE) and who is looking at it (HOSTED, VIEWER and what
// follows from them) change only in the owner's app (shell.tsx), which opens another page in the same document through
// enterPage: locally always as the owner, on austere-cloud as the signed-in account.
//
// The local server inlines the boot object as window.__AUSTERE__. The hosted service's CSP forbids inline
// scripts, so it ships the same object as JSON in <script type="application/json" id="austere-boot">.
import { LIMITS } from "../shared/sync.ts";
import type { Boot } from "./review-types.ts";

/**
 * A review page the Chats view shows inside the ticket (`?embed=1`, in a frame): the page without the top bar or the
 * ways out to the hub, which the hub around it already has.
 */
export const EMBEDDED = window.top !== window && new URLSearchParams(location.search).has("embed");

/** The document's own boot: the page it was served for (none for the owner's app opened at the hub). */
const DOC: Boot =
  (window as Window & { __AUSTERE__?: Boot }).__AUSTERE__ ??
  JSON.parse(document.getElementById("austere-boot")?.textContent || "{}");
/** The page shown. Read it when it is needed: after an await it may be another page's (see thisPage). */
export let BOOT: Boot = DOC;
export let SID = BOOT.id;
// Hosted mode (austere-cloud, docs/sync-protocol.md): a reviewer page that syncs over the
// page's WebSocket instead of the local event stream and has no owner controls.
export let HOSTED: NonNullable<Boot["hosted"]> | null = DOC.hosted || null;
/** The service's account sign-in (same origin, a plain navigation), when it has one; it brings the viewer back to this page. */
export let SIGN_IN = signInOf(HOSTED);
export let BASE = BOOT.hosted?.base ?? `/s/${SID}`;

function signInOf(hosted: Boot["hosted"]): string | null {
  return typeof hosted?.signIn === "string" &&
    hosted.signIn.startsWith("/") &&
    !hosted.signIn.startsWith("//")
    ? hosted.signIn
    : null;
}

/** One visit of a page: where its requests go, and whether it is still the page shown. */
export interface PageVisit {
  readonly id: string;
  readonly base: string;
  /** Aborted when the page is left: pass it to a request started for this page. */
  readonly signal: AbortSignal;
  /** Still the page shown: check it after an await, before writing anything the page shows. */
  live(): boolean;
}
let visitCtl = new AbortController();
let visit = visitOf(visitCtl);
function visitOf(ctl: AbortController): PageVisit {
  return { id: SID, base: BASE, signal: ctl.signal, live: () => !ctl.signal.aborted };
}
/** The visit of the page shown now. Take it before an await; after it, use its `base` and check `live()`. */
export const thisPage = (): PageVisit => visit;

/** The tab's title as the server wrote it into this document. */
const SERVED_TITLE = document.title;
/**
 * The tab still has the title the server wrote for the page shown: the page this document was served for, before anything
 * (the owner's app, moving away and back) named the tab otherwise.
 */
export const tabAsServed = (): boolean =>
  !!DOC.id && DOC.id === SID && document.title === SERVED_TITLE;

const entered: (() => void)[] = [];
const left: (() => void)[] = [];
/** Run `fn` each time another page is opened in this document, after BOOT, SID and BASE moved to it. */
export const onPageEnter = (fn: () => void): void => void entered.push(fn);
/** Run `fn` when the page shown is left: stop its timers, forget what it cached. */
export const onPageLeave = (fn: () => void): void => void left.push(fn);

/** The page shown is left (the owner's app moved to another page or to the hub): its requests abort, its state goes. */
export function leavePage(): void {
  if (visitCtl.signal.aborted) return;
  visitCtl.abort();
  for (const fn of left) fn();
}

/** Show `boot`'s page in this document (the owner's app): the page before it is left first. */
export function enterPage(boot: Boot): void {
  leavePage();
  BOOT = boot;
  SID = boot.id;
  BASE = boot.hosted?.base ?? `/s/${SID}`;
  // Who is looking, as this page's boot says, before anything of the page reads it (the store's reset among them).
  HOSTED = boot.hosted || null;
  SIGN_IN = signInOf(HOSTED);
  VIEWER = boot.viewer || OWNER_VIEWER;
  OWNER = !HOSTED && VIEWER.role === "owner";
  ACCOUNT = HOSTED ? (boot.account ?? null) : null;
  NAV = OWNER || !!ACCOUNT;
  visitCtl = new AbortController();
  visit = visitOf(visitCtl);
  for (const fn of entered) fn();
}

/** Open another page or the hub: a full load in a page's own document; the owner's app routes it (setOpen). */
let open = (href: string): void => location.assign(href);
export const openHref = (href: string): void => open(href);
export function setOpen(fn: (href: string) => void): void {
  open = fn;
}

const OWNER_VIEWER: NonNullable<Boot["viewer"]> = { role: "owner", name: "" };
export let VIEWER = DOC.viewer || OWNER_VIEWER;
export let OWNER = !HOSTED && VIEWER.role === "owner";
/** The signed-in account behind a hosted page, when the viewer has one and access. */
export let ACCOUNT = HOSTED ? (DOC.account ?? null) : null;
/** The Go to page switcher and the link home: the local owner's, and a hosted viewer signed in to an account. */
export let NAV = OWNER || !!ACCOUNT;
export const NAME_MAX = LIMITS.nameChars;
export const LS = {
  get<T>(key: string, fallback: T): T {
    try {
      const v = localStorage.getItem(key);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // storage full or blocked; state stays in memory
    }
  },
  remove(key: string) {
    try {
      localStorage.removeItem(key);
    } catch {
      // blocked storage
    }
  },
};
export const SS = {
  get<T = unknown>(key: string): T | null {
    try {
      return JSON.parse(sessionStorage.getItem(key) || "null");
    } catch {
      return null;
    }
  },
  /** False when the write failed (blocked storage, quota). */
  set(key: string, value: unknown): boolean {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  },
};

export const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));

export const UNREACHABLE = "Could not reach austere-axi. Check that it is still running.";

/** The server's reason for a failed request, else its status. */
export async function failure(r: Response): Promise<string> {
  const d = (await r.json().catch(() => ({}))) as { error?: string };
  return d.error || `error ${r.status}`;
}

/** Apple platforms write the shortcut modifier as ⌘, the rest as Ctrl. */
const APPLE = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
/** A shortcut as this platform writes it: `shortcut("K")` is "⌘K" on a Mac, "Ctrl K" elsewhere. */
export const shortcut = (key: string): string => (APPLE ? `⌘${key}` : `Ctrl ${key}`);
