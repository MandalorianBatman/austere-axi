import React, { useState } from "react";
import { z } from "zod";
import type { RendererArgs } from "../../../types/pack.d.ts";
import { austereComponent } from "../define.ts";
import { Inline } from "./_card-view.tsx";

const factsProps = z.object({
  facts: z.array(z.string()),
  how: z.string().optional(),
  notDone: z.array(z.string()).optional(),
});

/** A fold of its own: local UI state only. */
function Fold({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="austere-facts-fold">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {title}
      </button>
      {open ? <div className="austere-facts-body">{children}</div> : null}
    </div>
  );
}

const lines = (list: unknown): string[] =>
  Array.isArray(list) ? list.filter((s): s is string => typeof s === "string" && !!s.trim()) : [];

function CheckedFactsView({ props }: RendererArgs<z.infer<typeof factsProps>>) {
  const facts = lines(props.facts);
  const notDone = lines(props.notDone);
  const how = typeof props.how === "string" ? props.how.trim() : "";
  if (!facts.length && !how && !notDone.length) return null;
  return (
    <div className="austere-facts">
      <ul>
        {facts.map((f, i) => (
          <li key={i} data-austere-part={`fact ${i + 1}`}>
            <span className="austere-facts-tick" aria-hidden="true" />
            <span>
              <Inline text={f} />
            </span>
          </li>
        ))}
      </ul>
      {how ? (
        <Fold title="How it was checked">
          {how.split(/\n\s*\n/).map((para, i) => (
            <p key={i} data-austere-part="how it was checked">
              <Inline text={para} />
            </p>
          ))}
        </Fold>
      ) : null}
      {notDone.length ? (
        <Fold title="Not done">
          <ul className="austere-facts-notdone">
            {notDone.map((f, i) => (
              <li key={i} data-austere-part={`not done ${i + 1}`}>
                <Inline text={f} />
              </li>
            ))}
          </ul>
        </Fold>
      ) : null}
    </div>
  );
}

export default austereComponent({
  name: "CheckedFacts",
  group: "Content",
  tier: "extended",
  props: factsProps,
  description:
    'Facts the agent checked, each with a tick, plus "How it was checked" (paragraphs) and "Not done" (lines), both folded. `code` in backticks shows as code. Clicked facts reach the agent as "fact N".',
  renderer: CheckedFactsView,
  keywords: ["checked", "verified", "evidence", "tests", "how it was checked", "not done", "merge"],
  example: `checks = CheckedFacts(["The file opens in Numbers and Excel.", "214 rows for November, the same count as the page.", "Amounts keep two decimals."], "Exported November from the dev database and opened the file in both apps.\\n\\nRan \`npm test\`: 412 pass.", ["No export for a custom date range yet. That is LDG-19 in the backlog."])`,
  stress: `stressChecks = CheckedFacts(["", "A_fact_with_no_spaces_that_must_wrap_inside_the_card_on_a_phone_screen_without_overflowing_the_column", "\`npx vitest run src/spending/export-csv.test.ts --reporter=verbose --coverage\`"], "", [""])`,
});
