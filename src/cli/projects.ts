// Projects in hub.db: a project is a name plus the root folders its pages live under; a page is a
// path inside a root, the same in every root of the project (so one file in two worktrees is one
// page with two copies). Resolved from the file system alone: `.git` is read as a hint, the git
// binary is never run.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type * as sqlite from "node:sqlite";
import { canonicalFile } from "./paths.ts";

/** How a root was found: assigned by the owner (`project add`), a folder with a `.git` directory or submodule `.git` file (or a 0.10.4 project path that is gone), or a git worktree. A page in none of them has no project. */
export type RootKind = "assigned" | "git" | "worktree";

export interface ProjectRow {
  id: string;
  name: string;
  created_at: number;
}

export interface RootRow {
  root: string;
  project_id: string;
  kind: RootKind;
  /** What page paths under this root start with (`/`-separated, no trailing `/`): a repository nested in an assigned root keeps its folder in its pages' paths, and its worktrees share them. Empty for most roots. */
  prefix: string;
  created_at: number;
}

/** Where a folder belongs: its project, the root it is under and that root's page-path prefix. */
export interface Place {
  projectId: string;
  root: string;
  kind: RootKind;
  prefix: string;
}

/**
 * Where a file belongs: its place, its page path (the root's prefix, then the path inside the root, `/`-separated) and its page.
 * A file outside every root and every git repository has no project: `projectId`, `root` and `kind` are null and its page path is its absolute path.
 */
export interface Located {
  projectId: string | null;
  root: string | null;
  kind: RootKind | null;
  prefix: string;
  file: string;
  relPath: string;
  pageId: string;
}

/** A path as compared with others: Windows paths are case-insensitive. */
export function pathKey(p: string, platform: string = process.platform): string {
  return platform === "win32" ? p.toLowerCase() : p;
}

/** Whether `p` is `root` or inside it. */
export function within(root: string, p: string, platform: string = process.platform): boolean {
  const r = pathKey(root, platform);
  const k = pathKey(p, platform);
  if (k === r) return true;
  const sep = platform === "win32" ? /[\\/]$/ : /\/$/;
  return k.startsWith(sep.test(r) ? r : r + (platform === "win32" ? "\\" : "/"));
}

/** A file's path inside its root, with `/` separators. */
export function relPathOf(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join("/");
}

/** A page path: `prefix`, then `rel`. */
function joinPrefix(prefix: string, rel: string): string {
  return prefix && rel ? `${prefix}/${rel}` : prefix || rel;
}

/** A page's id: 12 hex of sha1(project id, NUL, path inside the root). */
export function pageIdOf(projectId: string, relPath: string): string {
  return crypto.createHash("sha1").update(`${projectId}\0${relPath}`).digest("hex").slice(0, 12);
}

