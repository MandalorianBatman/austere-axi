// Input parsing for the card components (RiskRadar, TradeoffChart, PlanStrip, WordingChange): plain TypeScript, no
// JSX, so `check` (src/shared/check-program.ts) and the unit tests run it in Node.

// ── RiskRadar ──
// The seven dimensions and what each level means follow Kun Chen's Infinitary (infinitary-labs/infinitary-apps,
// src/shared/risk.ts, MIT): a person weighs them before merging; there is no overall score.

export type RiskLevel = "low" | "medium" | "high";
export const RISK_LEVELS: readonly RiskLevel[] = ["low", "medium", "high"];

export interface RiskAxis {
  key: string;
  label: string;
  /** Other first words an agent writes for it. */
  alias: string[];
  levels: Record<RiskLevel, string>;
}

export const RISK_AXES: readonly RiskAxis[] = [
  {
    key: "blast",
    label: "Blast radius",
    alias: ["blast", "scope", "reach"],
    levels: { low: "one area", medium: "a few areas", high: "shared code or many areas" },
  },
  {
    key: "behavior",
    label: "Behavior",
    alias: ["behavior", "behaviour"],
    levels: {
      low: "nothing, or a defect corrected",
      medium: "adds something a person opts into",
      high: "changes what happens by default",
    },
  },
  {
    key: "undo",
    label: "Undo",
    alias: ["undo", "revert", "rollback", "reversibility"],
    levels: {
      low: "revert and done",
      medium: "needs a step: saved data or settings moved",
      high: "hard: data rewritten, released or sent outside",
    },
  },
  {
    key: "evidence",
    label: "Evidence",
    alias: ["evidence", "proof", "tested", "testing"],
    levels: { low: "shown working end to end", medium: "tests only", high: "not shown" },
  },
  {
    key: "sensitivity",
    label: "Sensitivity",
    alias: ["sensitivity", "sensitive", "security"],
    levels: {
      low: "none",
      medium: "saved data or settings",
      high: "sign-ins, keys, payments or a release",
    },
  },
  {
    key: "novelty",
    label: "Novelty",
    alias: ["novelty", "new", "newness"],
    levels: {
      low: "edits well-trodden code",
      medium: "new code beside existing",
      high: "a new subsystem",
    },
  },
  {
    key: "deps",
    label: "Dependencies",
    alias: ["dependencies", "dependency", "deps", "packages"],
    levels: { low: "none", medium: "updates a package", high: "adds a package" },
  },
];

export interface RiskRating {
  axis: RiskAxis;
  /** null: not rated. */
  level: RiskLevel | null;
  why: string;
}

