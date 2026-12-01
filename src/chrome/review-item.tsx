// One note: the part it points at, what it quotes, and the text. The queue shows them editable; the Conversation
// shows them as they were sent (and, held, as the agent would receive them).
import { Component, useEffect, useRef } from "react";
import type { ReactElement, ReactNode } from "react";
import { str } from "./review-env.ts";
import { anchorLabel, flatForm, itemQuote, removeFromQueue, saveEdit } from "./review-notes.ts";
import { post } from "./review-bridge.ts";
import { isNarrow, set, setSheet, useReview } from "./review-store.ts";
import type { QueueItem } from "./review-types.ts";
import { Button } from "@/chrome/ui/button";
import { Textarea } from "@/chrome/ui/textarea";

/** One bad item shows a marker instead of taking the whole panel down. */
class ItemBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override render(): ReactNode {
    return this.state.failed ? (
      <div className="item">
        <div className="note">This note could not be displayed.</div>
      </div>
    ) : (
      this.props.children
    );
  }
}

function Anchor({ item }: { item: QueueItem }): ReactElement | null {
  const a = anchorLabel(item);
  if (!a.text) return null;
  const reveal = item.kind === "annotation" || item.kind === "render-error";
  const parts = (
    <>
      <span className="anchor-icon">{a.icon}</span>
      <span className="anchor-text">{a.text}</span>
      {a.sub ? <span className="anchor-sub">{a.sub}</span> : null}
    </>
  );
  // Only an annotation or a render error has something to show in the page: the rest is a label, not a button.
  if (!reveal) return <span className="anchor">{parts}</span>;
  return (
    <Button
      type="button"
      variant="ghost"
      className="anchor h-auto justify-start whitespace-normal"
      title={item.kind === "annotation" ? "Show in the page" : ""}
      onClick={() => {
        post({ type: "reveal", id: item.target || item.statement });
        if (isNarrow()) setSheet(false);
      }}
    >
      {parts}
    </Button>
  );
}

/** An annotation's quoted part, with a bar at its left: a click shows the part in the page. */
function Quote({
  item,
  text,
  full,
  mono,
}: {
  item: QueueItem;
  text: string;
  full?: boolean;
  mono?: boolean;
}): ReactElement | null {
  if (!text) return null;
  return (
    <button
      type="button"
      className={`item-quote${full ? " full" : ""}${mono ? " mono" : ""}`}
      title="Show in the page"
      onClick={() => {
        post({ type: "reveal", id: item.target || item.statement });
        if (isNarrow()) setSheet(false);
      }}
    >
      {text}
    </button>
  );
}

/**
 * The note's text, edited in place: Enter saves, Escape drops the change, leaving the editor saves. A note's editor
 * has Remove (its row has only Edit); an edit's comment has none, since its row keeps Remove.
 */
function Edit({ item, text }: { item: QueueItem; text: string }): ReactElement {
  const ref = useRef<HTMLTextAreaElement>(null);
  const cancelled = useRef(false);
  const n = useReview((s) => s.queue.findIndex((q) => q.qid === item.qid) + 1);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div
      className="edit-box"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        cancelled.current = true;
        set({ editing: null });
      }}
      // Focus moving to Remove stays in the editor; anywhere else saves.
      onBlur={(e) => {
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
        if (!cancelled.current && ref.current) saveEdit(item.qid, ref.current.value);
      }}
    >
      <Textarea
        ref={ref}
        className="edit min-h-0 text-[length:var(--fs)] max-xs:text-[16px]"
        rows={2}
        aria-label="Edit the note"
        placeholder={item.kind === "edit" ? "Add a comment (optional)" : undefined}
        defaultValue={text}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            saveEdit(item.qid, e.currentTarget.value);
          }
        }}
      />
      {item.kind === "edit" || !n ? null : (
        <div className="edit-acts">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="edit-remove"
            aria-label={`Remove note ${n}`}
            // A click keeps the focus in the box, so leaving it does not save first.
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => {
              cancelled.current = true;
              set({ editing: null });
              removeFromQueue(item.qid);
            }}
          >
            Remove
          </Button>
        </div>
      )}
    </div>
  );
}

/** A queued edit's comment, as a field: a click (or Edit from the page) opens it in place. */
function Comment({ item, text }: { item: QueueItem; text: string }): ReactElement {
  return (
    <button
      type="button"
      className={`cmt${text ? " filled" : ""}`}
      onClick={() => set({ editing: item.qid ?? null })}
    >
      {text || "Add a comment (optional)"}
    </button>
  );
}

function ItemView({
  item,
  queued,
  held,
  noteId,
}: {
  item: QueueItem;
  queued?: boolean;
  held?: boolean;
  noteId?: string;
}): ReactElement {
  const editing = useReview((s) => queued === true && s.editing === item.qid);
  const older = useReview(
    (s) =>
      queued === true &&
      item.kind === "edit" &&
      typeof item.revision === "number" &&
      item.revision < s.revision,
  );
  // What the agent receives on release: within the path above the leaf, the whole detail, the whole quote.
  const within =
    held && item.kind === "annotation"
      ? (Array.isArray(item.path) ? item.path : [])
          .slice(0, -1)
          .filter((p) => typeof p === "string" && p !== "root")
      : [];
  const quote = str(itemQuote(item));
  const text = (item.kind === "message" ? item.text : item.note) ?? "";
  const a = anchorLabel(item);
  const part = [a.text, a.sub].filter(Boolean).join(" · ");
  // A held note shows what the agent receives on release: the whole quote.
  const shown = held || quote.length <= 260 ? quote : `${quote.slice(0, 259)}…`;
  return (
    <div className={`item kind-${item.kind}${queued ? " q" : ""}`} data-note={noteId}>
      {item.kind === "edit" ? (
        <div className="item-head">
          <span className="chip edit">Edit</span>
          {part ? <span className="item-part">{part}</span> : null}
        </div>
      ) : item.kind === "annotation" ? (
        // The quoted part is what the note points at; it shows the part in the page. Without a quote, the part's name.
        <Quote item={item} text={shown || part} full={held} mono={!shown} />
      ) : (
        <Anchor item={item} />
      )}
      {within.length ? <div className="anchor-sub">{`within ${within.join(" > ")}`}</div> : null}
      {held && item.kind === "annotation" && item.detail && typeof item.detail === "object" ? (
        <div className="anchor-sub">{flatForm(item.detail).join(" · ")}</div>
      ) : null}
      {quote && item.kind !== "annotation" && item.kind !== "edit" ? (
        <blockquote className="item-quote full">{shown}</blockquote>
      ) : null}
      {item.kind === "edit" ? (
        <div className="edit-diff">
          <del>{str(item.old)}</del>
          <ins>{str(item.new)}</ins>
        </div>
      ) : null}
      {older ? <div className="anchor-sub stale">Made on an older version</div> : null}
      {editing ? (
        <Edit item={item} text={text} />
      ) : queued && item.kind === "edit" ? (
        <Comment item={item} text={text} />
      ) : text ? (
        <div className="note">{text}</div>
      ) : null}
    </div>
  );
}

export function Item(props: {
  item: QueueItem;
  queued?: boolean;
  held?: boolean;
  noteId?: string;
}): ReactElement {
  return (
    <ItemBoundary>
      <ItemView {...props} />
    </ItemBoundary>
  );
}
