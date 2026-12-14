// A small CSS colour evaluator for the theme tests: hex, rgb()/rgba(), hsl()/hsla(), oklab(), oklch() (tweakcn's
// default export), black/white/transparent, and color-mix() in
// srgb or oklab with percentages (calc() of percentages too), per CSS Color 5 (premultiplied alpha). Plus OKLab
// deltaE and WCAG contrast. Values come from src/theme/theme.ts's resolve(), so they hold no var().

/** Channels 0..1. */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

interface Lab {
  L: number;
  A: number;
  B: number;
  a: number;
}

const NAMED: Record<string, Rgba> = {
  black: { r: 0, g: 0, b: 0, a: 1 },
  white: { r: 1, g: 1, b: 1, a: 1 },
  transparent: { r: 0, g: 0, b: 0, a: 0 },
};

/** Split at top-level occurrences of `sep` (outside parentheses). */
function split(src: string, sep: RegExp): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (depth === 0 && sep.test(ch)) {
      out.push(src.slice(start, i));
      start = i + 1;
    }
  }
  out.push(src.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

/** A percentage: `12%` or `calc(…)` of percentages and plain numbers; returns the number of percent. */
export function percent(src: string): number {
  const s = src.trim();
  if (/^-?[\d.]+%$/.test(s)) return parseFloat(s);
  const m = /^calc\(([\s\S]*)\)$/.exec(s);
  if (!m) throw new Error(`not a percentage: ${src}`);
  return arithmetic(m[1]);
}

/** + - * / and parentheses over numbers, with `%` read as a plain number. */
function arithmetic(src: string): number {
  const tokens = src.match(/\d*\.?\d+%?|[-+*/()]/g) ?? [];
  let i = 0;
  const peek = () => tokens[i];
  const atom = (): number => {
    const t = tokens[i++];
    if (t === "(") {
      const v = sum();
      i++;
      return v;
    }
    if (t === "-") return -atom();
    if (t === undefined) throw new Error(`bad calc(): ${src}`);
    return parseFloat(t);
  };
  const product = (): number => {
    let v = atom();
    while (peek() === "*" || peek() === "/") v = tokens[i++] === "*" ? v * atom() : v / atom();
    return v;
  };
  const sum = (): number => {
    let v = product();
    while (peek() === "+" || peek() === "-")
      v = tokens[i++] === "+" ? v + product() : v - product();
    return v;
  };
  return sum();
}

/** Evaluate a CSS colour value. */
export function color(value: string): Rgba {
  const s = value.trim().toLowerCase();
  const named = NAMED[s];
  if (named) return { ...named };
  const hex = /^#([0-9a-f]{3,8})$/.exec(s);
  if (hex) {
    let h = hex[1];
    if (h.length <= 4) h = [...h].map((c) => c + c).join("");
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255;
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) : 1 };
  }
  const rgb = /^rgba?\(([^)]*)\)$/.exec(s);
  if (rgb) {
    const p = rgb[1].split(/[\s,/]+/).filter(Boolean);
    const alpha =
      p[3] === undefined ? 1 : p[3].endsWith("%") ? parseFloat(p[3]) / 100 : Number(p[3]);
    return { r: Number(p[0]) / 255, g: Number(p[1]) / 255, b: Number(p[2]) / 255, a: alpha };
  }
  const hsl = /^hsla?\(([^)]*)\)$/.exec(s);
  if (hsl) {
    const [h, sat, l, alpha] = channels(hsl[1]);
    const hue = (((angle(h) % 360) + 360) % 360) / 30;
    const S = parseFloat(sat) / 100;
    const L = parseFloat(l) / 100;
    const k = (n: number) => (n + hue) % 12;
    const f = (n: number) =>
      L - S * Math.min(L, 1 - L) * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return { r: f(0), g: f(8), b: f(4), a: alphaOf(alpha) };
  }
  const lab = /^ok(lab|lch)\(([^)]*)\)$/.exec(s);
  if (lab) {
    const [l, x, y, alpha] = channels(lab[2]);
    const L = l.endsWith("%") ? parseFloat(l) / 100 : Number(l);
    // oklab's a/b and oklch's chroma: 100% is 0.4.
    const num = (v: string) => (v.endsWith("%") ? (parseFloat(v) / 100) * 0.4 : Number(v));
    let A = num(x);
    let B = num(y);
    if (lab[1] === "lch") {
      const C = A;
      const h = (angle(y) * Math.PI) / 180;
      A = C * Math.cos(h);
      B = C * Math.sin(h);
    }
    const c = fromOklab({ L, A, B, a: alphaOf(alpha) });
    const clip = (v: number) => Math.min(1, Math.max(0, v));
    return { r: clip(c.r), g: clip(c.g), b: clip(c.b), a: c.a };
  }
  const mix = /^color-mix\(([\s\S]*)\)$/.exec(s);
  if (mix) return colorMix(mix[1]);
  throw new Error(`cannot evaluate the colour ${value}`);
}

