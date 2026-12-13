// Hosted: notes go out as `addNote` mutations over the page's socket. A note stays in the outbox (sessionStorage)
// until its ack and is re-sent after a reconnect or a reload, under its own key. Each page has its own outbox: in the
// owner's app on austere-cloud, the page left keeps its waiting notes for its next visit, and none goes to another page.
import { mutation } from "../shared/sync.ts";
import type { AckFrame, AddNoteArgs, NoteAnnotation, NoteItem } from "../shared/sync.ts";
import type { SyncSocket } from "./sync-socket.ts";
import { SID, SIGN_IN, SS, onPageEnter, onPageLeave, str } from "./review-env.ts";
import { clip, packNotes } from "./note-batches.ts";
import { editOfAnnotation } from "./review-note-marks.ts";
import { addToQueue, flatForm, itemQuote } from "./review-notes.ts";
import { S, set, setQueue } from "./review-store.ts";
import type { OutboxEntry, QueueItem } from "./review-types.ts";

// New notes are numbered under a clientId made for this document and kept only in memory, with a counter from 1.
// Nothing about it is read back from storage, so a duplicated tab (which copies sessionStorage) or a failed write can
// never number two different notes with the same (clientId, n). The service keys them by page, so one clientId serves
// every page the owner's app opens.
const CLIENT = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
  .replace(/\+/g, "-")
  .replace(/\//g, "_")
  .replace(/=+$/, "");
let clientN = 0;

let outboxKey = "";
/** The page shown's outbox. */
let outbox: OutboxEntry[] = [];
// The outbox could not be saved: a reload before the acks would lose those notes, so the composer says so.
let outboxUnsaved = false;
// A note is waiting out a `rate_limited` answer: the composer says when it goes again.
let rateLimit: number | null = null;
/** The one pending timed re-send per waiting note. */
const retryTimers = new Map<OutboxEntry, number>();
let sync: SyncSocket | null = null;

/**
 * Each page's outbox this document has held, with whether storage refused it: the page left keeps its notes here for
 * its next visit even when storage could not keep them, and this tab's sessionStorage has no other writer.
 */
const held = new Map<string, { outbox: OutboxEntry[]; unsaved: boolean }>();

/**
 * Takes the shown page's outbox: the one held since an earlier visit, else the one saved for it. Saved notes keep the
 * (clientId, n) they were numbered with by an earlier load: re-sent under their own key, they are applied once (also
 * when a duplicated tab re-sends the same ones). They are kept for every reviewer this tab has been, but sent and shown
 * only for the current one (`mine`).
 */
function loadOutbox(): void {
  outboxKey = `austere:outbox:${SID}`;
  const kept = held.get(outboxKey);
  if (kept) {
    ({ outbox, unsaved: outboxUnsaved } = kept);
  } else {
    const saved = SS.get<unknown>(outboxKey);
    outbox = Array.isArray(saved)
      ? (saved as OutboxEntry[]).filter(
          (o) =>
            o?.m?.name === "addNote" &&
            typeof o.as === "string" &&
            typeof o.m.clientId === "string" &&
            /^[A-Za-z0-9_-]{8,64}$/.test(o.m.clientId) &&
            Number.isInteger(o.m.n) &&
            o.m.n > 0 &&
            (o.retryAt === undefined || typeof o.retryAt === "number"),
        )
      : [];
    outboxUnsaved = false;
  }
  // Storage that refused the outbox is said again (the page's store started from nothing). A note still waiting out a
  // rate limit is said by refreshPending, once it knows which reviewer this page is.
  rateLimit = null;
  showOutboxNotice();
}
loadOutbox();
onPageEnter(loadOutbox);
// The page left keeps its notes for its next visit (held here, and in storage where it took them); nothing of it is
// sent from here on.
onPageLeave(() => {
  held.set(outboxKey, { outbox, unsaved: outboxUnsaved });
  for (const timer of retryTimers.values()) clearTimeout(timer);
  retryTimers.clear();
  sync = null;
});

export const getSync = (): SyncSocket | null => sync;
export const setSync = (socket: SyncSocket | null): void => {
  sync = socket;
};

/**
 * The reviewer this page sends as: the invite's name (the service names the note by it), or the
 * open link (the note carries its own self-declared name). Known once the asset token is traded.
 */
function sender(): string {
  const name = S().inviteName;
  return name ? `invite:${name}` : "open";
}
/** The outbox notes of the reviewer this page is now: another reviewer's notes are never sent under this one's socket. */
export function mine(): OutboxEntry[] {
  const as = sender();
  return outbox.filter((o) => o.as === as);
}

/** The composer's outbox notices: a rate-limit wait (a Badge with a countdown) and the unsaved-copy warning, each while it holds. */
function showOutboxNotice(): void {
  set({ rateLimit, outboxUnsaved });
}

/**
 * Sends an outbox note now, or, while it waits out `retryAfter`, once its deadline passes. One
 * timer per note: a reconnect or a second refusal never schedules an earlier or a second send.
 */
export function sendWhenDue(entry: OutboxEntry): void {
  const wait = (entry.retryAt ?? 0) - Date.now();
  if (wait <= 0) {
    delete entry.retryAt;
    sync?.send(entry.m);
    return;
  }
  if (retryTimers.has(entry)) return;
  retryTimers.set(
    entry,
    window.setTimeout(() => {
      retryTimers.delete(entry);
      if (outbox.includes(entry) && entry.as === sender()) sendWhenDue(entry);
    }, wait),
  );
}

/**
 * The service takes messages and annotations only (NoteItem): a button press goes as a message,
 * a render issue as an annotation on its statement. Fields the frame gave as anything but strings are dropped.
 */
function toNoteItem(item: QueueItem): NoteItem {
  if (item.kind === "message") return { kind: "message", text: str(item.text) };
  if (item.kind === "action")
    return {
      kind: "message",
      text: [str(item.message), item.form ? flatForm(item.form).join(" · ") : ""]
        .filter(Boolean)
        .join(" · "),
    };
  const out: NoteAnnotation = { kind: "annotation" };
  const target = item.kind === "render-error" ? item.statement : item.target;
  if (typeof target === "string" && target) out.target = target;
  for (const k of ["component", "selection", "excerpt", "note"] as const) {
    const v = item[k];
    if (typeof v === "string" && v) out[k] = v;
  }
  if (item.kind === "render-error" && typeof item.message === "string") out.excerpt = item.message;
  // v3: the edit rides on the annotation; `note` also says it in words for readers before v3.
  if (item.kind === "edit") {
    const [old, next] = [str(item.old), str(item.new)];
    const comment = str(item.note);
    out.excerpt = old;
    out.note = `Replace the excerpt with exactly:\n${next}${comment ? `\n\nComment: ${comment}` : ""}`;
    out.edit = comment ? { new: next, note: comment } : { new: next };
  }
  if (Array.isArray(item.path))
    out.path = item.path.filter((p): p is string => typeof p === "string");
  const d = item.detail;
  if (d && typeof d === "object") {
    const detail: NonNullable<NoteAnnotation["detail"]> = {};
    for (const k of ["part", "row", "column"] as const)
      if (typeof d[k] === "string") detail[k] = d[k];
    if (Number.isInteger(d.rowIndex)) detail.rowIndex = d.rowIndex as number;
    if (Object.keys(detail).length) out.detail = detail;
  }
  return out;
}

/** How the composer names a note of the Send: its place in the queue and the start of its words, or the note box. */
function noteName(item: QueueItem, index: number, queued: number): string {
  if (index >= queued) return "The note in the box";
  const words = str(item.kind === "message" ? item.text : item.note) || str(itemQuote(item));
  const line = words.replace(/\s+/g, " ").trim();
  return line ? `Note ${index + 1} ("${clip(line, 40)}")` : `Note ${index + 1}`;
}

/**
 * Hosted: queues the Send as `addNote` mutations, as many as keep each within what the service takes, and sends them
 * if the socket is open. Each has its own key and settles on its own ack, so one that fails puts back only its own
 * notes. A note too long to send even alone stays (in the queue, or in the box), named in the composer; the others go.
 * `items` is the queue in order, then the note in the box when there is one.
 */
export function sendHosted(items: QueueItem[]): void {
  const { lockout, canWrite, inviteName, viewerName, queue, noteItemsBytes } = S();
  if (lockout || !canWrite || inviteName === undefined) return;
  // Only an unlisted page without an invite takes a self-declared name; an invite names its reviewer.
  if (inviteName === null && !viewerName) return void set({ askName: true });
  const { batches, tooBig } = packNotes(items.map(toNoteItem), noteItemsBytes);
  const as = sender();
  const sent = batches.map((batch): OutboxEntry => {
    const args: AddNoteArgs =
      inviteName === null ? { items: batch, name: viewerName } : { items: batch };
    return { m: mutation("addNote", args, { clientId: CLIENT, n: ++clientN }), at: Date.now(), as };
  });
  outbox.push(...sent);
  // Saved before the first send: a reload in between re-sends every batch under its own key, so none is lost or doubled.
  if (sent.length) outboxUnsaved = !SS.set(outboxKey, outbox);
  for (const o of sent) sync?.send(o.m);
  const kept = new Set(tooBig.map((t) => t.index));
  setQueue(queue.filter((_, i) => kept.has(i)));
  const refused = tooBig.map(
    (t) =>
      `${noteName(items[t.index], t.index, queue.length)} is too long to send: ${t.bytes} bytes, the limit is ${noteItemsBytes}.`,
  );
  const others = sent.length ? "; the other notes were sent" : "";
  const composerError = refused.length
    ? `${refused.join(" ")} Shorten ${refused.length > 1 ? "them" : "it"}${others}.`
    : "";
  set({
    ...(kept.has(queue.length) ? {} : { draft: "" }),
    composerError,
    composerRetry: false,
    composerSignIn: false,
  });
  showOutboxNotice();
  refreshPending();
}

/** Hosted owner: releases or discards a held note over the page socket. Not kept for a re-send; an ack error shows in `settle`. */
export function sendOwnerAction(name: "releaseNote" | "discardNote", note: string): void {
  sync?.send(mutation(name, { note }, { clientId: CLIENT, n: ++clientN }));
}

/**
 * An ack settles one queued note. `rate_limited` keeps it in the outbox and sends the same mutation
 * again after `retryAfter` (the service does not store that answer). Any other error puts its items
 * back in the queue to be edited and sent again.
 */
export function settle(ack: AckFrame): void {
  const i = outbox.findIndex((o) => o.m.clientId === ack.clientId && o.m.n === ack.n);
  if (i < 0) {
    // Not a note of the outbox: a release or discard the service refused.
    if (ack.error) set({ composerError: ack.error.message });
    return;
  }
  if (ack.error?.code === "rate_limited") {
    const entry = outbox[i];
    const wait = Math.max(1, ack.error.retryAfter ?? 5);
    // The deadline is saved with the note, so a reconnect or a reload waits it out too.
    entry.retryAt = Date.now() + wait * 1000;
    outboxUnsaved = !SS.set(outboxKey, outbox);
    rateLimit = entry.retryAt;
    showOutboxNotice();
    sendWhenDue(entry);
    return;
  }
  const [done] = outbox.splice(i, 1);
  // Saved again, or every note acked: nothing is left to lose on a reload.
  const saved = SS.set(outboxKey, outbox);
  if (outboxUnsaved && (saved || !outbox.length)) outboxUnsaved = false;
  if (!outbox.some((o) => o.retryAt)) rateLimit = null;
  showOutboxNotice();
  if (ack.error) {
    // An edit comes back as an edit, not as the annotation it was sent as.
    for (const item of done.m.args.items)
      addToQueue({ ...editOfAnnotation(item as QueueItem, S().revision) });
    const signedOut = ack.error.code === "forbidden" && !!SIGN_IN;
    set({
      composerError: signedOut
        ? "Not sent: sign in to write notes on this page. Your notes are kept."
        : `Couldn't send: ${ack.error.message}. Your notes are back in the queue.`,
      composerRetry: !signedOut,
      composerSignIn: signedOut,
    });
  }
  refreshPending();
}

/** The Conversation shows the notes still waiting for their ack; call this after the outbox or the reviewer changes. */
export function refreshPending(): void {
  const pending = mine();
  // The countdown is this reviewer's: a note of theirs still waiting out a rate limit (another reviewer's is not).
  const now = Date.now();
  rateLimit = pending.reduce<number | null>(
    (latest, o) => (o.retryAt && o.retryAt > now && o.retryAt > (latest ?? 0) ? o.retryAt : latest),
    null,
  );
  set({ pending, rateLimit, outboxUnsaved });
}
