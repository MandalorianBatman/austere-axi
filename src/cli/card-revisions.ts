// Every version of a card, kept when it is posted again (`card_revisions`; a source's own rewrites are not versions), so the hub can say
// what changed and outline what the owner has not seen. Written only on a write path, never when the hub reads.
import type * as sqlite from "node:sqlite";
import { changedStatementIds, statementMap } from "../shared/statements.ts";
import type { CardRevision } from "../shared/hub-api.ts";

export const CARD_REVISIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS card_revisions (
  card_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  at INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  actions TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  changed TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (card_id, rev)
);
`;

/** A statement that asks the owner to choose, so a change to it is a change to the choices, not the text. */
const CHOICE =
  /\b(RadioGroup|RadioItem|CheckBoxGroup|CheckBoxItem|Select|SelectItem|OptionCards|OptionCard|Chips|ChipItem|TradeoffChart)\s*\(/;

/** "the text and the choices": what differs between two versions, in the words a thread line uses. */
export function describeChange(
  prev: { title: string; body: string; actions: string },
  next: { title: string; body: string; actions: string },
  changed: string[],
): string {
  const map = statementMap(next.body);
  // The right of the `=`: a statement's own name never counts.
  const isChoice = (id: string): boolean =>
    CHOICE.test((map.get(id)?.text ?? "").replace(/^[^=]*=/, ""));
  const parts: string[] = [];
  if (prev.title !== next.title) parts.push("title");
  if (changed.some((id) => !isChoice(id))) parts.push("text");
  if (changed.some(isChoice) || prev.actions !== next.actions) parts.push("choices");
  if (!parts.length) return "Changed the card";
  const list = parts.map((p) => (p === "title" ? "the title" : `the ${p}`));
  return `Changed ${list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}` : list[0]}`;
}

interface Row {
  rev: number;
  title: string;
  body: string;
  actions: string;
}

/**
 * Keep the card's present version as a revision when it differs from the newest kept. Call it after a write, and
 * before one for a card made before revisions were kept, so its earlier version is not lost. Inside a transaction.
 */
export function keepRevision(
  db: sqlite.DatabaseSync,
  cardId: string,
  v: { title: string; body: string; actions: string },
  at: number,
): void {
  const last = db
    .prepare(
      "SELECT rev, title, body, actions FROM card_revisions WHERE card_id = ? ORDER BY rev DESC LIMIT 1",
    )
    .get(cardId) as Row | undefined;
  if (last && last.title === v.title && last.body === v.body && last.actions === v.actions) return;
  const changed = last ? changedStatementIds(last.body, v.body).slice(0, 100) : [];
  const summary = last ? describeChange(last, v, changed) : "";
  db.prepare(
    "INSERT INTO card_revisions (card_id, rev, at, title, body, actions, summary, changed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    cardId,
    (last?.rev ?? 0) + 1,
    at,
    v.title,
    v.body,
    v.actions,
    summary,
    JSON.stringify(changed),
  );
}

/** Every revision after the first, oldest first: the thread's "Changed the text" lines. */
export function revisionLines(
  db: sqlite.DatabaseSync,
  ids?: string[],
): Map<string, CardRevision[]> {
  const rows = db
    .prepare(
      `SELECT card_id, rev, at, summary, changed FROM card_revisions WHERE rev > 1${ids ? ` AND card_id IN (${ids.map(() => "?").join(", ")})` : ""} ORDER BY card_id, rev`,
    )
    .all(...(ids ?? [])) as {
    card_id: string;
    rev: number;
    at: number;
    summary: string;
    changed: string;
  }[];
  const out = new Map<string, CardRevision[]>();
  for (const r of rows) {
    let changed: string[] = [];
    try {
      const v: unknown = JSON.parse(r.changed);
      if (Array.isArray(v)) changed = v.filter((x): x is string => typeof x === "string");
    } catch {
      // a hand-edited row
    }
    const list = out.get(r.card_id) ?? [];
    list.push({ rev: r.rev, at: r.at, summary: r.summary, changed });
    out.set(r.card_id, list);
  }
  return out;
}

/**
 * The statements that differ from the version the owner last saw: the newest revision made at or before `seenAt`,
 * against the card's body now. None for a card never seen, one whose newest version they have seen, or one that is
 * no longer its newest post (the ledger cleared the post, so the card is the plain one: all of it would count).
 */
export function changedSince(
  db: sqlite.DatabaseSync,
  cardId: string,
  seenAt: number | null,
  now: { title: string; body: string; actions: string },
): string[] {
  if (seenAt == null) return [];
  const newest = db
    .prepare(
      "SELECT title, body, actions FROM card_revisions WHERE card_id = ? ORDER BY rev DESC LIMIT 1",
    )
    .get(cardId) as { title: string; body: string; actions: string } | undefined;
  if (
    !newest ||
    newest.title !== now.title ||
    newest.body !== now.body ||
    newest.actions !== now.actions
  )
    return [];
  const seen = db
    .prepare(
      "SELECT body FROM card_revisions WHERE card_id = ? AND at <= ? ORDER BY rev DESC LIMIT 1",
    )
    .get(cardId, seenAt) as { body: string } | undefined;
  return seen ? changedStatementIds(seen.body, now.body).slice(0, 100) : [];
}