/** Run `fn` in one transaction (a savepoint inside another). */
export function inTransaction<T>(db: sqlite.DatabaseSync, fn: () => T): T {
  const nested = db.isTransaction;
  db.exec(nested ? "SAVEPOINT projects" : "BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec(nested ? "RELEASE projects" : "COMMIT");
    return out;
  } catch (err) {
    db.exec(nested ? "ROLLBACK TO projects; RELEASE projects" : "ROLLBACK");
    throw err;
  }
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** The `.git` entry of a folder: a directory, a file, or nothing. */
function dotGit(dir: string): "dir" | "file" | null {
  try {
    const st = fs.statSync(path.join(dir, ".git"));
    return st.isDirectory() ? "dir" : st.isFile() ? "file" : null;
  } catch {
    return null;
  }
}
/** The git dir a `.git` file points at (`gitdir: <path>`, relative to the folder holding it). */
function gitdirOf(dir: string): string | null {
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(readText(path.join(dir, ".git")) || "");
  return m ? canonicalFile(path.resolve(dir, m[1])) : null;
}

/** A folder's git dir: its `.git` directory, or where its `.git` file points. */
function gitDirFor(root: string): string | null {
  const kind = dotGit(root);
  if (kind === "dir") return path.join(root, ".git");
  if (kind === "file") return gitdirOf(root);
  return null;
}

/**
 * The common dir of the linked worktree at `dir`, when git registered it there: the git dir sits in
 * `<commondir>/worktrees/` (writing there takes write access to the repository), and its back-pointer
 * (`<gitdir>/gitdir`, absolute or relative to the git dir) names this folder's own `.git` entry, not
 * followed through a symlink. Null for anything else: a submodule (no `commondir`), a git dir the
 * folder carries itself, or a `.git` that only claims a repository, which must not join that
 * repository's project.
 */
function worktreeCommonDir(dir: string): string | null {
  const gitDir = gitdirOf(dir);
  if (!gitDir) return null;
  const common = (readText(path.join(gitDir, "commondir")) || "").trim();
  const back = (readText(path.join(gitDir, "gitdir")) || "").trim();
  if (
    !common ||
    !back ||
    pathKey(canonicalFile(path.resolve(gitDir, back))) !==
      pathKey(path.join(canonicalFile(dir), ".git"))
  )
    return null;
  const commonDir = canonicalFile(path.resolve(gitDir, common));
  return pathKey(path.dirname(gitDir)) === pathKey(canonicalFile(path.join(commonDir, "worktrees")))
    ? commonDir
    : null;
}

/** The main repository of a linked worktree (`worktreeCommonDir`); null for anything else. */
function mainRepoOf(dir: string): string | null {
  const commonDir = worktreeCommonDir(dir);
  if (!commonDir) return null;
  const main = path.basename(commonDir) === ".git" ? path.dirname(commonDir) : commonDir;
  return pathKey(main) === pathKey(dir) ? null : main;
}

/**
 * The label of a copy: the branch its root has checked out (from the git dir's `HEAD`), the first
 * 7 characters of a detached `HEAD`, else the root folder's name. File reads only.
 */
export function copyLabel(root: string): string {
  const gitDir = gitDirFor(root);
  const head = gitDir ? (readText(path.join(gitDir, "HEAD")) || "").trim() : "";
  const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
  if (ref) return ref[1];
  if (/^[0-9a-f]{7,}$/i.test(head)) return head.slice(0, 7);
  return path.basename(root) || root;
}

/** The `config` file of the repository at `root`: in its git dir, or the common dir of a linked worktree (`worktreeCommonDir`); a bare repository (`HEAD` and `config` in the folder itself) holds its own. */
function repoConfigOf(root: string): string | null {
  const bare = fs.existsSync(path.join(root, "HEAD")) && fs.existsSync(path.join(root, "config"));
  const gitDir = gitDirFor(root) ?? (bare ? root : null);
  if (!gitDir) return null;
  return path.join(worktreeCommonDir(root) ?? gitDir, "config");
}

/** The `url` under `[remote "origin"]` in the `config` file `file`; null without one. */
function originIn(file: string): string | null {
  let inOrigin = false;
  for (const line of (readText(file) || "").split(/\r?\n/)) {
    const section = /^\s*\[\s*([^\]]*?)\s*\]/.exec(line);
    if (section) inOrigin = /^remote\s+"origin"$/i.test(section[1]);
    else if (inOrigin) {
      const match = /^\s*url\s*=\s*(.*?)\s*$/i.exec(line);
      if (!match) continue;
      let val = match[1].trim();
      if (val.startsWith('"')) {
        const end = val.indexOf('"', 1);
        if (end !== -1) return val.slice(1, end);
      }
      val = val.replace(/\s*[#;].*$/, "").trim();
      if (val) return val;
    }
  }
  return null;
}

/** The repository `url` names, as compared with another clone's: no scheme, user, trailing `/` or `.git`, `host:path` as `host/path`, lower case. */
function repoKey(url: string): string {
  return url
    .trim()
    .replace(/^[a-z][\w+.-]*:\/\//i, "")
    .replace(/^[^@/]+@/, "")
    .replace(/^([^/:]{2,}):(?!\/)/, "$1/")
    .replace(/[\\/]+$/, "")
    .replace(/\.git$/i, "")
    .toLowerCase();
}

/**
 * The name a new project of `root` takes: the repository's, from the `url` of its origin remote
 * (`…/austere-axi.git` → `austere-axi`); with no origin, the folder's name without `.git`, or its
 * parent's for a dot folder (`.bare`, `.git`). File reads only.
 */
export function projectNameOf(root: string): string {
  const config = repoConfigOf(root);
  const url = config ? originIn(config) : null;
  const fromUrl = url
    ?.replace(/[\\/]+$/, "")
    .replace(/\.git$/i, "")
    .split(/[\\/:]/)
    .pop();
  if (fromUrl) return fromUrl;
  const base = path.basename(root).replace(/\.git$/i, "");
  return base && !base.startsWith(".") ? base : path.basename(path.dirname(root)) || root;
}

/** The name a new project of `root` takes (`projectNameOf`); when another project has it, `name (parent folder of root)`, then a number: names stay apart in the hub and on the command line. */
function newProjectName(db: sqlite.DatabaseSync, root: string): string {
  const name = projectNameOf(root);
  const taken = (n: string): boolean =>
    db.prepare("SELECT 1 FROM projects WHERE name = ?").get(n) !== undefined;
  if (!taken(name)) return name;
  const parent = path.basename(path.dirname(root));
  const suffixed = parent ? `${name} (${parent})` : name;
  let n = suffixed;
  for (let i = 2; taken(n); i++) n = `${suffixed} ${i}`;
  return n;
}

/** How a root ranks as its project's main root, lowest first: an assigned root, then a repository, a worktree. */
const MAIN_RANK: Record<RootKind, number> = { assigned: 0, git: 1, worktree: 2 };

function allRoots(db: sqlite.DatabaseSync): RootRow[] {
  return db.prepare("SELECT * FROM project_roots").all() as unknown as RootRow[];
}

function createProject(
  db: sqlite.DatabaseSync,
  name: string,
  id = crypto.randomBytes(6).toString("hex"),
): string {
  db.prepare("INSERT INTO projects (id, name, created_at) VALUES (?, ?, ?)").run(
    id,
    name,
    Date.now(),
  );
  return id;
}

/**
 * Store `root` as a root of `projectId` (or of a new project named after the folder), unless it is
 * stored already; re-read so a root another process stored first wins. The stored row.
 */
function storeRoot(
  db: sqlite.DatabaseSync,
  root: string,
  kind: RootKind,
  projectId?: string,
  prefix = "",
): RootRow {
  const id = projectId ?? createProject(db, newProjectName(db, root));
  db.prepare(
    "INSERT INTO project_roots (root, project_id, kind, prefix, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(root) DO NOTHING",
  ).run(root, id, kind, prefix, Date.now());
  const stored = db
    .prepare("SELECT * FROM project_roots WHERE root = ?")
    .get(root) as unknown as RootRow;
  if (projectId === undefined && stored.project_id !== id)
    db.prepare("DELETE FROM projects WHERE id = ?").run(id);
  return stored;
}

const placeOf = (r: RootRow): Place => ({
  projectId: r.project_id,
  root: r.root,
  kind: r.kind,
  prefix: r.prefix,
});

/** Whether `dir` is a file system root, the home folder or the temp folder: `project add` refuses them as a root. */
function broad(dir: string): boolean {
  const key = pathKey(dir);
  return (
    path.dirname(dir) === dir ||
    key === pathKey(canonicalFile(os.homedir())) ||
    key === pathKey(canonicalFile(os.tmpdir()))
  );
}

/** Whether `dir` is a temporary folder or inside one. */
function temporary(dir: string): boolean {
  return [os.tmpdir(), "/tmp", "/private/tmp", "/var/tmp", "/dev/shm"].some((t) =>
    within(canonicalFile(t), dir),
  );
}

/** Whether a root makes its project one the owner knows: assigned, or a repository that is not in a temporary folder. (A `folder` root is a guess of 0.10 to 0.24.) */
const ownRoot = (r: Pick<RootRow, "root" | "kind">): boolean =>
  r.kind === "assigned" ||
  (!temporary(r.root) && ((r.kind as string) !== "folder" || dotGit(r.root) !== null));

/** The projects the owner's list shows and filters by, by name: those of their own folders, and those they moved a page to. */
export function ownProjects(db: sqlite.DatabaseSync): { id: string; name: string }[] {
  const own = new Set(
    allRoots(db)
      .filter(ownRoot)
      .map((r) => r.project_id),
  );
  for (const m of db
    .prepare("SELECT project_id FROM page_moves WHERE project_id IS NOT NULL")
    .all())
    own.add(String(m.project_id));
  return (
    db
      .prepare("SELECT id, name FROM projects ORDER BY name COLLATE NOCASE, created_at")
      .all() as unknown as { id: string; name: string }[]
  ).filter((p) => own.has(p.id));
}

/**
 * Note which project the chat behind an artifact works in: its starting folder's repository, else its last folder's. The page's
 * first author decides, and it stays decided. It is only what the owner's list shows: who may see or poll the page goes by the page's own folder.
 */
export function fileByChat(db: sqlite.DatabaseSync, artifactId: string): void {
  const chats = db
    .prepare(
      `SELECT s.start_cwd, s.cwd FROM page_sessions w JOIN agent_sessions s ON s.id = w.agent_session_id JOIN artifacts a ON a.id = w.artifact_id
       WHERE a.id = ? AND a.chat_project_id IS NULL AND w.role <> 'listener' ORDER BY w.role = 'author' DESC, w.at`,
    )
    .all(artifactId) as unknown as { start_cwd: string | null; cwd: string | null }[];
  for (const folder of chats.flatMap((c) => [c.start_cwd, c.cwd])) {
    if (!folder || !fs.existsSync(folder)) continue;
    const dir = canonicalFile(folder);
    const found = lookup(allRoots(db), dir);
    const root = found && ("row" in found ? found.row : { root: found.at, kind: "git" as const });
    if (!root || broad(root.root) || !ownRoot(root)) continue;
    db.prepare("UPDATE artifacts SET chat_project_id = ? WHERE id = ?").run(
      resolveDir(db, dir)?.projectId ?? null,
      artifactId,
    );
    return;
  }
}

/** What holds a folder, walking up from it: the first stored root, else the first folder with a `.git`, else nothing. */
function lookup(
  roots: RootRow[],
  dir: string,
): { row: RootRow } | { at: string; git: "dir" | "file" } | null {
  const byKey = new Map(roots.map((r) => [pathKey(r.root), r]));
  for (let d = dir; ;) {
    const row = byKey.get(pathKey(d));
    if (row) return { row };
    const git = dotGit(d);
    if (git) return { at: d, git };
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

/**
 * The project and root of a folder (canonical), storing a root found by `.git`, so the next lookup finds it stored.
 * First match, walking up from `dir`:
 *  1. a stored root (the nearest);
 *  2. a `.git` entry: a directory makes a `git` root; a file points at a git dir, and a `commondir`
 *     there leads to the main repository, whose project this `worktree` root joins, when the git
 *     dir's `gitdir` points back at this `.git` (`worktreeCommonDir`; else, a submodule or a
 *     forged `.git` file, its own project). Inside an assigned root, the folder holding
 *     `.git` is a root of the assigned root's project, and its pages' paths start with its folder
 *     inside the assigned root, so two repositories there keep apart; a repository's worktrees,
 *     wherever they are, share its prefix and so its pages;
 *  3. otherwise null: no project. The working directory and the page's own folder are never guessed as a root.
 */
export function resolveDir(db: sqlite.DatabaseSync, dir: string): Place | null {
  const roots = allRoots(db);
  const found = lookup(roots, dir);
  if (found && "row" in found) return placeOf(found.row);
  return found ? gitPlace(db, found.at, found.git, roots) : null;
}

/** The nearest assigned root holding `dir` (or only those of `projectId`): the owner said everything under it is one project. */
function assignedHolder(roots: RootRow[], dir: string, projectId?: string): RootRow | null {
  let best: RootRow | null = null;
  for (const r of roots) {
    if (
      r.kind === "assigned" &&
      (projectId === undefined || r.project_id === projectId) &&
      within(r.root, dir) &&
      (!best || r.root.length > best.root.length)
    )
      best = r;
  }
  return best;
}

/** The prefix of `dir` under the assigned root `holder`. */
const prefixUnder = (holder: RootRow, dir: string): string =>
  joinPrefix(holder.prefix, relPathOf(holder.root, dir));

function gitPlace(
  db: sqlite.DatabaseSync,
  dir: string,
  git: "dir" | "file",
  roots: RootRow[],
): Place {
  // Inside an assigned root: that root's project, whatever the repository.
  const assigned = assignedHolder(roots, dir);
  const main = git === "file" ? mainRepoOf(dir) : null;
  if (main) {
    // The main repository's root: stored, else stored now, under the assigned root holding it, else
    // in the project of the assigned root holding this worktree (with this worktree's prefix, so
    // the repository's other worktrees join the same pages), else in a new project.
    let known = roots.find((r) => pathKey(r.root) === pathKey(main));
    if (!known) {
      const holder = assignedHolder(roots, main);
      known = holder
        ? storeRoot(db, main, "git", holder.project_id, prefixUnder(holder, main))
        : storeRoot(
            db,
            main,
            "git",
            assigned?.project_id,
            assigned ? prefixUnder(assigned, dir) : "",
          );
    }
    if (!assigned || known.project_id === assigned.project_id)
      return placeOf(storeRoot(db, dir, "worktree", known.project_id, known.prefix));
    // An assigned root of another project holding the worktree wins. The repository's worktrees in
    // that project (one the owner assigned included) share the prefix of the first one stored there,
    // so they stay copies of one page.
    const sibling = roots.find(
      (r) =>
        (r.kind === "worktree" || r.kind === "assigned") &&
        r.project_id === assigned.project_id &&
        pathKey(mainRepoOf(r.root) ?? "") === pathKey(main),
    );
    return placeOf(
      storeRoot(
        db,
        dir,
        "worktree",
        assigned.project_id,
        sibling ? sibling.prefix : prefixUnder(assigned, dir),
      ),
    );
  }
  return placeOf(
    storeRoot(db, dir, "git", assigned?.project_id, assigned ? prefixUnder(assigned, dir) : ""),
  );
}

/** Insert the page row for a path in a project; its id. */
function ensurePage(db: sqlite.DatabaseSync, projectId: string, relPath: string): string {
  const id = pageIdOf(projectId, relPath);
  db.prepare(
    "INSERT INTO pages (id, project_id, rel_path) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
  ).run(id, projectId, relPath);
  return id;
}

/**
 * Where the owner moved a page: its project, or null for "No project". Stored by the page's id as the folder rules give it
 * (every copy shares it, and a move never changes it, so notes and history stay attached). No move at all is a missing
 * row, never a null: the folder rules decide then.
 */
export interface PageMove {
  project: string | null;
}

/** The move recorded for a page; null when there is none. */
export function pageMove(db: sqlite.DatabaseSync, page: string): PageMove | null {
  const row = db.prepare("SELECT project_id FROM page_moves WHERE page_id = ?").get(page) as
    | { project_id: string | null }
    | undefined;
  return row ? { project: row.project_id } : null;
}

/** `loc` after the page's move, if it has one. A move to a project that no longer exists is ignored. */
function moved(db: sqlite.DatabaseSync, loc: Located): Located {
  const move = pageMove(db, loc.pageId);
  if (!move) return loc;
  if (move.project === null) return { ...loc, projectId: null, root: null, kind: null };
  return db.prepare("SELECT 1 FROM projects WHERE id = ?").get(move.project)
    ? { ...loc, projectId: move.project }
    : loc;
}

/**
 * Record (or, with null, clear) the move of the page `page`, and file every copy of it again. Copies whose folder is gone
 * are filed too, so all copies move together. The caller has checked that the project exists.
 */
export function setPageMove(db: sqlite.DatabaseSync, page: string, move: PageMove | null): void {
  inTransaction(db, () => {
    if (!move) db.prepare("DELETE FROM page_moves WHERE page_id = ?").run(page);
    else
      db.prepare(
        "INSERT INTO page_moves (page_id, project_id, moved_at) VALUES (?, ?, ?) ON CONFLICT(page_id) DO UPDATE SET project_id = excluded.project_id, moved_at = excluded.moved_at",
      ).run(page, move.project, Date.now());
    if (move)
      db.prepare(
        "UPDATE artifacts SET project_id = ?, root = CASE WHEN ? IS NULL THEN NULL ELSE root END WHERE page_id = ?",
      ).run(move.project, move.project, page);
    else
      for (const a of db.prepare("SELECT id, file FROM artifacts WHERE page_id = ?").all(page))
        placeArtifact(db, String(a.id), String(a.file));
    prune(db);
  });
}

/**
 * A copy's page id changed from `from` to `to` (call before the copy is filed): `to` takes `from`'s move unless it has its own,
 * so a copy the folder rules split off a moved page stays in the project the owner chose. `from` keeps its row while a copy is on it
 * (`placeArtifact` and `prune` drop it with the last). True when a row was added.
 */
export function rekeyMove(db: sqlite.DatabaseSync, from: string | null, to: string): boolean {
  if (!from || from === to) return false;
  return (
    Number(
      db
        .prepare(
          "INSERT OR IGNORE INTO page_moves (page_id, project_id, moved_at) SELECT ?, project_id, moved_at FROM page_moves WHERE page_id = ?",
        )
        .run(to, from).changes,
    ) > 0
  );
}

/** `resolveProject` for a copy that was on page `was`: its page may have changed, and its move follows. */
export function resolveMoved(db: sqlite.DatabaseSync, file: string, was: string | null): Located {
  const loc = resolveProject(db, file);
  return rekeyMove(db, was, loc.pageId) ? resolveProject(db, file) : loc;
}

/** The project, root and page of a file (resolved through canonicalFile), storing what it finds. A moved page is in the project it was moved to. */
export function resolveProject(db: sqlite.DatabaseSync, file: string): Located {
  const abs = canonicalFile(file);
  // One write transaction: two processes seeing a folder for the first time store one root.
  return inTransaction(db, () => {
    const place = resolveDir(db, path.dirname(abs));
    return moved(
      db,
      place
        ? locatedIn(db, place, abs)
        : {
            projectId: null,
            root: null,
            kind: null,
            prefix: "",
            file: abs,
            relPath: abs,
            pageId: pageIdOf("", abs),
          },
    );
  });
}

function locatedIn(db: sqlite.DatabaseSync, place: Place, file: string): Located {
  const relPath = joinPrefix(place.prefix, relPathOf(place.root, file));
  return { ...place, file, relPath, pageId: ensurePage(db, place.projectId, relPath) };
}

/**
 * Set an artifact's project, root and page from its file. A copy whose folder is gone is re-placed only
 * while its own root is stored and holds it (that root's prefix may have changed); otherwise it keeps its
 * place: a guess would make a root of a folder that does not exist, and a root above it, or of another
 * project, never owned it. `project merge` carries such copies by page path.
 */
function placeArtifact(db: sqlite.DatabaseSync, id: string, file: string): void {
  const dir = path.dirname(canonicalFile(file));
  if (!fs.existsSync(dir)) {
    const own = (
      db.prepare("SELECT root FROM artifacts WHERE id = ?").get(id) as
        | { root: string | null }
        | undefined
    )?.root;
    const found = lookup(allRoots(db), dir);
    if (!own || !found || !("row" in found) || pathKey(found.row.root) !== pathKey(own)) return;
  }
  const was = db
    .prepare("SELECT COALESCE(page_id, id) AS page FROM artifacts WHERE id = ?")
    .get(id);
  const loc = resolveMoved(db, file, was ? String(was.page) : null);
  db.prepare("UPDATE artifacts SET project_id = ?, root = ?, page_id = ? WHERE id = ?").run(
    loc.projectId,
    loc.root,
    loc.pageId,
    id,
  );
  // The last copy off a page takes its move along: no stale row for a later page with that id to pick up.
  if (was && String(was.page) !== loc.pageId)
    db.prepare(
      "DELETE FROM page_moves WHERE page_id = ? AND NOT EXISTS (SELECT 1 FROM artifacts WHERE page_id = ?)",
    ).run(String(was.page), String(was.page));
}

/** Drop projects with no root and no artifact, and pages no artifact points at. */
function prune(db: sqlite.DatabaseSync): void {
  db.exec(`DELETE FROM projects WHERE id NOT IN (SELECT project_id FROM project_roots)
             AND id NOT IN (SELECT project_id FROM artifacts WHERE project_id IS NOT NULL)`);
  db.exec(
    "DELETE FROM pages WHERE id NOT IN (SELECT page_id FROM artifacts WHERE page_id IS NOT NULL)",
  );
  db.exec(
    "DELETE FROM page_moves WHERE page_id NOT IN (SELECT page_id FROM artifacts WHERE page_id IS NOT NULL)",
  );
}

/**
 * Migration from 0.10.4: give every artifact without a project one, by its old project path
 * (the nearest folder with a `.git`, else the file's folder), in one transaction. A project path
 * that is gone, and that no stored root or `.git` holds, is stored as a `git` root: the old CLI
 * found it. A path nothing holds, a page outside every root and repository, has no project.
 */
export function backfillProjects(db: sqlite.DatabaseSync): void {
  const rows = db
    .prepare("SELECT id, file, project FROM artifacts WHERE project_id IS NULL AND page_id IS NULL")
    .all() as unknown as { id: string; file: string; project: string }[];
  if (!rows.length) return;
  inTransaction(db, () => {
    const places = new Map<string, Place | null>();
    for (const r of rows) {
      const file = canonicalFile(r.file);
      if (!places.has(r.project)) {
        const project = canonicalFile(r.project);
        places.set(
          r.project,
          fs.existsSync(project) || lookup(allRoots(db), project)
            ? resolveDir(db, project)
            : placeOf(storeRoot(db, project, "git")),
        );
      }
      const place = places.get(r.project);
      const loc =
        place && within(place.root, file) && file !== place.root
          ? locatedIn(db, place, file)
          : resolveProject(db, file);
      db.prepare("UPDATE artifacts SET project_id = ?, root = ?, page_id = ? WHERE id = ?").run(
        loc.projectId,
        loc.root,
        loc.pageId,
        r.id,
      );
      rekeyMove(db, r.id, loc.pageId);
    }
  });
}

/**
 * Migration to schema 8: projects come only from git and `project add`, so the folder roots older builds
 * guessed are dropped, with each project left with no root. Their pages lose the project but keep their
 * notes and history; a page's id now comes from its file's absolute path.
 */
export function dropFolderProjects(db: sqlite.DatabaseSync): void {
  const folders = db
    .prepare("SELECT root, project_id FROM project_roots WHERE kind = 'folder'")
    .all();
  if (!folders.length) return;
  db.exec("DELETE FROM project_roots WHERE kind = 'folder'");
  const gone = new Set(
    folders
      .map((f) => String(f.project_id))
      .filter((id) => !db.prepare("SELECT 1 FROM project_roots WHERE project_id = ?").get(id)),
  );
  const roots = new Set(folders.map((f) => String(f.root)));
  const unfile = db.prepare(
    "UPDATE artifacts SET project_id = NULL, root = NULL, page_id = ? WHERE id = ?",
  );
  for (const a of db.prepare("SELECT id, file, root, project_id, page_id FROM artifacts").all()) {
    if (!roots.has(String(a.root)) && !gone.has(String(a.project_id))) continue;
    const page = pageIdOf("", canonicalFile(String(a.file)));
    unfile.run(page, String(a.id));
    rekeyMove(db, String(a.page_id ?? a.id), page);
  }
  for (const id of gone) db.prepare("DELETE FROM projects WHERE id = ?").run(id);
  prune(db);
}

/**
 * A project by id, name, or any folder a root of it holds (by the rule `resolveDir` stores roots by;
 * a repository not seen yet is in no project unless an assigned root holds it). Throws when a name
 * is ambiguous. `folders: false` matches an id or name only (the server, which has no working
 * directory to resolve against).
 */
export function findProject(
  db: sqlite.DatabaseSync,
  ref: string,
  { folders = true }: { folders?: boolean } = {},
): ProjectRow | null {
  const byId = db.prepare("SELECT * FROM projects WHERE id = ?").get(ref) as unknown as
    | ProjectRow
    | undefined;
  if (byId) return byId;
  const named = db
    .prepare("SELECT * FROM projects WHERE name = ? ORDER BY created_at")
    .all(ref) as unknown as ProjectRow[];
  if (named.length > 1)
    throw new Error(`several projects are named ${ref}: ${namedList(db, named)}; use an id`);
  if (named.length) return named[0];
  if (!folders) return null;
  const roots = allRoots(db);
  const found = lookup(roots, canonicalFile(path.resolve(ref)));
  const id = !found
    ? null
    : "row" in found
      ? found.row.project_id
      : gitProjectOf(roots, found.at, found.git);
  return id
    ? ((db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as unknown as
        | ProjectRow
        | undefined) ?? null)
    : null;
}

/** The project a page under the `.git` at `dir` would join, as `gitPlace` decides, without storing anything; null: a new one. */
function gitProjectOf(roots: RootRow[], dir: string, git: "dir" | "file"): string | null {
  const assigned = assignedHolder(roots, dir);
  if (assigned) return assigned.project_id;
  const main = git === "file" ? mainRepoOf(dir) : null;
  if (!main) return null;
  return (
    roots.find((r) => pathKey(r.root) === pathKey(main))?.project_id ??
    assignedHolder(roots, main)?.project_id ??
    null
  );
}

/**
 * The root (checkout) a folder is in, by the rule `findProject` uses: the stored root that holds it, else the
 * folder holding the nearest `.git` (a checkout not stored yet, which has no pages). The scope of a bare `poll` or `feedback`.
 */
export function findRoot(db: sqlite.DatabaseSync, dir: string): string | null {
  const found = lookup(allRoots(db), canonicalFile(path.resolve(dir)));
  return !found ? null : "row" in found ? found.row.root : found.at;
}

function needProject(db: sqlite.DatabaseSync, ref: string): ProjectRow {
  const p = findProject(db, ref);
  if (!p)
    throw new Error(`no project ${ref} (a project name, id, or a folder inside one of its roots)`);
  return p;
}

/** Projects of one name, each as its id and main root (the rule `listProjects` heads a project with: `MAIN_RANK`, then the first stored), for an error that asks for an id. */
function namedList(db: sqlite.DatabaseSync, named: ProjectRow[]): string {
  const main = db.prepare(
    "SELECT root, kind FROM project_roots WHERE project_id = ? ORDER BY created_at, rowid",
  );
  return named
    .map((p) => {
      const roots = (main.all(p.id) as unknown as { root: string; kind: RootKind }[]).sort(
        (a, b) => MAIN_RANK[a.kind] - MAIN_RANK[b.kind],
      );
      return `${p.id} (${roots[0]?.root ?? "no root"})`;
    })
    .join(", ");
}

/** A project name the owner gives: trimmed, not empty, and not shaped like an id (12 hex), which a lookup reads as an id first. */
function checkName(name: string): string {
  const n = name.trim();
  if (!n) throw new Error("a project name cannot be empty");
  if (/^[0-9a-f]{12}$/.test(n))
    throw new Error(
      `${n} is shaped like a project id, and a lookup reads it as one: pick another name`,
    );
  return n;
}

/** Another project whose roots are clones of the same repository (one origin): the older one, to merge into. */
export interface SameRepository {
  id: string;
  name: string;
  /** `project merge <older> <this>`, with names where they are one word and unambiguous, else ids. */
  merge: string;
}

export interface ProjectListing extends ProjectRow {
  /** Main root first, then the others by `MAIN_RANK` and in the order stored. */
  roots: { root: string; kind: RootKind }[];
  pages: number;
  /** Set on the newer of two projects with the same origin: a hint only, the owner merges them or not. */
  sameAs?: SameRepository;
}

/** Every project with its roots (main root first: by `MAIN_RANK`, then the first stored), how many pages it has, and an older project of the same repository, if any. */
export function listProjects(db: sqlite.DatabaseSync): ProjectListing[] {
  // Store order (rowid breaks a tie within one millisecond); the sort is stable.
  const roots = (
    db
      .prepare("SELECT * FROM project_roots ORDER BY created_at, rowid")
      .all() as unknown as RootRow[]
  ).sort((a, b) => MAIN_RANK[a.kind] - MAIN_RANK[b.kind]);
  const counts = new Map(
    (
      db
        .prepare(
          "SELECT project_id, COUNT(DISTINCT page_id) AS n FROM artifacts GROUP BY project_id",
        )
        .all() as unknown as { project_id: string; n: number }[]
    ).map((r) => [r.project_id, r.n]),
  );
  const projects = db
    .prepare("SELECT * FROM projects ORDER BY name COLLATE NOCASE, created_at")
    .all() as unknown as ProjectRow[];
  // The repositories of each project's roots, by origin; one read per config file (a repository's worktrees share it).
  const originByConfig = new Map<string, string | null>();
  const reposOf = new Map<string, Set<string>>();
  for (const r of roots) {
    const config = repoConfigOf(r.root);
    if (!config) continue;
    if (!originByConfig.has(config)) originByConfig.set(config, originIn(config));
    const url = originByConfig.get(config);
    if (!url) continue;
    let set = reposOf.get(r.project_id);
    if (!set) reposOf.set(r.project_id, (set = new Set()));
    set.add(repoKey(url));
  }
  const nameCount = new Map<string, number>();
  for (const p of projects) nameCount.set(p.name, (nameCount.get(p.name) || 0) + 1);
  const ref = (p: ProjectRow): string =>
    /^[\w.@+-]+$/.test(p.name) &&
    !p.name.startsWith("-") &&
    nameCount.get(p.name) === 1 &&
    !projects.some((o) => o.id === p.name)
      ? p.name
      : p.id;
  const oldestFirst = db
    .prepare("SELECT * FROM projects ORDER BY created_at, rowid")
    .all() as unknown as ProjectRow[];
  const sameAs = (p: ProjectRow): SameRepository | undefined => {
    const mine = reposOf.get(p.id);
    if (!mine) return undefined;
    for (const o of oldestFirst) {
      if (o.id === p.id) return undefined;
      if ([...(reposOf.get(o.id) || [])].some((k) => mine.has(k)))
        return { id: o.id, name: o.name, merge: `project merge ${ref(o)} ${ref(p)}` };
    }
    return undefined;
  };
  return projects.map((p) => {
    const same = sameAs(p);
    return {
      ...p,
      roots: roots
        .filter((r) => r.project_id === p.id)
        .map((r) => ({ root: r.root, kind: r.kind })),
      pages: counts.get(p.id) || 0,
      ...(same ? { sameAs: same } : {}),
    };
  });
}

/** Re-resolve every artifact whose file is inside `root` or that belongs to `projectId`. */
function rekey(db: sqlite.DatabaseSync, root: string | null, projectId: string): void {
  for (const a of db.prepare("SELECT id, file, project_id FROM artifacts").all() as unknown as {
    id: string;
    file: string;
    project_id: string | null;
  }[]) {
    if (a.project_id === projectId || (root && within(root, a.file)))
      placeArtifact(db, a.id, a.file);
  }
}

/**
 * Recompute the page-path prefixes of a project's roots after its roots changed, so a root nested
 * in an assigned root keeps its folder in its pages' paths, and one repository is one prefix:
 *  1. assigned roots, and git roots an assigned root holds, take their path under the nearest
 *     assigned root of the project holding them (shortest first, so a holder settles first);
 *  2. a repository's worktrees share one prefix, and the repository's root takes it, so they stay
 *     copies of one page and two repositories stay apart. The prefix is the repository root's own
 *     when an assigned root holds it; else an assigned worktree's (the owner placed it), else the
 *     first worktree's path under the assigned root holding it; else, nothing holding any of
 *     them, the prefix the worktrees already have (the repository's own when one of them has it),
 *     never a bare path that would put another repository's file on the same page.
 * A git root with no worktree here and no holder has no prefix.
 */
function settlePrefixes(db: sqlite.DatabaseSync, projectId: string): void {
  const roots = allRoots(db)
    .filter((r) => r.project_id === projectId)
    .sort((a, b) => a.root.length - b.root.length);
  const set = db.prepare("UPDATE project_roots SET prefix = ? WHERE root = ?");
  const update = (r: RootRow, prefix: string): void => {
    r.prefix = prefix;
    set.run(prefix, r.root);
  };
  const settled = new Set<RootRow>();
  for (const r of roots) {
    if (r.kind !== "assigned" && r.kind !== "git") continue;
    const holder = assignedHolder(
      roots.filter((h) => h !== r),
      r.root,
    );
    if (holder) update(r, prefixUnder(holder, r.root));
    else if (r.kind === "assigned") update(r, "");
    else continue;
    settled.add(r);
  }
  // The worktrees of each repository (assigned ones included), oldest first.
  const trees = new Map<string, RootRow[]>();
  for (const r of [...roots].sort(
    (a, b) => a.created_at - b.created_at || (a.root < b.root ? -1 : 1),
  )) {
    const main = r.kind === "worktree" || r.kind === "assigned" ? mainRepoOf(r.root) : null;
    if (main) trees.set(pathKey(main), [...(trees.get(pathKey(main)) ?? []), r]);
  }
  // The prefix each repository's worktrees share, fixed before any of them is updated.
  const shared = new Map<string, string>();
  for (const [main, own] of trees) {
    const row = roots.find((m) => pathKey(m.root) === main);
    let prefix: string | undefined =
      row && settled.has(row) ? row.prefix : own.find((w) => w.kind === "assigned")?.prefix;
    for (const w of own) {
      const holder = prefix === undefined ? assignedHolder(roots, w.root) : null;
      if (holder) prefix = prefixUnder(holder, w.root);
    }
    shared.set(
      main,
      prefix ?? (row && own.some((w) => w.prefix === row.prefix) ? row.prefix : own[0].prefix),
    );
  }
  for (const r of roots) {
    if (r.kind === "git" && !settled.has(r)) update(r, shared.get(pathKey(r.root)) ?? "");
    else if (r.kind === "worktree") {
      const main = mainRepoOf(r.root);
      const holder = assignedHolder(roots, r.root);
      if (main) update(r, shared.get(pathKey(main)) ?? r.prefix);
      else if (holder) update(r, prefixUnder(holder, r.root));
    }
  }
}

/** A project `project add` takes roots or pages from: its name, id, how many of its pages and which of its roots move. */
export interface Absorbed {
  project: string;
  id: string;
  pages: number;
  roots: string[];
}

export interface Added {
  /** False: the root would take roots or pages from other projects (`absorbed`) and `yes` was not given, so nothing changed. */
  added: boolean;
  project: ProjectRow;
  root: string;
  absorbed: Absorbed[];
}

/** Thrown inside `addRoot`'s transaction to roll it back: it would absorb other projects and `yes` was not given. */
class Unconfirmed extends Error {
  readonly result: Added;
  constructor(result: Added) {
    super("project add: not confirmed");
    this.result = result;
  }
}

/**
 * `project add <dir> [--name n] [--yes]`: make `dir` an assigned root, of the project named `name`
 * (made if there is none) or else of its own project. The pages under `dir` are re-keyed into it,
 * whatever their project (a page with no project joins it); any other root of another
 * project above or below `dir` is an error naming it.
 * When that takes roots or pages from other projects, nothing changes without `yes`: the result lists them.
 * A file system root, the temp folder, the home folder and any folder holding it are refused.
 */
export function addRoot(
  db: sqlite.DatabaseSync,
  dir: string,
  name?: string,
  { yes = false }: { yes?: boolean } = {},
): Added {
  const root = canonicalFile(dir);
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory())
    throw new Error(`not a folder: ${root}`);
  if (broad(root) || within(root, canonicalFile(os.homedir()))) {
    throw new Error(
      `${root} cannot be a root: it is a file system root, the temp folder, or holds the home folder, so every project below it would join this one; add the folder that holds the pages`,
    );
  }
  const wanted = name === undefined ? undefined : checkName(name);
  try {
    return inTransaction(db, () => {
      const roots = allRoots(db);
      const before = db
        .prepare("SELECT id, project_id, page_id FROM artifacts")
        .all() as unknown as { id: string; project_id: string | null; page_id: string | null }[];
      const names = new Map(
        (
          db.prepare("SELECT id, name FROM projects").all() as unknown as {
            id: string;
            name: string;
          }[]
        ).map((p) => [p.id, p.name]),
      );
      const existing = roots.find((r) => pathKey(r.root) === pathKey(root));
      let projectId: string;
      if (wanted !== undefined) {
        const named = db
          .prepare("SELECT * FROM projects WHERE name = ? ORDER BY created_at")
          .all(wanted) as unknown as ProjectRow[];
        if (named.length > 1)
          throw new Error(
            `several projects are named ${wanted}: ${namedList(db, named)}; rename one first`,
          );
        projectId = named.length ? named[0].id : createProject(db, wanted);
      } else
        projectId = existing ? existing.project_id : createProject(db, newProjectName(db, root));
      for (const r of roots) {
        if (pathKey(r.root) === pathKey(root)) continue;
        if (r.project_id === projectId) continue;
        const projectName = names.get(r.project_id) || r.project_id;
        if (within(r.root, root))
          throw new Error(`${root} is inside ${r.root}, a root of project ${projectName}`);
        if (within(root, r.root))
          throw new Error(
            `${r.root}, a root of project ${projectName}, is inside ${root}; \`project merge\` joins the two projects`,
          );
      }
      db.prepare(
        "INSERT INTO project_roots (root, project_id, kind, created_at) VALUES (?, ?, 'assigned', ?) ON CONFLICT(root) DO UPDATE SET project_id = excluded.project_id, kind = 'assigned'",
      ).run(existing ? existing.root : root, projectId, Date.now());
      settlePrefixes(db, projectId);
      rekey(db, root, projectId);
      // The folder changed projects: the pages listed under the old one by their chat are looked up again.
      if (existing && existing.project_id !== projectId) {
        const filed = db
          .prepare("SELECT id FROM artifacts WHERE chat_project_id = ?")
          .all(existing.project_id);
        db.prepare("UPDATE artifacts SET chat_project_id = NULL WHERE chat_project_id = ?").run(
          existing.project_id,
        );
        // One whose chat folder is gone finds nothing, or another chat's project: it stays, unless the old project has no folder left.
        const stays = allRoots(db).some((r) => r.project_id === existing.project_id)
          ? existing.project_id
          : projectId;
        for (const { id } of filed) {
          fileByChat(db, String(id));
          db.prepare(
            "UPDATE artifacts SET chat_project_id = ? WHERE id = ? AND COALESCE(chat_project_id, '') NOT IN (?, ?)",
          ).run(stays, id, existing.project_id, projectId);
        }
      }
      prune(db);
      const result: Added = {
        added: true,
        project: db
          .prepare("SELECT * FROM projects WHERE id = ?")
          .get(projectId) as unknown as ProjectRow,
        root: existing ? existing.root : root,
        absorbed: absorbedInto(db, projectId, names, roots, before),
      };
      if (result.absorbed.length && !yes) throw new Unconfirmed({ ...result, added: false });
      return result;
    });
  } catch (err) {
    if (err instanceof Unconfirmed) return err.result;
    throw err;
  }
}

/** The other projects whose roots or pages (by the artifacts `before`) are now in `projectId`, or whose roots are gone. */
function absorbedInto(
  db: sqlite.DatabaseSync,
  projectId: string,
  names: Map<string, string>,
  rootsBefore: RootRow[],
  before: { id: string; project_id: string | null; page_id: string | null }[],
): Absorbed[] {
  const rootsNow = new Map(allRoots(db).map((r) => [r.root, r.project_id]));
  const nowIn = new Set(
    (
      db.prepare("SELECT id FROM artifacts WHERE project_id = ?").all(projectId) as unknown as {
        id: string;
      }[]
    ).map((a) => a.id),
  );
  const from = new Map<string, { pages: Set<string>; roots: string[] }>();
  const entry = (id: string): { pages: Set<string>; roots: string[] } => {
    let e = from.get(id);
    if (!e) from.set(id, (e = { pages: new Set(), roots: [] }));
    return e;
  };
  for (const a of before)
    if (a.project_id && a.project_id !== projectId && nowIn.has(a.id))
      entry(a.project_id).pages.add(a.page_id ?? a.id);
  for (const r of rootsBefore)
    if (r.project_id !== projectId && rootsNow.get(r.root) !== r.project_id)
      entry(r.project_id).roots.push(r.root);
  return [...from].map(([id, e]) => ({
    project: names.get(id) ?? id,
    id,
    pages: e.pages.size,
    roots: e.roots.sort(),
  }));
}

/** `project merge <a> <b>`: b's roots and pages move to a, and b is gone. A copy whose folder is gone, which nothing re-keys, moves to a's page of the same path. */
export function mergeProjects(db: sqlite.DatabaseSync, a: string, b: string): ProjectRow {
  return inTransaction(db, () => {
    const into = needProject(db, a);
    const from = needProject(db, b);
    if (into.id === from.id) throw new Error(`${a} and ${b} are the same project`);
    db.prepare("UPDATE project_roots SET project_id = ? WHERE project_id = ?").run(
      into.id,
      from.id,
    );
    // Pages moved into the merged project are now in the one that stays.
    db.prepare("UPDATE page_moves SET project_id = ? WHERE project_id = ?").run(into.id, from.id);
    db.prepare("UPDATE artifacts SET chat_project_id = ? WHERE chat_project_id = ?").run(
      into.id,
      from.id,
    );
    settlePrefixes(db, into.id);
    rekey(db, null, into.id);
    for (const r of db
      .prepare("SELECT id, file FROM artifacts WHERE project_id = ?")
      .all(from.id) as unknown as { id: string; file: string }[])
      placeArtifact(db, r.id, r.file);
    const kept = db
      .prepare(
        "SELECT a.id, a.page_id, p.rel_path FROM artifacts a JOIN pages p ON p.id = a.page_id WHERE a.project_id = ?",
      )
      .all(from.id) as unknown as { id: string; page_id: string; rel_path: string }[];
    for (const r of kept) {
      const page = ensurePage(db, into.id, r.rel_path);
      db.prepare("UPDATE artifacts SET project_id = ?, page_id = ? WHERE id = ?").run(
        into.id,
        page,
        r.id,
      );
      rekeyMove(db, r.page_id, page);
    }
    db.prepare("DELETE FROM projects WHERE id = ?").run(from.id);
    prune(db);
    return into;
  });
}

/**
 * Make a project with no folder, which holds the pages moved to it. A name another one has, in any case, is refused: pages
 * filed there would open to the people let into it. `id`: that of a project that went with its last page, for Undo, so
 * those let into it are let in again; it takes the name it had, which only the very same name stops.
 */
export function newProject(db: sqlite.DatabaseSync, name: string, id?: string): string {
  const wanted = checkName(name);
  if (!id && wanted.length > 80) throw new Error("a project name has at most 80 characters");
  const same = id ? "name = ?" : "name = ? COLLATE NOCASE";
  if (db.prepare(`SELECT 1 FROM projects WHERE ${same}`).get(wanted))
    throw new Error(
      `There is a project named ${wanted} already. Choose it in the menu, or use another name.`,
    );
  return createProject(db, wanted, id);
}

/** `project rename <p> <name>`: refused when another project has that name, as names must stay unambiguous to find a project by, and for an empty name or one shaped like an id. */
export function renameProject(db: sqlite.DatabaseSync, ref: string, name: string): ProjectRow {
  const wanted = checkName(name);
  return inTransaction(db, () => {
    const p = needProject(db, ref);
    const taken = db
      .prepare("SELECT id FROM projects WHERE name = ? AND id != ?")
      .get(wanted, p.id) as { id: string } | undefined;
    if (taken)
      throw new Error(
        `a project is already named ${wanted} (${taken.id}); \`project merge\` joins two projects`,
      );
    db.prepare("UPDATE projects SET name = ? WHERE id = ?").run(wanted, p.id);
    return { ...p, name: wanted };
  });
}

/** Where the pages of a forgotten root are now: a project, the root holding them, how many pages. */
export interface Went {
  project: string;
  id: string;
  root: string;
  pages: number;
}

export interface Forgotten {
  /** forgotten; found again: the re-key made it a root again at once (a `.git` there); dropped: `--drop` on a root whose folder is gone. */
  status: "forgotten" | "found again" | "dropped";
  root: string;
  project: string;
  id: string;
  /** The root's project and kind, when it is a root again. */
  again: { project: string; id: string; kind: RootKind } | null;
  went: Went[];
  /** Pages that lost their project: nothing else holds them. */
  unfiled: number;
  /** Files of the copies `--drop` archived. */
  archived: string[];
}

/**
 * `project forget-root <dir> [--drop]`: drop a root; the project's other roots get their prefixes again,
 * and its pages, and those under the root, are resolved again (a `.git`, else no project). A root whose
 * folder is gone and holds pages needs `drop`: its copies are archived (their notes are kept) and stay
 * in their project and page, left out of the re-key, instead of being left with a root that does not
 * exist. `drop` on a root that is there is refused.
 */
export function forgetRoot(
  db: sqlite.DatabaseSync,
  dir: string,
  { drop = false }: { drop?: boolean } = {},
): Forgotten {
  const want = canonicalFile(dir);
  return inTransaction(db, () => {
    const row = allRoots(db).find((r) => pathKey(r.root) === pathKey(want));
    if (!row) throw new Error(`not a project root: ${want} (\`project list\` shows them)`);
    const nameOf = (id: string): string =>
      (db.prepare("SELECT name FROM projects WHERE id = ?").get(id) as { name: string } | undefined)
        ?.name || id;
    const name = nameOf(row.project_id);
    const under = db
      .prepare("SELECT id FROM artifacts WHERE root = ?")
      .all(row.root) as unknown as { id: string }[];
    const gone = !fs.existsSync(row.root);
    if (gone && under.length && !drop) {
      throw new Error(
        `${row.root} is gone: its ${under.length} page copies would be left in a project with no folder. --drop forgets it and archives them (their notes are kept)`,
      );
    }
    if (drop && !gone)
      throw new Error(
        `${row.root} is still there: --drop is only for a root whose folder is gone (without it, its pages are filed again)`,
      );
    const archived: string[] = [];
    if (drop) {
      const at = Date.now();
      const archive = db.prepare(
        "UPDATE artifacts SET archived_at = ? WHERE id = ? AND archived_at IS NULL RETURNING file",
      );
      for (const a of under) {
        const done = archive.get(at, a.id) as { file: string } | undefined;
        if (done) archived.push(done.file);
      }
    }
    db.prepare("DELETE FROM project_roots WHERE root = ?").run(row.root);
    settlePrefixes(db, row.project_id);
    // Dropped copies stay where they are: their root is gone, so `placeArtifact` leaves them.
    rekey(db, row.root, row.project_id);
    prune(db);
    const back = allRoots(db).find((r) => pathKey(r.root) === pathKey(row.root));
    const went = new Map<
      string,
      { project: string; id: string; root: string; pages: Set<string> }
    >();
    const unfiled = new Set<string>();
    if (!drop) {
      const where = db.prepare("SELECT project_id, root, page_id FROM artifacts WHERE id = ?");
      for (const a of under) {
        const now = where.get(a.id) as
          | { project_id: string | null; root: string | null; page_id: string }
          | undefined;
        if (!now) continue;
        if (now.project_id === null || now.root === null) {
          unfiled.add(now.page_id);
          continue;
        }
        const key = `${now.project_id}\0${now.root}`;
        let w = went.get(key);
        if (!w)
          went.set(
            key,
            (w = {
              project: nameOf(now.project_id),
              id: now.project_id,
              root: now.root,
              pages: new Set(),
            }),
          );
        w.pages.add(now.page_id);
      }
    }
    return {
      status: drop ? "dropped" : back ? "found again" : "forgotten",
      root: row.root,
      project: name,
      id: row.project_id,
      again: back
        ? { project: nameOf(back.project_id), id: back.project_id, kind: back.kind }
        : null,
      went: [...went.values()].map((w) => ({ ...w, pages: w.pages.size })),
      unfiled: unfiled.size,
      archived,
    };
  });
}
