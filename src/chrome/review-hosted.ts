// A hosted page (austere-cloud, docs/sync-protocol.md): a reviewer's page that has
// no owner controls. It trades its invite for a frame token, then syncs over the page's WebSocket instead of the local
// event stream; notes go out through the outbox (review-outbox.ts).
//
// Everything a page holds lives in its visit (`Visit`): the owner's app on austere-cloud shows one page after another in
// the same document, and a page left keeps nothing running (its socket stops, its listeners and loops go quiet) and
// hands nothing (cursor, invite, publish time) to the next.
import { EDIT_SYNC_VERSION, SYNC_VERSION, noteItemsLimit, syncProtocols } from "../shared/sync.ts";
import type { NoteItem, PageRow, ReceivedChanges, ReceivedFrame } from "../shared/sync.ts";
import { LOADER_TAG, packedTag } from "../shared/standalone.ts";
import { openSyncSocket } from "./sync-socket.ts";
import type { SyncClose, SyncSocket } from "./sync-socket.ts";
import { BOOT, HOSTED, LS, NAME_MAX, SID, SIGN_IN, thisPage } from "./review-env.ts";
import type { PageVisit } from "./review-env.ts";
import { reload, showBanner } from "./review-banner.ts";
import type { BannerAction } from "./review-banner.ts";
import { getFrame } from "./review-bridge.ts";
import { getSync, mine, refreshPending, sendWhenDue, setSync, settle } from "./review-outbox.ts";
import { editOfAnnotation } from "./review-note-marks.ts";
import { getRoster } from "./review-presence.ts";
import { S, set } from "./review-store.ts";
import { mergeEntries } from "./review-transcript.ts";
import { frameTheme } from "./theme.ts";
import type { Entry, QueueItem } from "./review-types.ts";

// Hosted pages are invite-only by default (Q16). An invite link carries its token in the fragment,
// `#i=<token>`, which never reaches the server: keep it for this page and take it out of the address
// bar. Same-origin calls send it as X-Austere-Invite, the socket as a subprotocol.
const inviteKey = (id: string): string => `austere:invite:${id}`;
const TOKEN = /^[A-Za-z0-9_-]{16,256}$/;
/** The invite the address carried, by page: used as given, also when storage refuses to keep it. */
const fromLinks = new Map<string, string>();
// The link's token is for the page this document was served for (HOSTED and SID are still that page's here).
if (HOSTED) {
  const fromLink = new URLSearchParams(location.hash.slice(1)).get("i");
  // The router's own entry (the owner's app) keeps its state: only the fragment goes.
  if (fromLink !== null)
    history.replaceState(history.state, "", location.pathname + location.search);
  // The link's token is used as given; storing it lets a reload (or the next visit) without the fragment reuse it.
  if (fromLink !== null && TOKEN.test(fromLink)) {
    fromLinks.set(SID, fromLink);
    LS.set(inviteKey(SID), fromLink);
  }
}
// Another invite link opened in this tab changes only the fragment, so the page does not load again by itself: reload,
// keeping the fragment, so the intake above takes it (and strips it). Asked of the page shown when it happens: in the
// owner's app that started at the hub, a hosted page opened later takes its invite links too.
window.addEventListener("hashchange", () => {
  if (HOSTED && new URLSearchParams(location.hash.slice(1)).has("i")) location.reload();
});

/** The invite this browser has for page `id`, if any: the link's, else the one it kept. */
function storedInvite(id: string): string | null {
  const linked = fromLinks.get(id);
  if (linked) return linked;
  const stored = LS.get<unknown>(inviteKey(id), null);
  return typeof stored === "string" && TOKEN.test(stored) ? stored : null;
}

/** One showing of a hosted page: what it learned and what it runs, all of it gone with the page. */
interface Visit {
  page: PageVisit;
  /** Aborted when the visit ends: its page is left, or it is stopped while the page stays (a boundary's fallback). */
  signal: AbortSignal;
  /** The invite this page uses (none on an unlisted page, or once the service has said it is not valid here). */
  invite: string | null;
  /** The page row's publishedAt the page was opened for; a later one offers a reload. */
  publishedAt: number | undefined;
  /** Highest row seq applied: a reconnect pulls after it. */
  cursor: number;
  /** The service let this browser in on the owner's sign-in cookie (`publish login`), not an invite. */
  ownerView: boolean;
  /** The latest "who is this viewer now" check: an older one stops. */
  asks: number;
  socket: SyncSocket | null;
}
let current: Visit | null = null;

/** The visit still runs: check it after every await and in every listener, before writing anything the page shows. */
const alive = (v: Visit): boolean => !v.signal.aborted;

