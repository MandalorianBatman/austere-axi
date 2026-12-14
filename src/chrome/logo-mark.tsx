// The austere-axi mark: the crowned "a" on a rounded tile, the favicon's art (site/favicon.svg) in the theme's
// colours: a light tile on the dark theme, an ink tile on the light one. Decorative: the name beside it, or the
// page's title, says what it is.
import type { ReactElement } from "react";
import { MARK_PATH, TILE_INSET } from "../shared/brand.ts";

export function LogoMark({ size = 20 }: { size?: number }): ReactElement {
  return (
    <svg
      className="logo block shrink-0"
      width={size}
      height={size}
      viewBox="0 0 20 20"
      aria-hidden="true"
      focusable="false"
    >
      <rect width="20" height="20" rx="4.4" fill="var(--foreground)" />
      <path d={MARK_PATH} transform={TILE_INSET} fill="var(--background)" />
    </svg>
  );
}
