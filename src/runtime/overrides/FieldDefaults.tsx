import React from "react";
import {
  useFormName,
  useGetFieldValue,
  useIsStreaming,
  useSetFieldValue,
} from "@openuidev/react-lang";
import type { ComponentRenderProps, ComponentRenderer } from "@openuidev/react-lang";

/** The props these fields read here; the stock renderer gets them all, unchanged. */
interface FieldProps {
  name?: unknown;
  defaultValue?: unknown;
  items?: unknown;
  type?: unknown;
  value?: unknown;
  rules?: unknown;
}

/** A CheckBoxItem or SwitchItem as the parser hands it over. */
interface ItemNode {
  props?: { name?: unknown; defaultChecked?: unknown };
}

/** What a group of checkboxes or switches shows untouched, in the shape its onChange stores. Undefined when no item says. */
function checkedDefault({ items }: FieldProps): Record<string, boolean> | undefined {
  const list: ItemNode[] = Array.isArray(items) ? items : [];
  if (!list.some((i) => typeof i?.props?.defaultChecked === "boolean")) return undefined;
  const out: Record<string, boolean> = {};
  for (const i of list)
    if (typeof i?.props?.name === "string") out[i.props.name] = i.props.defaultChecked === true;
  return out;
}

/** What a single or multiple choice shows untouched: a string, or a list of strings. */
function choiceDefault(type: unknown, value: unknown): string | string[] | undefined {
  const list = (Array.isArray(value) ? value : [value]).filter((v) => typeof v === "string");
  if (type === "single") return list[0] || undefined;
  return Array.isArray(value) || list[0] ? list : undefined;
}

// Stock fields whose shown default has to be stored here, so that a Form's button sends it
// and not only the answers the reviewer touched. Each entry gives the value the field shows
// untouched, in the shape the field itself stores. OptionCards and Chips store theirs once,
// on mount, which a restore of saved values can undo without them looking again.
const SHOWN_DEFAULT: Record<string, (props: FieldProps) => unknown> = {
  RadioGroup: ({ defaultValue }) =>
    typeof defaultValue === "string" && defaultValue ? defaultValue : undefined,
  Select: ({ defaultValue }) =>
    typeof defaultValue === "string" && defaultValue ? defaultValue : undefined,
  Slider: ({ defaultValue }) =>
    Array.isArray(defaultValue) && defaultValue.length ? defaultValue : undefined,
  CheckBoxGroup: checkedDefault,
  SwitchGroup: checkedDefault,
  OptionCards: ({ type, defaultValue }) => choiceDefault(type ?? "single", defaultValue),
  Chips: ({ type, defaultValue }) => choiceDefault(type ?? "multiple", defaultValue),
};

/**
 * The stock renderer, plus: once the page has streamed in, a field with nothing stored yet
 * stores the default it shows. A stored value is never replaced: it may
 * be the reviewer's answer, and the field shows what is stored, so what is sent is what the
 * reviewer sees. A field bound to a $variable keeps its binding. Any other component's
 * renderer comes back as it was.
 */
export function storingShownDefault<P>(
  name: string,
  Stock: ComponentRenderer<P>,
): ComponentRenderer<P> {
  const shown = SHOWN_DEFAULT[name];
  if (!shown) return Stock;
  function StoresDefault(render: ComponentRenderProps<P>) {
    const props = render.props as FieldProps;
    const formName = useFormName();
    const getFieldValue = useGetFieldValue();
    const setFieldValue = useSetFieldValue();
    const isStreaming = useIsStreaming();
    const field = typeof props.name === "string" ? props.name : undefined;
    // Arguments are positional, so an unbound field's `value` is null when a later argument is given.
    const value = field && props.value == null ? shown(props) : undefined;
    // No dependency list: restoring saved values replaces each form whole, which can drop a default in the
    // same pass that stored it, so every commit looks again.
    React.useEffect(() => {
      if (
        isStreaming ||
        !field ||
        value === undefined ||
        getFieldValue(formName, field) !== undefined
      )
        return;
      // false: not a reviewer edit, so nothing is saved for a reload (the page shows the default again).
      setFieldValue(formName, name, field, value, false);
    });
    const stock = React.createElement(Stock, render);
    const { required } = (props.rules ?? {}) as { required?: unknown };
    if (name !== "RadioGroup" || !field || props.value != null || required === true) return stock;
    // Pressing the chosen radio again clears it (Space too: the browser makes a click of it). "" stays stored, so the
    // default does not come back. Heard on the way down and stopped there: React renders before the press reaches the
    // radio, which would then see itself unchosen and choose itself again.
    return (
      <div
        style={{ display: "contents" }}
        onClickCapture={(e) => {
          const chosen =
            e.target instanceof Element && e.target.closest('[role="radio"][aria-checked="true"]');
          if (!chosen || isStreaming) return;
          e.stopPropagation();
          setFieldValue(formName, name, field, "", true);
        }}
      >
        {stock}
      </div>
    );
  }
  StoresDefault.displayName = `StoresDefault(${name})`;
  return StoresDefault;
}