/** `signal`, also aborted after `ms` (AbortSignal.any where the browser has it: Safari 17.4, Chrome 116, Firefox 124). */
function withTimeout(signal: AbortSignal, ms: number): AbortSignal {
  if (typeof AbortSignal.any === "function")
    return AbortSignal.any([signal, AbortSignal.timeout(ms)]);
  const ctl = new AbortController();
  const stop = (): void => ctl.abort();
  signal.addEventListener("abort", stop, { once: true });
  setTimeout(stop, ms);
  return ctl.signal;
}

/** The invite this page uses, for a request that must carry it (the report). */
export const getInvite = (): string | null => current?.invite ?? null;

/** Nothing more can be sent: say why in the presence label and the banner, and stop syncing. */
function lock(label: string, message: string, actions: BannerAction[] = []): void {
  set({ lockout: label, connected: false });
  getSync()?.stop();
  showBanner(message, actions);
}

/** Locks on an answer that means this reviewer cannot get in (403) or the page is gone (404) or taken down (410). */
function refused(v: Visit, status: number): boolean {
  if (status === 403) {
    const actions: BannerAction[] = SIGN_IN ? [{ label: "Sign in", href: SIGN_IN }] : [];
    const orSignIn = SIGN_IN ? " Or sign in with the account the owner shared it with." : "";
    if (v.ownerView)
      lock(
        "Signed out",
        `Your owner sign-in has expired. ${SIGN_IN ? "Sign in again, or run" : "Run"} \`austere-axi publish login <file>\` for a new link.`,
        actions,
      );
    else if (v.invite)
      lock(
        "Invite no longer valid",
        `This invite is no longer valid. Ask the page owner for a new link.${orSignIn}`,
        actions,
      );
    else
      lock(
        "Invite required",
        `This page is invite-only. Open it from the link the page owner sent you.${orSignIn}`,
        actions,
      );
  } else if (status === 410) lock("Page removed", "This page was taken down.");
  else if (status === 404) lock("Page removed", "This page is no longer available.");
  else return false;
  return true;
}

interface AssetToken {
  status: number;
  token?: string;
  name?: string | null;
  title?: string;
  owner?: boolean;
  canWrite?: boolean;
}

/**
 * POST {base}/asset-token: trades the invite (none on an unlisted page) or the owner's sign-in
 * cookie for a 10-minute frame token, the page title, who the viewer is and whether they can write notes.
 * Aborted with the page (and by `timeoutMs`, when given).
 */
async function requestAssetToken(v: Visit, timeoutMs?: number): Promise<AssetToken> {
  const signal = timeoutMs ? withTimeout(v.signal, timeoutMs) : v.signal;
  return tokenAnswer(
    await fetch(`${v.page.base}/asset-token`, {
      method: "POST",
      headers: v.invite ? { "X-Austere-Invite": v.invite } : {},
      signal,
    }),
  );
}

/** What the asset-token route answered, its fields checked. */
async function tokenAnswer(r: Response): Promise<AssetToken> {
  if (!r.ok) return { status: r.status };
  const d = (await r.json().catch(() => null)) as {
    token?: unknown;
    name?: unknown;
    title?: unknown;
    owner?: unknown;
    canWrite?: unknown;
  } | null;
  const token =
    typeof d?.token === "string" && /^[A-Za-z0-9_-]+$/.test(d.token) ? d.token : undefined;
  return {
    status: r.status,
    token,
    name: typeof d?.name === "string" && d.name ? d.name.slice(0, NAME_MAX) : null,
    title: typeof d?.title === "string" && d.title ? d.title : undefined,
    owner: d?.owner === true,
    canWrite: d?.canWrite !== false,
  };
}

/** Loads the frame of the page shown (a frame reload, review-frame.ts). */
export async function loadHostedFrame(): Promise<boolean> {
  return current ? loadFrameOf(current) : false;
}

/** A frame token asked for before its page was shown (the owner's app asks for it with the page's boot). */
let early: { base: string; at: number; answer: Promise<AssetToken | null> } | null = null;
/** How long an early token is taken (it is good for 10 minutes; a click overtaken by another wastes one). */
const EARLY_MS = 60_000;

/**
 * Starts the frame token of the hosted page at `base` now, alongside its boot, so opening it waits for one round trip
 * instead of two. The page's first frame load takes it (once).
 */
