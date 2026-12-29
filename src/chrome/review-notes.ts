// The notes waiting to be sent ("Ready to send"), and what a note says about the part it points at.
import { S, set, setQueue } from "./review-store.ts";
import { HOSTED, str } from "./review-env.ts";
import type { QueueItem } from "./review-types.ts";

/**
 * A note from the frame (untrusted), or one the page makes itself, joins the queue. `formName`: a press of that form's
 * button, which takes the place of the form's answer already waiting and keeps the comment written on it.
 */
export function addToQueue(raw: unknown, formName = ""): void {
  if (
    S().archived ||
    !raw ||
    typeof raw !== "object" ||
    typeof (raw as { kind?: unknown }).kind !== "string"
  )
    return;
  // Frame code is untrusted: the item is rendered here and saved to localStorage, so its text fields must be strings.
  const fields = raw as Record<string, unknown>;
  for (const k of [
    "target",
    "component",
    "note",
    "text",
    "selection",
    "excerpt",
    "message",
    "statement",
  ])
    if (k in fields) fields[k] = str(fields[k]);
  const item = raw as QueueItem;
  item.qid = `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  delete item.formName;
  if (formName) item.formName = formName;
  const queue = S().queue;
  const waiting = formName ? queue.find((q) => q.formName === formName) : undefined;
  if (waiting?.note) item.note = waiting.note;
  setQueue(waiting ? queue.map((q) => (q === waiting ? item : q)) : [...queue, item]);
}

/** The note box's text joins the queue, which this browser keeps: the page is about to be left. */
export function queueDraft(): void {
  const text = S().draft.trim();
  if (text) addToQueue({ kind: "message", text });
  set({ draft: "" });
}

export function removeFromQueue(qid: string | undefined): void {
  setQueue(S().queue.filter((q) => q.qid !== qid));
}

/** Edit saved: a message left empty goes away, an annotation keeps an empty note. */
export function saveEdit(qid: string | undefined, value: string): void {
  const item = S().queue.find((q) => q.qid === qid);
  const text = value.trim();
  set({ editing: null });
  if (!item) return;
  if (item.kind === "message" && !text) return removeFromQueue(qid);
  setQueue(
    S().queue.map((q) =>
      q.qid === qid ? (q.kind === "message" ? { ...q, text } : { ...q, note: text }) : q,
    ),
  );
}

/**
 * An edit from the frame (untrusted) joins the queue: text and names only, stamped with the revision the page is on
 * (the frame does not know it). Hosted pages only once the service knows edits; the caller sends the frame its notes again, so it shows what the queue holds.
 */
export function addEditToQueue(raw: unknown): void {
  const f: Record<string, unknown> = raw && typeof raw === "object" ? { ...raw } : {};
  const target = str(f.target);
  const [old, text] = [str(f.old), str(f.new)];
  if (
    (HOSTED && !S().hostedEdit) ||
    S().archived ||
    !target ||
    !old ||
    !text.trim() ||
    old === text
  )
    return;
  if (old.length > 20_000 || text.length > 20_000) return;
  const d: Record<string, unknown> =
    f.detail && typeof f.detail === "object" ? { ...f.detail } : {};
  const detail: NonNullable<QueueItem["detail"]> = {};
  for (const k of ["part", "row", "column"]) if (typeof d[k] === "string") detail[k] = d[k];
  if (Number.isInteger(d.rowIndex)) detail.rowIndex = d.rowIndex;
  addToQueue({
    kind: "edit",
    target,
    component: str(f.component),
    path: Array.isArray(f.path) ? f.path.filter((p) => typeof p === "string") : [],
    ...(Object.keys(detail).length ? { detail } : {}),
    old,
    new: text,
    revision: S().revision,
  });
}

export function anchorLabel(item: QueueItem): {
  icon: string;
  text: string | undefined;
  sub: string | undefined;
} {
  if (item.kind === "annotation" || item.kind === "edit")
    return { icon: "✎", text: item.target, sub: item.component };
  if (item.kind === "action") return { icon: "↗", text: item.message, sub: "button" };
  if (item.kind === "render-error")
    return { icon: "!", text: item.statement || "page", sub: "render issue" };
  return { icon: "", text: "", sub: "" };
}

export function flatForm(obj: object | null | undefined, prefix = ""): string[] {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(obj || {})) {
    if (v && typeof v === "object" && !Array.isArray(v)) parts.push(...flatForm(v, ""));
    else parts.push(`${prefix}${k}: ${Array.isArray(v) ? v.join(", ") : v}`);
  }
  return parts;
}

export function itemQuote(item: QueueItem): unknown {
  if (item.selection) return item.selection;
  if (item.detail?.part) {
    const part = item.detail.part;
    // A diagram node's text starts with its own name ("Postgres sessions table"): say it once.
    if (!item.excerpt) return part;
    if (typeof part === "string" && item.excerpt.startsWith(part)) return item.excerpt;
    return `${part}  ${item.excerpt}`;
  }
  if (item.detail?.column) {
    const where = [item.detail.row && `row ${item.detail.row}`, `column ${item.detail.column}`]
      .filter(Boolean)
      .join(", ");
    return item.excerpt ? `${item.excerpt}  (${where})` : where;
  }
  if (item.kind === "action" && item.form) return flatForm(item.form).join(" · ");
  if (item.kind === "render-error") return item.message;
  return item.excerpt || "";
}
