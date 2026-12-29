// What a page's ⋯ menu does on a sidebar row, for the hub and the review page alike. Each surface says how it speaks
// (the hub a toast, the review page its banner), how it copies and how it reads its lists again.
import type {
  ArchiveResult,
  MoveResult,
  PinResult,
  ShellCopy,
  ShellPage,
} from "../shared/hub-api.ts";
import { titleOf } from "./format.ts";
import { HOSTED_OFF_HINT } from "./hosted-state.ts";
import { send } from "./hub-http.ts";
import type { PageMenuItem, PageMenuItems } from "./page-menu.tsx";

export interface Undo {
  label: string;
  onClick(): unknown;
}

export interface PageIO {
  /** Show `text`; returns its number for `clear`. */
  say(text: string, undo?: Undo): number;
  /** A change the server refused. */
  fail(text: string, undo?: Undo): number;
  /** Take the message down while it is still one of `numbers`: a newer message stays. */
  clear(numbers: readonly number[]): void;
  /** Read the lists again. */
  reload(): void;
  copy(text: string, what: string): void;
}

/** What a menu needs of a page: a sidebar row has the first four, a page of the lists has copies too. */
export type MenuPage = Pick<ShellPage, "id" | "open_id" | "title" | "rel_path"> & {
  copies?: ShellCopy[];
  /** The project the page is in now; absent on a row that does not know it. */
  project_id?: string | null;
};

/** A place a page can go: a project, or "No project" (`id` null). */
export interface MoveTarget {
  id: string | null;
  name: string;
}

/** Archive or unarchive a page's copies and offer the way back; false when the server did not take it. */
export async function flipPage(
  p: MenuPage,
  action: "archive" | "unarchive",
  io: PageIO,
): Promise<boolean> {
  const name = titleOf(p);
  const res = await send<ArchiveResult>(`/hub/api/page/${p.open_id}/${action}`);
  if (!res.ok) {
    io.fail(`Could not ${action} ${name}. ${res.error}`);
    return false;
  }
  const done = res.data;
  const undo = action === "archive" ? "unarchive" : "archive";
  // Every message this change has put up: a good Undo clears them, never another page's message.
  const mine: number[] = [];
  const undoAction: Undo = {
    label: "Undo",
    // Exactly the copies the action changed: a copy archived before stays archived.
    onClick: async (): Promise<void> => {
      const back = await send<ArchiveResult>(`/hub/api/page/${p.open_id}/${undo}`, {
        ids: done.ids,
      });
      if (!back.ok) {
        // Keep the way back: the owner can try again once austere-axi answers.
        mine.push(io.fail(`Could not undo. ${back.error}`, undoAction));
        return;
      }
      io.clear(mine);
      io.reload();
    },
  };
  mine.push(io.say(`${action === "archive" ? "Archived" : "Unarchived"} “${name}”`, undoAction));
  // Counts, groups and empty states change with the row: read the views again.
  io.reload();
  return true;
}

/** Pin or unpin a page; false when the server did not take it. */
export async function pinPage(p: MenuPage, pin: boolean, io: PageIO): Promise<boolean> {
  const name = titleOf(p);
  const res = await send<PinResult>(`/hub/api/page/${p.open_id}/${pin ? "pin" : "unpin"}`);
  if (!res.ok) {
    io.fail(`Could not ${pin ? "pin" : "unpin"} ${name}. ${res.error}`);
    return false;
  }
  io.say(`${pin ? "Pinned" : "Unpinned"} “${name}”`);
  io.reload();
  return true;
}

/** Move a page to a project (or "No project") and offer the way back; false when the server did not take it. */
export async function movePage(p: MenuPage, to: MoveTarget, io: PageIO): Promise<boolean> {
  const name = titleOf(p);
  const res = await send<MoveResult>(`/hub/api/page/${p.open_id}/move`, {
    move: { project: to.id },
  });
  if (!res.ok) {
    io.fail(`Could not move ${name}. ${res.error}`);
    return false;
  }
  // The state before, "no move" included: sending it back restores exactly that.
  const { previous } = res.data;
  const mine: number[] = [];
  const undoAction: Undo = {
    label: "Undo",
    onClick: async (): Promise<void> => {
      const back = await send<MoveResult>(`/hub/api/page/${p.open_id}/move`, { move: previous });
      if (!back.ok) {
        mine.push(io.fail(`Could not undo. ${back.error}`, undoAction));
        return;
      }
      io.clear(mine);
      io.reload();
    },
  };
  mine.push(io.say(`Moved “${name}” to ${to.name}`, undoAction));
  io.reload();
  return true;
}

/** The one Pin / Unpin item: it names itself by whether the page is pinned. */
export const pinItem = (p: MenuPage, pinned: boolean, io: PageIO): PageMenuItem => ({
  label: pinned ? "Unpin" : "Pin",
  cmd: pinned ? "unpin" : "pin",
  title: pinned ? "Take this page off the Pinned section" : "Keep this page in Pinned",
  onSelect: () => void pinPage(p, !pinned, io),
});