export function askTokenEarly(base: string, id: string): void {
  // Asked already (the click, then the page's loader): one request.
  if (early?.base === base && Date.now() - early.at < EARLY_MS) return;
  const invite = storedInvite(id);
  early = {
    base,
    at: Date.now(),
    answer: fetch(`${base}/asset-token`, {
      method: "POST",
      headers: invite ? { "X-Austere-Invite": invite } : {},
    })
      .then(tokenAnswer)
      .catch(() => null),
  };
}

/** The early token for `v`, if one was asked for its page lately; taken once. */
function takeEarly(v: Visit): Promise<AssetToken | null> | null {
  const got = early;
  early = null;
  return got && got.base === v.page.base && Date.now() - got.at < EARLY_MS ? got.answer : null;
}

/** An answer worth taking as it is: a token, or a refusal that locks (not a network failure or a 5xx, worth asking again). */
const settled = (a: AssetToken | null): a is AssetToken =>
  !!a && (!!a.token || a.status === 403 || a.status === 404 || a.status === 410);

/** Loads `v`'s frame from `${artifactUrl}<assetToken>/` and learns who the reviewer is. False when it could not. */
async function loadFrameOf(v: Visit): Promise<boolean> {
  const ahead = takeEarly(v);
  const first = ahead ? await ahead : null;
  const answer = settled(first) ? first : await requestAssetToken(v).catch(() => null);
  if (!alive(v)) return false;
  if (answer && refused(v, answer.status)) return false;
  if (!answer?.token) {
    showBanner(`Could not load this page${answer ? ` (HTTP ${answer.status})` : ""}.`, [
      { label: "Retry", onClick: () => void begin(v) },
    ]);
    return false;
  }
  if (typeof answer.title === "string" && answer.title.trim()) set({ title: answer.title.trim() });
  takeViewer(v, answer);
  const frame = getFrame();
  if (frame)
    frame.src = `${BOOT.artifactUrl ?? `${v.page.base}/a/`}${answer.token}/${frameTheme()}`;
  return true;
}

/** Who the viewer is and whether they can write notes, as the service just said. */
function takeViewer(v: Visit, answer: AssetToken): void {
  v.ownerView = !!answer.owner;
  const canWrite = answer.canWrite !== false;
  const inviteName = answer.name ?? null;
  const before = S();
  set({ hostedOwner: v.ownerView, canWrite });
  if (inviteName) set({ inviteName, viewerName: inviteName });
  else {
    // An unlisted page answered without a name: the stored invite is not valid here, so stop sending it.
    // A public page may go back to invite-only: the reviewer's invite is kept for then.
    if (v.invite) {
      v.invite = null;
      if (canWrite) {
        fromLinks.delete(v.page.id);
        LS.remove(inviteKey(v.page.id));
      }
    }
    set({
      inviteName,
      viewerName: canWrite ? String(LS.get("austere:name", "") || "").slice(0, NAME_MAX) : "",
    });
  }
  // Signed in or out since the socket opened: it still writes, and gets the notes, as who the viewer was then.
  if (
    v.socket &&
    !before.lockout &&
    (before.canWrite !== canWrite || before.inviteName !== inviteName)
  ) {
    v.cursor = 0;
    set({ transcript: [], loaded: false });
    v.socket.reconnect();
  }
  // The notes waiting for an ack are the ones of the reviewer this page now is.
  refreshPending();
}

/** The page became public, or stopped being it, in an open tab: asks who this viewer is now, until the service says. */
async function askViewer(v: Visit): Promise<void> {
  const ask = ++v.asks;
  for (;;) {
    const answer = await requestAssetToken(v, RETRY_CHECK_MS).catch(() => null);
    // A later change asks for itself; a page left asks nothing more.
    if (ask !== v.asks || !alive(v) || S().lockout || (answer && refused(v, answer.status))) return;
    if (answer?.token) return takeViewer(v, answer);
    await new Promise((resolve) => setTimeout(resolve, RETRY_CHECK_MS));
  }
}

/** Base64 of `bytes`, in chunks (spreading a whole runtime into fromCharCode overflows the stack). */
function base64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function gzipBase64(code: string): Promise<string> {
  const stream = new Blob([code]).stream().pipeThrough(new CompressionStream("gzip"));
  return base64(new Uint8Array(await new Response(stream).arrayBuffer()));
}

// The published page's script tags: the pinned runtime and bundled packs (/rt/), and installed packs
// (/pk/). The service refuses any other `src`, so these are all the page runs.
const HOSTED_SCRIPT_RE =
  /<script\b[^>]*\bsrc\s*=\s*["'](\/(?:rt|pk)\/[^"']+)["'][^>]*>\s*<\/script\s*>/gi;

