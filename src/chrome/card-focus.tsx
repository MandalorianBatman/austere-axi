// The focused card: one card at full size over the grid, answered from the keyboard. Its body is the runtime's page at
// normal density (/hub/card/<id>#austere-fit), with forms answered in place and select-to-annotate or the Annotate
// tool for notes; the footer's buttons are the card's actions, with a reply field. What the owner gives a card is a
// draft (card-answer.ts) until it is sent, alone (Send now) or with the others ready (the Send bar).
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactElement } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import type { CardMessage, CardTerminalRequest, HubCard } from "../shared/hub-api.ts";
import {
  DECLINE,
  cardKey,
  defaultAction,
  draftFor,
  firstEmpty,
  formCount,
  frameNote,
  frameQuestions,
  isReady,
  offersDecline,
  waitingDecision,
  withNote,
  withState,
} from "./card-answer.ts";
import type { CardCommand, Draft, FormCount } from "./card-answer.ts";
import type { CardQuestion } from "../shared/card-questions.ts";
import { unread } from "./cards-order.ts";
import { PrLine } from "./pr-line.tsx";
import { TaskKey } from "./task-key.tsx";
import { DraftTag } from "./draft-tag.tsx";
import { plural, since } from "./format.ts";
import { bytes } from "./review-format.ts";
import { currentTheme, onTheme } from "./theme.ts";
import { Markdown } from "./review-markdown.tsx";
import type { FrameMessage } from "./review-types.ts";
import { usePictureViewer } from "./picture-viewer.tsx";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/chrome/ui/dialog";
import { useIsMobile } from "@/chrome/hooks/use-mobile";
import { BOOT } from "./hub-env.ts";
import { useLiveBody } from "./card-live.ts";
import { send } from "./hub-http.ts";

const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = MAC ? "⌘" : "Ctrl+";
const ALT = MAC ? "⌥" : "Alt+";

/**
 * The statements that changed since the owner last saw each card, kept for as long as that version is shown: the hub
 * marks a card seen when it opens, so the next list no longer says what they had not seen.
 */
const outlined = new Map<string, { version: number; ids: string[] }>();

function outlineOf(c: HubCard): string[] {
  const kept = outlined.get(c.id);
  if (c.since_changed?.length) outlined.set(c.id, { version: c.updated_at, ids: c.since_changed });
  else if (kept && kept.version !== c.updated_at) outlined.delete(c.id);
  return outlined.get(c.id)?.ids ?? [];
}

