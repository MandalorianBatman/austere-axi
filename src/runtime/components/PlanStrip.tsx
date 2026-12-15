import React, { useEffect } from "react";
import { z } from "zod";
import {
  useFormName,
  useGetFieldValue,
  useIsStreaming,
  useSetFieldValue,
} from "@openuidev/react-lang";
import type { RendererArgs } from "../../../types/pack.d.ts";
import { CONTENT_SLOTS, austereComponent } from "../define.ts";
import { afterOf, planSlots, startsLine } from "./_card-parse.ts";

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
  }),
  description:
    "One part of a PlanStrip. after: the numbers of earlier parts that must merge first (none: it starts when the plan is approved). careful true or false offers a careful-review checkbox, ticked when true. note: one line under it. size: its relative length (default 1).",
  renderer: () => null,
  slots: null,
  tagged: false,
});

const planProps = z.object({
  parts: z.array(PlanPart.definition.ref),
  name: z.string().optional(),
});

interface PartNode {
  statementId?: string;
  props?: { title?: unknown; after?: unknown; careful?: unknown; note?: unknown; size?: unknown };
}

const sameList = (a: unknown, b: string[]) =>
  Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i]);

function PlanStripView({ props }: RendererArgs<z.infer<typeof planProps>>) {
  const formName = useFormName();
  const getFieldValue = useGetFieldValue();
  const setFieldValue = useSetFieldValue();
  const streaming = useIsStreaming();
  const field = props.name || "careful";
  const parts = (props.parts ?? []) as PartNode[];
  const { slots, total } = planSlots(parts);
  // The parts to build with a careful review, by number: what the form sends. Untouched, the ones marked true.
  const shown = parts.flatMap((p, i) => (p?.props?.careful === true ? [String(i + 1)] : []));
  const stored = getFieldValue(formName, field);
  const careful: string[] = Array.isArray(stored)
    ? stored.filter((v): v is string => typeof v === "string")
    : shown;
  const shownKey = shown.join();
  useEffect(() => {
    const offered = parts.some((p) => typeof p?.props?.careful === "boolean");
    if (!streaming && offered && getFieldValue(formName, field) === undefined)
      setFieldValue(formName, "PlanStrip", field, shownKey ? shownKey.split(",") : [], false);
    // shownKey stands for the parts' careful flags
  }, [streaming, field, shownKey, formName, getFieldValue, setFieldValue]);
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
          const title =
            (typeof p?.props?.title === "string" && p.props.title.trim()) || `Part ${n}`;
          const note = typeof p?.props?.note === "string" ? p.props.note : "";
          const offered = typeof p?.props?.careful === "boolean";
          const on = careful.includes(n);
          const slot = slots[i];
          const waits = afterOf(p, i);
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
                  {title}
                </div>
                <div className="austere-plan-starts">{startsLine(waits)}</div>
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
                  className={`austere-plan-bar${on ? " is-careful" : ""}`}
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
    'A plan\'s numbered parts and when each starts ("when you approve", "after part 1 merges"), with a bar per part on a time line. A part may offer a careful-review checkbox; the ticked part numbers are sent with the form under name (default "careful"). Notes on a part say "part N".',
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
  example: `budgetPlan = PlanStrip([planTable, planInvite, planSplit])
planTable = PlanPart("The budgets table", [], false)
planInvite = PlanPart("Invite Sam with their own sign-in", [1], true, "It touches sign-in, so a second crewmate checks it.", 1.2)
planSplit = PlanPart("Split a bill between you", [1, 2], null, "Only if you keep Bills and utilities in question 2.")`,
  stress: `stressPlanStrip = PlanStrip([psp1, psp2, psp3, psp4, psp5], "careful_review_parts_with_a_long_field_name")
psp1 = PlanPart("A part title so long it has to wrap on a phone: migrate_every_session_row_to_the_new_read_through_cache_layer", [3, 0, 9], true)
psp2 = PlanPart("", [1, 1], false, "Note_with_no_spaces_at_all_that_must_wrap_inside_the_row_on_a_phone_screen_somehow")
psp3 = PlanPart("Waits on itself", [3], null, null, 40)
psp4 = PlanPart("Huge size", [2], true, null, 1000)
psp5 = PlanPart("Negative size", [4], false, null, -3)`,
});

export default [PlanStrip, PlanPart];
