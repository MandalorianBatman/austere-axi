// What a card body's choice questions tell the hub and the card's author. The runtime, the hub and
// the CLI all read it, so it stays free of Node and browser APIs.

/** The row every choice question ends with. */
export const OTHER = "Something else";

/** The form value beside a question's own that says whether the owner touched it. */
export const metaKey = (name: string) => `${name}~card`;
export const isMetaKey = (name: string) => name.endsWith("~card");

/** How an answer stands against the author's default. */
export type CardAnswerHow = "changed" | "proposed" | "skipped" | "written";

export interface CardAnswerQuestion {
  name: string;
  /** The values picked among the question's options, and their labels. */
  values: string[];
  labels: string[];
  how: CardAnswerHow;
  /** What was written under "Something else". */
  written?: string;
}

/** A question as the card's frame reports it; `how` is null while a required one is untouched. */
export interface CardQuestion extends Omit<CardAnswerQuestion, "how"> {
  /** form.name, or the name outside a form. */
  key: string;
  required: boolean;
  answered: boolean;
  touched: boolean;
  /** Optional, untouched, and showing the author's default. */
  defaulted: boolean;
  how: CardAnswerHow | null;
}

const HOW: Record<CardAnswerHow, string> = {
  changed: "changed",
  proposed: "as proposed",
  skipped: "as proposed",
  written: "written in",
};

const option = (value: string, label: string | undefined) =>
  label && label !== value ? `${JSON.stringify(label)} (${value})` : JSON.stringify(value);

/** One line per question, as the card's author reads it: `- name: "Label" (value), changed`. */
export function questionLines(questions: readonly CardAnswerQuestion[]): string[] {
  return questions.map((q) => {
    const parts = q.values.map((v, i) => option(v, q.labels[i]));
    if (q.how === "skipped")
      return parts.length
        ? `- ${q.name}: skipped, default ${parts.join(", ")}, as proposed`
        : `- ${q.name}: skipped`;
    if (q.written !== undefined) parts.push(JSON.stringify(q.written));
    return `- ${q.name}: ${parts.join(", ") || "no answer"}, ${HOW[q.how]}`;
  });
}

/** Above the picks sent with a reply in words: they inform it and approve nothing. */
export const REPLY_SETTINGS_HEAD = "Current settings (context, not permission):";
