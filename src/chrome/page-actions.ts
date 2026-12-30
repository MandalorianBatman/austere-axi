// What a page's ⋯ menu does, for the list and the review page alike. Each surface says how it speaks
// (the hub a toast, the review page its banner), how it copies and how it reads its lists again.
import type { ArchiveResult, MoveResult, ShellPage } from "../shared/hub-api.ts";
import { copyToClipboard } from "../shared/copy-legacy.ts";
import { titleOf } from "./format.ts";
import { promptDialog, textDialog } from "./hub-ask.ts";
import { openLink, send } from "./hub-http.ts";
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

/** Copy the command that reopens a chat, and say what to do with it; when the browser refuses, show it to copy by hand. */
export async function copyCommand(command: string, say: (text: string) => unknown): Promise<void> {
  if (await copyToClipboard(command)) return void say("Copied. Paste it in a terminal.");
  textDialog(
    "Copy the command",
    "Your browser refused to copy it. Copy it from here and paste it in a terminal.",
    command,
  );
}

/** A place a page can go: a project, "No project" (`id` null), or the project called `name`, made when there is none (no `id`). */
export interface MoveTarget {
  id?: string | null;
  name: string;
}

/** Archive or unarchive a page's copies and offer the way back; false when the server did not take it. */
export async function flipPage(
  p: ShellPage,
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

/** Ask for a new project's name and move the page there. */
async function moveToNew(p: ShellPage, io: PageIO): Promise<void> {
  const name = await promptDialog(`The project “${titleOf(p)}” moves to`, "", {
    title: "New project",
    action: "Move",
  });
  if (name) await movePage(p, { name: name.trim() }, io);
}

/** Move a page to a project (or "No project") and offer the way back; false when the server did not take it. */
export async function movePage(p: ShellPage, to: MoveTarget, io: PageIO): Promise<boolean> {
  const name = titleOf(p);
  const res = await send<MoveResult>(`/hub/api/page/${p.open_id}/move`, {
    move: to.id === undefined ? { name: to.name } : { project: to.id },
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
      const back = await send<MoveResult>(`/hub/api/page/${p.open_id}/move`, {
        // A project with no folder is gone with its last page: its name makes it again.
        move:
          previous && p.project && previous.project === p.project_id
            ? { ...previous, name: p.project }
            : previous,
      });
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

/**
 * The one Move to project… item: every project, a new one, and "No project"; the page's own project is marked and not offered. One
 * that is only shown (its chat's) or only gives access (a repository in a temporary folder) is offered: moving settles both.
 */
export const moveItem = (
  p: ShellPage,
  io: PageIO,
  projects: readonly { id: string; name: string }[],
): PageMenuItem => ({
  label: "Move to project…",
  title: "File this page in another project",
  choices: [
    ...[...projects, { id: null, name: "No project" }].map((t) => ({
      label: t.name,
      project: t.id ?? "",
      current: p.project_id === t.id && p.access_project_id === t.id,
      onSelect: () => void movePage(p, t, io),
    })),
    { label: "New project…", project: "new", onSelect: () => void moveToNew(p, io) },
  ],
});

/** The ⋯ menu of a row of the list. `projects`: where Move to project… offers to go. */
export function rowMenu(
  p: ShellPage,
  io: PageIO,
  projects: readonly { id: string; name: string }[],
): PageMenuItems {
  const href = openLink(p.open_id);
  const others = p.copies.filter((c) => c.id !== p.open_id && !c.missing);
  const archived = p.copies.every((c) => c.archived);
  return {
    open: { label: "Open", href },
    ...(others.length
      ? {
          "open-copy": {
            label: "Open a copy",
            title: "The same page in another worktree",
            copies: others.map((c) => ({ label: c.label, href: openLink(c.id) })),
          },
        }
      : {}),
    "copy-link": { label: "Copy link", onSelect: () => io.copy(location.origin + href, "Link") },
    ...(archived
      ? {}
      : {
          // Opens the page with its Share section in view.
          share: {
            label: "Share…",
            title: "Every link to this page, and a named link for one teammate's device",
            href: `${href}#share`,
          },
        }),
    move: moveItem(p, io, projects),
    archive: archived
      ? {
          cmd: "unarchive",
          label: "Unarchive",
          title: "Bring this page back to the list",
          onSelect: () => void flipPage(p, "unarchive", io),
        }
      : {
          label: "Archive",
          title: "Put this page away; its notes are kept",
          onSelect: () => void flipPage(p, "archive", io),
        },
  };
}
