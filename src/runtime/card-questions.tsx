// How a choice question behaves in a card body (the server marks the page `data-austere-card`): a
// required one arrives unpicked with the author's default tagged, every one ends with a "Something
// else" row, and the page tells the hub where each question stands. Review pages keep the stock fields.
import React, { useEffect, useId, useRef, useState } from "react";
import {
  useFormName,
  useGetFieldValue,
  useIsStreaming,
  useSetFieldValue,
  useStateField,
} from "@openuidev/react-lang";
import type { ComponentRenderProps, ComponentRenderer } from "@openuidev/react-lang";
import { OTHER, metaKey } from "../shared/card-questions.ts";
import type { CardQuestion } from "../shared/card-questions.ts";

export const CARD =
  typeof document !== "undefined" && document.documentElement.dataset.austereCard !== undefined;

export interface Choice {
  value: string;
  label: string;
}

/** What one question shows: a single value, several, or the names of ticked boxes. */
export type QuestionShape = "single" | "multiple" | "boxes";

export interface QuestionSpec {
  name: string;
  shape: QuestionShape;
  rules?: unknown;
  /** The author's default: what an optional question sends when skipped. */
  proposal: string[];
  options: Choice[];
  /** The field's `value` prop, when the program binds it to a $variable. */
  binding?: unknown;
}

interface Meta {
  /** The owner has picked or typed here: what shows is theirs, not the author's default. */
  t: boolean;
  /** "Something else" is picked. */
  on: boolean;
  text: string;
  /** What an optional field already held when first picked (its $variable's preset). */
  d?: string[];
}

export interface Question {
  key: string;
  required: boolean;
  /** The values picked among the options. */
  picks: string[];
  /** "Something else" is picked, and what is written there. */
  other: boolean;
  text: string;
  /** How many times the owner picked "Something else" here. A form put back (a draft, a sent answer) picks nothing. */
  otherPicks: number;
  toggle(value: string): void;
  setOther(on: boolean): void;
  write(text: string): void;
  clear(): void;
}

const registry = new Map<
  string,
  { node: () => Element | null; state: CardQuestion; options: Choice[] }
>();

/** The words the card shows for an option of a question it asks, by question name and stored value. */
export function optionWords(name: string, value: string): string | undefined {
  for (const q of registry.values())
    if (q.state.name === name) {
      const found = q.options.find((o) => o.value === value)?.label;
      if (found) return found;
    }
  return undefined;
}
const listeners = new Set<() => void>();
let queued = false;

function changed(): void {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    for (const fn of listeners) fn();
  });
}

/** Every question the page has drawn, in page order. */
export function questionList(): CardQuestion[] {
  return [...registry.values()]
    .sort((a, b) => {
      const x = a.node();
      const y = b.node();
      if (!x || !y) return 0;
      return x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    })
    .map((q) => q.state);
}

export function onQuestions(fn: () => void): () => void {
  listeners.add(fn);
  changed();
  return () => listeners.delete(fn);
}

