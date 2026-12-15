// The Conversation: what the agent said, the notes that were sent (with their delivery receipts), the page's render
// issues, and for the owner the agent runs. It follows the newest entry unless the reader has scrolled up.
import { useEffect, useLayoutEffect, useRef } from "react";
import type { ReactElement } from "react";
import { fmtTime } from "./review-format.ts";
import { HOSTED, OWNER } from "./review-env.ts";
import { useNow } from "./review-hooks.ts";
import { Item } from "./review-item.tsx";
import { Markdown } from "./review-markdown.tsx";
import { editOfAnnotation, sentNoteId } from "./review-note-marks.ts";
import { addToQueue } from "./review-notes.ts";
import { heldAction } from "./review-send.ts";
import { loadEarlier } from "./review-transcript.ts";
import { readOnly, useReview } from "./review-store.ts";
import type { Entry, QueueItem, RunMark } from "./review-types.ts";
import { Button } from "@/chrome/ui/button";
import { ScrollArea } from "@/chrome/ui/scroll-area";
import { Skeleton } from "@/chrome/ui/skeleton";

/** "You" for the viewer's own notes, otherwise the author's name; the owner's notes read "Owner" to a reviewer. */
function whoLabel(entry: Entry, viewerName: string): string {
  if (OWNER) return entry.author || "You";
  return entry.author === viewerName ? "You" : entry.author || "Owner";
}

/** How long ago, as the log's meta line says it: "now", "12m", "3h", "2d". */
function short(at: number, now: number): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return "now";
  if (min < 60) return `${min}m`;
  if (min < 48 * 60) return `${Math.floor(min / 60)}h`;
  return `${Math.floor(min / 1440)}d`;
}

/** The meta line's time: short, with the time of day on hover. */
function When({ at }: { at: number }): ReactElement {
  const now = useNow();
  return (
    <time dateTime={new Date(at).toISOString()} title={fmtTime(at)}>
      {short(at, now)}
    </time>
  );
}

