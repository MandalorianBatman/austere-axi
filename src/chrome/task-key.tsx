// A card's task name, in the header of a grid card, a focused card and a card in the First mate view.
import type { CSSProperties, ReactElement } from "react";

/** --n, the name's length, lets `.cc-key` (cards.css) cut a long name and never a short one; the title shows it whole. */
export function TaskKey({ name }: { name: string }): ReactElement {
  return (
    <span className="cc-key" title={name} style={{ "--n": name.length } as CSSProperties}>
      {name}
    </span>
  );
}
