import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import type { RendererArgs } from "../../../types/pack.d.ts";
import { austereComponent } from "../define.ts";
import { reportRuntimeError } from "../env.ts";
import { DiagramFrame } from "./_diagram-frame.ts";
import { DRAWING_LEGIBLE_SCALE, readDrawing, startsLine } from "./_drawing-model.ts";
import type { DrawingChild, DrawingElement, DrawingModel, DrawingRamp } from "./_drawing-model.ts";
import guide from "./Drawing.md";

type DrawingProps = { svg?: unknown; caption?: unknown };

/**
 * The click layer, under what is drawn, in drawing units. Each piece stands in for a part: it names the
 * part's DOM id in data-austere-for, and annotate reads it as that part. Drawn shapes take no pointer;
 * text keeps it, so a label is always its own part's.
 * - First, under everything: each part's padding (each shape's and text's box HIT_PAD wider, a band
 *   HIT_PAD either side of each line) and empty space (the box round its shapes and text), then the
 *   margins of lines, outlines and thin fills (LINE_PAD either side, THIN across). They take a click
 *   only where nothing is drawn.
 * - Then every shape of a part again, unseen, exactly as drawn and in paint order, its fill and stroke
 *   as targets: a click on anything drawn reaches the part drawn on top there, as the eye reads it.
 * - Right after a filled shape, clipped to it: the padding of a small thing sitting on it (a label, a
 *   dot, a line: the fill is the last drawn under it that holds it, and another part's), and the
 *   margins of lines and thin fills drawn over it. So a label's padding reaches over the card it sits
 *   on and a divider takes clicks just round it; neither reaches a neighbour's paint, nor past the
 *   edge of the part it belongs to.
 */
type Copy = {
  kind: "copy";
  for: string;
  tag: string;
  attrs: Record<string, string>;
  transform?: string;
  events: "fill" | "stroke" | "all";
  /** In the shape's own units. */
  width: number;
  cap: string;
  join: string;
  rule: string;
  /** A band of padding along a line: the line again, HIT_PAD wider either side. */
  grip?: true;
};
type Box = { kind: "box"; for: string; x: number; y: number; width: number; height: number };
type Pad = Box | Copy;
/** Padding and margins over a filled shape, clipped to it. */
type Clip = {
  kind: "clip";
  tag: string;
  attrs: Record<string, string>;
  transform?: string;
  rule: string;
  pieces: Pad[];
};
type Piece = Copy | Box | Clip;

/** Room round a part's box and either side of its lines, in drawing units, so a one-line label is a fair target on a phone. */
const HIT_PAD = 10;
/** Room either side of a line's or an outline's own stroke. */
const LINE_PAD = 3;
/** The least a filled shape is across as a target (a divider drawn as a thin rect). */
const THIN = 2 * LINE_PAD + 1;
/** A shape narrower than this is small: its padding may reach over the fill round it. */
const SMALL = 20;
/** The most fills one line's margin reaches over, the last drawn first. */
const MAX_UNDER = 16;
/** Past this a measured number is no fair target (transforms compose to it): that piece is left out. */
const FAR = 1e7;
/** What a copy keeps of a shape: its geometry. */
const GEOMETRY = [
  "x",
  "y",
  "width",
  "height",
  "rx",
  "ry",
  "cx",
  "cy",
  "r",
  "x1",
  "y1",
  "x2",
  "y2",
  "points",
  "d",
];
const SHAPES = new Set(["rect", "circle", "ellipse", "line", "polyline", "polygon", "path"]);

interface DrawContext {
  marker: (ramp: DrawingRamp | "") => string;
  /** Each part's DOM id, which its click pieces name. */
  partIds: Map<DrawingElement, string>;
}

/** A part keeps its element across edits by its name, so a note's outline stays on it; anything else by its place. */
function keyOf(c: DrawingChild, i: number, seen: Map<string, number>): string {
  if (typeof c === "string" || c.part === undefined) return `i${i}`;
  const n = (seen.get(c.part) ?? 0) + 1;
  seen.set(c.part, n);
  return `p${n}:${c.part}`;
}