/**
 * Hosted "Download standalone HTML": the published page with its scripts packed in, in the format
 * `export` writes (src/shared/standalone.ts), so it opens offline. Images are already inlined by `publish`.
 */
export async function downloadStandalone(): Promise<void> {
  const v = current;
  if (!v || S().exporting) return;
  set({ exporting: true });
  const artifactUrl = BOOT.artifactUrl ?? `${v.page.base}/a/`;
  let url: string | undefined;
  try {
    const answer = await requestAssetToken(v);
    if (!answer.token) throw new Error(`HTTP ${answer.status}`);
    const r = await fetch(`${artifactUrl}${answer.token}/`, { signal: v.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const html = await r.text();
    const tags = [...html.matchAll(HOSTED_SCRIPT_RE)];
    if (!tags.length) throw new Error("the page has no runtime script");
    const packed = await Promise.all(
      tags.map(async (m) => {
        const s = await fetch(m[1], { signal: v.signal });
        if (!s.ok) throw new Error(`${m[1]}: HTTP ${s.status}`);
        return packedTag(m[1].replace(/^\/rt\/[^/]+\//, ""), await gzipBase64(await s.text()));
      }),
    );
    // All blocks and the loader where the first tag was: the runtime first, then the packs, in page order.
    let i = 0;
    const out = html.replace(HOSTED_SCRIPT_RE, () =>
      i++ ? "" : [...packed, LOADER_TAG].join("\n"),
    );
    // The owner moved on while it was built: the download is not started on another page.
    if (!alive(v)) return;
    url = URL.createObjectURL(new Blob([out], { type: "text/html" }));
    const slug =
      S()
        .title.replace(/[^\p{L}\p{N}]+/gu, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 80) || "page";
    // In the document while clicked: Firefox ignores a click on a detached download anchor.
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug}.html`;
    a.hidden = true;
    document.body.append(a);
    a.click();
    a.remove();
  } catch (err) {
    if (alive(v))
      showBanner(
        `Could not build the download: ${err instanceof Error ? err.message : String(err)}`,
      );
  } finally {
    // Late enough for the browser to have read the blob, on every path that made one.
    if (url) setTimeout(URL.revokeObjectURL, 60_000, url);
    if (alive(v)) set({ exporting: false });
  }
}

/** Applies rows as upserts by (type, id), then stores the cursor. */
function applyChanges(v: Visit, changes: ReceivedChanges): void {
  if (changes.reset) set({ transcript: [] });
  // The service's frames carry its sync version: Edit is offered only when that version knows edits.
  const hostedEdit = changes.v >= EDIT_SYNC_VERSION;
  // So is how much one addNote may carry: a Send is packed to it.
  set({ hostedEdit, noteItemsBytes: noteItemsLimit(changes.v) });
  // Pointer for now; the saved choice (austere:mode) stays, so a service that knows edits again gets Edit back.
  if (!hostedEdit && S().mode === "edit") set({ mode: "pointer" });
  const entries: Entry[] = [];
  for (const row of changes.rows) {
    if (row.type === "page") applyPage(v, row);
    // Reviewers see notes in every state; discarded ones are hidden.
    else if (row.type === "note")
      entries.push({
        // Only the owner sees held notes as held: they are theirs to release.
        held: v.ownerView && row.state === "held",
        id: `note:${row.id}`,
        role: "user",
        author: row.author.slice(0, NAME_MAX),
        items: row.items.map((it) => hostedItem(v, it, row.at)),
        at: row.at,
        discarded: row.state === "discarded",
      });
    else if (row.type === "reply")
      entries.push({ id: `reply:${row.id}`, role: "agent", text: row.text, at: row.at });
  }
  mergeEntries(entries);
  v.cursor = changes.cursor;
  set({ loaded: true });
}

/**
 * A hosted edit made on a page published before the current one belongs to a version gone (-1), as the agent's next
 * version takes a local edit away; hosted pages have no revisions, so a current one counts as made on this page.
 */
function hostedItem(v: Visit, item: NoteItem, at: number): QueueItem {
  return editOfAnnotation(item as QueueItem, at >= (v.publishedAt ?? 0) ? S().revision : -1);
}

function applyPage(v: Visit, row: PageRow): void {
  // The server closes the socket (1000) after a deleted page's row.
  if (row.deleted) return lock("Page removed", "The owner removed this page.");
  v.publishedAt ??= row.publishedAt;
  if (row.publishedAt !== v.publishedAt) showBanner("New version, reload", [reload()]);
  const isPublic = !!row.public;
  // Changed while this tab is open (it has had a row). On a public page only people who are signed in write, under their
  // account's name.
  if (S().unlisted !== null && isPublic !== S().isPublic) void askViewer(v);
  // Sharing follows the page, not the viewer: on an unlisted page the plain URL lets anyone in, so every
  // viewer (invited or not) may copy it; on an invite-only page each link names one reviewer, so the menu
  // says how the owner invites someone instead.
  set({ packs: row.packs.map((p) => p.name), unlisted: row.unlisted, isPublic });
}

function onSyncFrame(v: Visit, frame: ReceivedFrame): void {
  if (frame.t === "changes") applyChanges(v, frame);
  else if (frame.t === "ack") settle(frame);
  else if (frame.t === "agents") set({ hostedAgents: frame.devices });
  // `forbidden` and `upgrade_required` come before the server closes the socket: onSyncClose says why.
  else if (frame.t === "error" && frame.code !== "forbidden" && frame.code !== "upgrade_required")
    set({ composerError: frame.message });
}

/** What the service says before it closes the socket of a page that was taken down. */
const TAKEN_DOWN = "this page was taken down";

function onSyncClose(v: Visit, close: SyncClose, retrying: boolean): void {
  set({ connected: false });
  if (!retrying && !S().lockout) {
    if (close.error?.code === "upgrade_required") {
      lock("Update needed", "This page needs a newer review page. Reload to get it.", [reload()]);
    } else if (close.code === 1000 && !close.error)
      lock("Page removed", "This page is no longer available.");
    else if (close.error?.message === TAKEN_DOWN) refused(v, 410);
    // `forbidden` and close 1008: the invite was revoked or expired, or the page is no longer unlisted.
    else refused(v, 403);
  }
}

const RETRY_CHECK_MS = 5_000;

/**
 * Hosted boot of the page shown: trade for the frame's token, then open the page socket. It carries the rows, the note
 * mutations and presence (the server sends no presence on a --no-presence page). The returned function ends the visit:
 * its socket closes, and its loops and listeners do nothing more.
 */
export function startHosted(): () => void {
  const page = thisPage();
  // The visit ends with its page, or when it is stopped first (the page stays while a boundary shows its fallback).
  const ended = new AbortController();
  page.signal.addEventListener("abort", () => ended.abort(), { once: true });
  const v: Visit = {
    page,
    signal: ended.signal,
    invite: storedInvite(SID),
    publishedAt: HOSTED?.publishedAt,
    cursor: 0,
    ownerView: false,
    asks: 0,
    socket: null,
  };
  current = v;
  void begin(v);
  return () => {
    // Ended before its socket closes: the close that follows says nothing to the page.
    ended.abort();
    v.socket?.stop();
    if (getSync() === v.socket) setSync(null);
    if (current === v) current = null;
  };
}

/** Loads `v`'s frame, then opens its socket once (a Retry after a failed load comes here again). */
async function begin(v: Visit): Promise<void> {
  if (!alive(v)) return;
  showBanner("");
  if (!(await loadFrameOf(v)) || v.socket || !alive(v)) return;
  const socket = openSyncSocket({
    url: `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${v.page.base}/sync`,
    protocols: () => syncProtocols(v.invite ? { invite: v.invite } : {}),
    // A refused handshake shows no status to the page: ask the asset-token route why.
    mayRetry: async (close) => {
      if (!alive(v) || S().lockout) return false;
      if (close.opened) return true;
      // A stalled check must not hold up the next attempt: past 5 s it counts as offline, and the socket retries.
      const answer = await requestAssetToken(v, RETRY_CHECK_MS).catch(() => null);
      return alive(v) && !(answer && refused(v, answer.status));
    },
  });
  v.socket = socket;
  setSync(socket);
  // Every listener answers for this page only: once it is left, its socket's last frames and its close say nothing.
  socket.onOpen(() => {
    if (!alive(v)) return;
    set({ connected: true });
    socket.send({ v: SYNC_VERSION, t: "pull", after: v.cursor });
    // Unacked notes go again, in order; the server answers a repeat (clientId, n) with the same ack.
    for (const o of mine()) sendWhenDue(o);
  });
  socket.onFrame((f) => alive(v) && onSyncFrame(v, f));
  socket.onClose((close, retrying) => alive(v) && onSyncClose(v, close, retrying));
  socket.onOpen(() => alive(v) && getRoster()?.connect((frame) => void socket.send(frame)));
  socket.onFrame((f) => {
    if (!alive(v)) return;
    if (f.t === "hello" || f.t === "status" || f.t === "focus" || f.t === "bye")
      getRoster()?.handle(f);
  });
  socket.onClose(() => alive(v) && getRoster()?.disconnect());
}
