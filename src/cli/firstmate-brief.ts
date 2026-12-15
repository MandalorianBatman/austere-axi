// Telling firstmate's crewmates to post cards, without changing firstmate: its own extension point,
// config/brief-include.md, which bin/fm-brief.sh appends verbatim as the last section of every ship and scout brief
// ("# Home brief additions", below every other section). austere-axi writes only its own marked section there.
import fs from "node:fs";
import path from "node:path";

const BEGIN =
  "<!-- austere-axi cards: begin. `austere-axi card firstmate <home> --brief` rewrites what is between these lines -->";
const END = "<!-- austere-axi cards: end -->";

/** What a crewmate is told. Short: it is read in every brief. */
export const BRIEF_TEXT = `## Cards for the captain

The captain answers you on austere-axi's card dashboard. When you need a decision, when your PR is ready to merge, or when you are stuck, post a card for your task first, then write your status line as this brief says:

    austere-axi card post --task "$FM_TASK_ID" --title "<one line>" --body <file> [--action "<choice>"]... [--kind plan]

The body is OpenUI Lang (the austere-cards skill, or \`austere-axi components show <Name>\`). Per kind:
- Decision: TradeoffChart, with your default picked.
- Plan to approve (\`--kind plan\`): PlanStrip.
- PR ready: RiskRadar, CheckedFacts, and WordingChange for changed instructions or prompts.
- Stuck on something only the captain can do: YourSteps.

Plain words, one fact per sentence, a default for every question. A body with errors is refused with them; fix it and post again. \`austere-axi card answer <id> --wait 30m\` waits for the captain's answer when you need it to go on. To say something in the card's thread (what you did with their answer), \`austere-axi card reply --task "$FM_TASK_ID" --body -\` with your words on stdin.`;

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
