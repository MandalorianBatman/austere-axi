// Placeholders for a page or card shown before its sections exist (`open --draft`, `card post
// --draft`): each name the program references but does not define yet is drawn as a placeholder until
// a patch defines it (a quiet "Not written yet" block on a page, bare loading lines on a card). Only
// the render input changes: the program on screen, the file and the statement map the annotator reads
// stay as they are.
import { createParser } from "@openuidev/react-lang";
import type { Library } from "@openuidev/react-lang";
import { statementMap } from "../shared/statements.ts";

const PAGE_PLACEHOLDER = 'TextContent("Not written yet", "small")';
// A card says it is being written around its body, so the body's placeholders carry no words.
const CARD_PLACEHOLDER = 'TextContent("", "small")';
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// A bundle (`]]>openui:content`, `]]>openui:scripts`) is framed text: leave it alone.
const BUNDLE = /^\]\]>openui:/m;

type Parser = ReturnType<typeof createParser>;
type Schema = ReturnType<Library["toJSONSchema"]>;

interface Parsing {
  parser: Parser;
  /** `Component.prop` for each list prop a TextContent may sit in (Stack children, Card children, ...). */
  slots: Set<string>;
}

const parsings = new WeakMap<Library, Parsing>();

function parsingFor(library: Library): Parsing | null {
  let made = parsings.get(library);
  if (made) return made;
  if (!library.components.TextContent) return null;
  const schema: Schema = library.toJSONSchema();
  const root = library.root || "Stack";
  const slots = new Set<string>();
  for (const [component, def] of Object.entries(schema.$defs ?? {})) {
    const props: Record<string, unknown> =
      def && typeof def === "object" && "properties" in def && def.properties
        ? (def.properties as Record<string, unknown>)
        : {};
    for (const [prop, raw] of Object.entries(props)) {
      const p = raw as { type?: unknown; items?: unknown } | null;
      if (!p || p.type !== "array" || !p.items || typeof p.items !== "object") continue;
      const items = JSON.stringify(p.items);
      // Untyped items are a slot only in the library's root (Stack children); elsewhere (a pack's
      // z.array(z.any()) data prop) a placeholder element would be data, so the items must name TextContent.
      if ((items === "{}" && component === root) || items.includes('"#/$defs/TextContent"'))
        slots.add(`${component}.${prop}`);
    }
  }
  made = { parser: createParser(schema, root), slots };
  parsings.set(library, made);
  return made;
}

interface Parsed {
  root: unknown;
  errors: Set<string>;
  incomplete: boolean;
  unresolved: string[];
}

function parse(parser: Parser, text: string): Parsed | null {
  try {
    const r = parser.parse(text);
    return {
      root: r.root,
      incomplete: r.meta.incomplete,
      unresolved: r.meta.unresolved,
      errors: new Set(
        r.meta.errors.map(
          (e) => `${e.code}\0${e.statementId ?? ""}\0${e.component ?? ""}\0${e.path ?? ""}`,
        ),
      ),
    };
  } catch {
    return null;
  }
}

interface ParsedElement {
  typeName: string;
  props: Record<string, unknown>;
  statementId?: string;
}

function isElement(v: unknown): v is ParsedElement {
  if (!v || typeof v !== "object") return false;
  const e = v as { type?: unknown; typeName?: unknown; props?: unknown };
  return e.type === "element" && typeof e.typeName === "string" && !!e.props;
}

/**
 * Names whose placeholder landed in a list slot (fit) and names with a placeholder anywhere else
 * (a scalar prop, a data value, a list of something else): those must not get one.
 */
function placements(root: unknown, names: Set<string>, slots: Set<string>) {
  const fit = new Set<string>();
  const misfit = new Set<string>();
  const seen = new Set<object>();
  // `slot`: the Component.prop this value is a direct item of, or "" for anywhere else.
  const walk = (v: unknown, slot: string) => {
    if (!v || typeof v !== "object") return;
    if (isElement(v) && v.statementId && names.has(v.statementId)) {
      (slots.has(slot) ? fit : misfit).add(v.statementId);
      return;
    }
    if (seen.has(v)) return;
    seen.add(v);
    if (isElement(v)) {
      for (const [prop, value] of Object.entries(v.props)) {
        if (Array.isArray(value)) for (const item of value) walk(item, `${v.typeName}.${prop}`);
        else walk(value, "");
      }
      return;
    }
    for (const item of Array.isArray(v) ? v : Object.values(v)) walk(item, "");
  };
  walk(root, "");
  return { fit, misfit };
}

const define = (names: Iterable<string>, placeholder = PAGE_PLACEHOLDER) =>
  [...names].map((n) => `${n} = ${placeholder}\n`).join("");

function adds(errors: Set<string>, baseline: Set<string>) {
  for (const e of errors) if (!baseline.has(e)) return true;
  return false;
}

/**
 * The render input for `program` (already normalized) with a placeholder for each name it references
 * but does not define, where a placeholder fits (a list of page elements), and those names.
 * The program as it is, with none, when it parses incomplete or names nothing missing.
 */
