// Architecture diagrams: the parsed OpenUI props → a graph model → an automatic
// dagre layout. Free of JSX and DOM so it can be unit-tested in Node
// (test/components.test.ts). Never throws on agent input.
import dagre from "@dagrejs/dagre";
import type { EdgeLabel, NodeLabel } from "@dagrejs/dagre";
import { lanesPlanWidth, runLanes, runStackedLanes } from "./_architecture-lanes.ts";

// Vocabulary borrowed from archify's JSON IR, so agents that know it feel at home.
export const NODE_KINDS = [
  "frontend",
  "backend",
  "database",
  "messagebus",
  "cloud",
  "security",
  "external",
] as const;
export const EDGE_STYLES = ["solid", "dashed", "emphasis", "security"] as const;
export const GROUP_KINDS = ["region", "security", "plain"] as const;
export const DIRECTIONS = ["auto", "right", "down", "lanes"] as const;
// Tints that carry meaning the author chooses (risk, a store family, the end
// of the story). Edges take the same names minus "strong".
export const NODE_TONES = ["info", "success", "warning", "danger", "strong"] as const;
export const EDGE_TONES = ["info", "success", "warning", "danger"] as const;

export type NodeKind = (typeof NODE_KINDS)[number];
export type EdgeStyle = (typeof EDGE_STYLES)[number];
export type GroupKind = (typeof GROUP_KINDS)[number];
export type Direction = (typeof DIRECTIONS)[number];
export type NodeTone = (typeof NODE_TONES)[number];
export type EdgeTone = (typeof EDGE_TONES)[number];

/** The parsed props of Architecture(nodes, edges, groups?, direction?), as loose as the parser hands them over. */
export interface ArchitectureInput {
  nodes?: unknown;
  edges?: unknown;
  groups?: unknown;
  direction?: unknown;
}

export interface ModelNode {
  id: string;
  named: boolean;
  label: string;
  kind: NodeKind;
  detail: string;
  tag: string;
  tone: NodeTone | "";
  row: number | null;
}

export interface ModelEdge {
  id: string;
  named: boolean;
  from: string;
  to: string;
  label: string;
  style: EdgeStyle;
  tone: EdgeTone | "";
}

export interface ModelGroup {
  id: string;
  named: boolean;
  label: string;
  kind: GroupKind;
  members: string[];
  /** Set by nestGroups: the smallest group that contains all members. */
  parent?: string | null;
  memberSet?: Set<string>;
  directMembers?: string[];
}

export interface Model {
  nodes: ModelNode[];
  edges: ModelEdge[];
  groups: ModelGroup[];
  direction: Direction;
  problems: string[];
}

export interface Point {
  x: number;
  y: number;
}

/** A node box sized from its text. */
export interface NodeSize {
  width: number;
  height: number;
  labelLines: string[];
  detailLines: string[];
  tagLine: string;
  tagRow: number;
}

export interface EdgeLabelSize {
  lines: string[];
  width: number;
  height: number;
}

export interface LabelBox extends EdgeLabelSize {
  cx: number;
  cy: number;
}

export interface LaidOutNode extends ModelNode, NodeSize {
  x: number;
  y: number;
  rowIndex?: number;
  laneIndex?: number;
}

export interface LaidOutEdge extends ModelEdge {
  points: Point[];
  labelBox: LabelBox | null;
  orthogonal?: boolean;
}

export interface LaidOutGroup extends ModelGroup {
  labelLine: string;
  x: number;
  y: number;
  width: number;
  height: number;
  lane?: boolean;
}

export interface Layout {
  rankdir: string;
  nodes: LaidOutNode[];
  edges: LaidOutEdge[];
  groups: LaidOutGroup[];
  width: number;
  height: number;
}

export interface ArchitectureNote {
  code: string;
  message: string;
}

export const SIZES = {
  label: 13,
  detail: 11,
  tag: 11,
  edge: 11,
  group: 11,
  nodeMinW: 128,
  nodeMaxW: 232,
  edgeMaxW: 176,
  padX: 14,
  icon: 15,
  tagRow: 17,
};

