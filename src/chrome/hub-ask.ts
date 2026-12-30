// confirm() and prompt() as in-page dialogs: `confirmDialog(text)` and `promptDialog(text, value)` return a promise that
// settles when the owner answers; `textDialog(title, text, value)` shows a text to copy by hand. hub-dialog.tsx draws them.
import { create } from "zustand";

/** `opener`: what had focus when the question was asked; it gets focus back when the dialog closes. */
export type Ask =
  | {
      kind: "confirm";
      text: string;
      danger: boolean;
      title: string;
      action: string;
      opener: Element | null;
      heading: Element | null;
      done: (ok: boolean) => void;
    }
  | {
      kind: "prompt";
      text: string;
      value: string;
      maxLength: number;
      title: string;
      action: string;
      opener: Element | null;
      heading: Element | null;
      done: (value: string | null) => void;
    }
  | {
      kind: "text";
      title: string;
      text: string;
      value: string;
      opener: Element | null;
      heading: Element | null;
    };

export const useAsk = create<{ ask: Ask | null }>(() => ({ ask: null }));

/** What the ask's own heading looks like, when the opener has gone and focus needs a landmark. */
function headingOf(opener: Element | null): Element | null {
  const section = opener?.closest("section[aria-labelledby]");
  const id = section?.getAttribute("aria-labelledby");
  return id ? document.getElementById(id) : null;
}

/** `title` and `action` name the question and its yes button; the default is a plain "Are you sure?" / "Continue". */
export function confirmDialog(
  text: string,
  danger = false,
  { title = "Are you sure?", action = "Continue" }: { title?: string; action?: string } = {},
): Promise<boolean> {
  const opener = document.activeElement;
  return new Promise((resolve) =>
    useAsk.setState({
      ask: {
        kind: "confirm",
        text,
        danger,
        title,
        action,
        opener,
        heading: headingOf(opener),
        done: resolve,
      },
    }),
  );
}

/** A name to type; an empty one is refused in the dialog, and `maxLength` caps what can be typed. */
export function promptDialog(
  text: string,
  value: string,
  {
    maxLength = 80,
    title = "Rename",
    action = "Save",
  }: { maxLength?: number; title?: string; action?: string } = {},
): Promise<string | null> {
  const opener = document.activeElement;
  return new Promise((resolve) =>
    useAsk.setState({
      ask: {
        kind: "prompt",
        text,
        value,
        maxLength,
        title,
        action,
        opener,
        heading: headingOf(opener),
        done: resolve,
      },
    }),
  );
}

/** Shows `value`, already selected, for the owner to copy: the browser refused to. */
export function textDialog(title: string, text: string, value: string): void {
  const opener = document.activeElement;
  useAsk.setState({
    ask: { kind: "text", title, text, value, opener, heading: headingOf(opener) },
  });
}
