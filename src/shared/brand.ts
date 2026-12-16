// The austere-axi mark, for every page that draws it: the crowned "a" of site/favicon.svg, as path data in a 20x20
// box (the favicon's small-size cut: a heavier a and a wider gap, so it holds at 16-20px). The chrome draws it with
// LogoMark (src/chrome/logo-mark.tsx), the server's plain pages with markTile. No Node APIs: the chrome imports it.

/** The crowned a, filled, in a 20x20 box; the tile behind it is the caller's. */
export const MARK_PATH =
  "M11.34 7.95Q13.38 7.95 14.49 8.94Q15.6 9.92 15.6 11.81V19H13.32L12.68 17.54H12.6Q12.15 18.12 11.66 18.49Q11.18 18.86 10.55 19.03Q9.92 19.2 9.01 19.2Q8.06 19.2 7.31 18.83Q6.55 18.45 6.12 17.69Q5.68 16.93 5.68 15.76Q5.68 14.04 6.91 13.19Q8.13 12.33 10.51 12.24L12.33 12.18V11.9Q12.33 11.03 11.92 10.67Q11.51 10.31 10.79 10.31Q10.09 10.31 9.31 10.54Q8.53 10.78 7.76 11.12L6.81 8.92Q7.69 8.46 8.83 8.2Q9.96 7.95 11.34 7.95ZM11.3 14.09Q10.04 14.14 9.53 14.52Q9.02 14.9 9.02 15.6Q9.02 16.23 9.38 16.54Q9.74 16.84 10.32 16.84Q11.17 16.84 11.76 16.33Q12.34 15.82 12.34 14.92V14.04ZM5.38 7.98L3.12 3.1L6.36 4.01L8.01 0.8L10.67 3.25L13.4 1.29L12.89 6.35A8.47 8.47 0 0 0 5.38 7.98Z";

/**
 * The favicon: the mark on an ink tile, or a light one when the browser is dark (prefers-color-scheme inside the SVG,
 * which Chrome and Firefox honour for a favicon). site/favicon.svg is this text (test/brand.test.ts holds it to it);
 * the build copies it to dist/chrome/icons, where every page links it.
 */
export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><style>.t{fill:#0b0b0d}.g{fill:#f5f3ee}@media (prefers-color-scheme:dark){.t{fill:#f5f3ee}.g{fill:#0b0b0d}}</style><rect class="t" width="20" height="20" rx="4.4"/><path class="g" d="${MARK_PATH}"/></svg>`;

/**
 * The mark a little inside the tile, for a tile beside text (the top bar, the sidebar, the review bar, the door pages): the
 * favicon fills its tile to be read at 16px; next to a name the mark wants more room.
 */
export const TILE_INSET = "translate(.65 .65) scale(.935)";

/** Where the server serves it. */
export const FAVICON_PATH = "/__austere/chrome/icons/favicon.svg";

/** The <link> for a page's <head>. */
export const FAVICON_LINK = `<link rel="icon" href="${FAVICON_PATH}" type="image/svg+xml">`;

/** The same icon inside the page, for a page that loads nothing (the door pages, door-page.ts). */
export const FAVICON_INLINE_LINK = `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(FAVICON_SVG)}" type="image/svg+xml">`;

/**
 * The mark as an inline <svg> string for a server page: a light tile on the dark theme, an ink tile on the light one
 * (the page's --foreground and --background). Decorative; the name beside it is the text.
 */
export function markTile(size: number, cls = "tile"): string {
  return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><rect width="20" height="20" rx="4.4" fill="var(--foreground)"/><path d="${MARK_PATH}" transform="${TILE_INSET}" fill="var(--background)"/></svg>`;
}
