# Hub redesign: structural edits (findings)

Hub redesign ticket 18 of 18. Status: findings and one recommendation. No code changes.

**Question.** Can a reviewer change the structure of a page by editing it in place? Structural edits are:

- add, remove or reorder components;
- change chart values;
- change diagram labels.

Ticket 16 limits in-place edits to plain text in named statements. This note decides whether to go further.

Code references are to `main` at release 0.27.0. `@openuidev/lang-core` is locked at 1.0.1 (`package-lock.json`).

## 1. Source mapping

### What the page knows today

- **Named statements only.** `tagged()` wraps a component in `[data-oui-id][data-oui-c]` only when the parser gives it a `statementId` (`src/runtime/library.tsx:119-132`). An inline component (`Card([CardHeader("Title"), body])`) has no wrapper. Its text belongs to the parent statement.
- **The annotator sends names and labels, not source positions.** A note carries `target` (innermost named statement), `path` (named ancestors) and `detail` (`src/runtime/annotate.ts:187-249`):
  - `part`: the value of `data-austere-part`. A diagram node puts its rendered **label** there (`src/runtime/components/Architecture.tsx:81-85`, `_flow-view.tsx:115-119`, `_data-view.tsx:28-49`).
  - `column` and `row`: header text and first-cell text, cut to 60 characters. `rowIndex`: the 1-based place in `<tbody>`.
- **The source side has lines, not offsets.** `splitStatements` returns `id`, `text`, `line`, `endLine` per top-level statement (`src/shared/statements.ts:9-15`). It does not parse expressions. `mentionedIds` finds references outside strings, but does not return their positions (`src/shared/statements.ts:137-184`).
- **The parser has no positions.** In lang-core 1.0.1, `ASTNode` has no offsets, and `ElementNode.statementId` is undefined for inline components. Version 1.2.0 adds offsets for statement start and end only, not for arguments.
- **Nothing maps rendered text to one string in the source.** Ticket 16 does not need such a map: it sends the old and new text, and the agent finds the string.

### What each structural edit needs

| Edit | Source change | Mapping needed | Hard cases |
|---|---|---|---|
| Remove a component | Delete one element from an array argument of the parent statement. `patch` then drops the unreferenced statement (`src/cli/main.ts:1487-1495`). | Parent id (from `path`), child id, and the **position of the child's reference** in the parent's text. | Child is inline (no id). Child is referenced twice, or through a ternary, `$state` or a variable that holds an array. Parent is the only reference that keeps a needed statement alive. |
| Reorder components | Permute the elements of one array literal. | Same as remove, plus the span of the array literal. | Same as remove. Mixed inline and named elements in one array. |
| Add a component | Write a new statement, then add a reference to the parent. | Parent id and an insert position. **Also new source**: a component name and its positional arguments. | A reviewer cannot write OpenUI Lang. A GUI would need a palette and an argument form for every component: stock, custom and pack components. |
| Chart value | Change one number in an array argument (`BarChart(labels, [Series("p50", [..])])`, `src/runtime/stock.ts:200`). | Series index and data index for the clicked bar or point. | Stock charts render in `@openuidev/react-ui`. They put no `data-austere-part` on a datum, and `src/runtime/overrides/` has no chart override. Each chart would need an override that marks each datum. Pack charts (`PolarChart`, `Waterfall`, `Treemap`, `Sankey`) are one statement each (`docs/how-it-works.md:45`). |
| Diagram label | Change one string argument. | For a **named** node (`api = Node("API", …)`): the node's own statement; the label is the first string. This is the ticket 16 case, in SVG. For a **name-keyed** diagram: every occurrence of the name. | `Sankey(sources, targets, values)` identifies a node by its name. The same name in two flows is one node (`packs/diagrams/src/Sankey.md:11`). One rendered label is then N strings in two arrays. Inline nodes have no id. Labels in SVG `<text>` are not `contenteditable`, so edits need an input placed over the label. |

### The minimum new mapping

1. A shared, Node-free **argument scanner**: for one statement, the span of each argument and of each array element, with the reference or literal in it. It follows the rules of `splitStatements` (brackets, strings, comments). It must sit next to `statements.ts`, because the playground runs that module (`AGENTS.md`, playground rule).
2. **Per-datum marks** in every chart that should allow value edits: an override for each stock chart and a change to each pack chart.
3. **Per-component rules** for name-keyed diagrams: which arrays hold the name.

