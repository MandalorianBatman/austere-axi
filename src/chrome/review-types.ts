// The shapes the review page reads and writes: the boot object, the transcript, the iframe bridge, the server's events.
import type { ThemeChoice } from "../shared/hub-api.ts";

/** Edit changes the page's text in place. */
export type Mode = "annotate" | "pointer" | "edit";

/** The boot object the server hands the page. */
export interface Boot {
  id: string;
  title: string;
  name: string;
  file: string;
  version?: string;
  /** Local owner's only: the file as this was read, when its frame may be drawn before the page is opened (review-frame-ahead.ts). */
  stamp?: string;
  artifactUrl?: string;
  viewer?: { role: string; name: string; auto?: boolean };
  /** The theme (src/chrome/theme.ts); absent (or anything else) is "system". The page's `<html data-theme>` should say the same. */
  theme?: ThemeChoice;
}

/** A queued note. Items come from the frame (untrusted), localStorage or the server. */
export interface QueueItem {
  kind: string;
  qid?: string;
  target?: string;
  component?: string;
  note?: string;
  text?: string;
  selection?: string;
  excerpt?: string;
  message?: string;
  statement?: string;
  /** An edit (kind "edit"): the text it changed, what it became, and the page revision it was made on. */
  old?: string;
  new?: string;
  revision?: number;
  detail?: { part?: unknown; row?: unknown; column?: unknown; [key: string]: unknown };
  form?: Record<string, unknown>;
  /** The form a button press came from; stays in this browser, so a second press replaces the first. */
  formName?: string;
  path?: unknown;
}

/** A transcript entry: an agent reply or a batch of notes. */
export interface Entry {
  id: string;
  role: string;
  at: number;
  text?: string;
  author?: string;
  items?: QueueItem[];
  held?: boolean;
  end?: boolean;
  seenAt?: number;
  /** The harness of the agent session a wake handed the note to. */
  seenBy?: string;
  workAt?: number;
  doneAt?: number;
  discarded?: boolean;
}

/** A parser or render error the frame reports. */
export interface RenderIssue {
  statementId?: string;
  message: string;
  severity?: string;
}

/** Messages the frame posts over the review bridge. Frame code is untrusted. */
export type FrameMessage = { austere: 1 } & (
  | { type: "hello" }
  | { type: "ready"; title?: string }
  | { type: "annotate"; item: unknown }
  | { type: "action"; item: unknown; formName?: unknown }
  | { type: "errors"; errors?: RenderIssue[] }
  | { type: "runtime-error"; error?: RenderIssue }
  | { type: "state"; state: unknown }
  | { type: "scroll"; y?: number }
  | { type: "changes"; ids?: unknown }
  | { type: "toggle-mode" }
  | { type: "quick-switch" }
  | { type: "toggle-sidebar" }
  | { type: "open-url"; url: unknown }
  | { type: "history"; id?: unknown }
  | { type: "note-action"; action?: unknown; id?: unknown }
  | { type: "edit"; item?: unknown }
);

/** Messages the chrome posts to the frame. */
export type ChromeMessage =
  | {
      type: "init";
      /** "read": Pointer on a page that takes no notes (selected text offers none). */
      mode: Mode | "read";
      state: unknown;
      scrollY: number;
      quickSwitch: boolean;
    }
  | { type: "reveal"; id: string | undefined }
  | { type: "mode"; mode: Mode | "read" }
  | { type: "theme"; theme: "dark" | "light" }
  | { type: "highlight"; ids: string[]; scroll: boolean }
  | { type: "history-counts"; counts: Record<string, number> }
  | { type: "notes"; notes: NoteMark[] }
  | { type: "source"; program: string };

/** Where a note stands. `done` and `discarded` notes are not outlined on the page. */
export type NoteStatus = "queued" | "held" | "sent" | "seen" | "working" | "done" | "discarded";

/** A note as the frame is told of it: what the log shows, with the piece of the statement it points at. */
export interface NoteMark {
  id: string;
  target: string;
  piece?: { part?: string; row?: string; rowIndex?: number; column?: string };
  quote?: string;
  note: string;
  author?: string;
  status: NoteStatus;
  /** Still in the queue: only these may be edited or deleted. */
  queued: boolean;
  /** An edit of the page's text: shown in place on the page, not as a quote. */
  edit?: { old: string; new: string };
}

export interface SessionInfo {
  archived?: boolean;
  unread?: number;
}

/** A copy of the page in `/archive`'s answer (ArchiveCopy in src/cli/hub.ts). */
export interface ArchiveCopy {
  file: string;
  copy: string;
  unanswered: number;
}

/** `/archive`: this copy's label, the copies archiving takes and the copies that stay open (ArchivePlan in src/cli/hub.ts). */
export interface ArchivePlan {
  copy: string;
  archived: ArchiveCopy[];
  others: ArchiveCopy[];
}

export interface SnapshotEvent {
  transcript?: Entry[];
  presence: string;
  /** While an agent has the notes: when it took them, by the server's clock (`now`). */
  since?: number;
  now: number;
  session: SessionInfo;
  more?: boolean;
  links: { remote?: string } | null;
  version?: string;
  thirdPartyPacks?: string[];
  program: string;
  revision: number;
  wake?: WakeInfo;
}

export interface PresenceEvent extends SessionInfo {
  presence: string;
  since?: number;
  now: number;
  wake?: WakeInfo;
}

/** An agent session a note would wake: now (`idle`), or once its turn ends (`busy`). WakeStatus in src/cli/wake.ts. */
export interface WakeInfo {
  harness: string;
  state: "idle" | "busy";
}

export interface ChangedEvent {
  program: string;
  revision: number;
  shellChanged?: boolean;
  thirdPartyPacks?: string[];
}

/** A revision in `/history`'s answer (revisionLog in src/cli/history.ts). */
export interface HistoryRevision {
  rev: number;
  at: number;
  source: string;
  changed: string[];
  removed: string[];
  created?: number;
  cause: { author: string; target: string | null; text: string }[];
  by?: string;
}
export interface HistoryData {
  head: number;
  viewed: number;
  revisions: HistoryRevision[];
}
/** One earlier text of a statement, in `/history?statement=`'s answer. */
export interface StatementVersion {
  rev: number;
  at: number;
  source: string;
  text: string | null;
  cause: { author: string; target: string | null; text: string }[];
}

/** What POST /share answers (ShareResponse in src/cli/server.ts). */
export interface ShareMade {
  name: string;
  link: string;
  reaches: string;
  auto: boolean;
  expiresAt: number;
}

/** What the Share dialog offers (GET /share): the project the page is in, whether a teammate could reach this machine. */
export interface ShareOffer {
  project: { id: string; name: string } | null;
  remote: boolean;
  auto?: boolean;
}

/** A question the owner is asked in a dialog. */
export type Ask =
  | {
      kind: "archive";
      plan: ArchivePlan;
      done: (every: boolean | null) => void;
      opener: HTMLElement | null;
    }
  | { kind: "share"; offer: ShareOffer; opener: HTMLElement | null };
