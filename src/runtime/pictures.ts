// A card's pictures, inside its sandboxed frame. The viewer is the host's (a frame is only as big as the card), so this
// only tells it which pictures the card has and which one the owner pressed. Set up only when the host asks in init.
import type { PictureRef } from "../shared/pictures.ts";

/** A press on these is the control's own, never the picture's. */
const CONTROL = "a[href],button,summary,label";

export type PictureMessage = { type: "picture"; index: number; pictures: PictureRef[] };

/**
 * Only a picture served beside this page, by the card's own asset route, opens: the host loads what it is told into its
 * own document, so a `data:` or a web address stays in the frame.
 */
function own(img: HTMLImageElement): boolean {
  const base = new URL(".", location.href).href;
  return /\/hub\/card\/[^/]+\/a\/[^/]+\/$/.test(base) && img.src.startsWith(base);
}

const openable = (): HTMLImageElement[] =>
  [...document.querySelectorAll<HTMLImageElement>(".austere-page img")].filter(
    (img) => own(img) && !img.closest(CONTROL),
  );

/** The words for a picture's place: its side of a BeforeAfter, else the nearest heading before it. */
function placeOf(img: HTMLImageElement): string | undefined {
  let words = img.closest<HTMLElement>("[data-austere-picture-where]")?.dataset.austerePictureWhere;
  if (words === undefined)
    for (const h of document.querySelectorAll(".austere-page :is(h1,h2,h3,h4,h5,h6)")) {
      if (!(h.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
      words = h.textContent ?? "";
    }
  return words?.trim().slice(0, 60) || undefined;
}

/**
 * A group is drawn as a lead and thumbnails only if a press can show each of its pictures whole; with one that cannot
 * open, every picture stays whole.
 */
function markThumbnails(all: HTMLImageElement[]): void {
  for (const set of document.querySelectorAll(".austere-pictures-set"))
    set.toggleAttribute(
      "data-austere-thumbs",
      [...set.querySelectorAll("img")].every((img) => all.includes(img)),
    );
}

/**
 * `opens`: the host answers a press with its viewer. Without it the card is only drawn as that one is, so nothing here
 * may say it is a button.
 */
export function setupPictures(
  post: (msg: PictureMessage) => void,
  opens: boolean,
): { focus(index: number): void } {
  const tag = () => {
    const all = openable();
    markThumbnails(all);
    if (!opens) {
      for (const more of document.querySelectorAll<HTMLElement>("[data-austere-more]"))
        more.inert = true;
      return;
    }
    for (const img of all) {
      if (img.hasAttribute("data-austere-picture")) continue;
      img.setAttribute("data-austere-picture", "");
      img.setAttribute("role", "button");
      img.setAttribute("aria-haspopup", "dialog");
      // A group's pictures past the thumbnails are not drawn: its "+N" tile and the viewer reach them.
      img.tabIndex = img.hasAttribute("data-austere-rest") ? -1 : 0;
    }
  };
  new MutationObserver(tag).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["src"],
  });
  tag();

  const open = (img: HTMLImageElement) => {
    const all = openable();
    const index = all.indexOf(img);
    if (index < 0) return;
    post({
      type: "picture",
      index,
      pictures: all.map((p) => {
        const where = placeOf(p);
        return { src: p.src, alt: p.alt, ...(where ? { where } : {}) };
      }),
    });
  };
  /** The picture a press on `target` opens: itself, or the first one a "+N" tile counts. */
  const pressed = (target: EventTarget | null): HTMLImageElement | null => {
    if (!(target instanceof Element)) return null;
    const more = target.closest<HTMLElement>("[data-austere-more]");
    if (more)
      return more.parentElement?.querySelectorAll("img")[Number(more.dataset.austereMore)] ?? null;
    return target.closest<HTMLImageElement>("img[data-austere-picture]");
  };
  const selecting = () => !window.getSelection()?.isCollapsed;

  if (!opens) return { focus() {} };

  // Bubbling, so the annotator's capture listener takes a click first while the owner is annotating.
  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || selecting()) return;
    const img = pressed(e.target);
    if (img) open(img);
  });
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key !== "Enter" && e.key !== " ") return;
    if (!(e.target instanceof HTMLImageElement) || !e.target.hasAttribute("data-austere-picture"))
      return;
    e.preventDefault();
    open(e.target);
  });

  return {
    focus(index) {
      const img = openable()[index];
      if (!img) return;
      // An undrawn one has no place to take focus: its tile does.
      const tile = img.hasAttribute("data-austere-rest")
        ? img.parentElement?.querySelector<HTMLElement>("[data-austere-more]")
        : null;
      (tile ?? img).focus({ preventScroll: true });
    },
  };
}
