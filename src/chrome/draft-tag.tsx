// The tag of a card being written (`card post --draft`), on the grid and the focused card.
import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import type { HubCard } from "../shared/hub-api.ts";
import { DRAFT_STALL_MS, draftStalled } from "../shared/card-draft.ts";

/** Draw again when the card's draft stops: nothing on the server changes then, so no pulse says so. */
export function useDraftStall(card: HubCard): void {
  const [, setTick] = useState(0);
  const at = card.draft?.at;
  useEffect(() => {
    if (at === undefined || draftStalled(at)) return;
    const t = setTimeout(() => setTick((n) => n + 1), at + DRAFT_STALL_MS - Date.now());
    return () => clearTimeout(t);
  }, [at]);
}

export function DraftTag({ card }: { card: HubCard }): ReactElement | null {
  if (!card.draft || card.state === "done") return null;
  const stopped = draftStalled(card.draft.at);
  return (
    <span className={stopped ? "cc-draft stopped" : "cc-draft"}>
      {stopped ? "Stopped" : "Writing"}
    </span>
  );
}
