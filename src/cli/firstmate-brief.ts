// Telling firstmate to post cards, without changing firstmate. Its crewmates: its own extension point,
// config/brief-include.md, which bin/fm-brief.sh appends verbatim as the last section of every ship and scout brief
// ("# Home brief additions", below every other section). austere-axi writes only its own marked section there.
// Its First mate, which reads no brief: one inbox note (fm-inbox.sh) asking it to keep the instructions as a captain
// preference, so austere-axi never writes the home's data/captain.md. What was sent is a `card_messages` row.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type * as sqlite from "node:sqlite";
import { recordSent } from "./card-thread.ts";
import { announceNote, sendNote, type InboxRunner } from "./firstmate-inbox.ts";
import { shellWord } from "../shared/shell-word.ts";

const BEGIN =
  "<!-- austere-axi cards: begin. `austere-axi card firstmate <home> --brief` rewrites what is between these lines -->";
const END = "<!-- austere-axi cards: end -->";

/** What a crewmate is told. Short: it is read in every brief. */
export const BRIEF_TEXT = `## Cards for the captain

The captain answers you on austere-axi's card dashboard. When you need a decision, when your PR is ready to merge, or when you are stuck, post a card for your task first, then write your status line as this brief says:

    austere-axi card post --task "$FM_TASK_ID" --title "<one line>" --body <file> [--picture <file>]... [--action "<choice>"]... [--no "<refusal>"] [--kind plan]

The body is OpenUI Lang (the austere-cards skill, or \`austere-axi components show <Name>\`). Per kind:
- Decision: TradeoffChart, with your default named. A third quality draws a radar per option; give each option a few words per quality, and tag what the project does now (As built).
- Plan to approve (\`--kind plan\`): PlanStrip. A PlanPart may be kind "answer" (finds something out, ships nothing, no careful tick), carry an only-if ("question=value"), a waits-for event and a goal; the owner's own steps go in its steps list. Post it with \`--action Approve\` first, then \`--action "Change it"\`: the first button approves, and only it sends the parts to the first mate, which files them as tasks in a note of its own, so you start none yourself.
- PR ready: the headings Why, What changed, Before, After; RiskRadar, CheckedFacts, and WordingChange for changed instructions or prompts. When the PR changes a screen, add Before and After pictures; BeforeAfter shows one view both ways. The hub shows the PR's checks, review, link and size: leave them out.
- Stuck on something only the captain can do: YourSteps, with a YourStep(step, command, why only them, where, done when) per step. Buttons: --action Done, --action "It failed" and --no "Not now". On the captain's own computer a step's command also has Run in Terminal, and exit status 0 on every step answers Done for them: give only commands that are safe to run as written, with no placeholder to fill in, and name another computer in where.

A card with three or more sections or pictures: post it early with \`--draft\`, its root naming the sections (\`root = Stack([why, plan, more])\`), then write one at a time with \`austere-axi card patch --task "$FM_TASK_ID" --body -\`, each with every statement it uses (and its \`--picture\`). The captain watches it fill in and can answer once nothing is pending, so write your status line after the last patch.
Each screenshot goes in with \`--picture <file>\`, and the body draws it by its file name: \`Image("<alt>", "after.png")\`.
To give the captain a report, log or recording to open or keep, add \`--file <path>\` (repeatable); the files go when the question ends or the task is done.

Keep the answer, figures and questions open. Fold reasons, evidence, a builder's spec and paths under titles that name them: \`Accordion([why, checks], "closed")\`, \`why = AccordionItem("why", "Why this one", [text])\`.

Plain words, one fact per sentence, a default for every question. The captain sees your default tagged Recommended and picks; pass {required: false} as the rules argument of a question they may skip. Put the choice you recommend first: it waits for their answers. A body with errors is refused with them; fix it and post again. Do not wait for the answer with \`card answer --wait\`: write your status line and end your turn. The captain's answer on your card (a button, form values, a reply, notes) arrives in your steering inbox, as a message that names your card and ends with an \`austere request\` line: read it, do the work, and answer once in the card's thread with \`austere-axi card reply --task "$FM_TASK_ID" --body -\` and your words on stdin. It never changes the card.`;