let pinSaves = false;
let queuedPins: string[] | null = null;
// Moves on when a run of saves starts and when it ends: a read that began before either may carry an older order.
let pinEpoch = 0;

/** Taken when a read of the lists starts, for `pinsAfterRead`. */
export const pinMark = (): number => pinEpoch;

/**
 * The pinned rows a read that started at `mark` shows. No save was in flight or ran since it began: the server's.
 * Otherwise the owner's local order stands, for the pages the server still has pinned (one pinned elsewhere meanwhile
 * comes last, one unpinned is gone), so a read that left before the last save landed cannot bring an older order back.
 */
export function pinsAfterRead<T extends { id: string }>(
  mark: number,
  local: readonly T[],
  server: readonly T[] | undefined,
): T[] {
  if (!pinSaves && mark === pinEpoch) return server ? [...server] : [];
  if (!server) return [...local];
  const at = new Map(local.map((r, i) => [r.id, i]));
  const last = local.length;
  return [...server].sort((a, b) => (at.get(a.id) ?? last) - (at.get(b.id) ?? last));
}

/**
 * Keep the pinned pages in `ids` order. One save at a time; a newer order replaces a queued one, and the lists are read once when the last save is done, so a late read can not show an older order.
 * A refusal (a page was unpinned elsewhere) says so and drops what was queued; the read then shows the server's order.
 */
export async function savePinOrder(ids: string[], io: PageIO): Promise<void> {
  queuedPins = ids;
  if (pinSaves) return;
  pinSaves = true;
  pinEpoch++;
  try {
    while (queuedPins) {
      const next = queuedPins;
      queuedPins = null;
      const res = await send<PinResult>("/hub/api/pins/order", { ids: next });
      if (!res.ok) {
        queuedPins = null;
        io.fail(`Could not reorder the pinned pages. ${res.error}`);
      }
    }
  } finally {
    pinSaves = false;
    queuedPins = null;
    pinEpoch++;
  }
  io.reload();
}

/** The one Move to project… item: every project plus "No project"; the page's own project is marked and not offered. */
export const moveItem = (
  p: MenuPage,
  io: PageIO,
  projects: readonly { id: string; name: string }[],
): PageMenuItem => ({
  label: "Move to project…",
  title: "File this page in another project",
  choices: [...projects, { id: null, name: "No project" }].map((t) => ({
    label: t.name,
    project: t.id ?? "",
    current: (p.project_id ?? null) === t.id,
    onSelect: () => void movePage(p, t, io),
  })),
});

/** Share… from a row: opens the page's review page with the Share section in view. */
export const shareItem = (href: string): PageMenuItem => ({
  label: "Share…",
  title: "Every link to this page, and a named link for one teammate's device",
  href: `${href}#share`,
});

/** Publish from a row: opens the page's review page with the Publish form. Grey with a lock while Hosted pages is off. */
export const publishItem = (href: string, locked: boolean): PageMenuItem =>
  locked
    ? { label: "Publish", cmd: "publish", locked: true, title: HOSTED_OFF_HINT }
    : {
        label: "Publish",
        cmd: "publish",
        title: "Publish a hosted link to this page",
        href: `${href}#publish`,
      };

/** The items that apply to a page of the sidebar's lists, owner only. `projects`: where Move to project… offers to go (the hub's rows only). `hostedPages`: the Hosted pages setting; Share… and Publish are offered only when it is given (the local owner's menus). */
export function sidebarPageMenu(
  p: MenuPage,
  pageHref: (page: { open_id: string }) => string,
  io: PageIO,
  pinned: boolean,
  projects?: readonly { id: string; name: string }[],
  hostedPages?: boolean,
): PageMenuItems {
  const others = (p.copies ?? []).filter((c) => c.id !== p.open_id && !c.missing);
  const file = p.copies?.find((c) => c.id === p.open_id)?.file;
  return {
    open: { label: "Open", href: pageHref(p) },
    ...(others.length
      ? {
          "open-copy": {
            label: "Open a copy",
            title: "The same page in another worktree",
            copies: others.map((c) => ({
              label: c.label,
              href: pageHref({ open_id: c.id }),
              title: c.file,
            })),
          },
        }
      : {}),
    "copy-link": {
      label: "Copy link",
      onSelect: () => io.copy(location.origin + pageHref(p), "Link"),
    },
    ...(hostedPages === undefined
      ? {}
      : { share: shareItem(pageHref(p)), publish: publishItem(pageHref(p), !hostedPages) }),
    ...(projects ? { move: moveItem(p, io, projects) } : {}),
    pin: pinItem(p, pinned, io),
    ...(file
      ? { "copy-path": { label: "Copy file path", onSelect: () => io.copy(file, "File path") } }
      : {}),
    archive: {
      label: "Archive",
      title: "Put this page away; its notes are kept",
      onSelect: () => void flipPage(p, "archive", io),
    },
  };
}
