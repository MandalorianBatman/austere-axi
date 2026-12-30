// What the list and Settings share: how the home page speaks and copies, where focus goes, and the first read's outline.
import type { ReactElement } from "react";
import { copyLegacy } from "../shared/copy-legacy.ts";
import { reload } from "./hub-store.ts";
import { clearSay, fail, say } from "./hub-toast.ts";
import type { PageIO } from "./page-actions.ts";
import { Skeleton } from "@/chrome/ui/skeleton";

/** Move focus to the view when what had it is gone; `#content` takes focus (tabIndex -1). */
export function focusView(): void {
  document.getElementById("content")?.focus({ preventScroll: true });
}

/** How the home page speaks, copies and reads again, for a page's actions (page-actions.ts). */
export const HUB_IO: PageIO = {
  say: (text, undo) => say(text, undo && { action: undo }),
  fail: (text, undo) => fail(text, undo && { action: undo }),
  clear: clearSay,
  reload,
  copy: (text, what) => {
    // No Clipboard API over plain HTTP on a network address (a phone over Tailscale); and when nothing copies, show the text.
    const legacy = (): void =>
      void (copyLegacy(text)
        ? say(`${what} is copied.`)
        : say(`Copy it by hand: ${text}`, { duration: 30_000 }));
    if (!navigator.clipboard) return legacy();
    void navigator.clipboard.writeText(text).then(() => say(`${what} is copied.`), legacy);
  },
};

/** What a view shows while its first read is on its way. */
export function ViewSkeleton(): ReactElement {
  return (
    <div role="status" aria-busy="true" aria-label="Loading" className="flex flex-col gap-2 pt-5">
      <Skeleton className="h-4 w-72 max-w-full" />
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-11 w-full" />
      ))}
    </div>
  );
}
