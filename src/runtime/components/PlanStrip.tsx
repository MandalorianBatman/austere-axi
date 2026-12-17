import React, { useEffect, useState } from "react";
import { z } from "zod";
import {
  useFormName,
  useGetFieldValue,
  useIsStreaming,
  useSetFieldValue,
} from "@openuidev/react-lang";
import type { RendererArgs } from "../../../types/pack.d.ts";
import { onQuestions, optionWords } from "../card-questions.tsx";
import { CONTENT_SLOTS, austereComponent } from "../define.ts";
import yourSteps from "./YourSteps.tsx";
import {
  afterOf,
  kindOf,
  onlyIfOf,
  onlyIfRow,
  onlyIfState,
  planAnswer,
  planLine,
  planSlots,
  startsLine,
  type PlanPartFacts,
} from "./_card-parse.ts";

const YourStep = yourSteps[1];

const PlanPart = austereComponent({
  name: "PlanPart",
  group: "Forms",
  tier: "extended",
  props: z.object({
    title: z.string(),
    after: z.array(z.number()).optional(),
    careful: z.boolean().optional(),
    note: z.string().optional(),
    size: z.number().optional(),
    kind: z.string().optional(),
    onlyIf: z.string().optional(),
    waitsFor: z.string().optional(),
    goal: z.string().optional(),
  }),
  description:
    "A PlanStrip part. after: earlier part numbers that merge first. careful true/false: tick offered. kind: change or answer (ships nothing, no tick). onlyIf: question=value, filed only on that answer. waitsFor: outside event. goal: what done looks like. note, size.",
  renderer: () => null,
  slots: null,
  tagged: false,
});

const planProps = z.object({
  parts: z.array(PlanPart.definition.ref),
  name: z.string().optional(),
  steps: z.array(z.union([z.string(), YourStep.definition.ref])).optional(),
});

interface PartNode {
  statementId?: string;
  props?: {
    title?: unknown;
    after?: unknown;
    careful?: unknown;
    note?: unknown;
    size?: unknown;
    kind?: unknown;
    onlyIf?: unknown;
    waitsFor?: unknown;
    goal?: unknown;
  };
}

interface StepNode {
  statementId?: string;
  props?: { step?: unknown; after?: unknown };
}

const sameList = (a: unknown, b: string[]) =>
  Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i]);

const careful1 = (p: PartNode) => kindOf(p?.props?.kind) === "change";

