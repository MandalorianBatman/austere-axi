// The panel's Share section (every link to the page, New link, Publish) and the Publish form. Data and calls: review-share.ts.
import { useEffect, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { Cloud, Copy, Link, Lock, Network, Plus, Unlink, Wifi, X } from "lucide-react";
import type { AccessSummary } from "../cli/server.ts";
import type { HostedInvite, ShellPage } from "../shared/hub-api.ts";
import { plural } from "./format.ts";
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
import { isNarrow, set, useReview } from "./review-store.ts";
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
import { Popover, PopoverAnchor, PopoverContent } from "@/chrome/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/chrome/ui/tooltip";

/** One way into the page: its icon, a name in the first column, the detail in the second, then its buttons. */
function Line({
  kind,
  icon,
  name,
  meta,
  mono,
  sub,
  children,
}: {
  kind: string;
  icon?: ReactNode;
  name: string;
  meta?: string;
  mono?: boolean;
  sub?: boolean;
  children?: ReactNode;
}): ReactElement {
  return (
    <li className={`share-row${sub ? " sub" : ""}`} data-share-row={kind}>
      {icon ? (
        <span className="share-icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className="share-row-name" title={name}>
        {name}
      </span>
      <span className={`share-row-meta${mono ? " mono" : ""}`} title={meta}>
        {meta}
      </span>
      {children ? <span className="share-row-actions">{children}</span> : null}
    </li>
  );
}

/** A row's icon button: Copy, or Revoke (an unlink icon); its name is the label. */
function RowButton({
  label,
  title,
  kind,
  disabled,
  onClick,
  children,
}: {
  label: string;
  title: string;
  kind: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactElement;
}): ReactElement {
  return (
    <Button
      type="button"
      size="icon-xs"
      variant="ghost"
      className="share-btn-icon"
      data-share={kind}
      disabled={disabled}
      aria-label={label}
      title={title}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function CopyButton({ text, what }: { text: string | null; what: string }): ReactElement {
  return (
    <RowButton
      label={`Copy ${what}`}
      title="Copy"
      kind="copy"
      disabled={!text}
      onClick={() => text && copyLink(text, what)}
    >
      <Copy aria-hidden="true" />
    </RowButton>
  );
}

const shortDate = (at: number): string =>
  new Date(at).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const expiry = (at: number | null): string =>
  at ? `until ${shortDate(at)}` : "lasts with the page";
/** An address as the row shows it: no scheme, no trailing slash. */
const bare = (url: string): string => url.replace(/^[a-z]+:\/\//i, "").replace(/\/$/, "");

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
          className="share-publish locked"
          data-prop="publish"
          data-locked="true"
          aria-disabled="true"
          aria-describedby="publish-locked-why"
        >
          <Lock aria-hidden="true" />
          Publish
        </Button>
      </TooltipTrigger>
      {/* Under the button, at its right edge, wrapped to the panel: the board's tooltip, not shadcn's inverted one. */}
      <TooltipContent side="bottom" align="end" sideOffset={6} className="panel-tip">
        {HOSTED_OFF_HINT}
      </TooltipContent>
      <span id="publish-locked-why" className="sr-only">
        {HOSTED_OFF_HINT}
      </span>
    </Tooltip>
  ) : (
    <Button
      type="button"
      size="xs"
      className="share-publish"
      data-prop="publish"
      title="Publish a hosted link to this page"
      onClick={openPublish}
    >
      Publish
    </Button>
  );
}

/** The links of this page, as the section and its phone summary count them. */
function useLinks(here: ShellPage | undefined): {
  mine: AccessSummary[];
  live: HostedInvite[];
} {
  const { links, hosted } = useShare();
  return {
    mine: links.filter((l) => reachesHere(l, here)),
    live: hosted?.hosted?.invites.filter((i) => i.status === "live") ?? [],
  };
}

/** Share folded on a phone: "3 addresses · not published", or "Hosted · 2 invites" once published. */
export function useShareSummary(here: ShellPage | undefined): string {
  const { addresses, hosted, loaded } = useShare();
  const { mine, live } = useLinks(here);
  if (!loaded) return "";
  if (hosted?.hosted) return live.length ? `Hosted · ${plural(live.length, "invite")}` : "Hosted";
  const n = mine.length + addresses.length;
  return [n ? plural(n, "address", "addresses") : "", hosted ? "not published" : ""]
    .filter(Boolean)
    .join(" · ");
}

/** Keeps the section's lists current, folded or not: also after a dialog closes (a link was made, published or revoked). */
export function useShareData(): void {
  const ask = useReview((s) => s.ask);
  useEffect(() => {
    if (!ask) void loadShare();
  }, [ask]);
}

const reach = (l: AccessSummary): string =>
  l.scope === "all" ? "every page" : l.scope === "page" ? "this page" : "this project";

/** The owner's Share section: every way into this page, and the buttons to make another. */
export function ShareSection({ here }: { here: ShellPage | undefined }): ReactElement {
  const { addresses, hosted, error, hostedError, loaded } = useShare();
  const { mine, live } = useLinks(here);
  const hostedPages = useHostedPages((s) => s.on);
  const page = hosted?.hosted ?? null;
  return (
    <section id="panel-share" className="panel-share" aria-label="Share" tabIndex={-1}>
      <div className="panel-share-h">
        <h3>Share</h3>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          data-share="new-link"
          className="share-new"
          title="A named link for one teammate's device"
          onClick={() => void openShare()}
        >
          <Plus aria-hidden="true" />
          New link
        </Button>
      </div>
      <ul className="share-list">
        {mine.map((l: AccessSummary) => (
          <Line
            key={l.id}
            kind="link"
            icon={<Link />}
            name={l.name}
            meta={`named link · ${l.expiresAt ? expiry(l.expiresAt) : reach(l)}`}
          >
            <RowButton
              label={`Revoke the link for ${l.name}`}
              title="Revoke"
              kind="revoke"
              onClick={() => void revokeLink(l)}
            >
              <Unlink aria-hidden="true" />
            </RowButton>
            <CopyButton text={l.link ?? null} what={`link for ${l.name}`} />
          </Line>
        ))}
        {addresses.map((a) => (
          <Line
            key={a.url}
            kind="address"
            icon={a.kind === "tailscale" ? <Network /> : <Wifi />}
            name={a.kind === "tailscale" ? "Tailscale" : "Local network"}
            meta={bare(a.url)}
            mono
          >
            <CopyButton text={a.url} what="address" />
          </Line>
        ))}
        {page ? (
          <>
            <Line kind="hosted" icon={<Cloud />} name="Hosted" meta={bare(page.url)} mono>
              <CopyButton text={page.url} what="hosted link" />
            </Line>
            {live.map((i: HostedInvite) => (
              <Line
                key={i.name}
                kind="invite"
                name={i.name}
                meta={`invite · ${expiry(i.expires_at)}`}
                sub
              >
                <RowButton
                  label={`Revoke the invite for ${i.name}`}
                  title="Revoke"
                  kind="revoke"
                  onClick={() => void revokeInvite(i)}
                >
                  <Unlink aria-hidden="true" />
                </RowButton>
                <CopyButton text={i.link} what={`invite for ${i.name}`} />
              </Line>
            ))}
            <li className="share-row sub share-mode" data-share-row="mode">
              <span>
                {`${page.public ? "Public" : page.unlisted ? "Unlisted" : "Invite only"} · ${page.auto ? "their notes go to the agent" : "their notes wait for you"}`}
              </span>
              {hostedPages === false ? null : (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  data-share="invite"
                  title="Invite more people: publishing again keeps the same link"
                  onClick={openPublish}
                >
                  Invite
                </Button>
              )}
            </li>
          </>
        ) : (
          <Line
            kind="hosted"
            icon={<Cloud />}
            name="Hosted link"
            meta={loaded && !hostedError ? "Not published" : ""}
          >
            <PublishButton />
          </Line>
        )}
      </ul>
      {error ? <p className="share-note">{`Some links could not be read: ${error}`}</p> : null}
      {hostedError ? (
        <p className="share-note">{`The hosted link could not be read: ${hostedError}`}</p>
      ) : null}
      {hostedPages && hosted && !hosted.signed_in ? (
        <p className="share-note">
          Publishing needs cloud features on and a signed-in account: run `austere-axi cloud login`.
        </p>
      ) : null}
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
        {done.kind === "made" && done.result.public_error ? (
          <p className="share-error text-sm" role="alert">
            {done.result.public_error}
          </p>
        ) : null}
        {(done.kind === "made" ? done.result.invites : []).map((i) => (
          <div key={i.name} className="share-row" data-share-row="invite">
            <span className="share-row-name">{i.name}</span>
            <span className="share-row-meta">{expiry(i.expires_at)}</span>
            <span className="share-row-actions">
              <CopyButton text={i.link} what={`invite for ${i.name}`} />
            </span>
          </div>
        ))}
        {done.kind === "made" && done.result.other_invites ? (
          <p className="text-sm">{`${done.result.other_invites} other live invite${done.result.other_invites === 1 ? "" : "s"} on this page.`}</p>
        ) : null}
      </div>
    </>
  );
}

/** One choice of the Publish form: a native radio or checkbox, its name, and what it means under it. */
function Choice({
  type,
  id,
  name,
  checked,
  disabled,
  describedBy,
  label,
  note,
  onChange,
}: {
  type: "radio" | "checkbox";
  id: string;
  name?: string;
  checked: boolean;
  disabled?: boolean;
  describedBy: string;
  label: string;
  note: string;
  onChange: (checked: boolean) => void;
}): ReactElement {
  return (
    <div className="pub-opt">
      <input
        type={type}
        id={id}
        name={name}
        checked={checked}
        disabled={disabled}
        aria-describedby={describedBy}
        onChange={(e) => onChange(e.currentTarget.checked)}
      />
      <span className="pub-opt-text">
        <Label htmlFor={id} className="font-normal">
          {label}
        </Label>
        <span className="pub-opt-note" id={describedBy}>
          {note}
        </span>
      </span>
    </div>
  );
}

/**
 * Who to invite, as one field: each name a tag with its ×, then a box for the next. Enter or a comma makes the typed
 * name a tag, Backspace in the empty box takes the last tag back; a pasted "Ana, Ben" becomes two tags.
 */
function InviteField({
  names,
  pending,
  onNames,
  onPending,
}: {
  names: string[];
  pending: string;
  onNames: (names: string[]) => void;
  onPending: (text: string) => void;
}): ReactElement {
  const input = useRef<HTMLInputElement>(null);
  const add = (more: string[]): void =>
    onNames([...new Set([...names, ...more.map((n) => n.trim()).filter(Boolean)])]);
  return (
    <div
      className="pub-field"
      // A click on the field's empty room puts the caret in its box.
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        input.current?.focus();
      }}
    >
      {names.map((name) => (
        <span className="pub-tag" key={name}>
          {name}
          <button
            type="button"
            className="pub-tag-x"
            aria-label={`Remove ${name}`}
            // A click leaves the caret in the box: its blur would make a tag of the typed name first.
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => {
              onNames(names.filter((n) => n !== name));
              input.current?.focus();
            }}
          >
            <X aria-hidden="true" />
          </button>
        </span>
      ))}
      <input
        ref={input}
        id="pub-invite"
        type="text"
        aria-label="Invite people"
        placeholder="Add a name"
        autoComplete="off"
        value={pending}
        onChange={(e) => {
          const parts = e.currentTarget.value.split(/[,\n]/);
          const rest = parts.pop() ?? "";
          if (parts.length) add(parts);
          onPending(rest.trimStart());
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && pending.trim()) {
            // A name to add, not the form to send.
            e.preventDefault();
            add([pending]);
            onPending("");
          } else if (e.key === "Backspace" && !pending && names.length) {
            e.preventDefault();
            onPending(names[names.length - 1]);
            onNames(names.slice(0, -1));
          }
        }}
        onBlur={() => {
          if (!pending.trim()) return;
          add([pending]);
          onPending("");
        }}
      />
    </div>
  );
}

