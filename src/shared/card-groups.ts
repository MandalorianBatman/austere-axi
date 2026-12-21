// Which cards need the owner: the Inbox's counts (the chrome) and the sidebar's count (the server) share this.
import type { CardGroup, HubCard } from "./hub-api.ts";

/** The groups whose cards need the owner (an unread note too): drawn in full colour; Sent and Quiet are dimmed. */
export const NEEDS_GROUPS: readonly CardGroup[] = [
  "Stopped on you",
  "Holding up work",
  "Waiting on you",
  "New since you looked",
];

/** A card being answered (a draft) is not waiting on the owner any more. */
export const needsYou = (c: Pick<HubCard, "group" | "draft">): boolean =>
  !c.draft && NEEDS_GROUPS.includes(c.group);