/** One allowlisted element as React: geometry as attributes, the author's looks as inline style. */
function draw(child: DrawingChild, key: string, ctx: DrawContext): React.ReactNode {
  if (typeof child === "string") return child;
  const props: Record<string, unknown> = { key, ...child.attrs };
  if (child.classes.length) props.className = child.classes.join(" ");
  if (Object.keys(child.style).length) props.style = child.style;
  if (child.part !== undefined) {
    props["data-austere-part"] = child.part;
    props.id = ctx.partIds.get(child);
  }
  if (child.arrow) {
    const url = `url(#${ctx.marker(child.arrow.ramp)})`;
    if (child.arrow.end) props.markerEnd = url;
    if (child.arrow.start) props.markerStart = url;
  }
  const seen = new Map<string, number>();
  const kids = child.children.flatMap((c, i) => {
    const el = draw(c, keyOf(c, i, seen), ctx);
    // A line of its own reads as a word apart in a quote; a laid-out space would move a centred line.
    return i > 0 && typeof c !== "string" && startsLine(c)
      ? [
          <tspan key={`sep${i}`} className="austere-drawing-sep">
            {" "}
          </tspan>,
          el,
        ]
      : [el];
  });
  // A quote reads a part's text with its labels apart, as in the other diagrams.
  if (child.tag === "text") kids.push(" ");
  // One array, not spread: a text may hold any number of runs.
  return React.createElement(child.tag, props, kids);
}

/** A measured number as written: rounded, so a shape measures the same at any width. */
const fix = (n: number) => Number(n.toPrecision(7));
const sane = (ns: number[]) => ns.every((n) => Number.isFinite(n) && Math.abs(n) <= FAR);

interface Extent {
  l: number;
  t: number;
  r: number;
  b: number;
}
const areaOf = (e: Extent) => (e.r - e.l) * (e.b - e.t);
const grow = (e: Extent | null, b: Extent): Extent =>
  e
    ? { l: Math.min(e.l, b.l), t: Math.min(e.t, b.t), r: Math.max(e.r, b.r), b: Math.max(e.b, b.b) }
    : { ...b };
const widen = (e: Extent, by: number): Extent => ({
  l: e.l - by,
  t: e.t - by,
  r: e.r + by,
  b: e.b + by,
});
const meets = (a: Extent, b: Extent) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
/** Inside it, not on its edge: a rule between two rows is neither row's. */
const holds = (a: Extent, b: Extent) =>
  a.l + 1 <= b.l && a.t + 1 <= b.t && a.r - 1 >= b.r && a.b - 1 >= b.b;

/** A piece and its area, so the smaller is put on top. */
type Sized = { piece: Pad; area: number };

/** A filled shape padding and margins can sit over. */
interface Fill {
  /** Its copy's place in paint order, and its part. */
  at: number;
  part: string;
  extent: Extent;
  area: number;
  /** Thinner than THIN: no line's margin goes over it (abutting thin bars keep their own paint). */
  thin: boolean;
  clip: Omit<Clip, "pieces">;
}

/** A part as the click layer sees it. */
interface Part {
  id: string;
  /** How many copies were drawn before it opened: a fill drawn after is its own or a child's. */
  first: number;
  /** Its padding, by area: all of it under everything; a small thing's also over the fill it sits on. */
  pads: Sized[];
  small: Small[];
  /** Its shapes' and text's boxes, inside parts too: how many, and round them all. */
  boxes: number;
  extent: Extent | null;
}

/** A small thing's padding, where it is drawn (copies before it) and round what. */
interface Small {
  sized: Sized;
  at: number;
  extent: Extent;
}

/** A line's or a thin fill's margin, and where it is drawn. */
interface Margin {
  at: number;
  extent: Extent;
  piece: Sized;
}

/**
 * What a path's d draws, read as written (sampling a long curve stalls the page): whether its last
 * outline ends where it began, and whether it encloses no area (straight segments there and back).
 */
