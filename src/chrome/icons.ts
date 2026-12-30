// Line icons for the review page and the hub (24×24, stroke = currentColor), drawn from the redesign's artboards.
// Drawn by icon.tsx (Icon, ShapeIcon): decorative by default (aria-hidden); pass a label for a meaningful icon.

type Shape = [tag: "path" | "circle", attrs: Record<string, string | number>];

const p = (d: string): Shape => ["path", { d }];
const circle = (
  cx: number,
  cy: number,
  r: number,
  extra: Record<string, string | number> = {},
): Shape => ["circle", { cx, cy, r, ...extra }];

export const ICONS = {
  pencil: [p("M12 20h8"), p("M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4z")],
  person: [circle(12, 8, 3.5), p("M5 20a7 7 0 0 1 14 0")],
  close: [p("M6 6l12 12M18 6 6 18")],
} satisfies Record<string, Shape[]>;

export type IconName = keyof typeof ICONS;

export type { Shape };
