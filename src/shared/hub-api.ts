// The hub shell's JSON API (`/hub/api/*`): what the server (src/cli/hub-api.ts) sends the
// owner's hub (src/chrome/shell.tsx) and the owner's review header (src/chrome/review-nav.ts). Types only:
// every route is the owner's, behind the owner cookie.

/** Who takes a page's unanswered notes: an agent polling it, or nobody yet. */
export type Taker = "listening" | "nobody";

/** The inbox group a page is in. A page that needs the owner is never in another group. */
export type Group = "needs_you" | "waiting_on_agent" | "quiet";

/** Which copies `pages` lists: opened for review and not archived, every copy, or archived ones. */
export type PagesView = "open" | "all" | "archived";

/** One copy of a page: the file in one root (a worktree), with its own notes and history. */
export interface ShellCopy {
  id: string;
  file: string;
  root: string;
  /** The root's branch, else its folder's name. */
  label: string;
  title: string | null;
  updated_at: number;
  missing: boolean;
  archived: boolean;
  /** Only checked or patched, never opened for review. */
  checked: boolean;
  open: number;
  received: number;
  addressed: number;
  held: number;
  /** open + received + held */
  unanswered: number;
  /** The newest revision, 0 before the first. */
  rev: number;
  /** The newest revision the owner had the page open on, 0 when never. */
  viewed_rev: number;
  /** Revisions since the owner last looked: 0 when they saw the newest one, or never opened it. */
  changed: number;
  /** An agent is polling for this copy's notes. */
  listening: boolean;
}

/** One page (a path in a project) with its copies and the attention fields, computed on the server. */
export interface ShellPage {
  id: string;
  /** Null, with `project`, for a page outside git and every `project add` root. */
  project_id: string | null;
  project: string | null;
  rel_path: string;
  title: string | null;
  updated_at: number;
  /** The newest of its last activity and its newest revision. */
  activity: number;
  /** The copy the title opens: the newest whose file is there, else the newest. */
  open_id: string;
  /** Chip order: copies with unanswered notes first, then one an agent listens on, then the newest. */
  copies: ShellCopy[];
  unanswered: number;
  addressed: number;
  held: number;
  /** Revisions since the owner looked, or held notes. */
  needs_you: boolean;
  /** Revisions since the owner looked, summed over copies. */
  changed: number;
  /** Unanswered notes the agent can take (open or received; held ones wait for the owner). */
  waiting_on_agent: boolean;
  /** Who takes them; null when nothing waits on an agent. */
  taker: Taker | null;
  group: Group;
}

/** How many pages each view of `pages` shows, for one project. */
export interface ViewCounts {
  open: number;
  everything: number;
  archived: number;
  /** Pages with a copy only checked, never opened for review, and not archived. */
  checked: number;
}

/** GET /hub/api/projects */
export interface ProjectSummary {
  id: string;
  name: string;
  /** Main root first. */
  roots: string[];
  /** An older project of the same repository: the command that merges them. */
  same_as: { id: string; name: string; merge: string } | null;
  /** Pages open for review (not archived), unanswered notes on them, and how many need the owner. */
  pages: number;
  unanswered: number;
  needs_you: number;
}

export interface ProjectsResponse {
  projects: ProjectSummary[];
}

/** GET /hub/api/pages?project=&view=open|all|archived */
export interface PagesResponse {
  view: PagesView;
  /** The project filtered on; `id` is empty when `?project=` matched nothing. Null for every project. */
  project: { id: string; name: string; ref: string } | null;
  pages: ShellPage[];
  counts: ViewCounts;
}

/** One unanswered item of a note, for the inbox. */
export interface NoteSummary {
  id: string;
  artifact_id: string;
  at: number;
  kind: string;
  target: string | null;
  text: string | null;
  status: string;
  /** "" for the owner. */
  author: string;
  label: string;
}

export interface InboxPage extends ShellPage {
  /** Its newest unanswered notes (at most 3), over every copy. */
  notes: NoteSummary[];
}

/** GET /hub/api/inbox?project= : pages opened for review, not archived, by group; newest activity first in each. */
export interface InboxResponse {
  project: { id: string; name: string; ref: string } | null;
  needs_you: InboxPage[];
  waiting_on_agent: InboxPage[];
  quiet: InboxPage[];
  /** Reviewer notes held for the owner's release, over every page in the inbox. */
  held: number;
}

/**
 * Why a page is in its group. needs_you: `changed` (wins), `held_notes`. waiting_on_agent: who takes the
 * notes, as `Taker`. quiet: `quiet`. A client treats a value it does not know as plain text: later tickets may add values.
 */
export type SidebarReason = "changed" | "held_notes" | "listening" | "nobody" | "quiet";

