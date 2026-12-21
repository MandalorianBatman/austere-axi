// hub.db (SQLite, node:sqlite): the record of every review session (its notes,
// replies and the agent's cursor; see sessions.ts), plus an index of every
// artifact reviewed or checked on this machine, by project and page (projects.ts).
// The hub is the owner's view of it, with no on/off switch: the home page lists every page by
// project, /notes every note.
import fs from "node:fs";
import path from "node:path";
import type * as sqlite from "node:sqlite";
import { stateDirHolder } from "./lock.ts";
import { VERSION, stateDir } from "./paths.ts";
import { DEVICES_SCHEMA, importInvites } from "./devices.ts";
import { REQUESTS_SCHEMA } from "./requests.ts";
import { CARDS_SCHEMA } from "./cards.ts";
import { CARD_THREAD_SCHEMA } from "./card-thread.ts";
import { FLEET_SCHEMA } from "./fleet.ts";
import { CHAT_SCHEMA } from "./chat.ts";
import { CHATS_SCHEMA } from "./chats.ts";
import {
  backfillProjects,
  rekeyPin,
  unpinClosedPages,
  copyLabel,
  dropFolderProjects,
  inTransaction,
  listProjects,
  pageMove,
  resolveMoved,
  resolveProject,
  setPageMove,
} from "./projects.ts";
import type { PageMove, SameRepository } from "./projects.ts";
import type { NoteItem } from "./sessions.ts";

/** A row of `artifacts`: every artifact reviewed or checked on this machine (a copy of a page), and its review state. */
export interface ArtifactRow {
  id: string;
  file: string;
  /** The folder it was first filed under (before projects: its git root or folder). */
  project: string;
  project_id: string | null;
  page_id: string | null;
  root: string | null;
  title: string | null;
  created_at: number;
  updated_at: number;
  reviewed: number;
  status: string | null;
  ended_by: string | null;
  ended_at: number | null;
  closed_at: number | null;
  archived_at: number | null;
  acked_seq: number;
  /** The newest revision the owner had the page open on (history.ts). */
  last_viewed_rev: number;
}

/** Notes no agent has answered: open, received, or held for the owner (as Hub.notes "unanswered" and Hub.stats count them). */
export function unanswered(c: HubCounts): number {
  return c.open + c.received + c.held;
}

/** How many items of a note stand where. */
export interface HubCounts {
  open: number;
  received: number;
  addressed: number;
  held: number;
}

/** One copy of a page: the file in one root, with its own notes. */
export interface HubCopy extends HubCounts {
  id: string;
  file: string;
  root: string;
  /** The root's branch (or short detached sha), else the root folder's name. */
  label: string;
  title: string | null;
  updated_at: number;
  reviewed: number;
  archived_at: number | null;
  /** The file is gone; its notes are kept. */
  missing: boolean;
  /** The newest revision the owner had the page open on (artifacts.last_viewed_rev). */
  viewed_rev: number;
}

/** Hub.list(): a page (one path in a project) with its copies, counts summed across them. */
export interface HubPage extends HubCounts {
  id: string;
  project_id: string | null;
  project: string | null;
  rel_path: string;
  title: string | null;
  updated_at: number;
  copies: HubCopy[];
}

/** Hub.projects(): a project, its root folders (main root first) and an older project of the same repository, if any. */
export interface HubProject {
  id: string;
  name: string;
  roots: string[];
  sameAs?: SameRepository;
}

/** Hub.notes(): one item of a note, with its page and copy. */
export interface HubNoteRow {
  id: string;
  artifact_id: string;
  at: number;
  kind: string;
  target: string | null;
  text: string | null;
  status: string;
  author: string;
  /** The team-review device that wrote it; null for the owner's notes and notes from before devices. */
  device_id: string | null;
  /** 1 when the note came from a hosted page. */
  remote: number;
  title: string | null;
  file: string;
  /** The project's name; null for a page with no project. */
  project: string | null;
  project_id: string | null;
  root: string | null;
  /** The copy's label (copyLabel of its root). */
  label: string;
}

/** Hub.viewCounts(): how many pages each view of Hub.list() shows for one search and project. */
export interface HubViewCounts {
  /** The default view: reviewed, not archived. */
  open: number;
  /** Every page. */
  everything: number;
  archived: number;
  /** Pages with a copy that was only checked (never opened for review) and is not archived. */
  checked: number;
}

/** A copy an archive puts away or leaves open: its file, its label and the notes no agent has answered on it. */
export interface ArchiveCopy {
  id: string;
  file: string;
  /** The copy's label (copyLabel of its root): its branch, else its folder. */
  copy: string;
  unanswered: number;
}

/**
 * Hub.archivePlan(): what archiving one copy does. `copy` is that copy's label; `archived` the copies put away
 * (that copy, or with `every` each copy of its page not archived yet); `others` the copies of the page that stay open.
 */
export interface ArchivePlan {
  copy: string;
  archived: ArchiveCopy[];
  others: ArchiveCopy[];
}

export function hubDbFile(): string {
  return path.join(stateDir(), "hub.db");
}

let DatabaseSync: typeof sqlite.DatabaseSync | null = null;
export async function loadSqlite(): Promise<typeof sqlite.DatabaseSync> {
  if (DatabaseSync) return DatabaseSync;
  // node:sqlite prints an ExperimentalWarning on load; the hub is not the place to show it.
  const emit = process.emitWarning as (
    this: NodeJS.Process,
    warning: string | Error,
    ...rest: unknown[]
  ) => void;
  process.emitWarning = function (warning: string | Error, ...rest: unknown[]) {
    if (
      /sqlite/i.test(
        String(
          typeof warning !== "string" && warning && warning.message ? warning.message : warning,
        ),
      )
    )
      return;
    return emit.call(process, warning, ...rest);
  };
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } finally {
    process.emitWarning = emit as typeof process.emitWarning;
  }
  return DatabaseSync;
}