/** Each axis's rating, in RISK_AXES order, from lines like "Blast radius: low - one page"; and what did not read. */
export function parseRisks(lines: unknown): { ratings: RiskRating[]; problems: string[] } {
  const problems: string[] = [];
  const found = new Map<string, { level: RiskLevel; why: string }>();
  for (const raw of Array.isArray(lines) ? lines : []) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const line = raw.trim().replace(/^[-*•]\s+/, "");
    const m = /\b(low|medium|med|moderate|high)\b/i.exec(line);
    const name = (m ? line.slice(0, m.index) : line.split(/[:=—–-]/)[0])
      .replace(/[*_`]/g, "")
      .replace(/[:=—–\-,(]+\s*$/, "")
      .trim()
      .toLowerCase();
    const axis = axisNamed(name);
    if (!axis) {
      problems.push(
        `"${clip(line)}" names no dimension; use one of ${RISK_AXES.map((a) => a.label).join(", ")}.`,
      );
      continue;
    }
    if (!m) {
      problems.push(`"${clip(line)}" has no level; write low, medium or high.`);
      continue;
    }
    const word = m[1].toLowerCase();
    const level: RiskLevel = word === "low" ? "low" : word === "high" ? "high" : "medium";
    const why = line
      .slice(m.index + m[0].length)
      .replace(/^[\s:=—–\-,.)]+/, "")
      .trim()
      .replace(/^\((.*)\)$/, "$1");
    if (found.has(axis.key)) problems.push(`${axis.label} is rated twice; the last one is shown.`);
    found.set(axis.key, { level, why });
  }
  const ratings = RISK_AXES.map((axis) => {
    const r = found.get(axis.key);
    return { axis, level: r?.level ?? null, why: r?.why ?? "" };
  });
  const missing = ratings.filter((r) => !r.level).map((r) => r.axis.label);
  if (missing.length && missing.length < RISK_AXES.length)
    problems.push(`Not rated: ${missing.join(", ")}. Rate all seven, or the reader guesses.`);
  if (missing.length === RISK_AXES.length && !problems.length)
    problems.push("No dimension is rated.");
  return { ratings, problems };
}

function axisNamed(name: string): RiskAxis | undefined {
  if (!name) return undefined;
  const first = name.split(/\s+/)[0];
  return RISK_AXES.find(
    (a) => a.label.toLowerCase() === name || a.key === name || a.alias.includes(first),
  );
}

/** What `check` says about a RiskRadar: lines that name no dimension or level, a dimension rated twice or not at all. */
export function riskNotes(props: Record<string, unknown>): { code: string; message: string }[] {
  return parseRisks(props.risks).problems.map((message) => ({ code: "risk", message }));
}

/** How far out a level's dot sits, 1 to 3. */
export const riskStep = (level: RiskLevel | null): number =>
  level ? RISK_LEVELS.indexOf(level) + 1 : 0;

/** The worst level rated, or null. */
export function worstRisk(ratings: RiskRating[]): RiskLevel | null {
  const steps = ratings.map((r) => riskStep(r.level));
  const top = Math.max(0, ...steps);
  return top ? RISK_LEVELS[top - 1] : null;
}

// ── TradeoffChart ──

/** A 1..3 grid position from a number or a word; null when it is neither. */
export function cell(v: unknown): 1 | 2 | 3 | null {
  if (typeof v === "string") {
    const w = v.trim().toLowerCase();
    if (w === "low") return 1;
    if (w === "medium" || w === "med" || w === "mid") return 2;
    if (w === "high") return 3;
    v = Number(w);
  }
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  return Math.min(3, Math.max(1, Math.round(v))) as 1 | 2 | 3;
}

export const LEVEL_WORD = ["", "low", "medium", "high"] as const;

interface OptionLike {
  props?: { label?: unknown; x?: unknown; y?: unknown; more?: unknown; words?: unknown };
}

/** The qualities a chart compares, in order: x, y, then the appended ones. Two draw the grid, three or more a radar. */
export function qualityNames(props: { x?: unknown; y?: unknown; more?: unknown }): string[] {
  const more = Array.isArray(props.more)
    ? props.more.filter((m): m is string => typeof m === "string" && m.trim() !== "")
    : [];
  return [String(props.x ?? ""), String(props.y ?? ""), ...more];
}

/** An option's level on each quality, in the order of qualityNames; a missing or unreadable one reads as 2 (medium). */
export function levelsOf(
  props: { x?: unknown; y?: unknown; more?: unknown } | undefined,
  count: number,
): (1 | 2 | 3)[] {
  const raw = [props?.x, props?.y, ...(Array.isArray(props?.more) ? props.more : [])];
  return Array.from({ length: count }, (_, i) => cell(raw[i]) ?? 2);
}

/** The few words an option carries beside each level, in the order of qualityNames; "" where it gives none. */
export function wordsOf(words: unknown, count: number): string[] {
  const list = Array.isArray(words) ? words : [];
  return Array.from({ length: count }, (_, i) =>
    typeof list[i] === "string" ? list[i].trim() : "",
  );
}

/** What `check` says about a TradeoffChart: options off the grid, two in one cell, a default that is no option. */
export function tradeoffNotes(props: Record<string, unknown>): { code: string; message: string }[] {
  const out: { code: string; message: string }[] = [];
  const options: OptionLike[] = Array.isArray(props.options) ? props.options : [];
  const names = qualityNames(props);
  const radar = names.length >= 3;
  const cells = new Map<string, string>();
  const labels: string[] = [];
  for (const o of options) {
    const label = typeof o?.props?.label === "string" ? o.props.label : "";
    labels.push(label);
    const raw = [o?.props?.x, o?.props?.y, ...(Array.isArray(o?.props?.more) ? o.props.more : [])];
    const drawn = raw.map(cell);
    const bad = names.findIndex((_, i) => drawn[i] === undefined || drawn[i] === null);
    if (bad !== -1) {
      out.push({
        code: "tradeoff-position",
        message: radar
          ? `"${clip(label)}" has no level for "${clip(names[bad])}": give each of the ${names.length} qualities 1 (low) to 3 (high), in order.`
          : `"${clip(label)}" has no place on the grid: x and y are 1 (low) to 3 (high).`,
      });
      continue;
    }
    names.forEach((q, i) => {
      const v = raw[i];
      if (typeof v === "number" && (v < 1 || v > 3 || !Number.isInteger(v)))
        out.push({
          code: "tradeoff-position",
          message: `"${clip(label)}": ${radar ? clip(q) : i === 0 ? "x" : "y"} ${v} is drawn at ${drawn[i]}; use 1, 2 or 3.`,
        });
    });
    if (raw.length > names.length)
      out.push({
        code: "tradeoff-position",
        message: `"${clip(label)}" has ${raw.length} levels for ${names.length} qualities; name each extra quality in the chart's more.`,
      });
    const w = o?.props?.words;
    if (Array.isArray(w) && w.length > names.length)
      out.push({
        code: "tradeoff-words",
        message: `"${clip(label)}" has ${w.length} phrases for ${names.length} qualities; the extra ones are not shown.`,
      });
    if (radar) continue;
    const key = `${drawn[0]},${drawn[1]}`;
    const other = cells.get(key);
    if (other !== undefined)
      out.push({
        code: "tradeoff-overlap",
        message: `"${clip(label)}" and "${clip(other)}" share a cell; the grid stacks them. Place them apart, or say how they differ.`,
      });
    else cells.set(key, label);
  }
  if (options.length < 2)
    out.push({ code: "tradeoff-options", message: "A tradeoff needs at least two options." });
  const d = props.defaultValue;
  if (typeof d === "string" && d && !labels.includes(d))
    out.push({
      code: "tradeoff-default",
      message: `The default "${clip(d)}" is not one of the options' labels, so nothing is pre-picked.`,
    });
  return out;
}

