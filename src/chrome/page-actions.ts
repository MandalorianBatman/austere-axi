// What a page's ⋯ menu does on a sidebar row, for the hub and the review page alike. Each surface says how it speaks
// (the hub a toast, the review page its banner), how it copies and how it reads its lists again.
import type { ArchiveResult, PinResult, ShellCopy, ShellPage } from "../shared/hub-api.ts";
import { titleOf } from "./format.ts";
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
};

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
  mine.push(io.say(`${action === "archive" ? "Archived" : "Unarchived"} ${name}.`, undoAction));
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
  io.say(`${pin ? "Pinned" : "Unpinned"} ${name}.`);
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

/** Keep the pinned pages in `ids` order. A refusal (a page was unpinned elsewhere) says so; the lists are read again either way. */
export async function savePinOrder(ids: string[], io: PageIO): Promise<void> {
  const res = await send<PinResult>("/hub/api/pins/order", { ids });
  if (!res.ok) io.fail(`Could not reorder the pinned pages. ${res.error}`);
  io.reload();
}

/** The items that apply to a page of the sidebar's lists, owner only. Share, Publish and Move come with their features. */
export function sidebarPageMenu(
  p: MenuPage,
  pageHref: (page: { open_id: string }) => string,
  io: PageIO,
  pinned: boolean,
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
