// A card inside a chat (chats-thread.tsx): one line when folded, and when open its body answered in place with the
// focused card's frame and the same drafts (card-answer.ts), so an answer sent here is the one the Cards view sends.
// A card that was answered shows as Sent, one line, until the owner opens it.
import { useRef, useState } from "react";
import type { ReactElement } from "react";
import { ChevronRight } from "lucide-react";
import type { HubCard } from "../shared/hub-api.ts";
import { KIND_LABEL } from "./hub-cards.tsx";
import type { useDrafts } from "./hub-cards.tsx";
import { FocusFrame } from "./card-focus.tsx";
import {
  defaultAction,
  draftFor,
  firstEmpty,
  isReady,
  withNote,
  withState,
} from "./card-answer.ts";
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
  onDrawn,
}: {
  card: HubCard;
  answers: ReturnType<typeof useDrafts>;
  /** Its frame has drawn. */
  onDrawn?: () => void;
  /** The owner closed it by hand; absent when it is open because it is the one that waits. */
  onFold?: () => void;
}): ReactElement {
  const draft = draftFor(answers.drafts, c);
  const [annotating, setAnnotating] = useState(false);
  const [sending, setSending] = useState(false);
  // The body shows once its frame has drawn, in the room it will take: a card opening never flashes in at the wrong size.
  const [drawn, setDrawn] = useState(false);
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
  return (
    <section
      className={`ch-card-open k-${c.kind}`}
      data-card={c.id}
      aria-label={`${KIND_LABEL[c.kind]}: ${c.title}`}
    >
      <header>
        <span className="cc-kind">{KIND_LABEL[c.kind]}</span>
        {c.task_key ? <TaskKey name={c.task_key} /> : null}
        <span className="ttl">{c.title}</span>
        <span className="st">{cardStanding(c)}</span>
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
        <div className={`ch-card-body${drawn ? " drawn" : ""}`}>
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
            onTerminal={() => {}}
            openUrl={(url) => {
              try {
                const u = new URL(String(url));
                if (/^(https?|mailto):$/.test(u.protocol) && u.origin !== location.origin)
                  window.open(u.href, "_blank", "noopener");
              } catch {
                // not an address
              }
            }}
            onQuestions={(questions) => answers.setDraft(c, (d) => ({ ...d, questions }))}
            focusRef={focusQuestion}
            outline={c.since_changed ?? []}
            outlineRef={outline}
            onDrawn={() => {
              setDrawn(true);
              onDrawn?.();
            }}
          />
        </div>
      )}
      {c.pr ? <PrLine pr={c.pr} /> : null}
      {draft.notes.length ? (
        <ul className="ch-card-notes" aria-label="Your notes">
          {draft.notes.map((n, i) => (
            <li key={i}>{n.note}</li>
          ))}
        </ul>
      ) : null}
      {asks && c.state !== "sent" && c.state !== "done" ? (
        <footer>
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
          <span className="grow" />
          <button
            type="button"
            className="btn sm"
            aria-pressed={annotating && !writing}
            disabled={writing}
            onClick={() => setAnnotating((a) => !a)}
          >
            Annotate
          </button>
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
          <button
            type="button"
            className="btn sm ink"
            disabled={!isReady(draft, c) || sending}
            onClick={() => void sendNow()}
          >
            Send
          </button>
        </footer>
      ) : c.state === "sent" ? (
        <p className="ch-sent" role="status">
          Sent{c.answer?.action ? `: ${c.answer.action}` : ""}. The chat reads it with your next
          message.
        </p>
      ) : null}
    </section>
  );
}
