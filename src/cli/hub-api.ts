// The data behind the owner's home page: the list of pages, search and one copy's summary, as `/hub/api/*` answers them
// (server.ts). The owner's only; the server checks the cookie, the Host and the Origin before any of this runs.
import fs from "node:fs";
import path from "node:path";
import type * as sqlite from "node:sqlite";
import type { AgentSessionRow } from "./agent-sessions.ts";
import { FIRST_CHAT, LAST_CHAT, describeChat } from "./chats.ts";
import { findStatements, headRev, wordsOf } from "./history.ts";
import type { FindHit } from "./history.ts";
import { unanswered } from "./hub.ts";
import type { Hub, HubCopy, HubPage } from "./hub.ts";
import { copyLabel, findProject, ownProjects } from "./projects.ts";
import { chatName } from "../shared/chat-name.ts";
import { asksReader } from "../shared/statements.ts";
import type {
  ChatSummary,
  CopySummary,
  PagesView,
  PageStatus,
  SearchResponse,
  ShellPage,
} from "../shared/hub-api.ts";

/** Whether an agent is polling for a copy's notes (the server's poll registry). */
export type Listening = (copyId: string) => boolean;

/** What the list needs to know of a copy beyond Hub.list(). */
interface CopyFacts {
  id: string;
  /** Its newest version, 0 before the first. */
  rev: number;
  settled_rev: number;
  chat_project_id: string | null;
  /** 1 when the owner moved its page; `moved_to` is where. */
  moved: number;
  moved_to: string | null;
  /** `agent_sessions.id` of the chat that last wrote it. */
  chat: string | null;
  /** The one that made it. */
  made_by: string | null;
  /** 1 when the owner submitted a form, pressed a button or finished the review since its newest version. */
  answered: number;
}

const FACTS = `
  SELECT a.id, COALESCE(h.rev, 0) AS rev, a.settled_rev, a.chat_project_id, m.page_id IS NOT NULL AS moved, m.project_id AS moved_to,
    ${LAST_CHAT} AS chat, ${FIRST_CHAT} AS made_by,
    EXISTS (SELECT 1 FROM notes n WHERE n.artifact_id = a.id AND n.author = '' AND n.state <> 'discarded' AND n.at >= h.at
      AND (n.ends = 1 OR EXISTS (SELECT 1 FROM items i WHERE i.entry_id = n.id AND i.kind = 'action'))) AS answered
  FROM artifacts a
    LEFT JOIN revisions h ON h.artifact_id = a.id AND h.rev = (SELECT MAX(rev) FROM revisions WHERE artifact_id = a.id)
    LEFT JOIN page_moves m ON m.page_id = COALESCE(a.page_id, a.id)`;

/** Whether each version asks its reader something, by `<artifact id>.<rev>`: a version never changes. */
const asks = new Map<string, boolean>();

function asksOwner(db: sqlite.DatabaseSync, f: CopyFacts): boolean {
  const key = `${f.id}.${f.rev}`;
  let known = asks.get(key);
  if (known === undefined) {
    const head = db
      .prepare("SELECT program FROM revisions WHERE artifact_id = ? AND rev = ?")
      .get(f.id, f.rev);
    asks.set(key, (known = asksReader(String(head?.program ?? ""))));
  }
  return known;
}

/** The order of the list's statuses: the first one that holds for any copy is the page's. */
const RANK: PageStatus[] = ["asks", "held", "new", "changed", "notes", "quiet"];

function statusOf(db: sqlite.DatabaseSync, c: HubCopy, f: CopyFacts): PageStatus {
  const fresh = !c.missing && f.rev > f.settled_rev;
  if (fresh && !f.answered && asksOwner(db, f)) return "asks";
  if (c.held) return "held";
  if (fresh && !c.viewed_rev) return "new";
  if (!c.missing && c.viewed_rev && f.rev > c.viewed_rev) return "changed";
  return c.open + c.received ? "notes" : "quiet";
}

