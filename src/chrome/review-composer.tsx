// The note box at the foot of the panel: the whole-page note, Send, and what Send does now.
import { useEffect } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import * as z from "zod/mini";
import { useShallow } from "zustand/react/shallow";
import type { ReactElement } from "react";
import { LoaderCircle, Lock, Send as SendIcon } from "lucide-react";
import { HOSTED, LS, NAME_MAX, OWNER, SIGN_IN, VIEWER } from "./review-env.ts";
import { copyAgentPrompt, loadAgentPrompt } from "./review-clipboard.ts";
import { useNow } from "./review-hooks.ts";
import { queueDraft } from "./review-notes.ts";
import { sendAll, composerInput } from "./review-send.ts";
import { notesGoToAgent, presenceView, getRoster } from "./review-presence.ts";
import { set, useReview } from "./review-store.ts";
import { Alert } from "@/chrome/ui/alert";
import { Badge } from "@/chrome/ui/badge";
import { Button } from "@/chrome/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/chrome/ui/form";
import { Input } from "@/chrome/ui/input";
import { Textarea } from "@/chrome/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/chrome/ui/tooltip";

const UNSAVED_WARNING =
  "This browser could not keep a copy of your note: keep this tab open until it shows “Sent to the page owner”.";

const nameSchema = z.object({
  name: z
    .string()
    .check(
      z.trim(),
      z.minLength(1, "Enter your name so the owner knows who wrote these notes."),
      z.maxLength(NAME_MAX),
    ),
});

/** Hosted, unlisted page without an invite: the reviewer names themself once, before the first send. */
function NameAsk(): ReactElement | null {
  const asking = useReview((s) => s.askName);
  const form = useForm({ resolver: zodResolver(nameSchema), defaultValues: { name: "" } });
  if (!HOSTED || !asking) return null;
  return (
    <Form {...form}>
      <form
        className="name-ask"
        noValidate
        onSubmit={form.handleSubmit(({ name }) => {
          LS.set("austere:name", name);
          set({ viewerName: name, askName: false });
          getRoster()?.rename();
          void sendAll(false);
        })}
      >
        <FormField
          control={form.control}
          name="name"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Your name, shown with your notes (required)</FormLabel>
              <div className="name-row">
                <FormControl>
                  <Input
                    {...field}
                    autoFocus
                    required
                    aria-required="true"
                    maxLength={NAME_MAX}
                    autoComplete="name"
                    placeholder="Name"
                  />
                </FormControl>
                <Button type="submit">Continue</Button>
              </div>
              <FormMessage />
            </FormItem>
          )}
        />
      </form>
    </Form>
  );
}

/** A note the service refused for now (`rate_limited`) stays in the outbox and goes again by itself. */
function RetryBadge({ until }: { until: number }): ReactElement {
  const now = useNow(1000);
  const left = Math.ceil((until - now) / 1000);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge variant="secondary" className="composer-retry" tabIndex={0}>
          Too many notes · {left > 0 ? `sending again in ${left} s` : "sending again…"}
        </Badge>
      </TooltipTrigger>
      <TooltipContent sideOffset={6} className="panel-tip">
        This note is kept and goes out again by itself.
      </TooltipContent>
    </Tooltip>
  );
}

/** Beside Send: the key that sends, and for a reviewer who they post as and where the notes go. */
function Hint({
  viewerName,
  hostedOwner,
}: {
  viewerName: string;
  hostedOwner: boolean;
}): ReactElement {
  const before =
    OWNER || hostedOwner
      ? ""
      : [
          viewerName ? `Posting as ${viewerName}` : "",
          HOSTED || VIEWER.auto ? "" : "the owner sends your notes on",
        ]
          .filter(Boolean)
          .map((s) => `${s} · `)
          .join("");
  // Who they post as is said to a screen reader and in the title: shown, it would wrap the row to two lines.
  return (
    <span className="composer-hint" title={`${before}Enter sends · Shift+Enter starts a new line`}>
      {before ? <span className="sr-only">{before}</span> : null}
      <kbd>Enter</kbd>
      {hostedOwner ? " sends to the agent" : " to send"}
    </span>
  );
}

