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
  onDragEnd(e: DragEvent): void;
}

/**
 * What follows the pointer (HubMove): the row's status icon and the page's name on a small tilted card. It is drawn
 * once for the browser to copy, then removed; the colours are the tokens, read where it is drawn.
 */
function ghost(row: Element, name: string): HTMLElement {
  const card = document.createElement("div");
  card.setAttribute("aria-hidden", "true");
  Object.assign(card.style, {
    position: "fixed",
    top: "-200px",
    left: "0",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    height: "var(--control-h)",
    maxWidth: "280px",
    padding: "0 12px 0 8px",
    boxSizing: "border-box",
    borderRadius: "var(--radius-md)",
    border: "1px solid var(--border-strong)",
    background: "var(--popover)",
    boxShadow: "var(--shadow-pop)",
    color: "var(--foreground)",
    font: "500 var(--fs) var(--font-sans)",
    whiteSpace: "nowrap",
    transform: "rotate(-2deg)",
    pointerEvents: "none",
  });
  const icon = row.querySelector('[role="img"] svg');
  if (icon) {
    const copy = icon.cloneNode(true) as SVGElement;
    copy.removeAttribute("class");
    copy.setAttribute("width", "16");
    copy.setAttribute("height", "16");
    copy.style.flex = "none";
    card.append(copy);
  }
  const label = document.createElement("span");
  label.textContent = name;
  Object.assign(label.style, { overflow: "hidden", textOverflow: "ellipsis" });
  card.append(label);
  return card;
}

/** Props for a page row (or its `li`): the row can be dragged and carries its page; it fades while it is lifted. */
export const pageDrag = (p: MenuPage): PageDrag => ({
  draggable: true,
  onDragStart(e) {
    const { id, open_id, title, rel_path, project_id = null } = p;
    dragged = { id, open_id, title, rel_path, project_id };
    e.dataTransfer.setData(MIME, JSON.stringify(dragged));
    e.dataTransfer.effectAllowed = "move";
    const row = e.currentTarget;
    const card = ghost(row, title?.trim() || rel_path.split("/").pop() || rel_path);
    document.body.append(card);
    e.dataTransfer.setDragImage(card, 12, 16);
    // The browser has its copy once this handler returns.
    setTimeout(() => card.remove(), 0);
    requestAnimationFrame(() => row.setAttribute("data-lifted", ""));
  },
  onDragEnd(e) {
    e.currentTarget.removeAttribute("data-lifted");
    dragged = null;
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
