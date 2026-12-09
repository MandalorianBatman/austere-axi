// What a review page runs while it is shown: the frame, the server's events (hosted: the page socket), the roster of
// the others on it, and the owner's fragment commands. chrome.ts starts it once for a page's own document; the
// owner's app (shell.tsx) starts it for each page it opens, after enterPage, and stops it as it leaves.
import { Presence } from "./presence.ts";
import { post } from "./review-bridge.ts";
import { HOSTED, OWNER } from "./review-env.ts";
import { connect } from "./review-events.ts";
import { loadFrame } from "./review-frame.ts";
import { startHosted } from "./review-hosted.ts";
import { startNav } from "./review-nav.ts";
import { refreshPending } from "./review-outbox.ts";
import { getRoster, getViewers, setRoster } from "./review-presence.ts";
import { S } from "./review-store.ts";
import { onTheme } from "./theme.ts";

/** Presence (Q17): chips for the others on the page and their last click in the frame. One for the document. */
function roster(): Presence {
  const made = getRoster();
  if (made) return made;
  // The transport calls connect/handle/disconnect: the page socket when hosted, the server's relay locally.
  const presence = new Presence({
    // The page bar's boundary may have shown its fallback: the chips then have nowhere to go, and nothing else fails.
    chips: getViewers,
    showFocus: (marks) => post({ type: "presence", marks }),
    reveal: (id) => post({ type: "reveal", id }),
    name: () => S().viewerName || undefined,
  });
  setRoster(presence);
  window.addEventListener("pagehide", () => presence.leave());
  return presence;
}

/** Start the page shown; the returned function stops it. */
export function startPage(): () => void {
  const others = roster();
  // The page inside the frame follows the theme (it started in the one its URL's fragment named).
  const stops = [onTheme((theme) => post({ type: "theme", theme }))];
  // The owner's way between pages: never for a reviewer or a hosted page. This reads what the address asks for.
  if (OWNER && !HOSTED) stops.push(startNav());
  refreshPending();
  if (HOSTED) stops.push(startHosted());
  else {
    loadFrame();
    stops.push(connect());
  }
  return () => {
    // Bye first, while the page's socket (hosted) is still open to carry it.
    others.end();
    for (const stop of stops) stop();
  };
}
