// When a hosted page expires, as a list's cell says it: the cloud hub's rows (cloud-views.tsx) and the local hub's
// rows for pages on austere cloud (cloud-group.tsx).
import type { ReactElement } from "react";
import { cn } from "cn";
import { plural } from "./format.ts";

const DAY = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "23 Dec 2026", in the viewer's time zone. */
export function dateOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** The viewer's midnight that starts the day of `ms`. */
const dayStart = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0);

/**
 * When a page expires, short, by the viewer's calendar: "today", "tomorrow", "in 2 days"; `soon` from 3 days out
 * (amber, and the days say it too). Rounded, as a day with a clock change is 23 or 25 hours.
 */
export function expiryText(ms: number, now = Date.now()): { text: string; soon: boolean } {
  const days = Math.round((dayStart(ms) - dayStart(now)) / DAY);
  if (days <= 0) return { text: "today", soon: true };
  if (days === 1) return { text: "tomorrow", soon: true };
  return { text: `in ${plural(days, "day")}`, soon: days <= 3 };
}

/** The date the service gives a page that does not expire (a public one): the year 9999, which is no count of days. */
export const NEVER = Date.UTC(9999, 0, 1);

/** A row's expiry in words: the Expires cell's title, and the foot of the row's ⋯ menu. */
export const expiryNote = (ms: number): string =>
  ms >= NEVER ? "Does not expire" : `Expires ${dateOf(ms)}`;

/**
 * The Expires cell, where the hub's rows have Updated: the date on hover, and in the row's ⋯ menu. `spelled`: the cell
 * says what it is ("Expires in 2 days", "Does not expire"), where no column header says it.
 */
export function Expiry({ ms, spelled = false }: { ms: number; spelled?: boolean }): ReactElement {
  if (ms >= NEVER)
    return (
      <span className="when c-exp" title={expiryNote(ms)}>
        {spelled ? (
          "Does not expire"
        ) : (
          <>
            <span className="sr-only">Does not expire</span>
            <span aria-hidden="true">never</span>
          </>
        )}
      </span>
    );
  const { text, soon } = expiryText(ms);
  return (
    <time
      className={cn("when c-exp", soon && "soon")}
      dateTime={new Date(ms).toISOString()}
      title={expiryNote(ms)}
    >
      <span className={spelled ? undefined : "sr-only"}>Expires </span>
      {text}
    </time>
  );
}