/**
 * hub.db's schema version, kept in `PRAGMA user_version`. Raise it with every change to migrate():
 * a build whose schema is newer than a database's must not read it without migrating it.
 * 1 is the schema of 0.12.0, the first build that records it. 2 adds attach:
 * `agent_sessions`, `page_sessions`, `attach_settings`, `runs`. 3 adds team-review devices:
 * `devices`, and `device_id` on `notes` and `items`. 4 adds access requests:
 * `access_requests` and `access_settings`. 5 adds history:
 * `revisions`, `statements`, `statements_fts` and `statement_origins`. 6 adds activity
 * triggers: `trigger_state` and `runs.trigger_id`. 7 adds push delivery:
 * `notes.seen_by`, the harness a wake handed a note to. 8 ends guessed folder projects: their roots, and the projects
 * left with none, are dropped (`dropFolderProjects`); a page outside git and `project add` has no project. 9 adds pins:
 * `pins`, the pages the owner keeps at the top of the lists, in order. 10 adds moves: `page_moves`, the project the owner
 * moved a page to (null: "No project"), which wins over the folder rules. 11 adds
 * `attach_settings.remote`, the permissions of a run that hosted notes started (`page` or `full`). 12 adds
 * `notes.sender`, the agent session that sent a note with `note` (kept off entries). 13 adds cards (cards.ts):
 * `cards`, `card_events` (each task's last applied ledger record) and `card_sources` (the firstmate homes read). 14 adds
 * `cards.answer`, the owner's answer to a card as JSON (`CardAnswer`). 15 adds `chat_sent` (chat.ts), the owner's
 * messages to the Mothership sent from the hub. 16 adds card threads (card-thread.ts): `card_messages`, and
 * `card_sources.reply_cursor` and `ready`, what firstmate's inbox said last. 18 adds `card_pictures`
 * (card-pictures.ts), the pictures a card's body names. 19 adds the crew (fleet.ts): `fleet_tasks`,
 * one row per task of a firstmate home, and `card_sources.fleet_scanned`, set once the home's older ledger lines are in it. 20 adds `card_prs` (card-prs.ts), what the hub's status line shows for each pull request a card names.
 * 21 adds `card_files` and `card_file_data` (card-files.ts), the files attached to a card. 22 adds `card_revisions`
 * (card-revisions.ts), every version of a card that was posted again. 23 adds `cards.decision_key`, the
 * ledger's key of a decision (what `fm-send --resolve-key` closes), `card_messages.recipient`, `record` and `fallback`
 * (an answer sent straight to a crewmate: its inbox record, or why it went to the Mothership instead), and
 * `card_sources.activity_cursor` (how much of those answers the Mothership has been told). 24 adds
 * `cards.draft`, what a card being written (`card post --draft`) still lacks. 25 adds
 * `chat_sessions` (chats.ts), the Claude Code sessions kept as chats, and `cards.session`, `session_at` and
 * `answer_taken`: the session that posted a card, and whether its chat has been given the answer. 26 adds `hub_chats`
 * and `hub_chat_allow` (chats.ts): the chats the hub starts itself, and what the owner allowed in each. 27 adds
 * `hub_chat_words` (chats.ts): words sent to a hub chat whose turn is not finished.
 */
export const SCHEMA_VERSION = 27;

/** The schema version `db` is at. Before builds recorded it (0), a database 0.12.0 migrated already has version 1's last columns. */
function schemaVersion(db: sqlite.DatabaseSync): number {
  const recorded = Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0);
  if (recorded) return recorded;
  const has = (table: string, column: string): boolean =>
    db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .some((c) => c.name === column);
  if (!has("artifacts", "archived_at") || !has("project_roots", "prefix")) return 0;
  if (!has("runs", "requeued_from") || !has("page_sessions", "role")) return 1;
  if (!has("notes", "device_id") || !has("items", "device_id")) return 2;
  if (!has("access_requests", "secret_hash")) return 3;
  if (!has("revisions", "program_sha")) return 4;
  if (!has("runs", "trigger_id")) return 5;
  return has("notes", "seen_by") ? 7 : 6;
}

/**
 * Open hub.db with the schema in place; `readOnly`: as it is, refused when it is older than this build's schema.
 * `fts: false` makes the full-text index unavailable, as it is where SQLite was built without FTS5: `find` then falls back to LIKE.
 */
export async function openDatabase(
  file = hubDbFile(),
  {
    readOnly = false,
    fts = true,
    busyTimeout = BUSY_TIMEOUT,
  }: { readOnly?: boolean; fts?: boolean; busyTimeout?: number } = {},
): Promise<sqlite.DatabaseSync> {
  const Database = await loadSqlite();
  if (readOnly) {
    const db = new Database(file, { readOnly: true });
    const version = schemaVersion(db);
    if (version < SCHEMA_VERSION) {
      db.close();
      throw new Error(
        `its schema (version ${version}) is older than this build's (${SCHEMA_VERSION}) and can only be read after a migration`,
      );
    }
    return db;
  }
  // Every note is in here: create it as the owner's only (SQLite gives its WAL the same mode).
  if (file !== ":memory:") fs.closeSync(fs.openSync(file, "a", 0o600));
  const db = new Database(file);
  migrate(db, fts, busyTimeout);
  // Invites from before devices (invites.json beside hub.db) become old-style links, once.
  if (file !== ":memory:") importInvites(db, path.dirname(file));
  return db;
}

/**
 * Open hub.db for a command that reads or writes it without the server. A server or command of
 * another version that holds the state dir owns its schema: this build neither migrates nor writes
 * it then. A reader opens it read-only (refused when its schema is older); a writer is refused.
 * The error says why (callers name the file).
 */
export async function openHubDirect({
  write,
  busyTimeout,
}: {
  write: boolean;
  busyTimeout?: number;
}): Promise<Hub> {
  const holder = await stateDirHolder(stateDir());
  if (!holder || holder.version === VERSION) return Hub.open(hubDbFile(), busyTimeout);
  const who = `austere-axi ${holder.version ? `v${holder.version}` : "of an older version"} (pid ${holder.pid}${holder.port ? `, port ${holder.port}` : ""})`;
  const leave = `this is v${VERSION}, so it leaves the file as it is`;
  const fix = "Stop that one first, or run this command with that version";
  if (write) throw new Error(`it is in use by ${who}; ${leave}. ${fix}`);
  try {
    return new Hub(await openDatabase(hubDbFile(), { readOnly: true }));
  } catch (err) {
    throw new Error(
      `it is in use by ${who}; ${leave}, and ${err instanceof Error ? err.message : String(err)}. ${fix}`,
    );
  }
}

