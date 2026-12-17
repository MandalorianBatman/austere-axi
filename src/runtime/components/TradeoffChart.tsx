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
import { LEVEL_WORD, levelsOf, qualityNames, wordsOf } from "./_card-parse.ts";

const position = z.union([z.number(), z.string()]);

const TradeoffOption = austereComponent({
  name: "TradeoffOption",
  group: "Forms",
  tier: "extended",
  props: z.object({
    label: z.string(),
    x: position,
    y: position,
    more: z.array(position).optional(),
    words: z.array(z.string()).optional(),
    current: z.boolean().optional(),
  }),
  description:
    "One option of a TradeoffChart at column x and row y, each 1 (low), 2 or 3 (high). more: levels on the chart's further qualities; words: a few words per quality, x first; current: true tags what the project does now (As built). Its label is the value sent.",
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
  more: z.array(z.string()).optional(),
});

interface OptionNode {
  statementId?: string;
  props?: {
    label?: unknown;
    x?: unknown;
    y?: unknown;
    more?: unknown;
    words?: unknown;
    current?: unknown;
  };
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
  const count = qualityNames(props).length;
  return ((props.options ?? []) as OptionNode[])
    .map((o) => {
      const levels = levelsOf(o?.props, count);
      return {
        id: o?.statementId,
        label: typeof o?.props?.label === "string" ? o.props.label : "",
        x: levels[0],
        y: levels[1],
        levels,
        words: wordsOf(o?.props?.words, count),
        current: o?.props?.current === true,
      };
    })
    .filter((o) => o.label);
}

const defaultOf = (props: Props) =>
  optionsOf(props).some((o) => o.label === props.defaultValue) ? props.defaultValue : undefined;

/** A level and the few words beside it, as the radar's list and the table read it. */
const levelText = (level: number, words: string) =>
  words ? `${LEVEL_WORD[level]} · ${words}` : LEVEL_WORD[level];

const RADAR = { size: 120, c: 60, r: 42 };
const spoke = (i: number, n: number, r: number): [number, number] => {
  const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
  return [RADAR.c + r * Math.cos(a), RADAR.c + r * Math.sin(a)];
};

