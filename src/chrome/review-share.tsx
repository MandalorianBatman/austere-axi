// The panel's Share section (every link to the page, New link, Publish) and the Publish form. Data and calls: review-share.ts.
import { useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { Lock } from "lucide-react";
import type { AccessSummary } from "../cli/server.ts";
import type { HostedInvite, ShellPage } from "../shared/hub-api.ts";
import { HOSTED_OFF_HINT, useHostedPages } from "./hosted-state.ts";
import { isOn } from "./review-attach.ts";
import { openShare } from "./review-page.ts";
import {
  copyLink,
  loadShare,
  openPublish,
  publish,
  reachesHere,
  revokeInvite,
  revokeLink,
  useShare,
} from "./review-share.ts";
import type { Published } from "./review-share.ts";
import { set, useReview } from "./review-store.ts";
import { Button } from "@/chrome/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/chrome/ui/dialog";
import { Input } from "@/chrome/ui/input";
import { Label } from "@/chrome/ui/label";
import { Switch } from "@/chrome/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/chrome/ui/tooltip";

function Line({
  kind,
  name,
  meta,
  children,
}: {
  kind: string;
  name: string;
  meta?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <li className="share-row" data-share-row={kind}>
      <span className="share-row-text">
        <span className="share-row-name" title={name}>
          {name}
        </span>
        {meta ? <span className="share-row-meta">{meta}</span> : null}
      </span>
      <span className="share-row-actions">{children}</span>
    </li>
  );
}

function Copy({ text, what }: { text: string | null; what: string }): ReactElement {
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      data-share="copy"
      disabled={!text}
      aria-label={`Copy ${what}`}
      onClick={() => text && copyLink(text, what)}
    >
      Copy
    </Button>
  );
}

const expiry = (at: number | null): string =>
  at ? `until ${new Date(at).toLocaleString()}` : "lasts with the page";

/** The Publish button: grey with a lock while Hosted pages is off, and its tooltip names the switch. */
export function PublishButton(): ReactElement {
  const locked = useHostedPages((s) => s.on === false);
  return locked ? (
    // A Radix tooltip opens on hover and on keyboard focus, which a `title` does not; the button stays focusable.
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-prop="publish"
          data-locked="true"
          aria-disabled="true"
          aria-describedby="publish-locked-why"
          className="opacity-50"
        >
          <Lock aria-hidden="true" />
          Publish
        </Button>
      </TooltipTrigger>
      <TooltipContent>{HOSTED_OFF_HINT}</TooltipContent>
      <span id="publish-locked-why" className="sr-only">
        {HOSTED_OFF_HINT}
      </span>
    </Tooltip>
  ) : (
    <Button
      type="button"
      size="xs"
      variant="outline"
      data-prop="publish"
      title="Publish a hosted link to this page"
      onClick={openPublish}
    >
      Publish
    </Button>
  );
}

/** The owner's Share section: every way into this page, and the buttons to make another. */
export function ShareSection({ here }: { here: ShellPage | undefined }): ReactElement {
  const { links, addresses, hosted, error, hostedError, loaded } = useShare();
  const ask = useReview((s) => s.ask);
  const hostedPages = useHostedPages((s) => s.on);
  useEffect(() => {
    // Also after a dialog closes: a link was made, published or revoked.
    if (!ask) void loadShare();
  }, [ask]);
  const mine = links.filter((l) => reachesHere(l, here));
  const page = hosted?.hosted ?? null;
  const live = page?.invites.filter((i) => i.status === "live") ?? [];
  const empty = loaded && !mine.length && !addresses.length && !page;
  return (
    <section id="panel-share" className="panel-share" aria-label="Share" tabIndex={-1}>
      <h3 className="panel-share-h">Share</h3>
      <ul className="share-list">
        {mine.map((l: AccessSummary) => (
          <Line key={l.id} kind="link" name={l.name} meta={`${l.reaches} · link`}>
            <Copy text={l.link ?? null} what={`link for ${l.name}`} />
            <Button
              type="button"
              size="xs"
              variant="ghost"
              data-share="revoke"
              aria-label={`Revoke the link for ${l.name}`}
              onClick={() => void revokeLink(l)}
            >
              Revoke
            </Button>
          </Line>
        ))}
        {addresses.map((a) => (
          <Line
            key={a.url}
            kind="address"
            name={a.kind === "tailscale" ? "Tailscale" : "Local network"}
            meta={a.host}
          >
            <Copy text={a.url} what="address" />
          </Line>
        ))}
        {page ? (
          <Line
            kind="hosted"
            name="Hosted link"
            meta={page.unlisted ? "anyone with the link" : "invite only"}
          >
            <Copy text={page.url} what="hosted link" />
          </Line>
        ) : null}
        {live.map((i: HostedInvite) => (
          <Line key={i.name} kind="invite" name={i.name} meta={`invite · ${expiry(i.expires_at)}`}>
            <Copy text={i.link} what={`invite for ${i.name}`} />
            <Button
              type="button"
              size="xs"
              variant="ghost"
              data-share="revoke"
              aria-label={`Revoke the invite for ${i.name}`}
              onClick={() => void revokeInvite(i)}
            >
              Revoke
            </Button>
          </Line>
        ))}
      </ul>
      {empty ? <p className="share-note">No links yet.</p> : null}
      {error ? <p className="share-note">{`Some links could not be read: ${error}`}</p> : null}
      {hostedError ? (
        <p className="share-note">{`The hosted link could not be read: ${hostedError}`}</p>
      ) : null}
      {hostedPages && hosted && !hosted.signed_in ? (
        <p className="share-note">
          Publishing needs cloud features on and a signed-in account: run `austere-axi cloud login`.
        </p>
      ) : null}
      <div className="share-actions">
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-share="new-link"
          className="share-new"
          title="A named link for one teammate's device"
          onClick={() => void openShare()}
        >
          New link
        </Button>
        <PublishButton />
      </div>
    </section>
  );
}