// ── PlanStrip ──

export interface PlanSlot {
  start: number;
  end: number;
}

interface PartLike {
  props?: { after?: unknown; size?: unknown };
}

export type PartKind = "change" | "answer";

/** A part's kind: "answer" finds something out and ships nothing; anything else is a change. */
export function kindOf(raw: unknown): PartKind {
  return typeof raw === "string" && raw.trim().toLowerCase() === "answer" ? "answer" : "change";
}

/** "terminal=run", "terminal: run" or "terminal is run" as a question's name and the value it must hold. */
export function onlyIfOf(raw: unknown): { name: string; value: string } | null {
  if (typeof raw !== "string") return null;
  const m = raw.trim().match(/^([^\s=:]+)\s*(?:=|:|\bis\b)\s*(.+)$/);
  return m && m[2].trim() ? { name: m[1], value: m[2].trim() } : null;
}

/** The only-if row: the option's own words when the card shows them, else the question's name and value. */
export function onlyIfRow(
  cond: { name: string; value: string },
  label: string | undefined,
): string {
  return label ? `Only if you choose "${label}"` : `Only if: ${cond.name} is ${cond.value}`;
}

export type OnlyIfState = "filed" | "not filed" | "waiting for the answer";

/** Whether a part with an only-if is filed, from what the owner has picked (a value or a list of values). */
export function onlyIfState(cond: { name: string; value: string }, stored: unknown): OnlyIfState {
  // A choice stores a value or a list; a checkbox or switch group an object of ticked names ("Something else" is no name).
  const ticked =
    stored && typeof stored === "object" && !Array.isArray(stored)
      ? Object.entries(stored).flatMap(([k, v]) =>
          v === true && k !== "Something else" ? [k] : [],
        )
      : null;
  // An untouched checkbox group is an object with nothing ticked: that is an answer, not a wait.
  if (ticked && !ticked.length) return "not filed";
  const picked =
    ticked ??
    (Array.isArray(stored)
      ? stored
      : typeof stored === "boolean"
        ? [String(stored)]
        : typeof stored === "string" && stored
          ? [stored]
          : []);
  if (!picked.length) return "waiting for the answer";
  return picked.includes(cond.value) ? "filed" : "not filed";
}