/** A round initial for whoever wrote it: the agent in the accent, you in grey, others in a colour of their name. */
function Avatar({ name, agent }: { name: string; agent?: boolean }): ReactElement {
  const tone = agent
    ? " agent"
    : name === "You"
      ? ""
      : [...name].reduce((n, c) => n + c.charCodeAt(0), 0) % 2
        ? " b"
        : " c";
  return (
    <span className={`msg-av${tone}`} aria-hidden="true">
      {(name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
}

/** Where a sent note is, as a chip in its meta line; the longer story is its title. */
function Receipt({ entry }: { entry: Entry }): ReactElement | null {
  const presence = useReview((s) => s.presence);
  const wake = useReview((s) => s.wake);
  const unread = useReview((s) => s.unread);
  const viewerName = useReview((s) => s.viewerName);
  const hostedOwner = useReview((s) => s.hostedOwner);
  const chip = (label: string, title: string, tone = ""): ReactElement => (
    <span className={`receipt chip${tone ? ` ${tone}` : ""}`} title={title}>
      {label}
    </span>
  );
  // Hosted notes have no delivery receipts: the owner's agent sees them after a sync.
  if (HOSTED) {
    if (entry.pending) return chip("Sending…", "Sending…", "queued");
    if (hostedOwner && !entry.held) return chip("Sent", "Sent to the agent");
    if (!hostedOwner)
      return entry.author === viewerName ? chip("Sent", "Sent to the page owner") : null;
  }
  if (entry.held)
    return OWNER || hostedOwner
      ? chip("Held for you", "Held · not sent to the agent", "held")
      : chip("Held for the owner", "Waiting for the owner to send it on", "held");
  if (entry.doneAt) return chip("Done", `Done ${fmtTime(entry.doneAt)}`, "seen");
  if (entry.workAt) return chip("Working", `Working since ${fmtTime(entry.workAt)}`, "working");
  if (entry.seenAt)
    return chip(
      "Seen",
      entry.seenBy
        ? `Delivered to ${entry.seenBy} ${fmtTime(entry.seenAt)}`
        : `Seen ${fmtTime(entry.seenAt)}`,
      "seen",
    );
  if (wake?.state === "busy") return chip("Queued", "Queued · agent busy", "queued");
  return chip(
    "Sent",
    presence === "listening" || wake?.state === "idle"
      ? "Sent to the agent"
      : unread
        ? `Waiting for the agent (${unread} not answered yet)`
        : "Waiting for the agent",
  );
}

function Issues(): ReactElement | null {
  const parser = useReview((s) => s.parserErrors);
  const runtime = useReview((s) => s.runtimeErrors);
  const sent = useReview((s) => OWNER && s.renderReport === "sent");
  const locked = useReview(readOnly);
  const issues = [...parser, ...runtime];
  if (!issues.length) return null;
  return (
    <div className="issues">
      <div className="issues-head">
        {`Render issues (${issues.length})${sent ? " · sent to the agent" : ""}`}
      </div>
      {issues.slice(0, 8).map((err, i) => (
        <div className="issue" key={i}>
          <div className="issue-text">
            {err.statementId ? <code>{err.statementId}</code> : null} {err.message}
          </div>
          {/* Once the owner's page has sent it to the agent (reportRenderErrors), there is nothing to queue. */}
          {locked || sent ? null : (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() =>
                addToQueue({
                  kind: "render-error",
                  statement: err.statementId,
                  target: err.statementId,
                  message: err.message,
                  note: "Fix this render error.",
                })
              }
            >
              Queue fix
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

function RunRow({ mark }: { mark: RunMark }): ReactElement {
  return (
    <div className={`run-mark ${mark.tone}`}>
      <span>{mark.text}</span>
      <time>{fmtTime(mark.at)}</time>
    </div>
  );
}

function Message({ entry }: { entry: Entry }): ReactElement | null {
  const viewerName = useReview((s) => s.viewerName);
  const hostedOwner = useReview((s) => s.hostedOwner);
  if (entry.role === "agent")
    return (
      <div className="msg agent">
        <Avatar name="Agent" agent />
        <div className="msg-body">
          <div className="msg-meta">
            <b className="who">Agent</b>
            <When at={entry.at} />
          </div>
          <Markdown source={entry.text} />
        </div>
      </div>
    );
  const n = entry.items?.length ?? 0;
  const who = whoLabel(entry, viewerName);
  // A held note's owner releases it to the agent, or discards it.
  const release = !!entry.held && (OWNER || hostedOwner);
  return (
    <>
      {/* A Done is an empty final batch: it has no bubble, only the line below. */}
      {n || !entry.end ? (
        <div className={`msg user${entry.held ? " held" : ""}`}>
          <Avatar name={who} />
          <div className="msg-body">
            <div className="msg-meta">
              <b className="who">{who}</b>
              <When at={entry.at} />
              {n > 1 ? <span>{`${n} notes`}</span> : null}
              <Receipt entry={entry} />
            </div>
            {(entry.items || []).map((item, i) => (
              <Item key={i} item={item} held={!!entry.held} noteId={sentNoteId(entry.id, i)} />
            ))}
            {release ? (
              <div className="msg-acts">
                <Button
                  size="xs"
                  type="button"
                  variant="outline"
                  onClick={() => void heldAction("release", [entry.id])}
                >
                  Release
                </Button>
                <Button
                  size="xs"
                  type="button"
                  variant="ghost"
                  onClick={() => void heldAction("discard", [entry.id])}
                >
                  Discard
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {entry.end ? (
        <div className="final-note" title={fmtTime(entry.at)}>
          {OWNER
            ? "You told the agent this was your last note. Notes you add later wait until an agent checks."
            : "The owner told the agent this was their last note. Notes added later wait until an agent checks."}
        </div>
      ) : null}
    </>
  );
}

const nearEnd = (el: HTMLElement): boolean => el.scrollHeight - el.scrollTop - el.clientHeight < 40;

export function Log({ inert }: { inert?: boolean }): ReactElement {
  const s = useReview();
  const root = useRef<HTMLDivElement>(null);
  const viewport = (): HTMLElement | null =>
    root.current?.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]') ?? null;
  // What the reader was looking at, kept as the reader scrolls: following the newest entry, or a distance from the end.
  const follow = useRef(true);
  const fromEnd = useRef(0);
  useEffect(() => {
    const vp = viewport();
    if (!vp) return;
    const onScroll = (): void => {
      follow.current = nearEnd(vp);
      fromEnd.current = vp.scrollHeight - vp.scrollTop;
    };
    vp.addEventListener("scroll", onScroll, { passive: true });
    return () => vp.removeEventListener("scroll", onScroll);
  }, []);

  const entries = s.pending.length
    ? [
        ...s.transcript,
        ...s.pending.map((o): Entry => ({
          id: `out:${o.m.clientId}:${o.m.n}`,
          role: "user",
          author: s.viewerName,
          items: o.m.args.items.map((it) => editOfAnnotation(it as QueueItem, s.revision)),
          at: o.at,
          pending: true,
        })),
      ]
    : s.transcript;
  // The owner's run marks sit among the entries by time; with older entries not loaded yet, older marks wait too.
  const since = s.more ? (entries[0]?.at ?? 0) : 0;
  const marks = OWNER ? Object.values(s.runMarks).filter((m) => m.at >= since) : [];
  const rows: (Entry | RunMark)[] = marks.length
    ? [...entries, ...marks].sort((a, b) => a.at - b.at)
    : entries;
  const heldIds = OWNER || s.hostedOwner ? s.transcript.filter((e) => e.held).map((e) => e.id) : [];
  const count = rows.length + s.queue.length;

  const last = useRef({ count, first: entries[0]?.id });
  useLayoutEffect(() => {
    const vp = viewport();
    if (!vp) return;
    const prev = last.current;
    last.current = { count, first: entries[0]?.id };
    if (
      prev.first !== undefined &&
      entries[0]?.id !== prev.first &&
      entries.some((e) => e.id === prev.first)
    )
      // Older entries were put in front: the reader stays where they were.
      vp.scrollTop = vp.scrollHeight - fromEnd.current;
    else if (follow.current || count !== prev.count) vp.scrollTop = vp.scrollHeight;
    fromEnd.current = vp.scrollHeight - vp.scrollTop;
  });
  // The sheet on a phone slides in: the latest once it has.
  useEffect(() => {
    if (!s.sheetOpen) return;
    const t = window.setTimeout(() => {
      const vp = viewport();
      if (vp) vp.scrollTop = vp.scrollHeight;
    }, 50);
    return () => window.clearTimeout(t);
  }, [s.sheetOpen]);

  // What the header counts: the notes and replies the log shows (a Done has no bubble).
  const shown = entries.filter((e) => e.role === "agent" || e.items?.length || !e.end).length;
  return (
    <>
      <div className="notes-head" inert={inert}>
        <h3>Notes</h3>
        {shown ? <span className="notes-count">{shown}</span> : null}
      </div>
      <ScrollArea className="log" ref={root} inert={inert}>
        <div className="log-body" aria-busy={!s.loaded}>
          <Issues />
          {s.more ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="load-earlier"
              onClick={() => void loadEarlier()}
            >
              Load earlier messages
            </Button>
          ) : null}
          {!s.loaded ? (
            <div className="log-loading" role="status" aria-label="Loading the conversation">
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-4 w-1/2" />
            </div>
          ) : null}
          {s.loaded && !entries.length ? (
            <div className="empty">
              <strong>{s.canWrite ? "Nothing sent yet" : "No notes yet"}</strong>
              <p>
                {!s.canWrite
                  ? "Notes the author releases show up here."
                  : `Select some text and press Annotate, or turn on Annotate at the top and click a card, a table cell, a box in a diagram or a line of a diff; say what should change. Notes wait below until you send them together, ${HOSTED ? "and the page owner gets them." : "and the agent changes only the parts you pointed at."}`}
              </p>
            </div>
          ) : null}
          {rows.map((row) =>
            "tone" in row ? (
              <RunRow key={`${row.id}:${row.tone === "start" ? "start" : "end"}`} mark={row} />
            ) : (
              <Message key={row.id} entry={row} />
            ),
          )}
          {/* One held note has its own Release and Discard; with more, both for all of them at once. */}
          {heldIds.length > 1 ? (
            <div className="held-bar">
              <span>{`${heldIds.length} held from teammates`}</span>
              <Button
                size="xs"
                type="button"
                variant="outline"
                onClick={() => void heldAction("release", heldIds)}
              >
                Release all
              </Button>
              <Button
                size="xs"
                type="button"
                variant="ghost"
                onClick={() => void heldAction("discard")}
              >
                Discard all
              </Button>
            </div>
          ) : null}
        </div>
      </ScrollArea>
    </>
  );
}