/** A colour function's channels: space-separated, an optional `/ alpha` last; commas also accepted. `none` is 0. */
function channels(src: string): string[] {
  const [main, alpha] = src.split("/");
  const out = main.split(/[\s,]+/).filter(Boolean);
  if (alpha !== undefined) out[3] = alpha.trim();
  else if (out.length > 3) out.length = 4;
  return out.map((c) => (c === "none" ? "0" : c));
}

/** A hue in degrees: deg (or none), turn, rad or grad; `none` is 0. */
function angle(v: string): number {
  if (v === "none") return 0;
  const m = /^(-?[\d.]+)(deg|turn|rad|grad)?$/.exec(v);
  if (!m) throw new Error(`cannot read the hue ${v}`);
  const n = parseFloat(m[1]);
  return m[2] === "turn"
    ? n * 360
    : m[2] === "rad"
      ? (n * 180) / Math.PI
      : m[2] === "grad"
        ? n * 0.9
        : n;
}

function alphaOf(v: string | undefined): number {
  if (v === undefined) return 1;
  return v.endsWith("%") ? parseFloat(v) / 100 : Number(v);
}

function colorMix(args: string): Rgba {
  const [how, ...rest] = split(args, /,/);
  const space = /^in\s+(srgb|oklab)$/.exec(how)?.[1];
  if (!space || rest.length !== 2) throw new Error(`unsupported color-mix(${args})`);
  const parts = rest.map((arg) => {
    let p: number | undefined;
    const words = split(arg, /\s/).filter((w) => {
      if (/^-?[\d.]+%$/.test(w) || /^calc\(/.test(w)) {
        p = percent(w);
        return false;
      }
      return true;
    });
    return { c: color(words.join(" ")), p };
  });
  let p1 = parts[0].p;
  let p2 = parts[1].p;
  if (p1 === undefined && p2 === undefined) p1 = p2 = 50;
  else if (p1 === undefined) p1 = 100 - (p2 ?? 0);
  else if (p2 === undefined) p2 = 100 - p1;
  return mixColours(space as "srgb" | "oklab", parts[0].c, p1, parts[1].c, p2 ?? 0);
}

/** color-mix() of two evaluated colours: weights p1 and p2 percent (a sum under 100 lowers the alpha). */
export function mixColours(
  space: "srgb" | "oklab",
  c1: Rgba,
  p1: number,
  c2: Rgba,
  p2: number,
): Rgba {
  const sum = p1 + p2;
  const w1 = p1 / sum;
  const w2 = p2 / sum;
  const scale = sum < 100 ? sum / 100 : 1;
  let out: Rgba;
  if (space === "srgb") {
    const a = c1.a * w1 + c2.a * w2;
    const f = (k: "r" | "g" | "b") => (a === 0 ? 0 : (c1[k] * c1.a * w1 + c2[k] * c2.a * w2) / a);
    out = { r: f("r"), g: f("g"), b: f("b"), a };
  } else {
    const x = toOklab(c1);
    const y = toOklab(c2);
    const a = x.a * w1 + y.a * w2;
    const f = (k: "L" | "A" | "B") => (a === 0 ? 0 : (x[k] * x.a * w1 + y[k] * y.a * w2) / a);
    out = fromOklab({ L: f("L"), A: f("A"), B: f("B"), a });
  }
  out.a *= scale;
  return out;
}

const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const gam = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

export function toOklab({ r, g, b, a }: Rgba): Lab {
  const R = lin(r);
  const G = lin(g);
  const B = lin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    A: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    B: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    a,
  };
}

export function fromOklab({ L, A, B, a }: Lab): Rgba {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const c = (v: number) => Math.min(1, Math.max(0, gam(v)));
  return {
    r: c(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: c(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: c(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    a,
  };
}

/** `c` painted over an opaque `ground`. */
export function over(c: Rgba, ground: Rgba): Rgba {
  const k = (ch: "r" | "g" | "b") => c[ch] * c.a + ground[ch] * (1 - c.a);
  return { r: k("r"), g: k("g"), b: k("b"), a: 1 };
}

/** OKLab deltaE ×100 (alpha ignored: compare opaque colours, or paint them first). */
export function deltaE(c1: Rgba, c2: Rgba): number {
  const x = toOklab(c1);
  const y = toOklab(c2);
  return 100 * Math.hypot(x.L - y.L, x.A - y.A, x.B - y.B);
}

/** WCAG relative luminance. */
export function luminance({ r, g, b }: Rgba): number {
  const f = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** WCAG contrast ratio of two opaque colours. */
export function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** `#rrggbb`, with `/alpha` when translucent. */
export function hex(c: Rgba): string {
  const h = [c.r, c.g, c.b]
    .map((v) =>
      Math.round(v * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("");
  return `#${h}${c.a < 0.9995 ? `/${c.a.toFixed(3)}` : ""}`;
}