/** Part numbers (1-based) a part waits on, kept to earlier parts that exist. */
export function afterOf(part: PartLike | undefined, index: number): number[] {
  const raw = part?.props?.after;
  const list = Array.isArray(raw) ? raw : typeof raw === "number" ? [raw] : [];
  const out: number[] = [];
  for (const n of list) {
    const v = typeof n === "string" ? Number(n) : n;
    if (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= index && !out.includes(v))
      out.push(v);
  }
  return out;
}

/** Each part's place on the plan's time axis: it starts when every part it waits on ends; `size` is its length. */
export function planSlots(parts: PartLike[]): { slots: PlanSlot[]; total: number } {
  const slots: PlanSlot[] = [];
  parts.forEach((p, i) => {
    const size = Number(p?.props?.size);
    const len = Number.isFinite(size) && size > 0 ? Math.min(size, 100) : 1;
    const start = Math.max(0, ...afterOf(p, i).map((n) => slots[n - 1].end));
    slots.push({ start, end: start + len });
  });
  return { slots, total: Math.max(1, ...slots.map((s) => s.end)) };
}

/** "Starts when you approve" or "Starts after part 1 merges", from what a part waits on. */
export function startsLine(after: number[]): string {
  if (!after.length) return "Starts when you approve";
  if (after.length === 1) return `Starts after part ${after[0]} merges`;
  return `Starts after all of these: ${after.map((n) => `part ${n} merges`).join(", ")}`;
}

export interface PlanPartFacts {
  title: string;
  kind: PartKind;
  goal: string;
  needs: number[];
  waitsFor: string;
  onlyIf: string;
  /** The row as drawn: what the owner reads. */
  onlyIfRow?: string;
  /** Null when the part has no only-if. */
  outcome: OnlyIfState | null;
  careful: boolean;
}

const oneLine = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

/** What the owner's approval tells the first mate: one line per part, worded so each can be filed as a task. */
export function planAnswer(parts: PlanPartFacts[]): string {
  const lines = parts.map((p, i) => {
    const bits = [
      `kind: ${p.kind}`,
      `goal: ${p.goal || "none given"}`,
      `needs: ${p.needs.length ? p.needs.map((n) => `part ${n}`).join(", ") : "nothing"}`,
    ];
    if (p.waitsFor) bits.push(`waits for: ${p.waitsFor}`);
    if (p.outcome) bits.push(`only if ${p.onlyIf}: ${p.outcome}`);
    bits.push(
      p.kind === "answer"
        ? "careful review: not offered"
        : `careful review: ${p.careful ? "yes" : "no"}`,
    );
    return `- part ${i + 1}: ${JSON.stringify(p.title)}, ${bits.join("; ")}`;
  });
  return [
    "Plan parts as the owner left them. If they approved, file each part marked filed or with no only-if as a task (an answer part finds something out and ships nothing); skip the ones not filed:",
    ...lines,
  ].join("\n");
}