function pathOutline(d: string): { closed: boolean; flat: boolean } {
  const ARITY: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7 };
  const token = /([MmLlHhVvCcSsQqTtAaZz])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
  let cmd = "";
  let args: number[] = [];
  let [x, y, sx, sy] = [0, 0, 0, 0];
  let [sub, total, segs] = [0, 0, 0];
  let [curved, unsure, shut] = [false, false, false];
  const to = (nx: number, ny: number, straight: boolean) => {
    if (straight) sub += x * ny - nx * y;
    else curved = true;
    [x, y] = [nx, ny];
    segs++;
    shut = false;
  };
  const end = () => {
    sub += x * sy - sx * y;
    total += Math.abs(sub) / 2;
    sub = 0;
  };
  for (const m of d.matchAll(token)) {
    if (m[1]) {
      cmd = m[1];
      args = [];
      // An arc is a curve however its numbers read (its flags may be written run together).
      if (cmd === "a" || cmd === "A") [curved, unsure] = [true, true];
      if (cmd === "z" || cmd === "Z") {
        end();
        [x, y] = [sx, sy];
        shut = true;
      }
      continue;
    }
    const lower = cmd.toLowerCase();
    const arity = ARITY[lower];
    if (!arity) continue;
    args.push(Number(m[2]));
    if (args.length < arity) continue;
    const rel = cmd === lower;
    const [ox, oy] = rel ? [x, y] : [0, 0];
    const a = args;
    args = [];
    if (lower === "m") {
      end();
      [x, y] = [ox + a[0], oy + a[1]];
      [sx, sy] = [x, y];
      cmd = rel ? "l" : "L"; // pairs after a moveto are lines
    } else if (lower === "l") to(ox + a[0], oy + a[1], true);
    else if (lower === "h") to((rel ? x : 0) + a[0], y, true);
    else if (lower === "v") to(x, (rel ? y : 0) + a[0], true);
    else {
      to(ox + a[arity - 2], oy + a[arity - 1], false);
    }
  }
  end();
  const closed = shut || (!unsure && segs >= 2 && Math.hypot(x - sx, y - sy) < 0.5);
  return { closed, flat: !curved && segs > 0 && total < 0.5 };
}

/** The area a list of points encloses. */
function pointsArea(list: SVGPointList): number {
  let sum = 0;
  for (let i = 0; i < list.numberOfItems; i++) {
    const p = list.getItem(i);
    const q = list.getItem((i + 1) % list.numberOfItems);
    sum += p.x * q.y - q.x * p.y;
  }
  return Math.abs(sum) / 2;
}

/** Whether a shape's outline closes (a shape, a polyline or path back to its start) and encloses no area (drawn flat). */
function outlineOf(el: SVGGeometryElement): { closed: boolean; flat: boolean } {
  if (el instanceof SVGLineElement) return { closed: false, flat: true };
  if (el instanceof SVGPolylineElement || el instanceof SVGPolygonElement) {
    const n = el.points.numberOfItems;
    const a = n ? el.points.getItem(0) : null;
    const b = n ? el.points.getItem(n - 1) : null;
    const closed =
      el instanceof SVGPolygonElement ||
      (!!a && !!b && n >= 3 && Math.hypot(a.x - b.x, a.y - b.y) < 0.5);
    return { closed, flat: pointsArea(el.points) < 0.5 };
  }
  if (el instanceof SVGPathElement) return pathOutline(el.getAttribute("d") ?? "");
  return { closed: true, flat: false };
}

/** The corners of a local box in drawing units. */
function extentOf(b: DOMRect, to: DOMMatrix): Extent {
  const corners = [
    [b.x, b.y],
    [b.x + b.width, b.y],
    [b.x, b.y + b.height],
    [b.x + b.width, b.y + b.height],
  ].map(([px, py]) => new DOMPoint(px, py).matrixTransform(to));
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  return { l: Math.min(...xs), t: Math.min(...ys), r: Math.max(...xs), b: Math.max(...ys) };
}

/** How much a transform shrinks a length at least (its smaller singular value). */
function leastScale(m: DOMMatrix): number {
  const t = m.a * m.a + m.b * m.b + m.c * m.c + m.d * m.d;
  const det = m.a * m.d - m.b * m.c;
  return Math.sqrt(Math.max(0, (t - Math.sqrt(Math.max(0, t * t - 4 * det * det))) / 2));
}

const boxPiece = (part: string, e: Extent, pad: number): Box => ({
  kind: "box",
  for: part,
  x: fix(e.l - pad),
  y: fix(e.t - pad),
  width: fix(e.r - e.l + 2 * pad),
  height: fix(e.b - e.t + 2 * pad),
});

/**
 * The click layer for what is drawn now, in paint order. Null when the drawing is not laid out (a
 * hidden tab, a folded card): measured again once it is.
 */
