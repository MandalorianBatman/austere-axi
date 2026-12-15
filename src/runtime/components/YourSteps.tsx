import React, { useState } from "react";
import { z } from "zod";
import type { RendererArgs } from "../../../types/pack.d.ts";
import { austereComponent } from "../define.ts";
import { Inline } from "./_card-view.tsx";

const stepsProps = z.object({ steps: z.array(z.string()), title: z.string().optional() });

function YourStepsView({ props }: RendererArgs<z.infer<typeof stepsProps>>) {
  // The list numbers the steps itself: a number or bullet the agent wrote goes.
  const steps = (props.steps ?? [])
    .filter((s) => typeof s === "string" && s.trim())
    .map((s) => s.trim().replace(/^(?:\d+[.)]|[-*•])\s+/, ""));
  // Ticks are the reader's own way to keep their place; they reach no one.
  const [done, setDone] = useState(() => new Set<number>());
  if (!steps.length) return null;
  return (
    <div
      className="austere-yoursteps"
      role="group"
      aria-label={props.title || "Only you can do these"}
    >
      <div className="austere-yoursteps-title">{props.title || "Only you can do these"}</div>
      <ol>
        {steps.map((s, i) => (
          <li
            key={i}
            className={done.has(i) ? "is-done" : undefined}
            data-austere-part={`step ${i + 1}`}
          >
            <input
              type="checkbox"
              aria-label={`Done: step ${i + 1}`}
              checked={done.has(i)}
              onChange={() =>
                setDone((prev) => {
                  const next = new Set(prev);
                  if (next.has(i)) next.delete(i);
                  else next.add(i);
                  return next;
                })
              }
            />
            <span className="austere-yoursteps-n" data-n={`${i + 1}.`} aria-hidden="true" />
            <span className="austere-yoursteps-text">
              <Inline text={s} />
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

export default austereComponent({
  name: "YourSteps",
  group: "Content",
  tier: "extended",
  props: stepsProps,
  description:
    'Steps only the reader can do (sign in, approve a payment, run a command on their machine), numbered, in a warning tone, each with a tick box for their own use. `code` in backticks shows as code. Clicked steps reach the agent as "step N".',
  renderer: YourStepsView,
  keywords: ["your steps", "manual steps", "you need to", "action required", "owner only", "todo"],
  example: `unstick = YourSteps(["Open a terminal in \`~/trail\`.", "Run \`git status\` and keep your side of \`calendar.ts\` and \`events.ts\`.", "Run \`git rebase --continue\`, then press Nudge."], "Only you can unstick this")`,
  stress: `stressSteps = YourSteps(["Run \`AUSTERE_AXI_STATE_DIR=/tmp/a/very/long/path/that/never/breaks/at/a/space/so/it/must/wrap npm run build\`", "", "Unclosed \`backtick at the end", "1. Already numbered step", "- bulleted step"])`,
});
