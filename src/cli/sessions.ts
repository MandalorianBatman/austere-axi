// Review sessions, one per artifact file (keyed by canonical path), and their
// conversation. hub.db is the record: every change commits before the caller
// answers, so a note the server accepted survives a crash. The server keeps a
// copy in memory for its hot paths; only one server writes a state dir.
//
// Delivery is at least once. A queued note has a `seq` (one counter for the
// whole database); a session's `ackedSeq` is how far the agent has
// acknowledged. A poll returns the notes after it with a cursor, and the agent
// acknowledges by sending the cursor back (or by replying), so feedback lost on
// the way to the agent is delivered again.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type * as sqlite from "node:sqlite";
import { bindText, itemText, openDatabase } from "./hub.ts";
import { headRevision, headRevisions } from "./history.ts";
import { resolveProject } from "./projects.ts";
import type { ArtifactRow } from "./hub.ts";

/** One piece of a note (an annotation, a message, an action, a render error): what the page sent, untrusted. */
export type NoteItem = Record<string, unknown>;

/** Where a note stands; see noteStatus. */
export type NoteStatus = "discarded" | "held" | "open" | "received" | "addressed";

/** The `author` of the notes the owner's page writes on its own when the page fails to render. */
export const RENDER_CHECK_AUTHOR = "Render check";

/** A batch of items the reviewer (or a team reviewer, `author`) sent. `seq` is null while it is held, and after it is discarded. */
export interface UserEntry {
  id: string;
  role: "user";
  at: number;
  items: NoteItem[];
  end?: boolean;
  seenAt: number | null;
  /** The harness of the agent session a wake handed the note to; none when a poll or `feedback` took it. */
  seenBy?: string;
  doneAt: number | null;
  seq: number | null;
  author?: string;
  /** The team-review device that sent it (devices.ts); none for the owner's own notes. */
  deviceId?: string;
  held?: boolean;
  discarded?: boolean;
  workAt?: number;
  releasedAt?: number;
  /** From a hosted page (peer.ts); `remoteId` is `<pageId>/<noteId>`. */
  remote?: true;
  remoteId?: string;
}

/** A note that can reach the agent: it has a seq. */
export type QueuedEntry = UserEntry & { seq: number };

/** The agent's reply. */
export interface AgentEntry {
  id: string;
  role: "agent";
  at: number;
  text: string;
  /** Only notes are held or discarded; lets a transcript be filtered on them without narrowing first. */
  held?: undefined;
  discarded?: undefined;
}

export type TranscriptEntry = UserEntry | AgentEntry;

/** A review session: one artifact file and its conversation. The fields after `transcript` live in memory only. */
export interface Session {
  id: string;
  file: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** When the owner archived the page: the composer is locked until `unarchive`. Null for a live page. */
  archivedAt: number | null;
  ackedSeq: number;
  transcript: TranscriptEntry[];
  /** The highest seq a poll handed over: a reply without a cursor acknowledges up to it. Seeded at load from the notes marked seen. */
  deliveredSeq: number;
  revision: number;
  workingSince: number | null;
  /** While an agent works on the page: its last sign of life (the handover, then each change to the file). Presence reads `stale` once it is older than STALE_WORKING_MS. */
  agentAt: number | null;
  /** The newest batch a page poll (or, with `root`, a checkout's poll) handed over, its cursor and when: until acknowledged, the page is not a wider poll's. */
  pageHold: { seq: number; at: number; root?: true } | null;
}

/** A note as `feedback` reports it. */
export interface FeedbackEntry {
  id: string;
  at: number;
  author?: string;
  items: NoteItem[];
  status: NoteStatus;
  remote?: true;
  /** Sent with Done or Send & finish. */
  end?: true;
}

/** A note paired with the fields it changes to. */
type NoteChange = [UserEntry, Partial<UserEntry>];

/** A row of `notes`. */
interface NoteRow {
  id: string;
  artifact_id: string;
  seq: number | null;
  state: string;
  author: string;
  items: string;
  ends: number;
  at: number;
  released_at: number | null;
  seen_at: number | null;
  work_at: number | null;
  done_at: number | null;
  remote_id: string | null;
  device_id: string | null;
  seen_by: string | null;
  sender?: string | null;
}

