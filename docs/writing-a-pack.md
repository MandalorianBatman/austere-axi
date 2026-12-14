# Writing a pack

A pack is an npm package that adds components to review pages. It ships `dist/pack.js` (the components, a few KB) and `dist/catalog.json` (signatures, examples, schema).

Worked example: [`austere-pack-gantt`](https://github.com/MandalorianBatman/austere-pack-gantt), a real third-party pack built only against the public `austere-axi/pack` API and catalog format; it imports nothing from inside austere-axi. Read it alongside, or copy it. It adds a Gantt chart:

```
plan = Gantt([design, build, launch], "Q4 rollout")
design = GanttTask("Design", "2026-11-02", "2026-11-13", 100, "Ada")
build = GanttTask("Build", "2026-11-09", "2026-12-04", 45, "Grace")
launch = GanttTask("Launch", "2026-12-14")
```

austere-axi draws `Gantt` and `GanttTask` itself (the bundled `diagrams` pack, same names and props), and a core name always wins: building or adding the Gantt pack warns that `Gantt` is a core component, and pages draw the core one. Read the Gantt pack for how a pack is laid out, built, tested and published, and give your own components names core does not have (`austere-axi components show <Name>` says whether one exists).

## 1. Scaffold

```sh
austere-axi components new austere-pack-gantt
cd austere-pack-gantt && npm install && npm run build
austere-axi components add .
```

`new` writes a working one-component pack (`Milestones`), a `package.json` with `austere-axi` (the version that made it) and `esbuild` as dev dependencies, a README and a `.gitignore`. Delete the sample component and keep the layout:

| File | Role |
|---|---|
| `src/index.js` | The entry. Default-exports `{ components: [...], css }` |
| `src/Gantt.jsx` | One or more components, each an `austereComponent(...)` |
| `src/style.css` | Optional CSS. The runtime adds it to the page once |
| `package.json` | `name`, `version` (`x.y.z`), `files: ["dist"]`, `scripts.build` |
| `dist/` | Build output |

The entry in the example is three lines:

```js
import { Gantt, GanttTask } from "./Gantt.jsx";
import css from "./style.css";

export default { components: [Gantt, GanttTask], css };
```

## 2. Define a component

`austereComponent` from `austere-axi/pack` is the same contract the core components follow. The Gantt pack has two. `GanttTask` is a value-only child: it renders nothing itself, and `Gantt` reads its props.

```jsx
import { z } from "zod";
import { austereComponent } from "austere-axi/pack";

export const GanttTask = austereComponent({
  name: "GanttTask",
  group: "Data",
  props: z.object({
    name: z.string(),
    start: z.string(),
    end: z.string().optional(),
    progress: z.number().optional(),
    owner: z.string().optional(),
  }),
  description: 'One bar in a Gantt. start and end are "YYYY-MM-DD" (end inclusive; omit or "" for a one-day milestone). progress is 0-100; owner is a short label.',
  renderer: () => null,
  slots: null,     // value-only: it can't stand alone on a page
  tagged: false,
});

export const Gantt = austereComponent({
  name: "Gantt",
  group: "Data",
  props: z.object({ tasks: z.array(GanttTask.definition.ref), title: z.string().optional() }),
  description: "Gantt chart: GanttTasks as bars on a shared date axis, in the order given. Each bar is a click target.",
  renderer: GanttView,
  example: `plan = Gantt([design, build], "Q4 rollout")
design = GanttTask("Design", "2026-11-02", "2026-11-13", 100, "Ada")
build = GanttTask("Build", "2026-11-09", "2026-12-04", 45, "Grace")`,
});
```

What each field does:

- **`name`**: PascalCase, the word the agent writes. It must not collide with a core component, the bundled packs' included (`austere-axi components` lists them all); `components build` and `components add` warn if it does, and pages get the core one.
- **`props`**: a zod object. **Props are positional**: the order in `z.object` is the order in the call. Once you publish, append only, and make new props optional. Reordering breaks every page that uses the pack.
- **`description`**: one line the agent reads in `components show` and after the signature in `spec <pack>`. Say what the props mean, including formats (`"YYYY-MM-DD"`).
- **`group`**: a core group (`Layout`, `Content`, `Data`, `Charts`, `Diagrams`, `Forms`, `Buttons`) or a short capitalized category of your own.
- **`example`**: statements whose first one calls this component. Required except for value-only parts (`slots: null`), whose parent's example shows them. It lands in `catalog.json`, so an agent that runs `components show <Name>` gets something to copy. Every example should pass `austere-axi check`.
- **`stress`** (optional): the same with hostile input: a bad date, a very long name. It never reaches the prompt. Render it yourself at phone width.
- **`slots`**: where it may be placed besides a `Stack`. The default is `Card.children`, `TabItem.content` and `AccordionItem.content`. `null` for value-only parts; `"Parent.prop"` names (the parent must be in your pack or core) to fill another component's slot.
- **`tier: "extended"`**: keeps a core component out of `spec`. A pack's tier does not: `spec` names every component of an installed pack and `spec <pack>` prints every signature; `extended` only ranks it a little lower in `components search`.
- **`tagged`**: wraps the output with its statement name, which is what annotations address. Default `true`.
- **`notes`** (optional): extra lines, each starting with `- `, that `spec <pack>` prints after the signatures. `components show` prints the ones that name the component.

To nest components, put `Child.definition.ref` in the parent's props, as `Gantt` does with `GanttTask`. The parent's renderer receives each child as an `ElementValue` (`{ type: "element", typeName, props, partial }`) whose `props` are typed from the child's schema; in TypeScript, `AustereComponent<Props>` and `ElementValue<Props>` come from `austere-axi/pack`.

### Read-path fields

Optional, and never in `spec`: `components list|show|search` and `check` read them from `catalog.json`. A catalog without them (a pack built by an older austere-axi) installs, lists and shows as before.

- **`guide`**: a usage guide in markdown, shown in full by `components show`. Use the headings `## Use for`, `## Not for` (name the nearest alternative), `## Limits` and `## Usual errors`, about 250 words at most. The first sentence under `## Use for` is the component's line in the `components list <Group>` chooser; without a guide the chooser uses the description. Keep it in a `.md` file next to the component and import it (`import guide from "./Gantt.md"`): the build reads it as text for the catalog and leaves it out of `pack.js`.
- **`keywords`**: words a user would say for it (`["roadmap", "schedule", "milestones"]`). They rank `components search`.
- **`family`**: a short heading the chooser files it under, e.g. `"Time and plan"` in `Diagrams` (see [Diagrams](diagrams.md)).
- **`limits`**: `[{ prop: "tasks", max: 40, message: "Split the plan by phase." }]`. `check` warns, with the statement and line, when a page passes a longer list.
- **`alsoIn`**: other groups whose chooser lists it too, e.g. `["Diagrams"]` for a component that lives in `Data`.

## 3. Render

The renderer is a React component that receives `{ props, renderNode, statementId }`. React and zod are the page's own copies; the build maps those imports, so never bundle your own.

Rules the Gantt pack follows, and any pack should:

- **Be lenient.** Props come from an agent. Treat every one as possibly missing or wrong. In the Gantt pack a bad date keeps its row, shows `start "next tuesday" is not YYYY-MM-DD` and draws no bar, so one typo never hides the chart. Keep that logic in a plain module (`src/dates.js`) with its own `node --test` tests; it needs no browser.
- **Render text as React text.** Never `dangerouslySetInnerHTML` with agent input. A title of `<img src=x onerror=alert(1)>` shows as text.
- **Mark click targets.** Put `data-austere-part="Design"` on an element and a reviewer can annotate just that piece. The note returns to the agent with `part: Design`. A piece too thin to point at (a line) can have a wider transparent stand-in drawn apart from it: give the stand-in `data-austere-for="<the piece's id>"` and a click on it counts as a click on the piece.
- **Know what Edit can change.** In Edit mode a reviewer can [change text in place](how-it-works.md): the text of a heading, paragraph, list item, table cell, label, button, `dt`, `dd` or `figcaption` inside your statement, which reaches the agent as old and new text. Nothing inside a `data-austere-part` element, `svg`, `canvas`, `pre` or `code` can be edited. Put `data-austere-control` on a button of your own that is not the author's text (a sort button): Edit never takes it for text, and the text beside it in the same block stays editable. While the block shows a reviewer's edit, the page keeps the control beside the new text by moving its node, so never unmount such a control on its own: hide it instead.
- **Use the theme.** The page defines these CSS variables: `--austere-accent`, `--austere-accent-bg`, `--austere-surface`, `--austere-surface-2`, `--austere-line`, `--austere-text`, `--austere-muted`, `--austere-queued` (green), `--austere-changed` (amber) and `--austere-del-strong` (red). Every theme colour and setting is also there as `--austere-theme-<name>`, under shadcn's names: `--austere-theme-background`, `--austere-theme-foreground`, `--austere-theme-card`, `--austere-theme-popover`, `--austere-theme-primary`, `--austere-theme-muted-foreground`, `--austere-theme-border`, `--austere-theme-destructive`, `--austere-theme-chart-1` to `--austere-theme-chart-6`, `--austere-theme-radius-md`, `--austere-theme-font-sans`, `--austere-theme-font-mono` and the rest, plus austere's own such as `--austere-theme-success` and `--austere-theme-warning`. Note that `--austere-theme-muted` and `--austere-theme-accent` are grounds, as in shadcn: text is `-muted-foreground`, the accent colour `-primary`. Variables of both families follow the page's theme: dark, or light when the review page is light (the owner's [Settings › Appearance](hub.md#settings), or a reviewer's light system setting), which the frame marks with `<html data-austere-theme="light">`. A page opened on its own or exported is always dark. Use the variables instead of fixed colors; a fixed color you need anyway can take a light value under `:root[data-austere-theme="light"]`. Prefix every class with your pack's name (`pack-gantt-…`) so nothing collides.
- **Match the page.** It is one reading column, 830 px wide with its padding (about 730 px of content), with no box around a section. Put a block of data on `--austere-fill` with `border-radius: var(--austere-radius)` and no outline, as code blocks and tables are; `--austere-bg` is the page itself. A drawing wider than the column goes in `DiagramFrame` (below).
- **Work at 390 px wide.** The label column in the Gantt pack is `clamp(88px, 28%, 200px)` and the bars use percentages.
- **Touch no `window` or `document` at module level.** `components build` also loads the pack in Node to read its component definitions. Use them inside renderers and effects.

### Diagrams: `DiagramFrame`

A component that draws a diagram wider than a phone should not rebuild the scroll cue, the Expand dialog and the print rules. Wrap the drawing in `DiagramFrame` from `austere-axi/pack`; `Architecture` and the bundled diagrams use the same one.

```jsx
import { austereComponent, DiagramFrame } from "austere-axi/pack";

function SequenceView({ props }) {
  return (
    <DiagramFrame name="Sequence diagram">
      {({ room, full }) => {
        const d = layout(props, full ? Infinity : room); // your layout: a pure function of the width
        return { content: <svg viewBox={`0 0 ${d.width} ${d.height}`}>…</svg>, width: d.width };
      }}
    </DiagramFrame>
  );
}
```

The frame gives you:

- **Room.** It measures the box the page gives the diagram and calls your function with `room` (px). Lay out for that width; the frame calls again if the box changes by more than 40 px.
- **Sideways scroll.** Return the natural `width` (the diagram at scale 1.0). The drawing shrinks with the box down to `legibleScale` (default 0.85) of that width, then scrolls. A fade on each cut edge and a text cue show only while part of the diagram is hidden. The scroll box is a focusable `role="region"`, named after the Card title (else `name`, default "Diagram"), so the arrow keys scroll it.
- **Expand.** A button opens the same React subtree in a modal `<dialog>`, not a clone, so `data-oui-id` values stay unique and Annotate works inside it. The function is called with `full: true`: draw at natural size (`room` is still the inline box's width); the dialog scrolls what does not fit. Esc or Close returns focus to the button (with `expand: "when-cut"`, to the scrolling box when the diagram no longer needs the button). It uses no Fullscreen API and has no custom zoom. With `expand: "when-cut"` the button shows only while the diagram is wider than its box, for a diagram that usually fits (several in one Card then show no row of buttons).
- **Print.** No fades, no cue, no button; the full diagram.

Return `null` to draw nothing, or `{ error: <node> }` to show a message instead of the drawing (no Expand button). The returned object may also hold `caption`, shown under the scroll box and not scrolled (a legend). Besides `name`, `legibleScale` and `expand`, the frame takes `wide` (ask the page for the wide column, up to 1360 px) and `className` (a class on the `<figure>`). Keep the function pure: it runs on every render of the frame, so memoise an expensive layout by its width.

## 4. Build

```sh
npm run build        # austere-axi components build .
```

The build:

1. bundles `src/index.js` into `dist/pack.js`, an IIFE that calls `registerPack({ name, version, api, components, css })` when the page loads it;
2. loads the same module in Node and writes `dist/catalog.json`: each component's signature, group, tier, examples, slots and read-path fields, the JSON schema `check` merges into the core one, the pack's `size` and a `sha384` `integrity` hash.

The Gantt pack is about 8 KB. The build runs the pack's own code, so build only packs you trust. Bundling uses the pack's own `esbuild`; austere-axi ships none.

## 5. Try it

```sh
austere-axi components add .          # a folder counts as your own: no --trust
austere-axi components show <Name>    # the signature and example an agent sees
austere-axi check --fix plan.html     # declares the pack in the page head
austere-axi plan.html                 # review it
```

`check --fix` writes `<meta name="austere-packs" content="<pack>@0.1.0 sha384-…">` into a page that calls one of the pack's components. A core name needs no tag, so a page that draws `Gantt` gets none. The hash pins the exact build, so after you rebuild and run `components add` again, `check` warns `pack-integrity` and `check --fix` updates it.

Before you publish, try the install your users will do. Pack the folder and install the `.tgz`:

```sh
npm pack
austere-axi components add ./austere-pack-gantt-0.1.0.tgz --trust
austere-axi check --fix plan.html
```

`AUSTERE_AXI_STATE_DIR=$(mktemp -d)` keeps that off your real `~/.austere-axi`. The Gantt repo does exactly this in `scripts/check-example.mjs`.

## 6. CI

The Gantt pack's [`ci.yml`](https://github.com/MandalorianBatman/austere-pack-gantt/blob/main/.github/workflows/ci.yml) runs on every push to `main` and every pull request:

1. `npm ci` and `npm run build`.
2. `git diff --exit-code -- dist`: `dist/` is committed so the repo works as a folder pack, and CI fails when it is stale.
3. `npm test`: the date and layout logic.
4. `npm run check:example`: packs the folder, installs the `.tgz` with `--trust`, copies `examples/rollout.html`, expects `check` to report `missing-pack`, runs `check --fix`, and expects a clean `check`.

The example page does not declare the pack on purpose. That keeps the committed file free of a hash that changes with every build, and it proves `check --fix` works.

## 7. Publish

Keep `austere-axi` as a dev dependency (`components new` writes the version that made the pack; the Gantt pack pins `^0.4.1`, from before austere-axi drew its own `Gantt`, which is why its CI still sees `missing-pack`) and publish only `dist`, `README.md` and `LICENSE`:

```json
{
  "name": "austere-pack-gantt",
  "version": "0.1.0",
  "keywords": ["austere-axi-pack"],
  "files": ["dist", "README.md", "LICENSE"],
  "scripts": { "build": "austere-axi components build .", "prepublishOnly": "npm run build && npm test" },
  "devDependencies": { "austere-axi": "^0.4.1", "esbuild": "^0.28.0" }
}
```

```sh
npm publish
```

The `austere-axi-pack` keyword makes the pack discoverable:

- `components search` finds components of every published pack with that keyword, listing up to three apart from installed ones; `components show` prints their signatures and examples before install.
- Both read `dist/catalog.json` from the published tarball, so write descriptions and examples that sell the component. For an uninstalled pack, `show` cuts the description to 140 characters, the signature and each part (up to five) to 300, the guide to 600, and group notes to three of 140 each, and prints one example, cut to 600.
- A pack whose catalog fails the install checks (format, pack API, a component without name, signature or group, a `dist/pack.js` changed after the build) is left out of search.

Users install it with `austere-axi components add austere-pack-gantt --trust`. (The Gantt pack is not on npm yet; use `austere-axi components add <path-to-clone> --trust` or the `.tgz` from step 5.) `--trust` is required for any pack outside `@austere-axi/` unless the user trusts it (`austere-axi trust add`). Its code runs inside the review page, so tell users what it does and keep it small enough to read; the Gantt pack's README is a template.

A team pack can live on a private registry (Verdaccio, Artifactory, GitHub Packages) under the team's npm scope. Publish with the same keyword; each user maps the scope once (`austere-axi registry add @acme https://npm.acme.dev/ --token-env ACME_NPM_TOKEN`), then search, `show` and `components add` fetch `@acme/` packs from it.

A GitHub Release can publish through npm trusted publishing instead of a token. Copy [`publish.yml`](https://github.com/MandalorianBatman/austere-pack-gantt/blob/main/.github/workflows/publish.yml) and set the trusted publisher once on npmjs.com.

## Rules to keep once you publish

- Props are positional and append-only. New props go last and are optional.
- `registerPack` takes `api: 1`, which the build sets. A pack built for another major version of the pack API is refused. austere-axi changes `austere-axi/pack` and the catalog format additively; a breaking change bumps `PACK_API` or `CATALOG_FORMAT`.
- Bump `version` for every change to `dist/`. The page pins `name@version` plus the hash.
- The pack runs only in the sandboxed artifact frame. It has no access to the CLI, the server or the user's files, but it does see the page's content and the reviewer's input.
