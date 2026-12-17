// Annotation layer that runs inside the artifact frame during review.
// Every rendered statement is wrapped in [data-oui-id]; pointing at anything
// resolves to the innermost named statement, so feedback lands on a line the
// agent can edit directly.
import type { StatementMap } from "../shared/statements.ts";

/** One statement on the way from the root to the clicked one. */
export interface PathEntry {
  id: string;
  component: string;
}

/** What points inside a statement: a marked part, or a table cell's column and row. */
export interface AnnotationDetail {
  part?: string | null;
  column?: string;
  row?: string;
  rowIndex?: number;
}

/** What the annotator queues for the agent. */
export interface AnnotationItem {
  kind: "annotation";
  target: string;
  component: string;
  path: string[];
  note: string;
  selection?: string;
  excerpt?: string;
  detail?: AnnotationDetail;
}

/** A text change the reviewer kept: `old` became `new` in the block the detail points at (a table cell's column and row), inside `target`. */
export interface EditItem {
  kind: "edit";
  target: string;
  component: string;
  path: string[];
  detail?: AnnotationDetail;
  old: string;
  new: string;
}

/**
 * Messages the annotator posts to the chrome. For presence: `focus` is the statement this viewer
 * clicked, `writing` whether the note box has the keyboard.
 */
export type AnnotatorMessage =
  | { type: "annotate"; item: AnnotationItem }
  | { type: "focus"; id: string }
  | { type: "writing"; on: boolean }
  | { type: "toggle-mode" }
  | { type: "history"; id: string }
  | { type: "note-action"; action: NoteAction; id: string }
  | { type: "edit"; item: EditItem }
  // A part a link brought forward, at this page height: the chrome scrolls it into view when the frame is as tall as its page.
  | { type: "show"; top: number; height: number }
  // Ctrl/Cmd+K inside the frame, for the owner's quick switcher (only after init said the chrome has one).
  | { type: "quick-switch" }
  // Ctrl/Cmd+B inside the frame, for austere cloud's sidebar (same condition); the local hub's top bar has nothing to toggle.
  | { type: "toggle-sidebar" }
  // A key the hub's focused card answers (only after init asked for them): Ctrl/Cmd+1-4 (Alt/Option+1-4 come as these) and Ctrl/Cmd+Enter, and J, K,
  // R and Esc when nothing on the page takes them.
  | { type: "card-key"; key: string; mod: boolean };

/** Where a note stands, as the chrome sends it. A `done` or `discarded` note is not drawn. */
export type NoteStatus =
  | "queued"
  | "sending"
  | "held"
  | "sent"
  | "seen"
  | "working"
  | "done"
  | "discarded";

/** A note from the chrome's log: the statement, the piece of it (what AnnotationDetail names), and what the log shows. */
export interface NoteMark {
  id: string;
  target: string;
  piece?: { part?: string; row?: string; rowIndex?: number; column?: string };
  quote?: string;
  note: string;
  author?: string;
  status: NoteStatus;
  /** Still in the review page's queue: only those offer Edit and Delete. */
  queued: boolean;
  /** An edit of the page's text, shown in place until the agent's next version: the text it changed and what it became. */
  edit?: { old: string; new: string };
}

/** What a callout button asks the review page for; it owns the queue. */
export type NoteAction = "edit" | "delete" | "show";

// ── Edit mode helpers ──
// Prose only: headings, paragraphs, list items, table cells, labels and button text inside a named statement.
const EDIT_BLOCK = "h1,h2,h3,h4,h5,h6,p,li,td,th,label,button,dt,dd,figcaption";
// A component's own control (a table heading's sort button): not the author's text.
const EDIT_CONTROL = "[data-austere-control]";
// Code, diffs, file trees, charts and diagrams (SVG) are not prose; a marked part is one of those.
const EDIT_DENY = `pre,code,svg,canvas,[contenteditable],[data-austere-part],${EDIT_CONTROL},[data-oui-c='Diff'],[data-oui-c='FileTree'],[data-oui-c='CodeBlock'],[data-oui-c$='Chart']`;
// A block that holds another block or a control (a list item with a list, a cell with a component) is not one piece of
// text. The component's own control beside the text does not count: a heading with a sort button is still its label.
const EDIT_INSIDE = `:is(ul,ol,table,pre,p,h1,h2,h3,h4,h5,h6,li,button,input,select,textarea,[data-oui-id]):not(${EDIT_CONTROL})`;

/** Text as the reviewer reads it: whitespace runs are one space. */
const squash = (t: string | null | undefined) =>
  String(t ?? "")
    .replace(/\s+/g, " ")
    .trim();

/** The block of text under `el` that Edit may change, and the statement it belongs to; null for anything else. */
function editableAt(el: Element): { block: HTMLElement; target: Element } | null {
  const block = el.closest<HTMLElement>(EDIT_BLOCK);
  const target = block?.closest("[data-oui-id]");
  if (
    !block ||
    !target ||
    el.closest(EDIT_DENY) ||
    block.closest(EDIT_DENY) ||
    block.querySelector(EDIT_INSIDE) ||
    !squash(block.textContent)
  )
    return null;
  return { block, target };
}

/** The backend's limit on an edit's text (`usableItem`): longer ones are dropped there. */
const EDIT_MAX = 20_000;

/**
 * Another editable block in the same statement with the same text and the same piece (a cell's row and column tell
 * cells apart): the agent and a reload could not tell which one was changed. shortcut: no ordinal in `detail`, which needs a backend change.
 */
function twinOf(el: HTMLElement, old: string): boolean {
  const hit = editableAt(el);
  if (!hit) return false;
  const piece = JSON.stringify(detailOf(hit.target, el) ?? null);
  return Array.from(hit.target.querySelectorAll<HTMLElement>(EDIT_BLOCK)).some(
    (b) =>
      b !== el &&
      editableAt(b)?.target === hit.target &&
      squash(b.textContent) === old &&
      JSON.stringify(detailOf(hit.target, b) ?? null) === piece,
  );
}

/**
 * A block whose children this frame replaced with text. `original` are the page's own nodes, kept out of the page,
 * untouched, to put back. `controls` are the block's own controls (EDIT_CONTROL), which stay in the block after the
 * text, each with the place it came from.
 */
interface Swap {
  id: string;
  el: Element;
  original: Node[];
  node: Text;
  controls?: { el: Element; parent: Node; next: Node | null }[];
}

interface EditSession {
  el: HTMLElement;
  original: Node[];
  old: string;
  item: Omit<EditItem, "old" | "new">;
}

function swapText(el: Element, text: string): Pick<Swap, "original" | "node" | "controls"> {
  const original = Array.from(el.childNodes);
  const controls = Array.from(el.querySelectorAll(EDIT_CONTROL), (c) => ({
    el: c,
    parent: c.parentNode as Node,
    next: c.nextSibling,
  }));
  const node = document.createTextNode(text);
  // The same nodes, so they keep working: a heading that shows an edit can still be sorted.
  el.replaceChildren(node, ...controls.map((c) => c.el));
  return { original, node, controls };
}

/** Puts a swapped block's own nodes back, its controls first, each where it was (last first: one may sit before another). */
function unswap(s: Pick<Swap, "el" | "original" | "controls">): void {
  for (const c of [...(s.controls ?? [])].reverse()) c.parent.insertBefore(c.el, c.next);
  s.el.replaceChildren(...s.original);
}

/** Ids of the statements that reference `id` (shared/statements.ts referencesTo). */
export type RefsTo = (map: StatementMap, id: string) => string[];

export interface AnnotatorOptions {
  post: (msg: AnnotatorMessage) => void;
  lookup?: () => [StatementMap, RefsTo];
}

export interface Annotator {
  /** `readOnly`: the viewer can no longer write, so a note being typed joins the queue instead of going away. */
  setMode(next: unknown, readOnly?: boolean): void;
  /** Whether Ctrl/Cmd+K and Ctrl/Cmd+B in the frame go to the chrome (the owner's quick switcher, austere cloud's sidebar) instead of the browser. */
  setQuickSwitch(on: boolean): void;
  /** Whether the hub's focused card keys go to the chrome (`card-key`). */
  setCardKeys(on: boolean): void;
  /** How many revisions changed each statement (the owner's history); a statement with earlier versions gets a History button in its popover. */
  setHistory(counts: Record<string, number>): void;
  /** The notes the chrome's log shows: each part with a note is outlined, and hovering it opens its notes. */
  setNotes(notes: NoteMark[]): void;
  /**
   * Puts back the text of every edit shown in place (a new version of the page is coming). A block being typed in
   * stays when `keepTyping`: the new version only adds statements, so no block on the page changes.
   */
  clearEdits(keepTyping?: boolean): void;
  /** The reviewer is in the middle of something: typing in a block, a note popover open, or text selected. */
  busy(): boolean;
  /** Statements drawn as placeholders (not written yet): they cannot be pointed at, annotated or edited. */
  setPlaceholders(ids: string[]): void;
  flash(ids: string[], tone?: string, map?: StatementMap, refsTo?: RefsTo): Element[];
  /** Scrolls to the statement and, unless `flash` is false, flashes it. */
  reveal(id: string, map?: StatementMap, refsTo?: RefsTo, flash?: boolean): boolean;
  /** `card`: a link in the hub's focused card, which also opens the folds around a part and has the chrome scroll it into view. */
  highlight(ids: string[], scroll?: boolean, card?: boolean): number;
  focus(marks: FocusMark[]): void;
}