/** The body's page: pointer mode (select text to annotate), its form state put back, its keys sent up. */
export function FocusFrame({
  card,
  draft,
  annotating,
  onState,
  onNote,
  onAction,
  onKey,
  onToggle,
  onTerminal,
  openUrl,
  onQuestions,
  focusRef,
  outline,
  outlineRef,
  onDrawn,
  scroller,
}: {
  card: HubCard;
  draft: Draft;
  annotating: boolean;
  onState(state: Record<string, unknown>, field?: string): void;
  onNote(note: { note: string; quote?: string; part?: string }): void;
  onAction(label: string): void;
  onKey(key: string, mod: boolean): void;
  onToggle(): void;
  onTerminal(command: string): void;
  openUrl(url: unknown): void;
  onQuestions(questions: CardQuestion[]): void;
  /** Filled with a way to put the keyboard on one of the body's questions. */
  focusRef: { current: ((key: string) => void) | null };
  /** The statements to outline in the body: what changed since the owner last saw it. */
  outline: string[];
  /** Filled with a way to outline some statements and bring them into view (the thread's links). */
  outlineRef: { current: ((ids: string[]) => void) | null };
  /** The frame has said how tall its page is: it is drawn. */
  onDrawn?: () => void;
  /** What scrolls the card where its own body does not; absent, the body does. */
  scroller?: () => Element | null;
}): ReactElement {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(0);
  const phone = useIsMobile();
  // What the reader has unfolded, put back when the frame loads again (new pictures, the density).
  const folds = useRef<string[]>([]);
  const { show, viewer } = usePictureViewer(card, ref);
  const loadKey = `${card.pictures ?? ""}|${phone ? "card" : "fit"}`;
  // The handlers change every render; the listener reads the newest through this.
  const handlers = {
    onState,
    onNote,
    onAction,
    onKey,
    onToggle,
    onTerminal,
    openUrl,
    onQuestions,
    draft,
    annotating,
    writing: !!card.draft,
    show,
    onDrawn,
    scroller,
  };
  const live = useRef(handlers);
  live.current = handlers;
  const marked = useRef(outline);
  marked.current = outline;
  const outlineKey = outline.join("\0");
  const post = (msg: object) =>
    ref.current?.contentWindow?.postMessage({ austere: 1, ...msg }, "*");
  // The owner's touched answers go with the body: untouched fields take the new body's defaults, as a reload gave.
  const body = useLiveBody(
    (program) => {
      post({ type: "source", program, state: live.current.draft.state });
      // A body arriving clears the page's outlines, and the ids of what changed since the owner looked
      // move only when other statements change, so a re-post of the same ones is outlined again here.
      post({ type: "highlight", ids: marked.current, scroll: false });
    },
    card.body,
    loadKey,
    card.updated_at,
  );
  const onReady = useRef(body.ready);
  onReady.current = body.ready;
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!ref.current || e.source !== ref.current.contentWindow) return;
      const d = e.data as FrameMessage | null | undefined;
      if (d?.austere !== 1) return;
      const h = live.current;
      if (d.type === "hello") {
        post({
          type: "init",
          // "read" offers no note on selected text: the next patch would drop it unsent.
          mode: h.writing ? "read" : h.annotating ? "annotate" : "pointer",
          state: h.draft.state,
          scrollY: 0,
          readOnly: h.writing,
          cardKeys: true,
          folds: folds.current,
          terminal: BOOT.terminal === true,
          pictures: true,
        });
      } else if (d.type === "ready") {
        onReady.current(d.served);
        post({ type: "highlight", ids: marked.current, scroll: false });
      } else if (d.type === "picture") h.show(d);
      else if (d.type === "size" && typeof d.height === "number" && d.height > 0) {
        setHeight(Math.ceil(d.height));
        h.onDrawn?.();
      } else if (d.type === "show" && typeof d.top === "number" && typeof d.height === "number") {
        // The frame is as tall as its page, so what is around it scrolls, not the page inside.
        const el = h.scroller?.() ?? ref.current.parentElement;
        const room = el ? el.clientHeight - d.height : 0;
        // The window's scroller moves with what it scrolls, so its view is measured from the window's top.
        const from = !el || el === document.scrollingElement ? 0 : el.getBoundingClientRect().top;
        el?.scrollBy({
          top: ref.current.getBoundingClientRect().top + d.top - from - Math.max(24, room / 3),
          behavior: "smooth",
        });
      } else if (d.type === "folds" && Array.isArray(d.open))
        folds.current = d.open.filter((id): id is string => typeof id === "string").slice(0, 500);
      else if (d.type === "state" && d.state && typeof d.state === "object")
        h.onState(
          d.state as Record<string, unknown>,
          typeof d.field === "string" ? d.field : undefined,
        );
      else if (d.type === "questions") h.onQuestions(frameQuestions(d.questions));
      else if (d.type === "annotate") {
        const note = frameNote(d.item);
        if (note) h.onNote(note);
      } else if (d.type === "action") {
        const it = (d.item ?? {}) as Record<string, unknown>;
        if (typeof it.message === "string" && it.message.trim()) h.onAction(it.message.trim());
      } else if (d.type === "terminal") {
        // Opening a terminal takes the owner's own click: the frame could post this by itself.
        if (typeof d.command === "string" && navigator.userActivation?.isActive)
          h.onTerminal(d.command);
      } else if (d.type === "card-key" && typeof d.key === "string") h.onKey(d.key, d.mod === true);
      else if (d.type === "toggle-mode") h.onToggle();
      else if (d.type === "open-url") h.openUrl(d.url);
    };
    window.addEventListener("message", onMessage);
    const off = onTheme((theme) => post({ type: "theme", theme }));
    return () => {
      window.removeEventListener("message", onMessage);
      off();
    };
  }, []);
  useEffect(() => {
    post({ type: "highlight", ids: marked.current, scroll: false });
  }, [outlineKey]);
  useEffect(() => {
    outlineRef.current = (ids) => post({ type: "highlight", ids, scroll: true, card: true });
    return () => {
      outlineRef.current = null;
    };
  }, [outlineRef]);
  const writing = !!card.draft;
  useEffect(() => {
    post({
      type: "mode",
      mode: writing ? "read" : annotating ? "annotate" : "pointer",
      readOnly: writing,
    });
  }, [annotating, writing]);
  useEffect(() => {
    focusRef.current = (key) => {
      // The frame takes the focus first: the page inside it cannot take it from the hub.
      ref.current?.focus();
      post({ type: "focus-question", key });
    };
    return () => {
      focusRef.current = null;
    };
  }, [focusRef]);
  return (
    <div className="cf-body">
      <iframe
        key={loadKey}
        ref={ref}
        title={card.title}
        // A phone's narrow card gets card density's thin margin, so the body keeps its width.
        src={`/hub/card/${card.id}#austere-fit${phone ? "&austere-density=card" : ""}&austere-theme=${currentTheme()}`}
        sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
        // The stepper and the default button move focus into a question from here, a click the frame never
        // sees; a newer Chrome logs a permissions policy violation for each such move unless the page delegates it.
        allow="focus-without-user-activation *"
        style={{ height: height || 160 }}
      />
      {viewer}
    </div>
  );
}

