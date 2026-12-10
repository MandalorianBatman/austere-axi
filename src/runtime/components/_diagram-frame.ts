// The shared frame every diagram sits in: measures the room the page gives it,
// scrolls sideways when the diagram is wider (edge fades and a text cue), names
// the scroll region from the Card title, and offers Expand (the same React
// subtree in a modal dialog at its natural size). Exported to packs as
// `DiagramFrame` (src/runtime/pack-api.ts), so the bundled diagrams and
// third-party packs behave like Architecture. A .ts file with no JSX: the pack
// kit loads pack-api in Node, which cannot run .tsx.
import { createElement as h, Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Maximize2, X } from "lucide-react";
import type { DiagramContent, DiagramFrameProps } from "../../../types/pack.d.ts";

/** Room assumed for a box that has no width yet (hidden tab, no layout). */
const DEFAULT_ROOM = 900;
const DEFAULT_LEGIBLE_SCALE = 0.85;
const UNCUT = { start: false, end: false };
type Cut = typeof UNCUT;

/** Which sides of a scroll box hide some of what it holds. */
function measureCut(el: HTMLDivElement | null, set: (f: (prev: Cut) => Cut) => void) {
  if (!el) return;
  const start = el.scrollLeft > 4;
  const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
  set((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
}

export function DiagramFrame({
  children,
  name = "Diagram",
  className,
  wide,
  legibleScale = DEFAULT_LEGIBLE_SCALE,
  expand: expandWhen = "always",
}: DiagramFrameProps) {
  // Room the page gives us, so "auto" layouts can run across on desktop and down
  // on a phone. Measured before the first paint, so a diagram is laid out once
  // for the width it really has.
  const boxRef = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<number | null>(null);
  // A diagram wider than its box scrolls; fade the cut edge so that shows. The dialog's pane has its
  // own: while it is open the inline cut keeps what it was, so a button shown "when-cut" is still there
  // to take focus back when the dialog closes.
  const scrollRef = useRef<HTMLDivElement>(null);
  const fullScrollRef = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(UNCUT);
  const [fullCut, setFullCut] = useState(UNCUT);
  const [regionName, setRegionName] = useState(name);
  const checkCut = () => {
    measureCut(scrollRef.current, setCut);
    measureCut(fullScrollRef.current, setFullCut);
  };
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    const update = () => {
      const w = el.clientWidth;
      setRoom((prev) => {
        if (prev === null) return w > 0 ? w : DEFAULT_ROOM;
        return w > 0 && Math.abs(prev - w) > 40 ? w : prev;
      });
      checkCut();
    };
    update();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Expand: the same content, in a modal dialog at its natural size. The inline
  // figure gives way while it is open, so each part id exists once.
  const dialogRef = useRef<HTMLDialogElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [inlineHeight, setInlineHeight] = useState(0);
  const expand = () => {
    const figure = boxRef.current?.querySelector(".austere-diagram");
    setInlineHeight(figure instanceof HTMLElement ? figure.offsetHeight : 0);
    setExpanded(true);
  };
  const collapse = () => dialogRef.current?.close();
  const ready = room !== null;
  const inline = room === null ? null : children({ room, full: false });
  const full = expanded && room !== null && !inline?.error ? children({ room, full: true }) : null;
  const hasContent = !inline?.error && inline !== null;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!expanded || !hasContent || !dialog) return undefined;
    if (!dialog.open) dialog.showModal();
    // A modal dialog makes everything outside it inert, and draws above any
    // z-index. The annotate layer (hover box, note) moves in so it stays usable.
    const ui = document.querySelector("body > .austere-ui");
    if (ui) dialog.appendChild(ui);
    return () => {
      if (ui) document.body.appendChild(ui);
      if (dialog.open) dialog.close();
    };
  }, [expanded, hasContent]);
  useEffect(() => {
    if (!expanded) return undefined;
    if (!hasContent) {
      setExpanded(false);
      return undefined;
    }
    // Rotating the phone resizes the dialog, not the inline box.
    window.addEventListener("resize", checkCut);
    return () => window.removeEventListener("resize", checkCut);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, hasContent]);

  // The content may have changed size: look at the cut again after every render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(checkCut);
  // Closing the dialog gives focus back to Expand, or to the figure's scroll region when a when-cut
  // button will not show (the box widened while the dialog was open). Measured here, as the inline
  // pane is back: the cut state still holds what it was before the dialog opened.
  const refocus = useRef(false);
  // After every render; it sets the room at most once a close (then the room is the box's).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (expanded || !refocus.current) return;
    // The box changed while the dialog was open and its observer has not caught up: lay the pane
    // out for the room it has now (before paint), and decide then.
    const box = boxRef.current;
    if (box && room !== null && box.clientWidth > 0 && Math.abs(box.clientWidth - room) > 40) {
      setRoom(box.clientWidth);
      return;
    }
    refocus.current = false;
    const el = scrollRef.current;
    const cutNow =
      !!el && (el.scrollLeft > 4 || el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
    if (expandWhen === "always" || cutNow) expandRef.current?.focus();
    else el?.focus();
  });
  // The scroll box is named from the title of the Card it sits in. Two regions with one name
  // are told apart by their order on the page ("Git graph", "Git graph 2").
  useEffect(() => {
    const box = boxRef.current;
    const title = box
      ?.closest(".openui-card")
      ?.querySelector(".openui-header-top-left")
      ?.textContent?.trim();
    const base = title || name;
    if (!box) return;
    box.dataset.regionBase = base;
    const same = Array.from(document.querySelectorAll<HTMLElement>("[data-region-base]")).filter(
      (el) => el.dataset.regionBase === base,
    );
    const nth = same.indexOf(box) + 1;
    setRegionName(nth > 1 ? `${base} ${nth}` : base);
  }, [name, ready]);

  const pane = (content: DiagramContent, isFull: boolean) => {
    // Shrink to fit down to the legible scale, then scroll. The floor is never
    // wider than the diagram, and never narrower than its box, so a diagram that
    // fits at the legible scale does not scroll.
    const W = content.width;
    const paneCut = isFull ? fullCut : cut;
    const boxWidth = isFull ? (W ?? 0) : (room ?? 0);
    const canvasStyle =
      W === undefined
        ? undefined
        : {
            maxWidth: `${W}px`,
            minWidth: `${Math.round(Math.min(W, Math.max(boxWidth, W * legibleScale)))}px`,
          };
    return h(
      "figure",
      {
        className: `austere-diagram${className ? ` ${className}` : ""}${isFull ? " is-full" : ""}`,
      },
      h(
        "div",
        {
          className: `austere-diagram-scroll${paneCut.start ? " is-cut-start" : ""}${paneCut.end ? " is-cut-end" : ""}`,
          ref: isFull ? fullScrollRef : scrollRef,
          onScroll: checkCut,
          role: "region",
          "aria-label": regionName,
          tabIndex: 0,
        },
        h(
          "div",
          { className: "austere-diagram-canvas", style: canvasStyle },
          content.content as ReactNode,
        ),
      ),
      paneCut.start || paneCut.end
        ? h(
            "p",
            { className: "austere-diagram-cue", "aria-hidden": "true" },
            `${paneCut.start ? "← " : ""}Scroll sideways for more${paneCut.end ? " →" : ""}`,
          )
        : null,
      content.caption as ReactNode,
    );
  };

  let body: ReactNode = null;
  if (inline?.error) {
    body = inline.error as ReactNode;
  } else if (inline) {
    // While open, the button stays: closing the dialog returns focus to it.
    const showExpand = expandWhen === "always" || expanded || cut.start || cut.end;
    body = [
      showExpand
        ? h(
            "div",
            { className: "austere-diagram-tools", key: "tools" },
            h(
              "button",
              {
                type: "button",
                className: "austere-diagram-expand",
                ref: expandRef,
                onClick: expand,
                "aria-haspopup": "dialog",
                "aria-label": `Expand ${regionName}`,
              },
              h(Maximize2, { size: 15, "aria-hidden": "true" }),
              "Expand",
            ),
          )
        : null,
      expanded
        ? h("div", { key: "figure", style: { height: inlineHeight }, "aria-hidden": "true" })
        : h(Fragment, { key: "figure" }, pane(inline, false)),
      h(
        "dialog",
        {
          key: "dialog",
          ref: dialogRef,
          className: "austere-diagram-dialog",
          "aria-label": regionName,
          onClose: () => {
            refocus.current = true;
            setExpanded(false);
          },
        },
        expanded && full
          ? [
              h(
                "div",
                { className: "austere-diagram-dialog-bar", key: "bar" },
                h("span", { className: "austere-diagram-dialog-title" }, regionName),
                h(
                  "button",
                  {
                    type: "button",
                    className: "austere-diagram-expand",
                    onClick: collapse,
                    "aria-label": "Close",
                  },
                  h(X, { size: 18, "aria-hidden": "true" }),
                  "Close",
                ),
              ),
              h(
                Fragment,
                { key: "pane" },
                full.error ? (full.error as ReactNode) : pane(full, true),
              ),
            ]
          : null,
      ),
    ];
  }
  return h("div", { className: `austere-diagram-box${wide ? " is-wide" : ""}`, ref: boxRef }, body);
}
