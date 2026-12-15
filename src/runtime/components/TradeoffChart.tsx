import React, { useEffect, useId, useState } from "react";
import { z } from "zod";
import {
  useFormName,
  useGetFieldValue,
  useIsStreaming,
  useSetFieldValue,
} from "@openuidev/react-lang";
import type { RendererArgs } from "../../../types/pack.d.ts";
import { CONTENT_SLOTS, austereComponent } from "../define.ts";
import { LEVEL_WORD, cell } from "./_card-parse.ts";

/** The answer a reviewer gives with "Something else": what they want goes in a note or message. */
const ELSE = "Something else";

const position = z.union([z.number(), z.string()]);

const TradeoffOption = austereComponent({
  name: "TradeoffOption",
  group: "Forms",
  tier: "extended",
  props: z.object({ label: z.string(), x: position, y: position }),
  description:
    "One option of a TradeoffChart at column x and row y, each 1 (low), 2 or 3 (high) on that quality. Its label is the value sent.",
  renderer: () => null,
  slots: null,
  tagged: false,
});

const tradeoffProps = z.object({
  name: z.string(),
  x: z.string(),
  y: z.string(),
  options: z.array(TradeoffOption.definition.ref),
  defaultValue: z.string().optional(),
});

interface OptionNode {
  statementId?: string;
  props?: { label?: unknown; x?: unknown; y?: unknown };
}

function TradeoffChartView({ props }: RendererArgs<z.infer<typeof tradeoffProps>>) {
  const formName = useFormName();
  const getFieldValue = useGetFieldValue();
  const setFieldValue = useSetFieldValue();
  const streaming = useIsStreaming();
  const group = useId();
  const [table, setTable] = useState(false);
  const field = props.name;
  const options = ((props.options ?? []) as OptionNode[])
    .map((o) => ({
      id: o?.statementId,
      label: typeof o?.props?.label === "string" ? o.props.label : "",
      x: cell(o?.props?.x) ?? 2,
      y: cell(o?.props?.y) ?? 2,
    }))
    .filter((o) => o.label);
  const cells = new Map<string, typeof options>();
  for (const o of options) cells.set(`${o.x},${o.y}`, [...(cells.get(`${o.x},${o.y}`) ?? []), o]);
  const def = options.some((o) => o.label === props.defaultValue) ? props.defaultValue : undefined;
  const stored = getFieldValue(formName, field);
  const picked = typeof stored === "string" ? stored : def;
  // Untouched, the default is what the form sends, as OptionCards does.
  useEffect(() => {
    if (!streaming && field && def && getFieldValue(formName, field) === undefined)
      setFieldValue(formName, "TradeoffChart", field, def, false);
  }, [streaming, field, def, formName, getFieldValue, setFieldValue]);
  const pick = (label: string) => {
    if (!streaming) setFieldValue(formName, "TradeoffChart", field, label, true);
  };
  const radio = (label: string, extra?: React.ReactNode) => (
    <label className="austere-tradeoff-pick">
      <input
        type="radio"
        name={`${group}-${field}`}
        checked={picked === label}
        disabled={streaming}
        onChange={() => pick(label)}
      />
      <span>
        {label}
        {extra}
      </span>
    </label>
  );
  return (
    <div className="austere-tradeoff">
      <div className="austere-tradeoff-y" aria-hidden="true">
        ↑ {props.y}
      </div>
      <div
        className="austere-tradeoff-grid"
        role="radiogroup"
        aria-label={`${props.y} against ${props.x}`}
      >
        {/* One cell per place taken; two options in one place stack inside it (check warns). */}
        {[...cells.entries()].map(([key, list]) => (
          <div
            key={key}
            className="austere-tradeoff-cell"
            style={{ gridColumn: list[0].x, gridRow: 4 - list[0].y }}
          >
            {list.map((o) => (
              <div
                key={o.id ?? o.label}
                className={`austere-tradeoff-option${picked === o.label ? " is-on" : ""}`}
                data-oui-id={o.id}
                data-oui-c="TradeoffOption"
              >
                {radio(
                  o.label,
                  <>
                    {o.label === def ? <span className="austere-chip-default">Default</span> : null}
                    {/* Shown instead of the grid where it is too narrow (austere.css). */}
                    <span className="austere-tradeoff-levels">
                      {props.y} {LEVEL_WORD[o.y]} · {props.x} {LEVEL_WORD[o.x]}
                    </span>
                  </>,
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="austere-tradeoff-x" aria-hidden="true">
        {props.x} →
      </div>
      <div className="austere-tradeoff-else">{radio(ELSE)}</div>
      <div className="austere-tradeoff-table">
        <button type="button" aria-expanded={table} onClick={() => setTable(!table)}>
          The tradeoff as a table
        </button>
        {table ? (
          <table>
            <thead>
              <tr>
                <th>Option</th>
                <th>{props.y}</th>
                <th>{props.x}</th>
              </tr>
            </thead>
            <tbody>
              {options.map((o) => (
                <tr key={o.id ?? o.label}>
                  <td>{o.label}</td>
                  <td>{LEVEL_WORD[o.y]}</td>
                  <td>{LEVEL_WORD[o.x]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>
    </div>
  );
}

const TradeoffChart = austereComponent({
  name: "TradeoffChart",
  group: "Forms",
  tier: "extended",
  props: tradeoffProps,
  // A form field: it sits in a FormControl like OptionCards, or on its own.
  slots: [...CONTENT_SLOTS, "FormControl.input"],
  description:
    'A form field for one question: options placed on a 3x3 grid of two qualities x and y, both named so high is better ("Privacy", "Easy to set up"), plus "Something else" and the grid as a table. The picked label is sent with the form; defaultValue pre-picks and shows Default.',
  renderer: TradeoffChartView,
  keywords: ["tradeoff", "trade-off", "decision", "choice", "two qualities", "grid", "question"],
  example: `sharing = TradeoffChart("sharing", "Easy to set up", "Privacy", [budgetsOnly, withTotal, everything], "Shared budgets only")
budgetsOnly = TradeoffOption("Shared budgets only", 2, 3)
withTotal = TradeoffOption("Shared budgets, plus your monthly total", 1, 2)
everything = TradeoffOption("Everything, both ways", 3, 1)`,
  stress: `stressTradeoff = TradeoffChart("pick_with_a_very_long_field_name", "Operational_simplicity_for_the_on_call_rotation_and_everyone_else", "Privacy", [tso1, tso2, tso3, tso4], "not an option")
tso1 = TradeoffOption("A very long option label that keeps going and going so that it must wrap inside its grid cell on a phone: SESSIONS_PG_READ_THROUGH", 1, 1)
tso2 = TradeoffOption("Same cell", 1, 1)
tso3 = TradeoffOption("Words for places", "high", "low")
tso4 = TradeoffOption("Off the grid", 7, -2)`,
});

export default [TradeoffChart, TradeoffOption];