/** A row of `replies`. */
interface ReplyRow {
  id: string;
  artifact_id: string;
  at: number;
  text: string;
}

/** A transcript entry in a session file from before hub.db, as loosely as it was read. */
type LegacyEntry = {
  [key: string]: unknown;
  id?: string;
  role?: string;
  at?: number;
  text?: unknown;
  items?: unknown;
  held?: boolean;
  discarded?: boolean;
} | null;

/** A session file from before hub.db (`sessions/*.json`). */
interface LegacySession {
  id: string;
  file: string;
  title?: string;
  createdAt?: number;
  updatedAt?: number;
  transcript?: unknown;
  pending?: unknown;
}

type Statement =
  | "ensure"
  | "session"
  | "sessions"
  | "save"
  | "notes"
  | "note"
  | "hasNotes"
  | "saveNote"
  | "maxSeq"
  | "replies"
  | "saveReply"
  | "indexItem"
  | "itemStatus"
  | "projectOf"
  | "rootOf"
  | "inProject"
  | "inRoot";

export function sessionId(file: string): string {
  return crypto.createHash("sha1").update(file).digest("hex").slice(0, 12);
}

let counter = 0;
export function newId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${(++counter).toString(36)}`;
}

/**
 * Where a note stands: held (waiting for the owner), discarded, open (not yet
 * acknowledged by an agent), received, addressed (replied to).
 */
export function noteStatus(e: UserEntry, ackedSeq: number): NoteStatus {
  if (e.discarded) return "discarded";
  if (e.held) return "held";
  // Number(): null compares as 0, as it always has.
  if (Number(e.seq) > ackedSeq) return "open";
  if (e.doneAt) return "addressed";
  return "received";
}

const deliverable = (e: TranscriptEntry): e is QueuedEntry =>
  e.role === "user" && e.seq != null && !e.held && !e.discarded;

export class SessionStore {
  db: sqlite.DatabaseSync;
  sessions: Map<string, Session>;
  q: Record<Statement, sqlite.StatementSync>;
  /**
   * The agent session (`<harness>:<session id>`) that sent each note with `note`, by note id. Kept
   * off the entries, which go to viewers: a session id never leaves the machine.
   */
  private senders = new Map<string, string>();
  /**
   * The agent session (sender key) each note was last handed to, by note id: by its poll, its
   * wake or its `feedback`; null for a poll or read that named no session. In memory only: after
   * a restart every note counts as handed to no known session.
   */
  private handed = new Map<string, string | null>();

  /** Open the store in a state dir: hub.db, after importing any session files from before it. */
  static async open(dir: string, busyTimeout?: number): Promise<SessionStore> {
    return new SessionStore(await openDatabase(path.join(dir, "hub.db"), { busyTimeout }), dir);
  }

  /**
   * @param db hub.db, opened with openDatabase
   * @param dir the state dir
   */
  constructor(db: sqlite.DatabaseSync, dir: string) {
    this.db = db;
    this.sessions = new Map();
    this.q = {
      ensure: db.prepare(`
        INSERT INTO artifacts (id, file, project, title, created_at, updated_at, reviewed, project_id, root, page_id)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET reviewed = 1,
          project_id = COALESCE(artifacts.project_id, excluded.project_id), root = COALESCE(artifacts.root, excluded.root),
          page_id = CASE WHEN artifacts.project_id IS NULL THEN excluded.page_id ELSE COALESCE(artifacts.page_id, excluded.page_id) END`),
      session: db.prepare(`SELECT * FROM artifacts WHERE id = ?`),
      sessions: db.prepare(`SELECT * FROM artifacts WHERE reviewed = 1`),
      save: db.prepare(
        `UPDATE artifacts SET title = ?, updated_at = ?, acked_seq = ? WHERE id = ?`,
      ),
      notes: db.prepare(`SELECT * FROM notes ORDER BY at, rowid`),
      note: db.prepare(`SELECT 1 FROM notes WHERE id = ?`),
      hasNotes: db.prepare(`SELECT 1 FROM notes WHERE artifact_id = ? LIMIT 1`),
      saveNote: db.prepare(`
        INSERT INTO notes (id, artifact_id, seq, state, author, items, ends, at, released_at, seen_at, work_at, done_at, remote_id, device_id, seen_by, sender)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET seq = excluded.seq, state = excluded.state, released_at = excluded.released_at,
          seen_at = excluded.seen_at, work_at = excluded.work_at, done_at = excluded.done_at, seen_by = excluded.seen_by`),
      maxSeq: db.prepare(`SELECT COALESCE(MAX(seq), 0) AS n FROM notes`),
      replies: db.prepare(`SELECT * FROM replies ORDER BY at, rowid`),
      saveReply: db.prepare(
        `INSERT INTO replies (id, artifact_id, at, text) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      ),
      indexItem: db.prepare(`
        INSERT INTO items (id, artifact_id, entry_id, at, kind, target, text, status, data, author, device_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET status = excluded.status, text = excluded.text, data = excluded.data, author = excluded.author`),
      itemStatus: db.prepare(`UPDATE items SET status = ? WHERE entry_id = ?`),
      projectOf: db.prepare(`SELECT project_id FROM artifacts WHERE id = ?`),
      rootOf: db.prepare(`SELECT root FROM artifacts WHERE id = ?`),
      inProject: db.prepare(
        `SELECT id FROM artifacts WHERE project_id = ? AND reviewed = 1 ORDER BY id`,
      ),
      inRoot: db.prepare(`SELECT id FROM artifacts WHERE root = ? AND reviewed = 1 ORDER BY id`),
    };
    this.importSessionFiles(path.join(dir, "sessions"));
    this.load();
  }

  close(): void {
    this.db.close();
  }

  /**
   * Run `fn` in one transaction: all of it is on disk, or none of it. Inside another `tx` it is a
   * savepoint, so a caller can commit a change and what it causes (a queued mutation) together.
   */
  tx<T>(fn: () => T): T {
    const nested = this.db.isTransaction;
    this.db.exec(nested ? "SAVEPOINT tx" : "BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec(nested ? "RELEASE tx" : "COMMIT");
      return out;
    } catch (err) {
      this.db.exec(nested ? "ROLLBACK TO tx; RELEASE tx" : "ROLLBACK");
      throw err;
    }
  }

  load(): void {
    // A session's revision counter starts at the copy's stored revision, so it keeps counting up across restarts.
    const revs = headRevisions(this.db);
    for (const row of this.q.sessions.all() as unknown as ArtifactRow[])
      this.sessions.set(row.id, { ...hydrate(row), revision: revs.get(row.id) ?? 0 });
    for (const row of this.q.notes.all() as unknown as NoteRow[]) {
      const s = this.sessions.get(row.artifact_id);
      if (!s) continue;
      s.transcript.push(noteEntry(row));
      if (row.sender) this.senders.set(row.id, row.sender);
    }
    for (const row of this.q.replies.all() as unknown as ReplyRow[]) {
      const s = this.sessions.get(row.artifact_id);
      if (s) s.transcript.push({ id: row.id, role: "agent", at: row.at, text: row.text });
    }
    for (const s of this.sessions.values()) {
      s.transcript.sort((a, b) => a.at - b.at);
      // A restart forgets which batch went out; the notes marked seen say it, so a reply without a cursor still acknowledges them.
      for (const e of s.transcript)
        if (e.role === "user" && e.seenAt && e.seq != null)
          s.deliveredSeq = Math.max(s.deliveredSeq, e.seq);
    }
  }

  get(id: string): Session | null {
    return this.sessions.get(id) || null;
  }

  byFile(file: string): Session | null {
    return this.get(sessionId(file));
  }

  list(): Session[] {
    return Array.from(this.sessions.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** The session of a file, made on first sight. */
  ensure(file: string): Session {
    const id = sessionId(file);
    let s = this.sessions.get(id);
    if (!s) {
      const now = Date.now();
      // One transaction: a merge or forget-root in another process cannot prune the page between the two.
      const row = this.tx(() => {
        const loc = resolveProject(this.db, file);
        this.q.ensure.run(
          id,
          file,
          loc.root ?? path.dirname(loc.file),
          path.basename(file),
          now,
          now,
          loc.projectId,
          loc.root,
          loc.pageId,
        );
        return this.q.session.get(id) as unknown as ArtifactRow;
      });
      s = { ...hydrate(row), revision: headRevision(this.db, id)?.rev ?? 0 };
      this.sessions.set(id, s);
    }
    return s;
  }

  /** Write the session row (title, cursor) after changing it in memory. */
  saveSession(s: Session): void {
    this.q.save.run(s.title, s.updatedAt, s.ackedSeq, s.id);
  }

  touch(s: Session): void {
    s.updatedAt = Date.now();
    this.saveSession(s);
  }

  saveNote(s: Session, e: UserEntry): void {
    const state = e.discarded ? "discarded" : e.held ? "held" : "queued";
    this.q.saveNote.run(
      e.id,
      s.id,
      e.seq ?? null,
      state,
      e.author || "",
      JSON.stringify(e.items || []),
      e.end ? 1 : 0,
      e.at,
      e.releasedAt ?? null,
      e.seenAt ?? null,
      e.workAt ?? null,
      e.doneAt ?? null,
      e.remoteId ?? null,
      e.deviceId ?? null,
      e.seenBy ?? null,
      this.senders.get(e.id) ?? null,
    );
  }

  /** The agent session (`<harness>:<session id>`) that sent `e` with `note`; null for anyone else's note. */
  senderOf(e: UserEntry): string | null {
    return this.senders.get(e.id) ?? null;
  }

  /** Whether one of `keys` (sender keys, `<harness>:<sessionId>`) sent `e` with `note`. */
  sentBy(e: UserEntry, keys: readonly string[]): boolean {
    const k = this.senders.get(e.id);
    return !!k && keys.includes(k);
  }

  /**
   * The seq of the first note on `s` one of `keys` sent (`note`) that is still unread, else
   * Infinity. That note, and every note after it, is another session's to read first.
   */
  firstUnreadOwn(s: Session, keys: readonly string[]): number {
    if (!keys.length) return Infinity;
    return Math.min(
      ...this.after(s, s.ackedSeq)
        .filter((e) => this.sentBy(e, keys))
        .map((e) => e.seq),
    );
  }

  /** These notes went to the agent session `to` (a sender key), or to none known (null). */
  handOver(entries: readonly UserEntry[], to: string | null | undefined): void {
    for (const e of entries) this.handed.set(e.id, to ?? null);
  }

  /**
   * Whether `e` was last handed to a known session other than `key`: it is that session's to
   * acknowledge and answer. A replier that names no session (`key` null) is not told apart.
   */
  handedToOther(e: UserEntry, key: string | null | undefined): boolean {
    if (!key) return false;
    const to = this.handed.get(e.id);
    return !!to && to !== key;
  }

  /** Index each item of a note for the hub, with where the note stands. */
  indexNote(s: Session, e: UserEntry): void {
    const status = noteStatus(e, s.ackedSeq);
    (e.items || []).forEach((it, i) => {
      this.q.indexItem.run(
        String(it.id || `${e.id}.${i}`),
        s.id,
        e.id,
        e.at,
        String(it.kind || "message"),
        bindText(it.target || it.statement),
        bindText(itemText(it)) ?? "",
        status,
        JSON.stringify(it),
        String(e.author || ""),
        e.deviceId ?? null,
      );
    });
  }

  /** Save changed notes (and run `also` in the same transaction), then put the changes in memory. `changes` pairs each note with its new fields. */
  updateNotes(s: Session, changes: NoteChange[], also: (() => void) | null = null): void {
    if (!changes.length && !also) return;
    this.tx(() => {
      also?.();
      for (const [e, patch] of changes) {
        const next = { ...e, ...patch };
        this.saveNote(s, next);
        this.q.itemStatus.run(noteStatus(next, s.ackedSeq), e.id);
      }
    });
    for (const [e, patch] of changes) Object.assign(e, patch);
  }

  /** The project a page belongs to, read from hub.db each time: `project merge` in another process can move it. */
  projectIdOf(s: Session): string | null {
    return (
      (this.q.projectOf.get(s.id) as { project_id: string | null } | undefined)?.project_id ?? null
    );
  }

  /** The root (checkout) a page lives in, read from hub.db each time like its project. */
  rootOf(s: Session): string | null {
    return (this.q.rootOf.get(s.id) as { root: string | null } | undefined)?.root ?? null;
  }

  /** Every review session of a project. */
  inProject(projectId: string): Session[] {
    return (this.q.inProject.all(projectId) as { id: string }[])
      .map((r) => this.sessions.get(r.id))
      .filter((s): s is Session => Boolean(s));
  }

  /** Every review session in one root of a project: one checkout. */
  inRoot(root: string): Session[] {
    return (this.q.inRoot.all(root) as { id: string }[])
      .map((r) => this.sessions.get(r.id))
      .filter((s): s is Session => Boolean(s));
  }

  nextSeq(): number {
    return Number((this.q.maxSeq.get() as { n: number }).n) + 1;
  }

  // ── conversation ──

  /**
   * Reviewer sent a batch of items. Returns the transcript entry, already on disk.
   * `author` is a team reviewer's name (empty: the owner), `deviceId` their device. `hold` keeps it from the
   * agent until the owner releases it. `remote` is the note's row on a hosted page
   * (`<pageId>/<noteId>`), and `at` when it was written there.
   */
  addUserBatch(
    s: Session,
    items: NoteItem[],
    {
      end = false,
      author = "",
      deviceId = "",
      hold = false,
      remote = "",
      at = Date.now(),
      released = false,
      sender = "",
    }: {
      end?: boolean;
      author?: string;
      deviceId?: string;
      hold?: boolean;
      remote?: string;
      at?: number;
      /** Released as it is sent: an agent session's note, which needs no owner to let it through. */
      released?: boolean;
      /** The agent session that sent it (`<harness>:<session id>`); only the note route sets it. */
      sender?: string;
    } = {},
  ): UserEntry {
    const entry: UserEntry = {
      id: newId("u"),
      role: "user",
      at,
      items,
      end: end || undefined,
      seenAt: null,
      doneAt: null,
      seq: null,
    };
    if (author) entry.author = author;
    if (deviceId) entry.deviceId = deviceId;
    if (hold) entry.held = true;
    if (remote) Object.assign(entry, { remote: true, remoteId: remote });
    if (released && !hold) entry.releasedAt = at;
    if (sender) this.senders.set(entry.id, sender);
    this.tx(() => {
      if (!hold) entry.seq = this.nextSeq();
      this.saveNote(s, entry);
      this.indexNote(s, entry);
      s.updatedAt = Math.max(s.updatedAt, entry.at);
      this.saveSession(s);
    });
    s.transcript.push(entry);
    return entry;
  }

  /** The note that came from a hosted page's row `remoteId`, if this session has it. */
  byRemote(s: Session, remoteId: string): UserEntry | null {
    return (
      s.transcript.find((e): e is UserEntry => e.role === "user" && e.remoteId === remoteId) ?? null
    );
  }

  /** Held entries, oldest first. */
  heldEntries(s: Session): UserEntry[] {
    return s.transcript.filter((e): e is UserEntry => e.role === "user" && Boolean(e.held));
  }

  /**
   * The owner sends the held notes named by `ids` on to the agent. A released note gets
   * the next seq, so it reaches the agent even if the cursor has moved past the time it
   * was written. Returns the entries released.
   */
  release(s: Session, ids: string[] | null): UserEntry[] {
    const want = new Set(ids);
    const out = this.heldEntries(s).filter((e) => want.has(e.id));
    if (!out.length) return out;
    const now = Date.now();
    this.tx(() => {
      for (const e of out) {
        const next = { ...e, held: false, seq: this.nextSeq(), releasedAt: now };
        this.saveNote(s, next);
        this.q.itemStatus.run(noteStatus(next, s.ackedSeq), e.id);
        Object.assign(e, { seq: next.seq, releasedAt: now });
      }
    });
    for (const e of out) e.held = false;
    return out;
  }

  /** The owner drops held notes. They stay on record, marked discarded, and never reach the agent. */
  discard(s: Session, ids: string[] | null): UserEntry[] {
    const want = ids ? new Set(ids) : null;
    const out = this.heldEntries(s).filter((e) => !want || want.has(e.id));
    this.updateNotes(
      s,
      out.map((e): NoteChange => [e, { held: false, discarded: true }]),
    );
    return out;
  }

  /**
   * The agent replied: every note it has acknowledged and not answered counts as addressed
   * (`closed`), except the replier's own (`own`: its sender keys) and, when it names its session
   * (`replier`), notes last handed to another known session, which that session answers.
   */
  addAgentReply(
    s: Session,
    text: string,
    upTo = Infinity,
    own: readonly string[] = [],
    replier: string | null = null,
  ): { entry: AgentEntry; closed: QueuedEntry[] } {
    const now = Date.now();
    const entry: AgentEntry = { id: newId("a"), role: "agent", at: now, text };
    const done = s.transcript.filter(
      (e): e is QueuedEntry =>
        deliverable(e) &&
        e.seq <= Math.min(s.ackedSeq, upTo) &&
        !e.doneAt &&
        !this.sentBy(e, own) &&
        !this.handedToOther(e, replier),
    );
    this.updateNotes(
      s,
      done.map((e): NoteChange => [e, { doneAt: now }]),
      () => {
        this.q.saveReply.run(entry.id, s.id, entry.at, text);
        s.updatedAt = now;
        this.saveSession(s);
      },
    );
    s.transcript.push(entry);
    return { entry, closed: done };
  }

  /** Notes after `from` (a seq) that can go to the agent, oldest first. */
  after(s: Session, from: number): QueuedEntry[] {
    return s.transcript
      .filter((e): e is QueuedEntry => deliverable(e) && e.seq > from)
      .sort((a, b) => a.seq - b.seq);
  }

  /** Notes the agent has not acknowledged. A Done (an empty final batch) is not a note to answer, so it does not count. */
  unread(s: Session): QueuedEntry[] {
    return this.after(s, s.ackedSeq).filter((e) => (e.items || []).length > 0);
  }

  /**
   * A poll answer with these notes went out, or a wake handed them to a session of harness `by`;
   * `to` is that session's sender key, when known. They stay unread until the agent acknowledges them.
   */
  markDelivered(s: Session, entries: UserEntry[], by?: string, to?: string | null): void {
    const now = Date.now();
    this.handOver(entries, to);
    this.updateNotes(
      s,
      entries
        .filter((e) => !e.seenAt)
        .map((e): NoteChange => [e, by ? { seenAt: now, seenBy: by } : { seenAt: now }]),
    );
    s.deliveredSeq = Math.max(s.deliveredSeq, ...entries.map((e) => Number(e.seq)));
  }

  /**
   * The agent acknowledges every note up to `cursor`. A cursor past the last note in the
   * database is cut back, so it cannot acknowledge notes not yet written. Returns the
   * notes it acknowledged.
   */
  ack(s: Session, cursor: number): QueuedEntry[] {
    const target = Math.min(Math.floor(Number(cursor)), this.nextSeq() - 1);
    if (!(target > s.ackedSeq)) return [];
    const acked = s.transcript.filter(
      (e): e is QueuedEntry => deliverable(e) && e.seq > s.ackedSeq && e.seq <= target,
    );
    const now = Date.now();
    const before = s.ackedSeq;
    s.ackedSeq = target;
    try {
      this.tx(() => {
        this.saveSession(s);
        for (const e of acked) {
          const next = e.seenAt ? e : { ...e, seenAt: now };
          this.saveNote(s, next);
          this.q.itemStatus.run(noteStatus(next, target), e.id);
        }
      });
    } catch (err) {
      s.ackedSeq = before;
      throw err;
    }
    for (const e of acked) e.seenAt = e.seenAt || now;
    s.deliveredSeq = Math.max(s.deliveredSeq, target);
    return acked;
  }

  /**
   * A cursor from the agent (`poll`, `reply`, or a project poll): acknowledge up to `cursor`, but only the run of notes a poll already handed over (`seenAt`).
   * A note skipped by `--after`, or a page registered, merged or written to after the batch was made, keeps its unseen notes unread.
   * With `replier` (a reply with no cursor, from that session) it also stops at a note last handed to another known session.
   */
  ackDelivered(
    s: Session,
    cursor: number,
    own: readonly string[] = [],
    replier: string | null = null,
  ): QueuedEntry[] {
    let target = 0;
    for (const e of this.after(s, s.ackedSeq)) {
      // Not past a note the acknowledging session sent itself: that one is another's to read.
      if (e.seq > cursor || !e.seenAt || this.sentBy(e, own) || this.handedToOther(e, replier))
        break;
      target = e.seq;
    }
    return target ? this.ack(s, target) : [];
  }

  /**
   * Feedback no agent has acted on (`feedback <file>`): notes not yet acknowledged,
   * plus acknowledged ones with no agent reply since; `all` adds the addressed ones.
   * Unless `peek`, reading acknowledges them, so a later poll does not deliver them again.
   * `upTo` leaves out every note after that seq (a dispatched run's range); `own` the reader's
   * own notes, and every note after the first of them still unread. `reader` is the reading
   * session's sender key, when known: the notes read count as handed to it.
   */
  feedback(
    s: Session,
    {
      all = false,
      peek = false,
      upTo = Infinity,
      own = [],
      reader = null,
    }: {
      all?: boolean;
      peek?: boolean;
      upTo?: number;
      own?: readonly string[];
      reader?: string | null;
    } = {},
  ): { entries: FeedbackEntry[]; fresh: QueuedEntry[]; ownUnread: boolean; cursor?: number } {
    // The reader's own notes (`own`: its sender keys) are for another session: left out, and the
    // read stops before the first of them not yet acknowledged, so the cursor never passes it.
    const mine = (e: QueuedEntry): boolean => this.sentBy(e, own);
    const firstOwn = this.firstUnreadOwn(s, own);
    const limit = Math.min(upTo, firstOwn - 1);
    const picked = s.transcript
      .filter(
        (e): e is QueuedEntry =>
          deliverable(e) &&
          e.seq <= limit &&
          !mine(e) &&
          (e.items || []).length > 0 &&
          (all || e.seq > s.ackedSeq || !e.doneAt),
      )
      // Delivery order, not transcript order: a held note released later has a newer seq but sits earlier in the transcript.
      .sort((a, b) => a.seq - b.seq);
    const entries = picked.map((e): FeedbackEntry => ({
      id: e.id,
      at: e.at,
      author: e.author || undefined,
      items: e.items,
      status: noteStatus(e, s.ackedSeq),
      remote: e.remote,
      end: e.end || undefined,
    }));
    const fresh = picked.filter((e) => e.seq > s.ackedSeq);
    if (!peek) this.handOver(picked, reader);
    if (fresh.length && !peek) this.ack(s, Math.max(...fresh.map((e) => e.seq)));
    return {
      entries,
      fresh: peek ? [] : fresh,
      ownUnread: Number.isFinite(firstOwn),
      cursor: picked.at(-1)?.seq,
    };
  }

  /** The agent started on delivered notes (the file changed after it got them). */
  markWorking(s: Session, entries: UserEntry[]): void {
    const now = Date.now();
    this.updateNotes(
      s,
      entries.map((e): NoteChange => [e, { workAt: now }]),
    );
  }

  // ── session files from before the database ──

  /**
   * Import `sessions/*.json` (written by versions before notes moved into hub.db) in one
   * transaction, then rename each to `.imported`. Notes already in the database are
   * skipped, so an import cut short is safe to run again.
   */
  importSessionFiles(dir: string): void {
    let names: string[];
    try {
      names = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    } catch {
      return;
    }
    const files: { name: string; d: LegacySession }[] = [];
    for (const name of names) {
      try {
        const d = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as LegacySession | null;
        if (d && d.id && d.file) files.push({ name, d });
      } catch {
        // a corrupt session file stays where it is
      }
    }
    if (!files.length) return;
    this.tx(() => {
      for (const { d } of files) this.importSession(d);
    });
    for (const { name } of files) {
      try {
        fs.renameSync(path.join(dir, name), path.join(dir, `${name}.imported`));
      } catch {
        // imported again next time, which skips what is already in
      }
    }
  }

  importSession(d: LegacySession): void {
    const now = Date.now();
    // Notes on record mean an earlier import (whose rename failed) or a server has used this
    // session since: the database is newer than the file.
    const known = !!this.q.hasNotes.get(d.id);
    const loc = resolveProject(this.db, d.file);
    this.q.ensure.run(
      d.id,
      d.file,
      loc.root ?? path.dirname(loc.file),
      d.title || path.basename(d.file),
      d.createdAt || now,
      d.updatedAt || now,
      loc.projectId,
      loc.root,
      loc.pageId,
    );
    const s = hydrate(this.q.session.get(d.id) as unknown as ArtifactRow);
    if (!known)
      Object.assign(s, {
        title: d.title || s.title,
        updatedAt: Math.max(s.updatedAt, d.updatedAt || 0),
      });
    const transcript: LegacyEntry[] = Array.isArray(d.transcript) ? d.transcript : [];
    const pending = new Set<string>(Array.isArray(d.pending) ? d.pending : []);
    type Note = NonNullable<LegacyEntry> & { id: string };
    const users = transcript.filter((e): e is Note =>
      Boolean(e && e.role === "user" && e.id && !this.q.note.get(e.id)),
    );
    const open = (e: Note): boolean => !e.held && !e.discarded;
    // Delivered notes first, so they sit at or below the cursor; then the ones still pending, in order.
    const delivered = users.filter((e) => open(e) && !pending.has(e.id));
    const waiting = [...pending]
      .map((id) => users.find((e) => e.id === id))
      .filter((e): e is Note => Boolean(e && open(e)));
    const rest = users.filter((e) => !open(e));
    const save = (e: Note, seq: number | null): UserEntry => {
      // A note this version wrote, read back from its file.
      const entry = { ...e, items: Array.isArray(e.items) ? e.items : [], seq } as UserEntry;
      this.saveNote(s, entry);
      return entry;
    };
    const saved: UserEntry[] = [];
    for (const e of delivered) saved.push(save(e, this.nextSeq()));
    if (delivered.length) s.ackedSeq = Math.max(s.ackedSeq, Number(saved[saved.length - 1].seq));
    for (const e of waiting) saved.push(save(e, this.nextSeq()));
    for (const e of rest) saved.push(save(e, null));
    for (const e of saved) this.indexNote(s, e);
    for (const e of transcript) {
      if (e && e.role === "agent" && e.id)
        this.q.saveReply.run(e.id, s.id, e.at || now, String(e.text || ""));
    }
    this.saveSession(s);
  }
}

function noteEntry(row: NoteRow): UserEntry {
  const e: UserEntry = {
    id: row.id,
    role: "user",
    at: row.at,
    items: JSON.parse(row.items) as NoteItem[],
    seenAt: row.seen_at ?? null,
    doneAt: row.done_at ?? null,
    seq: row.seq ?? null,
  };
  if (row.ends) e.end = true;
  if (row.author) e.author = row.author;
  if (row.device_id) e.deviceId = row.device_id;
  if (row.seen_by) e.seenBy = row.seen_by;
  if (row.work_at != null) e.workAt = row.work_at;
  if (row.released_at != null) e.releasedAt = row.released_at;
  if (row.remote_id) Object.assign(e, { remote: true, remoteId: row.remote_id });
  if (row.state === "held") e.held = true;
  if (row.state === "discarded") {
    e.held = false;
    e.discarded = true;
  }
  return e;
}

function hydrate(row: ArtifactRow): Session {
  return {
    id: row.id,
    file: row.file,
    title: row.title || path.basename(row.file),
    createdAt: row.created_at || Date.now(),
    updatedAt: row.updated_at || Date.now(),
    archivedAt: row.archived_at || null,
    ackedSeq: Number(row.acked_seq || 0),
    transcript: [],
    // runtime-only
    deliveredSeq: Number(row.acked_seq || 0),
    revision: 0,
    workingSince: null,
    agentAt: null,
    pageHold: null,
  };
}
