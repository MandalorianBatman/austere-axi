// The program half of `austere-axi check`: what a parser, a program and (optionally)
// a map of statement lines say about the program. No Node APIs, so the CLI and the
// website playground (in the browser) run the very same validation.
import type { ElementNode, ParseResult } from "@openuidev/react-lang";
import { normalizeProgram } from "./program-strings.ts";
import { splitStatements } from "./statements.ts";
import { architectureNotes } from "../runtime/components/_architecture-model.ts";
import { FLOWCHART, STATE_MACHINE, flowNotes } from "../runtime/components/_flow-model.ts";
import { EDGE_STYLES, EDGE_TONES, NODE_TONES } from "../runtime/components/_architecture-model.ts";
import { ORG_CHART, TREE } from "../runtime/components/_tree-model.ts";
import { CLASS_DIAGRAM, ER_DIAGRAM } from "../runtime/components/_data-model.ts";
import { drawingNotes } from "../runtime/components/_drawing-model.ts";
import {
  planNotes,
  riskNotes,
  stepNotes,
  tradeoffNotes,
} from "../runtime/components/_card-parse.ts";
import type { ComponentLimit } from "../../types/catalog.d.ts";

/** An error or warning `check` reports. */
export interface CheckEntry {
  code: string;
  message: string;
  statement?: string;
  statements?: string[];
  line?: number;
  component?: string;
  path?: string;
}

export interface CheckResult {
  statements: number;
  errors: CheckEntry[];
  warnings: CheckEntry[];
  /** With `draft`: names the program references but does not define yet, in the order to write them. */
  pending: string[];
}

export interface CheckProgramOptions {
  /** Built lazily: building it may throw. */
  parser: () => { parse(program: string): ParseResult };
  /** Line of a statement, where the caller has one. */
  lineOf?: (id: string | undefined) => number | undefined;
  /** Rewrite an error or warning before it is reported. */
  decorate?: (entry: CheckEntry) => CheckEntry;
  /** Component name → its list limits, from the catalog (core and the page's packs). */
  limits?: Record<string, ComponentLimit[]>;
  /** A page written section by section: a name not defined yet is pending, not an error. */
  draft?: boolean;
  /** A card body, whose choice questions follow the card rules (runtime/card-questions.tsx). */
  card?: boolean;
}

/** Every rendered element of a component, found by walking from the root. */
export function elementsOf(root: unknown, typeName: string): ElementNode[] {
  const out: ElementNode[] = [];
  const seen = new Set<object>();
  const stack: unknown[] = [root];
  while (stack.length) {
    const v = stack.pop();
    if (!v || typeof v !== "object" || seen.has(v)) continue;
    seen.add(v);
    const node: { typeName?: unknown; props?: unknown } = v;
    // Anything with this typeName and props is a parsed element.
    if (node.typeName === typeName && node.props) out.push(node as ElementNode);
    for (const child of Array.isArray(v) ? v : Object.values(node.props || {})) stack.push(child);
  }
  return out;
}

const CARD_CHOICES = [
  "RadioGroup",
  "CheckBoxGroup",
  "Select",
  "OptionCards",
  "TradeoffChart",
  "Chips",
];

/** Whether a field's `value` already holds a pick: a word, a list, or a ticked box. */
function holdsPick(value: unknown): boolean {
  if (typeof value === "string") return value !== "";
  if (Array.isArray(value)) return value.length > 0;
  return !!value && typeof value === "object" && Object.values(value).some((v) => v === true);
}

