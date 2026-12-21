// The reads of `GET /hub/api/activity` and `/hub/api/crew` (no screen shows them now), which write nothing: the newest lines of each firstmate home's ledger with the
// cards' threads (`readActivity`), and each live crewmate's facts (`readCrew`, from fleet.ts's table). A Claude Code
// crewmate's own session (crew-live.ts) says what it is doing now.
import fs from "node:fs";
import path from "node:path";
import type * as sqlite from "node:sqlite";
import type {
  ActivityKind,
  ActivityLine,
  ActivityResponse,
  CrewMember,
  CrewNow,
  CrewResponse,
} from "../shared/hub-api.ts";
import { CHAT_REF, readyOf } from "./card-thread.ts";
import { prUrl } from "./cards.ts";
import { crewLive, type CrewLive } from "./crew-live.ts";
import { mateState } from "./firstmate-inbox.ts";
import { ledgerFile, listSources, readLedger, recordKey, type LedgerRecord } from "./firstmate.ts";
import { projectName, type FleetRow } from "./fleet.ts";
import { currentSession, readPrimary } from "./primary-read.ts";

export const ACTIVITY_LINES = 200;
/** The end of each ledger the feed reads: far more than 200 records. */
const TAIL_BYTES = 256 * 1024;

/** Claude Code is the harness that leaves a session file of its own; the others keep their report line. */
const isClaude = (harness: string | null): boolean => !!harness && harness.startsWith("claude");

/** The worktrees of the live crewmates that keep a session file of their own. */
function crewWorktrees(db: sqlite.DatabaseSync): string[] {
  const rows = db.prepare("SELECT harness, worktree FROM fleet_tasks WHERE live = 1").all() as {
    harness: string | null;
    worktree: string | null;
  }[];
  return rows.filter((r) => r.worktree && isClaude(r.harness)).map((r) => r.worktree as string);
}

/** Compare for equality only: the size of a home's ledger, "-" without one. */
export function ledgerStamp(home: string): string {
  try {
    return String(fs.statSync(ledgerFile(home)).size);
  } catch {
    return "-";
  }
}

/**
 * What moves when the crew changes: the ledgers' sizes and the crewmates' session files'. The panels read again when
 * either grows, so a crewmate's own line keeps up with its work.
 */
export function fleetStamp(db: sqlite.DatabaseSync, homes: string[]): string {
  const ledgers = homes.map(ledgerStamp);
  const sessions = crewWorktrees(db).map((worktree) => {
    const s = currentSession(worktree);
    return s ? `${path.basename(s.file)}:${s.size}` : "-";
  });
  return [...ledgers, ...sessions].join(",");
}

interface CardRef {
  id: string;
  task: string | null;
  home: string;
  project: string | null;
}

/** firstmate's cards, by id and by (home, task). */
function cardRefs(db: sqlite.DatabaseSync): {
  byId: Map<string, CardRef>;
  byTask: Map<string, CardRef>;
} {
  const rows = db
    .prepare(
      "SELECT id, task_key AS task, source_ref AS home, project FROM cards WHERE source = 'firstmate'",
    )
    .all() as unknown as CardRef[];
  return {
    byId: new Map(rows.map((c) => [c.id, c])),
    byTask: new Map(rows.map((c) => [taskId(c.home, c.task ?? ""), c])),
  };
}

const taskId = (home: string, task: string): string => `${home}\0${task}`;

const firstLine = (s: string | null | undefined): string =>
  (s ?? "").trim().split("\n")[0].slice(0, 500);

/** `#7` for a pull request's link, else the link itself. */
function prName(url: string): string {
  const n = /\/pull\/(\d+)/.exec(url);
  return n ? `#${n[1]}` : url;
}

/** What a ledger record says, in the panel's words; null for a record that makes no line. */
function said(r: LedgerRecord): { kind: ActivityKind; text: string } | null {
  switch (r.event) {
    case "task.dispatched": {
      const agent = [r.harness, r.model].filter(Boolean).join(" ");
      return {
        kind: "started",
        text: ["Started", agent, projectName(r.project)].filter(Boolean).join(" · "),
      };
    }
    case "task.status": {
      const state = r.state ?? "";
      const words = firstLine(r.text);
      const lead = (kind: ActivityKind, word: string) => ({
        kind,
        text: words ? `${word}: ${words}` : word,
      });
      if (state === "needs-decision") return lead("asks", "asks");
      if (state === "blocked" || state === "failed" || state === "done") return lead(state, state);
      return { kind: "report", text: words || state || "reported" };
    }
    case "task.pr_ready":
      return { kind: "pr_ready", text: r.pr ? `PR ready: ${prName(r.pr)}` : "PR ready" };
    case "task.merged":
      return {
        kind: "merged",
        text: r.via === "local" ? "Landed locally" : r.pr ? `Merged ${prName(r.pr)}` : "Merged",
      };
    case "task.cleaned_up":
      return { kind: "cleaned_up", text: "Cleaned up" };
    default:
      return null;
  }
}

