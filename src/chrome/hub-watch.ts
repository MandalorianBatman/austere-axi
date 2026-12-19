// What the owner's app does while nobody is looking at it. The local hub only: austere-cloud has no "needs you".
//  - It reads its lists again when the server's pulse moved. While the hub is on screen the server pushes the pulse
//    (GET /hub/api/events, HubBoot.events). Otherwise (a hidden tab, a review page, a stream that is down) it asks
//    (GET /hub/api/pulse, every HubBoot.pulse ms). Neither is use: the server still idles out, and a tab that finds it
//    gone asks less often until it is back.
//  - It keeps the count of pages that need the owner in the tab's title and, in an installed app, on the app's icon.
//  - When the owner switched notifications on (Settings), it raises one for a page that newly needs them.
// All of it reads the hub's lists (hub-store.ts): a review page's own connection is one visit's and knows one page.
import type { AuthNotice, AuthPrompt } from "./hub-store.ts";
import type { FirstMateStatus, PulseResponse, ShellPage } from "../shared/hub-api.ts";
import { corePushed, readFirstMate } from "./core-client.ts";
import { BOOT, CLOUD } from "./hub-env.ts";
import { get } from "./hub-http.ts";
import { notify, unnotify } from "./hub-notify.ts";
import { needsYou, reloadForPulse, useHub } from "./hub-store.ts";
import { countTab } from "./tab-title.ts";

/** What the watch needs from the app around it (shell.tsx). */
export interface WatchApp {
  /** Open an address in the app. */
  open(href: string): void;
  /** The id in the address of the review page on screen; null on the hub. */
  shown(): string | null;
  /** Call `moved` whenever the address moved within the app. */
  onMove(moved: () => void): void;
}

/** Why a page needs the owner, each with a notification's second line: the most pressing first, as hub-reason.ts ranks them. */
const NEEDS: { is(p: ShellPage): boolean; says: string }[] = [
  { is: (p) => p.failed > 0, says: "The agent's last run failed." },
  { is: (p) => p.changed > 0, says: "The agent changed it since you looked." },
  { is: (p) => p.held > 0, says: "A note is held for you to release." },
];

/** The longest wait between two asks, while the server does not answer. */
const SLOWEST_MS = 60_000;

/** The tick the lists on screen are at least as new as; null until the first answer. */
let tick: string | null = null;
/**
 * The run of the server the views were read from; another one is a server that restarted. At first the document's: a
 * restart before the pulse's first answer (that ask failed: the server was going down) is still a restart.
 */
let run: string | null = BOOT.run ?? null;

/**
 * The lists' last read failed while the server is there: they are read again after `retryIn` more beats, then twice as
 * many, RETRIES tries in all. A beat is an answer of the pulse while the app asks, and `HubBoot.pulse` ms while the
 * stream is up. After that they wait for the next change, or for the owner (coming back to the tab reads them again).
 * A read that fails for good must not be asked for at every beat: each try is use, and would keep an idle server up. A read that lands, whoever asked for it, ends the failure: the next one has all its
 * tries (startWatch).
 */
const RETRIES = 6;
let retryIn = 1;
let beatsSinceFailure = 0;
let tries = 0;

/** Whether the failed read of the lists is due another try at this beat. */
function retryDue(): boolean {
  if (tries >= RETRIES || ++beatsSinceFailure < retryIn) return false;
  beatsSinceFailure = 0;
  retryIn *= 2;
  tries++;
  return true;
}

/** One pulse, asked for or pushed. `answered`: it counts towards a failed read's next try. */
function heard(now: PulseResponse, answered: boolean): void {
  // The first one is where the watch starts: the lists are being read for the first time anyway. A tick that moved is
  // a change. And a read of the lists that failed (the first one too) is tried again now that the server answers: the
  // tick it was read for is not news to a later pulse.
  const moved = tick !== null && now.tick !== tick;
  // A restart is news to Settings too, which does not follow the pulse: the server it describes is another one.
  const restarted = run !== null && now.run !== run;
  if (moved || restarted || (answered && useHub.getState().sideStatus === "error" && retryDue()))
    reloadForPulse(restarted);
  tick = now.tick;
  run = now.run;
  if (now.chat !== undefined && now.chat !== useHub.getState().chatTick)
    useHub.setState({ chatTick: now.chat });
  if (now.fleet !== undefined && now.fleet !== useHub.getState().fleetTick)
    useHub.setState({ fleetTick: now.fleet });
}

/** The server's stream; null while the tab does not want one. */
let source: EventSource | null = null;
/** Which round of asking is the current one; 0 while the stream is up. An answer of an earlier round is dropped. */
let asking = 0;
let rounds = 0;
let nextAsk: ReturnType<typeof setTimeout> | undefined;
/** While the stream is up, what counts a failed read's tries in the asks' place: a stream says nothing until a change. */
let beat: ReturnType<typeof setInterval> | undefined;

async function ask(every: number, waited: number, round: number, app: WatchApp): Promise<void> {
  let wait = every;
  try {
    const now = await get<PulseResponse>("/hub/api/pulse");
    if (round !== asking) return;
    heard(now, true);
    // The server answers, and the browser gave the stream up (a refusal ends an EventSource for good).
    if (source?.readyState === EventSource.CLOSED) follow(every, app);
  } catch {
    if (round !== asking) return;
    // No answer (the server idled out, or was stopped) or a refusal (signed out): ask less and less often. A server
    // that comes back answers with another tick, and the lists are read again.
    wait = Math.min(waited * 2, Math.max(every, SLOWEST_MS));
  }
  nextAsk = setTimeout(() => void ask(every, wait, round, app), wait);
}