/** What a card body's choice questions get wrong: the card draws them itself, and only those it knows. */
function cardNotes(parsed: ParseResult, lineOf: (id: string | undefined) => number | undefined) {
  const errors: CheckEntry[] = [];
  const warnings: CheckEntry[] = [];
  // A closed tab or fold hides the question (a tab is not mounted, a fold is mounted hidden), so the owner could send the card without seeing it.
  for (const container of ["Tabs", "Accordion"]) {
    for (const box of elementsOf(parsed.root, container)) {
      for (const component of CARD_CHOICES.filter((c) => c !== "Chips")) {
        for (const el of elementsOf(box, component)) {
          errors.push({
            code: "hidden-question",
            statement: el.statementId,
            line: lineOf(el.statementId),
            component,
            message: `${component} "${String((el.props as Record<string, unknown>).name)}" is inside ${container}, which can be closed: the owner could send the card without seeing it. Put choice questions outside Tabs and Accordion.`,
          });
        }
      }
    }
  }
  for (const component of CARD_CHOICES) {
    for (const el of elementsOf(parsed.root, component)) {
      const props: Record<string, unknown> = el.props;
      const at = { statement: el.statementId, line: lineOf(el.statementId), component };
      if (component === "Chips") {
        warnings.push({
          code: "no-something-else",
          ...at,
          message:
            'Chips has no "Something else" row, so the owner cannot answer in their own words. Use RadioGroup, CheckBoxGroup, Select or OptionCards on a card.',
        });
        continue;
      }
      if ((props.rules as { required?: unknown } | null | undefined)?.required === false) continue;
      const bound = props.value as { k?: unknown; n?: unknown } | undefined;
      const held =
        bound?.k === "StateRef" ? parsed.stateDeclarations?.[String(bound.n)] : props.value;
      if (holdsPick(held))
        errors.push({
          code: "pre-picked-choice",
          ...at,
          message: `${component} "${String(props.name)}" is required and its value is already picked. A card's required choice arrives unpicked: name your pick as the default (shown as Recommended), or make the question optional by passing {required: false} as its rules argument.`,
        });
    }
  }
  return { errors, warnings };
}

/** A State of kind "initial" or "final" is drawn as a dot: a detail (and a real state's label) never shows. */
function stateNotes(props: Record<string, unknown>): { code: string; message: string }[] {
  const kind = props.kind;
  if ((kind !== "initial" && kind !== "final") || !props.detail) return [];
  return [
    {
      code: "state-dot",
      message: `State "${String(props.label)}" has kind "${kind}", so it is drawn as a dot and its detail is not shown. A box with a name is a normal State; draw the start as State("start", "initial") with a Transition to it.`,
    },
  ];
}

const STYLE_WORDS = new Set([...NODE_TONES, ...EDGE_STYLES, ...EDGE_TONES]);

/** Node's fourth argument is a chip's text; a style word there ("emphasis") prints as the chip. */
function nodeNotes(props: Record<string, unknown>): { code: string; message: string }[] {
  const tag = typeof props.tag === "string" ? props.tag.trim().toLowerCase() : "";
  if (!tag || !STYLE_WORDS.has(tag as never)) return [];
  return [
    {
      code: "node-tag",
      message: `Node tag "${props.tag}" prints as a chip with that word. The tag is the fourth argument, tone the fifth: write Node(label, kind, detail, null, "${tag}") to colour the box, or drop the tag.`,
    },
  ];
}

// Parser errors that mean the arguments do not fit the component's signature.
const SIGNATURE_CODES = new Set([
  "type-mismatch",
  "missing-required",
  "null-required",
  "excess-args",
]);