interface MessageRow {
  id: number;
  ref: string;
  home: string;
  who: string;
  text: string;
  at: number;
  taken_at: number | null;
  /** `crewmate`: the answer went straight to the crewmate that wrote the card. */
  recipient: string | null;
  /** When the Mothership first replied to this note. */
  replied_at: number | null;
}

const rank = (l: ActivityLine): number => (l.kind === "reply" ? 1 : 0);

/** The thread's lines: what you sent, when the Mothership took it, and who replied. */
function messageLines(m: MessageRow, card: CardRef | undefined): ActivityLine[] {
  const chat = m.ref === CHAT_REF;
  const base = {
    task: card?.task ?? null,
    project: card?.project ?? null,
    card: card?.id ?? null,
  };
  const words = firstLine(m.text);
  if (m.who !== "you")
    return [
      {
        ...base,
        id: `m${m.id}`,
        at: m.at,
        kind: "reply",
        text: `${m.who === "crewmate" ? "Crewmate" : m.who === "terminal" ? "Terminal" : "Mothership"}: ${words}`,
      },
    ];
  const out: ActivityLine[] = [
    {
      ...base,
      id: `m${m.id}`,
      at: m.at,
      kind: "answer",
      text: `${chat ? "You" : "You answered"}: ${words}`,
    },
  ];
  if (m.taken_at != null)
    out.push({
      ...base,
      id: `t${m.id}`,
      // A reply proves the note was read, and the pass may have noticed the taking after it.
      at: Math.min(m.taken_at, m.replied_at ?? m.taken_at),
      kind: "taken",
      text: `The ${m.recipient === "crewmate" ? "crewmate" : "Mothership"} took your ${chat ? "message" : "answer"}`,
    });
  return out;
}

export function readActivity(db: sqlite.DatabaseSync): ActivityResponse {
  const cards = cardRefs(db);
  const lines: ActivityLine[] = [];
  const homes = listSources(db).map((s) => s.home);
  homes.forEach((home, n) => {
    const file = ledgerFile(home);
    let size: number;
    try {
      size = fs.statSync(file).size;
    } catch {
      return;
    }
    // Starting inside a line costs only that line: it does not parse.
    const { records } = readLedger(file, Math.max(0, size - TAIL_BYTES));
    const projects = new Map(
      (
        db.prepare("SELECT task, project FROM fleet_tasks WHERE home = ?").all(home) as {
          task: string;
          project: string | null;
        }[]
      ).map((t) => [t.task, t.project]),
    );
    // As the cards do: a record that repeats its task's last one is the same record delivered again.
    const last = new Map<string, string>();
    const ids = new Map<string, number>();
    for (const r of records) {
      if (typeof r.task !== "string" || !r.task) continue;
      const line = said(r);
      if (!line) continue;
      const key = recordKey(r);
      if (last.get(r.task) === key) continue;
      last.set(r.task, key);
      const card = cards.byTask.get(taskId(home, r.task));
      // The same line may come back later: the second of one second is told apart.
      const id = `l${n}-${r.ts}-${key.slice(0, 12)}`;
      const nth = ids.get(id) ?? 0;
      ids.set(id, nth + 1);
      lines.push({
        ...line,
        id: `${id}-${nth}`,
        at: (typeof r.ts === "number" ? r.ts : 0) * 1000,
        task: r.task,
        project: card?.project ?? projects.get(r.task) ?? null,
        card: card?.id ?? null,
      });
    }
  });
  const listed = new Set(homes);
  const messages = db
    .prepare(
      `SELECT id, ref, home, who, text, at, taken_at, recipient,
         (SELECT MIN(r.at) FROM card_messages r WHERE r.home = m.home AND r.note_id = m.note_id AND r.who = 'firstmate') AS replied_at
       FROM card_messages m ORDER BY MAX(at, COALESCE(taken_at, 0)) DESC LIMIT ?`,
    )
    .all(ACTIVITY_LINES) as unknown as MessageRow[];
  for (const m of messages)
    if (listed.has(m.home)) lines.push(...messageLines(m, cards.byId.get(m.ref)));
  // A stable sort: ledger lines of one second stay in the order they were written. firstmate stamps a reply to the
  // second, so one taken and answered within it still reads in that order.
  return {
    lines: lines.sort((a, b) => a.at - b.at || rank(a) - rank(b)).slice(-ACTIVITY_LINES),
  };
}