const SECTION = `${BEGIN}\n${BRIEF_TEXT}\n${END}`;

export function briefFile(home: string): string {
  return path.join(home, "config", "brief-include.md");
}

/** Where austere-axi's section is in `text`: null when there is none. Throws when its end line is gone. */
function find(text: string): { start: number; end: number } | null {
  const start = text.indexOf(BEGIN);
  if (start < 0) return null;
  const end = text.indexOf(END, start);
  if (end < 0) throw new Error(`${END} is missing; fix the austere-axi section by hand`);
  return { start, end: end + END.length };
}

function read(home: string): string | null {
  try {
    return fs.readFileSync(briefFile(home), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Whether the home's crewmates are told: current, outdated (an older austere-axi wrote it) or missing. */
export function briefState(home: string): "current" | "outdated" | "missing" {
  const text = read(home);
  if (!text?.includes(BEGIN)) return "missing";
  let at: { start: number; end: number } | null;
  try {
    at = find(text);
  } catch {
    // Its end line is gone: --brief says what to fix.
    return "outdated";
  }
  if (!at) return "missing";
  return text.slice(at.start, at.end) === SECTION ? "current" : "outdated";
}

/** Write or update the section, leaving the rest of the file as it is. */
export function writeBrief(home: string): "added" | "updated" | "unchanged" {
  if (!fs.existsSync(path.join(home, "config"))) throw new Error(`${home} has no config folder`);
  const text = read(home) ?? "";
  const at = find(text);
  if (at && text.slice(at.start, at.end) === SECTION) return "unchanged";
  const next = at
    ? text.slice(0, at.start) + SECTION + text.slice(at.end)
    : `${text.trimEnd() ? `${text.trimEnd()}\n\n` : ""}${SECTION}\n`;
  fs.writeFileSync(briefFile(home), next);
  return at ? "updated" : "added";
}

/** Take the section out; a file left with nothing else in it goes. False when there was none. */
export function removeBrief(home: string): boolean {
  const text = read(home);
  const at = text === null ? null : find(text);
  if (text === null || !at) return false;
  // The inverse of writeBrief's append: the section, its line end, and the blank line put before it.
  let before = text.slice(0, at.start);
  let after = text.slice(at.end);
  if (after.startsWith("\n")) after = after.slice(1);
  if ((!after || after.startsWith("\n")) && before.endsWith("\n\n")) before = before.slice(0, -1);
  const rest = before + after;
  if (rest.trim()) fs.writeFileSync(briefFile(home), rest);
  else fs.rmSync(briefFile(home));
  return true;
}

/** The `card_messages` thread of what austere-axi told the First mate. */
const MATE_REF = "mate";
/** How the note that takes the instructions back begins, in every version of it. */
const MATE_OFF = "austere-axi, for the captain: please drop a captain preference.";
const MATE_HEADING = "## Decisions on austere-axi cards";

/** The note that tells the First mate of `home` to post a held decision's card. */
export function mateText(home: string): string {
  return `austere-axi, for the captain: please keep this as a captain preference. Put the section below in data/captain.md, in place of any earlier one with the same heading, then acknowledge this note.

${MATE_HEADING}

The captain reads your decisions as cards on austere-axi's dashboard. Before you hold a decision for the captain (\`bin/fm-captain-hold.sh hold <id>\`), post that task's card:

    austere-axi card post --firstmate ${shellWord(home)} --task <id> --title "<one line>" --body <file> [--picture <file>]... [--action "<choice>"]... [--no "<refusal>"]

The body is OpenUI Lang (the austere-cards skill, or \`austere-axi components show <Name>\`):
- A choice: TradeoffChart, with your default named. A third quality draws a radar per option; give each option a few words per quality, and tag what the project does now (As built).
- How something works: Drawing, Flowchart or Architecture.
- Changed wording: WordingChange.
- A screen: give each screenshot with --picture and draw it with \`Image("<alt>", "<file name>")\`.

Keep the answer, figures and questions open. Fold reasons, evidence and paths under titles that name them: \`Accordion([why], "closed")\`.

A body with errors is refused with them; fix it and post again. Then hold the task, and in your chat reply name the card in one line.`;
}

const MATE_OFF_TEXT = `${MATE_OFF} Remove the section "${MATE_HEADING.slice(3)}" from data/captain.md if you kept it, then acknowledge this note.`;

interface Told {
  id: number;
  text: string;
  note_id: string | null;
  announced: number;
}

function lastTold(db: sqlite.DatabaseSync, home: string): Told | undefined {
  return db
    .prepare(
      "SELECT id, text, note_id, announced FROM card_messages WHERE ref = ? AND home = ? AND who = 'you' ORDER BY id DESC LIMIT 1",
    )
    .get(MATE_REF, home) as Told | undefined;
}

export type ToldState = "current" | "outdated" | "missing";

/** Whether the home's First mate was told: current, outdated (other wording) or missing (never, or taken back). */
export function mateTold(db: sqlite.DatabaseSync, home: string): ToldState {
  const last = lastTold(db, home);
  if (!last || last.text.startsWith(MATE_OFF)) return "missing";
  return last.text === mateText(home) ? "current" : "outdated";
}

/** Send `text` to the First mate and record it; a send that saved nothing throws and records nothing. */
async function tell(
  db: sqlite.DatabaseSync,
  home: string,
  text: string,
  run: InboxRunner | undefined,
): Promise<{ announced: boolean }> {
  // The inbox answers a request id it has seen with the old note: the count makes a later send of the same words
  // (after --off) a new note, while a retry of a send that saved nothing keeps its id.
  const { n } = db
    .prepare("SELECT COUNT(*) AS n FROM card_messages WHERE ref = ? AND home = ?")
    .get(MATE_REF, home) as { n: number };
  const hash = crypto.createHash("sha256").update(text).digest("hex").slice(0, 12);
  const requestId = `austere-${MATE_REF}-${hash}-${n}`;
  const note = await sendNote(home, requestId, text, run);
  recordSent(db, { ref: MATE_REF, home, text, at: Date.now(), note: { ...note, requestId } });
  return { announced: note.announced || note.acknowledged };
}

/** Wake the First mate for a note that was saved without it; true once it is woken. */
async function wake(
  db: sqlite.DatabaseSync,
  home: string,
  last: Told,
  run: InboxRunner | undefined,
): Promise<boolean> {
  if (last.announced || !last.note_id) return true;
  if (!(await announceNote(home, last.note_id, run))) return false;
  db.prepare("UPDATE card_messages SET announced = 1 WHERE id = ?").run(last.id);
  return true;
}

/** Tell the First mate, once for each wording. `announced` false: the note is saved and the First mate not woken. */
export async function tellMate(
  db: sqlite.DatabaseSync,
  home: string,
  run?: InboxRunner,
): Promise<{ sent: boolean; announced: boolean }> {
  if (mateTold(db, home) === "current")
    return { sent: false, announced: await wake(db, home, lastTold(db, home)!, run) };
  return { sent: true, ...(await tell(db, home, mateText(home), run)) };
}

/** Ask the First mate to drop the instructions; null when it was not told. */
export async function untellMate(
  db: sqlite.DatabaseSync,
  home: string,
  run?: InboxRunner,
): Promise<{ announced: boolean } | null> {
  if (mateTold(db, home) === "missing") {
    const last = lastTold(db, home);
    // A removal saved without a wake: asking again wakes the First mate for it.
    return last && !last.announced ? { announced: await wake(db, home, last, run) } : null;
  }
  return tell(db, home, MATE_OFF_TEXT, run);
}
