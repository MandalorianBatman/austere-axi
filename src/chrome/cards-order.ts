// The card grid's order (hub-cards.tsx): which cards show, in which sections, and the rule that a card being looked at
// never moves. Pure, so the tests read it without a page.
import type { CardGroup, CardKind, CardsResponse, HubCard } from "../shared/hub-api.ts";

export type CardSort = "attention" | "project" | "type" | "manual";

export const CARD_SORTS: { id: CardSort; label: string; hint: string }[] = [
  { id: "attention", label: "Attention", hint: "Needs you first, then priority, then oldest" },
  { id: "project", label: "Project", hint: "By project, most urgent first in each" },
  { id: "type", label: "Type", hint: "Attention, decision, plan, merge, note" },
  { id: "manual", label: "Manual", hint: "Drag cards where you want them" },
];

export const KINDS: { id: CardKind; label: string }[] = [
  { id: "attention", label: "Attention" },
  { id: "decision", label: "Decision" },
  { id: "plan", label: "Plan" },
  { id: "merge", label: "Merge" },
  { id: "note", label: "Note" },
];

/** The groups whose cards need the owner (an unread note too): drawn in full colour; Sent and Quiet are dimmed. */
const NEEDS: readonly CardGroup[] = [
  "Stopped on you",
  "Holding up work",
  "Waiting on you",
  "New since you looked",
];
export const needsYou = (c: Pick<HubCard, "group" | "draft">): boolean =>
  !c.draft && NEEDS.includes(c.group);
/** New or changed since you looked, or a reply in its thread came after (which never moves the card's group). */
export const unread = (
  c: Pick<HubCard, "seen_at" | "updated_at" | "unread_reply" | "draft">,
): boolean => (!c.draft && (c.seen_at == null || c.seen_at < c.updated_at)) || c.unread_reply;

/** The last reply in a card's thread (the First mate's or its crewmate's), or null. */
export const lastReply = (c: Pick<HubCard, "thread">): HubCard["thread"][number] | null =>
  c.thread.findLast((m) => m.who === "firstmate" || m.who === "crewmate") ?? null;

/** The first line of a message, cut to fit a grid card. */
export const firstLine = (text: string, max = 140): string => {
  const line = text.trim().split("\n")[0];
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** The dashboard's groups, as the sections run. */
const GROUP_ORDER: readonly CardGroup[] = [
  "Stopped on you",
  "Holding up work",
  "Waiting on you",
  "New since you looked",
  "Sent",
  "Quiet",
];

/** A First mate card, as far as placing it needs. */
export interface Placed {
  id: string;
  group: CardGroup;
  kind: CardKind;
  project: string | null;
  /** What a search reads: the title, the body's words and the task's key. */
  words: string;
}

/**
 * The sections with the First mate's cards in them: each joins its group (every sort but Attention has
 * one section), ahead of the others there, and passes the same project, kind and search filters.
 */
export function join<T extends Placed>(
  sections: CardSection[],
  extra: readonly T[],
  filter: CardFilter & { q: string },
  sort: CardSort,
): (CardSection & { extra: T[] })[] {
  const q = filter.q.toLowerCase();
  const kept = extra.filter(
    (c) =>
      (!filter.project || c.project === filter.project) &&
      (!filter.kind || c.kind === filter.kind) &&
      (!q || c.words.toLowerCase().includes(q)),
  );
  if (sort !== "attention") {
    if (!sections.length && !kept.length) return [];
    return [{ title: null, cards: sections.flatMap((s) => s.cards), extra: kept }];
  }
  return GROUP_ORDER.flatMap((title) => {
    const cards = sections.find((s) => s.title === title)?.cards ?? [];
    const mine = kept.filter((c) => c.group === title);
    return cards.length || mine.length ? [{ title, cards, extra: mine }] : [];
  });
}

/** A run of cards under a header (`title`), or with none (every sort but Attention). */
export interface CardSection {
  title: CardGroup | null;
  cards: HubCard[];
}

export interface CardFilter {
  /** A project's name; "" for every project. */
  project: string;
  /** "" for every kind. */
  kind: CardKind | "";
}

const KIND_ORDER = KINDS.map((k) => k.id);

/**
 * The sections to draw. The server's order is the attention order (its groups in order, most urgent first in each), so
 * the other sorts keep it as their tie-break. Manual: the saved order, cards it does not hold yet first. An empty group
 * has no section.
 */
export function arrange(
  data: CardsResponse,
  filter: CardFilter,
  sort: CardSort,
  manual: readonly string[],
): CardSection[] {
  const keep = (c: HubCard) =>
    (!filter.project || c.project === filter.project) && (!filter.kind || c.kind === filter.kind);
  if (sort === "attention")
    return data.groups
      .map((g) => ({ title: g.group, cards: g.cards.filter(keep) }))
      .filter((g) => g.cards.length > 0);
  const all = data.groups.flatMap((g) => g.cards);
  const rank = new Map(all.map((c, i) => [c.id, i]));
  const at = (c: HubCard) => rank.get(c.id) ?? 0;
  const cards = all.filter(keep);
  if (sort === "project")
    cards.sort(
      (a, b) =>
        Number(a.project == null) - Number(b.project == null) ||
        (a.project ?? "").localeCompare(b.project ?? "") ||
        at(a) - at(b),
    );
  else if (sort === "type")
    cards.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || at(a) - at(b));
  else {
    const saved = new Map(manual.map((id, i) => [id, i]));
    const pos = (c: HubCard) => saved.get(c.id) ?? -1;
    cards.sort((a, b) => pos(a) - pos(b) || at(a) - at(b));
  }
  return cards.length ? [{ title: null, cards }] : [];
}

/** The manual order with `id` moved next to `target` (before it, or after with `after`); cards it lacks keep their place. */
export function moveCard(
  order: readonly string[],
  shown: readonly string[],
  id: string,
  target: string,
  after: boolean,
): string[] {
  // Every card on screen is in the order from now on, in the order shown: a move is made on what the owner sees.
  const known = new Set(order);
  const full = [...shown.filter((x) => !known.has(x)), ...order];
  if (id === target) return full;
  const rest = full.filter((x) => x !== id);
  const i = rest.indexOf(target);
  if (i < 0) return full;
  rest.splice(after ? i + 1 : i, 0, id);
  return rest;
}

/**
 * What the grid shows while the owner looks at a card (a pointer over it, focus in it, or it open): the sections on
 * screen, in their order, each card with its newest data; a card that is gone stays until they look away. Not looking:
 * the newest. `held`: how many new cards wait.
 */
export function hold(
  shown: CardSection[],
  next: CardSection[],
  looking: boolean,
): { sections: CardSection[]; held: number } {
  if (!looking) return { sections: next, held: 0 };
  const latest = new Map(next.flatMap((s) => s.cards).map((c) => [c.id, c]));
  const on = new Set<string>();
  const sections = shown.map((s) => ({
    title: s.title,
    cards: s.cards.map((c) => {
      on.add(c.id);
      return latest.get(c.id) ?? c;
    }),
  }));
  let held = 0;
  for (const id of latest.keys()) if (!on.has(id)) held++;
  return { sections, held };
}
