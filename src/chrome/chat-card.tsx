// A card inside a chat (chats-thread.tsx): one line when folded, and when open its body answered in place with the
// focused card's frame and the same drafts (card-answer.ts), so an answer sent here is the one the Cards view sends.
// A card that was answered shows as Sent, one line, until the owner opens it. A card that opens draws its body first,
// off to the side in the window, with its one line in its place, and takes its place in one step once the body has
// said how tall it is: it never shows empty and then changes size.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import { ChevronRight, X } from "lucide-react";
import type { HubCard } from "../shared/hub-api.ts";
import { KIND_LABEL, markDone, openExternal } from "./hub-cards.tsx";
import type { useDrafts } from "./hub-cards.tsx";
import {
  CardThread,
  Files,
  FocusFrame,
  openTerminalFor,
  results,
  sentLine,
} from "./card-focus.tsx";
import {
  DECLINE,
  defaultAction,
  draftFor,
  firstEmpty,
  isReady,
  offersDecline,
  waitingDecision,
  withNote,
  withState,
} from "./card-answer.ts";
import { DraftTag } from "./draft-tag.tsx";
import { PrLine } from "./pr-line.tsx";
import { since } from "./format.ts";
import { TaskKey } from "./task-key.tsx";

/** What a folded card says on its line: where it stands with the owner. */
export function cardStanding(c: HubCard): string {
  if (c.draft) return "being written";
  if (c.state === "sent") return "Sent";
  if (c.state === "done") return "done";
  if (c.kind === "note") return "note";
  return "waits on you";
}

/** Whether the card asks the owner for something and has not been answered. */
export const waitsOnYou = (c: HubCard): boolean =>
  c.state === "open" && c.kind !== "note" && !c.draft;

/** Longest a card waits for its body to draw before it opens regardless (a frame that never loaded). */
const DRAW_WAIT_MS = 4000;

export function FoldedCard({
  card: c,
  onOpen,
}: {
  card: HubCard;
  onOpen(c: HubCard): void;
}): ReactElement {
  const standing = cardStanding(c);
  return (
    <button
      type="button"
      className={`ch-card k-${c.kind}${c.state === "sent" ? " sent" : ""}${c.state === "done" ? " idle" : ""}`}
      data-card={c.id}
      aria-expanded="false"
      onClick={() => onOpen(c)}
    >
      <span className="cc-kind">{KIND_LABEL[c.kind]}</span>
      {c.task_key ? <TaskKey name={c.task_key} /> : null}
      <span className="ttl">{c.title}</span>
      <span className="st">{standing}</span>
      <ChevronRight className="go" aria-hidden="true" />
    </button>
  );
}

