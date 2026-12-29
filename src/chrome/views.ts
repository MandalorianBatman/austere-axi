// The hub's views, and how the projects sidebar's lists stand: shared by the hub and the review page's sidebar.
import type { IconName } from "./icons.ts";

export type View = "inbox" | "pages" | "notes" | "settings" | "search";
export type NavView = Exclude<View, "search">;
export const VIEWS: { id: NavView; label: string; icon: IconName }[] = [
  { id: "inbox", label: "Inbox", icon: "inbox" },
  { id: "pages", label: "Pages", icon: "file" },
  { id: "notes", label: "Notes", icon: "message" },
  { id: "settings", label: "Settings", icon: "sliders" },
];
/** The phone's tab bar: Notes has no tab (its links still open). */
export const TAB_VIEWS: typeof VIEWS = VIEWS.filter((v) =>
  ["inbox", "pages", "settings"].includes(v.id),
);
export const isView = (v: string | null): v is NavView => VIEWS.some((x) => x.id === v);

/** Whether the sidebar's lists are on their way, read, or could not be read. */
export type SideStatus = "loading" | "ready" | "error";
