// Sending the primary agent a message: the one seam for it, so another primary agent can replace firstmate's. For
// firstmate that is its own inbox, `bin/fm-inbox.sh note`, which saves the note and wakes the First mate; nothing types
// into a terminal, and firstmate is never changed.
import { sendNote, type InboxRunner, type SentNote } from "./firstmate-inbox.ts";

/** Hand `text` to the primary agent in `home`. `id` is the message's own: firstmate takes a retry of it once. */
export async function sendPrimary(
  home: string,
  id: string,
  text: string,
  run?: InboxRunner,
): Promise<SentNote & { requestId: string }> {
  const requestId = `austere-chat-${id}`;
  return { ...(await sendNote(home, requestId, text, run)), requestId };
}
