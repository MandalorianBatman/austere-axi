// The note box at the foot of the panel: the whole-page note, Send, and what Send does now.
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { useShallow } from "zustand/react/shallow";
import type { ReactElement } from "react";
import { LoaderCircle, Lock, Send as SendIcon } from "lucide-react";
import { OWNER, VIEWER } from "./review-env.ts";
import { copyAgentPrompt, loadAgentPrompt } from "./review-clipboard.ts";
import { useNow } from "./review-hooks.ts";
import { sendAll, composerInput } from "./review-send.ts";
import { notesGoToAgent, presenceView } from "./review-presence.ts";
import { set, useReview } from "./review-store.ts";
import { Alert } from "@/chrome/ui/alert";
import { Button } from "@/chrome/ui/button";
import { Form, FormControl, FormField, FormItem } from "@/chrome/ui/form";
import { Textarea } from "@/chrome/ui/textarea";

/** Beside Send: the key that sends, and for a reviewer who they post as and where the notes go. */
function Hint({ viewerName }: { viewerName: string }): ReactElement {
  const before = OWNER
    ? ""
    : [
        viewerName ? `Posting as ${viewerName}` : "",
        VIEWER.auto ? "" : "the owner sends your notes on",
      ]
        .filter(Boolean)
        .map((s) => `${s} · `)
        .join("");
  // Who they post as is said to a screen reader and in the title: shown, it would wrap the row to two lines.
  return (
    <span className="composer-hint" title={`${before}Enter sends · Shift+Enter starts a new line`}>
      {before ? <span className="sr-only">{before}</span> : null}
      <kbd>Enter</kbd> to send
    </span>
  );
}

export function Composer({ inert }: { inert?: boolean }): ReactElement | null {
  const s = useReview(
    useShallow((r) => ({
      queued: r.queue.length,
      draft: r.draft,
      archived: r.archived,
      sending: r.sending,
      lastNote: r.transcript.findLast((e) => e.role === "user" && !e.held),
      viewerName: r.viewerName,
      composerError: r.composerError,
      composerRetry: r.composerRetry,
      connected: r.connected,
      presence: r.presence,
      since: r.since,
      wake: r.wake,
      unread: r.unread,
    })),
  );
  const now = useNow();
  const n = s.queued;
  const view = presenceView(s, now);
  // While a send is in flight the controls stay in the tab order (readOnly, aria-disabled): `disabled` would drop focus to <body>.
  const empty = !n && !s.draft.trim();
  const alreadyDone = empty && !!s.lastNote?.end && !s.lastNote.items?.length;
  // The store holds the draft (Send, Done and the notes toggle read it); the form follows it, so a send that clears it clears the box.
  const form = useForm<{ note: string }>({
    values: { note: s.draft },
    resetOptions: { keepErrors: true },
  });
  const send = form.handleSubmit(() => sendAll(false));
  // Nobody listens: what Send does now, and for the owner the way to start an agent.
  const showSaved = view.cls === "idle" && notesGoToAgent();
  useEffect(() => {
    if (showSaved && OWNER) void loadAgentPrompt();
  }, [showSaved]);
  return (
    <>
      {s.archived ? (
        <p className="archived-note locknote">
          <Lock aria-hidden="true" />
          {OWNER
            ? "This page is archived, so its notes are locked."
            : "The owner archived this page. Ask them to reopen it if you have more notes."}
        </p>
      ) : null}
      <Form {...form}>
        <form
          className="composer"
          aria-label="Send notes"
          aria-busy={s.sending}
          inert={inert}
          // Archived, the lock note takes its place; the form stays, disabled, for what reads it.
          hidden={s.archived}
          onSubmit={(e) => void send(e)}
        >
          <div className="composer-box">
            <FormField
              control={form.control}
              name="note"
              render={({ field }) => (
                <FormItem>
                  <FormControl>
                    <Textarea
                      {...field}
                      ref={(el) => {
                        field.ref(el);
                        composerInput.current = el;
                      }}
                      rows={2}
                      aria-label="A note about the whole page"
                      placeholder={
                        s.archived
                          ? "Page archived"
                          : OWNER
                            ? "Write a note for the agent…"
                            : "Write a note…"
                      }
                      className="composer-input min-h-[38px] max-h-40 resize-none border-0 bg-transparent p-0 shadow-none focus-visible:ring-0 dark:bg-transparent text-[length:var(--fs)] md:text-[length:var(--fs)] max-xs:text-[16px]"
                      disabled={s.archived}
                      readOnly={s.sending}
                      aria-disabled={s.sending || undefined}
                      onChange={(e) => {
                        field.onChange(e);
                        set({ draft: e.target.value });
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          void send();
                        }
                      }}
                    />
                  </FormControl>
                </FormItem>
              )}
            />
            <div className="composer-row">
              <Hint viewerName={s.viewerName} />
              {OWNER ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="send-end"
                  disabled={s.archived || alreadyDone}
                  aria-disabled={s.sending || undefined}
                  title={
                    alreadyDone
                      ? "You already told the agent you have no more notes"
                      : empty
                        ? "Tell the agent you have no more notes"
                        : "Send these notes and tell the agent it can stop listening. You can still add notes later."
                  }
                  onClick={() => {
                    if (!s.sending) void sendAll(true);
                  }}
                >
                  {empty ? "Done" : "Send & finish"}
                </Button>
              ) : null}
              <Button
                type="submit"
                size="xs"
                className="send"
                disabled={s.archived}
                aria-disabled={s.sending || undefined}
                // The count is the queue's ("Ready to send · 2"); the button says it only to a screen reader.
                aria-label={!s.sending && n ? `Send ${n} note${n === 1 ? "" : "s"}` : undefined}
                onClick={(e) => {
                  if (s.sending) e.preventDefault();
                }}
              >
                {s.sending ? (
                  <>
                    <LoaderCircle className="animate-spin" aria-hidden="true" />
                    Sending…
                  </>
                ) : (
                  <>
                    <SendIcon aria-hidden="true" />
                    Send
                  </>
                )}
              </Button>
            </div>
          </div>
          {/* A refused send is the form's, not the note's: the text is fine, the server was not. */}
          {s.composerError ? (
            <Alert variant="destructive" className="composer-error">
              <div className="col-start-2 flex items-center justify-between gap-2">
                <span>{s.composerError}</span>
                {s.composerRetry ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => void sendAll(false)}
                  >
                    Try again
                  </Button>
                ) : null}
              </div>
            </Alert>
          ) : null}
          {/* A listening agent needs no line here: the Agent row (or the presence pill) says so. */}
          <div className="composer-presence" hidden={!showSaved}>
            <span>Saved. The agent gets them the next time it checks.</span>
            {OWNER ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="copy-prompt"
                onClick={() => void copyAgentPrompt()}
              >
                Copy agent prompt
              </Button>
            ) : null}
          </div>
        </form>
      </Form>
    </>
  );
}
