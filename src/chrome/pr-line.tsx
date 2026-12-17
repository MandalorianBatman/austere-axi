// The status line of a card that names a pull request: what GitHub last said (the server reads it), so no body has to.
import type { ReactElement } from "react";
import type { CardPr, PrFacts } from "../shared/hub-api.ts";

/** Failed checks named in the line; the rest are counted, and all are in its title. */
const NAMED = 3;

function checksWords(f: PrFacts): string {
  if (f.checks === "none") return "No checks";
  if (f.checks !== "failed") return `Checks ${f.checks}`;
  if (!f.failed.length) return "Checks failed";
  const more = f.failed.length - NAMED;
  return `Checks failed: ${f.failed.slice(0, NAMED).join(", ")}${more > 0 ? ` +${more} more` : ""}`;
}

const REVIEW = {
  needed: "Review needed",
  approved: "Approved",
  changes: "Changes requested",
} as const;

export function PrLine({ pr }: { pr: CardPr }): ReactElement {
  const f = pr.facts;
  // A merged or closed PR asks for neither checks nor a review any more.
  const open = f?.state === "open" ? f : null;
  return (
    <p className="pr-line">
      {f && !open ? (
        <span className={`pr-state is-${f.state}`}>
          {f.state === "merged" ? "Merged" : "Closed"}
        </span>
      ) : null}
      {open ? (
        <span className={`pr-state is-${open.checks}`} title={open.failed.join(", ") || undefined}>
          {checksWords(open)}
        </span>
      ) : null}
      {open?.review ? (
        <span className={`pr-state is-${open.review}`}>{REVIEW[open.review]}</span>
      ) : null}
      <a href={pr.url} target="_blank" rel="noopener noreferrer">
        PR #{pr.number}
      </a>
      {f ? (
        <span className="pr-diff">
          <span className="pr-added">
            +{f.additions}
            <span className="sr-only"> lines added</span>
          </span>{" "}
          <span className="pr-removed">
            −{f.deletions}
            <span className="sr-only"> lines removed</span>
          </span>
        </span>
      ) : null}
    </p>
  );
}