export function withPlaceholders(
  program: string,
  library: Library,
  card: boolean,
): { response: string; names: string[] } {
  const none = { response: program, names: [] };
  if (BUNDLE.test(program)) return none;
  const parsing = parsingFor(library);
  if (!parsing) return none;
  const base = parse(parsing.parser, program);
  if (!base || base.incomplete || !base.unresolved.length) return none;
  const defined = statementMap(program);
  // A name the program defines but the parser could not resolve (a cycle) is an error, not a section to come.
  const pending = new Set(base.unresolved.filter((n) => NAME.test(n) && !defined.has(n)));
  if (!pending.size) return none;

  const tryNames = (names: Set<string>) => {
    const parsed = parse(parsing.parser, define(names) + program);
    if (!parsed) return null;
    const { fit, misfit } = placements(parsed.root, names, parsing.slots);
    return { fit, misfit, adds: adds(parsed.errors, base.errors) };
  };

  const all = tryNames(pending);
  if (!all) return none;
  let names = new Set([...all.fit].filter((n) => !all.misfit.has(n)));
  const clean = (r: ReturnType<typeof tryNames>, want: Set<string>) =>
    !!r && !r.adds && [...want].every((n) => r.fit.has(n) && !r.misfit.has(n));
  if (!clean(all, pending) && names.size) {
    // Some did not fit: the ones that did, together, in one more parse; one by one only if that adds errors.
    if (names.size === pending.size || !clean(tryNames(names), names)) {
      names = new Set(
        [...names].filter((n) => {
          const one = tryNames(new Set([n]));
          return !!one && one.fit.has(n) && !one.misfit.has(n) && !one.adds;
        }),
      );
      const kept = names.size ? tryNames(names) : null;
      if (!kept || kept.adds) return none;
    }
  }
  if (!names.size) return none;
  // In the order the program names them, so the first is the one being written next.
  const ordered = [...pending].filter((n) => names.has(n));
  const placeholder = card ? CARD_PLACEHOLDER : PAGE_PLACEHOLDER;
  return { response: define(ordered, placeholder) + program, names: ordered };
}

/**
 * How placeholders look: three grey bars, on a page inside a quiet block with the muted "Not written
 * yet", on a card on their own; the first one (written next) pulses gently. Scoped to the
 * placeholders' own wrappers, so a section that lands in one's place is drawn as usual in the same
 * commit. Names are plain identifiers (NAME).
 */
export function placeholderCss(names: string[], card: boolean): string {
  if (!names.length) return "";
  const of = (list: string[]) =>
    `.austere-node[data-oui-c="TextContent"]:is(${list.map((n) => `[data-oui-id="${n}"]`).join(",")})`;
  const all = of(names);
  const first = of(names.slice(0, 1));
  // No opacity on the box: it would fade the text and border with the bars. The text keeps the muted
  // colour, the border is muted at 40% (--austere-line is too faint for a box with no fill), and only
  // the bars change: the section being written next brightens rather than fades.
  const bars = (x: string, top: number) =>
    [58, 82, 40]
      .map(
        (width, i) =>
          `linear-gradient(var(--austere-bar), var(--austere-bar)) ${x} ${top + i * 16}px / ${width}% 8px no-repeat`,
      )
      .join(",\n    ");
  const shared = `--austere-bar: color-mix(in srgb, var(--austere-muted) var(--austere-bar-a), transparent);
  display: block;
  user-select: none;`;
  const box = card
    ? `${all} {
  ${shared}
  min-height: 56px;
  background:
    ${bars("0", 8)};
}
${all} * {
  margin: 0;
}`
    : `${all} {
  ${shared}
  --austere-bar-x: 16px;
  box-sizing: border-box;
  min-height: 96px;
  padding: 12px var(--austere-bar-x);
  border: 1px dashed color-mix(in srgb, var(--austere-muted) 40%, transparent);
  border-radius: var(--austere-radius, 10px);
  background:
    ${bars("var(--austere-bar-x)", 44)};
}
/* In a page column, out by a card's padding as a card is, so its text starts on the page's text edge,
   and a card's padding above and below, so placeholders keep the spacing of the sections they stand for. */
.austere-page [style*="flex-direction: column"] > ${all}:not(.openui-card-card *) {
  --austere-bar-x: var(--austere-card-pad);
  margin-inline: calc(-1 * var(--austere-card-pad));
  margin-block: var(--austere-card-pad-y);
}
${all} * {
  margin: 0;
  color: var(--austere-muted) !important;
}`;
  return `@property --austere-bar-a {
  syntax: "<percentage>";
  inherits: false;
  initial-value: 30%;
}
${box}
${first} {
  animation: austere-placeholder 1.8s ease-in-out infinite alternate;
}
@keyframes austere-placeholder {
  to {
    --austere-bar-a: 60%;
  }
}
@media (prefers-reduced-motion: reduce) {
  ${first} {
    animation: none;
  }
}`;
}