export { oneLine as planLine };

/** What `check` says about a PlanStrip: a part waiting on itself, a later part, or one that is not there. */
export function planNotes(props: Record<string, unknown>): { code: string; message: string }[] {
  const out: { code: string; message: string }[] = [];
  const parts: (PartLike & { props?: { kind?: unknown; onlyIf?: unknown } })[] = Array.isArray(
    props.parts,
  )
    ? props.parts
    : [];
  parts.forEach((p, i) => {
    const kind = p?.props?.kind;
    if (typeof kind === "string" && !["change", "answer"].includes(kind.trim().toLowerCase()))
      out.push({
        code: "plan-kind",
        message: `Part ${i + 1} has kind ${JSON.stringify(kind)}: use "change" or "answer". It is read as a change.`,
      });
    const only = p?.props?.onlyIf;
    if (typeof only === "string" && only.trim() && !onlyIfOf(only))
      out.push({
        code: "plan-only-if",
        message: `Part ${i + 1}'s only-if ${JSON.stringify(only)} is not "question=value" (the question's name and the value that files it). It is ignored.`,
      });
    const goal = (p?.props as { goal?: unknown } | undefined)?.goal;
    if (typeof goal === "string" && goal.length > 200)
      out.push({
        code: "plan-goal",
        message: `Part ${i + 1}'s goal is ${goal.length} characters: keep it to one line (200), because the approval carries every goal and is refused past 8,000 characters.`,
      });
    const raw = p?.props?.after;
    const list = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw];
    for (const n of list)
      if (!(typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= i))
        out.push({
          code: "plan-after",
          message: `Part ${i + 1} waits on ${JSON.stringify(n)}: ${i ? `name an earlier part by its number (1 to ${i})` : "the first part waits on none"}. It is ignored.`,
        });
  });
  const sent = planAnswer(
    parts.map((p, i) => {
      const q = p?.props as
        | { title?: unknown; goal?: unknown; waitsFor?: unknown; kind?: unknown }
        | undefined;
      return {
        title: oneLine(q?.title) || `Part ${i + 1}`,
        kind: kindOf(q?.kind),
        goal: oneLine(q?.goal),
        needs: afterOf(p, i),
        waitsFor: oneLine(q?.waitsFor),
        onlyIf: "",
        outcome: null,
        careful: false,
      };
    }),
  );
  if (JSON.stringify(sent).length > 6000)
    out.push({
      code: "plan-size",
      message: `The plan's worded parts run ${sent.length} characters; the owner's approval is refused past 8,000 with the other answers. Shorten the titles, goals and events.`,
    });
  return out;
}

// ── WordingChange ──

export interface WordPiece {
  kind: "same" | "del" | "ins";
  text: string;
}

/** A word-level diff of two wordings: the words both keep, the ones removed and the ones added, in reading order. */
export function wordDiff(before: string, after: string): WordPiece[] {
  // Words with the space after them, so joining the pieces gives the text back.
  const split = (s: string) => s.match(/\s*\S+\s*/g) ?? [];
  const a = split(before);
  const b = split(after);
  const key = (w: string) => w.trim();
  // shortcut: LCS is quadratic; a wording longer than 400 words each side is shown as removed then added.
  if (a.length * b.length > 160_000)
    return merge([
      { kind: "del", text: before },
      { kind: "ins", text: after },
    ]);
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      dp[i][j] =
        key(a[i]) === key(b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: WordPiece[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && key(a[i]) === key(b[j])) {
      out.push({ kind: "same", text: b[j] });
      i++;
      j++;
    } else if (i < a.length && (j >= b.length || dp[i + 1][j] >= dp[i][j + 1])) {
      // Removed words before the added ones that take their place.
      out.push({ kind: "del", text: a[i++] });
    } else {
      out.push({ kind: "ins", text: b[j++] });
    }
  }
  return merge(out);
}

