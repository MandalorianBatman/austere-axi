// Text helpers for the hub: pure, no page globals, so any view or component can use them.
import type { ShellPage } from "../shared/hub-api.ts";

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The day of a time: "Today", "Yesterday", "Fri, Dec 25". */
export function day(ms: number): string {
  const d = new Date(ms);
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const same = (a: Date, b: Date): boolean => a.toDateString() === b.toDateString();
  if (same(d, today)) return "Today";
  if (same(d, yesterday)) return "Yesterday";
  return d.toLocaleDateString("en", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: d.getFullYear() === today.getFullYear() ? undefined : "numeric",
  });
}

export function when(ms: number | null | undefined): string {
  if (!ms) return "";
  return `${day(ms)} ${new Date(ms).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
}

/** How long ago, in the least room: "now", "5m", "3h", "2d", "6w". */
export function since(ms: number, now = Date.now()): string {
  const min = Math.max(0, Math.floor((now - ms) / 60_000));
  if (min < 1) return "now";
  if (min < 60) return `${min}m`;
  if (min < 1440) return `${Math.floor(min / 60)}h`;
  const days = Math.floor(min / 1440);
  return days < 14 ? `${days}d` : `${Math.floor(days / 7)}w`;
}

export const basename = (p: string): string => p.split(/[\\/]/).pop() || p;
export const titleOf = (p: Pick<ShellPage, "title" | "rel_path">): string =>
  p.title?.trim() || basename(p.rel_path) || "Untitled page";

/** What the list and search say of a page, and how loud: `ask` and `you` are the owner's to do, `agent` an agent's. */
export function statusText(p: ShellPage): { text: string; tone?: "ask" | "you" | "agent" } {
  switch (p.status) {
    case "asks":
      return { text: "Asks you something", tone: "ask" };
    case "held":
      return { text: `${plural(p.held, "note")} to release`, tone: "you" };
    case "new":
      return { text: "New", tone: "you" };
    case "changed":
      return { text: "Changed", tone: "you" };
    case "notes":
      return {
        text: `${plural(p.unanswered, "note")} ${p.listening ? "with an agent" : "unanswered"}`,
        tone: "agent",
      };
    case "quiet":
      if (p.copies.every((c) => c.missing)) return { text: "File is gone" };
      return { text: p.unopened ? "Not opened" : "Seen" };
  }
}
