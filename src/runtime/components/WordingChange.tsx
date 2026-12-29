import React, { useMemo } from "react";
import { z } from "zod";
import type { RendererArgs } from "../../../types/pack.d.ts";
import { austereComponent } from "../define.ts";
import { wordDiff } from "./_card-parse.ts";

const wordingProps = z.object({
  before: z.string(),
  after: z.string(),
  where: z.string().optional(),
});

function WordingChangeView({ props }: RendererArgs<z.infer<typeof wordingProps>>) {
  const before = typeof props.before === "string" ? props.before : "";
  const after = typeof props.after === "string" ? props.after : "";
  const pieces = useMemo(() => wordDiff(before, after), [before, after]);
  return (
    <figure className="austere-wording">
      {props.where ? <figcaption>{props.where}</figcaption> : null}
      <p>
        {pieces.map((p, i) =>
          p.kind === "del" ? (
            <del key={i} data-austere-part={`removed: ${p.text.trim()}`}>
              {p.text}
            </del>
          ) : p.kind === "ins" ? (
            <ins key={i} data-austere-part={`added: ${p.text.trim()}`}>
              {p.text}
            </ins>
          ) : (
            <span key={i}>{p.text}</span>
          ),
        )}
      </p>
    </figure>
  );
}

export default austereComponent({
  name: "WordingChange",
  group: "Content",
  tier: "extended",
  props: wordingProps,
  description:
    "Old and new wording of a standing instruction (a rule, a prompt, help text), shown as one text with removed words struck out and added words marked. where names the file or setting. Clicked changes reach the agent as removed: or added: words.",
  renderer: WordingChangeView,
  keywords: [
    "wording",
    "instruction",
    "rule",
    "prompt",
    "text change",
    "before after",
    "rename",
    "copy",
  ],
  example: `helpText = WordingChange("Add a book you have finished. Use --done to mark it read.", "Add a book you are reading or have read. Use --done to mark it read.", "shelf --help")`,
  stress: `stressWording = WordingChange("", "A_brand_new_instruction_with_no_spaces_that_must_wrap_inside_the_card_on_a_phone_screen_without_overflowing_it", "AGENTS.md › Rules › a heading path that is long enough to wrap twice on a phone")`,
});
