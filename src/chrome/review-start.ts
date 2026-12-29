// What a review page runs while it is shown: the frame, the server's events, and the owner's fragment commands. chrome.ts
// starts it once for a page's own document; the owner's app (shell.tsx) starts it for each page it opens, after enterPage,
// and stops it as it leaves.
import { post } from "./review-bridge.ts";
import { OWNER } from "./review-env.ts";
import { connect } from "./review-events.ts";
import { loadFrame } from "./review-frame.ts";
import { startNav } from "./review-nav.ts";
import { onTheme } from "./theme.ts";

/** Start the page shown; the returned function stops it. */
export function startPage(): () => void {
  // The page inside the frame follows the theme (it started in the one its URL's fragment named).
  const stops = [onTheme((theme) => post({ type: "theme", theme }))];
  // The owner's way between pages: never for a reviewer. This reads what the address asks for.
  if (OWNER) stops.push(startNav());
  loadFrame();
  stops.push(connect());
  return () => {
    for (const stop of stops) stop();
  };
}
