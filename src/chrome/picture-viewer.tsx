// A card's picture read large: over the whole window, never inside the card, whose frame is only as big as its body.
// It pages every picture of the card, fits the one shown to the window or draws it 1:1, and closes on Esc.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent, ReactElement, RefObject } from "react";
import { flushSync } from "react-dom";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import type { HubCard } from "../shared/hub-api.ts";
import { ownPictures } from "../shared/pictures.ts";
import type { CardPictureSet, PictureRef } from "../shared/pictures.ts";
import type { FrameMessage } from "./review-types.ts";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/chrome/ui/dialog";

/** The viewer of one card's frame: give `show` every message of the frame, and render `viewer`. */
export function usePictureViewer(
  card: HubCard,
  frame: RefObject<HTMLIFrameElement | null>,
): { show(d: FrameMessage): void; viewer: ReactElement | null } {
  // With the card's version: a new one brings new pictures, so what was open closes.
  const [open, setOpen] = useState<(CardPictureSet & { version: number }) | null>(null);
  return {
    show(d) {
      if (d.type !== "picture") return;
      const found = ownPictures(location.origin, card.id, d.pictures, d.index);
      setOpen(found && { ...found, version: card.updated_at });
    },
    viewer:
      open?.version === card.updated_at ? (
        <PictureViewer
          title={card.title}
          pictures={open.pictures}
          first={open.at}
          onClose={() => {
            // Unmounted first: the viewer's focus trap would otherwise take the focus back from the frame.
            flushSync(() => setOpen(null));
            // Back on the picture in the card that opened it.
            frame.current?.focus({ preventScroll: true });
            frame.current?.contentWindow?.postMessage(
              { austere: 1, type: "focus-picture", index: open.from },
              "*",
            );
          }}
        />
      ) : null,
  };
}

interface Size {
  width: number;
  height: number;
}

/** A press that moved further than this was a drag, not a click. */
const DRAG_SLOP = 3;