/** `program` is OpenUI Lang source. */
export function checkProgram(
  program: string,
  {
    parser,
    lineOf = () => undefined,
    decorate = (entry) => entry,
    limits = {},
    draft = false,
    card = false,
  }: CheckProgramOptions,
): CheckResult {
  const errors: CheckEntry[] = [];
  const warnings: CheckEntry[] = [];
  let parsed: ParseResult;
  try {
    parsed = parser().parse(normalizeProgram(program));
  } catch (err) {
    errors.push({
      code: "parse-failed",
      message: String(
        (err && typeof err === "object" && "message" in err ? err.message : undefined) || err,
      ),
    });
    return { statements: 0, errors, warnings, pending: [] };
  }
  // The parser reports a bad statement once per reference to it; say it once.
  const seen = new Set<string>();
  for (const e of parsed.meta.errors) {
    const key = `${e.severity}\0${e.code}\0${e.statementId}\0${e.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const entry = decorate({
      code: e.code,
      statement: e.statementId,
      line: lineOf(e.statementId),
      component: e.component || undefined,
      path: e.path || undefined,
      message:
        SIGNATURE_CODES.has(e.code) && e.component
          ? `${e.message}. Run \`austere-axi components show ${e.component}\` for its signature.`
          : e.message,
    });
    if (e.severity === "warning") warnings.push(entry);
    else errors.push(entry);
  }
  if (!parsed.root) {
    errors.push({
      code: "no-root",
      message: "Nothing to render: define root = Stack([...]) and reference every section from it.",
    });
  }
  // Parser order is depth-first, so the section being written comes before the next one.
  // A defined name the parser still lists (a cycle) stays an error, draft or not.
  const statements = splitStatements(program);
  const defined = new Set(statements.map((s) => s.id));
  const pending: string[] = [];
  for (const id of new Set(parsed.meta.unresolved)) {
    if (draft && !defined.has(id)) {
      pending.push(id);
      continue;
    }
    errors.push({
      code: "unresolved",
      statement: id,
      message: `${id} is referenced but never defined, so it renders as nothing.`,
    });
  }
  if (parsed.root && parsed.meta.orphaned.length) {
    const ids = parsed.meta.orphaned;
    warnings.push({
      code: "orphaned",
      statements: ids,
      message: `Defined but not reachable from root, so not rendered: ${ids.join(", ")}. Reference them from a parent or delete them.`,
    });
  }
  if (parsed.meta.incomplete) {
    errors.push({
      code: "incomplete",
      message: "The program ends mid-statement (an unclosed string or bracket).",
    });
  }
  // Diagrams and card components: what the layout will do, which the parser cannot see.
  const notesFor: [
    string,
    (props: Record<string, unknown>) => { code: string; message: string }[],
  ][] = [
    ["Architecture", architectureNotes],
    ["Flowchart", (props) => flowNotes(props, FLOWCHART)],
    ["StateMachine", (props) => flowNotes(props, STATE_MACHINE)],
    ["Tree", (props) => flowNotes(props, TREE)],
    ["OrgChart", (props) => flowNotes(props, ORG_CHART)],
    ["ERDiagram", (props) => flowNotes(props, ER_DIAGRAM)],
    ["ClassDiagram", (props) => flowNotes(props, CLASS_DIAGRAM)],
    ["State", stateNotes],
    ["Node", nodeNotes],
    ["Drawing", drawingNotes],
    ["RiskRadar", riskNotes],
    ["TradeoffChart", tradeoffNotes],
    ["PlanStrip", planNotes],
    ["YourStep", stepNotes],
  ];
  for (const [component, notes] of notesFor) {
    const diagrams = new Set<string | undefined>();
    for (const el of elementsOf(parsed.root, component)) {
      // A diagram shown in two places is one statement: warn once.
      if (el.statementId && diagrams.has(el.statementId)) continue;
      diagrams.add(el.statementId);
      try {
        for (const note of notes(el.props)) {
          warnings.push({
            code: note.code,
            statement: el.statementId,
            line: lineOf(el.statementId),
            message: note.message,
          });
        }
      } catch {
        // A layout bug must never fail check; the page reports it when it renders.
      }
    }
  }
  // Limits a component declares (catalog data, no pack code): a list prop past its maximum.
  for (const [component, list] of Object.entries(limits)) {
    const warned = new Set<string>();
    for (const el of elementsOf(parsed.root, component)) {
      const props: Record<string, unknown> = el.props;
      for (const limit of list) {
        const value = props[limit.prop];
        // A statement shown in two places is one statement: warn once.
        const key = el.statementId ? `${el.statementId}\0${limit.prop}` : null;
        if (!Array.isArray(value) || value.length <= limit.max || (key && warned.has(key)))
          continue;
        if (key) warned.add(key);
        warnings.push({
          code: "limit",
          statement: el.statementId,
          line: lineOf(el.statementId),
          component,
          message: `${component} ${limit.prop} has ${value.length} items, over its limit of ${limit.max}. ${limit.message}`,
        });
      }
    }
  }
  if (card) {
    const notes = cardNotes(parsed, lineOf);
    errors.push(...notes.errors);
    warnings.push(...notes.warnings);
  }
  const dupes = new Map<string, number>();
  for (const s of statements) dupes.set(s.id, (dupes.get(s.id) || 0) + 1);
  for (const [id, n] of dupes) {
    if (n > 1)
      warnings.push({
        code: "duplicate",
        statement: id,
        message: `${id} is defined ${n} times; the last one wins.`,
      });
  }
  return { statements: parsed.meta.statementCount, errors, warnings, pending };
}