/** Bring a question into view and put the keyboard on it (the hub's stepper and default button). */
export function focusQuestion(key: string): void {
  const box = [...registry.values()].find((q) => q.state.key === key)?.node();
  if (!box) return;
  const input =
    box.querySelector<HTMLElement>("input:checked") ??
    box.querySelector<HTMLElement>("input, select");
  box.scrollIntoView({ block: "center" });
  input?.focus();
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((v) => b.includes(v));

function picksOf(shape: QuestionShape, stored: unknown): string[] {
  if (shape === "single") return typeof stored === "string" && stored ? [stored] : [];
  if (shape === "multiple") return Array.isArray(stored) ? stored.filter((v) => !!v) : [];
  if (!stored || typeof stored !== "object") return [];
  return Object.entries(stored)
    .filter(([k, v]) => v === true && k !== OTHER)
    .map(([k]) => k);
}

function valueOf(spec: QuestionSpec, picks: string[], meta: Meta): unknown {
  const words = meta.on ? meta.text : "";
  if (spec.shape === "single") return meta.on ? words : (picks[0] ?? "");
  if (spec.shape === "multiple") return words ? [...picks, words] : picks;
  return {
    ...Object.fromEntries(spec.options.map((o) => [o.value, picks.includes(o.value)])),
    ...(words ? { [OTHER]: words } : {}),
  };
}

/** The state of one question of a card, kept in the form's values so the hub saves it as a draft. */
export function useCardQuestion(spec: QuestionSpec, node: () => Element | null): Question {
  const formName = useFormName();
  const getFieldValue = useGetFieldValue();
  const setFieldValue = useSetFieldValue();
  const streaming = useIsStreaming();
  const id = useId();
  const field = useStateField(spec.name, spec.binding as never);
  const key = formName ? `${formName}.${spec.name}` : spec.name;
  const required = (spec.rules as { required?: unknown } | null | undefined)?.required !== false;
  const stored = getFieldValue(formName, metaKey(spec.name)) as Partial<Meta> | undefined;
  const meta: Meta = {
    t: stored?.t === true,
    on: stored?.on === true,
    text: typeof stored?.text === "string" ? stored.text : "",
    ...(Array.isArray(stored?.d) ? { d: stored.d } : {}),
  };
  const known = spec.options.map((o) => o.value);
  // What is written under "Something else" is the value itself there, never one of the options.
  const held = meta.on && spec.shape === "single" ? [] : picksOf(spec.shape, field.value);
  // An optional question bound to a preset $variable shows that preset as its default.
  const preset = (meta.t ? (meta.d ?? []) : held).filter((v) => known.includes(v));
  const proposal =
    !required && preset.length ? preset : spec.proposal.filter((v) => known.includes(v));
  // A value from an earlier version of the card, whose option is gone, is not a pick here.
  const picks = meta.t ? held.filter((v) => known.includes(v)) : required ? [] : proposal;

  const save = (next: string[], m: Meta) => {
    if (streaming) return;
    m = { ...m, ...(required || !proposal.length ? {} : { d: proposal }) };
    setFieldValue(formName, "CardQuestion", metaKey(spec.name), m, false);
    field.setValue(valueOf(spec, next, m) as never);
    // A bound field's value goes to its $variable; this second write reports the pick to the hub.
    if (field.isReactive)
      setFieldValue(formName, "CardQuestion", metaKey(spec.name), { ...m }, true);
  };

  const other = meta.on ? meta.text : "";
  const stale = meta.t && held.some((v) => !known.includes(v) && v !== other);
  const hydrate = !meta.t && !required && proposal.length > 0 && held.length === 0;
  // The Renderer restores a page's saved values in an effect of its own, which runs after this field's
  // first one. A write before then reports a form without them, and the hub would keep that as the draft.
  const [restored, setRestored] = useState(false);
  const [otherPicks, setOtherPicks] = useState(0);
  useEffect(() => {
    // Deferred: setting state in the effect itself would be a synchronous cascade.
    let live = true;
    queueMicrotask(() => live && setRestored(true));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (streaming || !restored) return;
    if (stale) save(picks, { ...meta, t: picks.length > 0 || meta.on });
    // Untouched, an optional question's default is what a skip sends.
    else if (hydrate) {
      const untouched = { t: false, on: false, text: "" };
      setFieldValue(formName, "CardQuestion", metaKey(spec.name), untouched, false);
      const value = valueOf(spec, proposal, untouched);
      if (field.isReactive) field.setValue(value as never);
      // Reported, so a skip's default is among the values the hub sends.
      else setFieldValue(formName, "CardQuestion", spec.name, value, true);
    }
  });

  const written = meta.on && meta.text.trim() !== "";
  const answered = meta.t && (meta.on ? written : picks.length > 0);
  const label = (v: string) => spec.options.find((o) => o.value === v)?.label ?? v;
  // "Something else" left empty on an optional question answers nothing.
  const skipped = !required && (!meta.t || (meta.on && !written && picks.length === 0));
  const sent = skipped ? proposal : picks;
  const how = skipped
    ? "skipped"
    : written
      ? "written"
      : same(picks, proposal)
        ? "proposed"
        : "changed";
  // An untouched required question has no answer to send.
  const state: CardQuestion = {
    key,
    name: spec.name,
    required,
    answered,
    touched: meta.t,
    defaulted: skipped && proposal.length > 0,
    how: !meta.t && required ? null : how,
    values: sent,
    labels: sent.map(label),
    ...(written ? { written: meta.text.trim() } : {}),
  };
  const nodeRef = useRef(node);
  nodeRef.current = node;
  const json = JSON.stringify(state);
  const optionsJson = JSON.stringify(spec.options);
  useEffect(() => {
    registry.set(id, {
      node: () => nodeRef.current(),
      state: JSON.parse(json) as CardQuestion,
      options: JSON.parse(optionsJson) as Choice[],
    });
    changed();
  }, [id, json, optionsJson]);
  // A question the program stops showing is no longer asked.
  useEffect(
    () => () => {
      registry.delete(id);
      changed();
    },
    [id],
  );

  return {
    key,
    required,
    picks,
    other: meta.on,
    text: meta.text,
    otherPicks,
    toggle(value) {
      if (spec.shape === "single") save([value], { t: true, on: false, text: meta.text });
      else
        save(picks.includes(value) ? picks.filter((v) => v !== value) : [...picks, value], {
          ...meta,
          t: true,
        });
    },
    setOther(on) {
      save(spec.shape === "single" && on ? [] : picks, { t: true, on, text: meta.text });
      if (on) setOtherPicks((n) => n + 1);
    },
    write(text) {
      save(spec.shape === "single" ? [] : picks, { t: true, on: true, text });
    },
    clear() {
      save([], { t: true, on: false, text: meta.text });
    },
  };
}

export function Chip({ required }: { required: boolean }) {
  return <span className="austere-chip-default">{required ? "Recommended" : "Default"}</span>;
}

/**
 * The field a picked "Something else" opens; the owner's pick of the row puts the keyboard in it. A form put back
 * turns the row on after the first render, which is no pick: moving the keyboard then would take it from wherever the
 * owner is, and a grid card's frame may not move it at all (Chrome logs a permissions policy violation).
 */
export function OtherText({ q }: { q: Question }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (q.otherPicks) ref.current?.focus();
  }, [q.otherPicks]);
  if (!q.other) return null;
  return (
    <input
      ref={ref}
      className="austere-q-text"
      type="text"
      aria-label={OTHER}
      placeholder="Your answer"
      value={q.text}
      onChange={(e) => q.write(e.target.value)}
    />
  );
}

