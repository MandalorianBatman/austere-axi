// A card's task name, in the header of a grid card, a focused card and a card in the Mothership view.
import type { ReactElement } from "react";

/** A name of up to eight characters is short and never cut; a longer one gives way to eight (`.cc-key`, cards.css). */
export function TaskKey({ name }: { name: string }): ReactElement {
  return (
    <span className={name.length > 8 ? "cc-key" : "cc-key short"} title={name}>
      {name}
    </span>
  );
}
