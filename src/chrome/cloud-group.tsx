// The local hub's "On austere cloud" group in Pages: the account's pages on austere cloud that are not pages of this
// hub (hub-store.ts `cloudPages`, GET /hub/api/cloud/pages), under the local list. A row is a Pages row that opens on
// the service in a new tab; it says when the page expires and nothing about notes, which the service does not count.
import type { ReactElement } from "react";
import { Cloud, ExternalLink } from "lucide-react";
import type { CloudPage, CloudPagesResponse } from "../shared/hub-api.ts";
import { Expiry, NEVER } from "./expiry.tsx";
import { Empty, usePhone } from "./hub-parts.tsx";
import { useHub } from "./hub-store.ts";

const CLOUD_GROUP = "On austere cloud";

/** A cloud page's name in a row. */
const cloudTitle = (p: Pick<CloudPage, "title">): string => p.title?.trim() || "Untitled page";

/** What a cloud page's link says of itself to a screen reader, after its title: it leaves the hub. */
const CLOUD_OPENS = "opens on austere cloud, in a new tab";

/**
 * Whether the group is drawn. Not while cloud features are off or this machine is signed out, and not when the account
 * has no page besides the ones here. A state this build does not know is drawn as the service not reached.
 */
const cloudShown = (c: CloudPagesResponse | null): c is CloudPagesResponse =>
  !!c && c.state !== "off" && c.state !== "signed_out" && (c.state !== "ok" || c.pages.length > 0);

/** The group's one plain line when the service did not answer. */
const CLOUD_UNREACHABLE = "Could not reach austere cloud.";

/** `phone`: no header names the last cell, so the cell says what its date is. */
function CloudOnlyRow({ p, phone }: { p: CloudPage; phone: boolean }): ReactElement {
  return (
    <li className="row prow cloud-only" data-cloud-page={p.id}>
      <span className="status flex shrink-0 items-center" aria-hidden="true">
        <Cloud className="c-cloud" />
      </span>
      {/* Another origin, which refuses a frame: a link out, as the hub's other outside links are. */}
      <a className="row-title" href={p.url} target="_blank" rel="noopener noreferrer">
        {cloudTitle(p)}
        <span className="sr-only"> ({CLOUD_OPENS})</span>
      </a>
      <ExternalLink className="c-out" aria-hidden="true" />
      <span className="grow" aria-hidden="true" />
      {p.public ? <span className="c-public">Public</span> : null}
      {p.public ? (
        <Expiry ms={NEVER} spelled={phone} />
      ) : p.expires_at != null ? (
        <Expiry ms={p.expires_at} spelled={phone} />
      ) : null}
    </li>
  );
}

export function CloudGroup(): ReactElement | null {
  const cloud = useHub((s) => s.cloudPages);
  const phone = usePhone();
  if (!cloudShown(cloud)) return null;
  const ok = cloud.state === "ok";
  return (
    <section className="cloud-group" aria-labelledby="h-cloud">
      <div className="grp-h">
        <h2 id="h-cloud">
          {CLOUD_GROUP}
          {ok ? <span className="n">{cloud.pages.length}</span> : null}
        </h2>
        {ok ? (
          <>
            {/* The account last: a long address is cut, not what the group is. */}
            <p className="hint">
              Not on this computer: they open on austere cloud.
              {cloud.account ? ` Signed in as ${cloud.account}.` : null}
            </p>
            {/* The last cell's name, as the list above has Updated: each row's own cell says it to a screen reader. */}
            <span className="c-exp" aria-hidden="true">
              Expires
            </span>
          </>
        ) : null}
      </div>
      {ok ? (
        <ul className="rows" aria-label={CLOUD_GROUP}>
          {cloud.pages.map((p) => (
            <CloudOnlyRow key={p.id} p={p} phone={phone} />
          ))}
        </ul>
      ) : (
        <Empty>{CLOUD_UNREACHABLE}</Empty>
      )}
    </section>
  );
}
