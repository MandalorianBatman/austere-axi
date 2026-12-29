// The bar above the page and the page's header: who is on the page and what the agent does.
import type { ReactElement } from "react";
import { GitCompare } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { plural } from "./format.ts";
import { Icon } from "./icon.tsx";
import { shownChanges, toggleHighlight } from "./review-changes.ts";
import { useNow } from "./review-hooks.ts";
import { openHistory } from "./review-history.ts";
import { OWNER } from "./review-env.ts";
import { presenceView, type PresenceView } from "./review-presence.ts";
import { set, useReview } from "./review-store.ts";
import { Button } from "@/chrome/ui/button";

/** The agent's state in words, counting up ("Agent working (2 min)"): one label, the same one the Agent tab and, on a narrow screen, the panel toggle's description give. Narrow, it leaves the bar for the notes sheet's first line. */
function usePresenceView(): PresenceView {
  const s = useReview(
    useShallow((r) => ({
      archived: r.archived,
      connected: r.connected,
      presence: r.presence,
      since: r.since,
      wake: r.wake,
      unread: r.unread,
    })),
  );
  return presenceView(s, useNow());
}

export function PresencePill(): ReactElement {
  const view = usePresenceView();
  return (
    <span className={`presence ${view.cls}`} title={view.title}>
      {view.label}
    </span>
  );
}

/** Who a reviewer posts as: the first letter of the name their link gave them. */
export function ReviewerFace(): ReactElement | null {
  const name = useReview((s) => s.viewerName);
  if (OWNER || !name) return null;
  const label = `You · ${name}`;
  return (
    <span className="viewer" role="img" aria-label={label} title={label}>
      {[...name][0]?.toUpperCase()}
    </span>
  );
}

/** What the owner's Details summary leaves out of the agent's state: its word says Listening, Working, Idle or Nobody. */
const OWNER_SHEET_STATES = new Set(["off", "stale", "busy"]);

/**
 * The notes sheet's line for the agent's state, on a narrow screen where the bar has no room for it. A reviewer always
 * gets it: their sheet has no Details fold. The owner gets it only for what the Details summary cannot say in a word
 * (reconnecting, notes taken with no reply, an agent busy in another turn, an idle session that Send wakes),
 * so the board's sheet goes straight from the mode switch to the folds.
 */
export function SheetStatus(): ReactElement | null {
  const view = usePresenceView();
  // An idle session that Send wakes: "Idle" alone does not say that Send starts a turn.
  const wakes = useReview(
    (s) =>
      s.wake?.state === "idle" &&
      s.presence !== "listening" &&
      s.presence !== "working" &&
      s.presence !== "stale",
  );
  if (OWNER && !wakes && !OWNER_SHEET_STATES.has(view.cls)) return null;
  return (
    <div className="sheet-status">
      <PresencePill />
    </div>
  );
}

/** Changes "v3 → v4": outlines on the page what the last turn (and, for the owner, everything since they looked) changed.
 * The count is the versions it spans when the owner's history knows them, else how many parts changed. */
export function ChangesButton(): ReactElement {
  const s = useReview(
    useShallow((r) => ({
      changes: r.changes,
      sinceChanges: r.sinceChanges,
      highlight: r.highlight,
      head: r.hist?.head ?? 0,
      since: r.sinceCount,
    })),
  );
  const shown = shownChanges(s);
  const from = s.head - (s.sinceChanges.length && s.since ? s.since : 1);
  const count = s.head > 1 && from >= 1 ? `v${from} → v${s.head}` : String(shown.length);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="changes"
      aria-pressed={s.highlight}
      // While on, the button stays so it can be switched off, even after a turn that changed nothing.
      hidden={!shown.length && !s.highlight}
      title={
        shown.length
          ? `${s.highlight ? "Hide" : "Highlight"} what changed${s.sinceChanges.length ? " since you last looked and in the last turn" : " in the last turn"}: ${shown.join(", ")}`
          : "The last turn changed nothing on the page. Click to stop highlighting."
      }
      onClick={toggleHighlight}
    >
      <GitCompare aria-hidden="true" />
      {/* On a phone the word is for screen readers only: the icon and the count leave the title its room. */}
      <span className="changes-word">Changes</span>
      <span className="count">{count}</span>
    </Button>
  );
}

/** Revisions made while the owner was away, with the way to see what they changed. */
export function SinceBar(): ReactElement {
  const s = useReview(
    useShallow((r) => ({
      count: r.sinceCount,
      dismissed: r.sinceDismissed,
      highlight: r.highlight,
    })),
  );
  return (
    <div className="since" role="status" hidden={!s.count || s.dismissed}>
      <span className="since-dot" aria-hidden="true" />
      <span className="since-text">{`${plural(s.count, "revision")} since you last looked`}</span>
      <Button
        type="button"
        size="xs"
        variant="outline"
        data-since="show"
        aria-pressed={s.highlight}
        onClick={toggleHighlight}
      >
        Outline them
      </Button>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        data-since="history"
        onClick={() => openHistory()}
      >
        History
      </Button>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        className="since-x"
        data-since="dismiss"
        aria-label="Dismiss"
        onClick={() => set({ sinceDismissed: true })}
      >
        <Icon name="close" size={14} width={2} />
      </Button>
    </div>
  );
}
