// The home page's JSON API (`/hub/api/*`): what the server (src/cli/hub-api.ts) sends the
// owner's app (src/chrome/shell.tsx) and the owner's review header (src/chrome/review-nav.ts). Types only:
// every route is the owner's, behind the owner cookie.

/** Which pages a list holds: opened for review and not archived, or archived. */
export type PagesView = "open" | "archived";

/**
 * Why a page is where it is in the list, the first that holds. For the owner: `asks` (a form or a button nobody answered since
 * the page last changed), `held` (a teammate's notes wait for release), `new` (never opened), `changed` (since they looked).
 * For an agent: `notes` (unanswered). Else `quiet`.
 */
export type PageStatus = "asks" | "held" | "new" | "changed" | "notes" | "quiet";

/** One copy of a page: the file in one root (a worktree). */
export interface ShellCopy {
  id: string;
  /** The root's branch, else its folder's name. */
  label: string;
  missing: boolean;
  archived: boolean;
  /** Its notes no agent answered. */
  unanswered: number;
}

/** One page (a path in a project), its copies taken together. */
export interface ShellPage {
  id: string;
  /** Where the owner moved it, else its own repository, else the one its chat works in; null for none. */
  project_id: string | null;
  project: string | null;
  /** The project a teammate let into "every page in the project" is let in by: where the owner moved it, else its own folder's. Never its chat's. */
  access_project_id: string | null;
  rel_path: string;
  title: string | null;
  /** When its content, a note or a reply last changed. */
  changed_at: number;
  /** The copy a click opens: the one its status is about, else the newest whose file is there. */
  open_id: string;
  copies: ShellCopy[];
  status: PageStatus;
  /** Versions since the owner looked, held notes and notes no agent answered (held ones included), over every copy. */
  versions: number;
  held: number;
  unanswered: number;
  /** The owner never opened it. */
  unopened: boolean;
  /** An agent is polling for its notes. */
  listening: boolean;
  /** The chat that last wrote the copy a click opens; null when none is known. */
  chat: ChatSummary | null;
  /** The chat that made it, when that was another. */
  made_by: ChatSummary | null;
}

/** GET /hub/api/pages?view=open|archived : every page of the view, the last changed first. */
export interface PagesResponse {
  view: PagesView;
  pages: ShellPage[];
  /** Every project a page can be moved to, by name. */
  projects: { id: string; name: string }[];
  /** Copies opened for review whose file is gone: what "Archive missing pages" puts away. */
  missing: number;
}

/**
 * GET /hub/api/pulse : whether anything the hub lists may have changed. The owner's app asks every `HubBoot.pulse` ms
 * and reads its lists again when `tick` is not the one it saw last. Asking is not use: it never keeps an idle server up.
 */
export interface PulseResponse {
  /**
   * Compare for equality only. Moves when hub.db is written, by the server or by another process (`check`,
   * `patch`), and when the server restarts; a read moves nothing.
   */
  tick: string;
  /**
   * The server's run: compare for equality only. Moves when the server restarts and at no other time. Settings, which
   * does not follow `tick`, is read again when it moves.
   */
  run: string;
}

/** A statement whose text matches a search. */
export interface PartHit {
  artifact_id: string;
  page_id: string | null;
  title: string | null;
  file: string;
  copy: string;
  statement: string;
  component: string;
  snippet: string;
}

/** GET /hub/api/search?q= : pages by title, path, project or chat name; parts by their text (the content index). */
export interface SearchResponse {
  q: string;
  pages: ShellPage[];
  parts: PartHit[];
}

/** GET /hub/api/page/<copy id>: what the review header and the quick switcher show for one copy. */
export interface CopySummary {
  id: string;
  title: string | null;
  file: string;
  rel_path: string;
  project: { id: string; name: string } | null;
  /** Every copy of the page opened for review (and this one), newest first. */
  copies: { id: string; label: string; missing: boolean; archived: boolean }[];
  unanswered: number;
  rev: number;
  viewed_rev: number;
}

/**
 * POST /hub/api/page/<copy id>/archive and /unarchive, body `{ids?}`. Without ids: archive every open copy of the
 * page, or unarchive every archived one. With ids (copies of that page): exactly those, as Undo does with `ids` below.
 */
export interface ArchiveResult {
  ok: true;
  /** The copies it changed. */
  ids: string[];
}

/** Where the owner moved a page: a project's id, or null for "No project". */
export interface PageMove {
  project: string | null;
}

/**
 * The answer to a move. Undo is the same route with `{move: previous}`: it restores exactly the state before, "no move" (null)
 * included, and never pins the page to the project its folder gave it.
 */
