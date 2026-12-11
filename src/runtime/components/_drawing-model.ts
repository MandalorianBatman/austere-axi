// Drawing: an agent's SVG markup, read into an allowlisted tree that the renderer
// draws as React elements (never as markup), so nothing the agent wrote runs or
// styles the page. Free of JSX and DOM: `check` reads every Drawing the same way
// in Node (drawingNotes), so its warnings name exactly what the page drops.
// Never throws on agent input.

/** Colour ramps, each a class `c-<name>`: fill, stroke and text follow it in both themes. */
export const DRAWING_RAMPS = [
  "gray",
  "teal",
  "coral",
  "purple",
  "amber",
  "blue",
  "green",
  "red",
  "pink",
] as const;
export type DrawingRamp = (typeof DRAWING_RAMPS)[number];

/** Every class a Drawing keeps; any other class is dropped. */
export const DRAWING_CLASSES: ReadonlySet<string> = new Set([
  "t",
  "th",
  "ts",
  "box",
  "frame",
  "arr",
  "leader",
  ...DRAWING_RAMPS.map((r) => `c-${r}`),
]);

/** The width Claude's own inline SVG uses, and a comfortable one here. */
export const DRAWING_WIDTH = 680;
/** The smallest scale a Drawing is shown at before it scrolls sideways: 680 wide fits beside the review panel at 1280. */
export const DRAWING_LEGIBLE_SCALE = 0.8;
/** The widest column a Drawing gets: the page's 830px less its padding, on any screen. */
const DRAWING_COLUMN = 734;
/** Past this a drawing never fits the column at the legible scale: it scrolls sideways on every screen. */
export const DRAWING_SCROLL_WIDTH = Math.round(DRAWING_COLUMN / DRAWING_LEGIBLE_SCALE);

const MAX_CHARS = 200_000;
const MAX_ELEMENTS = 3000;
const MAX_DEPTH = 32;
const MAX_PART = 80;

export type DrawingTag =
  | "g"
  | "rect"
  | "circle"
  | "ellipse"
  | "line"
  | "polyline"
  | "polygon"
  | "path"
  | "text"
  | "tspan"
  | "title";

export interface DrawingElement {
  tag: DrawingTag;
  /** Geometry, as SVG attributes (React takes these names unchanged). */
  attrs: Record<string, string>;
  /** Presentation the author asked for, as inline style (camelCase), so it wins over the class kit. */
  style: Record<string, string>;
  /** Kit classes only. */
  classes: string[];
  /** The review part this element is: its id, or for loose text its words. */
  part?: string;
  /** A line, polyline or path with an arrowhead, and the ramp that colours it ("" for none). */
  arrow?: { start: boolean; end: boolean; ramp: DrawingRamp | "" };
  children: DrawingChild[];
}
export type DrawingChild = DrawingElement | string;

export interface DrawingNote {
  code: string;
  message: string;
}

export interface DrawingModel {
  viewBox: { x: number; y: number; w: number; h: number };
  /** From the root's <title>, for the figure's accessible name. */
  label: string;
  /** Loose text outside any part group, a th one first (usually its heading): a name after the title and the caption. */
  heading: string;
  children: DrawingChild[];
  /** Part names in document order (an id that repeats is listed once; loose text when it closes, after a tspan id inside it). */
  parts: string[];
  /** Ramps that colour an arrowhead ("" for the plain one): one marker each. */
  arrowRamps: (DrawingRamp | "")[];
  /** Something to draw: false when the markup holds no shape or text. */
  ok: boolean;
  notes: DrawingNote[];
}

// ── Markup → tokens ────────────────────────────────────────────────────────────

type Token =
  | { kind: "open"; name: string; attrs: [string, string][]; selfClose: boolean }
  | { kind: "close"; name: string }
  | { kind: "text"; text: string };

