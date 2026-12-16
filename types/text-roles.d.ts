// Types for "austere-axi/text-roles": how each component's positional arguments read as plain
// text, for a host that shows a page's text without running it (austere-cloud's text of a public
// page, for search engines and readers without JavaScript). Hand-written; src/shared/text-roles.ts
// implements exactly this (it checks itself against this file). Described in docs/hosting.md.
//
// Change additively: new components, new roles. A reader skips an argument whose role it does not
// know, and reads a component with no entry (a third-party pack's) as it sees fit.

/**
 * How one argument reads. A role applies to every string in the argument: one string, or each
 * string of a list.
 *
 * - `text`: prose, a paragraph.
 * - `heading`: a heading over what follows (a card's title, a tab's name).
 * - `label`: short text: a name, a title, a part's caption.
 * - `markdown`: Markdown text.
 * - `code`: source code, shown as it is. The component's `language` argument names its language.
 * - `language`: the language of the component's `code` argument. Not text.
 * - `diff`: a unified diff, shown as it is.
 * - `children`: a component or a list of them, each read by its own roles, in order. A plain string
 *   in such a list (a `YourSteps` step) is a paragraph of text.
 * - `ref`: names something given elsewhere (a component another argument lists, a column by its
 *   name). Not read again.
 * - `table`: a `Table`'s columns, `Col` components read together as one table.
 * - `cells`: a column's cells, one per row: a string, a number, or a component read by its roles.
 * - `data`: values: chart labels and numbers, scores, dates. Not text.
 * - `markup`: markup the runtime draws (`Drawing`'s SVG). The markup is never text; the words it
 *   shows are: each `<text>` element's content, `<tspan>`s included, in document order.
 * - `option`: a setting: an enum value, a flag, a field name or id, an address. Not text.
 */
export type TextRole =
  | "text"
  | "heading"
  | "label"
  | "markdown"
  | "code"
  | "language"
  | "diff"
  | "children"
  | "ref"
  | "table"
  | "cells"
  | "data"
  | "markup"
  | "option";

/**
 * One argument's role, or, for an argument that is an object or a list of objects, the role of
 * each field that holds text. Fields not named are not text.
 */
export type ArgRole = TextRole | { readonly [field: string]: TextRole };

/** Every role. */
export declare const ROLES: readonly TextRole[];

/**
 * Each component's arguments in signature order, one role per argument: the core components, the
 * extended tier and the components of the packs austere-axi bundles.
 */
export declare const TEXT_ROLES: Readonly<Record<string, readonly ArgRole[]>>;