function PlanStripView({ props }: RendererArgs<z.infer<typeof planProps>>) {
  const formName = useFormName();
  const getFieldValue = useGetFieldValue();
  const setFieldValue = useSetFieldValue();
  const streaming = useIsStreaming();
  const field = props.name || "careful";
  // The question the only-if names reports its option words once it is drawn: draw them again then.
  const [, setAsked] = useState(0);
  useEffect(() => onQuestions(() => setAsked((n) => n + 1)), []);
  const parts = (props.parts ?? []) as PartNode[];
  const steps = ((props.steps ?? []) as (StepNode | string)[]).flatMap((s) => {
    const text = planLine(typeof s === "string" ? s : s?.props?.step);
    return text ? [{ text, node: typeof s === "string" ? undefined : s }] : [];
  });
  const { slots, total: partsTotal } = planSlots(parts);
  const stepSlots = steps.map((s) => {
    const waits = afterOf(s.node, parts.length);
    const start = Math.max(0, ...waits.map((n) => slots[n - 1].end));
    return { start, end: start + 1, waits };
  });
  const total = Math.max(partsTotal, ...stepSlots.map((s) => s.end));
  // The parts to build with a careful review, by number: what the form sends. Untouched, the ones marked true.
  // An answer part ships nothing, so it takes no tick.
  const shown = parts.flatMap((p, i) =>
    p?.props?.careful === true && careful1(p) ? [String(i + 1)] : [],
  );
  const stored = getFieldValue(formName, field);
  const careful: string[] = Array.isArray(stored)
    ? stored.filter((v): v is string => typeof v === "string")
    : shown;
  const facts: PlanPartFacts[] = parts.map((p, i) => {
    const cond = onlyIfOf(p?.props?.onlyIf);
    return {
      title: (typeof p?.props?.title === "string" && p.props.title.trim()) || `Part ${i + 1}`,
      kind: kindOf(p?.props?.kind),
      goal: planLine(p?.props?.goal),
      needs: afterOf(p, i),
      waitsFor: planLine(p?.props?.waitsFor),
      onlyIf: cond ? `${cond.name} is ${cond.value}` : "",
      onlyIfRow: cond ? onlyIfRow(cond, optionWords(cond.name, cond.value)) : "",
      outcome: cond ? onlyIfState(cond, getFieldValue(formName, cond.name)) : null,
      careful: careful1(p) && careful.includes(String(i + 1)),
    };
  });
  // Only a plan that uses the added props sends its worded parts: older plans send what they always did.
  const worded = parts.some(
    (p) => p?.props?.kind || p?.props?.onlyIf || p?.props?.waitsFor || p?.props?.goal,
  );
  const answer = worded ? planAnswer(facts) : "";
  const answerField = `${field}_plan`;
  // No dependency list: a restore of saved values can drop the default in the pass that stored it.
  useEffect(() => {
    const offered = parts.some((p) => typeof p?.props?.careful === "boolean");
    if (!streaming && offered && getFieldValue(formName, field) === undefined)
      setFieldValue(formName, "PlanStrip", field, shown, false);
    if (!streaming && answer && getFieldValue(formName, answerField) !== answer)
      setFieldValue(formName, "PlanStrip", answerField, answer, false);
  });
  const toggle = (n: string) => {
    if (streaming) return;
    const next = careful.includes(n) ? careful.filter((v) => v !== n) : [...careful, n].sort();
    if (!sameList(stored, next)) setFieldValue(formName, "PlanStrip", field, next, true);
  };
  if (!parts.length) return null;
  const pct = (v: number) => `${(v / total) * 100}%`;
  return (
    <div className="austere-plan">
      <div className="austere-plan-head" aria-hidden="true">
        <span>When each part and step starts</span>
        <span className="austere-plan-you">You approve</span>
      </div>
      <ol>
        {parts.map((p, i) => {
          const n = String(i + 1);
          const f = facts[i];
          const note = typeof p?.props?.note === "string" ? p.props.note : "";
          const isAnswer = f.kind === "answer";
          const offered = typeof p?.props?.careful === "boolean" && !isAnswer;
          const on = f.careful;
          const slot = slots[i];
          return (
            <li
              key={p?.statementId ?? n}
              className="austere-plan-row"
              data-oui-id={p?.statementId}
              data-oui-c="PlanPart"
            >
              <span className="austere-plan-n" data-n={n} aria-hidden="true" />
              <div className="austere-plan-text">
                <div className="austere-plan-title" data-austere-part={`part ${n}`}>
                  {f.title}
                  {isAnswer ? (
                    <span className="austere-plan-tag">Finds out, ships nothing</span>
                  ) : null}
                </div>
                {f.goal ? <div className="austere-plan-goal">{f.goal}</div> : null}
                <div className="austere-plan-starts">{startsLine(f.needs)}</div>
                {f.waitsFor ? (
                  <div className="austere-plan-starts">Also waits for: {f.waitsFor}</div>
                ) : null}
                {f.onlyIf ? (
                  <div className="austere-plan-starts">
                    {f.onlyIfRow}
                    {f.outcome === "waiting for the answer" ? " (not answered yet)" : ""}
                  </div>
                ) : null}
                {offered ? (
                  <label className="austere-plan-careful">
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={streaming}
                      onChange={() => toggle(n)}
                    />
                    <span>
                      Build part {n} with a careful review
                      {p?.props?.careful === true ? (
                        <span className="austere-chip-default">Default</span>
                      ) : null}
                    </span>
                  </label>
                ) : null}
                {note ? <div className="austere-plan-note">{note}</div> : null}
              </div>
              <div className="austere-plan-lane" aria-hidden="true">
                {slot.start > 0 ? (
                  <i className="austere-plan-link" style={{ left: pct(slot.start) }} />
                ) : null}
                <i
                  className={`austere-plan-bar${on ? " is-careful" : ""}${f.outcome === "not filed" ? " is-skipped" : ""}`}
                  style={{ left: pct(slot.start), width: pct(slot.end - slot.start) }}
                />
              </div>
            </li>
          );
        })}
        {steps.map((st, i) => {
          const slot = stepSlots[i];
          return (
            <li
              key={st.node?.statementId ?? `step${i}`}
              className="austere-plan-row"
              data-oui-id={st.node?.statementId}
              data-oui-c="YourStep"
            >
              <span className="austere-plan-n" data-n="◆" aria-hidden="true" />
              <div className="austere-plan-text">
                <div className="austere-plan-title" data-austere-part={`your step ${i + 1}`}>
                  {st.text}
                  <span className="austere-plan-tag">Only you can do this</span>
                </div>
                <div className="austere-plan-starts">{startsLine(slot.waits)}</div>
              </div>
              <div className="austere-plan-lane" aria-hidden="true">
                {slot.start > 0 ? (
                  <i className="austere-plan-link" style={{ left: pct(slot.start) }} />
                ) : null}
                <i
                  className="austere-plan-bar is-yours"
                  style={{ left: pct(slot.start), width: pct(slot.end - slot.start) }}
                />
              </div>
            </li>
          );
        })}
      </ol>
      {parts.some((p) => typeof p?.props?.careful === "boolean") ? (
        <div className="austere-plan-key" aria-hidden="true">
          Striped bar: built with a careful review
        </div>
      ) : null}
    </div>
  );
}