function measureHits(svg: SVGSVGElement): Piece[] | null {
  const content = svg.querySelector(".austere-drawing-content");
  if (!content || !svg.getClientRects().length) return null;
  const parts: Part[] = [];
  const copies: Copy[] = [];
  /** The filled shape each copy is, when it is one; and every one, in paint order. */
  const fillAt: (Fill | undefined)[] = [];
  const fills: Fill[] = [];
  const margins: Margin[] = [];

  /** A shape's or text's box, as its part's padding and in its part's extent. */
  const pad = (part: Part, e: Extent, small: boolean, at: number) => {
    const piece = boxPiece(part.id, e, HIT_PAD);
    const sized = { piece, area: Math.round(piece.width * piece.height) };
    part.pads.push(sized);
    if (small) part.small.push({ sized, at, extent: e });
    part.boxes++;
    part.extent = grow(part.extent, e);
  };
  const measure = (el: SVGGraphicsElement, to: DOMMatrix, part: Part) => {
    const tag = el.tagName;
    let b: DOMRect;
    try {
      b = el.getBBox();
    } catch {
      return; // not rendered: Firefox throws
    }
    if (tag === "text" || tag === "tspan") {
      // Text no one sees (the reader gives it no pointer) is no target.
      const look = getComputedStyle(el);
      if ((!b.width && !b.height) || look.pointerEvents === "none" || look.visibility !== "visible")
        return;
      const e = extentOf(b, to);
      if (!sane([e.l, e.t, e.r, e.b])) return;
      pad(part, e, true, copies.length);
      return;
    }
    if (!(el instanceof SVGGeometryElement)) return;
    if (tag === "path" && !el.getAttribute("d")) return; // a d the reader dropped: nothing drawn
    const scale = Math.sqrt(Math.abs(to.a * to.d - to.b * to.c));
    const least = leastScale(to);
    if (!scale || !least) return;
    const e = extentOf(b, to);
    if (!sane([e.l, e.t, e.r, e.b])) return;
    const style = getComputedStyle(el);
    if (style.visibility !== "visible") return;
    // What is drawn: a fill or stroke of none, or fully transparent, is not.
    const filled = style.fill !== "none" && tag !== "line" && parseFloat(style.fillOpacity) !== 0;
    const own =
      style.stroke !== "none" && parseFloat(style.strokeOpacity) !== 0
        ? parseFloat(style.strokeWidth) || 0
        : 0;
    if (!filled && !own) return;
    const thick = Math.min(e.r - e.l, e.b - e.t);
    const outline = outlineOf(el);
    // Drawn flat (a box under a unit thick, a path there and back, a two-point polygon): a line.
    const flat = thick < 1 || outline.flat;
    const line = flat || !outline.closed;
    const m = [to.a, to.b, to.c, to.d, to.e, to.f];
    const transform = m.join() === "1,0,0,1,0,0" ? undefined : `matrix(${m.map(fix).join(" ")})`;
    const attrs: Record<string, string> = {};
    for (const name of GEOMETRY) {
      const v = el.getAttribute(name);
      if (v !== null) attrs[name] = v;
    }
    const shape = {
      for: part.id,
      tag,
      attrs,
      transform,
      cap: style.strokeLinecap,
      join: style.strokeLinejoin,
      rule: style.fillRule,
    };
    copies.push({
      kind: "copy",
      ...shape,
      events: !filled ? "stroke" : own ? "all" : "fill",
      width: fix(own),
    });
    const at = copies.length - 1;
    const fill =
      filled && !flat
        ? {
            at,
            part: part.id,
            extent: e,
            area: areaOf(e),
            thin: thick < THIN,
            clip: { kind: "clip" as const, tag, attrs, transform, rule: style.fillRule },
          }
        : undefined;
    fillAt.push(fill);
    if (fill) fills.push(fill);
    // A line or an outline is LINE_PAD wider either side, and a thin fill THIN across.
    const thin = filled && thick < THIN;
    if (!filled || thin) {
      const by = filled ? (THIN - thick) / 2 : LINE_PAD;
      const margin = widen(e, by);
      margins.push({
        at,
        extent: margin,
        piece: {
          piece: {
            kind: "copy",
            ...shape,
            events: filled ? "all" : "stroke",
            width: fix(own + (2 * by) / least),
          },
          area: Math.round(areaOf(margin)),
        },
      });
    }
    if (line) {
      const width = own * scale + 2 * HIT_PAD;
      const long = Math.max(e.r - e.l, e.b - e.t);
      const band = {
        piece: {
          kind: "copy" as const,
          ...shape,
          cap: "round",
          join: "round",
          events: "stroke" as const,
          width: fix(own + (2 * HIT_PAD) / least),
          grip: true as const,
        },
        area: Math.round((long + 2 * HIT_PAD) * width),
      };
      part.pads.push(band);
      part.small.push({ sized: band, at, extent: e });
      return;
    }
    pad(part, e, thick < SMALL, at);
  };

  // Transforms are read from the markup, not the screen: the layer is the same at every width.
  const visit = (node: Element, m: DOMMatrix, part: Part | null, alpha: number) => {
    for (const el of node.children) {
      if (!(el instanceof SVGGraphicsElement) || el.classList.contains("austere-drawing-sep"))
        continue;
      // Nothing is drawn at no opacity: it takes no click (the reader puts opacity in inline style).
      const opacity = parseFloat(el.style.opacity);
      const seen = alpha * (Number.isNaN(opacity) ? 1 : opacity);
      if (seen <= 0) continue;
      const tag = el.tagName;
      // A tspan's transform is not drawn. Never consolidate(): it rewrites the attribute.
      let to = m;
      const list = tag === "tspan" ? null : el.transform.baseVal;
      for (let i = 0; list && i < list.numberOfItems; i++) {
        const t = list.getItem(i).matrix;
        to = to.multiply(new DOMMatrix([t.a, t.b, t.c, t.d, t.e, t.f]));
      }
      let owner = part;
      if (el.id && el.hasAttribute("data-austere-part")) {
        owner = {
          id: el.id,
          first: copies.length,
          pads: [],
          small: [],
          boxes: 0,
          extent: null,
        };
        parts.push(owner);
      }
      // A tspan is measured only as a part of its own: its text's box holds it.
      if (owner && (SHAPES.has(tag) || tag === "text" || (tag === "tspan" && owner !== part))) {
        try {
          measure(el, to, owner);
        } catch {
          // One shape the browser will not measure leaves the rest of the layer as it is.
        }
      }
      if (tag === "g" || tag === "text" || tag === "tspan") visit(el, to, owner, seen);
      if (owner && owner !== part && part) {
        part.boxes += owner.boxes;
        if (owner.extent) part.extent = grow(part.extent, owner.extent);
      }
    }
  };
  visit(content, new DOMMatrix(), null, 1);

  // Largest first, so the smallest is on top; alike, the later one.
  const byArea = (x: Sized, y: Sized) => y.area - x.area;
  const spaces: Sized[] = [];
  const pads: Sized[] = [];
  const over = new Map<Fill, Sized[]>();
  const slotOf = (f: Fill) => {
    let slot = over.get(f);
    if (!slot) over.set(f, (slot = []));
    return slot;
  };
  for (const q of parts) {
    pads.push(...q.pads);
    // Its empty space, when it has more than one box: under everything only.
    if (q.boxes > 1 && q.extent)
      spaces.push({ piece: boxPiece(q.id, q.extent, 0), area: Math.round(areaOf(q.extent)) });
    // Each small thing's padding goes over the fill it sits on: the last drawn before it that holds
    // all of it. Not when that fill is its own part's or a child part's (drawn after the part opened:
    // their own paint takes the click there), nor when it sits flush on an edge (a status bar on a
    // screen): then under everything only.
    for (const piece of q.small) {
      let under: Fill | undefined;
      for (const f of fills) {
        if (f.at >= piece.at) break;
        const e = f.extent;
        const x = piece.extent;
        if (e.l <= x.l && e.t <= x.t && e.r >= x.r && e.b >= x.b) under = f;
      }
      if (
        under &&
        under.at < q.first &&
        holds(under.extent, piece.extent) &&
        under.area > areaOf(piece.extent) * 1.05
      )
        slotOf(under).push(piece.sized);
    }
  }
  // A margin goes over the fills drawn before it that it meets, but not over a thin one.
  for (const g of margins) {
    const under: Fill[] = [];
    for (const f of fills) {
      if (f.at >= g.at) break;
      if (!f.thin && meets(f.extent, g.extent)) under.push(f);
    }
    for (const f of under.slice(-MAX_UNDER)) slotOf(f).push(g.piece);
  }
  const sorted = (list: Sized[]) => list.sort(byArea).map((s) => s.piece);
  const out: Piece[] = [...sorted(spaces), ...sorted(pads), ...sorted(margins.map((g) => g.piece))];
  copies.forEach((copy, i) => {
    out.push(copy);
    const fill = fillAt[i];
    const slot = fill && over.get(fill);
    if (fill && slot) out.push({ ...fill.clip, pieces: sorted(slot) });
  });
  return out;
}