/** The named entities a hand-written SVG uses: XML's five, Latin-1, and common punctuation, arrows and signs. */
const ENTITIES = new Map<string, string>([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);
// U+00A0 to U+00FF, in order.
"nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml"
  .split(" ")
  .forEach((name, i) => ENTITIES.set(name, String.fromCharCode(0xa0 + i)));
"ensp:2002 emsp:2003 thinsp:2009 zwnj:200c zwj:200d lrm:200e rlm:200f ndash:2013 mdash:2014 lsquo:2018 rsquo:2019 sbquo:201a ldquo:201c rdquo:201d bdquo:201e dagger:2020 Dagger:2021 bull:2022 hellip:2026 permil:2030 prime:2032 Prime:2033 lsaquo:2039 rsaquo:203a oline:203e frasl:2044 euro:20ac trade:2122 larr:2190 uarr:2191 rarr:2192 darr:2193 harr:2194 crarr:21b5 lArr:21d0 uArr:21d1 rArr:21d2 dArr:21d3 hArr:21d4 forall:2200 part:2202 exist:2203 empty:2205 nabla:2207 isin:2208 notin:2209 prod:220f sum:2211 minus:2212 lowast:2217 radic:221a prop:221d infin:221e ang:2220 and:2227 or:2228 cap:2229 cup:222a int:222b there4:2234 sim:223c asymp:2248 ne:2260 equiv:2261 le:2264 ge:2265 sub:2282 sup:2283 sube:2286 supe:2287 oplus:2295 otimes:2297 perp:22a5 sdot:22c5 loz:25ca spades:2660 clubs:2663 hearts:2665 diams:2666 check:2713 cross:2717 star:2606 starf:2605 Alpha:391 Beta:392 Gamma:393 Delta:394 Theta:398 Lambda:39b Pi:3a0 Sigma:3a3 Phi:3a6 Psi:3a8 Omega:3a9 alpha:3b1 beta:3b2 gamma:3b3 delta:3b4 epsilon:3b5 zeta:3b6 eta:3b7 theta:3b8 iota:3b9 kappa:3ba lambda:3bb mu:3bc nu:3bd xi:3be pi:3c0 rho:3c1 sigma:3c3 tau:3c4 upsilon:3c5 phi:3c6 chi:3c7 psi:3c8 omega:3c9"
  .split(" ")
  .forEach((pair) => {
    const [name, hex] = pair.split(":");
    ENTITIES.set(name, String.fromCodePoint(parseInt(hex, 16)));
  });

/** The names HTML reads without their ";": XML's four and Latin-1's. */
const LEGACY = new Set(
  [...ENTITIES.keys()].filter((k) => k !== "apos" && (ENTITIES.get(k) ?? "").charCodeAt(0) <= 0xff),
);
const LEGACY_LONGEST = Math.max(...[...LEGACY].map((k) => k.length));

/**
 * Character and entity references as text. A name this does not know stays as written, and is told to
 * `unknown`; so is a name it knows written without its ";" (HTML would read "&copy 2026" as ©).
 */
function decodeRefs(s: string, unknown?: (name: string) => void): string {
  return s.replace(/&(#[xX][0-9a-fA-F]+;?|#[0-9]+;?|[a-zA-Z][a-zA-Z0-9]*;?)/g, (m, ref: string) => {
    if (!ref.endsWith(";")) {
      // What HTML reads without its ";" (a number, or a name of the legacy few: "&copy 2026",
      // "25&degC"): as written, and named. Only the first LEGACY_LONGEST letters are looked at.
      if (ref[0] === "#") unknown?.(clip(m, 12));
      else
        for (let len = Math.min(ref.length, LEGACY_LONGEST); len >= 2; len--)
          if (LEGACY.has(ref.slice(0, len))) {
            unknown?.(`&${ref.slice(0, len)}`);
            break;
          }
      return m;
    }
    const e = ref.slice(0, -1);
    if (e[0] === "#") {
      const code =
        e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (code >= 0xd800 && code <= 0xdfff) return "\ufffd"; // never half a character
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    const c = ENTITIES.get(e);
    if (c === undefined) unknown?.(m);
    return c ?? m;
  });
}

const NAME = /[A-Za-z_:][-A-Za-z0-9_:.]*/y;

function tokenize(src: string, note: (code: string, message: string) => void): Token[] {
  const out: Token[] = [];
  const unknown = new Set<string>();
  const decode = (s: string) => decodeRefs(s, (name) => unknown.size < 8 && unknown.add(name));
  /** Tags missing their ">", as written: one note names a few. */
  const unended = new Set<string>();
  let i = 0;
  const n = src.length;
  // The next "<" from a point, searched as the reading moves on, so a close tag's check stays linear.
  let ltAt = -1;
  const nextLt = (from: number) => {
    if (ltAt < from) {
      ltAt = src.indexOf("<", from);
      if (ltAt < 0) ltAt = n;
    }
    return ltAt < n ? ltAt : -1;
  };
  // The next ">" from a point: searched once for every "<" before it, so a run of "</a" with no ">" stays linear.
  let gt = -1;
  const nextGt = (from: number) => {
    if (gt < from) {
      gt = src.indexOf(">", from);
      if (gt < 0) gt = n;
    }
    return gt < n ? gt : -1;
  };
  while (i < n) {
    const lt = src.indexOf("<", i);
    if (lt < 0) {
      out.push({ kind: "text", text: decode(src.slice(i)) });
      break;
    }
    if (lt > i) out.push({ kind: "text", text: decode(src.slice(i, lt)) });
    i = lt;
    if (src.startsWith("<!--", i)) {
      const end = src.indexOf("-->", i + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (src.startsWith("<![CDATA[", i)) {
      const end = src.indexOf("]]>", i + 9);
      out.push({ kind: "text", text: src.slice(i + 9, end < 0 ? n : end) });
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (src[i + 1] === "?" || src[i + 1] === "!") {
      const end = nextGt(i + 2);
      i = end < 0 ? n : end + 1;
      continue;
    }
    if (src[i + 1] === "/") {
      NAME.lastIndex = i + 2;
      const m = NAME.exec(src);
      const end = m ? nextGt(i + 2) : -1;
      if (!m || end < 0) {
        out.push({ kind: "text", text: "<" });
        i += 1;
        continue;
      }
      out.push({ kind: "close", name: m[0] });
      // Missing its ">": it ends where the next tag starts, which is read as a tag.
      const next = nextLt(i + 2);
      if (next >= 0 && next < end) {
        if (unended.size < 4) unended.add(`</${m[0]}>`);
        i = next;
        continue;
      }
      i = end + 1;
      continue;
    }
    NAME.lastIndex = i + 1;
    const m = NAME.exec(src);
    if (!m) {
      out.push({ kind: "text", text: "<" });
      i += 1;
      continue;
    }
    // Attributes, up to the tag's closing ">" (quotes may hold ">").
    let j = i + 1 + m[0].length;
    const attrs: [string, string][] = [];
    let selfClose = false;
    let closed = false;
    while (j < n) {
      while (j < n && /\s/.test(src[j])) j++;
      if (src[j] === ">") {
        closed = true;
        j++;
        break;
      }
      if (src[j] === "/" && src[j + 1] === ">") {
        selfClose = true;
        closed = true;
        j += 2;
        break;
      }
      // A tag missing its ">": the next "<" starts the next tag, not an attribute name.
      if (src[j] === "<") {
        if (unended.size < 4) unended.add(`<${m[0]}>`);
        closed = true;
        break;
      }
      const a = /[^\s=/>"'<]+/y;
      a.lastIndex = j;
      const am = a.exec(src);
      if (!am) {
        j++; // a stray quote or "/": skip it
        continue;
      }
      j += am[0].length;
      while (j < n && /\s/.test(src[j])) j++;
      let value = "";
      if (src[j] === "=") {
        j++;
        while (j < n && /\s/.test(src[j])) j++;
        const q = src[j];
        if (q === '"' || q === "'") {
          const end = src.indexOf(q, j + 1);
          value = src.slice(j + 1, end < 0 ? n : end);
          j = end < 0 ? n : end + 1;
        } else {
          const u = /[^\s><]+/y;
          u.lastIndex = j;
          const um = u.exec(src);
          value = um ? um[0].replace(/\/$/, "") : "";
          j += um ? um[0].length : 0;
          if (um && um[0].endsWith("/") && src[j] === ">") {
            selfClose = true;
            closed = true;
            j++;
            break;
          }
        }
      }
      attrs.push([am[0], decode(value)]);
    }
    if (!closed)
      note("drawing-markup", `<${m[0]}> is never closed with ">": the markup after it is dropped.`);
    out.push({ kind: "open", name: m[0], attrs, selfClose });
    i = j;
  }
  if (unended.size)
    note(
      "drawing-markup",
      `Missing its ">": ${[...unended].join(", ")}. A tag ends with ">" ("/>" for a shape); a "<" in text is written &lt;.`,
    );
  if (unknown.size)
    note(
      "drawing-markup",
      `${[...unknown].slice(0, 4).join(", ")} drawn as written: write the character itself (→, —, …), or a reference like &#8594;.`,
    );
  return out;
}

// ── Tokens → allowlisted tree ─────────────────────────────────────────────────

const KEEP = new Set<string>([
  "g",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "path",
  "text",
  "tspan",
  "title",
]);
/** Wrappers that mean nothing here: their children are kept. */
const UNWRAP = new Set(["a", "switch"]);
/** Dropped without a word: what Claude's own SVG habits put in (arrow markers, descriptions). */
const QUIET = new Set(["defs", "marker", "desc", "metadata"]);
const SHAPES = new Set([
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "path",
  "text",
]);
const LINES = new Set(["line", "polyline", "path"]);
/** What the root <svg> says about itself, not about its children. */
const ROOT_ONLY = new Set([
  "viewbox",
  "width",
  "height",
  "x",
  "y",
  "id",
  "transform",
  "version",
  "baseprofile",
  "preserveaspectratio",
]);
/** Elements that hold no drawn children: one left open (a missing "/") is closed before what follows. */
const LEAVES = new Set(["rect", "circle", "ellipse", "line", "polyline", "polygon", "path"]);
/**
 * Dropped elements that may hold shapes (definitions, a nested picture). Any other dropped element
 * (desc, style, a stray "<y" in a label) holds words only: one left open ends before the next shape.
 */
const HOLDERS = new Set([
  "defs",
  "marker",
  "mask",
  "clippath",
  "pattern",
  "symbol",
  "foreignobject",
  "lineargradient",
  "radialgradient",
  "filter",
  "textpath",
  "svg",
]);
/** Whether an element sets a look itself: as an attribute (a colour that is dropped too) or in its style. */
function ownLook(raw: [string, string][], prop: string): boolean {
  const inStyle = new RegExp(`(?:^|;)[ \\t\\r\\n]*${prop}[ \\t\\r\\n]*:`, "i");
  return raw.some(
    ([a, v]) => a.toLowerCase() === prop || (a.toLowerCase() === "style" && inStyle.test(v)),
  );
}
/** Looks a <g> or the <svg> hands down to the shapes inside that set none of their own. */
interface HandedDown {
  fill?: string;
  stroke?: string;
  strokeWidth?: string;
  rx?: string;
  ry?: string;
}
const handDown = (el: DrawingElement, up: HandedDown): HandedDown => ({
  fill: el.style.fill ?? up.fill,
  stroke: el.style.stroke ?? up.stroke,
  strokeWidth: el.style.strokeWidth ?? up.strokeWidth,
  rx: el.attrs.rx ?? up.rx,
  ry: el.attrs.ry ?? up.ry,
});

// Values are read by scanners with no nested quantifiers, so every check is linear in its input
// (`check`, the server's history and the page all read agent markup). Separators are ASCII
// whitespace and commas only: a browser rejects a no-break space where a number list wants one.
const NUMBER_SRC = String.raw`[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?`;
const NUM = new RegExp(`^${NUMBER_SRC}(?:px)?$`);
const NUMBER_AT = new RegExp(NUMBER_SRC, "y");
const TEXT_UNIT_AT = /(?:em|ex|px)/y;
/** A value this long is not geometry (a path's `d` and a polygon's `points` may be longer). */
const MAX_VALUE = 1000;
/** Past this a number is no drawing's geometry; near a float's limit Chrome stalls on it or rejects it. */
const MAX_MAGNITUDE = 1e6;
const MAX_PATH = 50_000;
const isSpace = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r";
/** Numbers a path command takes at a time. */
const ARITY: Record<string, number> = {
  m: 2,
  l: 2,
  t: 2,
  h: 1,
  v: 1,
  c: 6,
  s: 4,
  q: 4,
  a: 7,
  z: 0,
};
/** How many numbers each transform function takes. */
const TRANSFORM_ARITY: Record<string, number[]> = {
  matrix: [6],
  translate: [1, 2],
  scale: [1, 2],
  rotate: [1, 3],
  skewX: [1],
  skewY: [1],
};

/**
 * The value of a number as written, when a browser draws it: within MAX_MAGNITUDE, and written so
 * Chrome's 32-bit reader takes it (it rejects an exponent past 38 and a long run of integer digits,
 * whatever the value).
 */
function saneNumber(s: string): number | undefined {
  const n = Number(s);
  if (!Number.isFinite(n) || Math.abs(n) > MAX_MAGNITUDE) return undefined;
  let k = s[0] === "-" || s[0] === "+" ? 1 : 0;
  const from = k;
  while (s[k] >= "0" && s[k] <= "9") k++;
  if (k - from > 15) return undefined;
  const e = s.search(/[eE]/);
  if (e >= 0 && Math.abs(Number(s.slice(e + 1))) > 38) return undefined;
  return n;
}

/** A number the browser draws at `i` in `v`, and where it ends; undefined when there is none. */
function numberAt(v: string, i: number): { n: number; end: number } | undefined {
  NUMBER_AT.lastIndex = i;
  const m = NUMBER_AT.exec(v);
  if (!m) return undefined;
  const n = saneNumber(m[0]);
  return n === undefined ? undefined : { n, end: i + m[0].length };
}

/**
 * Numbers separated by spaces or one comma, each with a unit when `units` allows one; undefined
 * when anything else is in it, numbers run together ("1-2") or a comma has nothing after it.
 */
function numberList(v: string, units?: RegExp): number[] | undefined {
  const out: number[] = [];
  const n = v.length;
  let i = 0;
  while (isSpace(v[i])) i++;
  while (i < n) {
    const at = numberAt(v, i);
    if (!at) return undefined;
    i = at.end;
    if (units) {
      units.lastIndex = i;
      const u = units.exec(v);
      if (u) i += u[0].length;
    }
    out.push(at.n);
    const end = i;
    while (isSpace(v[i])) i++;
    if (v[i] === ",") {
      i++;
      while (isSpace(v[i])) i++;
      if (i >= n) return undefined;
    } else if (i === end && i < n) return undefined;
  }
  return out;
}

/**
 * Path data the browser draws without an error: starts with a move, every command gets whole
 * sets of numbers (an arc's two flags are each 0 or 1), and nothing else is in it.
 */
function validPath(d: string): boolean {
  const n = d.length;
  let i = 0;
  const space = () => {
    while (isSpace(d[i])) i++;
  };
  /** Spaces, or one comma with spaces around it; true when there was a comma. */
  const sep = () => {
    space();
    if (d[i] !== ",") return false;
    i++;
    space();
    return true;
  };
  const args = (cmd: string): boolean => {
    for (let a = 0; a < ARITY[cmd]; a++) {
      if (a > 0) sep();
      if (cmd === "a" && (a === 3 || a === 4)) {
        if (d[i] !== "0" && d[i] !== "1") return false;
        i++;
        continue;
      }
      const at = numberAt(d, i);
      if (!at) return false;
      i = at.end;
    }
    return true;
  };
  space();
  if (d[i] !== "M" && d[i] !== "m") return false;
  while (i < n) {
    const cmd = d[i].toLowerCase();
    if (!Object.hasOwn(ARITY, cmd)) return false;
    i++;
    space();
    if (cmd === "z") continue;
    // One set of numbers, then more sets until the next command.
    for (;;) {
      if (!args(cmd)) return false;
      const comma = sep();
      if (i >= n || Object.hasOwn(ARITY, d[i].toLowerCase())) {
        if (comma) return false;
        break;
      }
    }
  }
  return true;
}

/** One or more transform functions, each with as many numbers as it takes. */
function validTransform(v: string): boolean {
  const item =
    /[ \t\r\n]*(matrix|translate|scale|rotate|skewX|skewY)[ \t\r\n]*\(([^()]*)\)[ \t\r\n]*(,?)/y;
  let i = 0;
  let comma = false;
  while (i < v.length) {
    item.lastIndex = i;
    const m = item.exec(v);
    if (!m) return false;
    const nums = numberList(m[2]);
    if (!nums || !TRANSFORM_ARITY[m[1]].includes(nums.length)) return false;
    comma = m[3] === ",";
    i = item.lastIndex;
    while (isSpace(v[i])) i++;
  }
  return i > 0 && !comma;
}

const isNum = (v: string) =>
  NUM.test(v) && saneNumber(v.endsWith("px") ? v.slice(0, -2) : v) !== undefined;
const isSize = (v: string) => isNum(v) && parseFloat(v) >= 0;
/** Text takes a list of positions (one per character, in px or em); every other element one number. */
const isPosition = (v: string, tag: DrawingTag) =>
  tag === "text" || tag === "tspan" ? (numberList(v, TEXT_UNIT_AT)?.length ?? 0) > 0 : isNum(v);

/** Geometry attributes and what a valid value looks like on a given element. */
const GEOMETRY: Record<string, (v: string, tag: DrawingTag) => boolean> = {
  x: isPosition,
  y: isPosition,
  dx: isPosition,
  dy: isPosition,
  x1: isNum,
  y1: isNum,
  x2: isNum,
  y2: isNum,
  cx: isNum,
  cy: isNum,
  r: isSize,
  rx: isSize,
  ry: isSize,
  width: isSize,
  height: isSize,
  d: validPath,
  points: (v) => {
    const n = numberList(v);
    return !!n && n.length >= 4 && n.length % 2 === 0;
  },
  transform: validTransform,
};

const ENUMS: Record<string, [string, RegExp]> = {
  "text-anchor": ["textAnchor", /^(start|middle|end)$/],
  "dominant-baseline": [
    "dominantBaseline",
    /^(auto|middle|central|hanging|alphabetic|text-before-edge|text-after-edge|text-top|text-bottom|mathematical|ideographic)$/,
  ],
  "font-weight": ["fontWeight", /^(normal|bold|[1-9]00)$/],
  "stroke-linecap": ["strokeLinecap", /^(butt|round|square)$/],
  "stroke-linejoin": ["strokeLinejoin", /^(miter|round|bevel)$/],
  "fill-rule": ["fillRule", /^(nonzero|evenodd)$/],
  visibility: ["visibility", /^(visible|hidden|collapse)$/],
};
const AMOUNTS: Record<string, [string, number, number]> = {
  opacity: ["opacity", 0, 1],
  "fill-opacity": ["fillOpacity", 0, 1],
  "stroke-opacity": ["strokeOpacity", 0, 1],
  "stroke-width": ["strokeWidth", 0, 24],
  "font-size": ["fontSize", 8, 48],
};

function clip(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  // Never half an emoji: a part name travels as UTF-8, where a lone surrogate becomes U+FFFD.
  const high = t.charCodeAt(max - 2);
  const end = high >= 0xd800 && high <= 0xdbff ? max - 2 : max - 1;
  return `${t.slice(0, end)}…`;
}

function numberOf(v: string | undefined): number | undefined {
  const t = v?.trim();
  if (t === undefined || t.length > MAX_VALUE || !isNum(t)) return undefined;
  return parseFloat(t);
}

interface Reading {
  notes: Map<string, DrawingNote>;
  elements: number;
  ids: Map<string, number>;
  parts: string[];
  partSet: Set<string>;
  /** The last place given to a repeated label ("blank #3"), so naming the next one is quick. */
  repeats: Map<string, number>;
  /** Loose text by the name it holds, with the words it is named by, so an id that reads the same can take the name. */
  loose: Map<string, { el: DrawingElement; base: string }>;
  arrowRamps: Set<DrawingRamp | "">;
  shapes: number;
  dropped: Map<string, number>;
  colours: Set<string>;
  unknownClasses: Set<string>;
  attrsDropped: Set<string>;
  truncated: boolean;
}

/** Read one element's attributes into geometry, style, classes, id and arrows. */
function readAttrs(
  tag: DrawingTag,
  raw: [string, string][],
  inherited: DrawingRamp | "",
  r: Reading,
): { el: DrawingElement; ramp: DrawingRamp | ""; id?: string } {
  const el: DrawingElement = { tag, attrs: {}, style: {}, classes: [], children: [] };
  let ramp = inherited;
  let id: string | undefined;
  let markerStart = false;
  let markerEnd = false;
  for (const [nameRaw, value] of raw) {
    const name = nameRaw.toLowerCase();
    const v = value.trim();
    if (name === "id") {
      if (v) id = v;
      continue;
    }
    if (name === "class") {
      for (const c of v.split(/\s+/).filter(Boolean)) {
        if (DRAWING_CLASSES.has(c)) {
          if (!el.classes.includes(c)) el.classes.push(c);
          if (c.startsWith("c-")) ramp = c.slice(2) as DrawingRamp;
        } else r.unknownClasses.add(c);
      }
      continue;
    }
    if (v.length > (name === "d" || name === "points" ? MAX_PATH : MAX_VALUE)) {
      r.attrsDropped.add(`${name}="${clip(v, 24)}"`);
      continue;
    }
    if (Object.hasOwn(GEOMETRY, name)) {
      if (tag !== "title" && GEOMETRY[name](v, tag)) el.attrs[name] = v;
      else if (tag !== "title") r.attrsDropped.add(`${name}="${clip(v, 24)}"`);
      continue;
    }
    if (Object.hasOwn(ENUMS, name)) {
      const [prop, ok] = ENUMS[name];
      // Chrome draws text-top and text-bottom on the alphabetic baseline: give it the edges it knows.
      if (ok.test(v))
        el.style[prop] =
          v === "text-top" ? "text-before-edge" : v === "text-bottom" ? "text-after-edge" : v;
      else r.attrsDropped.add(`${name}="${clip(v, 24)}"`);
      continue;
    }
    if (Object.hasOwn(AMOUNTS, name)) {
      const [prop, lo, hi] = AMOUNTS[name];
      const n = numberOf(v);
      if (n === undefined) r.attrsDropped.add(`${name}="${clip(v, 24)}"`);
      else {
        const v2 = Math.min(hi, Math.max(lo, n));
        el.style[prop] = prop === "fontSize" ? `${v2}px` : String(v2);
      }
      continue;
    }
    if (name === "stroke-dasharray") {
      const dashes = v === "none" ? [] : numberList(v);
      if (dashes && (v === "none" || dashes.length) && dashes.every((d) => d >= 0))
        el.style.strokeDasharray = v;
      else r.attrsDropped.add(`${name}="${clip(v, 24)}"`);
      continue;
    }
    if (name === "fill" || name === "stroke") {
      // Colour comes from the kit, so both themes stay right. "none" is a shape choice, not a colour.
      if (v === "none" || v === "transparent") el.style[name] = "none";
      else if (v) r.colours.add(`${name}="${clip(v, 24)}"`);
      continue;
    }
    if (name === "marker-end" || name === "marker-start") {
      if (v && v !== "none") {
        if (name === "marker-end") markerEnd = true;
        else markerStart = true;
      }
      continue;
    }
    if (name === "style") {
      r.attrsDropped.add('style="…"');
      continue;
    }
    if (name.startsWith("on")) {
      r.attrsDropped.add(`${name}="…"`);
      continue;
    }
    if (
      name === "href" ||
      name === "xlink:href" ||
      name === "clip-path" ||
      name === "filter" ||
      name === "mask"
    ) {
      r.attrsDropped.add(`${name}="${clip(v, 24)}"`);
      continue;
    }
    // Anything else (xmlns, role, aria-*, font-family, ...) is dropped without a word.
  }
  if (tag === "rect" && el.attrs.rx === undefined && el.attrs.ry === undefined) el.attrs.rx = "4";
  // What no one sees takes no click: nothing at opacity or fill-opacity 0, no text with no fill. The
  // pointer passes to what is drawn under it (pointer-events is inherited, so a group's reaches its
  // text); a text that is seen again inside one takes it back.
  const text = tag === "text" || tag === "tspan";
  if (
    el.style.opacity === "0" ||
    el.style.fillOpacity === "0" ||
    (text && el.style.fill === "none")
  )
    el.style.pointerEvents = "none";
  else if (text && el.style.fillOpacity !== undefined) el.style.pointerEvents = "visiblePainted";
  if (LINES.has(tag) && el.style.stroke !== "none" && el.style.strokeOpacity !== "0") {
    const end = markerEnd || el.classes.includes("arr");
    if (markerEnd && !el.classes.includes("arr")) el.classes.push("arr");
    if (end || markerStart) {
      el.arrow = { start: markerStart, end, ramp };
      r.arrowRamps.add(ramp);
    }
  }
  return { el, ramp, id };
}

/**
 * A part name the review layer can quote and select: one line, no backslash, not too long. Loose
 * text (`words`) is named by its words, so a repeat gets its place ("blank #2") and each stays a
 * target of its own; a repeated id is one target, and `check` says so.
 */
function addPart(name: string, r: Reading, loose?: DrawingElement): string {
  const base = clip(name.replace(/[\\\u0000-\u001f\u007f]/g, " "), MAX_PART) || "part";
  /** The next free place for words that repeat. */
  const placed = (words: string) => {
    let k = r.repeats.get(words) ?? 1;
    do k++;
    while (r.partSet.has(`${words} #${k}`));
    r.repeats.set(words, k);
    return `${words} #${k}`;
  };
  let part = base;
  if (loose) {
    if (r.partSet.has(part)) part = placed(base);
    r.loose.set(part, { el: loose, base });
  } else {
    // An id that reads the same as loose words takes the name: the words move to their next place.
    const held = r.loose.get(part);
    if (held) {
      const moved = placed(held.base);
      held.el.part = moved;
      r.loose.delete(part);
      r.loose.set(moved, held);
      r.partSet.delete(part);
      r.partSet.add(moved);
      r.parts[r.parts.indexOf(part)] = moved;
    }
  }
  if (!r.partSet.has(part)) {
    r.partSet.add(part);
    r.parts.push(part);
  }
  return part;
}

/**
 * A tspan placed at an x of its own (a new line, as `x` with `dy` makes one): a word apart from
 * what comes before it. One moved only by dx or dy (a subscript, a nudge) stays in its word.
 */
export function startsLine(el: DrawingElement): boolean {
  return el.tag === "tspan" && Object.hasOwn(el.attrs, "x");
}

function textOf(el: DrawingElement): string {
  return el.children
    .map((c, i) =>
      typeof c === "string"
        ? c
        : c.tag === "title"
          ? ""
          : (i > 0 && startsLine(c) ? " " : "") + textOf(c),
    )
    .join("");
}

/** Inter's advance for printable ASCII (space to ~), in hundredths of an em, at weight 400. */
const ADVANCE = [
  28, 29, 47, 63, 64, 98, 64, 30, 36, 36, 50, 66, 29, 46, 29, 36, 63, 41, 61, 62, 65, 59, 62, 57,
  62, 62, 29, 30, 66, 66, 66, 51, 97, 69, 65, 73, 72, 60, 59, 75, 74, 27, 57, 67, 57, 90, 75, 76,
  64, 76, 64, 64, 65, 74, 69, 99, 68, 68, 63, 36, 36, 36, 47, 46, 32, 56, 61, 57, 61, 58, 37, 61,
  59, 24, 24, 55, 24, 88, 59, 60, 61, 61, 38, 53, 33, 59, 56, 82, 55, 56, 55, 43, 33, 43, 66,
];

/** Inter's advance for U+00A0 to U+00FF, in hundredths of an em. */
const LATIN1 = [
  28, 29, 57, 61, 72, 55, 27, 57, 59, 91, 45, 58, 66, 0, 67, 48, 46, 66, 44, 45, 32, 59, 60, 29, 27,
  30, 48, 58, 80, 85, 88, 51, 69, 69, 69, 69, 69, 69, 99, 73, 60, 60, 60, 60, 27, 27, 27, 27, 73,
  75, 76, 76, 76, 76, 76, 66, 76, 74, 74, 74, 74, 68, 64, 62, 56, 56, 56, 56, 56, 56, 92, 57, 58,
  58, 58, 58, 24, 24, 24, 24, 58, 59, 60, 60, 60, 60, 60, 66, 60, 59, 59, 59, 59, 56, 61, 56,
];
/** Inter's advance for U+2000 to U+206F (spaces, dashes, quotes, bullets, the ellipsis), in hundredths of an em. */
const PUNCTUATION = [
  50, 100, 50, 100, 33, 25, 17, 63, 29, 18, 6, 0, 0, 0, 0, 0, 40, 40, 54, 50, 100, 100, 46, 42, 26,
  26, 24, 23, 44, 44, 42, 38, 38, 38, 56, 35, 33, 47, 86, 19, 28, 28, 0, 0, 0, 0, 0, 14, 121, 132,
  22, 44, 51, 22, 42, 42, 31, 38, 38, 100, 48, 45, 42, 96, 96, 33, 94, 33, 19, 33, 33, 85, 67, 67,
  49, 45, 45, 45, 50, 28, 96, 50, 50, 54, 96, 50, 50, 56, 62, 64, 27, 88, 64, 27, 22, 22, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
];

/**
 * Devanagari's advance for U+0900 to U+097F as the system font draws it, in hundredths of an em: a
 * letter alone, a sign as it adds to the letter before it (a spacing vowel sign takes room, the rest
 * none).
 */
const DEVANAGARI = [
  0, 0, 0, 26, 82, 82, 108, 57, 57, 70, 95, 91, 75, 57, 57, 57, 57, 108, 108, 108, 108, 86, 85, 62,
  64, 84, 68, 79, 75, 77, 79, 59, 68, 72, 64, 74, 61, 64, 62, 63, 61, 61, 60, 89, 62, 72, 67, 62,
  49, 49, 71, 88, 88, 59, 78, 61, 72, 60, 0, 26, 0, 59, 26, 26, 26, 0, 0, 0, 0, 0, 0, 0, 0, 26, 26,
  26, 26, 0, 27, 26, 107, 0, 0, 0, 0, 0, 0, 0, 86, 85, 62, 75, 72, 64, 89, 63, 91, 75, 0, 0, 43, 63,
  52, 46, 55, 52, 59, 61, 61, 66, 58, 57, 45, 25, 82, 82, 108, 108, 82, 82, 62, 75, 62, 62, 75, 54,
  72, 60,
];
/** A Devanagari consonant: after a virama it joins the one before it. */
const isConsonant = (c: number) => (c >= 0x915 && c <= 0x939) || (c >= 0x958 && c <= 0x95f);
/**
 * What the second consonant of a conjunct drawn as one glyph adds (hundredths of an em, against the
 * first alone): क्ष, ज्ञ, श्च, ष्ट, द्व, त्त, ह्म, द्ध. Any other adds its own width less 0.32em, and ra none.
 */
const CONJUNCT = new Map(
  "915:937:-14 91c:91e:-11 936:91a:-12 937:91f:-2 926:935:0 924:924:8 939:92e:19 926:927:23"
    .split(" ")
    .map((e) => {
      const [a, b, w] = e.split(":");
      return [`${parseInt(a, 16)}:${parseInt(b, 16)}`, Number(w) / 100] as const;
    }),
);
/** Ra takes u and uu beside it, not under it: what they add after ra, in em. */
const RA_VOWEL = new Map([
  [0x941, 0.19],
  [0x942, 0.49],
]);
/** Arabic letters as drawn joined: inside a word, and at its end (wider), in hundredths of an em. */
const ARABIC = new Map<number, [number, number]>();
"621:41:41 622:24:25 623:24:25 624:49:50 625:24:25 626:33:83 627:24:25 628:33:92 629:49:50 62a:33:92 62b:33:92 62c:58:58 62d:58:58 62e:58:58 62f:49:50 630:49:50 631:41:41 632:41:41 633:83:117 634:83:117 635:100:133 636:100:133 637:83:83 638:83:83 639:58:58 63a:58:58 640:17:17 641:49:100 642:49:75 643:49:83 644:33:66 645:58:58 646:33:66 647:49:50 648:49:50 649:33:83 64a:33:83"
  .split(" ")
  .forEach((entry) => {
    const [hex, inside, end] = entry.split(":");
    ARABIC.set(parseInt(hex, 16), [Number(inside), Number(end)]);
  });

const PICTOGRAPH = /\p{Extended_Pictographic}/u;
const EMOJI_PRESENTATION = /\p{Emoji_Presentation}/u;
/** Drawn on the character before it (a spacing mark of a script with no table takes some room). */
const NONSPACING = /[\p{Mn}\p{Me}]/u;
const SPACING_MARK = /\p{Mc}/u;
/** Never drawn: tag characters (in a subdivision flag), variation selectors, joiners. */
const IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;
/** An emoji's advance in em, as the widest emoji font draws it (Segoe UI Emoji). */
const EMOJI = 1.37;
/** Box drawing as the page draws it: light and double lines and plain blocks are 0.71em (the rest, heavy, rounded and dashed, an em). */
const BOX = new Set([
  0x2500,
  0x2502,
  0x250c,
  0x2510,
  0x2514,
  0x2518,
  0x251c,
  0x2524,
  0x252c,
  0x2534,
  0x253c,
  ...Array.from({ length: 0x256c - 0x2550 + 1 }, (_, i) => 0x2550 + i),
  0x2580,
  0x2584,
  0x2588,
  0x258c,
  0x2590,
  0x2591,
  0x2592,
  0x2593,
]);
/** Symbols as wide as their block's others are not, in em (measured): circled operators, small shapes, suits, pencils, circled numbers. */
const SYMBOL = new Map<number, number>([
  ...Array.from({ length: 13 }, (_, i) => [0x2295 + i, 1] as [number, number]),
  [0x21e7, 0.59],
  [0x2303, 0.55],
  [0x23ce, 0.78],
  [0x2581, 0.66],
  [0x2318, 1.1],
  [0x2326, 1.22],
  [0x232b, 1.28],
  [0x2502, 0.63],
  [0x2593, 0.73],
  [0x25a1, 0.6],
  [0x25aa, 0.35],
  [0x25ab, 0.35],
  [0x25ca, 0.58],
  [0x25cf, 0.6],
  [0x25ef, 1.09],
  [0x2660, 0.68],
  [0x2663, 0.68],
  [0x2665, 0.68],
  [0x2666, 0.68],
  [0x270e, 1],
  [0x270f, 1],
  [0x2710, 1],
  ...Array.from({ length: 10 }, (_, i) => [0x2776 + i, 1.33] as [number, number]),
]);

/**
 * A character's rough advance in em: Inter's for Latin-1 and punctuation, an emoji's for a pictograph
 * drawn as one (the rest of its sequence adds nothing), a symbol's for one drawn as text, a full em for
 * wide scripts (CJK, fullwidth). Arabic and Devanagari are measured too; how their letters join is
 * followed where the text is read.
 */
function advance(c: number): number {
  if (c >= 32 && c < 127) return ADVANCE[c - 32] / 100;
  if (c >= 0xa0 && c <= 0xff) return LATIN1[c - 0xa0] / 100;
  if (c >= 0x2000 && c <= 0x206f) return PUNCTUATION[c - 0x2000] / 100;
  if (c >= 0x900 && c <= 0x97f) return DEVANAGARI[c - 0x900] / 100;
  const ch = String.fromCodePoint(c);
  if (
    NONSPACING.test(ch) ||
    IGNORABLE.test(ch) ||
    c === 0x20e3 || // a keycap
    (c >= 0x1f3fb && c <= 0x1f3ff) // skin tones
  )
    return 0;
  if (SPACING_MARK.test(ch)) return 0.26;
  if (c >= 0x1f1e6 && c <= 0x1f1ff) return 0.6; // half a flag (two letters on Windows, one emoji elsewhere)
  if (EMOJI_PRESENTATION.test(ch)) return EMOJI;
  // Symbols from the system font: arrows, then a pictograph drawn as text (♥ ✔), unless U+FE0F follows.
  const odd = SYMBOL.get(c);
  if (odd !== undefined) return odd;
  if (c >= 0x2190 && c <= 0x21ff) return 0.86;
  if (PICTOGRAPH.test(ch)) return 0.95;
  if (c >= 0x2200 && c <= 0x22ff) return 0.7; // maths (∀ ⊂ ≤)
  if (c >= 0x2300 && c <= 0x23ff) return 0.9; // technical (⌘ ⌫ ⏎)
  if (c >= 0x2500 && c <= 0x259f) return BOX.has(c) ? 0.71 : c >= 0x2596 ? 0.94 : 1; // box drawing, blocks
  if (c >= 0x25a0 && c <= 0x25ff) return 0.86; // shapes (■ ▲ ○)
  if (c >= 0x2600 && c <= 0x26ff) return 0.83; // symbols (★ ☐)
  if (c >= 0x2794 && c <= 0x27bf) return 1; // dingbat arrows (➜ ➔)
  if (c >= 0x2700 && c <= 0x27bf) return 0.82; // dingbats (✓ ✗ ✦)
  if (c >= 0x27f0 && c <= 0x27ff) return 1.18; // long arrows (⟶)
  if (c >= 0x2b00 && c <= 0x2bff) return 0.85; // more arrows and shapes
  if (
    (c >= 0x1100 && c <= 0x115f) ||
    (c >= 0x2e80 && c <= 0xa4cf) ||
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe4f) ||
    (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) ||
    c >= 0x20000
  )
    return 1;
  if (c >= 0x590 && c <= 0x5ff) return 0.58; // Hebrew
  if (c >= 0x600 && c <= 0x6ff) return 0.5; // Arabic signs and letters past the table
  return 0.6;
}

/** Inter's width at a weight against 400 (the widest of a few measured lines). */
const weightFactor = (w: number) =>
  w <= 100
    ? 0.94
    : w <= 200
      ? 0.96
      : w <= 300
        ? 0.985
        : w < 500
          ? 1
          : w < 600
            ? 1.014
            : w < 700
              ? 1.027
              : w < 800
                ? 1.041
                : w < 900
                  ? 1.058
                  : 1.07;

/** What text inherits from the elements around it, as the page's styles set it. */
interface TextLook {
  size: number;
  weight: number;
  anchor: string;
  baseline: string;
}

/** As the page's styles resolve it: an element's own font-size, then its class (t and th size a text or group, ts anything; th is medium, t and ts regular), then its parent's. */
function lookOf(el: DrawingElement, up: TextLook): TextLook {
  const has = (c: string) => el.classes.includes(c);
  const w = el.style.fontWeight;
  return {
    size:
      parseFloat(el.style.fontSize ?? "") ||
      (el.tag !== "tspan" && (has("t") || has("th")) ? 14 : has("ts") ? 12 : up.size),
    weight: w
      ? w === "bold"
        ? 700
        : w === "normal"
          ? 400
          : Number(w)
      : has("th")
        ? 500
        : has("t") || has("ts")
          ? 400
          : up.weight,
    anchor: el.style.textAnchor ?? up.anchor,
    baseline: el.style.dominantBaseline ?? up.baseline,
  };
}

/** A length on text: a number, in px, em or ex; undefined for a list (one place per character). */
function textLength(v: string | undefined, size: number): number | undefined {
  if (v === undefined) return 0;
  const list = numberList(v.trim(), TEXT_UNIT_AT);
  if (!list || list.length !== 1) return undefined;
  const unit = /(em|ex)\s*$/.exec(v)?.[1];
  return list[0] * (unit === "em" ? size : unit === "ex" ? size / 2 : 1);
}

/** The offset a transform of translates only moves by; undefined for any other transform. */
function translateOf(v: string): { x: number; y: number } | undefined {
  const item = /[ \t\r\n]*(\w+)[ \t\r\n]*\(([^()]*)\)[ \t\r\n]*,?/y;
  let x = 0;
  let y = 0;
  let i = 0;
  while (i < v.length) {
    item.lastIndex = i;
    const m = item.exec(v);
    if (!m || m[1] !== "translate") return undefined;
    const nums = numberList(m[2]) ?? [];
    x += nums[0] ?? 0;
    y += nums[1] ?? 0;
    i = item.lastIndex;
  }
  return { x, y };
}

/** How far below y the alphabetic baseline sits, in em, for each dominant-baseline (Inter's metrics). */
const BASELINE_SHIFT: Record<string, number> = {
  middle: 0.27, // half the x-height
  central: 0.36, // half the em box
  mathematical: 0.5,
  hanging: 0.73,
  "text-before-edge": 1,
  "text-after-edge": -0.24,
  ideographic: -0.24,
};
/**
 * How far ink reaches below the baseline (0.24em), character by character: these glyphs (or the
 * letter a character is built on: ý, ğ, ĵ), a mark below (a cedilla, an ogonek, a comma), and anything
 * past Latin (Cyrillic р, Greek ρ, Arabic, CJK, emoji, ✗, ↕) but the punctuation, flat arrows and
 * shapes that sit on the line.
 */
const DESCENDS = /[gjpqy,;()[\]{}|_@$Q/\\þµ§¸¦ŋƒȷɡ¡¿ǥʒɲƴƥɳʝɟƷǮ]/;
const BELOW = /[\u0316-\u0333]/;
const ON_THE_LINE =
  /[\u2010-\u2019\u201b-\u201d\u201f-\u2027\u2030-\u205e\u20ac\u2122\u2190\u2192\u2194\u21d0\u21d2\u21d4\u25a0-\u25ff\u2605\u2606\u2713\u27f5-\u27f7]/;
/** How far ink reaches above the baseline, in em: most text ... */
const INK_TOP = 0.76;
/** ... brackets and slashes ... */
const RAISED = /[()[\]{}/\\]/;
const INK_RAISED = 0.79;
/** ... a dollar, a superscript, CJK, Hangul, an emoji ... */
const HIGH =
  /[$\u00b2\u00b3\u00b9\u2500-\u259f\u2e80-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff00-\uffef\u{1f1e6}-\u{1f1ff}]|\p{Extended_Pictographic}/u;
const INK_HIGH = 0.88;
/**
 * ... and a capital or an ascender with a mark above it (Ü, Å, Ё, Й, ĥ; not a Greek capital's
 * tonos, set beside it, nor a caron on d, l or t, drawn as an apostrophe), a letter with two marks
 * above (Vietnamese ấ), a bar, Indic or Thai, or a mark of another script.
 */
const ABOVE = /[\u0300-\u0315\u031a\u031b\u0340-\u0344]/;
const TALL_BASE = /[A-Zbdfhklt\u00c6\u00d8\u0399\u03a5\u0400-\u042f]/;
const TALL = /[|\u0904-\u0e7f\u2776-\u277f]/;
const MARK = /\p{M}/u;
const INK_TALL = 1;

/**
 * Text that runs past an edge of the viewBox, line by line (a tspan with its own x starts a line),
 * by Inter's widths and the size, weight, anchor and baseline the text inherits. A plain translate
 * is followed; text under any other transform, or placed character by character, is not judged.
 */
function overflowing(children: DrawingChild[], box: DrawingModel["viewBox"]): string[] {
  const out: string[] = [];
  const edge = {
    left: box.x - 2,
    right: box.x + box.w + 2,
    top: box.y - 2,
    bottom: box.y + box.h + 2,
  };
  interface Run {
    x: number;
    look: TextLook;
    words: string;
    width: number;
    /** The width of a space the run ends in, which the browser drops at the end of a line. */
    space: number;
    /** The ink's extent, from each piece's own baseline and size. */
    top: number;
    bottom: number;
    /** Whitespace collapses: the next space adds nothing (none starts a line). */
    gap: boolean;
    /** After a zero-width joiner: the next character is drawn into the emoji before it. */
    joined: boolean;
    /** The last character's advance (em) and size, and whether it is drawn as an emoji. */
    last: number;
    lastEm: number;
    emoji: boolean;
    /** After a Devanagari virama: the next consonant joins the one before it; and that one. */
    virama: boolean;
    consonant: number;
    /** What the last Arabic letter adds if the word ends there (its end form is wider). */
    tail: number;
    /**
     * In a run of blocks that began with ▁ (a sparkline): the blocks ▁'s font draws count at ▁'s
     * width; the plain blocks in BOX (▀ ▄ █ ▌ ▐ ░ ▒ ▓) come from the text's own fallback and keep theirs.
     */
    spark: boolean;
  }
  const judge = (run: Run) => {
    const words = run.words.trim();
    if (!words) return;
    const width = run.width + run.tail - run.space;
    const anchor = run.look.anchor;
    const left = anchor === "middle" ? run.x - width / 2 : anchor === "end" ? run.x - width : run.x;
    if (
      left < edge.left ||
      left + width > edge.right ||
      run.top < edge.top ||
      run.bottom > edge.bottom
    )
      out.push(clip(words, 40));
  };
  /** One text's lines, or false when it is placed in a way this does not follow. */
  const linesOf = (text: DrawingElement, look: TextLook, ox: number, oy: number): Run[] | false => {
    const runs: Run[] = [];
    let run: Run | undefined;
    let y = oy;
    const place = (el: DrawingElement, own: TextLook): boolean => {
      const x = textLength(el.attrs.x, own.size);
      const ax = textLength(el.attrs.dx, own.size);
      const ay = textLength(el.attrs.dy, own.size);
      const yAt = textLength(el.attrs.y, own.size);
      if (x === undefined || ax === undefined || ay === undefined || yAt === undefined)
        return false;
      if (el.attrs.y !== undefined) y = oy + yAt;
      y += ay;
      if (el.tag === "text" || el.attrs.x !== undefined) {
        run = {
          x: ox + x + ax,
          look: own,
          words: "",
          width: 0,
          space: 0,
          top: Infinity,
          bottom: -Infinity,
          gap: true,
          joined: false,
          last: 0,
          lastEm: 0,
          emoji: false,
          virama: false,
          consonant: 0,
          tail: 0,
          spark: false,
        };
        runs.push(run);
      } else if (run) run.width += ax;
      return true;
    };
    /** A piece of text into its line: runs of whitespace are one space, and none starts a line. */
    const add = (line: Run, piece: string, own: TextLook) => {
      const em = own.size * weightFactor(own.weight);
      // How high and low this piece's ink reaches, read character by character (decomposing one
      // character at a time keeps a long run of marks linear).
      let reach = 0;
      let low = false;
      let tallBase = false;
      let caronBase = false;
      let tonosBase = false;
      let above = 0;
      for (const ch of piece) {
        const c = ch.codePointAt(0) ?? 0;
        if (c === 32 || c === 9 || c === 10 || c === 13) {
          line.width += line.tail;
          line.tail = 0;
          line.virama = false;
          line.spark = false;
          if (line.gap) continue;
          line.gap = true;
          if (line.words.length < 80) line.words += " ";
          line.space = (ADVANCE[0] / 100) * em;
          line.width += line.space;
          continue;
        }
        const parts = ch.normalize("NFD");
        for (const d of parts) {
          if (ABOVE.test(d)) {
            above++;
            const beside = (d === "\u030c" && caronBase) || (d === "\u0301" && tonosBase);
            if ((tallBase && !beside) || above >= 2) reach = INK_TALL;
          } else if (BELOW.test(d)) low = true;
          else if (!MARK.test(d)) {
            tallBase = TALL_BASE.test(d);
            caronBase = d === "d" || d === "l" || d === "t";
            tonosBase = d === "\u0399" || d === "\u03a5"; // Ί Ύ: a tonos beside, not above
            above = 0;
            if (DESCENDS.test(d)) low = true;
          } else if (d >= "\u0370") reach = INK_TALL; // a mark of another script
        }
        // Past Latin (by the letter it is built on: ớ is an o), anything but what sits on the line.
        if ((parts.codePointAt(0) ?? c) > 0x36f && !ON_THE_LINE.test(ch)) low = true;
        reach = Math.max(
          reach,
          TALL.test(ch)
            ? INK_TALL
            : HIGH.test(ch)
              ? INK_HIGH
              : RAISED.test(ch)
                ? INK_RAISED
                : INK_TOP,
        );
        line.gap = false;
        // The note quotes 40 characters: the rest need not be kept.
        if (line.words.length < 80) line.words += ch;
        line.space = 0;
        if (c === 0xfe0f || c === 0x20e3) {
          // Emoji presentation, or a keycap: the character before it is drawn as an emoji.
          if (!line.emoji && line.last) line.width += (EMOJI - line.last) * line.lastEm;
          line.emoji = true;
          continue;
        }
        // The rest of an emoji sequence (after a zero-width joiner) is drawn as one.
        if (line.joined) {
          line.joined = false;
          continue;
        }
        if (c === 0x200d) {
          // Between emoji it joins them; after a virama it keeps the half form (no conjunct glyph).
          if (line.emoji) line.joined = true;
          else if (line.virama) line.consonant = 0;
          continue;
        }
        let a = advance(c);
        if (c >= 0x2580 && c <= 0x259f) {
          if (c === 0x2581) line.spark = true;
          else if (line.spark && !BOX.has(c)) a = 0.66;
        } else line.spark = false;
        // Devanagari: a consonant after a virama is half drawn, or one glyph with the one before
        // (ra none: it is a mark); ra takes u and uu beside it.
        if (c === 0x94d) {
          line.virama = true;
          continue;
        }
        const repha = line.virama && line.consonant === 0x930;
        if (line.virama && isConsonant(c))
          a = repha
            ? a - DEVANAGARI[0x30] / 100 // the ra before it is drawn over it
            : (CONJUNCT.get(`${line.consonant}:${c}`) ?? (c === 0x930 ? 0 : Math.max(0, a - 0.32)));
        else if (line.consonant === 0x930 && RA_VOWEL.has(c)) a = RA_VOWEL.get(c) ?? 0;
        // A ra after a virama is a mark under the one before: no u or uu goes beside it.
        line.consonant = isConsonant(c) && !(line.virama && c === 0x930) ? c : 0;
        line.virama = false;
        // Arabic: a letter as drawn inside its word; the word's last one is drawn wider.
        const form = ARABIC.get(c);
        if (form) {
          line.tail = ((form[1] - form[0]) / 100) * em;
          a = (form[0] / 100) * 1.03; // a little room: joined letters run a few percent wide
        } else if (a) {
          line.width += line.tail;
          line.tail = 0;
        }
        if (!a) continue; // a mark, drawn on the character before it
        line.last = a;
        line.lastEm = em;
        line.emoji = a >= EMOJI;
        line.width += a * em;
      }
      if (!reach) return; // only whitespace
      const base = y + (BASELINE_SHIFT[own.baseline] ?? 0) * own.size;
      line.top = Math.min(line.top, base - reach * own.size);
      line.bottom = Math.max(line.bottom, base + (low ? 0.24 * own.size : 0));
    };
    const walk = (el: DrawingElement, up: TextLook): boolean => {
      const own = lookOf(el, up);
      if (!place(el, own)) return false;
      for (const c of el.children) {
        if (typeof c !== "string") {
          if (c.tag === "tspan" && !walk(c, own)) return false;
          continue;
        }
        if (run) add(run, c, own);
      }
      return true;
    };
    return walk(text, look) && runs;
  };
  const visit = (list: DrawingChild[], look: TextLook, dx: number, dy: number) => {
    for (const c of list) {
      if (typeof c === "string") continue;
      let x = dx;
      let y = dy;
      if (c.attrs.transform !== undefined) {
        const t = translateOf(c.attrs.transform);
        if (!t) continue;
        x += t.x;
        y += t.y;
      }
      if (c.tag === "g") visit(c.children, lookOf(c, look), x, y);
      else if (c.tag === "text") {
        const runs = linesOf(c, look, x, y);
        if (runs) runs.forEach(judge);
      }
    }
  };
  visit(children, { size: 14, weight: 400, anchor: "start", baseline: "auto" }, 0, 0);
  return out;
}

/**
 * Read an agent's SVG markup. The root <svg> gives the viewBox; its children become an
 * allowlisted tree. Notes say what was dropped or will look wrong, in the words `check` prints.
 */
export function readDrawing(svg: unknown): DrawingModel {
  const notes = new Map<string, DrawingNote>();
  const note = (code: string, message: string) => {
    if (!notes.has(code + message)) notes.set(code + message, { code, message });
  };
  const empty = (message: string): DrawingModel => {
    note("drawing", message);
    return {
      viewBox: { x: 0, y: 0, w: DRAWING_WIDTH, h: 1 },
      label: "",
      heading: "",
      children: [],
      parts: [],
      arrowRamps: [],
      ok: false,
      notes: [...notes.values()],
    };
  };
  if (typeof svg !== "string" || !svg.trim()) {
    return empty("Drawing needs SVG markup: Drawing('<svg viewBox=\"0 0 680 240\">…</svg>').");
  }
  let src = svg;
  if (src.length > MAX_CHARS) {
    note(
      "drawing-size",
      `The markup is ${src.length} characters; only the first ${MAX_CHARS} are read. Split it into several Drawings.`,
    );
    src = src.slice(0, MAX_CHARS);
  }
  const tokens = tokenize(src, note);
  const r: Reading = {
    notes,
    elements: 0,
    ids: new Map(),
    parts: [],
    partSet: new Set(),
    repeats: new Map(),
    loose: new Map(),
    arrowRamps: new Set(),
    shapes: 0,
    dropped: new Map(),
    colours: new Set(),
    unknownClasses: new Set(),
    attrsDropped: new Set(),
    truncated: false,
  };

  // The root: the first <svg>. Markup with no <svg> is read as if wrapped in one.
  let rootAttrs: [string, string][] = [];
  let start = tokens.findIndex((t) => t.kind === "open" && t.name.toLowerCase() === "svg");
  if (start < 0) {
    note("drawing-markup", 'No <svg> root: wrap the drawing in <svg viewBox="0 0 680 H">…</svg>.');
    start = -1;
  } else rootAttrs = (tokens[start] as Extract<Token, { kind: "open" }>).attrs;

  interface Frame {
    el: DrawingElement | null; // null: the root, or an element being skipped or unwrapped
    name: string;
    ramp: DrawingRamp | "";
    inPart: boolean;
    /** Looks handed down to the shapes inside. */
    looks: HandedDown;
    /** Inside something at opacity 0: nothing in it is seen, whatever its own fill-opacity. */
    hidden?: boolean;
    /** The token it was opened at: "closed later" looks to the end of the group that holds it. */
    opened?: number;
    /**
     * An element being dropped with its contents. Nothing inside it is read or stacked: it counts the
     * tags opened inside it by name, so their close tags stay inside it and its own close tag ends it.
     * `words`: it holds words only, so a kept element ends it, unless the close tag named `ahead`
     * comes first. `holders` and `wrappers`: holders (defs) and wrappers (<a>) open inside it.
     * `kept`: kept elements it took in. `written`: its name as written, for notes.
     */
    skip?: {
      names: string[];
      open: Map<string, number>;
      dropped?: boolean;
      words?: boolean;
      ahead: string;
      written: string;
      holders: number;
      wrappers: string[];
      kept: number;
    };
    /** A wrapper like <a> whose children go to the element around it. */
    unwrap?: boolean;
    children: DrawingChild[];
  }
  const rootChildren: DrawingChild[] = [];
  // The root's own looks and kit classes reach its children, as a group's would.
  const rootLook = readAttrs(
    "g",
    rootAttrs.filter(([k]) => {
      const n = k.toLowerCase();
      return !ROOT_ONLY.has(n) && !n.startsWith("xmlns");
    }),
    "",
    r,
  );
  if (rootAttrs.some(([k]) => k.toLowerCase() === "transform"))
    note(
      "drawing-attribute",
      "A transform on the <svg> is dropped (a browser applies it to the box on the page): put it on a <g> inside.",
    );
  const rootLooks = handDown(rootLook.el, {});
  delete rootLook.el.attrs.rx;
  delete rootLook.el.attrs.ry;
  // At most MAX_DEPTH frames, the last of them perhaps a skipped element: a close tag's search is short.
  const stack: Frame[] = [
    {
      el: null,
      name: "svg",
      ramp: rootLook.ramp,
      inPart: false,
      looks: rootLooks,
      hidden: rootLook.el.style.opacity === "0",
      children: rootChildren,
    },
  ];
  const top = () => stack[stack.length - 1];
  /** The token being read. */
  let reading = -1;
  const skipFrom = (
    f: Frame,
    t: { name: string; selfClose: boolean },
    how: { dropped?: boolean; words?: boolean; ahead?: string } = {},
  ) => {
    const name = t.name.toLowerCase();
    if (!t.selfClose)
      stack.push({
        el: null,
        opened: reading,
        name,
        ramp: f.ramp,
        inPart: f.inPart,
        looks: f.looks,
        skip: {
          names: [],
          open: new Map(),
          dropped: how.dropped,
          words: how.words ?? (how.dropped && !HOLDERS.has(name)),
          ahead: how.ahead ?? name,
          written: t.name,
          holders: 0,
          wrappers: [],
          kept: 0,
        },
        children: [],
      });
  };
  /** The root's first <title>: the drawing's name. No title is drawn (its text would join a part's quote). */
  let rootTitle: DrawingElement | undefined;
  /** Dropped elements never closed that took kept elements with them, by name as written. */
  const swallowed = new Set<string>();
  const close = () => {
    const f = stack.pop();
    if (f?.skip?.dropped && f.skip.kept) swallowed.add(f.skip.written);
    if (!f || !f.el || f.unwrap) return;
    const el = f.el;
    // Loose text is a part by its words.
    if (el.tag === "text" && !el.part && !f.inPart) {
      const words = textOf(el);
      if (words.trim()) el.part = addPart(words, r, el);
    }
  };
  /** Where each name's open and close tags are, and the next group end after each token: built once. */
  let index:
    | { opens: Map<string, number[]>; closes: Map<string, number[]>; groupEnd: Int32Array }
    | undefined;
  const firstAfter = (list: number[] | undefined, k: number) => {
    if (!list) return -1;
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid] <= k) lo = mid + 1;
      else hi = mid;
    }
    return lo < list.length ? list[lo] : -1;
  };
  /**
   * Whether the element named is closed after token k, before another of its name opens or its group
   * ends: then what sits inside it was meant to, and it is not closed for the author.
   */
  const closedLater = (k: number, name: string, opened = k): boolean => {
    if (!index) {
      const opens = new Map<string, number[]>();
      const closes = new Map<string, number[]>();
      const groupEnd = new Int32Array(tokens.length + 1).fill(-1);
      tokens.forEach((t, i) => {
        if (t.kind === "text") return;
        const map = t.kind === "open" ? opens : closes;
        const n = t.name.toLowerCase();
        const list = map.get(n);
        if (list) list.push(i);
        else map.set(n, [i]);
      });
      // Each token's group as written (a <g> and its </g>), and where that group ends.
      const ends = new Map<number, number>();
      const within = new Int32Array(tokens.length + 1).fill(-1);
      const open: number[] = [];
      // The root's own close: nested <svg>s inside it close first; nothing after it is looked at.
      let root = -1;
      let svgs = 0;
      tokens.forEach((t, i) => {
        within[i] = open.length ? open[open.length - 1] : -1;
        if (t.kind === "text") return;
        const n = t.name.toLowerCase();
        if (t.kind === "open" && n === "g" && !t.selfClose) open.push(i);
        else if (t.kind === "close" && n === "g" && open.length) ends.set(open.pop() as number, i);
        else if (n === "svg" && i > start && root < 0) {
          if (t.kind === "open" && !t.selfClose) svgs++;
          else if (t.kind === "close" && svgs-- === 0) root = i;
        }
      });
      for (let i = 0; i <= tokens.length; i++) {
        const g = i < tokens.length ? within[i] : -1;
        groupEnd[i] = g >= 0 ? (ends.get(g) ?? root) : root;
      }
      index = { opens, closes, groupEnd };
    }
    const c = firstAfter(index.closes.get(name), k);
    if (c < 0) return false;
    const o = firstAfter(index.opens.get(name), k);
    const e = index.groupEnd[opened];
    return (o < 0 || c < o) && (e < 0 || c <= e);
  };
  /** A wrapper (<a>) that goes on round what follows, bound to the frame it is in now. */
  const wrap = (name: string) => {
    const under = top();
    if (stack.length < MAX_DEPTH)
      stack.push({
        el: under.el,
        name,
        ramp: under.ramp,
        inPart: under.inPart,
        looks: under.looks,
        hidden: under.hidden,
        unwrap: true,
        children: under.children,
      });
  };
  /** Close the element under any wrappers on top, keeping the wrappers: their close tags still match. */
  const closeUnder = (at: number) => {
    const lifted = stack.splice(at + 1);
    close();
    for (const w of lifted) wrap(w.name);
  };
  /** Kit classes for a shape written on a group, where they do little. */
  const shapeClasses = new Set<string>();
  /** Shapes, texts and titles closed for the author, by what came inside them ("rect>g"). */
  const leftOpen = new Set<string>();
  /** Kept elements inside a text, title or desc that is closed: not drawn (a browser does not draw them either). */
  const inside = new Set<string>();
  for (let k = start + 1; k < tokens.length; k++) {
    reading = k;
    const t = tokens[k];
    let f = top();
    if (t.kind === "text") {
      if (f.skip || !f.el) continue;
      if (f.el.tag === "text" || f.el.tag === "tspan" || f.el.tag === "title") {
        // One run of text stays one string (a stray "<" splits it into tokens).
        const last = f.children.length - 1;
        const prev = f.children[last];
        if (typeof prev === "string") f.children[last] = prev + t.text;
        else f.children.push(t.text);
      }
      continue;
    }
    if (t.kind === "close") {
      const name = t.name.toLowerCase();
      if (f.skip) {
        const s = f.skip;
        if ((s.open.get(name) ?? 0) > 0) {
          // As the browser does: close back to the nearest one of that name, and what opened after it.
          for (;;) {
            const shut = s.names.pop() as string;
            s.open.set(shut, (s.open.get(shut) ?? 1) - 1);
            if (HOLDERS.has(shut)) s.holders--;
            if (UNWRAP.has(shut)) s.wrappers.pop();
            if (shut === name) break;
          }
          continue;
        }
        if (name === f.name) {
          stack.pop();
          continue;
        }
        // A close tag for something opened outside the dropped element, which was never closed: it
        // closes with the rest, below.
      }
      // Close back to the matching open tag; a stray close tag is ignored.
      let at = stack.length - 1;
      while (at > 0 && stack[at].name !== name) at--;
      if (at === 0) {
        if (name === "svg") break; // the root's end: anything after it is outside the drawing
        continue;
      }
      while (stack.length > at) close();
      continue;
    }
    // An open tag.
    const name = t.name.toLowerCase();
    if (f.skip) {
      const s = f.skip;
      // A dropped element of words left open (desc, style, "<y" in a label, a tag in a title left
      // open) ends before a kept one, unless a holder (defs) is open in it; wrappers in it stay.
      if (s.words && KEEP.has(name) && !s.holders && !closedLater(k, s.ahead, f.opened)) {
        // A tag in a title left open was not itself left open: the title is, and is named below.
        if (s.ahead === f.name) leftOpen.add(`${s.written}>${name}`);
        stack.pop();
        if (UNWRAP.has(f.name)) wrap(f.name);
        for (const w of s.wrappers) wrap(w);
        f = top();
      } else {
        if (KEEP.has(name)) {
          s.kept++;
          if (s.dropped && s.words && !s.holders) inside.add(`${name}>${s.written}`);
        }
        if (!t.selfClose) {
          s.names.push(name);
          s.open.set(name, (s.open.get(name) ?? 0) + 1);
          if (HOLDERS.has(name)) s.holders++;
          if (UNWRAP.has(name)) s.wrappers.push(name);
        }
        continue;
      }
    }
    // A title holds words only: any other tag in it is a words drop, which the title's end or a kept
    // element ends; a title in a title is dropped.
    if (f.el?.tag === "title" && (!KEEP.has(name) || name === "title")) {
      skipFrom(f, t, { dropped: name !== "title", ahead: "title" });
      continue;
    }
    // A shape never draws what it holds, a text nothing but tspans, a title nothing: one left open is
    // closed here, so what the author drew after it still draws. A wrapper (<a>) opened inside it
    // stays open. A new text always ends one left open; anything else in a text or title that is
    // closed later is inside it, and not drawn. A title (a tooltip) may sit in anything.
    if (KEEP.has(name) && name !== "title") {
      let skipped = false;
      for (;;) {
        let at = stack.length - 1;
        while (at > 0 && stack[at].unwrap) at--;
        const tag = stack[at].el?.tag;
        const text = name !== "tspan" && (tag === "text" || tag === "tspan");
        const title = tag === "title";
        if (at === 0 || !tag || !(LEAVES.has(tag) || text || title)) break;
        const holder = title ? "title" : text && name !== "text" ? "text" : "";
        if (holder && closedLater(k, holder, stack[at].opened)) {
          inside.add(`${name}>${tag}`);
          skipped = true;
          break;
        }
        leftOpen.add(`${tag}>${name}`);
        closeUnder(at);
        f = top();
      }
      if (skipped) {
        // A shape holds nothing: one written open is closed at once, so the words after it stay.
        skipFrom(f, { name: t.name, selfClose: t.selfClose || LEAVES.has(name) });
        continue;
      }
    }
    if (stack.length >= MAX_DEPTH) {
      note("drawing-size", `Groups nest deeper than ${MAX_DEPTH}: the deepest are dropped.`);
      skipFrom(f, t);
      continue;
    }
    if (
      KEEP.has(name) &&
      t.attrs.some(([a, v]) => a.toLowerCase() === "display" && v.trim() === "none")
    ) {
      // A shape written open takes only what is closed with it (a tooltip); a shape after it still draws.
      skipFrom(f, t, { words: LEAVES.has(name) });
      continue;
    }
    if (KEEP.has(name)) {
      if (r.elements >= MAX_ELEMENTS) {
        r.truncated = true;
        skipFrom(f, t);
        continue;
      }
      // A tspan sits inside text.
      const parentTag = f.el?.tag;
      if (name === "tspan" && parentTag !== "text" && parentTag !== "tspan") {
        skipFrom(f, t);
        continue;
      }
      r.elements++;
      if (name === "title") {
        // The root's first title names the drawing; a tooltip anywhere else is dropped.
        const title: DrawingElement = {
          tag: "title",
          attrs: {},
          style: {},
          classes: [],
          children: [],
        };
        if (stack.length === 1 && !rootTitle) rootTitle = title;
        if (!t.selfClose)
          stack.push({
            el: title,
            opened: k,
            name,
            ramp: f.ramp,
            inPart: true,
            looks: f.looks,
            children: title.children,
          });
        continue;
      }
      const { el, ramp, id } = readAttrs(name as DrawingTag, t.attrs, f.ramp, r);
      let looks = f.looks;
      if (name === "g") {
        looks = handDown(el, f.looks);
        delete el.attrs.rx;
        delete el.attrs.ry;
      } else if (LEAVES.has(name)) {
        // A group's looks reach a shape that sets none of its own, by attribute, style or class.
        const has = (c: string) => el.classes.includes(c);
        const coloured = has("frame") || has("box") || el.classes.some((c) => c.startsWith("c-"));
        const kept: Record<"fill" | "stroke" | "strokeWidth", boolean> = {
          fill: coloured || name === "line" || ownLook(t.attrs, "fill"),
          stroke: coloured || ownLook(t.attrs, "stroke"),
          strokeWidth: has("arr") || has("leader") || ownLook(t.attrs, "stroke-width"),
        };
        for (const k2 of ["fill", "stroke", "strokeWidth"] as const) {
          const v = f.looks[k2];
          if (v !== undefined && el.style[k2] === undefined && !kept[k2]) el.style[k2] = v;
        }
        if (
          name === "rect" &&
          (f.looks.rx !== undefined || f.looks.ry !== undefined) &&
          !t.attrs.some(([a]) => /^r[xy]$/i.test(a))
        ) {
          delete el.attrs.rx;
          if (f.looks.rx !== undefined) el.attrs.rx = f.looks.rx;
          if (f.looks.ry !== undefined) el.attrs.ry = f.looks.ry;
        }
      }
      if (el.arrow && (el.style.stroke === "none" || el.style.strokeOpacity === "0"))
        delete el.arrow;
      const hidden = !!f.hidden || el.style.opacity === "0";
      if (f.hidden && el.style.pointerEvents === "visiblePainted") el.style.pointerEvents = "none";
      if (name === "g")
        for (const c of ["arr", "leader", "frame", "box"])
          if (el.classes.includes(c)) shapeClasses.add(c);
      let inPart = f.inPart;
      if (id) {
        el.part = addPart(id, r);
        r.ids.set(el.part, (r.ids.get(el.part) ?? 0) + 1);
        inPart = true;
      }
      if (SHAPES.has(name)) r.shapes++;
      f.children.push(el);
      if (!t.selfClose)
        stack.push({ el, name, ramp, inPart, looks, hidden, opened: k, children: el.children });
      continue;
    }
    if (UNWRAP.has(name)) {
      for (const [a] of t.attrs)
        if (a.toLowerCase() === "href" || a.toLowerCase() === "xlink:href")
          r.attrsDropped.add("href (links)");
      if (!t.selfClose) wrap(name);
      continue;
    }
    if (!QUIET.has(name)) r.dropped.set(`<${t.name}>`, (r.dropped.get(`<${t.name}>`) ?? 0) + 1);
    skipFrom(f, t, { dropped: true });
  }
  while (stack.length > 1) close();
  if (leftOpen.size) {
    const list = [...leftOpen]
      .slice(0, 3)
      .map((p) => {
        const [outer, inner] = p.split(">");
        return `a <${outer}> before a <${inner}>`;
      })
      .join(", ");
    note(
      "drawing-markup",
      `Never closed: ${list}. It is closed there, so what follows still draws: end a shape with "/>", a text with </text> and a title with </title>.`,
    );
  }
  if (swallowed.size) {
    const list = [...swallowed].slice(0, 3);
    note(
      "drawing-markup",
      `Never closed: ${list.map((n) => `<${n}>`).join(", ")}, so the shapes and text after it in its group are dropped. Close it with ${list.map((n) => `</${n}>`).join(", ")}.`,
    );
  }
  if (shapeClasses.size)
    note(
      "drawing-class",
      `${[...shapeClasses].join(", ")} on a <g> does little: put ${shapeClasses.size > 1 ? "them" : "it"} on the shape itself (an arrowhead, a dash and a fill go on the <line>, <path> or <rect>).`,
    );
  if (inside.size) {
    note(
      "drawing-markup",
      `${[...inside]
        .slice(0, 3)
        .map((p) => {
          const [inner, outer] = p.split(">");
          return `A <${inner}> inside a <${outer}>`;
        })
        .join(", ")} is not drawn: put shapes and text beside it, not in it.`,
    );
  }

  // The root's viewBox, else its width and height, else the usual 680 wide.
  const attr = (n: string) => rootAttrs.find(([k]) => k.toLowerCase() === n.toLowerCase())?.[1];
  let viewBox = { x: 0, y: 0, w: DRAWING_WIDTH, h: 0 };
  const vbText = (attr("viewBox") ?? "").trim();
  const vb = vbText.length <= MAX_VALUE ? (numberList(vbText) ?? []) : [];
  if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
    viewBox = { x: vb[0], y: vb[1], w: vb[2], h: vb[3] };
  } else {
    const w = numberOf(attr("width"));
    const h = numberOf(attr("height"));
    if (w && h && w > 0 && h > 0) viewBox = { x: 0, y: 0, w, h };
    else {
      viewBox.h = 400;
      if (start >= 0)
        note(
          "drawing-viewbox",
          'The <svg> has no viewBox: give it one, viewBox="0 0 680 H" with H the height you used. Drawn as 680 by 400 meanwhile.',
        );
    }
  }
  if (viewBox.w > DRAWING_SCROLL_WIDTH) {
    note(
      "drawing-wide",
      `The viewBox is ${viewBox.w} wide: past about ${DRAWING_SCROLL_WIDTH} it scrolls sideways on every screen. Draw at ${DRAWING_WIDTH} wide, or split it into several Drawings.`,
    );
  }

  if (r.dropped.size) {
    const kinds = [...r.dropped.keys()];
    const list = kinds.slice(0, 8).join(", ") + (kinds.length > 8 ? " and more" : "");
    note(
      "drawing-dropped",
      `Dropped ${list}: a Drawing keeps shapes, groups, paths and text only (no script, style, images, links, use, gradients or animation).`,
    );
  }
  if (r.colours.size) {
    const list = [...r.colours].slice(0, 3).join(", ");
    note(
      "drawing-colour",
      `Dropped colours (${list}): colour comes from the c-gray … c-pink classes, so dark and light both work. fill="none" is kept.`,
    );
  }
  if (r.unknownClasses.size) {
    const list = [...r.unknownClasses].slice(0, 6).join(", ");
    note(
      "drawing-class",
      `Unknown classes ignored: ${list}. The kit is t, th, ts, box, frame, arr, leader and c-gray, c-teal, c-coral, c-purple, c-amber, c-blue, c-green, c-red, c-pink.`,
    );
  }
  if (r.attrsDropped.size) {
    const list = [...r.attrsDropped].slice(0, 4).join(", ");
    note(
      "drawing-attribute",
      `Dropped ${list}: use classes for looks, an id to make a part clickable.`,
    );
  }
  // Counted by the part each id becomes: two ids that read the same once clipped are one target.
  const twice = [...r.ids].filter(([, n]) => n > 1).map(([part]) => part);
  if (twice.length) {
    note(
      "drawing-id",
      `Ids used more than once: ${twice.slice(0, 6).join(", ")}. Each id is one click target; give each its own.`,
    );
  }
  if (r.truncated)
    note(
      "drawing-size",
      `More than ${MAX_ELEMENTS} elements: the rest are dropped. Split it into several Drawings.`,
    );
  const ok = r.shapes > 0;
  if (!ok && start >= 0) note("drawing", "The drawing has no shape or text to draw.");
  const looks = rootLook.el.classes.length || Object.keys(rootLook.el.style).length;
  const children: DrawingChild[] = looks
    ? [{ ...rootLook.el, children: rootChildren }]
    : rootChildren;
  const cut = overflowing(children, viewBox);
  if (cut.length) {
    note(
      "drawing-overflow",
      `Text runs past the edge of the viewBox and is cut off: ${cut
        .slice(0, 3)
        .map((s) => `"${s}"`)
        .join(
          ", ",
        )}. Move it in, shorten it, or break it into lines with <tspan x="…" dy="1.2em">.`,
    );
  }

  // The heading: loose text outside any part, a th one first, else the first.
  let first: DrawingElement | undefined;
  let heading: DrawingElement | undefined;
  const findHeading = (list: DrawingChild[], th: boolean) => {
    for (const c of list) {
      if (typeof c === "string" || heading) continue;
      const strong =
        c.classes.includes("th") || (th && !c.classes.includes("t") && !c.classes.includes("ts"));
      if (c.tag === "text" && looseText.has(c)) {
        first ??= c;
        if (strong) heading = c;
      } else if (c.tag === "g" && c.part === undefined) findHeading(c.children, strong);
    }
  };
  const looseText = new Set([...r.loose.values()].map((v) => v.el));
  findHeading(children, false);
  heading ??= first;
  return {
    viewBox,
    label: rootTitle ? clip(textOf(rootTitle), 120) : "",
    heading: heading ? clip(textOf(heading), 120) : "",
    children,
    parts: r.parts,
    arrowRamps: [...r.arrowRamps],
    ok,
    notes: [...notes.values()],
  };
}

/** The words a Drawing shows, one line per <text>, for search, outlines and history (never its markup). */
export function drawingWords(model: DrawingModel): string[] {
  const out: string[] = [];
  const walk = (children: DrawingChild[]) => {
    for (const c of children) {
      if (typeof c === "string") continue;
      if (c.tag === "text") {
        const words = clip(textOf(c), 200);
        if (words) out.push(words);
      } else if (c.tag !== "title") walk(c.children);
    }
  };
  walk(model.children);
  return out;
}

/** What `check` says about one Drawing statement. */
export function drawingNotes(props: { svg?: unknown } | null | undefined): DrawingNote[] {
  return readDrawing(props?.svg).notes;
}
