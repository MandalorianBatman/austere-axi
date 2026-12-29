// The artifact frame's element. A pointer resting on a link to a page has that page's frame drawn ahead, out of sight
// (shell.tsx); the page, once opened, takes it whole, so a click has nothing left to load. What the frame said meanwhile
// is kept, and read as the page starts (loadFrame, review-frame.ts). Any other page starts with a blank frame.
// Only a page with no code of its own is drawn ahead (the server stamps those): a hidden page must not take the focus.
import { getFrame, setFrame } from "./review-bridge.ts";
import { BOOT, OWNER, SS } from "./review-env.ts";
import { frameTheme } from "./theme.ts";
import type { Boot, ChromeMessage, FrameMessage } from "./review-types.ts";

interface Ahead {
  /** The page's frame, theme and file: the page opened takes this frame only if all three are still its own. */
  key: string;
  frame: HTMLIFrameElement;
  said: FrameMessage[];
  hear: (e: MessageEvent) => void;
}
let ahead: Ahead | null = null;
/** What the frame the page took had said, until loadFrame reads it. */
let said: FrameMessage[] | null = null;

const AHEAD_MS = 30_000;
const keyOf = (boot: Boot): string => `${boot.artifactUrl}${frameTheme()} ${boot.stamp}`;

function newFrame(): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  frame.title = "Artifact";
  frame.setAttribute("sandbox", "allow-scripts allow-popups allow-forms");
  return frame;
}

function drop(old: Ahead | null): void {
  if (!old || old !== ahead) return;
  ahead = null;
  window.removeEventListener("message", old.hear);
  old.frame.remove();
}

/** Draw a page's frame out of sight. Only the last one asked for is kept, and only for a while. */
export function drawAhead(boot: Boot): void {
  const key = keyOf(boot);
  // Without moveBefore (older browsers) a moved frame loads again: nothing is won.
  if (!boot.stamp || ahead?.key === key || !("moveBefore" in Element.prototype)) return;
  drop(ahead);
  const frame = newFrame();
  // As large as the frame it will replace, so its first layout is the one shown.
  const at = getFrame()?.getBoundingClientRect();
  frame.inert = true;
  frame.ariaHidden = "true";
  frame.style.cssText = `position:fixed;left:0;top:0;width:${at?.width || innerWidth / 2}px;height:${at?.height || innerHeight}px;border:0;opacity:0;pointer-events:none;color-scheme:light`;
  const mine: Ahead = {
    key,
    frame,
    said: [],
    hear: (e) => {
      const d = e.data as FrameMessage | null;
      if (e.source !== frame.contentWindow || d?.austere !== 1) return;
      mine.said.push(d);
      if (d.type !== "hello") return;
      // The page's mode and scroll are sent again when it is opened; the form's state is read only at the first render.
      const init: ChromeMessage = {
        type: "init",
        mode: "pointer",
        state: SS.get(`austere:form:${boot.id}`),
        scrollY: 0,
        quickSwitch: OWNER,
      };
      frame.contentWindow?.postMessage({ austere: 1, ...init }, "*");
    },
  };
  ahead = mine;
  window.addEventListener("message", mine.hear);
  frame.src = `${boot.artifactUrl}?r=${Date.now()}${frameTheme()}`;
  document.body.append(frame);
  setTimeout(() => drop(mine), AHEAD_MS);
}

/** The page's frame, in `host`: the one drawn ahead for this very page and file, else a blank one. */
export function mountFrame(host: HTMLElement | null): (() => void) | undefined {
  if (!host) return;
  const early = ahead?.key === keyOf(BOOT) ? ahead : null;
  if (!early) drop(ahead);
  const frame = early?.frame ?? newFrame();
  said = early?.said ?? null;
  if (early) {
    ahead = null;
    window.removeEventListener("message", early.hear);
    frame.inert = false;
    frame.ariaHidden = null;
    frame.removeAttribute("style");
    host.moveBefore(frame, null);
  } else host.append(frame);
  frame.className = "frame";
  setFrame(frame);
  return () => {
    said = null;
    setFrame(null);
  };
}

/** What the page's frame said before the page was opened; null for a frame that has yet to load. */
export function takeSaid(): FrameMessage[] | null {
  const was = said;
  said = null;
  return was;
}
