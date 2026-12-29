// The panel's Share section (every link to the page, New link, and the page as one file). Data and calls: review-share.ts.
import { useEffect } from "react";
import type { ReactElement, ReactNode } from "react";
import { Copy, FileDown, Link, Network, Plus, Unlink, Wifi } from "lucide-react";
import type { AccessSummary } from "../cli/server.ts";
import type { ShellPage } from "../shared/hub-api.ts";
import { plural } from "./format.ts";
import { openShare } from "./review-page.ts";
import { copyLink, loadShare, reachesHere, revokeLink, useShare } from "./review-share.ts";
import { SID } from "./review-env.ts";
import { useReview } from "./review-store.ts";
import { Button } from "@/chrome/ui/button";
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
/** An address as the row shows it: no scheme, no trailing slash. */
const bare = (url: string): string => url.replace(/^[a-z]+:\/\//i, "").replace(/\/$/, "");

/** The links that reach this page, as the section and its phone summary count them. */
function useLinks(here: ShellPage | undefined): AccessSummary[] {
  return useShare((s) => s.links).filter((l) => reachesHere(l, here));
}

/** Share folded on a phone: "3 addresses". */
export function useShareSummary(here: ShellPage | undefined): string {
  const { addresses, loaded } = useShare();
  const n = useLinks(here).length + addresses.length;
  return loaded && n ? plural(n, "address", "addresses") : "";
}

/** Keeps the section's lists current, folded or not: also after a dialog closes (a link was made or revoked). */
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
  const { addresses, error } = useShare();
  const mine = useLinks(here);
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
            meta={`named link · ${l.expiresAt ? `until ${shortDate(l.expiresAt)}` : reach(l)}`}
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
        <Line kind="file" icon={<FileDown />} name="One file" meta="opens anywhere">
          <Button asChild size="xs" variant="outline">
            <a data-share="export" href={`/s/${SID}/export`}>
              Download
            </a>
          </Button>
        </Line>
      </ul>
      {error ? <p className="share-note">{`Some links could not be read: ${error}`}</p> : null}
    </section>
  );
}
