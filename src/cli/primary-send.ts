// Sending the primary agent a message: the one seam for it, so another primary agent can replace firstmate's. For
// firstmate that is its own inbox, `bin/fm-inbox.sh note`, which saves the note and wakes the first mate; nothing types
// into a terminal, and firstmate is never changed.
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

/** Hand `text` to the primary agent in `home`. `id` is the message's own: firstmate takes a retry of it once. */
export async function sendPrimary(home: string, id: string, text: string): Promise<void> {
  await promisify(execFile)(
    path.join(home, "bin", "fm-inbox.sh"),
    ["note", "--request-id", `austere-chat-${id}`, "--", text],
    { cwd: home, env: { ...process.env, FM_HOME: home }, timeout: 60_000 },
  );
}
