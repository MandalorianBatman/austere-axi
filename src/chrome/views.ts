// The hub's views, and how the lists behind the top bar or austere cloud's sidebar stand: shared with the review page.
import type { IconName } from "./icons.ts";

export type View =
  | "chats"
  | "inbox"
  | "pages"
  | "notes"
  | "runs"
  | "settings"
  | "shared"
  | "search";
export type NavView = Exclude<View, "search">;
export const VIEWS: { id: NavView; label: string; icon: IconName }[] = [
  { id: "chats", label: "Chats", icon: "message" },
  { id: "inbox", label: "Inbox", icon: "inbox" },
  { id: "pages", label: "Pages", icon: "file" },
  { id: "notes", label: "Notes", icon: "message" },
  { id: "runs", label: "Runs", icon: "terminal" },
  { id: "settings", label: "Settings", icon: "sliders" },
];
/** The two tabs of the top bar. */
export const TAB_VIEWS: typeof VIEWS = VIEWS.filter((v) => ["chats", "inbox"].includes(v.id));
/** The phone's tab bar: the two tabs and Settings, then the menu (TabBar's `menu`). */
export const PHONE_VIEWS: typeof VIEWS = VIEWS.filter((v) =>
  ["chats", "inbox", "settings"].includes(v.id),
);
/** The top bar's menu (the phone's last tab): the views that are no tab. */
export const MENU_VIEWS: typeof VIEWS = VIEWS.filter((v) =>
  ["pages", "notes", "runs"].includes(v.id),
);
/** Where a link to a view that is gone lands: Cards and the Mothership were views before the Chats and Inbox tabs. */
export const LEGACY_VIEWS: Record<string, NavView> = { cards: "inbox", chat: "chats" };
/** The views on austere-cloud: what D1 holds. No Inbox, Notes, Runs or Settings: those are machine data. */
export const CLOUD_VIEWS: typeof VIEWS = [
  { id: "pages", label: "Pages", icon: "file" },
  { id: "shared", label: "Shared", icon: "person" },
];
export const isView = (v: string | null, views: typeof VIEWS = VIEWS): v is NavView =>
  views.some((x) => x.id === v);

/** Whether the lists behind the top bar or the sidebar are on their way, read, or could not be read. */
export type SideStatus = "loading" | "ready" | "error";
