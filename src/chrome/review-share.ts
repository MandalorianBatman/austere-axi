// The Share section's data and what its buttons do: every link to this page (local named links, the network addresses,
// the hosted link and its invites) and Publish. Owner on the local server only; the routes are /hub/api (the owner's cookie).
import { create } from "zustand";
import type { AccessSummary, RevokeResponse, ShareListResponse } from "../cli/server.ts";
import type {
  HostedErrorCode,
  HostedInvite,
  HostedResponse,
  ListenAddress,
  PublishRequest,
  PublishResult,
  RevokeInviteResult,
  SettingsResponse,
  ShellPage,
} from "../shared/hub-api.ts";
import { setHostedPages } from "./hosted-state.ts";
import { UNREACHABLE } from "./hub-http.ts";
import { copyText } from "./review-clipboard.ts";
import { flash, showBanner } from "./review-banner.ts";
import { SID } from "./review-env.ts";
import { set, setPanelOpen, setSheet } from "./review-store.ts";

type Answer<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; error: string; code?: string };

/** One call to /hub/api: the answer, or the server's reason (and its code) for a refusal. */
async function call<T>(route: string, body?: object): Promise<Answer<T>> {
  let r: Response;
  try {
    r = await fetch(
      route,
      body === undefined
        ? { headers: { accept: "application/json" } }
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          },
    );
  } catch {
    return { ok: false, status: 0, error: UNREACHABLE };
  }
  const data = (await r.json().catch(() => ({}))) as T & {
    error?: string;
    code?: string;
  };
  return r.ok
    ? { ok: true, data }
    : {
        ok: false,
        status: r.status,
        error: data.error || `austere-axi answered ${r.status}`,
        code: data.code,
      };
}

interface ShareState {
  /** Links nobody has claimed yet, from /hub/api/people (every one, whatever it reaches). */
  links: AccessSummary[];
  /** The local-network and Tailscale addresses the server listens on. */
  addresses: ListenAddress[];
  hosted: HostedResponse | null;
  /** Why the local lists or the hosted link could not be read; "" when they could. */
  error: string;
  hostedError: string;
  loaded: boolean;
}

export const useShare = create<ShareState>()(() => ({
  links: [],
  addresses: [],
  hosted: null,
  error: "",
  hostedError: "",
  loaded: false,
}));

/** The hosted link and its invites, and the two facts the lock reads. */
export async function loadHosted(): Promise<HostedResponse | null> {
  const r = await call<HostedResponse>(`/hub/api/page/${SID}/hosted`);
  if (r.ok) {
    setHostedPages(r.data.hosted_pages);
    useShare.setState({ hosted: r.data, hostedError: "" });
    return r.data;
  }
  useShare.setState({ hostedError: r.error });
  return null;
}

/** Reads the section's three sources again. A source that fails leaves the others showing. */
export async function loadShare(): Promise<void> {
  const [people, settings] = await Promise.all([
    call<ShareListResponse>("/hub/api/people"),
    call<SettingsResponse>("/hub/api/settings"),
    loadHosted(),
  ]);
  if (settings.ok) setHostedPages(settings.data.cloud.hosted_pages);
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
  return !!here && l.scopeId === here.project_id;
}

/** Stops a named link (an unclaimed one) at once. */
export async function revokeLink(l: AccessSummary): Promise<void> {
  const r = await call<RevokeResponse>(`/hub/api/people/${l.id}/revoke`, {});
  if (!r.ok) return showBanner(`Could not revoke the link for ${l.name}: ${r.error}`);
  flash(`The link for ${l.name} no longer works.`);
  await loadShare();
}

/** Stops a hosted invite's link at once. */
export async function revokeInvite(i: HostedInvite): Promise<void> {
  const r = await call<RevokeInviteResult>(`/hub/api/page/${SID}/hosted/revoke`, { name: i.name });
  if (!r.ok) return showBanner(`Could not revoke the invite for ${i.name}: ${r.error}`);
  flash(`The invite for ${i.name} no longer works.`);
  await loadHosted();
}

export const copyLink = (text: string, what: string): void => void copyText(text, what);

/** Brings the Share section into view: opens the panel (and, on a phone, its sheet), then scrolls to it. */
export function showShare(): void {
  setPanelOpen(true);
  setSheet(true);
  // After the panel has drawn.
  setTimeout(() => {
    const el = document.getElementById("panel-share");
    el?.scrollIntoView({ block: "nearest" });
    el?.focus({ preventScroll: true });
  }, 0);
}

/** Opens the Publish form. */
export function openPublish(): void {
  const active = document.activeElement;
  set({
    ask: {
      kind: "publish",
      opener: active instanceof HTMLElement ? active : null,
    },
  });
}

/** How a publish ended: the link made, or the link that exists with a warning, or why nothing was published. */
export type Published =
  | { kind: "made"; result: PublishResult }
  | { kind: "warned"; url: string; warning: string }
  | { kind: "failed"; error: string; code?: HostedErrorCode | string };

/**
 * The CLI's `publish` for this page. 409 `attach_on` is two things: refused before anything was published, or a page that
 * is published with `auto` while an agent attached meanwhile (no `url` in the body). Which one is asked of the server.
 */
export async function publish(body: PublishRequest): Promise<Published> {
  const had = !!useShare.getState().hosted?.hosted;
  const r = await call<PublishResult>(`/hub/api/page/${SID}/publish`, body);
  if (r.ok) {
    await loadShare();
    return { kind: "made", result: r.data };
  }
  if (r.code === "attach_on") {
    const now = await loadHosted();
    if (now?.hosted)
      return {
        kind: "warned",
        url: now.hosted.url,
        // No link before and one now: the publish went through. A link that was there already: the answer cannot say.
        warning: had
          ? `This page already had a hosted link, and this publish may not have gone through: ${r.error}`
          : `Published, with a warning: ${r.error}`,
      };
  }
  return { kind: "failed", error: r.error, code: r.code };
}
