// What the owner can do to the page itself: share it with one person, archive it, bring it back.
import { UNREACHABLE, failure, onPageLeave, thisPage } from "./review-env.ts";
import { bannerText, showBanner } from "./review-banner.ts";
import { S, set } from "./review-store.ts";
import type { ArchivePlan, ShareOffer } from "./review-types.ts";

/** What has focus as a dialog is asked for: where focus goes back to. */
const opening = (): HTMLElement | null =>
  document.activeElement instanceof HTMLElement ? document.activeElement : null;

/** Opens the Share dialog: name, what it reaches, hold or auto; then the link with a Copy button (review-dialogs.tsx). */
export async function openShare(): Promise<void> {
  const page = thisPage();
  const opener = opening();
  const r = await fetch(`${page.base}/share`, { signal: page.signal }).catch(() => null);
  if (!page.live()) return;
  if (!r) return showBanner(UNREACHABLE);
  if (!r.ok) {
    const why = await failure(r);
    if (page.live()) showBanner(`Could not share this page: ${why}`);
    return;
  }
  // Leaving the page aborts the body's read too.
  const offer = (await r.json().catch(() => null)) as ShareOffer | null;
  if (offer && page.live()) set({ ask: { kind: "share", offer, opener } });
}

/** Shows why archive or unarchive failed; the next attempt that works takes it away, and leaves any other banner alone. */
let archiveError = "";
function showArchiveError(text: string): void {
  archiveError = text;
  showBanner(text);
}
function clearArchiveError(): void {
  if (archiveError && bannerText() === archiveError) showBanner("");
  archiveError = "";
}

/** Resolves to null (cancel), false (this copy) or true (every copy). */
function askArchive(plan: ArchivePlan, opener: HTMLElement | null): Promise<boolean | null> {
  const { promise, resolve } = Promise.withResolvers<boolean | null>();
  set({ ask: { kind: "archive", plan, done: resolve, opener } });
  return promise;
}

// A page left cancels the archive question it asked, and its error is not the next page's.
onPageLeave(() => {
  const ask = S().ask;
  if (ask?.kind === "archive") ask.done(null);
  archiveError = "";
});

export async function archivePage(): Promise<void> {
  // One page for the whole question: the plan read, the answer and the archive all belong to it.
  const page = thisPage();
  const opener = opening();
  const r = await fetch(`${page.base}/archive`, { signal: page.signal }).catch(() => null);
  if (!page.live()) return;
  if (!r) return showArchiveError(UNREACHABLE);
  if (!r.ok) {
    const why = await failure(r);
    if (page.live()) showArchiveError(`Could not archive this page: ${why}`);
    return;
  }
  const plan = (await r.json().catch(() => null)) as ArchivePlan | null;
  if (!plan || !page.live()) return;
  const every = await askArchive(plan, opener);
  if (every === null || !page.live()) return;
  const done = await fetch(`${page.base}/archive`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ every }),
    signal: page.signal,
  }).catch(() => null);
  if (!page.live()) return;
  if (!done) return showArchiveError(UNREACHABLE);
  if (!done.ok) {
    const why = await failure(done);
    if (page.live()) showArchiveError(`Could not archive this page: ${why}`);
    return;
  }
  clearArchiveError();
}

export async function unarchivePage(): Promise<void> {
  const page = thisPage();
  const r = await fetch(`${page.base}/unarchive`, { method: "POST", signal: page.signal }).catch(
    () => null,
  );
  if (!page.live()) return;
  if (!r) return showArchiveError(UNREACHABLE);
  if (!r.ok) {
    const why = await failure(r);
    if (page.live()) showArchiveError(`Could not unarchive this page: ${why}`);
    return;
  }
  clearArchiveError();
}
