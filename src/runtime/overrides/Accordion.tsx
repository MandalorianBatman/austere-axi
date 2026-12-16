import React from "react";
import { z } from "zod";
import type { ComponentRenderProps, ComponentRenderer } from "@openuidev/react-lang";
import { openuiLibrary } from "@openuidev/react-ui/genui-lib";
import { isFoldOpen, onFolds, setFoldOpen } from "../folds.ts";

/** An AccordionItem element as the parser hands it over: AccordionItem(value, trigger, content). */
interface ItemNode {
  statementId?: string;
  props: { value: string; trigger?: string; content?: unknown };
}

export interface AccordionProps {
  items?: ({ statementId?: string; props?: Partial<ItemNode["props"]> } | null | undefined)[];
  start?: "closed";
}

export const ACCORDION_DESCRIPTION = "Collapsible sections";

/** The stock props, with `start` appended. `items` stays the stock schema, so it lists what the library allows. */
export function accordionProps(stock: z.ZodObject) {
  return stock.extend({ start: z.enum(["closed"]).optional() });
}

const StockAccordion = openuiLibrary.components.Accordion
  .component as ComponentRenderer<AccordionProps>;

function Fold({
  id,
  item,
  renderNode,
}: {
  id: string;
  item: ItemNode;
  renderNode: ComponentRenderProps["renderNode"];
}) {
  const open = React.useSyncExternalStore(onFolds, () => isFoldOpen(id));
  const bodyRef = React.useRef<HTMLDivElement>(null);
  const bodyId = React.useId();
  const title = String(item.props.trigger || item.props.value);

  // React only writes hidden as a boolean, so "until-found" is set by hand. The browser
  // removes it on a find-in-page match and fires beforematch, which opens the fold.
  React.useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    if (open) body.removeAttribute("hidden");
    else body.setAttribute("hidden", "until-found");
    const found = () => setFoldOpen(id, true);
    body.addEventListener("beforematch", found);
    return () => body.removeEventListener("beforematch", found);
  }, [open, id]);

  return (
    <div className="openui-accordion-item austere-fold">
      <h3 className="openui-accordion-header">
        <button
          type="button"
          className="openui-accordion-trigger"
          data-state={open ? "open" : "closed"}
          data-austere-part={title}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setFoldOpen(id, !open)}
        >
          <span className="openui-accordion-trigger-content">{title}</span>
          <svg
            className="openui-accordion-trigger-icon"
            viewBox="0 0 16 16"
            width="16"
            height="16"
            aria-hidden="true"
          >
            <path
              d="M4 6l4 4 4-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </h3>
      <div ref={bodyRef} id={bodyId} className="openui-accordion-content">
        <div className="openui-accordion-content-wrapper">{renderNode(item.props.content)}</div>
      </div>
    </div>
  );
}

/** FNV-1a: enough to tell one inline fold from another in the short list a host keeps. */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

// Without `start` the stock Accordion is untouched (it opens the newest item and keeps one open).
// With "closed" every item is a fold of its own: its body stays in the DOM as
// hidden="until-found", so find-in-page and the annotation layer's reveal open it, and what the
// reader opened is kept by statement name (folds.ts).
export function AccordionRenderer(all: ComponentRenderProps<AccordionProps>) {
  const { props, renderNode, statementId } = all;
  if (props.start !== "closed") return <StockAccordion {...all} />;
  const items = (props.items ?? []).filter((i): i is ItemNode => i?.props?.value != null);
  if (!items.length) return null;
  // A named item or Accordion says which fold this is. Inline ones have no name, and two
  // of them may share a value, so those go by their title and content too.
  const seen = new Map<string, number>();
  return (
    <div className="openui-accordion openui-accordion-clear austere-folds">
      {items.map((item) => {
        const owner = item.statementId ?? statementId;
        const name = owner
          ? `${owner}:${item.props.value}`
          : `~${item.props.value}:${hash(JSON.stringify([item.props.trigger, item.props.content]))}`;
        const nth = seen.get(name) ?? 0;
        seen.set(name, nth + 1);
        const id = nth ? `${name}:${nth}` : name;
        return <Fold key={id} id={id} item={item} renderNode={renderNode} />;
      })}
    </div>
  );
}