/** One option's levels; the rings mark low, medium and high, the outer ring being high. */
function Radar({ levels }: { levels: number[] }) {
  const n = levels.length;
  const ring = (k: number) =>
    levels.map((_, i) => spoke(i, n, (RADAR.r * k) / 3).join(",")).join(" ");
  const shape = levels.map((v, i) => spoke(i, n, (RADAR.r * v) / 3).join(",")).join(" ");
  return (
    <svg
      className="austere-tradeoff-radar"
      viewBox={`0 0 ${RADAR.size} ${RADAR.size}`}
      width="100%"
      aria-hidden="true"
    >
      {[1, 2, 3].map((k) => (
        <polygon
          key={k}
          points={ring(k)}
          className={`austere-tradeoff-ring${k === 3 ? " is-high" : ""}`}
        />
      ))}
      {levels.map((_, i) => {
        const [sx, sy] = spoke(i, n, RADAR.r);
        const [tx, ty] = spoke(i, n, RADAR.r + 10);
        return (
          <g key={i}>
            <line x1={RADAR.c} y1={RADAR.c} x2={sx} y2={sy} className="austere-tradeoff-spoke" />
            <text
              x={tx}
              y={ty}
              textAnchor="middle"
              dominantBaseline="central"
              className="austere-tradeoff-axis"
            >
              {i + 1}
            </text>
          </g>
        );
      })}
      <polygon points={shape} className="austere-tradeoff-shape" />
    </svg>
  );
}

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
function CardTradeoff({ props, statementId }: { props: Props; statementId?: string }) {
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
    <div
      ref={box}
      className="austere-q-tradeoff"
      data-austere-field={q.key}
      data-oui-id={statementId}
      data-oui-c={statementId ? "TradeoffChart" : undefined}
    >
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

function TradeoffChartView({ props, statementId }: RendererArgs<z.infer<typeof tradeoffProps>>) {
  return CARD ? (
    <CardTradeoff props={props} statementId={statementId} />
  ) : (
    <PageTradeoff props={props} />
  );
}

function Chart({ props, picked, disabled, pick, chip, card }: Picking & { props: Props }) {
  const group = useId();
  const [table, setTable] = useState(false);
  const field = props.name;
  const options = optionsOf(props);
  const names = qualityNames(props);
  const radar = names.length >= 3;
  const cells = new Map<string, typeof options>();
  for (const o of options) cells.set(`${o.x},${o.y}`, [...(cells.get(`${o.x},${o.y}`) ?? []), o]);
  const def = defaultOf(props);
  const asBuilt = <span className="austere-chip-current">As built</span>;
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
  const tile = (o: (typeof options)[number]) => (
    <div
      key={o.id ?? o.label}
      className={`austere-tradeoff-option austere-tradeoff-tile${picked === o.label ? " is-on" : ""}`}
      data-oui-id={o.id}
      data-oui-c="TradeoffOption"
    >
      {/* The mark is inside the label, so pressing the radar picks the option. */}
      <label className="austere-tradeoff-pick">
        <input
          type="radio"
          name={`${group}-${field}`}
          checked={picked === o.label}
          disabled={disabled}
          onChange={() => pick(o.label)}
          onClick={() => {
            if (card && !card.required && picked === o.label) card.clear();
          }}
        />
        <span className="austere-tradeoff-tilebody">
          <Radar levels={o.levels} />
          <span className="austere-tradeoff-name">
            {o.label}
            {o.current ? asBuilt : null}
            {o.label === def ? chip : null}
          </span>
          <ol className="austere-tradeoff-levelist">
            {names.map((q, i) => (
              <li key={i}>
                <span className="austere-tradeoff-q">{q}</span>{" "}
                <span className="austere-tradeoff-lv">{levelText(o.levels[i], o.words[i])}</span>
              </li>
            ))}
          </ol>
        </span>
      </label>
    </div>
  );
  return (
    <div className="austere-tradeoff">
      {radar ? (
        <div className="austere-tradeoff-radars" role="radiogroup" aria-label={names.join(", ")}>
          {options.map(tile)}
        </div>
      ) : (
        <>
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
                        {o.current ? asBuilt : null}
                        {o.label === def ? chip : null}
                        {/* Shown instead of the grid where it is too narrow (austere.css). */}
                        <span className="austere-tradeoff-levels">
                          <span>
                            {props.y} {levelText(o.y, o.words[1])}
                          </span>
                          <span>
                            {props.x} {levelText(o.x, o.words[0])}
                          </span>
                        </span>
                        {o.words[0] || o.words[1] ? (
                          <span className="austere-tradeoff-words">
                            {o.words[1] ? (
                              <span>
                                {props.y}: {o.words[1]}
                              </span>
                            ) : null}
                            {o.words[0] ? (
                              <span>
                                {props.x}: {o.words[0]}
                              </span>
                            ) : null}
                          </span>
                        ) : null}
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
        </>
      )}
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
                {(radar ? names : [props.y, props.x]).map((q, i) => (
                  <th key={i}>{q}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {options.map((o) => (
                <tr key={o.id ?? o.label}>
                  <td>
                    {o.label}
                    {o.current ? " (As built)" : ""}
                  </td>
                  {(radar ? names.map((_, i) => i) : [1, 0]).map((i) => (
                    <td key={i}>{levelText(o.levels[i], o.words[i])}</td>
                  ))}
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
    'A form field for one question: options on a 3x3 grid of qualities x and y, named so high is better ("Privacy"). more (after rules) names a third quality and on: a radar per option instead. Plus "Something else" and a table. The picked label is sent; defaultValue is your pick.',
  renderer: TradeoffChartView,
  keywords: [
    "tradeoff",
    "trade-off",
    "decision",
    "choice",
    "qualities",
    "grid",
    "radar",
    "question",
  ],
  example: [
    `sharing = TradeoffChart("sharing", "Easy to set up", "Privacy", [budgetsOnly, withTotal, everything], "Shared budgets only")
budgetsOnly = TradeoffOption("Shared budgets only", 2, 3, [], ["one switch", "Sam sees budgets, nothing else"])
withTotal = TradeoffOption("Shared budgets, plus your monthly total", 1, 2)
everything = TradeoffOption("Everything, both ways", 3, 1)`,
    `store = TradeoffChart("store", "Easy to run", "Reports keep working", [postgres, sqlite], "Postgres", {required: true}, ["Cost"])
postgres = TradeoffOption("Postgres", 1, 3, [2], ["a server to run", "the monthly report as it is", "a small hosted plan"])
sqlite = TradeoffOption("SQLite", 3, 1, [3], ["one file", "the report is rewritten", "free"], true)`,
  ],
  stress: [
    `stressTradeoff = TradeoffChart("pick_with_a_very_long_field_name", "Operational_simplicity_for_the_on_call_rotation_and_everyone_else", "Privacy", [tso1, tso2, tso3, tso4], "not an option")
tso1 = TradeoffOption("A very long option label that keeps going and going so that it must wrap inside its grid cell on a phone: SESSIONS_PG_READ_THROUGH", 1, 1)
tso2 = TradeoffOption("Same cell", 1, 1)
tso3 = TradeoffOption("Words for places", "high", "low")
tso4 = TradeoffOption("Off the grid", 7, -2)`,
    `stressTradeoffRadar = TradeoffChart("radar_with_a_very_long_field_name", "Operational_simplicity_for_the_on_call_rotation_and_everyone_else", "Privacy", [tsr1, tsr2, tsr3], "Fewer levels than qualities", {required: false}, ["Cost", "Speed_to_first_result_measured_in_unbroken_tokens"])
tsr1 = TradeoffOption("A very long option label that keeps going so that it must wrap inside its tile on a phone: SESSIONS_PG_READ_THROUGH", 1, "high", [3, "low"], ["WORDS_WITHOUT_ANY_BREAK_AT_ALL_FOR_A_VERY_LONG_STRETCH", "", "a few words"], true)
tsr2 = TradeoffOption("Fewer levels than qualities", 2, 2)
tsr3 = TradeoffOption("Off the scale", 9, -4, [0, "nope"], ["one", "two", "three", "four", "five", "six"])`,
  ],
});

export default [TradeoffChart, TradeoffOption];