/** Another viewer's last click (presence): outlined in their colour, labelled with their name. */
export interface FocusMark {
  statement: string;
  name: string;
  /** `#rrggbb`. */
  colour: string;
}

interface Point {
  x: number;
  y: number;
}

/** Where to open the popover: the statement, the element pointed at, and any selected text. */
interface OpenRequest {
  target: Element;
  el: Element;
  selection?: string;
  point: Point;
}

interface Draft {
  /**
   * The innermost statement clicked, the piece of it the box outlined (pieceOf), how to find that
   * piece again after a re-render, and its label as the note's detail names it.
   */
  target: Element;
  piece: Element | null;
  relocate: ((target: Element) => Element | null) | null;
  pieceLabel: string;
  targetId: string;
  component: string;
  path: PathEntry[];
  selection?: string;
  excerpt?: string;
  detail?: AnnotationDetail;
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** How far an outline stands out from its part on each side. */
interface Pads {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const OUTLINE_PAD = 4;
const FULL_PAD: Pads = {
  left: OUTLINE_PAD,
  top: OUTLINE_PAD,
  right: OUTLINE_PAD,
  bottom: OUTLINE_PAD,
};
/** The clear space kept between two neighbouring outlines. */
const OUTLINE_GAP = 2;

/**
 * Each outline stands OUTLINE_PAD out from its part, except where a neighbour is closer than two pads: there the
 * two share the gap, keeping OUTLINE_GAP clear (pulling in past the part's edge where parts touch), so neighbouring
 * outlines never overlap or share a line. A part inside another
 * (a cell in its table) is not a neighbour; its outline nests.
 */
export function outlinePads(boxes: Box[]): Pads[] {
  return boxes.map((a, i) => {
    const pad = { ...FULL_PAD };
    const [aR, aB] = [a.left + a.width, a.top + a.height];
    boxes.forEach((b, j) => {
      if (i === j) return;
      const [bR, bB] = [b.left + b.width, b.top + b.height];
      // Within reach: two full pads plus the clear gap.
      const reach = 2 * OUTLINE_PAD + OUTLINE_GAP;
      const overlapX = a.left < bR + reach && b.left < aR + reach;
      const overlapY = a.top < bB + reach && b.top < aB + reach;
      if (!overlapX || !overlapY) return;
      // Parts that touch get outlines pulled just inside them, so two lines never share a pixel.
      const share = (gap: number) =>
        Math.max(-OUTLINE_GAP, Math.min(OUTLINE_PAD, (gap - OUTLINE_GAP) / 2));
      // b beside a (they share rows): pull in the facing side.
      if (a.top < bB && b.top < aB) {
        if (b.left >= aR) pad.right = Math.min(pad.right, share(b.left - aR));
        else if (bR <= a.left) pad.left = Math.min(pad.left, share(a.left - bR));
      }
      // b above or below a (they share columns).
      if (a.left < bR && b.left < aR) {
        if (b.top >= aB) pad.bottom = Math.min(pad.bottom, share(b.top - aB));
        else if (bB <= a.top) pad.top = Math.min(pad.top, share(a.top - bB));
      }
    });
    return pad;
  });
}

// Where a key is the field's own (Enter, Esc): typing in a form field or a block being edited.
const TYPING = "input,select,textarea,[contenteditable]";

const INTERACTIVE = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "label",
  "summary",
  "[contenteditable='']",
  "[contenteditable='true']",
  // A card's openable picture (pictures.ts) is a button, and still a part to note.
  "[role=button]:not([data-austere-picture])",
  "[role=checkbox]",
  "[role=radio]",
  "[role=tab]",
  "[role=switch]",
  "[role=option]",
  "[role=slider]",
  "[role=combobox]",
  "[role=listbox]",
  "[role=menuitem]",
  "[role=menuitemcheckbox]",
  "[role=menuitemradio]",
  "[role=treeitem]",
  "[role=gridcell] input",
].join(",");

const UI_ATTR = "data-austere-ui";

function clip(text: string | null | undefined, max: number): string {
  const t = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

/**
 * The client box of an element. A shape inside an SVG is measured from its geometry (getBBox
 * through getScreenCTM): Firefox's getBoundingClientRect, and a Range over its contents, count a
 * nested <svg> (a diagram node's icon) far wider than it draws, so the box ran off the node.
 */
function clientRect(el: Element): DOMRect {
  if (el instanceof SVGGraphicsElement && el.ownerSVGElement) {
    const m = el.getScreenCTM();
    let b: DOMRect | null = null;
    try {
      b = el.getBBox();
    } catch {
      // Not rendered: Firefox throws where Chromium returns an empty box.
    }
    if (m && b) {
      const corners = [
        new DOMPoint(b.x, b.y),
        new DOMPoint(b.x + b.width, b.y),
        new DOMPoint(b.x, b.y + b.height),
        new DOMPoint(b.x + b.width, b.y + b.height),
      ].map((p) => p.matrixTransform(m));
      const xs = corners.map((p) => p.x);
      const ys = corners.map((p) => p.y);
      const [left, top] = [Math.min(...xs), Math.min(...ys)];
      return new DOMRect(left, top, Math.max(...xs) - left, Math.max(...ys) - top);
    }
  }
  return el.getBoundingClientRect();
}

export function boxOf(node: Element): DOMRect {
  if (node instanceof SVGGraphicsElement && node.ownerSVGElement) return clientRect(node);
  const r = document.createRange();
  r.selectNodeContents(node);
  const rect = r.getBoundingClientRect();
  if (rect.width || rect.height) return rect;
  return node.getBoundingClientRect();
}

/** A statement element's name and component: every [data-oui-id] element carries both attributes. */
function statementOf(el: Element): PathEntry {
  return {
    id: el.getAttribute("data-oui-id") as string,
    component: el.getAttribute("data-oui-c") as string,
  };
}

function pathOf(target: Element): PathEntry[] {
  const path: PathEntry[] = [];
  for (
    let n: Element | null | undefined = target;
    n;
    n = n.parentElement?.closest("[data-oui-id]")
  ) {
    path.unshift(statementOf(n));
  }
  return path;
}

/**
 * What el is pointed at as. A component may draw a stand-in apart from a part to widen where it can
 * be pointed at (a Drawing's padded click box, a grip along a line), naming the part's DOM id in
 * data-austere-for: it acts as that part everywhere, so a part has one element to outline and quote.
 */
function standIn(el: Element): Element {
  const id = el.closest("[data-austere-for]")?.getAttribute("data-austere-for");
  return (id && el.ownerDocument.getElementById(id)) || el;
}

/**
 * Extra precision inside a statement. Components mark sub-targets with
 * data-austere-part="<what the agent should hear>" (a diff line, a diagram
 * node, a file path); the nearest one wins and its text becomes the quote.
 * Plain tables get row/column names without any marking.
 */
function partOf(target: Element, el: Element): Element | null {
  const part = standIn(el).closest("[data-austere-part]");
  return part && target.contains(part) ? part : null;
}

/**
 * A table row's 1-based place among its table's rows; undefined for header and footer rows. A table the reader can
 * sort or filter names each row's place in the source (`data-austere-row`); any other row counts from its tbody's first.
 */
function rowIndexOf(row: Element): number | undefined {
  const body = row.parentElement;
  if (body?.tagName !== "TBODY") return undefined;
  const own = Number(row.getAttribute("data-austere-row"));
  return Number.isInteger(own) && own > 0
    ? own
    : Array.prototype.indexOf.call(body.children, row) + 1;
}

function detailOf(target: Element, el: Element): AnnotationDetail | undefined {
  const detail: AnnotationDetail = {};
  const part = partOf(target, el);
  if (part) {
    detail.part = part.getAttribute("data-austere-part");
    return detail;
  }
  const cell = el.closest("td, th");
  const row = cell?.parentElement;
  if (cell && row && target.contains(cell)) {
    const table = cell.closest("table");
    const idx = Array.prototype.indexOf.call(row.children, cell);
    const headRow = table?.querySelector("thead tr");
    const head = headRow?.children[idx];
    if (head) detail.column = clip(head.textContent, 60);
    const rowIndex = rowIndexOf(row);
    if (rowIndex) {
      const first = row.children[0];
      if (first && first !== cell) detail.row = clip(first.textContent, 60);
      detail.rowIndex = rowIndex;
    }
  }
  return Object.keys(detail).length ? detail : undefined;
}

/**
 * The innermost thing under the pointer inside its statement, which the hover box outlines
 * instead of the whole statement: a marked part (a diagram node or edge, a diff line), else a
 * table row. It is what detailOf describes, so the box shows what the note will point at.
 */
function pieceOf(target: Element, el: Element): Element | null {
  const part = partOf(target, el);
  if (part) return part;
  // A row only through one of its cells, as detailOf reads it: a row border or a selection across cells carries no row.
  const row = el.closest("td, th")?.parentElement;
  return row && target.contains(row) ? row : null;
}

/** The hover label's suffix naming the piece: the part, or the row number feedback carries. */
function pieceLabel(piece: Element | null): string {
  if (!piece) return "";
  const part = piece.getAttribute("data-austere-part");
  if (part !== null) return ` · ${clip(part, 40)}`;
  const rowIndex = rowIndexOf(piece);
  if (rowIndex) return ` · row ${rowIndex}`;
  return piece.parentElement?.tagName === "THEAD" ? " · header" : "";
}

/** Finds the same piece again inside a re-rendered statement, by its place among its kind (part values repeat). */
function relocatorOf(target: Element, piece: Element): (target: Element) => Element | null {
  const part = piece.getAttribute("data-austere-part");
  const sel = part !== null ? `[data-austere-part="${CSS.escape(part)}"]` : "tr";
  const at = Array.prototype.indexOf.call(target.querySelectorAll(sel), piece);
  return (t) => t.querySelectorAll(sel)[at] ?? null;
}

const STATUS_LABEL: Record<NoteStatus, string> = {
  queued: "Queued",
  sending: "Sending…",
  held: "Held",
  sent: "Sent",
  seen: "Seen",
  working: "Working",
  done: "Done",
  discarded: "Discarded",
};

/**
 * The piece of a statement a note points at, found again in the current render: a marked part by its value, else a
 * table cell or row by its header, first-cell text and place (the way detailOf wrote them). The statement itself when
 * the note has no piece; null when the piece is gone.
 */
function pieceFor(target: Element, piece: NoteMark["piece"]): Element | null {
  if (!piece || !Object.keys(piece).length) return target;
  if (piece.part !== undefined)
    return (
      Array.from(target.querySelectorAll("[data-austere-part]")).find(
        (p) => p.getAttribute("data-austere-part") === piece.part,
      ) ?? null
    );
  let row: Element | null = null;
  if (piece.rowIndex) {
    const all = Array.from(target.querySelectorAll("tbody > tr"));
    const rows = all.filter((r) => rowIndexOf(r) === piece.rowIndex);
    // A table that says how many rows it has (`data-austere-rows`) and shows none at this place has filtered the
    // row away: it is not on the page, and another row may share its first cell.
    const held = Number(
      target.querySelector("tbody[data-austere-rows]")?.getAttribute("data-austere-rows"),
    );
    const away = !rows.length && piece.rowIndex <= held;
    const same = (r: Element) =>
      piece.row === undefined || clip(r.children[0]?.textContent, 60) === piece.row;
    row =
      rows.find(same) ??
      // A row that moved: look for it by its first cell.
      (piece.row !== undefined && !away
        ? (Array.from(target.querySelectorAll("tbody tr")).find(same) ?? null)
        : null);
    if (!row) return null;
  }
  if (piece.column === undefined) return row;
  const column = piece.column;
  const table = (row ?? target).closest("table") ?? target.querySelector("table");
  const head = Array.from(table?.querySelector("thead tr")?.children ?? []);
  const at = head.findIndex((h) => clip(h.textContent, 60) === column);
  if (at < 0) return null;
  return (row ? row.children[at] : head[at]) ?? null;
}

/** Where the hover box's label sits: "" above it on the left (the default), or another corner. */
type LabelSpot = "" | "right" | "below" | "below-right";
const LABEL_SPOTS: LabelSpot[] = ["", "right", "below", "below-right"];
/** What the label must not sit on besides text: controls and pictures (a card's fold chevron). */
const LABEL_BLOCKERS =
  "a,button,input,select,textarea,summary,svg,img,canvas,video,[role='button']";

/** The label's box at `spot`, `w` wide: 20px tall, 2px off the box's outline, which is 4px out from the part (austere.css). */
function labelRect(box: Box, spot: LabelSpot, w: number): Box {
  return {
    left: spot.endsWith("right") ? box.left + box.width + 4 - w : box.left - 4,
    top: spot.startsWith("below") ? box.top + box.height + 4.5 : box.top - 24.5,
    width: w,
    height: 20,
  };
}

/** Whether any of el's text is drawn inside rect. */
function textIn(el: Element, rect: Box): boolean {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let n = walk.nextNode();
  for (let i = 0; n && i < 200; n = walk.nextNode(), i++) {
    if (!n.textContent?.trim()) continue;
    range.selectNodeContents(n);
    for (const r of range.getClientRects())
      if (
        r.right > rect.left &&
        r.left < rect.left + rect.width &&
        r.bottom > rect.top &&
        r.top < rect.top + rect.height
      )
        return true;
  }
  return false;
}

/** lookup() returns [statementMap, referencesTo] for the program on screen; marks resolve ids through it. */
export function createAnnotator({ post, lookup }: AnnotatorOptions): Annotator {
  let mode: "pointer" | "annotate" | "edit" = "pointer";
  // "read" from the chrome: Pointer for a viewer who cannot write, so selected text offers no note either.
  let noNotes = false;
  const root = document.createElement("div");
  root.setAttribute(UI_ATTR, "");
  root.className = "austere-ui";
  root.innerHTML = `
    <div class="austere-hover" hidden><span class="austere-hover-label"></span></div>
    <button type="button" class="austere-selbtn" hidden title="Annotate the selected text (Enter)">Annotate</button>
    <div class="austere-pop" hidden role="dialog" aria-label="Annotate">
      <div class="austere-pop-path"></div>
      <blockquote class="austere-pop-quote"></blockquote>
      <textarea rows="3" placeholder="What should change here?"></textarea>
      <div class="austere-pop-foot">
        <span class="austere-pop-hint">Enter adds it · Shift+Enter new line · Esc closes an empty note</span>
        <span class="austere-pop-actions">
          <button type="button" data-act="history" hidden></button>
          <button type="button" data-act="cancel">Cancel</button>
          <button type="button" data-act="queue" class="primary">Add to queue</button>
        </span>
      </div>
    </div>
    <div class="austere-callout" hidden role="group" aria-label="Notes on this part"></div>`;
  document.body.appendChild(root);

  // Known elements, from the markup just above.
  const hover = root.querySelector(".austere-hover") as HTMLDivElement;
  const hoverLabel = root.querySelector(".austere-hover-label") as HTMLSpanElement;
  const selBtn = root.querySelector(".austere-selbtn") as HTMLButtonElement;
  const pop = root.querySelector(".austere-pop") as HTMLDivElement;
  const popPath = root.querySelector(".austere-pop-path") as HTMLDivElement;
  const popQuote = root.querySelector(".austere-pop-quote") as HTMLQuoteElement;
  const popText = root.querySelector("textarea") as HTMLTextAreaElement;
  const popHistory = root.querySelector('[data-act="history"]') as HTMLButtonElement;
  const callout = root.querySelector(".austere-callout") as HTMLDivElement;
  let historyCounts: Record<string, number> = {};
  let quickSwitch = false;
  let cardKeys = false;
  /** History (n) for the statement the note is on: only where it has an earlier version to show. */
  function renderHistory() {
    const n = (draft && historyCounts[draft.targetId]) || 0;
    popHistory.hidden = n < 2;
    popHistory.textContent = `History (${n})`;
  }
  popText.addEventListener("focus", () => post({ type: "writing", on: true }));
  popText.addEventListener("blur", () => post({ type: "writing", on: false }));

  let draft: Draft | null = null;
  let pendingSelection: OpenRequest | null = null;
  let hoverRaf = 0;
  let lastHoverEl: EventTarget | null = null;

  const isOurs = (el: EventTarget | null) => el instanceof Element && !!el.closest(`[${UI_ATTR}]`);
  // Placeholders for statements not written yet are no one's target.
  let placeholders = new Set<string>();
  const isPlaceholder = (target: Element) =>
    placeholders.has(target.getAttribute("data-oui-id") as string);
  const targetOf = (el: EventTarget | null) => {
    const target = (el instanceof Element && el.closest("[data-oui-id]")) || null;
    return target && !isPlaceholder(target) ? target : null;
  };
  const editable = (el: Element) => {
    const hit = editableAt(el);
    return hit && !isPlaceholder(hit.target) ? hit : null;
  };

  function placeBox(box: HTMLElement, rect: Box, pad = 4) {
    box.style.left = `${rect.left - pad}px`;
    box.style.top = `${rect.top - pad}px`;
    box.style.width = `${rect.width + pad * 2}px`;
    box.style.height = `${rect.height + pad * 2}px`;
  }

  // What the hover box was last placed on: a statement, and the piece of it the box outlines
  // instead of the whole (pieceOf); layout changes re-measure it.
  let hovered: Element | null = null;
  let hoveredPiece: Element | null = null;
  let relocate: ((target: Element) => Element | null) | null = null;

  // A piece is cut to its scrollers (a long diff line, a wide diagram): the box stops at what shows,
  // and hides while the piece is scrolled out of sight rather than growing to the whole statement.
  function placeHoverOn(target: Element, piece: Element | null) {
    const box = piece ? visibleBox(piece) : boxOf(target);
    hover.style.visibility = box ? "" : "hidden";
    if (!box) return;
    placeBox(hover, box);
    placeLabel(piece ?? target, box);
  }

  /**
   * The label's corner of the box: above it on the left, unless that covers the page's text (a section heading right
   * over the part), a control or the window's edge; then above on the right, under it on the left, under it on the right.
   * The first spot that covers nothing wins, else the one that covers least (text is the worst).
   */
  function placeLabel(own: Element, box: Box) {
    delete hover.dataset.label;
    const w = hoverLabel.offsetWidth;
    if (!w) return; // Edit hides the label.
    let best: LabelSpot = "";
    let least = Infinity;
    for (const spot of LABEL_SPOTS) {
      const cost = labelCover(labelRect(box, spot, w), own);
      if (cost < least) [best, least] = [spot, cost];
      if (!cost) break;
    }
    if (best) hover.dataset.label = best;
  }

  /** What the label would cover at `rect`: 0 nothing, 1 a control, a picture or the window's edge, 2 the page's text. */
  function labelCover(rect: Box, own: Element): number {
    const right = rect.left + rect.width;
    const bottom = rect.top + rect.height;
    if (rect.left < 0 || rect.top < 0 || right > window.innerWidth || bottom > window.innerHeight)
      return 1;
    let cost = 0;
    const seen = new Set<Element>();
    for (const fx of [0.06, 0.5, 0.94])
      for (const fy of [0.25, 0.75]) {
        const el = document.elementFromPoint(
          rect.left + rect.width * fx,
          rect.top + rect.height * fy,
        );
        // A callout or the note box over the spot would hide the label.
        if (el && isOurs(el)) return 2;
        // The box's own part, and what holds it (the space around it), are not in the way; the overlays let the pointer through.
        if (!el || seen.has(el) || own.contains(el) || el.contains(own)) continue;
        seen.add(el);
        if (textIn(el, rect)) return 2;
        if (el.closest(LABEL_BLOCKERS)) cost = 1;
      }
    return cost;
  }

  function showHover(
    target: Element | null,
    piece: Element | null = null,
    locator: ((target: Element) => Element | null) | null = target && piece
      ? relocatorOf(target, piece)
      : null,
    label = pieceLabel(piece),
  ) {
    hovered = target;
    hoveredPiece = piece;
    relocate = locator;
    if (!target) {
      hover.hidden = true;
      return;
    }
    // Named and shown first: where the label goes depends on how wide it is.
    hoverLabel.textContent = `${target.getAttribute("data-oui-id")} · ${target.getAttribute("data-oui-c")}${label}`;
    hover.hidden = false;
    placeHoverOn(target, piece);
  }

  function onMove(e: MouseEvent) {
    if (mode === "pointer" || !pop.hidden || session) return;
    lastHoverEl = e.target;
    if (hoverRaf) return;
    hoverRaf = requestAnimationFrame(() => {
      hoverRaf = 0;
      const el = lastHoverEl;
      if (!(el instanceof Element) || isOurs(el)) return;
      if (mode === "edit") {
        const hit = editable(el);
        document.documentElement.classList.toggle("austere-can-edit", !!hit);
        showHover(hit?.target ?? null, hit?.block ?? null, null, "");
        return;
      }
      const target = targetOf(el);
      showHover(target, target && pieceOf(target, el));
    });
  }

  function hasTextSelection() {
    const sel = window.getSelection();
    return !!sel && !sel.isCollapsed && sel.toString().trim().length > 0;
  }

  function onClickCapture(e: MouseEvent) {
    if (mode !== "annotate" || isOurs(e.target)) return;
    if (!pop.hidden) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (hasTextSelection()) return;
    const el = e.target;
    // A click lands on an element; anything else has no statement to annotate.
    if (!(el instanceof Element)) return;
    if (!e.altKey && el.closest(INTERACTIVE)) return;
    const target = targetOf(el);
    if (!target) return;
    e.preventDefault();
    e.stopPropagation();
    open({ target, el, point: { x: e.clientX, y: e.clientY } });
  }

  // Selected text offers Annotate in Pointer as in Annotate: the reviewer reads and selects, no mode needed.
  function onSelectionSettled() {
    if (mode === "edit" || noNotes || !pop.hidden) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      selBtn.hidden = true;
      pendingSelection = null;
      return;
    }
    const text = sel.toString().trim();
    const range = sel.getRangeAt(0);
    const container = range.commonAncestorContainer;
    const el = container instanceof Element ? container : container.parentElement;
    const target = targetOf(el);
    if (!text || !el || !target || isOurs(el)) {
      selBtn.hidden = true;
      pendingSelection = null;
      return;
    }
    const rect = range.getBoundingClientRect();
    pendingSelection = {
      target,
      el,
      selection: clip(text, 600),
      point: { x: rect.left, y: rect.bottom },
    };
    selBtn.hidden = false;
    const w = selBtn.offsetWidth || 140;
    selBtn.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, rect.left + rect.width / 2 - w / 2))}px`;
    selBtn.style.top = `${Math.max(8, Math.min(window.innerHeight - (selBtn.offsetHeight || 32) - 8, rect.bottom + 8))}px`;
  }

  let selTimer = 0;
  function scheduleSelection() {
    clearTimeout(selTimer);
    selTimer = window.setTimeout(onSelectionSettled, 120);
  }

  selBtn.addEventListener("mousedown", (e) => e.preventDefault());
  selBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (pendingSelection) open(pendingSelection);
    selBtn.hidden = true;
  });

  function renderPath() {
    // Only called with a draft open; the chips it draws go when the next draft opens.
    const current = draft;
    if (!current) return;
    popPath.textContent = "";
    current.path.forEach((p, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "austere-chip" + (p.id === current.targetId ? " active" : "");
      b.textContent = p.id;
      b.title = p.component;
      b.addEventListener("click", () => {
        current.targetId = p.id;
        current.component = p.component;
        renderHistory();
        // The box follows the chosen statement; only the innermost one keeps the piece (and its detail),
        // labelled as when the note opened, since that is what the note sends.
        // A re-render may have replaced the statements: start from the live innermost one.
        const innermost = i === current.path.length - 1;
        if (!current.target.isConnected) {
          const id = current.path[current.path.length - 1].id;
          current.target =
            document.querySelector(`[data-oui-id="${CSS.escape(id)}"]`) ?? current.target;
        }
        const sel = `[data-oui-id="${CSS.escape(p.id)}"]`;
        showHover(
          current.target.closest(sel) ?? document.querySelector(sel),
          innermost ? current.piece : null,
          innermost ? current.relocate : null,
          innermost ? current.pieceLabel : "",
        );
        placeHover();
        renderPath();
        popText.focus();
      });
      popPath.appendChild(b);
      if (i < current.path.length - 1) {
        const sep = document.createElement("span");
        sep.className = "austere-chip-sep";
        sep.textContent = "›";
        popPath.appendChild(sep);
      }
    });
  }

  function open({ target, el, selection, point }: OpenRequest) {
    const path = pathOf(target);
    const detail = detailOf(target, el);
    const part = partOf(target, el);
    const piece = pieceOf(target, el);
    let excerpt: string | undefined;
    if (!selection) {
      const node = part || el;
      // SVG elements have no innerText.
      excerpt =
        clip((node instanceof HTMLElement ? node.innerText : undefined) || node.textContent, 200) ||
        undefined;
      if (part && excerpt === detail?.part) excerpt = undefined;
    }
    const statement = statementOf(target);
    post({ type: "focus", id: statement.id });
    draft = {
      target,
      piece,
      relocate: piece && relocatorOf(target, piece),
      pieceLabel: pieceLabel(piece),
      targetId: statement.id,
      component: statement.component,
      path,
      selection: selection || undefined,
      excerpt,
      detail,
    };
    renderPath();
    renderHistory();
    const quote = selection || excerpt || detail?.part || "";
    popQuote.textContent = clip(quote, 220);
    popQuote.hidden = !quote;
    popText.value = "";
    hideCallout();
    hover.hidden = true;
    selBtn.hidden = true;
    showHover(target, piece, draft.relocate, draft.pieceLabel);
    hover.classList.add("locked");
    pop.hidden = false;
    positionPop(point);
    popText.focus();
  }

  function positionPop(point: Point) {
    if (window.innerWidth < 640) {
      pop.classList.add("sheet");
      pop.style.left = pop.style.top = "";
      return;
    }
    pop.classList.remove("sheet");
    const w = pop.offsetWidth || 360;
    const h = pop.offsetHeight || 200;
    let left = point.x + 12;
    let top = point.y + 12;
    if (left + w > window.innerWidth - 8) left = Math.max(8, point.x - w - 12);
    if (top + h > window.innerHeight - 8) top = point.y - h - 12;
    // Neither side fits: pin it inside the window (its max-height keeps it from running off the bottom).
    top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }

  function close() {
    // A hidden textarea may keep focus; blur it so "writing" ends with the note box.
    if (document.activeElement === popText) popText.blur();
    pop.hidden = true;
    hover.classList.remove("locked");
    hover.hidden = true;
    draft = null;
  }

  function queue() {
    const note = popText.value.trim();
    if (!draft) return;
    if (!note && !draft.selection) {
      popText.focus();
      popText.classList.add("shake");
      setTimeout(() => popText.classList.remove("shake"), 400);
      return;
    }
    const item: AnnotationItem = {
      kind: "annotation",
      target: draft.targetId,
      component: draft.component,
      path: draft.path.map((p) => p.id),
      note,
    };
    if (draft.selection) item.selection = draft.selection;
    if (draft.excerpt && !draft.selection) item.excerpt = draft.excerpt;
    if (draft.detail && draft.targetId === draft.path[draft.path.length - 1].id)
      item.detail = draft.detail;
    post({ type: "annotate", item });
    const id = draft.targetId;
    // A note on a piece (a row, a node) flashes that piece, as the box outlined it.
    const piece = item.detail ? hoveredPiece : null;
    close();
    window.getSelection()?.removeAllRanges();
    if (piece?.isConnected) flashElement(piece, "queued");
    else flash([id], "queued");
  }

  pop.addEventListener("click", (e) => {
    const act =
      e.target instanceof Element
        ? e.target.closest("[data-act]")?.getAttribute("data-act")
        : undefined;
    if (act === "cancel") close();
    if (act === "queue") queue();
    if (act === "history" && draft) {
      // The note box stays open: the owner may read the history and still queue what they typed.
      post({ type: "history", id: draft.targetId });
    }
  });
  popText.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      queue();
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (!popText.value.trim()) close();
    }
  });

  // ── Edit mode ──
  // One block is edited at a time, as plain text. A kept edit goes to the chrome, which answers with the notes; those
  // that are edits (`edit` on a NoteMark) are shown in place until the agent's next version. `applied` is what this frame
  // changed in the DOM, newest last, so it is put back newest first.
  let session: EditSession | null = null;
  let applied: Swap[] = [];
  let editNotes: NoteMark[] = [];
  const editEl = new Map<string, Element>();

  /** The block an edit note changed: in its statement and piece, the editable block that reads as the note's old text. */
  function findBlock(n: NoteMark): Element | null {
    for (const statement of document.querySelectorAll(`[data-oui-id="${CSS.escape(n.target)}"]`)) {
      const within = pieceFor(statement, n.piece);
      if (!within) continue;
      // shortcut: the first block with that text; two identical paragraphs in one statement both match the first.
      for (const b of [statement, ...statement.querySelectorAll(EDIT_BLOCK)]) {
        const hit = editableAt(b);
        if (
          within.contains(b) &&
          hit?.block === b &&
          hit.target === statement &&
          squash(b.textContent) === n.edit?.old
        )
          return b;
      }
    }
    return null;
  }

  /** Shows the edits the chrome holds: the page's own text back first, then each edit in order, so a block edited twice reads right. */
  function applyEdits() {
    // A block being typed in is the reviewer's; endEdit brings this up to date.
    if (session) return;
    unswapAll();
    for (const n of editNotes) {
      const el = n.edit && findBlock(n);
      if (!n.edit || !el) continue;
      applied.push({ id: n.id, el, ...swapText(el, n.edit.new) });
      editEl.set(n.id, el);
    }
  }

  /** The page's own text back in every block that shows an edit. */
  function unswapAll() {
    for (const s of applied.reverse()) if (s.node.parentNode === s.el) unswap(s);
    applied = [];
    editEl.clear();
  }

  /** A shown edit lost its text: a re-render replaced the block or its text. (Only a block's newest swap is in the page.) */
  function editsStale(): boolean {
    if (session) return false;
    const newest = new Map<Element, Swap>();
    for (const s of applied) newest.set(s.el, s);
    if ([...newest.values()].some((s) => !s.el.isConnected || s.node.parentNode !== s.el))
      return true;
    // An edit whose block was not on the page (a table row filtered away) and is back.
    return editNotes.some((n) => n.edit && !editEl.has(n.id) && !!findBlock(n));
  }

  /** An edit is not shown: its block is not on the page, and may come back. */
  const editsWaiting = () => editNotes.some((n) => n.edit && !editEl.has(n.id));

  function startEdit(block: HTMLElement, target: Element) {
    hideCallout();
    hover.hidden = true;
    document.documentElement.classList.remove("austere-can-edit");
    const statement = statementOf(target);
    const detail = detailOf(target, block);
    const old = squash(block.textContent);
    session = {
      el: block,
      original: Array.from(block.childNodes),
      old,
      item: {
        kind: "edit",
        target: statement.id,
        component: statement.component,
        path: pathOf(target).map((p) => p.id),
        ...(detail ? { detail } : {}),
      },
    };
    block.replaceChildren(document.createTextNode(old));
    try {
      block.contentEditable = "plaintext-only";
    } catch {
      block.contentEditable = "true"; // Firefox before 136
    }
    block.focus();
    const sel = window.getSelection();
    sel?.selectAllChildren(block);
    sel?.collapseToEnd();
  }

  /** Keeps the change (Enter, clicking away) or undoes it (Esc). An empty block, or no change, is put back as it was. */
  function endEdit(keep: boolean) {
    const s = session;
    if (!s) return;
    session = null;
    const text = squash(s.el.textContent);
    s.el.removeAttribute("contenteditable");
    if (document.activeElement === s.el) s.el.blur();
    // Refused, as an emptied block is: too long for the agent, or indistinguishable from another block of the same piece.
    const refused =
      keep && (text.length > EDIT_MAX || s.old.length > EDIT_MAX || twinOf(s.el, s.old));
    if (keep && text && text !== s.old && !refused) {
      // The text stays until the chrome's answer (the notes) shows it again as an edit.
      const node = document.createTextNode(text);
      s.el.replaceChildren(node);
      applied.push({ id: "", el: s.el, original: s.original, node });
      post({ type: "edit", item: { ...s.item, old: s.old, new: text } });
      return;
    }
    s.el.replaceChildren(...s.original);
    if (keep && (!text || refused)) flashElement(s.el, "refused");
    applyEdits();
  }

  function onEditClick(e: MouseEvent) {
    const el = e.target;
    if (mode !== "edit" || !(el instanceof Element) || isOurs(el)) return;
    if (session?.el.contains(el)) {
      // The caret goes where the click landed; a button's or label's own action does not run.
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (hasTextSelection()) return;
    const hit = editable(el);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    startEdit(hit.block, hit.target);
  }

  document.addEventListener("click", onEditClick, true);
  document.addEventListener("focusout", (e) => {
    if (session && e.target === session.el) endEdit(true);
  });
  document.addEventListener(
    "keydown",
    (e) => {
      if (
        !session ||
        e.isComposing ||
        !(e.target instanceof Node) ||
        !session.el.contains(e.target)
      )
        return;
      if (e.key === "Enter" || e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        endEdit(e.key === "Enter");
      } else if (e.key === " " && session.el.tagName === "BUTTON") {
        // A button takes the space key as a press, not as text.
        e.preventDefault();
        document.execCommand("insertText", false, " ");
      }
    },
    true,
  );
  document.addEventListener(
    "paste",
    (e) => {
      if (!session || !(e.target instanceof Node) || !session.el.contains(e.target)) return;
      e.preventDefault();
      const text = e.clipboardData?.getData("text/plain") ?? "";
      document.execCommand("insertText", false, text.replace(/\s*[\r\n]+\s*/g, " "));
    },
    true,
  );

  document.addEventListener("mousemove", onMove, { passive: true });
  document.addEventListener("click", onClickCapture, true);
  document.addEventListener("mouseup", scheduleSelection);
  document.addEventListener("keyup", (e) => {
    if (e.shiftKey || e.key.startsWith("Arrow")) scheduleSelection();
  });
  document.addEventListener("selectionchange", () => {
    if ("ontouchstart" in window) scheduleSelection();
  });
  document.addEventListener("keydown", (e) => {
    const typing = e.target instanceof Element && !!e.target.closest(TYPING);
    if ((e.metaKey || e.ctrlKey) && (e.key === "i" || e.key === "I")) {
      e.preventDefault();
      post({ type: "toggle-mode" });
    } else if (
      e.key === "Enter" &&
      !selBtn.hidden &&
      pendingSelection &&
      !typing &&
      !isOurs(e.target)
    ) {
      // The keyboard's way to the offer under selected text (Shift+arrows select).
      e.preventDefault();
      open(pendingSelection);
    } else if (e.key === "Escape" && !selBtn.hidden) {
      selBtn.hidden = true;
      pendingSelection = null;
    } else if (
      e.key === "Escape" &&
      mode === "annotate" &&
      pop.hidden &&
      !typing &&
      !e.defaultPrevented &&
      !document.querySelector("dialog[open]")
    ) {
      // Esc leaves Annotate (the chrome's mode follows the frame's ask), once nothing open on the page takes it.
      hover.hidden = true;
      post({ type: "toggle-mode" });
    } else if (
      quickSwitch &&
      (e.metaKey || e.ctrlKey) &&
      !e.altKey &&
      (e.key === "k" || e.key === "K")
    ) {
      e.preventDefault();
      post({ type: "quick-switch" });
    } else if (
      quickSwitch &&
      (e.metaKey || e.ctrlKey) &&
      !e.altKey &&
      (e.key === "b" || e.key === "B")
    ) {
      e.preventDefault();
      post({ type: "toggle-sidebar" });
    } else if (cardKeys && !e.altKey && !e.shiftKey && cardKey(e)) {
      e.preventDefault();
      post({ type: "card-key", key: e.key, mod: e.metaKey || e.ctrlKey });
    } else if (
      cardKeys &&
      e.altKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.shiftKey &&
      /^Digit[1-4]$/.test(e.code)
    ) {
      // Alt/Option+1-4 press a button like Ctrl/Cmd+1-4 (by `code`: Option+1 types "¡" on a Mac).
      e.preventDefault();
      post({ type: "card-key", key: e.code.slice(5), mod: true });
    }
  });
  // A tick box or a choice keeps no letters: only a field that takes text counts as typing here.
  const WRITING =
    "textarea,select,[contenteditable],input:not([type=radio],[type=checkbox],[type=button])";
  const cardKey = (e: KeyboardEvent): boolean =>
    e.metaKey || e.ctrlKey
      ? /^([1-4]|Enter)$/.test(e.key)
      : !(e.target instanceof Element && e.target.closest(WRITING)) &&
        (/^[jkr]$/i.test(e.key) ||
          (e.key === "Escape" &&
            mode !== "annotate" &&
            pop.hidden &&
            !document.querySelector("dialog[open]")));
  window.addEventListener(
    "scroll",
    () => {
      // The box is position: fixed, so a locked one has to follow the page.
      if (!pop.hidden) return scheduleLayout();
      hideCallout();
      hover.hidden = true;
      selBtn.hidden = true;
      scheduleNotes();
    },
    { passive: true },
  );
  document.addEventListener("mouseleave", () => {
    if (pop.hidden) hover.hidden = true;
  });

  function elementsFor(
    id: string,
    map: StatementMap | undefined,
    refsTo: RefsTo | undefined,
    seen = new Set<string>(),
  ): Element[] {
    if (seen.has(id)) return [];
    seen.add(id);
    const direct = document.querySelectorAll(`[data-oui-id="${CSS.escape(id)}"]`);
    if (direct.length) return Array.from(direct);
    if (!map || !refsTo) return [];
    return refsTo(map, id).flatMap((parent) => elementsFor(parent, map, refsTo, seen));
  }

  /** The outermost elements rendering any of ids (nested ones are covered by their ancestor). */
  function outermost(
    ids: string[],
    map: StatementMap | undefined,
    refsTo: RefsTo | undefined,
  ): Element[] {
    const els = new Set<Element>();
    for (const id of ids) for (const el of elementsFor(id, map, refsTo)) els.add(el);
    return Array.from(els).filter((el) => !Array.from(els).some((o) => o !== el && o.contains(el)));
  }

  function overlay(rect: Box, className: string, pad: Pads = FULL_PAD): HTMLDivElement {
    const f = document.createElement("div");
    f.setAttribute(UI_ATTR, "");
    f.className = className;
    f.style.left = `${rect.left + window.scrollX - pad.left}px`;
    f.style.top = `${rect.top + window.scrollY - pad.top}px`;
    f.style.width = `${rect.width + pad.left + pad.right}px`;
    f.style.height = `${rect.height + pad.top + pad.bottom}px`;
    return f;
  }

  /**
   * The border boxes el renders. A statement wrapper is display: contents, and a range over
   * it would count text scrolled away inside its own scrollers (a long diff line), so its
   * rendered children are measured instead: their border boxes stop at what they show.
   */
  function renderedBox(el: Element): { left: number; top: number; right: number; bottom: number } {
    if (getComputedStyle(el).display !== "contents") return clientRect(el);
    let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
    const add = (r: DOMRect) => {
      if (!r.width && !r.height) return;
      [left, top, right, bottom] = [
        Math.min(left, r.left),
        Math.min(top, r.top),
        Math.max(right, r.right),
        Math.max(bottom, r.bottom),
      ];
    };
    const walk = (node: Node) => {
      for (const c of node.childNodes) {
        if (c instanceof Element) {
          if (getComputedStyle(c).display === "contents") walk(c);
          else add(clientRect(c));
        } else if (c.nodeType === Node.TEXT_NODE && c.textContent?.trim()) {
          const range = document.createRange();
          range.selectNodeContents(c);
          add(range.getBoundingClientRect());
        }
      }
    };
    walk(el);
    return { left, top, right, bottom };
  }

  /** el, or what holds it (a folded card, a closed fold) when it sits in a body hidden="until-found". */
  function shown(el: Element): Element {
    for (
      let fold = el.closest("[hidden='until-found']");
      fold?.parentElement;
      fold = el.closest("[hidden='until-found']")
    ) {
      el = fold.parentElement;
    }
    return el;
  }

  /** el's box cut to the ancestors that clip it (scrollers, overflow: hidden); null when nothing shows. */
  function visibleBox(target: Element): Box | null {
    const el = shown(target);
    let { left, top, right, bottom } = renderedBox(el);
    // A straight diagram edge is a line, flat on one side; a side clipping took to zero shows nothing.
    const flatX = right === left;
    const flatY = bottom === top;
    if (flatX && flatY) return null;
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const s = getComputedStyle(a);
      const clipX = s.overflowX !== "visible";
      const clipY = s.overflowY !== "visible";
      // A display: contents box has no rect of its own and clips nothing.
      if ((!clipX && !clipY) || s.display === "contents") continue;
      const c = a.getBoundingClientRect();
      if (clipX) [left, right] = [Math.max(left, c.left), Math.min(right, c.right)];
      if (clipY) [top, bottom] = [Math.max(top, c.top), Math.min(bottom, c.bottom)];
    }
    // A table's heading row that sticks covers the rows scrolled under it.
    const head = el.closest("tbody")?.parentElement?.querySelector(":scope > thead th");
    if (head && getComputedStyle(head).position === "sticky")
      top = Math.max(top, head.getBoundingClientRect().bottom);
    const showsX = flatX ? right >= left : right > left;
    const showsY = flatY ? bottom >= top : bottom > top;
    return showsX && showsY ? { left, top, width: right - left, height: bottom - top } : null;
  }

  function flashElement(el: Element, tone: string) {
    const box = visibleBox(el);
    if (!box) return;
    const f = overlay(box, `austere-flash ${tone}`);
    document.body.appendChild(f);
    setTimeout(() => f.remove(), 2400);
  }

  function flash(ids: string[], tone = "changed", map?: StatementMap, refsTo?: RefsTo): Element[] {
    const list = outermost(ids, map, refsTo);
    for (const el of list) flashElement(el, tone);
    return list;
  }

  /** Unfold what hides an element, as find-in-page does: drop hidden, then fire beforematch. */
  function unfold(el: Element): void {
    for (
      let fold = el.closest("[hidden='until-found']");
      fold;
      fold = el.closest("[hidden='until-found']")
    ) {
      fold.removeAttribute("hidden");
      fold.dispatchEvent(new Event("beforematch"));
    }
  }

  function reveal(id: string, map?: StatementMap, refsTo?: RefsTo, flashIt = true): boolean {
    const els = elementsFor(id, map, refsTo);
    if (!els.length) return false;
    unfold(els[0]);
    const rect = boxOf(els[0]);
    const y = rect.top + window.scrollY - Math.max(24, (window.innerHeight - rect.height) / 3);
    window.scrollTo({ top: Math.max(0, y), behavior: "smooth" });
    if (flashIt) setTimeout(() => flash([id], "changed", map, refsTo), 350);
    return true;
  }

  // Persistent marks on the last turn's changes, while the reviewer keeps them on.
  // Overlays use page coordinates: they follow page scrolling, and anything that can
  // move a marked statement (layout, DOM changes, inner scrollers) redraws them.
  const marks = document.createElement("div");
  marks.setAttribute(UI_ATTR, "");
  root.appendChild(marks);
  let marked: string[] | null = null; // statement ids
  let layoutRaf = 0;

  // Notes from the chrome's log. Each part with a note is outlined (one outline per part) and
  // hovering it opens a callout with its notes; the outlines are laid out with the other marks.
  const noteLayer = document.createElement("div");
  noteLayer.setAttribute(UI_ATTR, "");
  root.appendChild(noteLayer);
  let notes: NoteMark[] = [];
  let noted: { el: Element; box: Box; notes: NoteMark[] }[] = [];
  let calloutEl: Element | null = null;
  let calloutTimer = 0;
  let calloutKey = "";
  let notesRaf = 0;
  const hasActiveNotes = () =>
    !noNotes && notes.some((n) => n.status !== "done" && n.status !== "discarded");

  function scheduleNotes() {
    if (notesRaf || !hasActiveNotes()) return;
    notesRaf = requestAnimationFrame(() => {
      notesRaf = 0;
      if (hasActiveNotes()) drawNotes();
    });
  }

  // Other viewers' focus: one outline per statement, in the first viewer's colour, with a
  // name tag per viewer. Redrawn with the marks, so it follows the statement.
  const focusLayer = document.createElement("div");
  focusLayer.setAttribute(UI_ATTR, "");
  root.appendChild(focusLayer);
  let focused: FocusMark[] = [];

  function drawMarks() {
    const [map, refsTo]: [StatementMap?, RefsTo?] = marked && lookup ? lookup() : [];
    // Statements that render nothing, or sit scrolled out of their container, get no mark.
    const list: Element[] = [];
    const boxes: Box[] = [];
    for (const el of marked ? outermost(marked, map, refsTo) : []) {
      const box = visibleBox(el);
      if (!box) continue;
      list.push(el);
      boxes.push(box);
    }
    const pads = outlinePads(boxes);
    marks.replaceChildren(...boxes.map((box, i) => overlay(box, "austere-mark", pads[i])));
    return list;
  }

  /**
   * A shown hover box (locked under an open note, or under a resting pointer) stays on its
   * statement or piece when the page moves it: a live update re-lays out a diagram, a scroller
   * scrolls. A re-render may replace the elements, so a detached statement is found again by
   * its id and a detached piece by its place in it.
   */
  function placeHover() {
    if (hover.hidden || !hovered) return;
    if (!hovered.isConnected) {
      const id = hovered.getAttribute("data-oui-id") as string;
      hovered = document.querySelector(`[data-oui-id="${CSS.escape(id)}"]`);
    }
    // A piece missing for a frame stays detached (no box) and is looked for again on the next update.
    if (hovered && hoveredPiece && !hoveredPiece.isConnected)
      hoveredPiece = relocate?.(hovered) ?? hoveredPiece;
    if (hovered) placeHoverOn(hovered, hoveredPiece);
    else hover.hidden = true;
  }

  function scheduleLayout() {
    if (
      layoutRaf ||
      (!marked &&
        hover.hidden &&
        !focused.length &&
        !hasActiveNotes() &&
        !applied.length &&
        !editsWaiting())
    )
      return;
    layoutRaf = requestAnimationFrame(() => {
      layoutRaf = 0;
      if (editsStale()) applyEdits();
      if (marked) drawMarks();
      if (focused.length) drawFocus();
      if (hasActiveNotes()) drawNotes();
      placeHover();
    });
  }
  window.addEventListener("resize", scheduleLayout, { passive: true });
  new ResizeObserver(scheduleLayout).observe(document.body);
  // Our own overlays mutate too; redrawing for them would loop every frame.
  // SVG geometry attributes count: a live update can move a diagram box without other changes.
  new MutationObserver((records) => {
    // A live update replaced the block being typed in after all: nothing left to keep.
    if (session && !session.el.isConnected) endEdit(false);
    if (records.some((r) => !isOurs(r.target.nodeType === 1 ? r.target : r.target.parentElement)))
      scheduleLayout();
  }).observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      "class",
      "style",
      "hidden",
      "open",
      "x",
      "y",
      "width",
      "height",
      "d",
      "transform",
      "viewBox",
    ],
  });
  document.addEventListener(
    "scroll",
    (e) => {
      if (e.target !== document) scheduleLayout();
    },
    { capture: true, passive: true },
  );

  /** Where the outlines are drawn: in every mode of a viewer who can write, and not while a note is being written. */
  function drawNotes() {
    cancelAnimationFrame(notesRaf);
    notesRaf = 0;
    const groups = new Map<Element, NoteMark[]>();
    // One lookup per target in this pass, not one per note.
    const byTarget = new Map<string, NodeListOf<Element>>();
    if (!noNotes)
      for (const n of notes) {
        if (n.status === "done" || n.status === "discarded") continue;
        if (n.edit) {
          const el = editEl.get(n.id);
          if (el?.isConnected) groups.set(el, [...(groups.get(el) ?? []), n]);
          continue;
        }
        let statements = byTarget.get(n.target);
        if (!statements) {
          statements = document.querySelectorAll(`[data-oui-id="${CSS.escape(n.target)}"]`);
          byTarget.set(n.target, statements);
        }
        for (const statement of statements) {
          const el = pieceFor(statement, n.piece);
          if (el) groups.set(el, [...(groups.get(el) ?? []), n]);
        }
      }
    // A part inside a closed fold is noted on the fold, which the pointer can reach.
    const reachable = new Map<Element, NoteMark[]>();
    for (const [part, list] of groups) {
      const el = shown(part);
      reachable.set(el, [...(reachable.get(el) ?? []), ...list]);
    }
    noted = [];
    for (const [el, list] of reachable) {
      const box = visibleBox(el);
      if (box) noted.push({ el, box, notes: list });
    }
    const pads = outlinePads(noted.map((n) => n.box));
    noteLayer.replaceChildren(
      ...noted.map((n, i) => overlay(n.box, "austere-note-outline", pads[i])),
    );
    // An open callout follows its part, and goes when the part has no note left.
    const open = noted.find((n) => n.el === calloutEl);
    if (open) renderCallout(open);
    else hideCallout();
  }

  function hideCallout() {
    clearTimeout(calloutTimer);
    calloutTimer = 0;
    calloutEl = null;
    if (callout.hidden) return;
    callout.hidden = true;
    // The hover box's label may go back to the spot the callout took.
    placeHover();
  }

  function renderCallout(entry: { el: Element; box: Box; notes: NoteMark[] }) {
    calloutEl = entry.el;
    // A redraw that changes nothing keeps the buttons the pointer may be pressing.
    const key = JSON.stringify(entry.notes);
    if (key !== calloutKey || callout.hidden)
      callout.replaceChildren(
        ...entry.notes.map((n, i) => {
          const item = document.createElement("section");
          item.className = "austere-callout-note";
          item.dataset.noteId = n.id;
          const parts: (Element | null)[] = [];
          const add = (tag: string, cls: string, text: string) => {
            const e = document.createElement(tag);
            e.className = cls;
            e.textContent = text;
            parts.push(e);
            return e;
          };
          if (n.edit) {
            add("del", "austere-callout-old", clip(n.edit.old, 300));
            add("div", "austere-callout-new", clip(n.edit.new, 300));
          } else {
            // The part's text once, above its notes: a note on the same text as the one before it does not repeat it.
            const quote = clip(n.quote, 160);
            const before = entry.notes[i - 1];
            if (quote && (!before || before.edit || clip(before.quote, 160) !== quote))
              add("blockquote", "austere-callout-quote", quote);
          }
          if (n.note) add("div", "austere-callout-text", n.note);
          // Where it is, after who wrote it (another reviewer): "Queued", "Maya · Held".
          add(
            "div",
            "austere-callout-meta",
            [n.author, STATUS_LABEL[n.status]].filter(Boolean).join(" · "),
          );
          const actions = document.createElement("div");
          actions.className = "austere-callout-actions";
          const acts: [NoteAction, string][] = [
            ...(n.queued
              ? ([
                  ["edit", "Edit"],
                  ["delete", "Delete"],
                ] as [NoteAction, string][])
              : []),
            ["show", "Show in notes"],
          ];
          for (const [act, label] of acts) {
            const b = document.createElement("button");
            b.type = "button";
            b.dataset.act = act;
            b.textContent = label;
            actions.appendChild(b);
          }
          parts.push(actions);
          item.append(...(parts as Element[]));
          return item;
        }),
      );
    calloutKey = key;
    callout.hidden = false;
    // Under the outline with a 4px gap, or above it when there is no room. It hangs from the outline's left edge (4px
    // out from the part), or ends on its right edge when it would run off the window (a part at the right, a table's
    // last cell). The pointer can cross the gap: the callout hides only 250ms after the pointer leaves the part and itself.
    const w = callout.offsetWidth;
    const h = callout.offsetHeight;
    const { left, top, width, height } = entry.box;
    const below = top + height + 4;
    const x = left - 4 + w <= window.innerWidth - 8 ? left - 4 : left + width + 4 - w;
    callout.style.left = `${Math.max(8, x)}px`;
    const y = below + h > window.innerHeight - 8 && top - 4 - h >= 8 ? top - 4 - h : below;
    // Room on neither side (a tall part): keep it inside the window rather than running off the bottom.
    callout.style.top = `${Math.max(8, Math.min(y, window.innerHeight - h - 8))}px`;
    // Its label leaves the spot the callout now takes.
    placeHover();
  }

  /** The innermost outlined part holding el: its notes are the ones the pointer is over. */
  function notedAt(el: Element) {
    const at = standIn(el);
    const held = noted.filter((n) => n.el.contains(at));
    return held.find((n) => !held.some((o) => o !== n && n.el.contains(o.el))) ?? null;
  }

  function onNoteMove(e: MouseEvent) {
    if (session || !noted.length || !(e.target instanceof Element)) return;
    if (callout.contains(e.target)) {
      // Open while the pointer is over it.
      clearTimeout(calloutTimer);
      calloutTimer = 0;
      return;
    }
    if (!pop.hidden || isOurs(e.target)) return;
    const entry = notedAt(e.target);
    if (entry) {
      clearTimeout(calloutTimer);
      calloutTimer = 0;
      if (calloutEl !== entry.el || callout.hidden) renderCallout(entry);
    } else if (!callout.hidden && !calloutTimer) {
      calloutTimer = window.setTimeout(hideCallout, 250);
    }
  }
  document.addEventListener("mousemove", onNoteMove, { passive: true });
  callout.addEventListener("click", (e) => {
    const b = e.target instanceof Element ? e.target.closest("button[data-act]") : null;
    const id = b?.closest<HTMLElement>("[data-note-id]")?.dataset.noteId;
    if (!b || !id) return;
    post({ type: "note-action", action: b.getAttribute("data-act") as NoteAction, id });
    hideCallout();
  });

  /** Mark ids until called again; an empty list clears. With scroll, bring the first mark into view if none is. */
  function highlight(ids: string[], scroll = false, card = false): number {
    marked = ids.length ? ids : null;
    // A card's link to a part reaches it inside a closed fold too; a review page's outline leaves folds as they are.
    if (card && scroll && marked) {
      const [map, refsTo]: [StatementMap?, RefsTo?] = lookup ? lookup() : [];
      for (const el of outermost(marked, map, refsTo)) unfold(el);
    }
    const list = drawMarks();
    if (scroll && list.length) {
      const boxes = list.map((el) => boxOf(shown(el)));
      if (!boxes.some((r) => r.bottom > 0 && r.top < window.innerHeight)) {
        const r = boxes[0];
        const y = r.top + window.scrollY - Math.max(24, (window.innerHeight - r.height) / 3);
        window.scrollTo({ top: Math.max(0, y), behavior: "smooth" });
      }
      // A frame as tall as its page (a card's) has nothing to scroll itself, and a browser does not scroll the page
      // around a sandboxed frame for it: the chrome is told where the part is, and scrolls its own scroller.
      if (card) {
        const r = boxOf(list[0]);
        post({ type: "show", top: r.top + window.scrollY, height: r.height });
      }
    }
    return list.length;
  }

  function drawFocus() {
    const [map, refsTo]: [StatementMap?, RefsTo?] = focused.length && lookup ? lookup() : [];
    const byStatement = new Map<string, FocusMark[]>();
    for (const m of focused)
      byStatement.set(m.statement, [...(byStatement.get(m.statement) ?? []), m]);
    const outlines: HTMLDivElement[] = [];
    for (const [statement, viewers] of byStatement) {
      // Every visible element of the statement is outlined (an edge's line and label, a reused
      // component); the first one carries the name tags.
      let tagged = false;
      for (const el of outermost([statement], map, refsTo)) {
        const box = visibleBox(el);
        if (!box) continue;
        const o = overlay(box, "austere-focus");
        o.style.setProperty("--austere-viewer", viewers[0].colour);
        if (!tagged) {
          tagged = true;
          const tags = document.createElement("div");
          tags.className = "austere-focus-names";
          for (const v of viewers) {
            const tag = document.createElement("span");
            tag.textContent = v.name;
            tag.style.background = v.colour;
            tags.appendChild(tag);
          }
          o.appendChild(tags);
        }
        outlines.push(o);
      }
    }
    focusLayer.replaceChildren(...outlines);
  }

  /** Shows these viewers' focus until called again; an empty list clears. */
  function focus(marks: FocusMark[]) {
    focused = marks;
    drawFocus();
  }

  return {
    setQuickSwitch(on: boolean) {
      quickSwitch = on;
    },
    setCardKeys(on: boolean) {
      cardKeys = on;
    },
    setHistory(counts: Record<string, number>) {
      historyCounts = counts;
      if (draft) renderHistory();
    },
    setMode(next: unknown, readOnly = false) {
      endEdit(true);
      if (readOnly && popText.value.trim()) queue();
      mode = next === "annotate" || next === "edit" ? next : "pointer";
      noNotes = next === "read";
      const html = document.documentElement.classList;
      html.toggle("austere-annotating", mode === "annotate");
      html.toggle("austere-editing", mode === "edit");
      html.remove("austere-can-edit");
      hover.classList.toggle("edit", mode === "edit");
      // A note opened on selected text stays open in Pointer.
      if (mode === "edit" || noNotes) close();
      if (mode !== "annotate") {
        if (pop.hidden) hover.hidden = true;
        if (mode === "edit" || noNotes) selBtn.hidden = true;
      }
      drawNotes();
    },
    setNotes(next: NoteMark[]) {
      notes = next;
      editNotes = next.filter((n) => n.edit);
      applyEdits();
      drawNotes();
    },
    clearEdits(keepTyping = false) {
      if (!keepTyping) endEdit(false);
      editNotes = [];
      if (session) {
        // Typing goes on in a block the update leaves alone; every other block gets its own text back now.
        const typing = session.el;
        const keep = applied.filter((s) => s.el === typing);
        applied = applied.filter((s) => s.el !== typing);
        unswapAll();
        applied = keep;
      } else applyEdits();
      drawNotes();
    },
    busy() {
      return !!session || !pop.hidden || hasTextSelection();
    },
    setPlaceholders(ids: string[]) {
      placeholders = new Set(ids);
      if (hovered && isPlaceholder(hovered)) hover.hidden = true;
    },
    flash,
    reveal,
    highlight,
    focus,
  };
}
