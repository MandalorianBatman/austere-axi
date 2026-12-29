// The review page's state in one store (zustand), as the hub's is in hub-store.ts. The panels read the slices they
// draw; the server events, the frame and the hosted socket write them through `set`. Anything that needs a
// cleanup (timers, requests that may arrive late) is an effect in the component that owns it.
import { noteItemsLimit } from "../shared/sync.ts";
import type { PageAgent } from "../shared/sync.ts";
import { create } from "zustand";
import type {
  Ask,
  AttachInfo,
  Entry,
  HistoryData,
  Mode,
  OutboxEntry,
  QueueItem,
  RenderIssue,
  RunMark,
  RunSummary,
  WakeInfo,
} from "./review-types.ts";
import { BOOT, HOSTED, LS, SID, SS, VIEWER, onPageEnter } from "./review-env.ts";

/** The top part of the panel is never shorter than SPLIT_MIN (a row and a half) nor taller than SPLIT_MAX. */
export const SPLIT_MIN = 88;
export const SPLIT_MAX = 480;
const storedSplit = LS.get<unknown>("austere:panel-split", null);

/** A section of the panel's top part that a phone folds to one row. */
export type Fold = "props" | "share";

export interface ReviewState {
  /** The page's title: the shell's, then the frame's or (hosted) the asset-token answer's. */
  title: string;
  /** The third-party packs the page runs: their code could forge notes and errors, so the reviewer is told. */
  packs: string[];
  /** Hosted: whether the page is unlisted (anyone with the plain link may open it); null until the service says. */
  unlisted: boolean | null;
  /** Hosted: anyone can find and read the page. The boot object's word until the page's row comes. */
  isPublic: boolean;
  /** Hosted: the service let this browser in as the page's owner (`publish login`); its notes go straight to the agent. */
  hostedOwner: boolean;
  /** Hosted, the owner only: the machines that take this page's notes unattended; null until the service says (or never, for an older one). */
  hostedAgents: PageAgent[] | null;
  /** Hosted: "Download standalone HTML" is being built. */
  exporting: boolean;
  /** The ⋯ menu is open. */
  menuOpen: boolean;
  mode: Mode;
  queue: QueueItem[];
  /** The text of the whole-page note box. */
  draft: string;
  /** The qid of the queued note being edited. */
  editing: string | null;
  sending: boolean;
  /** The composer's error line: a refused send, the outbox's rate limit and unsaved-copy notices. */
  composerError: string;
  /** The error is a refused send: the composer offers Try again. */
  composerRetry: boolean;
  /** Hosted: the send was refused because the reader is signed out: the composer offers Sign in. */
  composerSignIn: boolean;
  /** Hosted: the notes still waiting for their ack, for the reviewer this page is now. */
  pending: OutboxEntry[];
  /** Hosted: when a note refused with `rate_limited` is sent again, epoch ms. */
  rateLimit: number | null;
  /** Hosted: the outbox could not be saved, so a reload would lose its notes. */
  outboxUnsaved: boolean;
  /** False until the server's first answer: the Conversation shows a skeleton, not "Nothing sent yet". */
  loaded: boolean;
  transcript: Entry[];
  /** The owner's Conversation entries for agent runs, by `<run id>:start|end`: from the `run` events and `/runs`, never stored. */
  runMarks: Record<string, RunMark>;
  presence: string;
  /** When the agent took the notes it works on, by this browser's clock; null when no agent has them. */
  since: number | null;
  /** An agent session a note would wake; null when none would. */
  wake: WakeInfo | null;
  archived: boolean;
  /** Hosted: false for a reader of a public page who is not signed in (and, on a public page, until the service says). */
  canWrite: boolean;
  unread: number;
  more: boolean;
  program: string | null;
  revision: number;
  /** The revision the current render errors belong to, and whether the agent got them. */
  errorsRevision: number;
  renderReport: "sent" | "failed" | null;
  /** The page uses third-party packs: their code could forge errors, so none are sent on their own. */
  thirdParty: boolean;
  frameReady: boolean;
  scrollY: number;
  parserErrors: RenderIssue[];
  runtimeErrors: RenderIssue[];
  changes: string[];
  /** The owner's: statements changed by the revisions since they last looked. */
  sinceChanges: string[];
  highlight: boolean;
  sheetOpen: boolean;
  /** The side panel is open (wide screens); kept for the browser. */
  panelOpen: boolean;
  /** The height of the panel's top part, in px, once the divider has moved it (kept for the browser); null: as tall as its rows. */
  split: number | null;
  /** The phone's unfolded sections of the top part: none when the sheet opens. */
  folds: Fold[];
  connected: boolean;
  links: { remote?: string } | null;
  /** The Agent pill's setting (GET /attach); null until the first answer. */
  attachInfo: AttachInfo | null;
  /** The newest run of the attached agent, from the `run` events and the setting. */
  run: RunSummary | null;
  /** The reason that came with the run's last event. */
  runMessage: string;
  /** The failed run's log, once asked for. */
  runLog: string[] | null;
  /** How many `run` events came: an answer that was asked before one holds an older run. */
  runEvents: number;
  /** Moves when something asks for the setting again. */
  attachTick: number;
  /** A change of the setting is on its way to the server. */
  attachBusy: boolean;
  attachError: string;
  /** Which view the panel shows: the notes, or the Agent or History panel that opens over them. */
  panel: "notes" | "agent" | "history";
  /** The History panel: one statement's earlier texts, or (null) every revision. */
  historyFor: string | null;
  /** The owner's history, kept current by useHistoryFeed; null until the first answer. */
  hist: HistoryData | null;
  /** The last ask for the history failed. */
  histError: boolean;
  /** Moves when something asks for a fresh history. */
  historyTick: number;
  /** Revisions the owner has not seen since they last looked, and whether they dismissed the strip about them. */
  sinceCount: number;
  sinceDismissed: boolean;
  /** When the reader last opened the notes, for "new reply" on the bar's notes toggle. */
  seenAt: number;
  /** Moves when the frame sends a note-worthy action: the bar's notes toggle pulses once. */
  dockPulse: number;
  /** The dialog the owner is answering, if any. */
  ask: Ask | null;
  /** Hosted: why nothing more can be sent (the page is gone, or the invite no longer works). */
  lockout: string | null;
  /** A hosted page: the service speaks a sync version that carries edits (set by its first `changes` frame). */
  hostedEdit: boolean;
  /** Hosted: the most `addNote` items the service takes (`noteItemsLimit` of its frames' sync version). */
  noteItemsBytes: number;
  /** Hosted: the invite's name, or on a public page the account's; null for a reader with neither; undefined until the service answers. */
  inviteName: string | null | undefined;
  /** Who the notes are from: the invite's or the account's name, a name typed once, or (local) the viewer's. */
  viewerName: string;
  /** Hosted: the reviewer is asked for a name before the first send. */
  askName: boolean;
}

