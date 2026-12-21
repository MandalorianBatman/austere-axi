// The arrow keys of a radio group or a tab list (ACCESSIBILITY.md): Left and Up go back, Right and Down on, Home and
// End to the ends, and a move selects the item it lands on. Put it on the container's keydown; the selected item is
// the one Tab stops at (tabIndex 0, the others -1).
import type { KeyboardEvent } from "react";

export function arrowKeys(e: KeyboardEvent<HTMLElement>): void {
  // Alt+Left is the browser's Back, and the other chords belong to the browser or the page.
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"], [role="tab"]')];
  const at = items.findIndex((el) => el === e.target || el.contains(e.target as Node));
  if (at < 0) return;
  const to =
    e.key === "ArrowLeft" || e.key === "ArrowUp"
      ? (at + items.length - 1) % items.length
      : e.key === "ArrowRight" || e.key === "ArrowDown"
        ? (at + 1) % items.length
        : e.key === "Home"
          ? 0
          : e.key === "End"
            ? items.length - 1
            : -1;
  if (to < 0) return;
  e.preventDefault();
  items[to].focus();
  items[to].click();
}
