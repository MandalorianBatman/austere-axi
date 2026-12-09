// Desktop notifications from the owner's app. Off until the owner switches them on in Settings → Notifications: the
// browser's permission prompt opens from that click and from nowhere else. The choice is this browser's (localStorage),
// as the permission is: another browser, or the same hub at another address, starts off.
import { store, stored } from "./side-state.ts";

/** Whether the owner switched notifications on in this browser. */
const NOTIFY = "austere:hub:notify";

/** The art a notification shows (the installed app's icon; the build copies it from src/chrome/icons). */
const ICON = "/__austere/chrome/icons/hub-192.png";

/**
 * on, off: the owner's choice, in a browser that allows it. blocked: the browser refuses this address (the owner said
 * no to its prompt, or a site setting does). unavailable: no notifications here at all; a browser has them only for
 * this computer's own address (127.0.0.1, localhost) or over HTTPS.
 */
export type NotifyState = "on" | "off" | "blocked" | "unavailable";

const supported = (): boolean => typeof Notification === "function" && window.isSecureContext;

export function notifyState(): NotifyState {
  if (!supported()) return "unavailable";
  if (Notification.permission === "denied") return "blocked";
  return Notification.permission === "granted" && stored<boolean>(NOTIFY, false) ? "on" : "off";
}

/**
 * The owner's switch; call it from the click. On asks the browser for its permission when it was never asked. Returns
 * the state after: "on" only when the browser allows it.
 */
export async function setNotify(on: boolean): Promise<NotifyState> {
  if (!on || !supported()) {
    store(NOTIFY, false);
    return notifyState();
  }
  const permission =
    Notification.permission === "default"
      ? await Notification.requestPermission().catch(() => "default" as const)
      : Notification.permission;
  store(NOTIFY, permission === "granted");
  return notifyState();
}

/** The notification on screen for each page, so it goes when the page no longer needs the owner. */
const shown = new Map<string, Notification>();

/**
 * Tell the owner about page `id`, if they switched notifications on. One per page: a newer one replaces it (also
 * across tabs of this hub: the browser keeps one per tag). `onClick` runs when the owner clicks it, with this window
 * in front; it must name its page itself, since by then another page may be on screen.
 */
export function notify(id: string, title: string, body: string, onClick: () => void): void {
  if (notifyState() !== "on") return;
  try {
    const n = new Notification(title, { body, tag: `austere-hub:${id}`, icon: ICON });
    n.onclick = () => {
      window.focus();
      n.close();
      onClick();
    };
    n.onclose = () => {
      if (shown.get(id) === n) shown.delete(id);
    };
    shown.set(id, n);
  } catch {
    // A browser that notifies only through a service worker (Chrome on Android): none from here.
  }
}

/** Page `id` no longer needs the owner: its notification, if still up, goes. */
export function unnotify(id: string): void {
  shown.get(id)?.close();
  shown.delete(id);
}
