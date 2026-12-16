// Why a page is where it is in the owner's lists: `/hub/api/sidebar`'s rows carry it from the server, and Pages and Inbox rows
// (which read whole pages) derive it with this, so the icon on hover says the same thing everywhere.
import type { ShellPage, SidebarReason } from "./hub-api.ts";

export function sidebarReason(
  p: Pick<ShellPage, "group" | "failed" | "changed" | "taker">,
): SidebarReason {
  if (p.group === "needs_you")
    return p.failed > 0 ? "failed_run" : p.changed > 0 ? "changed" : "held_notes";
  if (p.group === "waiting_on_agent") return p.taker ?? "nobody";
  return "quiet";
}