/** When a time was, in words: "just now", "5 min ago", "3 h ago", else the date. */
function seen(at: number, now: number): string {
  const min = Math.round((now - at) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.round(min / 60)} h ago`;
  return new Date(at).toLocaleDateString();
}

/**
 * Hosted, the owner only: which of their machines take this page's notes unattended, and whether
 * one is online now. Says nothing until the service tells (an older service never does).
 */
export function HostedAgents(): ReactElement | null {
  const agents = useReview((s) => s.hostedAgents);
  const now = useNow();
  if (!agents) return null;
  const online = agents.filter((a) => a.online);
  const offline = agents.length > 0 && !online.length;
  const lastSeen = offline ? Math.max(...agents.map((a) => a.lastSeen)) : 0;
  // The live region holds the state only (none, online, offline): the "last seen" beside it changes every minute and
  // would have the whole sentence read out again each time.
  return (
    <div className="composer-agents">
      <span role="status" data-agents={!agents.length ? "none" : offline ? "offline" : "online"}>
        {online.length ? <span className="composer-dot" aria-hidden="true" /> : null}
        {!agents.length
          ? "No machine takes this page's notes on its own: they wait until an agent asks for them."
          : online.length
            ? `Agent on ${online.map((a) => a.name).join(", ")}: notes you send reach it now.`
            : `${agents.map((a) => a.name).join(", ")} ${agents.length === 1 ? "is" : "are"} offline: notes wait until ${agents.length === 1 ? "it comes" : "one comes"} back.`}
      </span>
      {offline ? (
        <span className="composer-seen">
          Last seen <time dateTime={new Date(lastSeen).toISOString()}>{seen(lastSeen, now)}</time>
        </span>
      ) : null}
    </div>
  );
}

/** In the note box's place, for a reader of a public page who is not signed in. */
function ReadOnly(): ReactElement {
  if (!SIGN_IN)
    return (
      <p className="locknote">
        <Lock aria-hidden="true" />
        This page is read-only.
      </p>
    );
  return (
    <Button asChild variant="outline" className="sign-in max-xs:min-h-[var(--touch)]">
      <a href={SIGN_IN} onClick={queueDraft}>
        Sign in to write a note
      </a>
    </Button>
  );
}

export function Composer({ inert }: { inert?: boolean }): ReactElement | null {
  const s = useReview(
    useShallow((r) => ({
      queued: r.queue.length,
      draft: r.draft,
      archived: r.archived,
      canWrite: r.canWrite,
      lockout: r.lockout,
      sending: r.sending,
      lastNote: r.transcript.findLast((e) => e.role === "user" && !e.held),
      inviteName: r.inviteName,
      viewerName: r.viewerName,
      composerError: r.composerError,
      composerRetry: r.composerRetry,
      composerSignIn: r.composerSignIn,
      outboxUnsaved: r.outboxUnsaved,
      rateLimit: r.rateLimit,
      connected: r.connected,
      presence: r.presence,
      since: r.since,
      wake: r.wake,
      unread: r.unread,
      attachInfo: r.attachInfo,
      hostedOwner: r.hostedOwner,
      isPublic: r.isPublic,
    })),
  );
  const now = useNow();
  const n = s.queued;
  const view = presenceView(s, now);
  // While a send is in flight the controls stay in the tab order (readOnly, aria-disabled): `disabled` would drop focus to <body>.
  const locked = s.archived || !!s.lockout;
  const empty = !n && !s.draft.trim();
  const alreadyDone = empty && !!s.lastNote?.end && !s.lastNote.items?.length;
  // The store holds the draft (Send, Done and the notes toggle read it); the form follows it, so a send that clears it clears the box.
  const form = useForm<{ note: string }>({
    values: { note: s.draft },
    resetOptions: { keepErrors: true },
  });
  const send = form.handleSubmit(() => sendAll(false));
  // Nobody listens: what Send does now, and for the owner the way to start an agent.
  const showSaved = view.cls === "idle" && !view.attached && notesGoToAgent(s.hostedOwner);
  useEffect(() => {
    if (showSaved && OWNER) void loadAgentPrompt();
  }, [showSaved]);
  const error = [s.composerError, s.outboxUnsaved ? UNSAVED_WARNING : ""].filter(Boolean).join(" ");
  // Nothing until the service has said who the reader is.
  if (!s.canWrite) return s.lockout || s.inviteName === undefined ? null : <ReadOnly />;
  return (
    <>
      <NameAsk />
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
                          : OWNER || s.hostedOwner
                            ? "Write a note for the agent…"
                            : "Write a note…"
                      }
                      className="composer-input min-h-[38px] max-h-40 resize-none border-0 bg-transparent p-0 shadow-none focus-visible:ring-0 dark:bg-transparent text-[length:var(--fs)] md:text-[length:var(--fs)] max-xs:text-[16px]"
                      disabled={locked}
                      readOnly={s.sending}
                      aria-disabled={s.sending || undefined}
                      onChange={(e) => {
                        field.onChange(e);
                        set({ draft: e.target.value });
                      }}
                      onFocus={() => getRoster()?.setWriting("composer", true)}
                      onBlur={() => {
                        field.onBlur();
                        getRoster()?.setWriting("composer", false);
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
              <Hint viewerName={s.viewerName} hostedOwner={s.hostedOwner} />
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
                disabled={locked || (!!HOSTED && s.inviteName === undefined)}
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
          {/* A refused send is the form's, not the note's: the text is fine, the service was not. */}
          {error ? (
            <Alert variant="destructive" className="composer-error">
              <div className="col-start-2 flex items-center justify-between gap-2">
                <span>{error}</span>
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
                {s.composerSignIn && SIGN_IN ? (
                  <Button asChild size="xs" variant="outline">
                    <a href={SIGN_IN} onClick={queueDraft}>
                      Sign in
                    </a>
                  </Button>
                ) : null}
              </div>
            </Alert>
          ) : null}
          {s.rateLimit ? <RetryBadge until={s.rateLimit} /> : null}
          {/* Said once, when the wait starts; the countdown in the Badge is not announced every second. */}
          <p className="sr-only" role="status">
            {s.rateLimit ? "Too many notes. Sending again soon." : ""}
          </p>
          {/* A listening agent needs no line here: the Agent row (or the presence pill) says so. */}
          {HOSTED && s.hostedOwner ? <HostedAgents /> : null}
          {s.isPublic && !s.hostedOwner && !s.lockout ? (
            <p className="composer-public">
              {s.viewerName ? `You write as ${s.viewerName}. ` : ""}
              The author sees your note first. Other readers see it only if the author releases it.
            </p>
          ) : null}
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
