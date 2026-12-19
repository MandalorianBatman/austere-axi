// The First mate tab while the core runs: the conversation, what is in progress, and the box to write in.
import { useState } from "react";
import type { ReactElement } from "react";
import { core, useCore } from "./core-client.ts";
import { errorText } from "./hub-http.ts";
import { Empty, ViewHeader } from "./hub-parts.tsx";
import { go } from "./hub-store.ts";
import { fail } from "./hub-toast.ts";
import { Markdown } from "./review-markdown.tsx";

interface Reply {
  text: string;
  problem?: boolean;
}

interface Round {
  id: string;
  at: number;
  kind: string;
  you?: string;
  label?: string;
  card?: { title?: string };
  reply?: Reply | null;
  answer?: { text?: string } | null;
}

const time = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function RoundView({ round }: { round: Round }): ReactElement {
  const yours = round.you ?? (round.label ? `${round.label} · ${round.card?.title ?? ""}` : null);
  const theirs = round.reply?.text ?? round.answer?.text ?? null;
  return (
    <>
      {yours ? (
        <article className="chat-turn you">
          <div className="g">
            <b>you</b>
            <time dateTime={new Date(round.at).toISOString()}>{time(round.at)}</time>
          </div>
          <div className="t">
            <div className="chat-text">
              <p className="plain">{yours}</p>
            </div>
          </div>
        </article>
      ) : null}
      {theirs ? (
        <article className="chat-turn mate">
          <div className="g">
            <b>First mate</b>
          </div>
          <div className="t">
            <div className="chat-text">
              <Markdown source={theirs} />
            </div>
          </div>
        </article>
      ) : null}
    </>
  );
}

export function CoreChat(): ReactElement {
  const thread = useCore<{ rounds: Round[]; more: boolean }>("inf:conversation:thread");
  const state = useCore<{ busy: boolean }>("inf:conversation:state");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const rounds = [...(thread.data?.rounds ?? [])].sort((a, b) => a.at - b.at);
  const send = () => {
    const words = text.trim();
    if (!words || sending) return;
    setSending(true);
    core("inf:converse", words)
      .then(
        () => setText(""),
        (error: unknown) => fail(errorText(error)),
      )
      .finally(() => setSending(false));
  };
  return (
    <div className="chat-view">
      <ViewHeader
        title="First mate"
        summary={state.data?.busy ? "working" : "one conversation · every project"}
        filter={
          <button type="button" className="btn sm" onClick={() => go(null, { view: "cards" })}>
            Cards
          </button>
        }
      />
      <div className="chat-col">
        {thread.data?.more ? <p className="chat-more">Earlier turns are not shown.</p> : null}
        {thread.error && !thread.data ? <Empty>{thread.error}</Empty> : null}
        {thread.data && !rounds.length ? (
          <Empty>Tell the First mate what you want done. Its questions arrive as cards.</Empty>
        ) : null}
        {rounds.map((r) => (
          <RoundView key={r.id} round={r} />
        ))}
        {state.data?.busy ? (
          <p className="chat-working" role="status">
            working
          </p>
        ) : null}
      </div>
      <div className="chat-input">
        <textarea
          rows={1}
          value={text}
          disabled={sending}
          placeholder="Tell your First mate"
          aria-label="Message to the First mate"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            send();
          }}
        />
        <span className="chat-hint" aria-hidden="true">
          Enter sends · Shift+Enter new line
        </span>
      </div>
    </div>
  );
}