/** A page as it opens: nothing from the server yet, and what this browser kept for it (its unsent notes, the sheet). */
const initial = (): ReviewState => ({
  title: BOOT.title,
  packs: [],
  unlisted: null,
  isPublic: !!HOSTED?.public,
  hostedOwner: false,
  hostedAgents: null,
  exporting: false,
  menuOpen: false,
  mode: modeOf(LS.get<string>("austere:mode", "annotate"), !HOSTED),
  queue: LS.get<QueueItem[]>(`austere:queue:${SID}`, []),
  draft: "",
  editing: null,
  sending: false,
  composerError: "",
  composerRetry: false,
  composerSignIn: false,
  pending: [],
  rateLimit: null,
  outboxUnsaved: false,
  loaded: false,
  transcript: [],
  runMarks: {},
  presence: "idle",
  since: null,
  wake: null,
  archived: false,
  canWrite: !HOSTED?.public,
  unread: 0,
  more: false,
  program: null,
  revision: 0,
  errorsRevision: 0,
  renderReport: null,
  thirdParty: false,
  frameReady: false,
  scrollY: 0,
  parserErrors: [],
  runtimeErrors: [],
  changes: [],
  sinceChanges: [],
  highlight: false,
  sheetOpen: SS.get(`austere:sheet:${SID}`) === true,
  panelOpen: LS.get("austere:panel-open", true),
  split: typeof storedSplit === "number" ? storedSplit : null,
  folds: [],
  connected: false,
  links: null,
  attachInfo: null,
  run: null,
  runMessage: "",
  runLog: null,
  runEvents: 0,
  attachTick: 0,
  attachBusy: false,
  attachError: "",
  panel: "notes",
  historyFor: null,
  hist: null,
  histError: false,
  historyTick: 0,
  sinceCount: 0,
  sinceDismissed: false,
  seenAt: SS.get<number>(`austere:seen:${SID}`) || 0,
  dockPulse: 0,
  ask: null,
  lockout: null,
  hostedEdit: false,
  // Until the service's first frame says its version, the limit every version takes.
  noteItemsBytes: noteItemsLimit(0),
  inviteName: undefined,
  viewerName: HOSTED ? "" : VIEWER.name,
  askName: false,
});