// Width the page column gives a diagram on desktop; the renderer passes the
// real width of its container when it knows it.
export const DEFAULT_TARGET_WIDTH = 900;
// A laptop (1280px window) on a page with a lanes diagram, which widens.
export const LANES_TARGET_WIDTH = 1180;
// From this width up, lanes too wide to fit scroll as columns rather than stack.
export const LANES_SCROLL_WIDTH = 1000;

/**
 * Approximate advance width of text at a font size. Deterministic (no DOM) and
 * deliberately generous, so laid-out boxes never clip their text.
 */
export function textWidth(text: unknown, size: number, mono = false): number {
  let w = 0;
  for (const ch of String(text ?? "")) w += charUnits(ch, mono);
  return Math.ceil(w * size);
}

function charUnits(ch: string, mono: boolean): number {
  if (mono) return 0.62;
  if (ch.charCodeAt(0) > 0x2e7f) return 1.02; // CJK and other wide scripts
  if (/[ilI.,:;'|!()[\]{} ]/.test(ch)) return 0.32;
  if (/[mwMW@%&]/.test(ch)) return 0.88;
  if (/[A-Z0-9#$?_~]/.test(ch)) return 0.68;
  return 0.57;
}

/**
 * Break text into at most `maxLines` lines no wider than `maxWidth`, preferring
 * breaks after spaces, "/", "-", "_" and "."; the last line ends in "…" when cut.
 */
export function wrapText(
  text: unknown,
  size: number,
  maxWidth: number,
  maxLines = 2,
  mono = false,
): string[] {
  // Words keep their trailing break character ("src/", "read-"); no lookbehind,
  // which Safari before 16.4 cannot parse at all.
  const words = (
    String(text ?? "")
      .trim()
      .match(/[^\s/\-_.:]*[\s/\-_.:]?/g) || []
  ).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  const push = (s: string) => lines.push(s.trimEnd());
  for (const word of words) {
    // One line past the limit proves the text is cut; stop measuring there
    // (an agent may paste a 10 kB token).
    if (lines.length > maxLines) break;
    if (textWidth(line + word, size, mono) <= maxWidth) {
      line += word;
      continue;
    }
    if (line) push(line);
    line = "";
    // A single word wider than the line: hard-break it at the longest prefix
    // that fits, measured forward and never inside a surrogate pair.
    let rest = word;
    while (lines.length <= maxLines && textWidth(rest, size, mono) > maxWidth) {
      let cut = 0;
      let units = 0;
      for (const ch of rest) {
        const u = charUnits(ch, mono);
        if (cut > 0 && Math.ceil((units + u) * size) > maxWidth) break;
        units += u;
        cut += ch.length;
      }
      push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    line = rest;
  }
  if (line) push(line);
  if (lines.length <= maxLines) return lines.length ? lines : [""];
  const kept = lines.slice(0, maxLines);
  let last = Array.from(kept[maxLines - 1]);
  while (last.length && textWidth(`${last.join("")}…`, size, mono) > maxWidth) last.pop();
  kept[maxLines - 1] = `${last.join("").trimEnd()}…`;
  return kept;
}

/** A parsed OpenUI element: a component call with its props. */
interface ElementLike {
  statementId?: string;
  props: Record<string, unknown>;
}

const isElement = (v: unknown): v is ElementLike =>
  !!v && typeof v === "object" && "props" in v && !!v.props && typeof v.props === "object";
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  (list as readonly unknown[]).includes(v);

/**
 * Parsed props of Architecture(nodes, edges, groups?, direction?) → model.
 * Ids are statement names; inline (unnamed) nodes, edges and groups get
 * synthetic ids and are not separate click targets.
 */
export function buildModel(props: ArchitectureInput | null | undefined): Model {
  const problems: string[] = [];
  const nodes = new Map<string, ModelNode>();
  const seenEls = new Map<ElementLike, string>();
  let anon = 0;

  const addNode = (el: unknown): string | null => {
    if (!isElement(el)) return null;
    const seen = seenEls.get(el);
    if (seen !== undefined) return seen;
    const id = el.statementId || `_node${anon++}`;
    if (!nodes.has(id)) {
      const p = el.props;
      const label = str(p.label).trim() || id;
      nodes.set(id, {
        id,
        named: !!el.statementId,
        label,
        kind: oneOf(NODE_KINDS, p.kind) ? p.kind : "backend",
        detail: str(p.detail).trim(),
        tag: str(p.tag).trim(),
        tone: oneOf(NODE_TONES, p.tone) ? p.tone : "",
        row:
          typeof p.row === "number" && Number.isInteger(p.row) && p.row > 0
            ? Math.min(p.row, 200)
            : null,
      });
    }
    seenEls.set(el, id);
    return id;
  };

  for (const el of Array.isArray(props?.nodes) ? props.nodes : []) addNode(el);

  const edges: ModelEdge[] = [];
  const edgeIds = new Set<string>();
  for (const el of Array.isArray(props?.edges) ? props.edges : []) {
    if (!isElement(el)) continue;
    const id = el.statementId || `_edge${anon++}`;
    if (edgeIds.has(id)) continue;
    const from = addNode(el.props.from);
    const to = addNode(el.props.to);
    if (!from || !to) continue; // the parser already reports the missing end
    edgeIds.add(id);
    edges.push({
      id,
      named: !!el.statementId,
      from,
      to,
      label: str(el.props.label).trim(),
      style: oneOf(EDGE_STYLES, el.props.style) ? el.props.style : "solid",
      tone: oneOf(EDGE_TONES, el.props.tone) ? el.props.tone : "",
    });
  }

  const groups: ModelGroup[] = [];
  const groupIds = new Set<string>();
  for (const el of Array.isArray(props?.groups) ? props.groups : []) {
    if (!isElement(el)) continue;
    const id = el.statementId || `_group${anon++}`;
    if (groupIds.has(id)) continue;
    const members = [
      ...new Set(
        (Array.isArray(el.props.members) ? el.props.members : [])
          .map(addNode)
          .filter((m): m is string => !!m),
      ),
    ];
    if (!members.length) continue;
    groupIds.add(id);
    groups.push({
      id,
      named: !!el.statementId,
      label: str(el.props.label).trim(),
      kind: oneOf(GROUP_KINDS, el.props.kind) ? el.props.kind : "region",
      members,
    });
  }

  nestGroups(groups, problems);
  const direction = oneOf(DIRECTIONS, props?.direction) ? props.direction : "auto";
  return { nodes: [...nodes.values()], edges, groups, direction, problems };
}

/**
 * Groups must form a tree for drawing. Each group's parent is the smallest
 * group that contains all its members; each node sits in the smallest group
 * that lists it. Groups that overlap without nesting are reported.
 */
function nestGroups(groups: ModelGroup[], problems: string[]): void {
  const bySize = [...groups].sort((a, b) => a.members.length - b.members.length);
  for (const g of bySize) {
    const set = new Set(g.members);
    g.parent =
      bySize.find(
        (o) =>
          o !== g &&
          o.members.length >= g.members.length &&
          bySize.indexOf(o) > bySize.indexOf(g) &&
          g.members.every((m) => o.members.includes(m)),
      )?.id ?? null;
    g.memberSet = set;
  }
  const owner = new Map<string, string>();
  for (const g of bySize) {
    for (const m of g.members) {
      if (!owner.has(m)) owner.set(m, g.id);
      else {
        let first = groups.find((x) => x.id === owner.get(m)) as ModelGroup;
        if (!isAncestor(groups, g.id, first.id)) {
          // Name the outermost group around the first that does not contain g:
          // that is the one g really crosses.
          for (
            let up = groups.find((x) => x.id === first.parent);
            up;
            up = groups.find((x) => x.id === up?.parent)
          ) {
            const set = up.memberSet as Set<string>;
            if (g.members.every((x) => set.has(x))) break;
            first = up;
          }
          problems.push(
            `Groups ${first.named ? first.id : `"${first.label}"`} and ${g.named ? g.id : `"${g.label}"`} share ${m} but neither contains the other; it is drawn in the first. Nest one group inside the other or remove ${m} from one.`,
          );
        }
      }
    }
  }
  for (const g of groups) g.directMembers = g.members.filter((m) => owner.get(m) === g.id);
}

function isAncestor(groups: ModelGroup[], ancestorId: string, id: string): boolean {
  let cur = groups.find((g) => g.id === id);
  while (cur?.parent) {
    if (cur.parent === ancestorId) return true;
    const parent: string = cur.parent;
    cur = groups.find((g) => g.id === parent);
  }
  return false;
}

/** Detail text: up to two monospace lines; "\n" forces a break. */
export function detailLinesFor(detail: string, width: number): string[] {
  if (!detail) return [];
  const parts = detail
    .split("\n")
    .map((t) => t.trim())
    .filter(Boolean);
  const lines: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (lines.length === 2) {
      // More text than two lines: fold the rest into the last line, cut.
      const last = (lines.pop() ?? "").replace(/…$/, "");
      lines.push(wrapText(`${last} ${parts.slice(i).join(" ")}`, SIZES.detail, width, 1, true)[0]);
      break;
    }
    lines.push(...wrapText(parts[i], SIZES.detail, width, 2 - lines.length, true));
  }
  return lines;
}

/**
 * Size a node box from its text: a tag chip row (when tagged), label (≤2
 * lines), detail (≤2 lines). Everything stays inside the box, so a chip never
 * covers an arrowhead. `forceWidth` stretches the box (lanes fill a column).
 */
export function sizeNode(node: ModelNode, forceWidth = 0): NodeSize {
  const { label, detail, tag, nodeMinW, nodeMaxW, padX, icon } = SIZES;
  // A risk glyph shares the first label line when there is no tag row.
  const glyph = node.tone === "danger" && !node.tag ? 20 : 0;
  const natural = Math.max(
    textWidth(node.label, label) + icon + 6 + glyph,
    ...String(node.detail || "")
      .split("\n")
      .map((t) => textWidth(t.trim(), detail, true)),
    // With a tag, the risk glyph sits beside the chip in the tag row.
    node.tag ? textWidth(node.tag, tag) + 14 + (node.tone === "danger" ? 18 : 0) : 0,
  );
  const width = forceWidth || Math.min(nodeMaxW, Math.max(nodeMinW, natural + padX * 2));
  const labelLines = wrapText(node.label, label, width - padX * 2 - icon - 6 - glyph, 2);
  const detailLines = detailLinesFor(node.detail, width - padX * 2);
  const tagLine = node.tag ? wrapText(node.tag, tag, width - padX * 2 - 14, 1)[0] : "";
  const tagRow = tagLine ? SIZES.tagRow : 0;
  const height =
    16 +
    tagRow +
    labelLines.length * 17 +
    detailLines.length * 15 +
    (detailLines.length ? 1 : 0) +
    8;
  return { width, height, labelLines, detailLines, tagLine, tagRow };
}

/** An edge label: up to two lines, so a sentence does not widen the whole diagram. */
export function sizeEdgeLabel(label: string): EdgeLabelSize | null {
  if (!label) return null;
  const lines = wrapText(label, SIZES.edge, SIZES.edgeMaxW - 12, 2);
  const width = Math.max(...lines.map((l) => textWidth(l, SIZES.edge))) + 12;
  return { lines, width, height: 6 + lines.length * 13 };
}

/** What `keepListedOrder` reads of dagre's layering graph (dagre's own types do not resolve under NodeNext). */
interface Layering {
  nodes(): string[];
  node(v: string): { rank?: number; order?: number };
}

/**
 * dagre breaks a tie between two nodes of a rank (no crossing either way) by
 * putting the one added later first, so steps that fan in or out of one step
 * come out in reverse of the order they were written. Reversing every rank
 * keeps every crossing (two edges cross exactly when their ends swap sides),
 * so after dagre orders the ranks, flip them all when that puts more pairs of
 * nodes in the order of `listed`.
 */
function keepListedOrder(listed: Map<string, number>) {
  return (g: Layering, order: (g: Layering) => void): void => {
    order(g);
    const ranks: string[][] = [];
    for (const v of g.nodes()) {
      const { rank, order: at } = g.node(v);
      if (rank !== undefined && at !== undefined) (ranks[rank] ??= [])[at] = v;
    }
    let inOrder = 0;
    for (const rank of ranks) {
      const at = (rank ?? []).flatMap((v) => listed.get(v) ?? []);
      for (let i = 0; i < at.length; i++)
        for (let j = i + 1; j < at.length; j++) inOrder += at[i] < at[j] ? 1 : -1;
    }
    if (inOrder >= 0) return;
    for (const rank of ranks) rank?.forEach((v, i) => (g.node(v).order = rank.length - 1 - i));
  };
}

/**
 * Dagre layout of a model. `size` sizes a node's box (Architecture's boxes by
 * default; Flowchart and StateMachine pass their shapes'). `mirror` lets
 * `keepListedOrder` flip the ranks; Tree and OrgChart turn it off, as their
 * links already put each family in list order.
 */
export function runLayout(
  model: Model,
  rankdir: "LR" | "TB",
  size: (node: ModelNode) => NodeSize = sizeNode,
  mirror = true,
): Layout {
  const g = new dagre.graphlib.Graph({ compound: true, multigraph: true });
  g.setGraph({
    rankdir,
    nodesep: rankdir === "LR" ? 26 : 34,
    ranksep: rankdir === "LR" ? 46 : 42,
    edgesep: 14,
    marginx: 18,
    marginy: 14,
  });
  g.setDefaultEdgeLabel(() => ({}));
  const boxes = new Map<string, NodeSize>();
  for (const n of model.nodes) {
    const box = size(n);
    boxes.set(n.id, box);
    g.setNode(n.id, { width: box.width, height: box.height });
  }
  for (const grp of model.groups) g.setNode(`group:${grp.id}`, {});
  for (const grp of model.groups) {
    if (grp.parent) g.setParent(`group:${grp.id}`, `group:${grp.parent}`);
    for (const m of grp.directMembers ?? []) g.setParent(m, `group:${grp.id}`);
  }
  const labels = new Map(model.edges.map((e) => [e.id, sizeEdgeLabel(e.label)]));
  for (const e of model.edges) {
    const lb = labels.get(e.id);
    g.setEdge(e.from, e.to, lb ? { width: lb.width, height: lb.height, labelpos: "c" } : {}, e.id);
  }
  // A graph with groups keeps dagre's order: border nodes must stay outside their members.
  const listed = new Map(model.nodes.map((n, i) => [n.id, i]));
  dagre.layout(g, mirror && !model.groups.length ? { customOrder: keepListedOrder(listed) } : {});

  const nodes: LaidOutNode[] = model.nodes.map((n) => {
    const p = g.node(n.id);
    const box = boxes.get(n.id) as NodeSize;
    return { ...n, ...box, x: p.x - box.width / 2, y: p.y - box.height / 2 };
  });
  const edges: LaidOutEdge[] = model.edges.map((e) => {
    const d: Partial<EdgeLabel> = g.edge({ v: e.from, w: e.to, name: e.id }) || {};
    const lb = labels.get(e.id);
    return {
      ...e,
      points: (d.points || []).map((pt: Point) => ({ x: pt.x, y: pt.y })),
      labelBox: lb
        ? {
            cx: d.x as number,
            cy: d.y as number,
            width: lb.width,
            height: lb.height,
            lines: lb.lines,
          }
        : null,
    };
  });
  const groups: LaidOutGroup[] = model.groups.map((grp) => {
    const p: Partial<NodeLabel> = g.node(`group:${grp.id}`) || {};
    const width = p.width ?? 0;
    // The label chip sits on the frame's top edge; it never runs past the frame.
    const labelLine = grp.label
      ? wrapText(grp.label, SIZES.group, Math.max(24, width - 24 - 14), 1)[0]
      : "";
    return {
      ...grp,
      labelLine,
      x: (p.x ?? 0) - width / 2,
      y: (p.y ?? 0) - (p.height ?? 0) / 2,
      width,
      height: p.height ?? 0,
    };
  });
  const gr = g.graph();
  let width = Math.ceil(gr.width || 0);
  let height = Math.ceil(gr.height || 0);
  // dagre reserves a spot for each self-loop's label next to its node (to the
  // right going down, below going across, where no other edge attaches) but
  // returns unusable points. Draw each loop as an arc reaching to its label.
  for (const e of edges) {
    if (e.from !== e.to) continue;
    const n = nodes.find((x) => x.id === e.from) as LaidOutNode;
    const d: Partial<EdgeLabel> = g.edge({ v: e.from, w: e.to, name: e.id }) || {};
    const r = n.x + n.width;
    const b = n.y + n.height;
    const cx = n.x + n.width / 2;
    const cy = n.y + n.height / 2;
    const placed = Number.isFinite(d.x) && Number.isFinite(d.y);
    const dx = d.x as number;
    const dy = d.y as number;
    if (rankdir === "TB") {
      const lx = placed ? dx : r + 30 + (e.labelBox ? e.labelBox.width / 2 : 0);
      const reach = Math.max(r + 18, e.labelBox ? lx - e.labelBox.width / 2 - 3 : lx);
      const y1 = cy - n.height * 0.22;
      const y2 = cy + n.height * 0.22;
      e.points = [
        { x: r, y: y1 },
        { x: reach, y: y1 - 8 },
        { x: reach, y: y2 + 8 },
        { x: r, y: y2 },
      ];
      if (e.labelBox)
        e.labelBox = { ...e.labelBox, cx: Math.max(lx, reach + 3 + e.labelBox.width / 2), cy };
    } else {
      const ly = placed ? dy : b + 30 + (e.labelBox ? e.labelBox.height / 2 : 0);
      const reach = Math.max(b + 16, e.labelBox ? ly - e.labelBox.height / 2 - 3 : ly);
      const spread = Math.min(30, n.width * 0.3);
      e.points = [
        { x: cx - spread, y: b },
        { x: cx - spread - 8, y: reach },
        { x: cx + spread + 8, y: reach },
        { x: cx + spread, y: b },
      ];
      if (e.labelBox)
        e.labelBox = { ...e.labelBox, cx, cy: Math.max(ly, reach + 3 + e.labelBox.height / 2) };
    }
    const xs = e.points.map((p) => p.x);
    const ys = e.points.map((p) => p.y);
    if (e.labelBox) {
      xs.push(e.labelBox.cx + e.labelBox.width / 2);
      ys.push(e.labelBox.cy + e.labelBox.height / 2);
    }
    width = Math.max(width, Math.ceil(Math.max(...xs) + 12));
    height = Math.max(height, Math.ceil(Math.max(...ys) + 10));
  }
  return { rankdir, nodes, edges, groups, width, height };
}

// Text shown at less than this fraction of its size starts to be hard to read.
export const LEGIBLE_SCALE = 0.85;

/** A lanes diagram too wide for the usual page column: the page widens for it. */
export function wantsWidePage(model: Model): boolean {
  return (
    model.direction === "lanes" && lanesPlanWidth(model) * LEGIBLE_SCALE > DEFAULT_TARGET_WIDTH
  );
}

/** Fraction of natural size a layout is drawn at in `targetWidth`. */
export function scaleAt(layout: { width: number }, targetWidth = DEFAULT_TARGET_WIDTH): number {
  return Math.min(1, targetWidth / Math.max(1, layout.width));
}

/**
 * Lay out a model. direction "right" or "down" forces it. "auto" keeps
 * left-to-right while its text stays legible at `targetWidth`, otherwise
 * top-to-bottom (a long page is cheap to scroll; shrunken text is not), and
 * when neither is legible, top-to-bottom unless left-to-right shrinks clearly
 * less. So the same diagram can run across on a desktop and down on a phone.
 */
export function layoutModel(model: Model, targetWidth = DEFAULT_TARGET_WIDTH): Layout | null {
  if (!model.nodes.length) return null;
  if (model.direction === "right") return runLayout(model, "LR");
  if (model.direction === "down") return runLayout(model, "TB");
  // Lanes: columns on a desktop (shrunk to the legible scale, then scrolled);
  // on a narrow screen that cannot hold them, the same lanes stacked as bands.
  // Decided from the unrouted width, so a phone never routes the columns.
  const planned = model.direction === "lanes" ? lanesPlanWidth(model) : 0;
  if (planned) {
    if (planned * LEGIBLE_SCALE <= targetWidth || targetWidth >= LANES_SCROLL_WIDTH)
      return runLanes(model);
    return runStackedLanes(model, targetWidth);
  }
  const lr = runLayout(model, "LR");
  if (scaleAt(lr, targetWidth) >= LEGIBLE_SCALE) return lr;
  const tb = runLayout(model, "TB");
  if (scaleAt(tb, targetWidth) >= LEGIBLE_SCALE) return tb;
  // Neither fits: top-to-bottom unless left-to-right is clearly larger. Down
  // keeps each group in fewer ranks, so zones stay compact instead of
  // stretching into bands across the diagram.
  return scaleAt(lr, targetWidth) > scaleAt(tb, targetWidth) * 1.1 ? lr : tb;
}

/**
 * What `check` can tell an author without a browser: model problems (groups
 * that cross) and layouts that will not come out as written on a laptop.
 */
export function architectureNotes(props: ArchitectureInput | null | undefined): ArchitectureNote[] {
  const model = buildModel(props);
  const notes: ArchitectureNote[] = model.problems.map((message) => ({
    code: "architecture",
    message,
  }));
  if (!model.nodes.length) return notes;
  const layoutNote = (message: string) => notes.push({ code: "architecture-layout", message });
  if (model.direction === "lanes") {
    const lanes = runLanes(model);
    if (!lanes)
      layoutNote(
        'direction "lanes" needs Groups (each top-level Group is a column); without any it lays out as auto.',
      );
    else if (scaleAt(lanes, LANES_TARGET_WIDTH) < LEGIBLE_SCALE)
      layoutNote(
        `These lanes need about ${lanes.width}px; a laptop page gives about ${LANES_TARGET_WIDTH}px, so they scroll sideways there (narrow screens stack them as bands). To fit: fewer lanes, fewer boxes side by side, shorter edge labels.`,
      );
  } else {
    // Not lanes and not empty: always a dagre layout.
    const l = layoutModel(model, DEFAULT_TARGET_WIDTH) as Layout;
    if (scaleAt(l, DEFAULT_TARGET_WIDTH) < LEGIBLE_SCALE) {
      const forced = model.direction === "right" || model.direction === "down";
      const auto = forced
        ? (layoutModel({ ...model, direction: "auto" }, DEFAULT_TARGET_WIDTH) as Layout)
        : l;
      const advice =
        forced && scaleAt(auto, DEFAULT_TARGET_WIDTH) >= LEGIBLE_SCALE
          ? "Leave direction out (auto) to fit the page."
          : 'To fit: split it into smaller diagrams, or use direction "lanes" if it divides into owners or tiers.';
      layoutNote(
        `${forced ? `direction "${model.direction}" makes this` : "This diagram is"} about ${l.width}px wide, more than the page gives (about ${DEFAULT_TARGET_WIDTH}px), so it scrolls sideways. ${advice}`,
      );
    }
  }
  return notes;
}

/** d3 curveBasis through dagre's points, so edges read as smooth curves. */
export function edgePath(points: Point[]): string {
  if (!points.length) return "";
  const f = (n: number) => Math.round(n * 10) / 10;
  if (points.length < 3)
    return `M${f(points[0].x)},${f(points[0].y)}L${f(points[points.length - 1].x)},${f(points[points.length - 1].y)}`;
  let [x0, y0] = [points[0].x, points[0].y];
  let [x1, y1] = [points[1].x, points[1].y];
  let d = `M${f(x0)},${f(y0)}L${f((5 * x0 + x1) / 6)},${f((5 * y0 + y1) / 6)}`;
  for (let i = 2; i < points.length; i++) {
    const { x, y } = points[i];
    d += `C${f((2 * x0 + x1) / 3)},${f((2 * y0 + y1) / 3)} ${f((x0 + 2 * x1) / 3)},${f((y0 + 2 * y1) / 3)} ${f((x0 + 4 * x1 + x) / 6)},${f((y0 + 4 * y1 + y) / 6)}`;
    [x0, y0, x1, y1] = [x1, y1, x, y];
  }
  d += `C${f((2 * x0 + x1) / 3)},${f((2 * y0 + y1) / 3)} ${f((x0 + 2 * x1) / 3)},${f((y0 + 2 * y1) / 3)} ${f(x1)},${f(y1)}`;
  return d;
}
