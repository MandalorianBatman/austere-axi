/** A picture of a card as its frame names it to the hub's viewer (runtime/pictures.ts, chrome/picture-viewer.tsx). */
export interface PictureRef {
  src: string;
  alt: string;
  /** What the card calls its place, such as "After". */
  where?: string;
}

export interface CardPictureSet {
  pictures: PictureRef[];
  /** The pressed one's place in `pictures`. */
  at: number;
  /** Its place as the frame counted it, which focus goes back by. */
  from: number;
}

/** More than a card can hold (its body is at most 64 KB); what a frame sends is not to be trusted. */
const MAX_PICTURES = 100;

/**
 * The pictures a frame named that are this card's own, by its asset route on `origin`; null when the pressed one is
 * not among them. The hub draws them in its own document, so nothing else a frame names may reach it.
 */
export function ownPictures(
  origin: string,
  cardId: string,
  list: unknown,
  pressed: unknown,
): CardPictureSet | null {
  if (!Array.isArray(list) || typeof pressed !== "number") return null;
  const route = new RegExp(`^/hub/card/${cardId}/a/[A-Za-z0-9_-]{43}/[^/]+$`);
  const pictures: PictureRef[] = [];
  let at = -1;
  list.slice(0, MAX_PICTURES).forEach((raw, i) => {
    const p = raw as { src?: unknown; alt?: unknown; where?: unknown } | null;
    if (typeof p?.src !== "string" || !URL.canParse(p.src)) return;
    const url = new URL(p.src);
    if (url.origin !== origin || !route.test(url.pathname) || url.search) return;
    if (i === pressed) at = pictures.length;
    pictures.push({
      src: url.href,
      alt: typeof p.alt === "string" ? p.alt.slice(0, 1000) : "",
      ...(typeof p.where === "string" ? { where: p.where.slice(0, 60) } : {}),
    });
  });
  return at < 0 ? null : { pictures, at, from: pressed };
}