The mapping must run in the chrome, from the source the chrome already holds (`program` in `src/chrome/review-events.ts:103-139`). It must not trust positions that the frame reports. Third-party pack code runs in the frame and can forge what it posts (`src/cli/server.ts:3955-3958`).

`lang-core` has `jsonToOpenUI` (element tree back to source). A parse, change, serialize round trip could avoid item 1. It is not verified: comments, `$state`, ternaries and references may not survive the round trip.

## 2. Delivery

Today `poll` and `feedback` know four item kinds: `annotation`, `action`, `render-error` and `message` (`src/shared/feedback.ts:40-71`). Ticket 16 adds `edit`. A reviewer can send only `annotation` and `message`: the server drops other kinds (`REVIEWER_KINDS`, `src/cli/server.ts:559`, `:3921`) and rebuilds each item from known fields (`src/cli/items.ts:63-77`).

### Option A: a new feedback kind (an operation)

The item carries an operation: `{ op: "remove" | "move", parent, child, before?, revision }`, or `{ op: "set-value", target, series, index, old, new, revision }`. `poll` prints a fixed instruction, as ticket 16 does. The agent writes the patch.

- The item contains no source code. `reviewerItem` can validate it like an annotation: ids match `ID`, indexes are integers.
- The agent does the source mapping. The argument scanner then only finds the target and builds a preview.
- The result is the same as an annotation on the parent, "remove `risks`" or "put `options` above `flow`". The agent already gets the statement name, line and first source line for that note.

### Option B: a proposed patch

The chrome computes the new text of the statements that change and sends it. The agent applies it, or the owner applies it from the page. The owner-only `/restore` route already writes a statement-level merge from the browser to the file (`src/cli/server.ts:4058-4089`, `restoredProgram` in `src/cli/history.ts:1067-1085`).

- Precise, and needs no agent turn when the owner applies it.
- **Reviewer source becomes page source.** Today a reviewer's note is text that the agent reads. A patch is code: it can add `@ToAssistant` or `@OpenUrl` actions (`src/runtime/stock.ts:242`), new packs or images. Each patch must pass `check` and a rule set for what a reviewer may add. Without these rules, an auto-release reviewer (`share --auto`, `publish --auto`) can write any OpenUI Lang to the owner's file through the agent.
- **Size.** A hosted note's items may be at most 4 KB (`LIMITS.noteItemsBytes`, `src/shared/sync.ts:64`). A full chart statement can be larger.
- **Staleness.** A patch is text for one revision. When the statement changes, the patch must be refused or merged in three ways.

**Finding:** Option A adds a new kind but gives the agent little more than an annotation. Option B gives precision, but it changes the trust model: reviewer text becomes executable page source.

## 3. Hosted pages and held notes

### Hosted pages

- The `page` row carries the whole `html` (`docs/sync-protocol.md`, "Rows and the cursor"). The hosted chrome therefore has the source and can run the same mapping.
- A new item shape is a sync contract change: it must be additive, `SYNC_VERSION` goes up, and austere-cloud deploys first (`docs/sync-protocol.md:35-36`). Today `noteItem` is a discriminated union of `message` and `annotation` (`src/shared/sync.ts:118-140`). Ticket 17 adds `edit`. Structural edits add a third change and a second bump.
- **No wire shape for a structural item is safe with older CLI peers.** Any signed-in machine is a peer (`docs/sync-protocol.md:6`), and a CLI that does not know the new shape can stay connected. A version gate in the chrome does not help: it controls who sends the item, not which peers receive it. The two additive designs fail in different ways:
  - **A new `kind`: the older CLI rejects the whole `changes` frame.** `noteItem` is a discriminated union of `message` and `annotation` (`src/shared/sync.ts:118`), and the `note` row uses it (`:203`). A row with an unknown `kind` fails to parse, and `parseServerFrame` then returns `invalid` for the whole frame (`:380-381`). `message` in `src/cli/peer.ts:568-572` logs `sync-frame` and returns. Every other row in that frame is lost with it: pages, other notes, acl rows. The CLI does not store the frame's cursor and does not mark the link live after a failed last pull frame (`src/cli/peer.ts:599-623`, not reached). [INFERENCE] The next pull starts from the old cursor, so the same row fails again until a later live frame moves the cursor past it.
  - **A new optional field on `annotation`: the older CLI silently drops the operation.** `looseObject` keeps the unknown field through the parse (`src/shared/sync.ts:123`). `reviewerItem` then rebuilds the item from the annotation fields it knows (`src/cli/peer.ts:641-645`, `src/cli/items.ts:64-77`). The owner and the agent get an annotation with no note: `(no note: the selection itself is the point)` (`src/shared/feedback.ts:53`).
