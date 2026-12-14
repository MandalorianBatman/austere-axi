// Corners of SVG boxes in the page's theme. An SVG rect's rx attribute takes no var(), but the CSS rx property does
// and wins over it: style={corner(6)} next to rx={6} draws 6px at today's --radius (8px) and scales with the theme's
// --radius (a 0rem theme squares it), while the attribute stays for a copy of the SVG outside the page.
// Shapes whose roundness carries meaning (a pill-shaped terminal or tag) keep their rx and do not use this.
import type { CSSProperties } from "react";

/** The CSS rx for a corner of `px` at today's --radius. */
export function corner(px: number): CSSProperties {
  return { rx: `calc(var(--austere-theme-radius) * ${px / 8})` };
}