/** The project the owner sees a page in: see `ShellPage.project_id`. */
function shownProject(
  own: { id: string; name: string }[],
  p: Pick<HubPage, "project_id" | "project">,
  f: CopyFacts,
): { id: string; name: string } | null {
  // A project the owner chose is theirs, whatever its folders are.
  if (f.moved && p.project_id) return { id: p.project_id, name: p.project ?? p.project_id };
  if (f.moved && f.moved_to === null) return null;
  return (
    own.find((o) => o.id === p.project_id) ?? own.find((o) => o.id === f.chat_project_id) ?? null
  );
}

/** Every page of a view, the last changed first (equal times by page id, so a poll never reorders rows). */
export function shellPages(hub: Hub, view: PagesView, listening: Listening): ShellPage[] {
  const { db } = hub;
  const facts = new Map(
    (db.prepare(FACTS).all() as unknown as CopyFacts[]).map((f) => [f.id, f] as const),
  );
  const own = ownProjects(db);
  const session = db.prepare("SELECT * FROM agent_sessions WHERE id = ?");
  const chats = new Map<string, ChatSummary | null>();
  const chatOf = (id: string | null): ChatSummary | null => {
    if (!id) return null;
    let chat = chats.get(id);
    if (chat === undefined) {
      const row = session.get(id) as unknown as AgentSessionRow | undefined;
      chats.set(id, (chat = row ? describeChat(row) : null));
    }
    return chat;
  };
  return hub
    .list({ archived: view === "archived", limit: Infinity })
    .map((p): ShellPage => {
      const copies = p.copies.flatMap((c) => {
        const f = facts.get(c.id);
        return f ? [{ ...c, f, status: statusOf(db, c, f) }] : [];
      });
      const status = RANK.find((s) => copies.some((c) => c.status === s)) ?? "quiet";
      // Copies come newest first. One whose file is gone opens only when no other is left.
      const open =
        copies.find((c) => !c.missing && c.status === status) ??
        copies.find((c) => !c.missing) ??
        copies[0];
      const project = shownProject(own, p, open.f);
      return {
        id: p.id,
        project_id: project?.id ?? null,
        project: project?.name ?? null,
        access_project_id: p.project_id,
        rel_path: p.rel_path,
        title: open.title,
        changed_at: p.updated_at,
        open_id: open.id,
        copies: copies.map((c) => ({
          id: c.id,
          label: c.label,
          missing: c.missing,
          archived: c.archived_at != null,
          unanswered: unanswered(c),
        })),
        status,
        versions: copies.reduce(
          (n, c) => n + (c.viewed_rev ? Math.max(0, c.f.rev - c.viewed_rev) : 0),
          0,
        ),
        held: p.held,
        unanswered: unanswered(p),
        unopened: copies.every((c) => !c.viewed_rev),
        listening: copies.some((c) => listening(c.id)),
        chat: chatOf(open.f.chat),
        made_by: open.f.made_by === open.f.chat ? null : chatOf(open.f.made_by),
      };
    })
    .sort((a, b) => b.changed_at - a.changed_at || (a.id < b.id ? -1 : 1));
}

/** Pages whose title, path, project or chat name (as someone in `timeZone` reads it) matches, and statements whose text does (the content index, `find`). */
export function shellSearch(
  hub: Hub,
  q: string,
  listening: Listening,
  timeZone?: string,
): SearchResponse {
  const query = q.trim();
  if (!query) return { q: query, pages: [], parts: [] };
  const has = (s: string | null | undefined): boolean =>
    Boolean(s?.toLowerCase().includes(query.toLowerCase()));
  const found = shellPages(hub, "open", listening).filter(
    (p) =>
      has(p.title) ||
      has(p.rel_path) ||
      has(p.project) ||
      has(p.chat && chatName(p.chat, timeZone)),
  );
  // A page's own name first.
  const pages = [...found.filter((p) => has(p.title)), ...found.filter((p) => !has(p.title))].slice(
    0,
    12,
  );
  // `find` ranks a statement by its page's title too: a page listed above needs no part that only shares its title.
  const listed = new Set(pages.map((p) => p.id));
  const words = wordsOf(query);
  const keep = (h: FindHit): boolean =>
    !listed.has(h.page_id ?? h.artifact_id) ||
    words.some((w) => h.snippet.toLowerCase().includes(w) || h.statement.toLowerCase().includes(w));
  // Filter while reading: ask for more candidates until 12 are kept or there are no more.
  let kept: FindHit[] = [];
  for (let limit = 12; ; limit *= 4) {
    const { hits } = findStatements(hub.db, query, { limit });
    kept = hits.filter(keep);
    if (kept.length >= 12 || hits.length < limit || limit >= 768) break;
  }
  const parts = kept.slice(0, 12).map((h) => ({
    artifact_id: h.artifact_id,
    page_id: h.page_id,
    title: h.title,
    file: h.file,
    copy: h.copy,
    statement: h.statement,
    component: h.component,
    snippet: h.snippet,
  }));
  return { q: query, pages, parts };
}