function merge(pieces: WordPiece[]): WordPiece[] {
  const out: WordPiece[] = [];
  for (const p of pieces) {
    if (!p.text) continue;
    const last = out[out.length - 1];
    if (last && last.kind === p.kind) last.text += p.text;
    else out.push({ ...p });
  }
  return out;
}

const clip = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// ── YourSteps ──

export interface OwnerStep {
  /** The YourStep statement's name; a plain string step has none. */
  id?: string;
  text: string;
  command: string;
  why: string;
  where: string;
  done: string;
}

const line = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

// Characters that draw as nothing or reorder what is drawn (controls, soft hyphen, zero-width,
// bidirectional and tag characters): they make a command read differently from what pasting it runs.
const UNSEEN =
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufeff\u{e0000}-\u{e007f}]/gu;

/** Drops a "$ " prompt copied along, when every line that starts a command has one. */
function withoutPrompts(text: string): string {
  const lines = text.split("\n");
  const starts = lines.map((l, i) => !!l.trim() && !lines[i - 1]?.endsWith("\\"));
  const prompted = lines.every((l, i) => !starts[i] || /^\s*\$ /.test(l));
  if (!prompted || !starts.includes(true)) return text;
  return lines.map((l, i) => (starts[i] ? l.replace(/^\s*\$ /, "") : l)).join("\n");
}

/**
 * The command as it is both shown and copied, so the owner pastes what they read. Markdown quoting
 * and a copied-along "$ " prompt go; no trailing newline, which would run the line on paste.
 */
export function commandText(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value
    .replace(/\r\n/g, "\n")
    .replace(UNSEEN, "")
    // A no-break space looks like a space, but a shell does not split words on it.
    .replace(/\u00a0/g, " ")
    .trim()
    .replace(/^```[\w-]*\n([\s\S]*?)\n?```$/, "$1")
    .replace(/^`([^`]*)`$/, "$1");
  return withoutPrompts(text)
    .replace(/^(?:[ \t]*\n)+/, "")
    .trimEnd();
}

/** `check`'s word on a command whose backslashes did not survive the page's string escapes. */
export function stepNotes(props: Record<string, unknown>): { code: string; message: string }[] {
  const command = typeof props.command === "string" ? props.command.replace(/\r\n/g, "\n") : "";
  // A lone \t, \r or \b in a path becomes a control character; one unknown escape keeps them all as typed.
  // Kept as typed, a string has no bare quote: one beside \" means the escapes were read, and the
  // backslash is the shell's own.
  const asTyped = command.includes('\\"') && !/(^|[^\\])"/.test(command);
  if (!asTyped && !/[\u0000-\u0009\u000b-\u001f]/.test(command)) return [];
  return [
    {
      code: "step-command",
      message:
        'The command holds a tab, a control character or \\": write every backslash as \\\\ and a quote as \\", or the owner copies something else.',
    },
  ];
}

/** YourSteps' list: plain strings and YourStep statements, in order; empty ones dropped. */
export function ownerSteps(steps: unknown): OwnerStep[] {
  if (!Array.isArray(steps)) return [];
  return steps.flatMap((s: unknown) => {
    const node =
      typeof s === "object" && s ? (s as { statementId?: unknown; props?: unknown }) : null;
    const props = (node?.props ?? {}) as Record<string, unknown>;
    const step: OwnerStep = {
      // The list numbers the steps itself: a number or bullet the agent wrote goes.
      text: line(node ? props.step : s).replace(/^(?:\d+[.)]|[-*•])\s+/, ""),
      command: commandText(props.command),
      why: line(props.why),
      where: line(props.where),
      done: line(props.done),
    };
    if (typeof node?.statementId === "string") step.id = node.statementId;
    return step.text || step.command ? [step] : [];
  });
}
