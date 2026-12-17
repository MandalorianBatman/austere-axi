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
import { CARD, Chip, OtherText, useCardQuestion } from "../card-questions.tsx";
import type { Question } from "../card-questions.tsx";
import { OTHER } from "../../shared/card-questions.ts";
import { LEVEL_WORD, cell } from "./_card-parse.ts";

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
  rules: z.object({ required: z.boolean().optional() }).optional(),
});

interface OptionNode {
  statementId?: string;
  props?: { label?: unknown; x?: unknown; y?: unknown };
}

type Props = RendererArgs<z.infer<typeof tradeoffProps>>["props"];

/** The pick as the chart draws it, whichever way the page keeps it. */
interface Picking {
  picked: string | undefined;
  disabled: boolean;
  pick(label: string): void;
  /** The tag on the author's default. */
  chip: React.ReactNode;
  /** A card's question: its "Something else" opens a field, and an optional pick clears. */
  card?: Question;
}

function optionsOf(props: Props) {
  return ((props.options ?? []) as OptionNode[])
    .map((o) => ({
      id: o?.statementId,
      label: typeof o?.props?.label === "string" ? o.props.label : "",
      x: cell(o?.props?.x) ?? 2,
      y: cell(o?.props?.y) ?? 2,
    }))
    .filter((o) => o.label);
}

const defaultOf = (props: Props) =>
  optionsOf(props).some((o) => o.label === props.defaultValue) ? props.defaultValue : undefined;

/** On a review page: the default is picked on arrival, and "Something else" is a plain option. */
function PageTradeoff({ props }: { props: Props }) {
  const formName = useFormName();
  const getFieldValue = useGetFieldValue();
  const setFieldValue = useSetFieldValue();
  const streaming = useIsStreaming();
  const field = props.name;
  const def = defaultOf(props);
  const stored = getFieldValue(formName, field);
  // Untouched, the default is what the form sends, as OptionCards does. No dependency list: a restore of
  // saved values can drop it in the pass that stored it.
  useEffect(() => {
    if (!streaming && field && def && getFieldValue(formName, field) === undefined)
      setFieldValue(formName, "TradeoffChart", field, def, false);
  });
  return (
    <Chart
      props={props}
      picked={typeof stored === "string" ? stored : def}
      disabled={streaming}
      pick={(label) => {
        if (!streaming) setFieldValue(formName, "TradeoffChart", field, label, true);
      }}
      chip={<span className="austere-chip-default">Default</span>}
    />
  );
}

/** In a card body: a card question (card-questions.tsx). */
function CardTradeoff({ props }: { props: Props }) {
  const box = React.useRef<HTMLDivElement>(null);
  const def = defaultOf(props);
  const q = useCardQuestion(
    {
      name: props.name,
      shape: "single",
      rules: props.rules,
      proposal: def ? [def] : [],
      options: optionsOf(props).map((o) => ({ value: o.label, label: o.label })),
    },
    () => box.current,
  );
  return (
    <div ref={box} className="austere-q-tradeoff" data-austere-field={q.key}>
      <Chart
        props={props}
        picked={q.other ? OTHER : q.picks[0]}
        disabled={false}
        pick={(label) => (label === OTHER ? q.setOther(true) : q.toggle(label))}
        chip={<Chip required={q.required} />}
        card={q}
      />
    </div>
  );
}

function TradeoffChartView({ props }: { props: Props }) {
  return CARD ? <CardTradeoff props={props} /> : <PageTradeoff props={props} />;
}

function Chart({ props, picked, disabled, pick, chip, card }: Picking & { props: Props }) {
  const group = useId();
  const [table, setTable] = useState(false);
  const field = props.name;
  const options = optionsOf(props);
  const cells = new Map<string, typeof options>();
  for (const o of options) cells.set(`${o.x},${o.y}`, [...(cells.get(`${o.x},${o.y}`) ?? []), o]);
  const def = defaultOf(props);
  const radio = (label: string, extra?: React.ReactNode) => (
    <label className="austere-tradeoff-pick">
      <input
        type="radio"
        name={`${group}-${field}`}
        checked={picked === label}
        disabled={disabled}
        onChange={() => pick(label)}
        // A radio fires no change when the picked one is pressed again: an optional one clears.
        onClick={() => {
          if (card && !card.required && picked === label && label !== OTHER) card.clear();
        }}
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
                    {o.label === def ? chip : null}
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
      <div className="austere-tradeoff-else">
        {radio(OTHER)}
        {card ? <OtherText q={card} /> : null}
      </div>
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
    'A form field for one question: options placed on a 3x3 grid of two qualities x and y, both named so high is better ("Privacy", "Easy to set up"), plus "Something else" and the grid as a table. The picked label is sent with the form; defaultValue is your pick (see Forms).',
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