/** A box or a copy of the click layer, as drawn. */
function hitOf(p: Pad, key: string): React.ReactNode {
  if (p.kind === "box")
    return (
      <rect
        key={key}
        className="austere-drawing-hit"
        data-austere-for={p.for}
        x={p.x}
        y={p.y}
        width={p.width}
        height={p.height}
      />
    );
  return React.createElement(p.tag, {
    key,
    ...p.attrs,
    className: p.grip ? "austere-drawing-copy austere-drawing-grip" : "austere-drawing-copy",
    "data-austere-for": p.for,
    transform: p.transform,
    style: {
      strokeWidth: p.width,
      strokeLinecap: p.cap,
      strokeLinejoin: p.join,
      fillRule: p.rule,
      pointerEvents: p.events,
    },
  });
}

function DrawingSvg({ model, uid, label }: { model: DrawingModel; uid: string; label: string }) {
  const ref = useRef<SVGSVGElement>(null);
  // The click layer belongs to the model it was measured on: a changed drawing has none until
  // measured again, before it paints. It is in drawing units, so a resize leaves it as it is.
  const [hits, setHits] = useState<{ model: DrawingModel; pieces: Piece[] } | null>(null);
  useLayoutEffect(() => {
    const svg = ref.current;
    if (!svg) return undefined;
    let live = true;
    let measured = false;
    const measure = (again: boolean) => {
      if (!live || (measured && !again)) return;
      let next: Piece[] | null;
      try {
        next = measureHits(svg);
      } catch {
        next = []; // never a loop of failed measures: the drawing stands, with no parts to click
      }
      if (!next) return; // not laid out: again when it shows
      measured = true;
      setHits((prev) =>
        prev?.model === model && JSON.stringify(prev.pieces) === JSON.stringify(next)
          ? prev
          : { model, pieces: next },
      );
    };
    measure(true);
    // Again once a font this drawing asked for has loaded (text boxes change), and once a drawing
    // first laid out in a hidden tab or a folded card shows.
    if (document.fonts?.status === "loading") void document.fonts.ready.then(() => measure(true));
    const ro =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => measure(false));
    ro?.observe(svg);
    return () => {
      live = false;
      ro?.disconnect();
    };
  }, [model]);
  // Each part's DOM id, in document order, unique to this drawing (the Expand copy has its own uid).
  const partIds = useMemo(() => {
    const ids = new Map<DrawingElement, string>();
    const walk = (list: DrawingChild[]) => {
      for (const c of list) {
        if (typeof c === "string") continue;
        if (c.part !== undefined) ids.set(c, `${uid}-p${ids.size + 1}`);
        walk(c.children);
      }
    };
    walk(model.children);
    return ids;
  }, [model, uid]);
  const marker = (ramp: DrawingRamp | "") => `${uid}-${ramp || "plain"}`;
  const ctx: DrawContext = { marker, partIds };
  const rootSeen = new Map<string, number>();
  const layer = hits?.model === model ? hits.pieces : null;
  const { x, y, w, h } = model.viewBox;
  return (
    <svg
      ref={ref}
      className="austere-drawing"
      viewBox={`${x} ${y} ${w} ${h}`}
      role="img"
      aria-label={label}
    >
      {model.arrowRamps.length ? (
        <defs>
          {model.arrowRamps.map((ramp) => (
            <marker
              key={ramp || "plain"}
              id={marker(ramp)}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path
                className={`austere-drawing-head${ramp ? ` c-${ramp}` : ""}`}
                d="M2 1L8 5L2 9"
              />
            </marker>
          ))}
        </defs>
      ) : null}
      {layer?.length ? (
        <g className="austere-drawing-hits" aria-hidden="true">
          {layer.map((p, i) =>
            p.kind === "clip" ? (
              <React.Fragment key={i}>
                <clipPath id={`${uid}-c${i}`} clipPathUnits="userSpaceOnUse">
                  {React.createElement(p.tag, {
                    ...p.attrs,
                    transform: p.transform,
                    style: { clipRule: p.rule },
                  })}
                </clipPath>
                <g clipPath={`url(#${uid}-c${i})`}>
                  {p.pieces.map((q, j) => hitOf(q, `${i}.${j}`))}
                </g>
              </React.Fragment>
            ) : (
              hitOf(p, String(i))
            ),
          )}
        </g>
      ) : null}
      <g className="austere-drawing-content">
        {model.children.map((c, i) => draw(c, keyOf(c, i, rootSeen), ctx))}
      </g>
    </svg>
  );
}