/** "1 to answer · 2 of 3 picked · 2 defaults · 1 changed". */
function countLine(n: FormCount): string {
  return [
    n.toAnswer ? `${n.toAnswer} to answer` : "",
    `${n.picked} of ${n.total} picked`,
    n.defaults ? plural(n.defaults, "default") : "",
    n.changed ? `${n.changed} changed` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The footer's count, with a step through the body's questions when there are several. */
function Count({
  count,
  keys,
  onStep,
}: {
  count: FormCount | null;
  keys: string[];
  onStep(key: string): void;
}): ReactElement {
  const at = useRef(-1);
  const step = (by: -1 | 1) => {
    at.current =
      at.current < 0 && by < 0 ? keys.length - 1 : (at.current + by + keys.length) % keys.length;
    onStep(keys[at.current]);
  };
  return (
    <span className="cf-count">
      {count && keys.length > 1 ? (
        <button type="button" aria-label="Previous question" onClick={() => step(-1)}>
          <ChevronLeft aria-hidden="true" />
        </button>
      ) : null}
      <span role="status">{count ? countLine(count) : ""}</span>
      {count && keys.length > 1 ? (
        <button type="button" aria-label="Next question" onClick={() => step(1)}>
          <ChevronRight aria-hidden="true" />
        </button>
      ) : null}
    </span>
  );
}

/** "Sent 5m ago to firstmate: Merge it"; a GitHub merge says "to GitHub". */
export function sentLine(c: HubCard): string {
  const a = c.answer;
  if (!a) return "";
  const ago = since(a.sent_at ?? c.updated_at);
  const what =
    (a.declined ? DECLINE : null) ??
    a.action ??
    a.reply ??
    (a.notes.length ? plural(a.notes.length, "note") : "");
  return `Sent ${ago === "now" ? "just now" : `${ago} ago`}${a.via?.startsWith("gh ") ? " to GitHub" : a.via === "fm-send.sh" ? " to the crewmate" : a.via && a.via !== "card answer" ? " to firstmate" : ""}${what ? `: ${what.length > 120 ? `${what.slice(0, 119)}…` : what}` : ""}`;
}

const WHO = { you: "You", firstmate: "Mothership", crewmate: "Crewmate", terminal: "Terminal" };

const ago = (at: number): string => (since(at) === "now" ? "just now" : `${since(at)} ago`);

/** What happened to the note an answer became: waiting, saved but not woken, or taken. */
function noteState(m: CardMessage): { text: string; waiting: boolean } | null {
  if (m.who !== "you") return null;
  if (m.announced === undefined) return { text: "Recorded on the task", waiting: false };
  if (m.to === "crewmate")
    return m.taken_at
      ? { text: `Taken by the crewmate ${ago(m.taken_at)}`, waiting: false }
      : { text: "Sent to the crewmate, not taken yet", waiting: true };
  if (m.taken_at) return { text: `Taken by the Mothership ${ago(m.taken_at)}`, waiting: false };
  return m.announced
    ? {
        text: m.fallback
          ? `Sent to the Mothership, not taken yet (${m.fallback})`
          : "Sent, not taken yet",
        waiting: true,
      }
    : { text: "Saved, the Mothership is not woken yet", waiting: true };
}

/** The line under a sent card's title: where its last answer stands with the Mothership. */
function mateLine(c: HubCard): string {
  if (c.state !== "sent") return "";
  const last = c.thread.findLast((m) => m.who !== "terminal");
  if (last?.who === "you" && last.announced === undefined) return "Recorded on the task";
  if (!c.answers_next) return "";
  if (c.answers_next === "crewmate")
    return last?.taken_at
      ? `The crewmate took it ${ago(last.taken_at)}`
      : "Waiting for the crewmate";
  if (last?.taken_at) return `The Mothership took it ${ago(last.taken_at)}`;
  return c.mate === "offline"
    ? "The Mothership is offline; its inbox keeps your answer"
    : "Waiting for the Mothership";
}

export const results = (c: HubCard): number => c.thread.filter((m) => m.who === "terminal").length;

/** A terminal's message: the line with its exit status, then its output as it was printed. */
function TerminalResult({ text }: { text: string }): ReactElement {
  const at = text.indexOf("\n");
  return (
    <>
      <p>{at < 0 ? text : text.slice(0, at)}</p>
      {at < 0 ? null : (
        <pre tabIndex={0} aria-label="Terminal output">
          {text.slice(at + 1)}
        </pre>
      )}
    </>
  );
}

/** The card's thread: your answers, whether the Mothership took them, and what it and the crewmate wrote back. */
export function CardThread({
  card,
  onParts,
}: {
  card: HubCard;
  onParts(ids: string[]): void;
}): ReactElement {
  // A new version of the card is a line of its own, between the messages around it by time.
  const lines = [
    ...card.thread.map((m) => ({ at: m.at, m, rev: null })),
    ...(card.revisions ?? []).map((rev) => ({ at: rev.at, m: null, rev })),
  ].sort((a, b) => a.at - b.at);
  return (
    <>
      <ol className="cf-thread" aria-label="Thread">
        {lines.map(({ m, rev }) => {
          if (rev)
            return (
              <li key={`v${rev.rev}`} className="cf-msg version">
                <span className="cf-msg-who cf-tip">
                  Version {rev.rev} · {ago(rev.at)}
                </span>
                <div className="cf-msg-text">
                  <p>
                    {rev.summary}
                    {rev.changed.length ? ": " : ""}
                    {rev.changed.slice(0, 6).map((id, i) => (
                      <span key={id}>
                        {i ? ", " : ""}
                        <button type="button" className="cf-part" onClick={() => onParts([id])}>
                          <code>{id}</code>
                        </button>
                      </span>
                    ))}
                    {rev.changed.length > 6 ? (
                      <>
                        {" "}
                        <button
                          type="button"
                          className="cf-part"
                          onClick={() => onParts(rev.changed)}
                        >
                          all {rev.changed.length}
                        </button>
                      </>
                    ) : null}
                  </p>
                </div>
              </li>
            );
          if (!m) return null;
          const st = noteState(m);
          return (
            <li key={m.id} className={`cf-msg ${m.who}`}>
              <span className="cf-msg-who cf-tip">
                {WHO[m.who]} · {ago(m.at)}
              </span>
              <div className="cf-msg-text">
                {m.who === "terminal" ? (
                  <TerminalResult text={m.text} />
                ) : m.who === "you" ? (
                  <p>{m.text}</p>
                ) : (
                  <Markdown source={m.text} />
                )}
              </div>
              {st ? (
                <span className={`cf-msg-state cf-tip${st.waiting ? " waiting" : ""}`}>
                  {st.text}
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
      {card.answers_next ? (
        <p className="cf-sent" role="status">
          Waiting for the {card.answers_next === "crewmate" ? "crewmate" : "Mothership"} to answer
        </p>
      ) : null}
    </>
  );
}

/** Ask this computer to open a terminal on a command the card shows; says what came of it. */
export async function openTerminalFor(c: HubCard, command: string): Promise<string> {
  const r = await send(`/hub/api/cards/${c.id}/terminal`, {
    version: c.updated_at,
    command,
  } satisfies CardTerminalRequest);
  return r.ok
    ? "A terminal opened on this computer. Press Return there to run the command."
    : `No terminal opened: ${r.error}`;
}

/** The card's attached files. The links are the app's own, outside the body's frame, which cannot open them. */
export function Files({ card }: { card: HubCard }): ReactElement | null {
  if (!card.files?.length) return null;
  return (
    <ul className="cf-files" aria-label="Files">
      {card.files.map((f) => {
        const href = `/hub/card/${card.id}/file/${encodeURIComponent(f.name)}`;
        return (
          <li key={f.name}>
            <span className="cf-file-name">{f.name}</span>
            <span className="cf-file-size">{bytes(f.size)}</span>
            {f.view ? (
              <a className="btn sm" href={href} target="_blank" rel="noopener noreferrer">
                View<span className="sr-only"> {f.name}</span>
              </a>
            ) : null}
            <a className="btn sm" href={`${href}?save`} download={f.name}>
              Save<span className="sr-only"> {f.name}</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

export interface FocusProps {
  /** The cards in the grid's order (its sort and filter): the pager walks them. */
  cards: HubCard[];
  card: HubCard;
  kindLabel: Record<string, string>;
  drafts: Record<string, Draft>;
  /** Change a card's draft from its newest one; `null` drops it. */
  setDraft(c: HubCard, f: (d: Draft) => Draft | null): void;
  onGo(c: HubCard): void;
  onClose(): void;
  onSend(ids: string[]): Promise<void>;
  onDone(id: string): void;
  standing(c: HubCard): string;
  openUrl(url: unknown): void;
}

export function CardFocus(p: FocusProps): ReactElement {
  const c = p.card;
  const draft = draftFor(p.drafts, c);
  const [annotating, setAnnotating] = useState(false);
  const [sending, setSending] = useState(false);
  const reply = useRef<HTMLTextAreaElement>(null);
  // What the last Run in Terminal did, on which card, and how many results its thread held then: the line is
  // over once another result arrives.
  const [terminal, setTerminal] = useState<{ id: string; text: string; had: number } | null>(null);
  const running = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  const at = p.cards.findIndex((x) => x.id === c.id);
  const fresh = p.cards.filter(unread).length;
  const ready = p.cards.filter((x) => isReady(draftFor(p.drafts, x), x)).map((x) => x.id);
  const focusQuestion = useRef<((key: string) => void) | null>(null);
  const outlineParts = useRef<((ids: string[]) => void) | null>(null);
  const count = formCount(draft);
  const actions = c.actions.slice(0, 4);
  // Being written: nothing on it can be answered yet.
  const writing = !!c.draft;
  const asks = c.kind !== "note";
  const update = (d: Partial<Draft>) => p.setDraft(c, (x) => ({ ...x, ...d }));
  // The card shown, ahead of a render: two keys in a row (Ctrl+1 then K) move from where the first one went.
  const shown = useRef(c.id);
  shown.current = c.id;
  const go = (by: -1 | 1) => {
    const next = p.cards[p.cards.findIndex((x) => x.id === shown.current) + by];
    if (!next) return;
    // The reply field is this card's: the keys go back to the card.
    content.current?.focus();
    shown.current = next.id;
    p.onGo(next);
  };
  const sendNow = async () => {
    // Readiness is checked on the newest draft by onSend: a note may have come in since this render.
    if (sending) return;
    setSending(true);
    await p.onSend([c.id]);
    setSending(false);
  };
  const openTerminal = async (command: string) => {
    // One window for a double click.
    if (running.current) return;
    running.current = true;
    const had = results(c);
    setTerminal({ id: c.id, text: "Opening a terminal…", had });
    const text = await openTerminalFor(c, command);
    running.current = false;
    setTerminal({ id: c.id, had, text });
  };
  const pick = (label: string) => {
    const on = draft.action !== label;
    update({ action: on ? label : null });
    // A pick answers this card: on to the next one, the answer kept as a draft until Send.
    if (on && p.cards[at + 1]) go(1);
  };
  // The default button waits for required answers, so for the body to say what it asks.
  const loading = !c.body_default && !draft.questions;
  const waits = (label: string) => label === defaultAction(c)?.label && draft.action !== label;
  const press = (i: number) => {
    const label = actions[i]?.label;
    if (!label || writing) return;
    // It takes the owner to the first required answer missing.
    if (waits(label)) {
      if (loading) return;
      const empty = firstEmpty(draft);
      if (empty) return focusQuestion.current?.(empty.key);
    }
    pick(label);
  };
  const run = (cmd: CardCommand) => {
    switch (cmd.kind) {
      case "next":
        return go(1);
      case "prev":
        return go(-1);
      case "press":
        return press(cmd.index);
      case "send":
        return void sendNow();
      case "reply":
        return reply.current?.focus();
      case "annotate":
        return setAnnotating((a) => !a);
      case "blur":
        // Out of the field, but still in the card, so its keys keep working.
        return content.current?.focus();
      case "close":
        return annotating ? setAnnotating(false) : p.onClose();
    }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    // The picture viewer is over the card, outside it on the page: its keys are its own.
    if (!e.currentTarget.contains(t)) return;
    const typing = !!t.closest(
      "textarea, select, [contenteditable], input:not([type=radio], [type=checkbox], [type=button])",
    );
    const cmd = cardKey(
      { key: e.key, mod: e.metaKey || e.ctrlKey, alt: e.altKey, shift: e.shiftKey, code: e.code },
      typing,
    );
    // Buttons and links keep their own keys.
    if (!cmd || (!typing && t.closest("button, a") && (e.key === "Enter" || e.key === " "))) return;
    e.preventDefault();
    e.stopPropagation();
    run(cmd);
  };
  const sentAnswer = c.state === "sent" && c.answer;
  return (
    <Dialog open onOpenChange={(open) => open || p.onClose()}>
      <DialogContent
        ref={content}
        // At the top, so moving between cards of different heights does not move the header.
        className={`card-focus top-[3svh] translate-y-0 k-${c.kind}`}
        showCloseButton={false}
        onKeyDownCapture={onKeyDown}
        // Esc is the keymap's: out of a field first, then the Annotate tool, then back to the grid.
        onEscapeKeyDown={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => {
          // Back on the grid at the card last shown.
          e.preventDefault();
          const el = document.querySelector<HTMLElement>(`[data-card="${c.id}"] .cc-open`);
          el?.focus({ preventScroll: true });
          el?.scrollIntoView({ block: "nearest" });
        }}
      >
        <div className="cf-top">
          <button type="button" className="cf-back" onClick={p.onClose}>
            <X aria-hidden="true" />
            <span>All cards</span>
            <kbd>Esc</kbd>
          </button>
          <span className="cf-hint" aria-hidden="true">
            {MOD}1–4 or {ALT}1–4 choose · R reply · J K cards · {MOD}I annotate
          </span>
        </div>
        <div className="cf-card">
          <header className="cf-head">
            <div className="cc-head">
              <span className="cc-kind">{p.kindLabel[c.kind]}</span>
              {c.task_key ? <TaskKey name={c.task_key} /> : null}
              {c.project ? <span className="cc-proj">{c.project}</span> : null}
              <DraftTag card={c} />
              <span className="grow" />
              <time dateTime={new Date(c.updated_at).toISOString()}>{since(c.updated_at)}</time>
            </div>
            <DialogTitle className="cf-title">{c.title}</DialogTitle>
            <DialogDescription className="cf-standing">
              {mateLine(c) || p.standing(c) || p.kindLabel[c.kind]}
              {/* The status line links the pull request itself; a link deeper into it keeps its own. */}
              {c.url && c.url.toLowerCase() !== c.pr?.url && /^(https?|mailto):/i.test(c.url) ? (
                <>
                  {" · "}
                  <a href={c.url} target="_blank" rel="noopener noreferrer">
                    Open link
                  </a>
                </>
              ) : null}
            </DialogDescription>
          </header>
          {c.body_default ? (
            // The plain body only repeats the title and text: the text is enough here.
            c.text && c.text.trim() !== c.title.trim() ? (
              <p className="cf-text">{c.text}</p>
            ) : null
          ) : (
            <FocusFrame
              key={c.id}
              card={c}
              draft={draft}
              annotating={annotating}
              onState={(state, field) => p.setDraft(c, (d) => withState(d, state, field))}
              onNote={(n) => p.setDraft(c, (d) => withNote(d, n, !!c.draft))}
              onAction={(label) => {
                if (!writing) update({ action: label });
              }}
              onKey={(key, mod) => {
                const cmd = cardKey({ key, mod }, false);
                // The frame's code could post these keys itself: choosing or sending needs the owner's own keypress
                // (one in the frame also activates this page).
                const pressed = navigator.userActivation?.isActive ?? false;
                if (cmd && (pressed || (cmd.kind !== "press" && cmd.kind !== "send"))) run(cmd);
              }}
              onToggle={() => setAnnotating((a) => !a)}
              onTerminal={(command) => void openTerminal(command)}
              openUrl={p.openUrl}
              onQuestions={(questions) => p.setDraft(c, (d) => ({ ...d, questions }))}
              focusRef={focusQuestion}
              outline={outlineOf(c)}
              outlineRef={outlineParts}
            />
          )}
          {c.pr ? <PrLine pr={c.pr} /> : null}
          <p className="cf-sent" role="status">
            {terminal?.id === c.id && results(c) === terminal.had ? terminal.text : ""}
          </p>
          {c.body_default ? null : (
            <div className="cf-tools">
              <button
                type="button"
                className="btn sm"
                aria-pressed={annotating && !writing}
                disabled={writing}
                onClick={() => setAnnotating((a) => !a)}
              >
                Annotate <kbd>{MOD}I</kbd>
              </button>
              <span className="cf-tip">
                {writing
                  ? "You can answer once it is written."
                  : annotating
                    ? "Click a part to note it. Esc stops."
                    : "Or select text to note it."}
              </span>
            </div>
          )}
          <Files card={c} />
          {draft.notes.length ? (
            <ul className="cf-notes" aria-label="Your notes">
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
            <CardThread card={c} onParts={(ids) => outlineParts.current?.(ids)} />
          ) : null}
          {sentAnswer && c.thread.every((m) => m.who === "terminal") ? (
            <p className="cf-sent" role="status">
              {sentLine(c)}
            </p>
          ) : null}
          <footer className="cf-foot">
            {asks ? (
              <label className="cf-reply">
                <span className="sr-only">Reply</span>
                <textarea
                  ref={reply}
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
                <kbd aria-hidden="true">R</kbd>
              </label>
            ) : null}
            <div className="cf-row">
              <Count
                key={c.id}
                count={count}
                keys={draft.questions?.map((q) => q.key) ?? []}
                onStep={(key) => focusQuestion.current?.(key)}
              />
              <span className="grow" />
              {offersDecline(c) ? (
                <button
                  type="button"
                  className="btn sm"
                  aria-pressed={draft.action === DECLINE}
                  onClick={() => pick(DECLINE)}
                >
                  {DECLINE}
                </button>
              ) : c.state !== "done" && !waitingDecision(c) ? (
                // Put away without answering.
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    p.onDone(c.id);
                    if (p.cards[at + 1]) go(1);
                    else p.onClose();
                  }}
                >
                  Done
                </button>
              ) : null}
              {[...actions].reverse().map((a) => {
                const i = actions.indexOf(a);
                return (
                  <button
                    key={a.label}
                    type="button"
                    className={`btn sm cf-act${i === 0 ? " first" : ""}`}
                    aria-pressed={draft.action === a.label}
                    aria-keyshortcuts={`${MAC ? "Meta" : "Control"}+${i + 1} Alt+${i + 1}`}
                    disabled={writing || (loading && waits(a.label))}
                    onClick={() => press(i)}
                  >
                    {a.label}{" "}
                    <kbd>
                      {MOD}
                      {i + 1}
                    </kbd>
                  </button>
                );
              })}
              {asks ? (
                <button
                  type="button"
                  className="btn sm ink"
                  disabled={!isReady(draft, c) || sending}
                  aria-keyshortcuts={MAC ? "Meta+Enter" : "Control+Enter"}
                  onClick={() => void sendNow()}
                >
                  Send now <kbd>{MOD}↵</kbd>
                </button>
              ) : null}
            </div>
          </footer>
        </div>
        <nav className="cf-pager" aria-label="Cards">
          <button
            type="button"
            aria-label="Previous card"
            disabled={at <= 0}
            onClick={() => go(-1)}
          >
            <ChevronLeft aria-hidden="true" />
          </button>
          <span>
            {at + 1} / {p.cards.length}
          </span>
          <button
            type="button"
            aria-label="Next card"
            disabled={at < 0 || at >= p.cards.length - 1}
            onClick={() => go(1)}
          >
            <ChevronRight aria-hidden="true" />
          </button>
          {fresh ? <span className="cf-new">{fresh} new</span> : null}
        </nav>
        {ready.length ? (
          <SendBar count={ready.length} onSend={() => p.onSend(ready)} inside />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** The answers ready to go, sent together. Over the grid, and inside the focused card. */
export function SendBar({
  count,
  onSend,
  inside,
}: {
  count: number;
  onSend(): Promise<void>;
  inside?: boolean;
}): ReactElement {
  const [busy, setBusy] = useState(false);
  return (
    <div
      className={inside ? "cards-send inside" : "cards-send"}
      role="region"
      aria-label="Answers to send"
    >
      <span>
        <strong>{plural(count, "answer")}</strong> ready
      </span>
      <button
        type="button"
        className="btn sm ink"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void onSend().finally(() => setBusy(false));
        }}
      >
        {busy ? "Sending…" : count > 1 ? `Send all ${count}` : "Send it"}
      </button>
    </div>
  );
}