interface RowProps {
  q: Question;
  type: "radio" | "checkbox";
  group: string;
  checked: boolean;
  onPick(): void;
  disabled?: boolean;
  chip?: boolean;
  label: React.ReactNode;
  detail?: React.ReactNode;
  top?: React.ReactNode;
}

export function Row(p: RowProps) {
  return (
    <label className={`austere-q-row${p.checked ? " is-on" : ""}`}>
      <input
        type={p.type}
        name={p.group}
        checked={p.checked}
        disabled={p.disabled}
        onChange={p.onPick}
        // A radio fires no change when the picked one is pressed again: an optional one clears.
        onClick={() => {
          if (p.type === "radio" && p.checked && !p.q.required) p.q.clear();
        }}
      />
      <span className="austere-q-body">
        {p.top}
        <span>
          {p.label}
          {p.chip ? <Chip required={p.q.required} /> : null}
        </span>
        {p.detail ? <span className="austere-q-detail">{p.detail}</span> : null}
      </span>
    </label>
  );
}

interface ItemNode {
  props?: Record<string, unknown>;
}

const text = (v: unknown) => (typeof v === "string" ? v : "");
const items = (v: unknown): ItemNode[] => (Array.isArray(v) ? (v as ItemNode[]) : []);
const strings = (v: unknown): string[] =>
  typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];

interface FieldProps {
  name?: unknown;
  type?: unknown;
  items?: unknown;
  placeholder?: unknown;
  rules?: unknown;
  defaultValue?: unknown;
  value?: unknown;
}

const KINDS: Record<string, "radio" | "boxes" | "select" | "cards"> = {
  RadioGroup: "radio",
  CheckBoxGroup: "boxes",
  Select: "select",
  OptionCards: "cards",
};