const EXPIRES = [
  ["", "With the page"],
  ["30m", "30 minutes"],
  ["12h", "12 hours"],
  ["7d", "7 days"],
  ["2w", "2 weeks"],
] as const;

const close = (): void => set({ ask: null });

function Result({ done }: { done: Published }): ReactElement {
  if (done.kind === "failed")
    return (
      <p className="share-error text-sm" role="alert">
        {done.error}
      </p>
    );
  const url = done.kind === "made" ? done.result.url : done.url;
  return (
    <>
      <Input type="text" className="share-link" readOnly value={url} aria-label="Hosted link" />
      <div className="grid gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-share="copy"
          onClick={() => copyLink(url, "Hosted link")}
        >
          Copy hosted link
        </Button>
        {done.kind === "made_attach_on" ? (
          <p className="text-sm" role="status">
            {done.note}
          </p>
        ) : null}
        {(done.kind === "made" ? done.result.invites : []).map((i) => (
          <div key={i.name} className="share-row" data-share-row="invite">
            <span className="share-row-text">
              <span className="share-row-name">{i.name}</span>
              <span className="share-row-meta">{expiry(i.expires_at)}</span>
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-share="copy"
              aria-label={`Copy invite for ${i.name}`}
              onClick={() => copyLink(i.link, `invite for ${i.name}`)}
            >
              Copy
            </Button>
          </div>
        ))}
        {done.kind === "made" && done.result.other_invites ? (
          <p className="text-sm">{`${done.result.other_invites} other live invite${done.result.other_invites === 1 ? "" : "s"} on this page.`}</p>
        ) : null}
      </div>
    </>
  );
}

/** The Publish form: unlisted, auto-release and invites; then the hosted link. */
export function PublishDialog({ opener }: { opener: HTMLElement | null }): ReactElement {
  const [unlisted, setUnlisted] = useState(false);
  const [auto, setAuto] = useState(false);
  const [names, setNames] = useState("");
  const [expires, setExpires] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Published | null>(null);
  const invite = [
    ...new Set(
      names
        .split(/[,\n]/)
        .map((n) => n.trim())
        .filter(Boolean),
    ),
  ];
  const submit = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setDone(
      await publish({
        unlisted,
        auto: autoOn,
        ...(invite.length ? { invite, ...(expires ? { expires } : {}) } : {}),
      }),
    );
    setBusy(false);
  };
  const attachOn = isOn(useReview((s) => s.attachInfo));
  // An attached agent rules auto out (the server refuses it): not offered, so that refusal cannot be hit.
  const autoOn = auto && !attachOn;
  const finished = done && done.kind !== "failed";
  return (
    <Dialog open onOpenChange={(open) => open || close()}>
      <DialogContent
        className="confirm share"
        showCloseButton={false}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (opener?.isConnected) opener.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{finished ? "Published" : "Publish this page"}</DialogTitle>
          <DialogDescription>
            {finished
              ? "Send reviewers their own invite link, not the page's."
              : "Puts a copy on the hosted service. Publishing again updates the same link."}
          </DialogDescription>
        </DialogHeader>
        {finished ? (
          <Result done={done} />
        ) : (
          <form
            className="share-form grid gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <div className="switch">
              <div className="set-switch-text">
                <Label htmlFor="pub-unlisted" className="font-medium">
                  Unlisted
                </Label>
                <span className="meta">
                  Anyone with the page link may review. Off: invite only.
                </span>
              </div>
              <Switch id="pub-unlisted" checked={unlisted} onCheckedChange={setUnlisted} />
            </div>
            <div className="switch">
              <div className="set-switch-text">
                <Label htmlFor="pub-auto" className="font-medium">
                  Auto-release
                </Label>
                <span className="meta" id="pub-auto-note">
                  {attachOn
                    ? "Attach is on for this page, so auto-release is not available. Turn attach off to use it."
                    : "Reviewers' notes go straight to the agent. Off: held for you."}
                </span>
              </div>
              <Switch
                id="pub-auto"
                checked={autoOn}
                disabled={attachOn}
                aria-describedby="pub-auto-note"
                onCheckedChange={setAuto}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="pub-invite" className="font-medium">
                Invite people
              </Label>
              <Input
                id="pub-invite"
                type="text"
                value={names}
                autoComplete="off"
                placeholder="Names, separated by commas: Ana, Ben"
                onChange={(e) => setNames(e.target.value)}
              />
            </div>
            {invite.length ? (
              <div className="grid gap-2">
                <Label htmlFor="pub-expires" className="font-medium">
                  Invites last
                </Label>
                <select
                  id="pub-expires"
                  className="h-9 rounded-md border bg-transparent px-2 text-sm"
                  value={expires}
                  onChange={(e) => setExpires(e.target.value)}
                >
                  {EXPIRES.map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            {done ? <Result done={done} /> : null}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" aria-disabled={busy || undefined}>
                {busy ? "Publishing…" : "Publish"}
              </Button>
            </DialogFooter>
          </form>
        )}
        {finished ? (
          <DialogFooter>
            <Button type="button" onClick={close}>
              Done
            </Button>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
