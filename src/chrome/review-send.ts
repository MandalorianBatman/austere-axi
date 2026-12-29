// Send: the queue and the note in the box go to the agent (local) or into the outbox (hosted).
import { LS, OWNER, HOSTED, thisPage } from "./review-env.ts";
import { sendHosted, sendOwnerAction } from "./review-outbox.ts";
import { S, set, setQueue } from "./review-store.ts";
import type { Entry, QueueItem } from "./review-types.ts";

/** The note box, so a Send with nothing to send can put the cursor in it. */
export const composerInput: { current: HTMLTextAreaElement | null } = { current: null };

/** `end`: Send & finish, or Done on its own, which tells the agent there are no more notes (an empty final batch). */
export async function sendAll(end = false): Promise<void> {
  const s = S();
  if (s.sending || s.archived) return;
  const text = s.draft.trim();
  const sentQids = new Set(s.queue.map((q) => q.qid));
  const items: QueueItem[] = s.queue.map(({ qid, formName, ...rest }) => rest);
  if (text) items.push({ kind: "message", text });
  if (end && !OWNER) return;
  if (!items.length && !end) return void composerInput.current?.focus();
  if (HOSTED) return sendHosted(items);
  const page = thisPage();
  set({ sending: true, composerError: "", composerRetry: false });
  try {
    // Not aborted on leaving: notes on their way are filed all the same, and must then leave this page's kept queue.
    const r = await fetch(`${page.base}/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items, end }),
    });
    const data: { error?: string; entry?: Entry } = await r.json().catch(() => ({}));
    if (!page.live()) {
      const key = `austere:queue:${page.id}`;
      if (r.ok)
        LS.set(
          key,
          LS.get<QueueItem[]>(key, []).filter((q) => !sentQids.has(q.qid)),
        );
      return;
    }
    if (!r.ok)
      throw new Error(data.error || `The agent service answered ${r.status}`, { cause: "http" });
    setQueue(S().queue.filter((q) => !sentQids.has(q.qid)));
    set({ draft: "" });
    const entry = data.entry;
    if (entry && !S().transcript.some((e) => e.id === entry.id))
      set({ transcript: [...S().transcript, entry] });
  } catch (err) {
    if (!page.live()) return;
    set({
      composerError:
        err instanceof Error && err.cause === "http"
          ? `Not sent: ${err.message}. Your notes are kept.`
          : "Couldn't reach the agent. Your notes are kept.",
      composerRetry: true,
    });
  } finally {
    // The page opened since has a Send of its own, which this one must not free.
    if (page.live()) set({ sending: false });
  }
}

/** Release or discard held notes (the owner's, from a teammate); an unreachable server shows in the composer. */
export async function heldAction(kind: "release" | "discard", ids?: string[]): Promise<void> {
  // Hosted: the owner's browser socket carries it; "all" is every held note the page shows.
  if (HOSTED) {
    for (const id of ids ??
      S()
        .transcript.filter((e) => e.held)
        .map((e) => e.id))
      sendOwnerAction(kind === "release" ? "releaseNote" : "discardNote", id.replace(/^note:/, ""));
    return;
  }
  const page = thisPage();
  try {
    await fetch(`${page.base}/${kind}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(ids ? { ids } : { all: true }),
      signal: page.signal,
    });
  } catch {
    if (page.live()) set({ composerError: "Could not reach the server. Try again." });
  }
}
