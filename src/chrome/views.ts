// The hub's views, and how the lists behind the top bar or austere cloud's sidebar stand: shared with the review page.
import type { IconName } from "./icons.ts";

export type View =
  | "cards"
  | "chat"
  | "tasks"
  | "inbox"
  | "pages"
  | "notes"
  | "runs"
  | "settings"
  | "shared"
  | "search";
export type NavView = Exclude<View, "search">;
export const VIEWS: { id: NavView; label: string; icon: IconName }[] = [
  { id: "cards", label: "Cards", icon: "panel" },
  { id: "chat", label: "First mate", icon: "message" },
  { id: "tasks", label: "Tasks", icon: "terminal" },
  { id: "inbox", label: "Inbox", icon: "inbox" },
  { id: "pages", label: "Pages", icon: "file" },
  { id: "notes", label: "Notes", icon: "message" },
  { id: "runs", label: "Runs", icon: "terminal" },
  { id: "settings", label: "Settings", icon: "sliders" },
];
/** The phone's tab bar: Notes and Runs have no tab (their links still open). */
export const TAB_VIEWS: typeof VIEWS = VIEWS.filter((v) =>
  ["cards", "chat", "tasks", "inbox", "pages", "settings"].includes(v.id),
);
/** The views on austere-cloud: what D1 holds. No Inbox, Notes, Runs or Settings: those are machine data. */
export const CLOUD_VIEWS: typeof VIEWS = [
  { id: "pages", label: "Pages", icon: "file" },
  { id: "shared", label: "Shared", icon: "person" },
];
export const isView = (v: string | null, views: typeof VIEWS = VIEWS): v is NavView =>
  views.some((x) => x.id === v);

/** Whether the lists behind the top bar or the sidebar are on their way, read, or could not be read. */
export type SideStatus = "loading" | "ready" | "error";