/** Start asking, the first time in `delay` ms (0: in this call); nothing while a round is already on. */
function startAsking(every: number, delay: number, app: WatchApp): void {
  clearInterval(beat);
  if (asking) return;
  const round = (asking = ++rounds);
  const first = (): void => void ask(every, every, round, app);
  if (delay) nextAsk = setTimeout(first, delay);
  else first();
}

function stopAsking(every: number): void {
  if (!asking) return;
  asking = 0;
  clearTimeout(nextAsk);
  beat = setInterval(() => {
    if (useHub.getState().sideStatus === "error" && retryDue()) reloadForPulse();
  }, every);
}

/**
 * Hold the stream while the hub is on screen, and only then: a browser has six connections per address, and every
 * review page's tab holds one for its own stream.
 */
function follow(every: number, app: WatchApp): void {
  const wanted = document.visibilityState === "visible" && app.shown() === null;
  if (wanted && source && source.readyState !== EventSource.CLOSED) return;
  source?.close();
  source = null;
  if (!wanted) return startAsking(every, every, app);
  source = new EventSource("/hub/api/events");
  // Asking goes on until the stream says something: one that never does (a proxy that holds it back) changes nothing.
  source.addEventListener("pulse", (e: MessageEvent<string>) => {
    stopAsking(every);
    heard(JSON.parse(e.data) as PulseResponse, false);
  });
  source.addEventListener("core", (e: MessageEvent<string>) => {
    const { channel, payload } = JSON.parse(e.data) as { channel: string; payload?: unknown };
    if (channel === "inf:auth:prompt") useHub.setState({ authPrompt: payload as AuthPrompt });
    else if (channel === "inf:auth:notice") useHub.setState({ authNotice: payload as AuthNotice });
    else corePushed(channel);
  });
  source.addEventListener("first-mate", (e: MessageEvent<string>) => {
    useHub.setState({ firstMate: JSON.parse(e.data) as FirstMateStatus });
    corePushed();
  });
  // A stream that opens (again) may have missed a push.
  source.addEventListener("open", () => void readFirstMate().then(() => corePushed()));
  source.addEventListener("error", () => startAsking(every, every, app));
}

/** The Badging API (Chrome, Edge): a number on an installed app's icon. A tab has none; its title carries the count. */
function badge(count: number): void {
  const nav = navigator as Navigator & {
    setAppBadge?(count?: number): Promise<void>;
    clearAppBadge?(): Promise<void>;
  };
  const done = count > 0 ? nav.setAppBadge?.(count) : nav.clearAppBadge?.();
  // Refused (not installed, a browser that hides it): the title still says it.
  done?.catch(() => {});
}

/** The page is the one on screen, in a tab the owner can see. */
function looking(p: ShellPage, shown: string | null): boolean {
  return (
    shown !== null &&
    document.visibilityState === "visible" &&
    (p.id === shown || p.open_id === shown || p.copies.some((c) => c.id === shown))
  );
}

let counted = 0;
/** The list `needed` was built from: a read lands as a new array. */
let read: ShellPage[] | null = null;
/** The pages that needed the owner at the last read, each with which of NEEDS held; null before the first read. */
let needed: Map<string, boolean[]> | null = null;

function notifyNews(s: ReturnType<typeof useHub.getState>, app: WatchApp): void {
  // The number beside Inbox, in the top bar or the sidebar.
  const count = needsYou(s);
  if (count !== counted) {
    counted = count;
    countTab(count);
    badge(count);
  }
  if (s.sideStatus !== "ready" || s.sidePages === read) return;
  read = s.sidePages;
  const now = new Map<string, boolean[]>();
  for (const p of s.sidePages) {
    if (!p.needs_you) continue;
    const why = NEEDS.map((n) => n.is(p));
    now.set(p.id, why);
    // News is a need that was not there at the last read. One that went away (the owner looked at the page, released a
    // note) makes no news of the ones that stay.
    const before = needed?.get(p.id);
    const fresh = NEEDS.find((_, i) => why[i] && !before?.[i]);
    // Worth a notification: never on the first read, only when the read was the pulse's (not one the owner's own move
    // or change asked for), and not for the page they are looking at.
    if (!needed || !fresh || s.sideCause !== "pulse" || looking(p, app.shown())) continue;
    // The address is this page's, fixed now: by the click another page may be the one on screen.
    const href = `/s/${p.open_id}`;
    notify(p.id, p.title || p.rel_path, fresh.says, () => app.open(href));
  }
  if (needed) for (const id of needed.keys()) if (!now.has(id)) unnotify(id);
  needed = now;
}

/** Start watching. Call it before the lists are first read, so the first ask reaches the server before that read. */
export function startWatch(app: WatchApp): void {
  if (CLOUD) return;
  void readFirstMate();
  useHub.subscribe((s) => {
    // Only a read that lands sets "ready": whoever asked for it (the pulse, a try, the owner), the failure is over.
    if (s.sideStatus === "ready") {
      retryIn = 1;
      beatsSinceFailure = tries = 0;
    }
    notifyNews(s, app);
  });
  const every = BOOT.pulse ?? 0;
  if (every <= 0) return;
  startAsking(every, 0, app);
  if (!BOOT.events) return;
  const sync = (): void => follow(every, app);
  sync();
  document.addEventListener("visibilitychange", sync);
  app.onMove(sync);
}