/** One inbox row of the sidebar. Later tickets add fields; a client ignores the ones it does not know. */
export interface SidebarRow {
  /** The page's id. */
  id: string;
  /** The copy the row opens (`/hub/open/<open_id>`). */
  open_id: string;
  title: string | null;
  rel_path: string;
  project_id: string | null;
  project: string | null;
  /** The newest of the page's last activity and its newest revision (ms): the time the row shows, and its order. */
  activity: number;
  group: Group;
  reason: SidebarReason;
  /** The agent made a revision the owner has not opened. */
  unseen_version: boolean;
}

/** The sidebar's Inbox section: the head of the inbox (needs you, then waiting on agent, then quiet; newest activity first in each). */
export interface SidebarInbox {
  /** At most 10. */
  rows: SidebarRow[];
  /** Pages open for review, not archived: every row the inbox view would list. */
  total: number;
  /** How many of those need the owner (the inbox view's Needs you group), with or without a project. */
  needs_you?: number;
}

/**
 * A run of one project's open pages, newest activity first (equal activity by page id).
 * The cursor is stable only for pages that stay in the same place: an archive between clicks, or a move of a row already
 * shown, skips and repeats nothing. A page below the cursor that gets new activity moves above it: Load more never returns
 * it, and the list is missing it until the sidebar is fetched again.
 */
export interface SidebarProjectPage {
  /** At most 5. */
  rows: SidebarRow[];
  /** Open pages of the project left to list from this point on, this run included (from the start: the project's open pages). */
  total: number;
  /** Pass as `?after=` to `GET /hub/api/sidebar/project/<id>` for the next 5; null when this run is the last. */
  next: string | null;
}

/** One project in the sidebar: its name and its open pages (`total`, the first 5 as `rows`, `next`). */
export interface SidebarProject extends SidebarProjectPage {
  id: string;
  name: string;
}

/** The sidebar's Projects section. */
export interface SidebarProjects {
  /** Projects with at least one open page, the one with the newest activity first. Projects with none are left out. */
  items: SidebarProject[];
  /** Every project, the hidden ones too: the N of "All N projects". */
  total: number;
}

/**
 * GET /hub/api/sidebar : everything the owner's sidebar shows. Each section is one key; keys are only ever added.
 * The All pages count is `inbox.total` (the pages open for review); the pending access requests are `waiting.length` of GET /hub/api/people/requests.
 */
export interface SidebarResponse {
  inbox: SidebarInbox;
  projects: SidebarProjects;
  /** The pinned pages, in the owner's order: every one, as rows like the inbox's. Empty: the Pinned section is hidden. A pinned page that is archived (it is unpinned then) or gone is not here. */
  pins: SidebarRow[];
}

/** GET /hub/api/sidebar/project/<id>?after=<cursor> : the next 5 open pages of a project. 404 for an unknown project, 400 for a cursor that is not a `next` it gave. */
export type SidebarProjectMoreResponse = SidebarProjectPage;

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

/** GET /hub/api/search?q= : pages by title, path or project; parts by their text (the content index). */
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

/** One item of a note in the Notes view. */
export interface NoteRow extends NoteSummary {
  device_id: string | null;
  remote: boolean;
  title: string | null;
  file: string;
  project: string | null;
  project_id: string | null;
}

/** GET /hub/api/notes?q=&status=&project=&author=&device= */
export interface NotesResponse {
  notes: NoteRow[];
  /** Reviewer names with notes. */
  authors: string[];
  device: { id: string; name: string } | null;
  project: { id: string; name: string; ref: string } | null;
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

/**
 * POST /hub/api/page/<copy id>/pin and /unpin, no body: pin the page that holds the copy (last), or unpin it. Both are idempotent:
 * pinning a pinned page keeps its place, unpinning an unpinned one changes nothing. 404 for a copy the hub does not know.
 * Pin is 409 when the page has no copy open for review (archived, or only checked). Archiving a page unpins it; unarchiving does not pin it again.
 */
export interface PinResult {
  ok: true;
  /** Every pinned page's id (`SidebarRow.id`), in order, after the change. */
  pins: string[];
}

/** Where the owner moved a page: a project's id (`SidebarProject.id`), or null for "No project". */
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
  /** Settings → Appearance: the owner's theme for the hub and their review pages. */
  appearance: { theme: ThemeChoice };
  /** Copies opened for review whose file is gone: what "Archive missing pages" puts away. */
  missing: number;
  /** Project folders (roots) that are gone from disk: forgetting one archives its pages (`project forget-root --drop`). */
  gone_folders: string[];
  about: {
    version: string;
    state_dir: string;
    /** The newest CLI that called this server, when it is newer than the server; null otherwise. */
    newer_cli: string | null;
  };
}

/**
 * POST /hub/api/settings/review {auto}; POST /hub/api/projects/<id>/rename {name}, /merge {from} (`from`'s roots and
 * pages move into <id>), /forget-root {root, drop?}; POST /hub/api/projects/archive-missing {project?}.
 * `message`: what changed, in words, for the page's status line.
 */
export interface ProjectActionResult {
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
  version: string;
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