/** What a GitHub or no-mistakes card says of its pull request's checks (their titles and kinds: github.ts, nomistakes.ts). */
function checksOf(c: {
  source: string;
  kind: string;
  title: string;
  state: string;
}): NonNullable<CrewMember["pr"]>["checks"] {
  if (c.title.startsWith("Merged: ")) return "merged";
  if (c.title.startsWith("Closed: ")) return "closed";
  if (c.title.startsWith("Conflicts: ")) return "conflicts";
  if (c.kind === "merge") return "passing";
  if (c.source === "github") {
    if (c.kind === "attention") return "failing";
    if (c.title.startsWith("Waiting on GitHub: ")) return "passing";
    return c.title.startsWith("Checks running: ") ? "running" : null;
  }
  if (c.title.startsWith("Passed: ")) return "passing";
  // A run that waits at a gate, or stopped watching CI, says nothing of the checks.
  if (c.kind === "attention") return c.title.endsWith(" failed") ? "failing" : null;
  return c.state === "working" ? "running" : null;
}

/** The checks of each pull request a source reads, by its URL; GitHub's word is the live one. */
export function prChecks(
  db: sqlite.DatabaseSync,
): Map<string, NonNullable<CrewMember["pr"]>["checks"]> {
  const rows = db
    .prepare(
      "SELECT source, kind, title, state, url FROM cards WHERE source IN ('github', 'no-mistakes') AND url IS NOT NULL ORDER BY source = 'github', updated_at",
    )
    .all() as { source: string; kind: string; title: string; state: string; url: string }[];
  const out = new Map<string, NonNullable<CrewMember["pr"]>["checks"]>();
  for (const c of rows) {
    const url = prUrl(c.url);
    if (url) out.set(url, checksOf(c));
  }
  return out;
}

/**
 * A crewmate's own session, when its harness keeps one and its worktree is recorded: what it is doing now.
 */
function liveOf(t: FleetRow, now: number): CrewLive | null {
  if (!t.worktree || !isClaude(t.harness)) return null;
  return crewLive(t.worktree, now);
}

/**
 * What it is doing now: its newest tool call, or its last report when that one is newer. A crewmate in another
 * harness, or one with no session yet, keeps its report line.
 */
function nowLine(t: FleetRow, live: CrewLive | null): CrewNow | null {
  const report =
    t.report && t.report_at != null ? { text: t.report, at: t.report_at, live: false } : null;
  const tool = live?.tool ? { text: live.tool.line, at: live.tool.at, live: true } : null;
  if (tool && (!report || tool.at >= report.at)) return tool;
  return report;
}

/**
 * The state a live reading gives: a running turn reads working and a finished one idle, in place of the snapshot's
 * plain working. firstmate's own states (parked, blocked, failed, done) stay: a session cannot know them.
 */
function liveState(snapshot: string | null, live: CrewLive | null): string | null {
  if (!live) return snapshot;
  if (snapshot && snapshot !== "working") return snapshot;
  return live.running ? "working" : "idle";
}

function crewMember(
  t: FleetRow,
  card: CardRef | undefined,
  checks: Map<string, NonNullable<CrewMember["pr"]>["checks"]>,
  live: CrewLive | null,
): CrewMember {
  const gone = t.endpoint === "absent" || t.endpoint === "dead";
  // firstmate's words for its own reading of the terminal ("harness busy (...)") say nothing to the owner, and a
  // state read from the status log repeats the report.
  const detail =
    t.detail && !/^harness (busy|state unavailable)/.test(t.detail) && t.detail !== t.report
      ? t.detail
      : null;
  return {
    home: t.home,
    task: t.task,
    card: card?.id ?? null,
    title: t.title,
    project: card?.project ?? t.project,
    harness: t.harness,
    // The model the crewmate's own session names, in place of the one the ledger asked for.
    model: live?.model ?? t.model,
    state: gone ? "gone" : liveState(t.state, live),
    detail: gone ? null : detail,
    now: nowLine(t, live),
    report: t.report_at == null ? null : { state: t.report_state, text: t.report, at: t.report_at },
    pr: t.pr_url ? { url: t.pr_url, checks: checks.get(prUrl(t.pr_url) ?? "") ?? null } : null,
    since: t.dispatched_at,
  };
}

export function readCrew(db: sqlite.DatabaseSync, now = Date.now()): CrewResponse {
  const home = listSources(db)[0]?.home;
  if (!home) return { mate: "unknown", working: null, crew: [] };
  const cards = cardRefs(db);
  const checks = prChecks(db);
  const rows = db
    .prepare(
      "SELECT fleet_tasks.* FROM fleet_tasks JOIN card_sources s ON s.home = fleet_tasks.home AND s.kind = 'firstmate' WHERE live = 1 ORDER BY s.added_at, dispatched_at, task",
    )
    .all() as unknown as FleetRow[];
  const ready = readyOf(db, home);
  return {
    mate: mateState(ready),
    // A free session lock means nobody is working (a Mothership with no session running).
    working: ready?.lock.state === "free" ? null : readPrimary(home, now).working,
    crew: rows.map((t) =>
      crewMember(t, cards.byTask.get(taskId(t.home, t.task)), checks, liveOf(t, now)),
    ),
  };
}
