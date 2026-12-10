## Use for
A picture no diagram type draws: a storyboard of screens and states, a wireframe, a before and after, an illustration of how something works (a token bucket, a cache filling up). You draw it in SVG; the page keeps it in its theme and makes its parts clickable.

## Not for
- Boxes and arrows that a type lays out for you: Architecture, Flowchart, Sequence, Tree and the rest of `components list Diagrams`. They need no coordinates.
- Numbers: the charts.
- A screenshot or a photo: Image.

## Limits
- `svg` is one `<svg viewBox="0 0 680 H">…</svg>`: up to 680 wide, H as tall as the content. A narrower viewBox draws at the same scale; on a phone one up to about 400 wide fits without scrolling. Write it in single quotes, `Drawing('<svg …>…</svg>')`, so attribute quotes need no escaping; escape an apostrophe in text as `\'`.
- Kept: `g`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `path`, `text`, `tspan`. A `path` is a line, unless its `d` ends in `Z`: then it is filled like a shape. A `<title>` first in the `<svg>` names the drawing for screen readers. Everything else is dropped: script, style, images, links, `foreignObject`, `use`, gradients, filters, animation.
- Colour only through classes; `fill` and `stroke` colours are dropped (`none` is kept). Dark and light follow the page.
  - Text: `t` (14px), `th` (14px medium), `ts` (12px, muted), on a `<text>` or a `<g>` of texts. Text never wraps: break lines with `<tspan x="…" dy="1.2em">`.
  - Shapes: `box` (the plain fill and border every shape has, coloured by a `c-*` around it), `frame` (dashed outline, no fill).
  - Lines: `arr` (ends in an arrowhead; no `<defs>` needed), `leader` (thin dashed line).
  - Colour: `c-gray`, `c-teal`, `c-coral`, `c-purple`, `c-amber`, `c-blue`, `c-green`, `c-red`, `c-pink` on a `<g>` or a shape; put it on the `<g>` that holds a shape and its label, so the text takes it too. Fill, stroke and arrowheads take that colour. A `frame` inside one is dashed and filled. As fills, coral, red and pink look alike, and so do coral and amber in dark: use one of them per drawing, or name the state in a label.
- Click targets: give each thing a reviewer may point at an `id` in camelCase, `<g id="rebuiltSidebar">…</g>`; a note on it comes back as that id. A click reaches the innermost id drawn on top where it lands; a group's empty space counts as the group, and a label, a dot or a line takes clicks just round it too (over the shape it sits on, never a neighbour's). Text outside an element with an id is a target by its words (a repeat by its place: `blank #2`).
- Kept looks: `rx`, `opacity`, `stroke-width`, `stroke-dasharray`, `fill-rule`, `text-anchor`, `dominant-baseline`, `font-weight`, `font-size`, `transform` (not on the `<svg>`). On a `<g>` or the `<svg>` they reach the shapes inside that set none of their own, by attribute or class. A `rect` with no `rx` gets 4.
- One idea per Drawing. A storyboard reads best as one Drawing per row, so each row is its own statement.

## Usual errors
- Wider than 680, or nothing set for the height: the viewBox decides the size. `check` warns past about 920, where it scrolls on every screen.
- A box too narrow for its label: a label needs about (characters × 8) + 24 px at 14px, (characters × 7) + 24 at 12px (`ts`). Text past the viewBox's edge is cut off; `check` warns.
- Arrows through boxes or labels on lines: route around with a `polyline`, put labels in clear space.
- An apostrophe in single-quoted markup ends the string: write `\'`.
- Colours as `fill="#…"`: dropped. Use a `c-*` class.
