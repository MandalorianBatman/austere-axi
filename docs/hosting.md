# Hosting pages

For a service that serves review pages, as [austere-cloud](https://github.com/MandalorianBatman/austere-cloud) does: which of the package's files it may send to browsers, and how to read a page's text without running it. Both come from the package, so a host follows a new release without keeping its own list of files or components.

## Runtime files (`austere-axi/host-assets`)

A hosted page loads the runtime, the bundled packs it uses and the review chrome from its host, below `/rt/<version>/`, where `<version>` is the austere-axi release that published it. `HOST_ASSETS` lists every file a host serves there. The CLI, the sync module and the other files for Node are not in it.

```ts
import { HOST_ASSETS } from "austere-axi/host-assets";
// [{ path: "austere.js", dist: "austere.js", contentType: "text/javascript; charset=utf-8" },
//  { path: "chrome/shell.js", ... },
//  { path: "packs/diagrams.js", dist: "packs/diagrams/pack.js", ... }, ...]
```

- `path`: where the browser asks for it, below `/rt/<version>/`. A bundled pack is `packs/<id>.js`, and the page names it with a script tag: the CLI's `publish` adds one after `austere.js` for each bundled pack the program uses. The runtime's own fallback for a pack with no tag, `packs/<id>/pack.js`, is not listed and gets a 404.
- `dist`: the file below the package's `dist/`; on the npm CDN, `https://cdn.jsdelivr.net/npm/austere-axi@<version>/dist/<dist>`.
- `contentType`: the `Content-Type` to send it with.
- Answer any other path with 404, for a release that has a list.
- The build writes the list from the files it wrote: the runtime, every file of the chrome (scripts, stylesheets, `chrome/icons/*`) and each bundled pack's `pack.js`.
- The list is per release. The same list is `dist/host-assets.json`, for a host that serves several releases: read `austere-axi@<version>/dist/host-assets.json` for each. Releases before the file existed (0.37.0 and earlier) have none: a host keeps serving them the files it served them before, and the 404 rule starts with the first release that has a list.

## A page's text (`austere-axi/text-roles`)

A page is an OpenUI Lang program. To show its text without running it (for search engines and readers without JavaScript), read each component call's positional arguments by role: `TEXT_ROLES[component][i]` is the role of argument `i`.

```ts
import { ROLES, TEXT_ROLES } from "austere-axi/text-roles";
TEXT_ROLES.CardHeader; // ["heading", "text"]
TEXT_ROLES.CodeBlock; // ["language", "code"]
TEXT_ROLES.Drawing; // ["markup", "text"]
```

| Role | Read as |
|---|---|
| `text` | Prose: a paragraph |
| `heading` | A heading over what follows (a card's title, a tab's name) |
| `label` | Short text: a name, a title, a part's caption |
| `markdown` | Markdown |
| `code` | Source code, shown as it is |
| `language` | The language of the component's `code` argument; not text |
| `diff` | A unified diff, shown as it is |
| `children` | A component or a list of them, each read by its own roles, in order. A plain string in such a list (a `YourSteps` step) is a paragraph of text |
| `ref` | Names something given elsewhere (a node an edge joins, a column by its name); not read again |
| `table` | A `Table`'s columns: each `Col` heads a column with its `heading` argument and fills it, row by row, from its `cells` argument |
| `cells` | A column's cells: a string, a number, or a component read by its roles |
| `data` | Values: chart labels and numbers, scores, dates; not text |
| `markup` | Markup the runtime draws (`Drawing`'s SVG). The markup is never text, but the words it shows are: each `<text>` element's content (its `<tspan>`s included), in document order, as austere-axi's own text index reads a `Drawing` |
| `option` | A setting: an enum value, a flag, a field name or id, an address; not text |

- A role applies to every string in the argument: one string, or each string of a list.
- An argument that is an object, or a list of objects, has a role per field instead: `EntityList`'s rows are `{ left: "label", right: "label" }`. Fields not named are not text.
- Every core component, the extended tier and the components of the bundled packs have an entry. A third-party pack's components have none: read them as you see fit, or leave them out.
- Roles are only added. Skip an argument whose role you do not know.

## A page inside a card

A host that shows a page in a small frame (a card on a dashboard) adds `austere-density=card` to the frame URL's fragment, after the theme if it names one: `#austere-theme=dark&austere-density=card`. The page then fills the frame's width with a thin margin (12 px above and below, 14 px at the sides) instead of a centred reading column with room kept for the review page's mode switch. A fragment never reaches the server. Without it the page reads as before; a page published with an older runtime ignores it.

In card density a framed page also tells its parent how tall it is, each time that changes: `{austere: 1, type: "size", height}` (CSS pixels) by `postMessage`, so the host can size the frame to the page (the hub's card grid does). `austere-fit` in the fragment asks for the same at normal density (the hub's focused card: `#austere-fit&austere-theme=dark`). In a frame that sizes itself this way, a picture is at most 560 px tall instead of a share of the screen, which the frame does not have.

A framed page also sends `{austere: 1, type: "folds", open}` when the reader opens or closes a fold (`Accordion(items, "closed")`). A host that reloads the frame for a new version passes the last `open` list back as `folds` in its `init` message, and those folds start open.

## Versions

The two sides of a hosted page ship separately. A feature that needs both is switched on by what the other side says it can do: [Versioning and compatibility](sync-protocol.md#versioning-and-compatibility).