export interface MoveResult {
  ok: true;
  /** The move now in force: what the request asked for. */
  move: PageMove | null;
  /** The move in force before this one; null when there was none. */
  previous: PageMove | null;
  /** The name of `previous`'s project: a project with no folder is gone with its last page, and Undo makes it again by this. */
  previous_name?: string;
  /** The page's project after the move (the copy's `project_id`): the move's project, or what the folder rules give, or null. */
  project: string | null;
}

// ── Settings: the owner's page for the local server. People uses /hub/api/people (src/cli/server.ts). ──

/**
 * An address the server answers on: this computer (loopback), Tailscale, the local network Settings switched on
 * (reviewers only), or one added at a terminal (`AUSTERE_AXI_HOST`, `--also-listen`).
 */
export interface ListenAddress {
  kind: "this_computer" | "tailscale" | "local_network" | "added";
  host: string;
  url: string;
}

/**
 * Settings → Network → Local network: the address switched on (null: off, the default), whether the server
 * listens there now and at which URL, and this computer's local-network addresses.
 */
export interface LocalNetwork {
  address: string | null;
  listening: boolean;
  url: string | null;
  choices: { address: string; iface: string }[];
}

/** How the server stays up: a service runs it (`server install`), it was started to stay on, or it stops after `idle_minutes` without use. */
export interface AlwaysOn {
  mode: "service" | "kept_on" | "idles";
  supervisor: "systemd" | "launchd" | "schtasks" | null;
  /** The systemd unit, launchd label or Task Scheduler task that runs it. */
  unit: string | null;
  idle_minutes: number | null;
}

/** A page someone has open now, and who: the owner's tabs and reviewers' devices, by name. */
export interface PageViewers {
  id: string;
  title: string;
  file: string;
  viewers: { name: string; role: "owner" | "reviewer" }[];
}

/** GET /hub/api/settings */
export interface SettingsResponse {
  network: {
    port: number;
    addresses: ListenAddress[];
    /** The address links for teammates and phones use, and what set it; null: only this computer listens, so no link can be shared. */
    share: { url: string; from: "link_url" | "link_host" | "tailscale" | "host" | "lan" } | null;
    /** This machine on Tailscale, as Tailscale said last; null: Tailscale is not running here (or is turned off for this server). */
    tailscale: { ip: string; dns_name: string | null } | null;
    /** Whether the server listens on the tailnet, so `tailscale whois` names who comes in over it. */
    tailscale_names: boolean;
    lan: LocalNetwork;
    always_on: AlwaysOn;
  };
  review: {
    /** A new reviewer's notes go straight to the agent (true) or wait for the owner (false, the default). */
    auto: boolean;
    viewing: PageViewers[];
  };
  /** Settings → Theme: the owner's, for the list and their review pages. */
  appearance: { theme: ThemeChoice };
  about: {
    version: string;
    state_dir: string;
    /** The newest CLI that called this server, when it is newer than the server; null otherwise. */
    newer_cli: string | null;
  };
}

/**
 * POST /hub/api/settings/review {auto}, /settings/appearance {theme}, /settings/network {lan}; POST /hub/api/archive-missing.
 * `message`: what changed, in words, for the page's status line.
 */
export interface ActionResult {
  ok: true;
  message: string;
}

/**
 * The chrome's theme: follow the OS ("system", the default), or always "dark" or "light". The server keeps
 * the owner's (`POST /hub/api/settings/appearance`).
 */
export type ThemeChoice = "system" | "dark" | "light";

/** What the server writes into the hub page as `window.__AUSTERE_HUB__`. */
export interface HubBoot {
  home: string;
  sep: string;
  /** The theme; absent (or anything else) is "system". The page's `<html data-theme>` should say the same. */
  theme?: ThemeChoice;
  /**
   * How often, in ms, the app asks `GET /hub/api/pulse` whether its lists changed. Absent or 0: the app does
   * not ask.
   */
  pulse?: number;
  /**
   * The run of the server that wrote this document, as `PulseResponse.run` names it. The app compares the pulse's first
   * answer with it: what the document and its first reads showed may be a server's that restarted before that answer.
   */
  run?: string;
}

/** The agent chat behind a page. The owner's only: no answer to a reviewer may hold one. */
export interface ChatSummary {
  /** Its row in hub.db, not the agent's own id. */
  id: string;
  agent: string;
  /** Its title, else its first message when that is one short line; null when neither: see `chatName`. */
  title: string | null;
  started_at: number;
  /** The name of the folder it started in. */
  folder: string | null;
  /** The shell command that opens it again; missing when its file or folder is gone, or the agent has none we know. */
  resume?: string;
}