interface Option extends Choice {
  detail: string;
  top?: unknown;
  disabled: boolean;
  proposed: boolean;
}

function optionsOf(kind: string, props: FieldProps): Option[] {
  const proposal = strings(props.defaultValue);
  return items(props.items).flatMap((item) => {
    const p = item?.props ?? {};
    const value = kind === "boxes" ? text(p.name) : text(p.value);
    if (!value) return [];
    return [
      {
        value,
        label: text(kind === "cards" ? p.title : p.label) || value,
        detail: text(kind === "cards" ? p.subtitle : p.description),
        top: p.topContent,
        disabled: p.disabled === true,
        proposed: kind === "boxes" ? p.defaultChecked === true : proposal.includes(value),
      },
    ];
  });
}

/** The card's version of a stock choice field; a field with no name stays the stock one. */
export function cardChoice<P>(name: string, Stock: ComponentRenderer<P>): ComponentRenderer<P> {
  const kind = KINDS[name];
  if (!kind) return Stock;
  function Choices({ render, field }: { render: ComponentRenderProps<P>; field: string }) {
    const props = render.props as FieldProps;
    const options = optionsOf(kind, props);
    const multiple = kind === "cards" && props.type === "multiple";
    const box = useRef<HTMLDivElement>(null);
    const group = useId();
    const q = useCardQuestion(
      {
        name: field,
        shape: kind === "boxes" ? "boxes" : multiple ? "multiple" : "single",
        rules: props.rules,
        proposal: options.filter((o) => o.proposed).map((o) => o.value),
        options,
        binding: props.value,
      },
      () => box.current,
    );
    const type = kind === "boxes" || multiple ? "checkbox" : "radio";
    const proposed = options.filter((o) => o.proposed);
    return (
      <div
        ref={box}
        className={`austere-q austere-q-${kind}`}
        data-austere-field={q.key}
        // Without its statement's name here, a link or note for this question falls to the statement that holds it.
        data-oui-id={render.statementId}
        data-oui-c={render.statementId ? name : undefined}
        role={type === "radio" && kind !== "select" ? "radiogroup" : "group"}
      >
        {kind === "select" ? (
          <>
            {/* The list is closed until opened, so the author's pick is named beside it. */}
            {q.required && proposed.length ? (
              <span className="austere-q-detail">
                Recommended: {proposed.map((o) => o.label).join(", ")}
              </span>
            ) : null}
            <select
              aria-label={field}
              value={q.other ? OTHER : (q.picks[0] ?? "")}
              onChange={(e) => {
                if (e.target.value === OTHER) q.setOther(true);
                else if (e.target.value) q.toggle(e.target.value);
                else q.clear();
              }}
            >
              <option value="">{text(props.placeholder) || "Choose"}</option>
              {options.map((o) => (
                <option key={o.value} value={o.value} disabled={o.disabled}>
                  {o.label}
                  {proposed.includes(o) ? (q.required ? " (Recommended)" : " (Default)") : ""}
                </option>
              ))}
              <option value={OTHER}>{OTHER}</option>
            </select>
          </>
        ) : (
          <>
            <div className="austere-q-options">
              {options.map((o) => (
                <Row
                  key={o.value}
                  q={q}
                  type={type}
                  group={group}
                  checked={q.picks.includes(o.value)}
                  disabled={o.disabled}
                  onPick={() => q.toggle(o.value)}
                  chip={o.proposed}
                  label={o.label}
                  detail={o.detail}
                  top={o.top ? render.renderNode(o.top) : null}
                />
              ))}
            </div>
            <Row
              q={q}
              type={type}
              group={group}
              checked={q.other}
              onPick={() => q.setOther(type === "radio" || !q.other)}
              label={OTHER}
            />
          </>
        )}
        <OtherText q={q} />
      </div>
    );
  }
  function CardChoice(render: ComponentRenderProps<P>) {
    const field = (render.props as FieldProps).name;
    return typeof field === "string" && field ? (
      <Choices render={render} field={field} />
    ) : (
      React.createElement(Stock, render)
    );
  }
  CardChoice.displayName = `CardChoice(${name})`;
  return CardChoice;
}