function PictureViewer({
  title,
  pictures,
  first,
  onClose,
}: {
  title: string;
  pictures: PictureRef[];
  first: number;
  onClose(): void;
}): ReactElement {
  const [index, setIndex] = useState(first);
  const [zoomed, setZoomed] = useState(false);
  const [sizes, setSizes] = useState<Record<string, Size>>({});
  const [room, setRoom] = useState<Size | null>(null);
  const stage = useRef<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pressedBeside = useRef(false);
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  // Every size up front: a flip keeps 1:1 only when the next picture's size is already known.
  useEffect(() => {
    for (const { src } of pictures) {
      const img = new Image();
      img.onload = () =>
        setSizes((s) => ({
          ...s,
          [src]: { width: img.naturalWidth, height: img.naturalHeight },
        }));
      img.src = src;
    }
  }, [pictures]);
  const picture = pictures[index]!;
  const size = sizes[picture.src];
  // Fitted: the whole picture inside the stage, never larger than its own pixels.
  const scale = size && room ? Math.min(1, room.width / size.width, room.height / size.height) : 1;
  const zoomable = scale < 1;
  const whole = zoomed && zoomable;

  // A callback ref: the dialog's portal mounts the stage after this component's first effects.
  const measured = useCallback((el: HTMLDivElement) => {
    stage.current = el;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      setRoom({ width, height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // 1:1 opens on the point pressed; from the keys, at the top left, where a screenshot starts.
  const focal = useRef({ x: 0, y: 0 });
  useLayoutEffect(() => {
    const el = stage.current;
    if (!whole || !el) return;
    el.scrollLeft = focal.current.x * el.scrollWidth - el.clientWidth / 2;
    el.scrollTop = focal.current.y * el.scrollHeight - el.clientHeight / 2;
  }, [whole]);

  const go = (to: number) => {
    const next = pictures[to];
    if (!next || to === index) return;
    // A picture of the same size keeps 1:1 and its place, so flipping shows only what changed.
    const n = sizes[next.src];
    if (!size || !n || n.width !== size.width || n.height !== size.height) setZoomed(false);
    setIndex(to);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const to =
      e.key === "ArrowLeft"
        ? index - 1
        : e.key === "ArrowRight"
          ? index + 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? pictures.length - 1
              : null;
    if (to !== null) go(to);
    else if (e.key === "z" || e.key === "Z") {
      focal.current = { x: 0, y: 0 };
      setZoomed(!whole);
    } else return;
    e.preventDefault();
  };
  const pan = (e: PointerEvent) => {
    const d = drag.current;
    const el = stage.current;
    if (!d || !el || !whole || e.buttons !== 1) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) <= DRAG_SLOP) return;
    el.scrollLeft -= e.clientX - d.x;
    el.scrollTop -= e.clientY - d.y;
    drag.current = { x: e.clientX, y: e.clientY, moved: true };
  };

  const count = pictures.length > 1 ? `${index + 1} / ${pictures.length}` : "";
  const place = [count, picture.where].filter(Boolean).join(" · ");
  const hint = !size
    ? ""
    : `${size.width} × ${size.height} · ${
        !zoomable
          ? "shown at its own size"
          : whole
            ? "1:1 · drag or scroll to move"
            : "fitted · click or Z for 1:1"
      }`;
  return (
    <Dialog open onOpenChange={(o) => o || onClose()}>
      <DialogContent
        className="pv top-0 left-0 flex h-[100dvh] w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 p-0 sm:max-w-none"
        showCloseButton={false}
        onKeyDown={onKeyDown}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          button.current?.focus();
        }}
        // onClose puts the focus back inside the card's frame.
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <header className="pv-head">
          <DialogTitle className="pv-title">{title}</DialogTitle>
          <span className="pv-place" role="status">
            {place}
          </span>
          <button type="button" className="pv-btn" aria-label="Close the viewer" onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </header>
        <div className="pv-row">
          <div
            ref={measured}
            className="pv-stage"
            onPointerDown={(e) => (pressedBeside.current = e.target === e.currentTarget)}
            // A drag that pans the picture and ends beside it is a click here too.
            onClick={(e) => e.target === e.currentTarget && pressedBeside.current && onClose()}
          >
            <button
              ref={button}
              type="button"
              className={`pv-picture${whole ? " whole" : zoomable ? " zoomable" : ""}`}
              aria-label={picture.alt || "Picture"}
              aria-pressed={zoomable ? whole : undefined}
              onPointerDown={(e) => {
                // A finger pans by scrolling; only a mouse drags.
                drag.current =
                  e.pointerType === "mouse" ? { x: e.clientX, y: e.clientY, moved: false } : null;
              }}
              onPointerMove={pan}
              onClick={(e) => {
                // The release that ends a drag is not a press; a key's click has no detail.
                const dragged = e.detail > 0 && drag.current?.moved;
                drag.current = null;
                if (dragged || !zoomable) return;
                const box = e.currentTarget.getBoundingClientRect();
                focal.current = e.detail
                  ? {
                      x: (e.clientX - box.left) / box.width,
                      y: (e.clientY - box.top) / box.height,
                    }
                  : { x: 0, y: 0 };
                setZoomed(!whole);
              }}
            >
              <img
                key={picture.src}
                src={picture.src}
                alt=""
                draggable={false}
                style={
                  size
                    ? {
                        width: size.width * (whole ? 1 : scale),
                        height: size.height * (whole ? 1 : scale),
                      }
                    : { visibility: "hidden", width: 0, height: 0 }
                }
              />
            </button>
          </div>
          {pictures.length > 1 ? (
            <>
              <button
                type="button"
                className="pv-btn pv-prev"
                aria-label="Previous picture"
                // Not `disabled`: the focus would leave the button that was just pressed.
                aria-disabled={index === 0}
                onClick={() => go(index - 1)}
              >
                <ChevronLeft aria-hidden="true" />
              </button>
              <button
                type="button"
                className="pv-btn pv-next"
                aria-label="Next picture"
                aria-disabled={index === pictures.length - 1}
                onClick={() => go(index + 1)}
              >
                <ChevronRight aria-hidden="true" />
              </button>
            </>
          ) : null}
        </div>
        <footer className="pv-foot">
          <DialogDescription className="pv-caption">{picture.alt}</DialogDescription>
          <span className="pv-hint" aria-hidden="true">
            {hint}
          </span>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