export const useReview = create<ReviewState>()(initial);
/** The current state, for code outside React (the frame bridge, the server events, the outbox). */
export const S = useReview.getState;
export const set = useReview.setState;
// Another page opened in the owner's app starts from nothing too.
onPageEnter(() => useReview.setState(initial(), true));

/** The page takes no notes from this viewer: its frame stays in Pointer. */
export const readOnly = (s: ReviewState): boolean => s.archived || !s.canWrite;

export const isNarrow = (): boolean => window.matchMedia("(width <= 860px)").matches;

/** The notes sheet on a narrow screen: open or closed, kept for the tab. */
export function setSheet(open: boolean): void {
  // Everything but the notes starts folded each time the sheet opens.
  set(open && !S().sheetOpen ? { sheetOpen: open, folds: [] } : { sheetOpen: open });
  SS.set(`austere:sheet:${SID}`, open);
}

/** The side panel on a wide screen: open or collapsed, kept for the browser. */
export function setPanelOpen(open: boolean): void {
  set({ panelOpen: open });
  LS.set("austere:panel-open", open);
}

/** The divider between the panel's parts: the top part's height, kept for the browser. */
export function setSplit(px: number): void {
  const split = Math.round(Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, px)));
  set({ split });
  LS.set("austere:panel-split", split);
}

/** A phone's folded section of the top part: unfold it, or fold it again. */
export function toggleFold(fold: Fold, open = !S().folds.includes(fold)): void {
  const rest = S().folds.filter((f) => f !== fold);
  set({ folds: open ? [...rest, fold] : rest });
}

/** The queue changed: keep a copy in this browser, so a reload does not lose it. */
export function setQueue(queue: QueueItem[]): void {
  set({ queue });
  LS.set(`austere:queue:${SID}`, queue);
}

/** Annotate (click a part to comment on it), Edit (change its text; hosted pages when the service knows edits) or Pointer (use the page normally); kept for the browser. */
export function setMode(mode: string | undefined): void {
  if (!S().canWrite) return;
  const next = modeOf(mode, !HOSTED || S().hostedEdit);
  set({ mode: next });
  LS.set("austere:mode", next);
}

/** A browser that saved "explore" (before Pointer) opens in Pointer; a hosted page has Edit only once the service knows edits. */
function modeOf(mode: string | undefined, canEdit: boolean): Mode {
  return mode === "annotate" || (mode === "edit" && canEdit) ? mode : "pointer";
}