/** One copy for the review header: its page's path and project, the page's other copies, its counts. Null when the hub does not know it. */
export function copySummary(hub: Hub, id: string): CopySummary | null {
  const a = hub.artifact(id);
  if (!a) return null;
  type CopyRow = { id: string; file: string; root: string; archived_at: number | null };
  const rows: CopyRow[] = a.page_id
    ? (hub.db
        .prepare(
          "SELECT id, file, COALESCE(root, project) AS root, archived_at FROM artifacts WHERE page_id = ? AND (reviewed = 1 OR id = ?) ORDER BY updated_at DESC, id",
        )
        .all(a.page_id, id) as unknown as CopyRow[])
    : [{ id: a.id, file: a.file, root: a.root || a.project, archived_at: a.archived_at }];
  const page = a.page_id
    ? hub.db.prepare("SELECT rel_path FROM pages WHERE id = ?").get(a.page_id)
    : undefined;
  const filed = a.project_id ? findProject(hub.db, a.project_id, { folders: false }) : null;
  const facts = hub.db.prepare(`${FACTS} WHERE a.id = ?`).get(id) as unknown as CopyFacts;
  return {
    id: a.id,
    title: a.title,
    file: a.file,
    rel_path: typeof page?.rel_path === "string" ? page.rel_path : path.basename(a.file),
    project: shownProject(
      ownProjects(hub.db),
      { project_id: a.project_id, project: filed?.name ?? null },
      facts,
    ),
    copies: rows.map((r) => ({
      id: r.id,
      label: copyLabel(r.root),
      missing: !fs.existsSync(r.file),
      archived: r.archived_at != null,
    })),
    unanswered: hub.notes({ artifact: a.id, status: "unanswered", limit: -1 }).length,
    rev: headRev(hub.db, a.id),
    viewed_rev: a.last_viewed_rev || 0,
  };
}

/**
 * The copies an archive or unarchive from the shell changes, of the page that holds `id`, and only those whose state
 * changes: so Undo, which sends back exactly these `ids`, never touches a copy another tab or command had already put
 * there. Without `ids`: archive takes `id` and every copy opened for review (as `archive --every-copy`), unarchive every
 * archived copy. Null when the hub does not know `id`.
 */
export function copiesToFlip(
  hub: Hub,
  id: string,
  archive: boolean,
  ids: string[] | null,
): string[] | null {
  const a = hub.artifact(id);
  if (!a) return null;
  type Row = { id: string; reviewed: number; archived_at: number | null };
  const rows: Row[] = a.page_id
    ? (hub.db
        .prepare("SELECT id, reviewed, archived_at FROM artifacts WHERE page_id = ?")
        .all(a.page_id) as unknown as Row[])
    : [{ id: a.id, reviewed: a.reviewed, archived_at: a.archived_at }];
  const asked = ids
    ? rows.filter((r) => ids.includes(r.id))
    : rows.filter((r) => !archive || r.id === a.id || r.reviewed);
  return asked.filter((r) => (r.archived_at == null) === archive).map((r) => r.id);
}
