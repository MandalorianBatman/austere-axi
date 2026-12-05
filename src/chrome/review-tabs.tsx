// The sheet's controls on a phone, and the top bar's toggle that opens it.
import { useEffect, useRef } from "react";
import type { ReactElement, ReactNode } from "react";
import { PanelRight } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { swipe, useNow } from "./review-hooks.ts";
import { SID, SS } from "./review-env.ts";
import { presenceView } from "./review-presence.ts";
import { set, setSheet, useReview } from "./review-store.ts";
import { Button } from "@/chrome/ui/button";

/** On a phone, the sheet's grip (a button that closes it; a swipe down does too) and, under it, the mode control; a wide screen draws nothing of it. */
export function PanelHead({ children }: { children?: ReactNode }): ReactElement {
  return (
    <div className="panel-head" {...swipe((dy) => dy > 60 && setSheet(false))}>
      <button
        type="button"
        className="sheet-close"
        aria-label="Close the notes"
        title="Close the notes"
        onClick={() => setSheet(false)}
      />
      {children}
    </div>
  );
}

/** Everything in the conversation up to now is read: an agent reply after this is new. */
function markSeen(): void {
  const at = Date.now();
  SS.set(`austere:seen:${SID}`, at);
  set({ seenAt: at });
}

/** On a narrow screen, the top bar's panel toggle (PhoneReview): it opens the notes sheet and, pressed, closes it.
 * What the notes and the agent are at (notes ready, a new reply, the agent's state) is its description and its
 * tooltip; a dot on it marks a reply not read yet, and it pulses when the frame queued a button press. */
export function SheetToggle(): ReactElement {
  const s = useReview(
    useShallow((r) => ({
      queued: r.queue.length,
      last: r.transcript[r.transcript.length - 1],
      seenAt: r.seenAt,
      pulse: r.dockPulse,
      archived: r.archived,
      lockout: r.lockout,
      connected: r.connected,
      presence: r.presence,
      since: r.since,
      wake: r.wake,
      unread: r.unread,
      attachInfo: r.attachInfo,
      hostedOwner: r.hostedOwner,
      isPublic: r.isPublic,
    })),
  );
  const now = useNow();
  const open = useReview((r) => r.sheetOpen);
  const fresh = s.last?.role === "agent" && s.last.at > s.seenAt;
  // While the sheet is open its replies are read as they come.
  useEffect(() => {
    if (open && fresh) markSeen();
  }, [open, fresh]);
  const presence = presenceView(s, now);
  const status = [
    s.queued ? `${s.queued} note${s.queued === 1 ? "" : "s"} ready` : "",
    fresh ? "new reply" : "",
    // None when an attached agent's pill says it.
    presence.attached ? "" : presence.label,
  ]
    .filter(Boolean)
    .join(" · ");
  const ref = useRef<HTMLButtonElement>(null);
  const first = useRef(true);
  // A button the frame pressed pulses the toggle; restarting the animation needs the class taken off and put back.
  useEffect(() => {
    const el = ref.current;
    if (first.current || !el) return void (first.current = false);
    el.classList.remove("pulse");
    void el.offsetWidth;
    el.classList.add("pulse");
  }, [s.pulse]);
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="icon-btn panel-toggle"
      ref={ref}
      aria-label="Toggle the review panel"
      aria-description={status || undefined}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? "notes-sheet" : undefined}
      title={status ? `Toggle the review panel · ${status}` : "Toggle the review panel"}
      data-fresh={fresh && !open ? "" : undefined}
      onClick={() => {
        markSeen();
        setSheet(!open);
      }}
    >
      <PanelRight aria-hidden="true" />
    </Button>
  );
}

/** Whether History is in the panel's bottom part: it takes the place of the notes, the queue and the composer, which take no focus then. */
export function useCovered(): boolean {
  return useReview((s) => s.panel === "history");
}