/** The Publish form: invite only, unlisted or public, who to invite, whether their notes go straight on; then the hosted link. */
export function PublishDialog({ opener }: { opener: HTMLElement | null }): ReactElement {
  const [access, setAccess] = useState<"invite" | "unlisted" | "public">("invite");
  const isPublic = access === "public";
  const wasPublic = useShare((s) => !!s.hosted?.hosted?.public);
  const [byline, setByline] = useState("");
  const [auto, setAuto] = useState(false);
  const [names, setNames] = useState<string[]>([]);
  const [pending, setPending] = useState("");
  const [expires, setExpires] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Published | null>(null);
  // The tags and what is still typed in the box: a name not yet made a tag is invited too.
  const invite = [...new Set([...names, pending.trim()].filter(Boolean))];
  const submit = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setDone(
      await publish(
        isPublic
          ? { public: true, ...(byline.trim() ? { byline } : {}) }
          : {
              unlisted: access === "unlisted",
              auto: autoOn,
              ...(invite.length ? { invite, ...(expires ? { expires } : {}) } : {}),
            },
      ),
    );
    setBusy(false);
  };
  const attachInfo = useReview((s) => s.attachInfo);
  const attachOn = isOn(attachInfo);
  // An attached agent rules auto out (the server refuses it): not offered, so that refusal cannot be hit. Nor before
  // the page's attach state is known (a #publish link can open the form first).
  const autoOff = isPublic || attachOn || !attachInfo;
  const autoOn = auto && !autoOff;
  const finished = done && done.kind !== "failed";
  const title = finished ? "Published" : "Publish a hosted link";
  const description = finished
    ? done.kind === "made" && done.result.public
      ? "Anyone with this link can read the page."
      : "Send reviewers their own invite link, not the page's."
    : "Uploads this page so people off your network can review it. Publishing again updates the same link.";
  const giveBack = (e: Event): void => {
    e.preventDefault();
    if (opener?.isConnected) opener.focus();
  };
  const body = (
    <>
      {finished ? (
        <Result done={done} />
      ) : (
        <form
          className="share-form grid gap-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <fieldset className="pub-group">
            <legend className="sr-only">Who may open it</legend>
            <Choice
              type="radio"
              id="pub-invite-only"
              name="pub-visibility"
              checked={access === "invite"}
              describedBy="pub-invite-only-note"
              label="Invite only"
              note="Each invite is a link for one named reviewer."
              onChange={(on) => on && setAccess("invite")}
            />
            <Choice
              type="radio"
              id="pub-unlisted"
              name="pub-visibility"
              checked={access === "unlisted"}
              describedBy="pub-unlisted-note"
              label="Unlisted"
              note="Anyone with the link can open it and leave notes."
              onChange={(on) => on && setAccess("unlisted")}
            />
            <Choice
              type="radio"
              id="pub-public"
              name="pub-visibility"
              checked={isPublic}
              describedBy="pub-public-note"
              label="Public"
              note="Anyone can find it in search and read it. People sign in to write notes. It stays up until you take it down."
              onChange={(on) => on && setAccess("public")}
            />
          </fieldset>
          {wasPublic && !isPublic ? (
            <p className="pub-opt-note" role="status">
              This page is public now. It stops being public if you publish it this way.
            </p>
          ) : null}
          {isPublic ? (
            <div className="grid gap-1.5">
              <Label htmlFor="pub-byline" className="font-medium">
                Name shown on the page
              </Label>
              <Input
                id="pub-byline"
                type="text"
                maxLength={80}
                placeholder="Leave empty to show none"
                autoComplete="off"
                value={byline}
                onChange={(e) => setByline(e.currentTarget.value)}
              />
            </div>
          ) : (
            <InviteField
              names={names}
              pending={pending}
              onNames={setNames}
              onPending={setPending}
            />
          )}
          {invite.length && !isPublic ? (
            <div className="grid gap-1.5">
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
          <Choice
            type="checkbox"
            id="pub-auto"
            checked={autoOn}
            disabled={autoOff}
            describedBy="pub-auto-note"
            label="Send their notes straight to the agent"
            note={
              isPublic
                ? "Not available for a public page: notes wait for you to release them."
                : attachOn
                  ? "Attach is on for this page, so this is not available. Turn attach off to use it."
                  : "Off: their notes wait for you to release them."
            }
            onChange={setAuto}
          />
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
    </>
  );
  // Opened from the panel's Share section on a wide screen: a popover under its button. From a menu, a link or a phone: a dialog.
  if (opener?.closest("#panel-share") && !isNarrow())
    return (
      <Popover open onOpenChange={(open) => open || close()}>
        <PopoverAnchor virtualRef={{ current: opener }} />
        <PopoverContent
          className="publish-pop"
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          aria-labelledby="publish-pop-title"
          aria-describedby="publish-pop-text"
          onCloseAutoFocus={giveBack}
        >
          <h2 className="publish-pop-title" id="publish-pop-title">
            {title}
          </h2>
          <p className="publish-pop-text" id="publish-pop-text">
            {description}
          </p>
          {body}
        </PopoverContent>
      </Popover>
    );
  return (
    <Dialog open onOpenChange={(open) => open || close()}>
      <DialogContent
        className="confirm share publish"
        showCloseButton={false}
        onCloseAutoFocus={giveBack}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  );
}
