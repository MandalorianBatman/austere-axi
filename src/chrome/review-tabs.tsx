// The sheet's controls on a phone, and the dock that opens it.
import { useEffect, useRef } from "react";
import type { ReactElement, ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { Icon } from "./icon.tsx";
import { swipe, useNow } from "./review-hooks.ts";
import { SID, SS } from "./review-env.ts";
import { presenceView } from "./review-presence.ts";
import { set, setSheet, useReview } from "./review-store.ts";
import { Button } from "@/chrome/ui/button";

/** On a phone, the sheet's grip, the mode control and the way to close it (a swipe down does too); a wide screen draws nothing of it. */
export function PanelHead({ children }: { children?: ReactNode }): ReactElement {
  return (
    <div className="panel-head" {...swipe((dy) => dy > 60 && setSheet(false))}>
      {children}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="sheet-close"
        aria-label="Close the notes"
        onClick={() => setSheet(false)}
      >
        <Icon name="chevronDown" size={20} width={2} />
      </Button>
    </div>
  );
}

/** The bar at the foot of a phone's screen: how many notes are ready, and the agent's state; it opens the sheet. */
export function Dock(): ReactElement {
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
    })),
  );
  const now = useNow();
  const open = useReview((r) => r.sheetOpen);
  const parts = [s.queued ? `${s.queued} note${s.queued === 1 ? "" : "s"} ready` : "Notes"];
  if (s.last?.role === "agent" && s.last.at > s.seenAt) parts.push("new reply");
  // On a phone the header hides the presence: the dock carries its label (none when an attached agent's pill says it).
  const presence = presenceView(s, now);
  const ref = useRef<HTMLButtonElement>(null);
  const first = useRef(true);
  // A button the frame pressed pulses the dock; restarting the animation needs the class taken off and put back.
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
      className="dock"
      ref={ref}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? "notes-sheet" : undefined}
      onClick={() => {
        const at = Date.now();
        SS.set(`austere:seen:${SID}`, at);
        set({ seenAt: at });
        setSheet(true);
      }}
      {...swipe((dy) => dy < -40 && setSheet(true))}
    >
      <span className="dock-grip" />
      <span className="dock-text">
        <span className="dock-title">{parts.join(" · ")}</span>
        {presence.attached ? null : (
          <span className={`dock-presence ${presence.cls}`}>{presence.label}</span>
        )}
      </span>
      <Icon name="chevronDown" size={16} width={2} cls="dock-caret" />
    </Button>
  );
}

/** Whether History is in the panel's bottom part: it takes the place of the notes, the queue and the composer, which take no focus then. */
export function useCovered(): boolean {
  return useReview((s) => s.panel === "history");
}
