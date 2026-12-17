// What the hub's status line shows for each pull request a card names, one row per PR URL in hub.db. Kept apart from
// `cards`, so a new reading never makes a card new or refuses an answer the owner is writing. No import of cards.ts,
// which imports this for its schema.
import type * as sqlite from "node:sqlite";
import type { PrFacts } from "../shared/hub-api.ts";

export const CARD_PRS_SCHEMA = `
CREATE TABLE IF NOT EXISTS card_prs (
  url TEXT PRIMARY KEY,
  facts TEXT NOT NULL
);
`;

/** Keep a PR's facts, `url` in prUrl's spelling. Written only when they change, so the hub's pulse stays still. */
export function writePrFacts(db: sqlite.DatabaseSync, url: string, facts: PrFacts): void {
  db.prepare(
    "INSERT INTO card_prs (url, facts) VALUES (?, ?) ON CONFLICT(url) DO UPDATE SET facts = excluded.facts WHERE facts <> excluded.facts",
  ).run(url, JSON.stringify(facts));
}

/** Forget a PR's facts: a reading that failed leaves no stale "passed" behind. */
export function dropPrFacts(db: sqlite.DatabaseSync, url: string): void {
  db.prepare("DELETE FROM card_prs WHERE url = ?").run(url);
}

export function prFacts(db: sqlite.DatabaseSync): Map<string, PrFacts> {
  const rows = db.prepare("SELECT url, facts FROM card_prs").all() as {
    url: string;
    facts: string;
  }[];
  return new Map(rows.map((r) => [r.url, JSON.parse(r.facts) as PrFacts]));
}