function DrawingView({ props, statementId }: RendererArgs<DrawingProps>) {
  const model = useMemo(() => readDrawing(props.svg), [props.svg]);
  const uid = `austere-dr-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  // Only a drawing with nothing to show reaches the reviewer's panel; what `check` warns
  // about (a dropped colour, an unknown class) still draws.
  useEffect(() => {
    if (!model.ok) {
      reportRuntimeError({
        source: "drawing",
        statementId,
        component: "Drawing",
        message: model.notes.map((n) => n.message).join(" ") || "The drawing has nothing to draw.",
      });
    }
  }, [model, statementId]);
  const caption = typeof props.caption === "string" && props.caption.trim() ? props.caption : "";
  // Its name: the title, then the caption the author wrote for it, then a heading the reader found.
  const name = model.label || caption || model.heading || "Drawing";
  // A drawing usually fits its column: Expand only when it is cut (a phone, a wide viewBox).
  return (
    <DiagramFrame
      className="austere-drawing-frame"
      name={name}
      expand="when-cut"
      legibleScale={DRAWING_LEGIBLE_SCALE}
    >
      {({ full }) => {
        if (!model.ok) {
          return {
            error: (
              <div className="austere-render-error">
                <strong>Nothing to draw.</strong> {model.notes[0]?.message}
              </div>
            ),
          };
        }
        return {
          width: model.viewBox.w,
          content: <DrawingSvg model={model} uid={full ? `${uid}-x` : uid} label={name} />,
          caption: caption ? (
            <figcaption className="austere-drawing-caption">{caption}</figcaption>
          ) : undefined,
        };
      }}
    </DiagramFrame>
  );
}

export const Drawing = austereComponent({
  name: "Drawing",
  group: "Diagrams",
  tier: "extended",
  family: "Freeform",
  keywords: [
    "drawing",
    "illustration",
    "picture",
    "sketch",
    "svg",
    "storyboard",
    "wireframe",
    "mockup",
    "screen states",
    "before and after",
    "custom diagram",
    "freeform",
  ],
  guide,
  props: z.object({
    svg: z.string(),
    caption: z.string().optional(),
  }),
  description:
    "A freeform picture in SVG markup, for what no diagram type draws: a storyboard of screens, a wireframe, an illustration. Colour comes from theme classes (c-teal, c-coral...), so dark and light both work. Each element with an id is a click target, reaching the agent as that id.",
  renderer: DrawingView,
  example: [
    `todayRow = Drawing('<svg viewBox="0 0 680 160">
  <text class="th" x="20" y="18">Today: every switch loads a new web page</text>
  <g id="pageA">
    <rect class="box" x="20" y="34" width="140" height="92" rx="8"/>
    <rect class="c-gray" x="28" y="42" width="24" height="76"/>
    <g class="c-gray"><rect x="60" y="42" width="92" height="76"/><text class="th" x="106" y="80" text-anchor="middle" dominant-baseline="central">Page A</text></g>
    <text class="ts" x="90" y="148" text-anchor="middle">Page A</text>
  </g>
  <line class="arr" x1="164" y1="80" x2="186" y2="80"/>
  <g id="wholePageGone">
    <rect class="frame" x="190" y="34" width="140" height="92" rx="8"/>
    <text class="ts" x="260" y="80" text-anchor="middle" dominant-baseline="central">blank</text>
    <text class="ts" x="260" y="148" text-anchor="middle">Whole page gone</text>
  </g>
  <line class="arr" x1="334" y1="80" x2="356" y2="80"/>
  <g id="rebuilding">
    <rect class="frame" x="360" y="34" width="140" height="92" rx="8"/>
    <rect class="frame c-coral" x="368" y="42" width="24" height="76"/>
    <rect class="frame" x="400" y="42" width="92" height="76"/>
    <text class="ts" x="430" y="148" text-anchor="middle">Rebuilding everything</text>
  </g>
  <line class="arr" x1="504" y1="80" x2="526" y2="80"/>
  <g id="pageB">
    <rect class="box" x="530" y="34" width="140" height="92" rx="8"/>
    <rect class="c-coral" x="538" y="42" width="24" height="76"/>
    <g class="c-gray"><rect x="570" y="42" width="92" height="76"/><text class="th" x="616" y="80" text-anchor="middle" dominant-baseline="central">Page B</text></g>
    <text class="ts" x="600" y="148" text-anchor="middle">Page B, about 2 s</text>
  </g>
</svg>')`,
    `rateLimiter = Drawing('<svg viewBox="0 0 680 300">
  <g id="refill" class="c-blue">
    <rect x="290" y="10" width="100" height="36" rx="6"/>
    <text class="th" x="340" y="28" text-anchor="middle" dominant-baseline="central">Refill</text>
    <line class="arr" x1="340" y1="48" x2="340" y2="84"/>
    <text class="ts" x="352" y="70">5 tokens a second</text>
  </g>
  <g id="bucket" class="c-amber">
    <rect x="240" y="88" width="200" height="120" rx="8"/>
    <text class="th" x="340" y="110" text-anchor="middle">Bucket</text>
    <text class="ts" x="340" y="128" text-anchor="middle">holds up to 10 tokens</text>
    <circle cx="295" cy="170" r="11"/><circle cx="325" cy="170" r="11"/><circle cx="355" cy="170" r="11"/><circle cx="385" cy="170" r="11"/>
  </g>
  <g id="requests" class="c-teal">
    <rect x="20" y="126" width="130" height="44" rx="6"/>
    <text class="th" x="85" y="148" text-anchor="middle" dominant-baseline="central">Requests</text>
  </g>
  <line class="arr" x1="152" y1="148" x2="236" y2="148"/>
  <text class="ts" x="194" y="138" text-anchor="middle">take 1 token</text>
  <line class="arr" x1="444" y1="148" x2="526" y2="148"/>
  <g id="api" class="c-green">
    <rect x="530" y="126" width="130" height="44" rx="6"/>
    <text class="th" x="595" y="148" text-anchor="middle" dominant-baseline="central">API</text>
  </g>
  <g id="rejected" class="c-red">
    <line class="arr" x1="340" y1="210" x2="340" y2="246"/>
    <text class="ts" x="352" y="232">bucket empty</text>
    <rect x="270" y="250" width="140" height="40" rx="6"/>
    <text class="th" x="340" y="270" text-anchor="middle" dominant-baseline="central">429 rejected</text>
  </g>
</svg>', "A request needs a token to reach the API; with none left it gets a 429.")`,
  ],
  stress: [
    `stressDrawing = Drawing('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="2000" height="220">
  <style>* { display: none }</style><script href="https://example.com/x.js"/>
  <defs><marker id="arrow"><path d="M0 0 L10 5 L0 10"/></marker><linearGradient id="g"/></defs>
  <g id="AN_ID_THAT_IS_A_VERY_LONG_UNBROKEN_TOKEN_THAT_GOES_ON_AND_ON_AND_ON_AND_ON" class="c-teal node" onclick="alert(1)">
    <rect x="10" y="10" width="300" height="60" fill="#ff0000" style="fill:red"/>
    <text class="th" x="20" y="45">A_VERY_LONG_UNBROKEN_LABEL_THAT_RUNS_PAST_ITS_BOX_AND_PAST_THE_EDGE_OF_THE_DRAWING_ENTIRELY</text>
  </g>
  <a href="javascript:alert(1)"><text x="10" y="100">支払いの確認 &amp; Jerry&#39;s café 📦</text></a>
  <foreignObject x="0" y="0" width="100" height="100"><div>html</div></foreignObject>
  <image href="https://example.com/x.png" width="10" height="10"/>
  <line x1="320" y1="40" x2="1980" y2="40" marker-end="url(#arrow)" class="c-coral"/>
  <g id="dup"><circle cx="400" cy="150" r="20"/></g><g id="dup"><circle cx="460" cy="150" r="20"/></g>
  <rect x="javascript:1" width="10%" height="5"/><path d="M0 0 L10 10 url(#x)"/>
  <g><g><g><unclosed x="1"></g>
</svg>')`,
    `stressDrawingBare = Drawing('<rect x="0" y="0" width="40" height="40"/><text x="50" y="25">no svg root, no viewBox</text>')`,
  ],
});

export default Drawing;