- So a new item `kind` is not additive under `docs/sync-protocol.md:36`, even though that rule does not name item kinds. A new field is additive on the wire but loses the operation. Ticket 17's `edit` item has the same problem.

### Held notes

- A reviewer's note is held unless the reviewer has auto-release (`hold = reviewer && !who.auto`, `src/cli/server.ts:3931`). Up to 200 held per reviewer (`MAX_HELD_PER_REVIEWER`, `:570`). A held note has no `seq` until it is released (`src/cli/hub.ts:303-305`). Hosted holds follow the row state (`src/cli/peer.ts:636-639`).
- A text edit stays valid while it is held: the agent searches for the old text in the source at that time. A structural operation does not stay valid in the same way:
  - The agent can rename, remove or move the parent or the child while the note is held.
  - Two reviewers can hold conflicting moves on the same parent.
  - The owner releases notes in any order, so each operation must be checked again against the current revision at release (`revisionAt`, `src/cli/history.ts:67`).
- **Preview.** The chrome can render a changed program without a write: it already posts `{ type: "source", program }` to the frame (`src/chrome/review-events.ts:113`, `:139`). For the owner, the preview must apply every pending held operation of every reviewer in a defined order, and show conflicts. Ticket 15's outlines and ticket 16's struck-through callout do not cover a removed or moved block.

## 4. Cost

Rough sizes. One unit = ticket 16 (one backend and one frontend sub-issue).

| Piece | Size | Depends on |
|---|---|---|
| Argument scanner (shared, Node-free) with tests | 0.5 | none |
| Remove and reorder of named children: UI, operation item, `poll` output, preview, browser test | 1 | scanner, ticket 16 |
| Diagram labels: named nodes in Architecture, Flowchart and data diagrams (input over SVG text) | 0.5 | ticket 16 |
| Diagram labels: name-keyed pack diagrams (Sankey and similar), one rule per component | 0.5 to 1 | scanner |
| Chart values: overrides with per-datum marks for the stock charts (`BarChart`, `LineChart`, `AreaChart`, `HorizontalBarChart`, `PieChart`, `ScatterChart` and the extended `RadarChart`, `RadialChart`, `SingleStackedBarChart`), plus pack charts | 1.5 to 2 | scanner |
| Add a component: palette and argument forms | 2 or more | scanner |
| Hosted: sync bump, austere-cloud ticket, hosted browser tests | 1 (as ticket 17) | each piece above |
| Option B only: reviewer-patch rules, `check` gate, three-way merge | 1 | scanner |

- Full scope (Option A): 7 to 8.5 units, plus 1 for Option B. "Add a component" has no upper bound.
- The narrowest useful version (remove and reorder, local pages only): about 1.5 units.
- Every structural piece also adds lines to the `spec` prompt and to `poll` output. The component reference has a token budget (`test/library.test.ts`).

## Recommendation

**Don't build it.**

- A note on the part already does the job. It names the statement, its line and the piece. The agent turns "remove this" or "move this above `flow`" into one `patch`. Option A gives the agent about the same information, for about 1.5 units at minimum.
- The part that gives real precision (Option B) makes reviewer text into page source. It needs a new trust rule set on a path that auto-release reviewers reach.
- Each structural item needs a second sync bump and an austere-cloud deploy. Held notes then need conflict handling that text edits do not need.
- The new wire shape breaks older CLI peers. A new `kind` makes them reject whole `changes` frames. A new field on `annotation` makes them silently drop the operation.

Ticket 16 keeps its current limit: plain text in named statements, no chart values, no diagram labels. The redesign contract does not change.
