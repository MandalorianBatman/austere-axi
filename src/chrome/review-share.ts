// The Share section's data and what its buttons do: every link to this page (named links and the network addresses).
// Owner only; the routes are /hub/api (the owner's cookie).
import { create } from "zustand";
import type { AccessSummary, RevokeResponse, ShareListResponse } from "../cli/server.ts";
import type { ListenAddress, SettingsResponse, ShellPage } from "../shared/hub-api.ts";
import { UNREACHABLE } from "./hub-http.ts";
import { copyText } from "./review-clipboard.ts";
import { flash, showBanner } from "./review-banner.ts";
import { SID, thisPage } from "./review-env.ts";
import { setPanelOpen, setSheet, toggleFold } from "./review-store.ts";

type Answer<T> = { ok: true; data: T } | { ok: false; error: string };

/** One call to /hub/api: the answer, or the server's reason for a refusal. Leaving the page stops it. */
async function call<T>(route: string, body?: object): Promise<Answer<T>> {
  const { signal } = thisPage();
  let r: Response;
  try {
    r = await fetch(
      route,
      body === undefined
        ? { headers: { accept: "application/json" }, signal }
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
            signal,
          },
    );
  } catch {
    return { ok: false, error: UNREACHABLE };
  }
  const data = (await r.json().catch(() => ({}))) as T & { error?: string };
  return r.ok
    ? { ok: true, data }
    : { ok: false, error: data.error || `austere-axi answered ${r.status}` };
}

interface ShareState {
  /** Links nobody has claimed yet, from /hub/api/people (every one, whatever it reaches). */
  links: AccessSummary[];
  /** The local-network and Tailscale addresses the server listens on. */
  addresses: ListenAddress[];
  /** Why the lists could not be read; "" when they could. */
  error: string;
  loaded: boolean;
}

export const useShare = create<ShareState>()(() => ({
  links: [],
  addresses: [],
  error: "",
  loaded: false,
}));

/** Reads the section's two sources again. A source that fails leaves the other showing. */
export async function loadShare(): Promise<void> {
  const page = thisPage();
  const [people, settings] = await Promise.all([
    call<ShareListResponse>("/hub/api/people"),
    call<SettingsResponse>("/hub/api/settings"),
  ]);
  if (!page.live()) return;
  useShare.setState({
    links: people.ok ? people.data.links : useShare.getState().links,
    addresses: settings.ok
      ? settings.data.network.addresses.filter(
          (a) => a.kind === "tailscale" || a.kind === "local_network",
        )
      : useShare.getState().addresses,
    error: !people.ok ? people.error : !settings.ok ? settings.error : "",
    loaded: true,
  });
}

/** Whether a link of the server reaches this page: every page, its project's, or this page. */
export function reachesHere(l: AccessSummary, here: ShellPage | undefined): boolean {
  if (l.scope === "all") return true;
  if (l.scope === "page")
    return (
      l.scopeId === SID || l.scopeId === here?.id || !!here?.copies.some((c) => c.id === l.scopeId)
    );
  return !!here && l.scopeId === here.access_project_id;
}

/** Stops a named link (an unclaimed one) at once. */
export async function revokeLink(l: AccessSummary): Promise<void> {
  const page = thisPage();
  const r = await call<RevokeResponse>(`/hub/api/people/${l.id}/revoke`, {});
  if (!page.live()) return;
  if (!r.ok) return showBanner(`Could not revoke the link for ${l.name}: ${r.error}`);
  flash(`The link for ${l.name} no longer works.`);
  await loadShare();
}

export const copyLink = (text: string, what: string): void => void copyText(text, what);

/** Share… was just chosen: the menu that closes must not take focus back from the section. */
let sharing = false;
export const shareFocusing = (): boolean => sharing;

/** Brings the Share section into view: opens the panel (and, on a phone, its sheet), then scrolls to it. */
export function showShare(): void {
  setPanelOpen(true);
  setSheet(true);
  // A phone's sheet opens with Share folded: unfold it.
  toggleFold("share", true);
  // The panel may not be drawn yet (it was closed, or the sheet is opening): look again for a moment.
  let frames = 30;
  sharing = true;
  setTimeout(() => (sharing = false), 1000);
  // Another page's section is not the one asked for.
  const page = thisPage();
  const focus = (): void => {
    if (!page.live()) return;
    const el = document.getElementById("panel-share");
    if (!el) return void (frames-- > 0 && requestAnimationFrame(focus));
    el.scrollIntoView({ block: "nearest" });
    el.focus({ preventScroll: true });
  };
  requestAnimationFrame(focus);
}
