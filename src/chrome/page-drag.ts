// Dragging a page row onto a project in the sidebar. The row carries the page (what a move needs), the project reads it on drop.
import type { DragEvent } from "react";
import type { MenuPage } from "./page-actions.ts";

const MIME = "application/x-austere-page";

/** The page being dragged: a drop target cannot read the data until the drop, but needs the page's project while it is over. */
let dragged: MenuPage | null = null;

/** Whether the page being dragged already lives in project `id`: such a drop is no move. */
export const draggedFrom = (id: string): boolean => dragged?.project_id === id;

/** Props that make a row draggable and have it carry its page. */
export interface PageDrag {
  draggable: true;
  onDragStart(e: DragEvent): void;
}

/** Props for a page row (or its `li`): the row can be dragged and carries its page. */
export const pageDrag = (p: MenuPage): PageDrag => ({
  draggable: true,
  onDragStart(e) {
    const { id, open_id, title, rel_path, project_id = null } = p;
    dragged = { id, open_id, title, rel_path, project_id };
    e.dataTransfer.setData(MIME, JSON.stringify(dragged));
    e.dataTransfer.effectAllowed = "move";
  },
});

/** Whether a drag in progress carries a page (readable while it is over a target; the data only on drop). */
export const carriesPage = (e: DragEvent): boolean => e.dataTransfer.types.includes(MIME);

/** The page a drop carries (its title may be null: a page with no title); null for anything else (a file, a link, a selection). */
export function droppedPage(e: DragEvent): MenuPage | null {
  try {
    const p: unknown = JSON.parse(e.dataTransfer.getData(MIME));
    if (!p || typeof p !== "object") return null;
    const { id, open_id, title, rel_path, project_id } = p as Record<string, unknown>;
    if (
      typeof id !== "string" ||
      typeof open_id !== "string" ||
      (title !== null && typeof title !== "string") ||
      typeof rel_path !== "string"
    )
      return null;
    return {
      id,
      open_id,
      title,
      rel_path,
      project_id: typeof project_id === "string" ? project_id : null,
    };
  } catch {
    return null;
  }
}