export function OpenInlineCard({
  card: c,
  answers,
  onFold,
  onShown,
  scroller,
}: {
  card: HubCard;
  answers: ReturnType<typeof useDrafts>;
  /** The card has taken its place in the chat, drawn. */
  onShown?: () => void;
  /** The owner can close it by hand; absent when it is open because it is the one that waits. */
  onFold?: () => void;
  /** The element that scrolls the chat. */
  scroller(): Element | null;
}): ReactElement {
  const draft = draftFor(answers.drafts, c);
  const [annotating, setAnnotating] = useState(false);
  const [sending, setSending] = useState(false);
  const [terminal, setTerminal] = useState<{ text: string; had: number } | null>(null);
  const running = useRef(false);
  // A plain body has no frame to wait for.
  const [placed, setPlaced] = useState(!!c.body_default);
  const section = useRef<HTMLElement>(null);
  const focusQuestion = useRef<((key: string) => void) | null>(null);
  const outline = useRef<((ids: string[]) => void) | null>(null);
  const writing = !!c.draft;
  const asks = c.kind !== "note";
  const actions = c.actions.slice(0, 4);
  const update = (d: Partial<typeof draft>) => answers.setDraft(c, (x) => ({ ...x, ...d }));
  const loading = !c.body_default && !draft.questions;
  const waitsForAnswers = (label: string) =>
    label === defaultAction(c)?.label && draft.action !== label;
  const pick = (label: string) => {
    if (waitsForAnswers(label)) {
      if (loading) return;
      const empty = firstEmpty(draft);
      if (empty) return focusQuestion.current?.(empty.key);
    }
    update({ action: draft.action === label ? null : label });
  };
  const sendNow = async () => {
    if (sending) return;
    setSending(true);
    await answers.sendAnswers([c.id]);
    setSending(false);
  };
  // Off to the side at the width of the card's line, so the body is laid out as it will be; unseen, so unreachable.
  useLayoutEffect(() => {
    const el = section.current;
    const row = el?.previousElementSibling;
    if (placed || !el || !row) return;
    el.style.width = `${row.getBoundingClientRect().width}px`;
    el.inert = true;
    return () => {
      el.style.width = "";
      el.inert = false;
    };
  }, [placed]);
  useEffect(() => {
    if (placed) return;
    let late: ReturnType<typeof setTimeout> | undefined;
    // A hidden tab draws no frame: the wait runs while the tab is shown and starts over on each showing.
    const wait = () => {
      clearTimeout(late);
      if (document.visibilityState !== "hidden")
        late = setTimeout(() => setPlaced(true), DRAW_WAIT_MS);
    };
    document.addEventListener("visibilitychange", wait);
    wait();
    return () => {
      document.removeEventListener("visibilitychange", wait);
      clearTimeout(late);
    };
  }, [placed]);
  const shown = useRef(onShown);
  shown.current = onShown;
  useLayoutEffect(() => {
    if (placed) shown.current?.();
  }, [placed]);
  const sentAnswer = c.state === "sent" && c.answer;
  const read = c.answer_read;
  return (
    <>
      {placed ? null : <FoldedCard card={c} onOpen={() => {}} />}
      <section
        ref={section}
        className={`ch-card-open k-${c.kind}${placed ? "" : " arriving"}`}
        data-card={c.id}
        aria-label={`${KIND_LABEL[c.kind]}: ${c.title}`}
      >
        <header>
          <span className="cc-kind">{KIND_LABEL[c.kind]}</span>
          {c.task_key ? <TaskKey name={c.task_key} /> : null}
          <span className="ttl">{c.title}</span>
          <DraftTag card={c} />
          <span className="st">{cardStanding(c)}</span>
          {c.url && c.url.toLowerCase() !== c.pr?.url && /^(https?|mailto):/i.test(c.url) ? (
            <a href={c.url} target="_blank" rel="noopener noreferrer">
              Open link
            </a>
          ) : null}
          <time dateTime={new Date(c.updated_at).toISOString()}>{since(c.updated_at)}</time>
          {onFold ? (
            <button type="button" className="btn sm ghost" aria-expanded="true" onClick={onFold}>
              Fold
            </button>
          ) : null}
        </header>
        {c.body_default ? (
          c.text && c.text.trim() !== c.title.trim() ? (
            <p className="ch-card-text">{c.text}</p>
          ) : null
        ) : (
          <div className="ch-card-body">
            <FocusFrame
              key={c.id}
              card={c}
              draft={draft}
              annotating={annotating}
              onState={(state, field) => answers.setDraft(c, (d) => withState(d, state, field))}
              onNote={(n) => answers.setDraft(c, (d) => withNote(d, n, writing))}
              onAction={(label) => {
                if (!writing) update({ action: label });
              }}
              // The keys of the focused card (J, K, Ctrl+1) belong to that view: here the buttons are the way.
              onKey={() => {}}
              onToggle={() => setAnnotating((a) => !a)}
              onTerminal={(command) => {
                // One window for a double click; the line is over once the terminal's own result is in the thread.
                if (running.current) return;
                running.current = true;
                const had = results(c);
                setTerminal({ text: "Opening a terminal…", had });
                void openTerminalFor(c, command).then((text) => {
                  running.current = false;
                  setTerminal({ text, had });
                });
              }}
              openUrl={openExternal}
              onQuestions={(questions) => answers.setDraft(c, (d) => ({ ...d, questions }))}
              focusRef={focusQuestion}
              outline={c.since_changed ?? []}
              outlineRef={outline}
              onDrawn={() => setPlaced(true)}
              scroller={scroller}
            />
          </div>
        )}
        {c.pr ? <PrLine pr={c.pr} /> : null}
        <Files card={c} />
        {terminal && results(c) === terminal.had ? (
          <p className="ch-sent" role="status">
            {terminal.text}
          </p>
        ) : null}
        {draft.notes.length ? (
          <ul className="ch-card-notes" aria-label="Your notes">
            {draft.notes.map((n, i) => (
              <li key={i}>
                {n.quote ? <q>{n.quote}</q> : null}
                <span>{n.note}</span>
                <button
                  type="button"
                  aria-label="Remove note"
                  onClick={() => update({ notes: draft.notes.filter((_, j) => j !== i) })}
                >
                  <X aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {c.thread.length || c.revisions?.length ? (
          <CardThread card={c} onParts={(ids) => outline.current?.(ids)} />
        ) : null}
        {c.state !== "sent" && c.state !== "done" ? (
          <footer>
            {asks ? (
              <label className="ch-reply">
                <span className="sr-only">Reply</span>
                <textarea
                  rows={1}
                  placeholder={
                    c.kind === "decision" || c.kind === "plan"
                      ? "Your answer, in words"
                      : "Anything to add?"
                  }
                  value={draft.reply}
                  disabled={writing}
                  onChange={(e) => update({ reply: e.target.value })}
                />
              </label>
            ) : null}
            <span className="grow" />
            {asks ? (
              <button
                type="button"
                className="btn sm"
                aria-pressed={annotating && !writing}
                disabled={writing}
                onClick={() => setAnnotating((a) => !a)}
              >
                Annotate
              </button>
            ) : null}
            {offersDecline(c) ? (
              <button
                type="button"
                className="btn sm"
                aria-pressed={draft.action === DECLINE}
                onClick={() => update({ action: draft.action === DECLINE ? null : DECLINE })}
              >
                {DECLINE}
              </button>
            ) : !waitingDecision(c) ? (
              // Put away without answering.
              <button type="button" className="btn sm" onClick={() => void markDone(c.id)}>
                Done
              </button>
            ) : null}
            {actions.map((a) => (
              <button
                key={a.label}
                type="button"
                className="btn sm"
                aria-pressed={draft.action === a.label}
                disabled={writing || (loading && waitsForAnswers(a.label))}
                onClick={() => pick(a.label)}
              >
                {a.label}
              </button>
            ))}
            {/* A note asks nothing, but words left on its text are sent like any answer. */}
            {asks || isReady(draft, c) ? (
              <button
                type="button"
                className="btn sm ink"
                disabled={!isReady(draft, c) || sending}
                onClick={() => void sendNow()}
              >
                Send
              </button>
            ) : null}
          </footer>
        ) : sentAnswer && c.thread.every((m) => m.who === "terminal") ? (
          <p className="ch-sent" role="status">
            {sentLine(c)}
            {c.source === "agent" && !c.answer?.via?.startsWith("gh ") && !read
              ? ". The chat reads it with your next message."
              : ""}
          </p>
        ) : null}
      </section>
    </>
  );
}