// journal_mode cannot change inside a transaction: set before migrate() opens one.
const BUSY_TIMEOUT = 3000;
const pragmas = (busyTimeout: number) => `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = ${busyTimeout};
`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  file TEXT NOT NULL UNIQUE,
  project TEXT NOT NULL,
  title TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  reviewed INTEGER NOT NULL DEFAULT 0,
  status TEXT,
  ended_by TEXT
);
CREATE INDEX IF NOT EXISTS artifacts_project ON artifacts(project, updated_at);
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  target TEXT,
  text TEXT,
  status TEXT NOT NULL,
  data TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS items_artifact ON items(artifact_id, at);
CREATE TABLE IF NOT EXISTS replies (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  text TEXT NOT NULL
);
`;

// Notes: one row per batch the reviewer sends. `seq` orders what reaches the agent and is
// NULL while a note is held (or after it is discarded); `acked_seq` on the artifact is how
// far the agent has acknowledged. `items` above indexes each piece of a note for the hub.
const NOTES = `
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL,
  seq INTEGER UNIQUE,
  state TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  items TEXT NOT NULL,
  ends INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL,
  released_at INTEGER,
  seen_at INTEGER,
  work_at INTEGER,
  done_at INTEGER
);
CREATE INDEX IF NOT EXISTS notes_artifact ON notes(artifact_id, at);
`;

// Hosted pages (cloud.json, peer.ts). cloud_rows and cloud_pages are a cache of what the page
// objects hold, dropped and pulled again from 0 when the sync version they were filled under
// changes. cloud_meta holds that version, the outgoing queue's clientId and its next n;
// cloud_queue the mutations not yet acknowledged. notes.remote_id ties a note to its row.
const CLOUD = `
CREATE TABLE IF NOT EXISTS cloud_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cloud_pages (page_id TEXT PRIMARY KEY, cursor INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cloud_rows (
  page_id TEXT NOT NULL,
  type TEXT NOT NULL,
  id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (page_id, type, id)
);
CREATE TABLE IF NOT EXISTS cloud_queue (
  n INTEGER PRIMARY KEY,
  page_id TEXT NOT NULL,
  file TEXT NOT NULL,
  name TEXT NOT NULL,
  args TEXT NOT NULL,
  at INTEGER NOT NULL
);
`;

// Projects (projects.ts): a project is a name and its root folders; a page is a path inside a
// root, the same in every root of its project. An artifact is one copy of a page: its id stays
// sha1(absolute path) (URLs, notes and cloud.json key on it); page_id groups the copies.
const PROJECTS = `
CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS project_roots (root TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL, prefix TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS project_roots_project ON project_roots(project_id);
CREATE TABLE IF NOT EXISTS pages (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, rel_path TEXT NOT NULL, UNIQUE (project_id, rel_path));
`;

// Attach (agent-sessions.ts): the harness sessions that ran a CLI command on a page.
// A session id stays on this machine: nothing here is published, exported or synced.
// page_sessions keeps one row per page, session and role; `at` is the last time.
const AGENT_SESSIONS = `
CREATE TABLE IF NOT EXISTS agent_sessions (
  id TEXT PRIMARY KEY,
  harness TEXT NOT NULL,
  session_id TEXT NOT NULL,
  session_file TEXT,
  cwd TEXT,
  model TEXT,
  parent_id TEXT,
  parent_kind TEXT,
  pid INTEGER,
  pid_start TEXT,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  UNIQUE (harness, session_id)
);
CREATE TABLE IF NOT EXISTS page_sessions (
  artifact_id TEXT NOT NULL,
  agent_session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS page_sessions_key ON page_sessions(artifact_id, agent_session_id, role);
CREATE INDEX IF NOT EXISTS page_sessions_session ON page_sessions(agent_session_id);
`;

// Attach (attach.ts, dispatch.ts): the owner's attach setting per page (`pages.id`)
// and per project, and the agent runs the dispatcher started. A run's log is a file beside
// hub.db (`log_file`); `requeued_from` names the run a restart interrupted, so it is queued once;
// `pid`, `pid_start` and `bin` (the file it spawned) are its process, which a restart after a crash kills.
const ATTACH = `
CREATE TABLE IF NOT EXISTS attach_settings (
  scope TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  state TEXT NOT NULL,
  mode TEXT,
  session TEXT,
  harness TEXT,
  model TEXT,
  remote TEXT,
  PRIMARY KEY (scope, scope_id)
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  artifact_id TEXT,
  project_id TEXT,
  agent_session_id TEXT,
  harness TEXT,
  mode TEXT,
  model TEXT,
  seq_from INTEGER,
  seq_to INTEGER,
  started_at INTEGER,
  ended_at INTEGER,
  exit_code INTEGER,
  status TEXT NOT NULL,
  reason TEXT,
  log_file TEXT,
  requeued_from TEXT,
  pid INTEGER,
  pid_start TEXT,
  bin TEXT
);
CREATE INDEX IF NOT EXISTS runs_artifact ON runs(artifact_id, status);
`;

// History (history.ts). `revisions` keeps every version of a page's program, whole
// (programs are a few KB; diffs are computed on read): `id` is global and only grows, so a
// `changes` cursor is one number; `rev` counts per copy from 1. `statements` is the head
// revision of each copy as plain text, and `statements_fts` its full-text index (its rowid is
// the statements row's `id`, which a VACUUM keeps). `statement_origins` says where a statement was copied from.
const HISTORY = `
CREATE TABLE IF NOT EXISTS revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  artifact_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  at INTEGER NOT NULL,
  source TEXT NOT NULL,
  program TEXT NOT NULL,
  program_sha TEXT NOT NULL,
  run_id TEXT,
  agent_session_id TEXT,
  seq_from INTEGER,
  seq_to INTEGER,
  UNIQUE (artifact_id, rev)
);
CREATE TABLE IF NOT EXISTS statements (
  id INTEGER PRIMARY KEY,
  artifact_id TEXT NOT NULL,
  name TEXT NOT NULL,
  component TEXT NOT NULL,
  text TEXT NOT NULL,
  source TEXT NOT NULL,
  rev INTEGER NOT NULL,
  UNIQUE (artifact_id, name)
);
CREATE TABLE IF NOT EXISTS statement_origins (
  artifact_id TEXT NOT NULL,
  name TEXT NOT NULL,
  src_artifact_id TEXT NOT NULL,
  src_name TEXT NOT NULL,
  src_rev INTEGER NOT NULL,
  PRIMARY KEY (artifact_id, name)
);
`;

/** Bring hub.db to the current schema in one transaction; a second run changes nothing. */
function migrate(db: sqlite.DatabaseSync, fts = true, busyTimeout = BUSY_TIMEOUT): void {
  db.exec(pragmas(busyTimeout));
  inTransaction(db, () => {
    const was = schemaVersion(db);
    db.exec(SCHEMA);
    const has = (table: string, column: string): boolean =>
      db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .some((c) => c.name === column);
    // Indexes made before team review have no author column.
    if (!has("items", "author"))
      db.exec("ALTER TABLE items ADD COLUMN author TEXT NOT NULL DEFAULT ''");
    // Before sessions moved into the database, artifacts had no review state of their own.
    if (!has("artifacts", "ended_at")) db.exec("ALTER TABLE artifacts ADD COLUMN ended_at INTEGER");
    if (!has("artifacts", "closed_at"))
      db.exec("ALTER TABLE artifacts ADD COLUMN closed_at INTEGER");
    if (!has("artifacts", "acked_seq"))
      db.exec("ALTER TABLE artifacts ADD COLUMN acked_seq INTEGER NOT NULL DEFAULT 0");
    db.exec(NOTES);
    // Notes from before hosted pages have no remote row.
    if (!has("notes", "remote_id")) db.exec("ALTER TABLE notes ADD COLUMN remote_id TEXT");
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS notes_remote ON notes(remote_id)");
    db.exec(CLOUD);
    db.exec(PROJECTS);
    if (!has("project_roots", "prefix"))
      db.exec("ALTER TABLE project_roots ADD COLUMN prefix TEXT NOT NULL DEFAULT ''");
    if (!has("artifacts", "project_id"))
      db.exec("ALTER TABLE artifacts ADD COLUMN project_id TEXT");
    if (!has("artifacts", "page_id")) db.exec("ALTER TABLE artifacts ADD COLUMN page_id TEXT");
    if (!has("artifacts", "root")) db.exec("ALTER TABLE artifacts ADD COLUMN root TEXT");
    if (!has("artifacts", "archived_at"))
      db.exec("ALTER TABLE artifacts ADD COLUMN archived_at INTEGER");
    // Archive replaces close: a review the owner closed is put away. On every open, not only when the
    // column is added: 0.11.0 added `archived_at` without copying `closed_at`, and a 0.10.4 CLI sharing
    // this hub.db can still close one.
    db.exec(
      "UPDATE artifacts SET archived_at = COALESCE(archived_at, closed_at), closed_at = NULL WHERE closed_at IS NOT NULL",
    );
    db.exec("CREATE INDEX IF NOT EXISTS artifacts_page ON artifacts(page_id)");
    db.exec("CREATE INDEX IF NOT EXISTS artifacts_project_id ON artifacts(project_id, updated_at)");
    db.exec(AGENT_SESSIONS);
    db.exec(ATTACH);
    // Databases from before runs recorded their process.
    if (!has("runs", "pid")) db.exec("ALTER TABLE runs ADD COLUMN pid INTEGER");
    if (!has("runs", "pid_start")) db.exec("ALTER TABLE runs ADD COLUMN pid_start TEXT");
    if (!has("runs", "bin")) db.exec("ALTER TABLE runs ADD COLUMN bin TEXT");
    // Activity triggers: a trigger run has no page (`artifact_id` NULL) and names its trigger; what a trigger last saw is kept here, not in triggers.json.
    if (!has("runs", "trigger_id")) db.exec("ALTER TABLE runs ADD COLUMN trigger_id TEXT");
    // Runs started by hosted notes: `page` (only the CLI's own commands, the default) or `full` (the owner's grant).
    if (!has("attach_settings", "remote"))
      db.exec("ALTER TABLE attach_settings ADD COLUMN remote TEXT");
    db.exec(
      "CREATE TABLE IF NOT EXISTS trigger_state (trigger_id TEXT PRIMARY KEY, last_cursor INTEGER NOT NULL DEFAULT 0, last_run_at INTEGER)",
    );
    // Team review devices: who may review, and which device wrote each note.
    db.exec(DEVICES_SCHEMA);
    if (!has("notes", "device_id")) db.exec("ALTER TABLE notes ADD COLUMN device_id TEXT");
    // Push delivery: which harness a wake handed the note to.
    if (!has("notes", "seen_by")) db.exec("ALTER TABLE notes ADD COLUMN seen_by TEXT");
    // Agent notes: the session that sent one (`<harness>:<session id>`), apart from its shown author.
    if (!has("notes", "sender")) db.exec("ALTER TABLE notes ADD COLUMN sender TEXT");
    if (!has("items", "device_id")) db.exec("ALTER TABLE items ADD COLUMN device_id TEXT");
    // Access requests: browsers that asked to review, and where the owner lets them ask.
    db.exec(REQUESTS_SCHEMA);
    // History: a page's versions, its statements as text, and where parts were copied from.
    db.exec(HISTORY);
    // The newest revision the owner had the page open on, to say what changed since they last looked.
    if (!has("artifacts", "last_viewed_rev"))
      db.exec("ALTER TABLE artifacts ADD COLUMN last_viewed_rev INTEGER NOT NULL DEFAULT 0");
    // FTS5 may be missing from this SQLite: the index is then left out and `find` searches with LIKE.
    if (fts) {
      try {
        const had =
          db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'statements_fts'").get() != null;
        db.exec(
          "CREATE VIRTUAL TABLE IF NOT EXISTS statements_fts USING fts5(title, name, component, text)",
        );
        // A database that ran without FTS5 may hold statements already: index them with the new table.
        if (!had)
          db.exec(
            "INSERT INTO statements_fts (rowid, title, name, component, text) SELECT s.id, COALESCE(a.title, ''), s.name, s.component, s.text FROM statements s LEFT JOIN artifacts a ON a.id = s.artifact_id",
          );
      } catch {
        // no FTS5
      }
    }
    // Pins: a page id (an artifact's `page_id`, or its id when it has none) and its place; compact from 0.
    db.exec(
      "CREATE TABLE IF NOT EXISTS pins (page_id TEXT PRIMARY KEY, position INTEGER NOT NULL, pinned_at INTEGER NOT NULL)",
    );
    // Cards: what agents need from the owner, and the sources they come from.
    db.exec(CARDS_SCHEMA);
    if (!has("cards", "answer")) db.exec("ALTER TABLE cards ADD COLUMN answer TEXT");
    // A card being written (`card post --draft`).
    if (!has("cards", "draft")) db.exec("ALTER TABLE cards ADD COLUMN draft TEXT");
    db.exec(CHAT_SCHEMA);
    // Chats: the sessions the plugin's hooks reported, which session posted a card, and whether it has the answer.
    db.exec(CHATS_SCHEMA);
    if (!has("cards", "session")) db.exec("ALTER TABLE cards ADD COLUMN session TEXT");
    if (!has("cards", "session_at")) db.exec("ALTER TABLE cards ADD COLUMN session_at INTEGER");
    if (!has("cards", "answer_taken")) db.exec("ALTER TABLE cards ADD COLUMN answer_taken INTEGER");
    db.exec(CARD_THREAD_SCHEMA);
    if (!has("cards", "decision_key")) db.exec("ALTER TABLE cards ADD COLUMN decision_key TEXT");
    if (!has("card_messages", "recipient"))
      db.exec("ALTER TABLE card_messages ADD COLUMN recipient TEXT");
    if (!has("card_messages", "record"))
      db.exec("ALTER TABLE card_messages ADD COLUMN record TEXT");
    if (!has("card_messages", "fallback"))
      db.exec("ALTER TABLE card_messages ADD COLUMN fallback TEXT");
    if (!has("card_sources", "activity_cursor"))
      db.exec("ALTER TABLE card_sources ADD COLUMN activity_cursor INTEGER NOT NULL DEFAULT 0");
    if (!has("card_sources", "reply_cursor"))
      db.exec("ALTER TABLE card_sources ADD COLUMN reply_cursor TEXT");
    if (!has("card_sources", "ready")) db.exec("ALTER TABLE card_sources ADD COLUMN ready TEXT");
    db.exec(FLEET_SCHEMA);
    if (!has("card_sources", "fleet_scanned"))
      db.exec("ALTER TABLE card_sources ADD COLUMN fleet_scanned INTEGER NOT NULL DEFAULT 0");
    // Moves: the page's id as the folder rules give it; project_id NULL is "No project", a missing row is no move.
    db.exec(
      "CREATE TABLE IF NOT EXISTS page_moves (page_id TEXT PRIMARY KEY, project_id TEXT, moved_at INTEGER NOT NULL)",
    );
    backfillProjects(db);
    if (was < 8) dropFolderProjects(db);
    // A 0.10 CLI sharing this hub.db can still close a page, and a copy's archive is the only thing that unpins it.
    unpinClosedPages(db);
    // Recorded from now on; a newer build's database keeps its number: the steps above are all this build adds.
    if (Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0) < SCHEMA_VERSION)
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  });
}

/** A bindable SQLite text value from untrusted item data: strings pass, other shapes become JSON, empty is null. */
export function bindText(v: unknown): string | null {
  return v == null || v === "" ? null : typeof v === "string" ? v : JSON.stringify(v);
}

/** The text the hub shows and searches for one item of a note. */
export function itemText(it: NoteItem): unknown {
  if (it.kind === "annotation") return it.note || it.selection || it.excerpt || "";
  if (it.kind === "edit") return it.note || it.new || "";
  if (it.kind === "action") return it.message || "";
  if (it.kind === "render-error") return it.message || "";
  return it.text ?? it.note ?? "";
}

/** The `q` and `project` filter of Hub.list() and Hub.viewCounts(); its seven parameters come from `filterArgs`. */
const FILTER = `(? = '' OR a.title LIKE ? ESCAPE '\\' OR a.file LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\' OR g.rel_path LIKE ? ESCAPE '\\') AND (? = '' OR a.project_id = ?)`;

function filterArgs(q: string, project: string): string[] {
  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  return [q, like, like, like, like, project, project];
}

export class Hub {
  db: sqlite.DatabaseSync;
  q: { upsertArtifact: sqlite.StatementSync; artifact: sqlite.StatementSync };

  static async open(file = hubDbFile(), busyTimeout?: number): Promise<Hub> {
    return new Hub(await openDatabase(file, { busyTimeout }));
  }

  /** @param db an open hub.db (openDatabase) */
  constructor(db: sqlite.DatabaseSync) {
    this.db = db;
    this.q = {
      upsertArtifact: db.prepare(`
        INSERT INTO artifacts (id, file, project, title, created_at, updated_at, reviewed, project_id, root, page_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = COALESCE(excluded.title, artifacts.title),
          updated_at = MAX(artifacts.updated_at, excluded.updated_at),
          reviewed = MAX(artifacts.reviewed, excluded.reviewed),
          project_id = COALESCE(artifacts.project_id, excluded.project_id),
          root = COALESCE(artifacts.root, excluded.root),
          page_id = CASE WHEN artifacts.project_id IS NULL THEN excluded.page_id ELSE COALESCE(artifacts.page_id, excluded.page_id) END`),
      artifact: db.prepare(`SELECT * FROM artifacts WHERE id = ?`),
    };
  }

  close(): void {
    this.db.close();
  }

  /** An artifact `check` or `patch` saw (not necessarily reviewed). */
  register({
    id,
    file,
    title,
    at = Date.now(),
  }: {
    id: string;
    file: string;
    title?: string | null;
    at?: number;
  }): void {
    // One transaction: a merge or forget-root in another process cannot prune the page between the two.
    inTransaction(this.db, () => {
      const was = this.artifact(id);
      const loc = resolveMoved(this.db, file, was ? was.page_id || was.id : null);
      this.q.upsertArtifact.run(
        id,
        file,
        loc.root ?? path.dirname(loc.file),
        title || null,
        at,
        at,
        0,
        loc.projectId,
        loc.root,
        loc.pageId,
      );
      // An upsert may file a page that had no project: its id changes, and its pin follows.
      const now = this.artifact(id);
      if (was && now) rekeyPin(this.db, was.page_id || was.id, now.page_id || now.id);
    });
  }

  artifact(id: string): ArtifactRow | null {
    return (this.q.artifact.get(id) as ArtifactRow | undefined) || null;
  }

  /** Archive a copy (`at`), or bring it back (null). False when it is not in the hub. */
  setArchived(id: string, at: number | null): boolean {
    return inTransaction(this.db, () => {
      const changed =
        Number(
          this.db.prepare("UPDATE artifacts SET archived_at = ? WHERE id = ?").run(at, id).changes,
        ) > 0;
      if (changed && at != null) unpinClosedPages(this.db);
      return changed;
    });
  }

  /** The pinned pages' ids, in the owner's order: only pages with a copy open for review, as `/hub/api/sidebar` lists them. Pin results, reorder and that route all read this list. */
  pins(): string[] {
    return (
      this.db
        .prepare(
          `SELECT page_id FROM pins WHERE EXISTS (SELECT 1 FROM artifacts a WHERE COALESCE(a.page_id, a.id) = pins.page_id AND a.reviewed = 1 AND a.archived_at IS NULL) ORDER BY position`,
        )
        .all() as { page_id: string }[]
    ).map((r) => r.page_id);
  }

  /**
   * Pin the page that holds copy `id`, last. Pinned already: nothing changes (it keeps its place). `unknown`: the hub does not
   * know the copy; `closed`: the page has no copy open for review (archived, or only checked), so the owner's lists leave it out.
   */
  pin(id: string, at = Date.now()): "ok" | "unknown" | "closed" {
    return inTransaction(this.db, () => {
      const a = this.artifact(id);
      if (!a) return "unknown";
      const page = a.page_id || a.id;
      const open = this.db
        .prepare(
          "SELECT 1 FROM artifacts WHERE COALESCE(page_id, id) = ? AND reviewed = 1 AND archived_at IS NULL",
        )
        .get(page);
      if (!open) return "closed";
      this.db
        .prepare(
          "INSERT OR IGNORE INTO pins (page_id, position, pinned_at) VALUES (?, (SELECT COALESCE(MAX(position) + 1, 0) FROM pins), ?)",
        )
        .run(page, at);
      return "ok";
    });
  }

  /**
   * Move the page that holds copy `id`, every copy of it, to `to.project` (null: "No project"), or with `to` null back to the
   * folder rules. `previous` is the move it had (null: none), so restoring it is Undo. `unknown`: the hub does not know the
   * copy; `no project`: `to.project` is not a project.
   */
  movePage(
    id: string,
    to: PageMove | null,
  ): { previous: PageMove | null; move: PageMove | null } | "unknown" | "no project" {
    return inTransaction(this.db, () => {
      const a = this.artifact(id);
      if (!a) return "unknown";
      if (
        to &&
        to.project !== null &&
        !this.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(to.project)
      )
        return "no project";
      const page = a.page_id || a.id;
      const previous = pageMove(this.db, page);
      setPageMove(this.db, page, to);
      return { previous, move: to };
    });
  }

  /** Unpin the page that holds copy `id`; the others close the gap. False when the hub does not know the copy. Not pinned: nothing changes. */
  unpin(id: string): boolean {
    return inTransaction(this.db, () => {
      const a = this.artifact(id);
      if (!a) return false;
      this.db.prepare("DELETE FROM pins WHERE page_id = ?").run(a.page_id || a.id);
      this.renumberPins(this.pins());
      return true;
    });
  }

  /**
   * Put the pins in the order of `ids` (page ids). Pins `ids` leaves out follow, in their order. Null and nothing changed when
   * `ids` repeats an id or names a page that is not pinned (unknown, or unpinned since the client read them).
   */
  reorderPins(ids: string[]): string[] | null {
    return inTransaction(this.db, () => {
      const now = this.pins();
      if (new Set(ids).size !== ids.length || ids.some((x) => !now.includes(x))) return null;
      const next = [...ids, ...now.filter((x) => !ids.includes(x))];
      this.renumberPins(next);
      return next;
    });
  }

  private renumberPins(order: string[]): void {
    const set = this.db.prepare("UPDATE pins SET position = ? WHERE page_id = ?");
    order.forEach((page, i) => {
      set.run(i, page);
    });
  }

  /**
   * What archiving the copy `id` would do, without doing it: see ArchivePlan. The other copies are those opened for review
   * and not archived (the ones the hub lists); a copy only checked is neither archived with them nor said to stay open.
   * Null when the hub does not know `id`. The caller archives each copy in `archived`, so a running server can lock each one's open page too.
   */
  archivePlan(id: string, every = false): ArchivePlan | null {
    const rows = this.db
      .prepare(
        `SELECT a.id, a.file, COALESCE(a.root, a.project) AS root,
                (SELECT COUNT(*) FROM items i WHERE i.artifact_id = a.id AND i.status IN ('open', 'received', 'held')) AS unanswered
         FROM artifacts a
         WHERE a.id = ? OR (a.reviewed = 1 AND a.archived_at IS NULL AND a.page_id = (SELECT page_id FROM artifacts WHERE id = ?))
         ORDER BY a.id = ? DESC, a.updated_at DESC`,
      )
      .all(id, id, id) as unknown as {
      id: string;
      file: string;
      root: string;
      unanswered: number;
    }[];
    if (rows[0]?.id !== id) return null;
    const live = rows.map((r): ArchiveCopy => ({
      id: r.id,
      file: r.file,
      copy: copyLabel(r.root),
      unanswered: r.unanswered,
    }));
    const archived = every ? live : live.slice(0, 1);
    return { copy: live[0].copy, archived, others: live.slice(archived.length) };
  }

  /**
   * Copies opened for review whose file is gone and that are not archived, with the notes no agent has answered on each.
   * `project` is a project id ("" for every project). Copies only checked, never opened, are left out: no list shows them by default.
   */
  missingCopies(project = ""): { id: string; file: string; unanswered: number }[] {
    const rows = this.db
      .prepare(
        `SELECT a.id, a.file, (SELECT COUNT(*) FROM items i WHERE i.artifact_id = a.id AND i.status IN ('open', 'received', 'held')) AS unanswered
         FROM artifacts a WHERE a.archived_at IS NULL AND a.reviewed = 1 AND (? = '' OR a.project_id = ?) ORDER BY a.updated_at DESC`,
      )
      .all(project, project) as unknown as { id: string; file: string; unanswered: number }[];
    return rows.filter((r) => !fs.existsSync(r.file));
  }

  /**
   * Pages grouped by project (the project with the newest activity first); inside a project, pages
   * with unanswered notes first, then by last activity. Each has its copies and their counts summed.
   * `q` filters on title, file, path inside the root and project name; `project` is a project id.
   * By default a copy that was only checked (never opened for review) or is archived is left out,
   * and a page with no copy left is too; `archived` lists archived copies instead, `all` every copy.
   * A copy whose file is gone is listed, marked `missing`.
   */
  list({
    q = "",
    project = "",
    archived = false,
    all = false,
    limit = 500,
  }: {
    q?: string;
    project?: string;
    archived?: boolean;
    all?: boolean;
    limit?: number;
  } = {}): HubPage[] {
    const view = all ? "all" : archived ? "archived" : "default";
    const rows = this.db
      .prepare(
        `SELECT a.*, p.name AS project_name, g.rel_path,
           SUM(CASE WHEN i.status = 'open' THEN 1 ELSE 0 END) AS open,
           SUM(CASE WHEN i.status = 'received' THEN 1 ELSE 0 END) AS received,
           SUM(CASE WHEN i.status = 'addressed' THEN 1 ELSE 0 END) AS addressed,
           SUM(CASE WHEN i.status = 'held' THEN 1 ELSE 0 END) AS held
         FROM artifacts a LEFT JOIN projects p ON p.id = a.project_id LEFT JOIN pages g ON g.id = a.page_id
           LEFT JOIN items i ON i.artifact_id = a.id
         WHERE ${FILTER}
           AND (? = 'all' OR (? = 'archived' AND a.archived_at IS NOT NULL) OR (? = 'default' AND a.archived_at IS NULL AND a.reviewed = 1))
         GROUP BY a.id ORDER BY a.updated_at DESC`,
      )
      .all(...filterArgs(q, project), view, view, view) as unknown as (ArtifactRow & {
      project_name: string | null;
      rel_path: string | null;
    } & Record<keyof HubCounts, number | null>)[];
    const labels = new Map<string, string>();
    const pages = new Map<string, HubPage>();
    for (const r of rows) {
      const root = r.root || r.project;
      let label = labels.get(root);
      if (label === undefined) labels.set(root, (label = copyLabel(root)));
      const copy: HubCopy = {
        id: r.id,
        file: r.file,
        root,
        label,
        title: r.title,
        updated_at: r.updated_at,
        reviewed: r.reviewed,
        archived_at: r.archived_at,
        missing: !fs.existsSync(r.file),
        viewed_rev: r.last_viewed_rev || 0,
        open: r.open || 0,
        received: r.received || 0,
        addressed: r.addressed || 0,
        held: r.held || 0,
      };
      const key = r.page_id || r.id;
      let page = pages.get(key);
      if (!page) {
        // Rows come newest first: the first copy seen gives the page its title and last activity.
        page = {
          id: key,
          project_id: r.project_id,
          project: r.project_name,
          rel_path: r.rel_path ?? path.basename(r.file),
          title: r.title,
          updated_at: r.updated_at,
          open: 0,
          received: 0,
          addressed: 0,
          held: 0,
          copies: [],
        };
        pages.set(key, page);
      }
      page.copies.push(copy);
      page.open += copy.open;
      page.received += copy.received;
      page.addressed += copy.addressed;
      page.held += copy.held;
    }
    // Projects by their newest activity (rows come newest first), then the order inside a project.
    const rank = new Map<string | null, number>();
    for (const p of pages.values()) if (!rank.has(p.project_id)) rank.set(p.project_id, rank.size);
    return [...pages.values()]
      .sort(
        (a, b) =>
          (rank.get(a.project_id) ?? 0) - (rank.get(b.project_id) ?? 0) ||
          Number(unanswered(b) > 0) - Number(unanswered(a) > 0) ||
          b.updated_at - a.updated_at,
      )
      .slice(0, limit);
  }

  /** Every project, its root folders (main root first) and an older project of the same repository, if any. */
  projects(): HubProject[] {
    return listProjects(this.db).map((p) => ({
      id: p.id,
      name: p.name,
      roots: p.roots.map((r) => r.root),
      ...(p.sameAs ? { sameAs: p.sameAs } : {}),
    }));
  }

  /**
   * Notes (annotations and messages) across all pages, newest first.
   * `q` matches note text, target and page title. `status`: "unanswered" (held, open and received), "answered", or "" for all.
   * `project`: a project id. `artifact`: one copy's id. `author`: a reviewer's name, "owner" for the owner's own notes, or "" for everyone.
   * `device`: one team-review device's id (one person, where two share a name), or "" for any. Discarded notes are left out.
   * `limit` is the most rows returned; -1 returns all.
   */
  notes({
    q = "",
    status = "",
    project = "",
    artifact = "",
    author = "",
    device = "",
    limit = 200,
  }: {
    q?: string;
    status?: string;
    project?: string;
    artifact?: string;
    author?: string;
    device?: string;
    limit?: number;
  } = {}): HubNoteRow[] {
    const anyAuthor = author === "" ? "all" : "one";
    const who = author === "owner" ? "" : author;
    const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const rows = this.db
      .prepare(
        `SELECT i.id, i.artifact_id, i.at, i.kind, i.target, i.text, i.status, i.author, i.device_id,
                n.remote_id IS NOT NULL AS remote, a.title, a.file, p.name AS project, a.project_id, COALESCE(a.root, a.project) AS root
         FROM items i JOIN artifacts a ON a.id = i.artifact_id LEFT JOIN notes n ON n.id = i.entry_id LEFT JOIN projects p ON p.id = a.project_id
         WHERE i.kind IN ('annotation', 'message', 'edit') AND i.status != 'discarded'
           AND (? = 'all' OR i.author = ?)
           AND (? = '' OR i.device_id = ?)
           AND (? = '' OR i.text LIKE ? ESCAPE '\\' OR i.target LIKE ? ESCAPE '\\' OR a.title LIKE ? ESCAPE '\\')
           AND (? = '' OR a.project_id = ?)
           AND (? = '' OR a.id = ?)
           AND (? = '' OR (? = 'unanswered' AND i.status != 'addressed') OR (? = 'answered' AND i.status = 'addressed'))
         ORDER BY i.at DESC, i.id LIMIT ?`,
      )
      .all(
        anyAuthor,
        who,
        device,
        device,
        q,
        like,
        like,
        like,
        project,
        project,
        artifact,
        artifact,
        status,
        status,
        status,
        limit,
      ) as unknown as Omit<HubNoteRow, "label">[];
    const labels = new Map<string, string>();
    return rows.map((r) => {
      const root = r.root || "";
      let label = labels.get(root);
      if (label === undefined) labels.set(root, (label = root ? copyLabel(root) : ""));
      return { ...r, label };
    });
  }

  /** Reviewer names with notes in the index (the owner's own notes are not listed). */
  authors(): string[] {
    return this.db
      .prepare(
        `SELECT DISTINCT author FROM items WHERE author != '' AND status != 'discarded' ORDER BY author COLLATE NOCASE`,
      )
      .all()
      .map((r) => String(r.author));
  }

  /** Pages in each view of `list` for this search and project (the counts the views are labelled with). */
  viewCounts({ q = "", project = "" }: { q?: string; project?: string } = {}): HubViewCounts {
    const page = "COALESCE(a.page_id, a.id)";
    const live = "a.archived_at IS NULL";
    return this.db
      .prepare(
        `SELECT COUNT(DISTINCT CASE WHEN ${live} AND a.reviewed = 1 THEN ${page} END) AS open,
                COUNT(DISTINCT ${page}) AS everything,
                COUNT(DISTINCT CASE WHEN a.archived_at IS NOT NULL THEN ${page} END) AS archived,
                COUNT(DISTINCT CASE WHEN ${live} AND a.reviewed = 0 THEN ${page} END) AS checked
         FROM artifacts a LEFT JOIN projects p ON p.id = a.project_id LEFT JOIN pages g ON g.id = a.page_id
         WHERE ${FILTER}`,
      )
      .get(...filterArgs(q, project)) as unknown as HubViewCounts;
  }
}

/**
 * Whether work is going on: a run is active, or an agent is attached to a page somewhere.
 * The idle exit waits while this is true. The tables come with the dispatcher and
 * the attach settings; before they exist there is no run and no attach,
 * so the answer is false.
 */
export function hasActiveWork(db: sqlite.DatabaseSync): boolean {
  const table = (name: string): boolean =>
    db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) != null;
  // One statement, so one snapshot: work handed from an attached page to a run in one commit
  // is seen on one side or the other, never missed between two reads.
  const checks = [
    table("runs") &&
      `EXISTS (SELECT 1 FROM runs WHERE status IN ('queued', 'waiting_for_session', 'running'))`,
    table("attach_settings") && `EXISTS (SELECT 1 FROM attach_settings WHERE state = 'on')`,
  ].filter((c): c is string => !!c);
  if (!checks.length) return false;
  try {
    const row = db.prepare(`SELECT (${checks.join(" OR ")}) AS busy`).get() as { busy: number };
    return Number(row.busy) === 1;
  } catch {
    // The table is there but not shaped as expected: treat it as no work.
  }
  return false;
}

/**
 * Whether work is going on, read with a connection of its own. The server's own connection can
 * hold a read snapshot that predates a row another process wrote, so a fresh one is what sees
 * the truth. False when the database is not there yet.
 */
export async function activeWorkNow(file = hubDbFile()): Promise<boolean> {
  const Database = await loadSqlite();
  let db: sqlite.DatabaseSync | null = null;
  try {
    db = new Database(file, { readOnly: true });
    return hasActiveWork(db);
  } catch {
    return false;
  } finally {
    try {
      db?.close();
    } catch {
      // already closed
    }
  }
}

/**
 * hub.db's change counter, for the hub's pulse (`GET /hub/api/pulse`): SQLite's `PRAGMA data_version`, which moves when
 * a connection other than the one asking commits. It is read on a connection of its own that never writes, so the
 * server's writes move it and so do another process's (`check`, `patch` with no server, a run); a read moves nothing.
 * The numbers of two connections do not compare: the connection stays open until `close()`.
 */
export class ChangeCounter {
  private db: sqlite.DatabaseSync | null = null;
  private stmt: sqlite.StatementSync | null = null;

  /** The counter now. 0 when hub.db cannot be read; the next call tries again. */
  async read(file = hubDbFile()): Promise<number> {
    try {
      if (!this.stmt) {
        const Database = await loadSqlite();
        this.db = new Database(file, { readOnly: true });
        this.stmt = this.db.prepare("PRAGMA data_version");
      }
      return Number(this.stmt.get()?.data_version ?? 0);
    } catch {
      this.close();
      return 0;
    }
  }

  close(): void {
    this.stmt = null;
    try {
      this.db?.close();
    } catch {
      // already closed
    }
    this.db = null;
  }
}

/**
 * Where the local hub files `file`: its project's name and its path in the project (the group and path the cloud hub
 * lists a published page under). Stores the page as `register` does. Null when hub.db cannot be written (another
 * version holds the state dir): `publish` then sends neither, and the page is listed as Ungrouped.
 */
export async function placeWithHub(
  file: string,
): Promise<{ project: string; relPath: string } | null> {
  try {
    const hub = await openHubDirect({ write: true });
    try {
      return inTransaction(hub.db, () => {
        const loc = resolveProject(hub.db, file);
        const row = loc.projectId
          ? (hub.db.prepare("SELECT name FROM projects WHERE id = ?").get(loc.projectId) as
              | { name: string }
              | undefined)
          : undefined;
        return row ? { project: row.name, relPath: loc.relPath } : null;
      });
    } finally {
      hub.close();
    }
  } catch {
    return null;
  }
}

/** Register an artifact with the hub from a CLI command. Never fails the command; skipped while another version holds the state dir. */
export async function registerWithHub(
  file: string,
  title: string | null | undefined,
  id: string,
): Promise<void> {
  try {
    const hub = await openHubDirect({ write: true });
    try {
      hub.register({ id, file, title });
    } finally {
      hub.close();
    }
  } catch {
    // the index is a convenience
  }
}