const PlanStrip = austereComponent({
  name: "PlanStrip",
  group: "Forms",
  tier: "extended",
  props: planProps,
  slots: [...CONTENT_SLOTS, "FormControl.input"],
  description:
    'A plan\'s numbered parts, when each starts, and a bar on a time line. Careful-review ticks are sent under name (default "careful"). steps: owner-only steps. kind, onlyIf, waitsFor or goal also send the worded plan as name_plan. Notes say "part N" or "your step N".',
  renderer: PlanStripView,
  keywords: [
    "plan",
    "parts",
    "steps",
    "gantt",
    "schedule",
    "order",
    "careful review",
    "dependencies",
  ],
  example: `budgetPlan = PlanStrip([planTable, planCheck, planInvite, planSplit], "careful", [planKey])
planTable = PlanPart("The budgets table", [], false, null, 1, "change", null, null, "Budgets saved by month.")
planCheck = PlanPart("Find out how bills are shared today", [], null, null, 1, "answer", null, null, "A list of who pays what.")
planInvite = PlanPart("Invite Sam with their own sign-in", [1], true, "It touches sign-in, so a second crewmate checks it.", 1.2, "change", null, "Sam's provider release")
planSplit = PlanPart("Split a bill between you", [1, 2], null, "Only if you keep Bills and utilities in question 2.", 1, "change", "categories=bills")
planKey = YourStep("Add Sam's sign-in key in settings", null, null, null, null, [3])`,
  stress: `stressPlanStrip = PlanStrip([psp1, psp2, psp3, psp4, psp5, psp6], "careful_review_parts_with_a_long_field_name", ["A step with a very_long_unbroken_word_that_must_wrap_inside_the_row_on_a_phone_screen_somehow", psp7])
psp1 = PlanPart("A part title so long it has to wrap on a phone: migrate_every_session_row_to_the_new_read_through_cache_layer", [3, 0, 9], true)
psp2 = PlanPart("", [1, 1], false, "Note_with_no_spaces_at_all_that_must_wrap_inside_the_row_on_a_phone_screen_somehow")
psp3 = PlanPart("Waits on itself", [3], null, null, 40)
psp4 = PlanPart("Huge size", [2], true, null, 1000)
psp5 = PlanPart("Negative size", [4], false, null, -3)
psp6 = PlanPart("Hostile new props", [1], true, null, 1, "unknown", "no_separator_here", "an_outside_event_with_no_spaces_that_must_wrap_inside_the_row_on_a_phone", "A goal_with_no_spaces_that_must_wrap_inside_the_row_on_a_phone_screen_somehow")
psp7 = YourStep("", null, null, null, null, [9, 0])`,
});

export default [PlanStrip, PlanPart];
