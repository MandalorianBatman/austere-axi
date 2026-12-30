// What a chat is called, everywhere the owner reads it: the list, the review page, search results and what search matches.
import type { ChatSummary } from "./hub-api.ts";

/**
 * The chat's title, else when it started: "Untitled chat, 26 Dec 02:30", with the year when it is not this one. In
 * `timeZone`, an IANA name; without it, the clock of whoever runs this.
 */
export function chatName(
  chat: Pick<ChatSummary, "title" | "started_at">,
  timeZone?: string,
  now = Date.now(),
): string {
  if (chat.title) return chat.title;
  const at = (ms: number): Record<string, string> =>
    Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts(ms)
        .map((p) => [p.type, p.value]),
    );
  const t = at(chat.started_at);
  const year = t.year === at(now).year ? "" : ` ${t.year}`;
  return `Untitled chat, ${t.day} ${t.month}${year} ${t.hour}:${t.minute}`;
}
