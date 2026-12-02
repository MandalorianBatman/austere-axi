// Notes on the page: the notes the Conversation and the queue show go to the frame, which outlines the parts they
// point at; what a callout there asks for (Edit, Delete, Show in notes) comes back here, where the queue lives.
import { useEffect } from "react";
import { post } from "./review-bridge.ts";
import { OWNER, str, thisPage } from "./review-env.ts";
import { itemQuote, removeFromQueue } from "./review-notes.ts";
import { S, isNarrow, set, setPanelOpen, setSheet, useReview } from "./review-store.ts";
import type { ReviewState } from "./review-store.ts";
import type { Entry, NoteMark, NoteStatus, QueueItem } from "./review-types.ts";

/** The id a note has in the frame and in the panel (`data-note`): a queued note's is its qid. */
export const queuedNoteId = (qid: string | undefined): string => `q:${qid}`;
export const sentNoteId = (entryId: string, i: number): string => `${entryId}:${i}`;

function statusOf(entry: Entry): NoteStatus {
  if (entry.discarded) return "discarded";
  if (entry.doneAt) return "done";
  if (entry.pending) return "sending";
  if (entry.held) return "held";
  if (entry.workAt) return "working";
  if (entry.seenAt) return "seen";
  return "sent";
}

function authorOf(entry: Entry, viewerName: string): string | undefined {
  if (!entry.author) return OWNER ? undefined : "Owner";
  return entry.author === viewerName ? "You" : entry.author;
}

/**
 * A v3 text edit rides on an annotation (`excerpt` is the old text, `edit.new` the new). Back as a `kind: "edit"` item
 * it shows like a local one: the new text stays on the page and the card shows the diff, until the owner applies it.
 */
export function editOfAnnotation(item: QueueItem, revision: number): QueueItem {
  const edit = item.edit as { new?: unknown; note?: unknown } | undefined;
  // As the write schema (sync.ts newItem) takes an edit: a target, the old text, and a new text that is not blank or the same.
  if (
    item.kind !== "annotation" ||
    typeof edit?.new !== "string" ||
    !item.target ||
    !item.excerpt ||
    !edit.new.trim() ||
    edit.new === item.excerpt
  )
    return item;
  // The annotation's own `note` is the words for readers before v3: the edit's comment replaces it.
  return {
    kind: "edit",
    target: item.target,
    component: item.component,
    path: item.path,
    detail: item.detail,
    old: item.excerpt,
    new: edit.new,
    ...(typeof edit.note === "string" && edit.note ? { note: edit.note } : {}),
    revision,
  };
}

/** An edit counts while the page is on the revision it was made on: the agent's next version takes it away. */
function markOf(
  id: string,
  item: QueueItem,
  status: NoteStatus,
  revision: number,
  author?: string,
): NoteMark | null {
  if (!item || typeof item !== "object" || !item.target) return null;
  const edit = item.kind === "edit";
  if (!edit && item.kind !== "annotation") return null;
  if (edit && (item.revision !== revision || typeof item.old !== "string" || !item.new))
    return null;
  const d = item.detail ?? {};
  const piece: NoteMark["piece"] = {};
  if (typeof d.part === "string") piece.part = d.part;
  if (typeof d.row === "string") piece.row = d.row;
  if (typeof d.rowIndex === "number") piece.rowIndex = d.rowIndex;
  if (typeof d.column === "string") piece.column = d.column;
  const quote = edit ? "" : str(itemQuote(item));
  return {
    id,
    target: item.target,
    ...(Object.keys(piece).length ? { piece } : {}),
    ...(quote ? { quote } : {}),
    note: item.note ?? "",
    ...(edit ? { edit: { old: str(item.old), new: str(item.new) } } : {}),
    ...(author ? { author } : {}),
    status,
    queued: status === "queued",
  };
}

/** The annotations the viewer's log shows: sent ones (held, waiting for an ack, done), then the queue. */
export function noteMarks(
  s: Pick<ReviewState, "transcript" | "pending" | "queue" | "viewerName" | "revision">,
): NoteMark[] {
  const out: NoteMark[] = [];
  const add = (mark: NoteMark | null): void => {
    if (mark) out.push(mark);
  };
  for (const entry of Array.isArray(s.transcript) ? s.transcript : [])
    (Array.isArray(entry?.items) ? entry.items : []).forEach((item, i) =>
      add(
        markOf(
          sentNoteId(entry.id, i),
          item,
          statusOf(entry),
          s.revision,
          authorOf(entry, s.viewerName),
        ),
      ),
    );
  for (const o of Array.isArray(s.pending) ? s.pending : [])
    (Array.isArray(o?.m?.args?.items) ? o.m.args.items : []).forEach((item, i) =>
      add(
        markOf(
          sentNoteId(`out:${o.m.clientId}:${o.m.n}`, i),
          editOfAnnotation(item as QueueItem, s.revision),
          "sending",
          s.revision,
          "You",
        ),
      ),
    );
  for (const item of Array.isArray(s.queue) ? s.queue : [])
    add(markOf(queuedNoteId(item?.qid), item, "queued", s.revision));
  return out;
}

export function postNotes(): void {
  post({ type: "notes", notes: noteMarks(S()) });
}

/** The frame is told again whenever what the log shows changes. */
export function useNotesSync(): void {
  const transcript = useReview((s) => s.transcript);
  const pending = useReview((s) => s.pending);
  const queue = useReview((s) => s.queue);
  const viewerName = useReview((s) => s.viewerName);
  const revision = useReview((s) => s.revision);
  useEffect(postNotes, [transcript, pending, queue, viewerName, revision]);
}

function openNotes(): void {
  set({ panel: "notes" });
  if (isNarrow()) setSheet(true);
  else setPanelOpen(true);
}

/** A callout's button, as the frame reports it. The ids come from untrusted code: they only name notes the page holds. */
export function onNoteAction(action: unknown, id: unknown): void {
  if (typeof id !== "string" || id.length > 300) return;
  const qid = id.startsWith("q:") ? id.slice(2) : undefined;
  const s = S();
  const queued =
    !s.archived &&
    qid !== undefined &&
    Array.isArray(s.queue) &&
    s.queue.some((q) => q?.qid === qid);
  if (action === "edit" && queued) {
    set({ editing: qid });
    openNotes();
  } else if (action === "delete" && queued) {
    removeFromQueue(qid);
  } else if (action === "show") {
    openNotes();
    const page = thisPage();
    // The panel may have just opened: look once it has drawn, unless another page is shown by then.
    window.setTimeout(() => {
      if (!page.live()) return;
      const el = document.querySelector(`[data-note="${CSS.escape(id)}"]`);
      if (!el) return;
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      el.classList.remove("note-shown");
      void (el as HTMLElement).offsetWidth;
      el.classList.add("note-shown");
      window.setTimeout(() => el.classList.remove("note-shown"), 2400);
    }, 60);
  }
}
