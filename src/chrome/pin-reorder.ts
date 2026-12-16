// Moving a pinned row (Pages' Pinned group): drag it, or Alt+ArrowUp / Alt+ArrowDown on its title.
import { useRef, useState } from "react";
import type { ComponentProps, DragEvent, KeyboardEvent } from "react";
import type { ShellPage } from "../shared/hub-api.ts";
import { titleOf } from "./format.ts";

/** A row's drag handlers, and where a drop on it would land. */
export type RowDrag = Pick<
  ComponentProps<"li">,
  "draggable" | "onDragStart" | "onDragOver" | "onDragLeave" | "onDrop" | "onDragEnd"
> & { "data-drop"?: "before" | "after"; "data-lifted"?: "" };

export interface PinReorder {
  /** What the last move says to a screen reader. */
  said: string;
  /** The props of row `i`: the drag's on its `li`, the keyboard's on its title link. */
  dragOf(row: ShellPage, i: number): { row: RowDrag; title: ComponentProps<"a"> };
}

/** `onReorder` gets the shown rows' ids in their new order. */
export function usePinReorder(
  rows: readonly ShellPage[],
  onReorder: (ids: string[]) => void,
): PinReorder {
  const from = useRef<string | null>(null);
  // Where a drop would land: the row, and which edge the line shows on.
  const [over, setOver] = useState<{ id: string; edge: "before" | "after" } | null>(null);
  const [said, setSaid] = useState("");
  const [lifted, setLifted] = useState<string | null>(null);
  const settle = (): void => {
    from.current = null;
    setOver(null);
    setLifted(null);
  };
  const move = (id: string, to: number): void => {
    const ids = rows.map((r) => r.id);
    const i = ids.indexOf(id);
    if (i < 0 || to < 0 || to >= ids.length || i === to) return;
    ids.splice(i, 1);
    ids.splice(to, 0, id);
    setSaid(`Moved ${titleOf(rows[i])} to position ${to + 1} of ${ids.length}`);
    onReorder(ids);
  };
  const dragOf: PinReorder["dragOf"] = (r, i) => ({
    row: {
      draggable: true,
      // A static line at the slot the dragged row takes: above when it comes from below, below when from above.
      ...(over?.id === r.id ? { "data-drop": over.edge } : {}),
      ...(lifted === r.id ? { "data-lifted": "" } : {}),
      onDragStart: (e: DragEvent) => {
        from.current = r.id;
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", r.id);
        // A frame later, so the image the browser drags is of the row as it was.
        requestAnimationFrame(() => {
          if (from.current === r.id) setLifted(r.id);
        });
      },
      onDragOver: (e: DragEvent) => {
        if (!from.current) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        const f = rows.findIndex((x) => x.id === from.current);
        const edge = f < 0 || f === i ? null : f > i ? "before" : "after";
        setOver((o) => (!edge ? null : o?.id === r.id && o.edge === edge ? o : { id: r.id, edge }));
      },
      // Only on leaving the row, not on crossing from one of its parts to another.
      onDragLeave: (e: DragEvent) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setOver((o) => (o?.id === r.id ? null : o));
      },
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        const id = from.current;
        // Here as well as on drag end: the move takes the dragged node out and back, and its drag end may not come.
        settle();
        if (id) move(id, i);
      },
      onDragEnd: settle,
    },
    title: {
      "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown",
      onKeyDown: (e: KeyboardEvent<HTMLAnchorElement>) => {
        if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
        e.preventDefault();
        const a = e.currentTarget;
        move(r.id, i + (e.key === "ArrowUp" ? -1 : 1));
        // The row moves in the DOM; keep the keyboard on it.
        requestAnimationFrame(() => a.focus());
      },
    },
  });
  return { said, dragOf };
}
