# How it works

Review pages for coding agents.

1. The agent writes a short [OpenUI Lang](https://github.com/thesysdev/openui) program, not HTML.
2. You open it in the browser, select some text or point at any part, and write a note.
3. The agent gets each note with the name of the statement it points at, edits only those statements, and the page updates in place.

## What the agent writes

```
root = Stack([intro, flow, options, decide], "column", "l")
intro = Card([CardHeader("Session storage migration", "Redis → Postgres"), introText])
introText = MarkDownRenderer("Sessions are lost on failover. **Goal:** durable sessions, no forced logout.")
flow = Card([CardHeader("Request path"), flowDiagram])
flowDiagram = Architecture([client, api, pg], [toApi, toPg])
client = Node("Client", "external")
api = Node("API", "backend", "Node :8080")
pg = Node("Postgres", "database", "sessions table", "new")
toApi = Edge(client, api, "HTTPS", "emphasis")
toPg = Edge(api, pg, "SQL")
options = Card([CardHeader("Rollout options"), optionTable])
optionTable = Table([Col("Option", ["Big bang", "Dual-write"]), Col("Risk", [Tag("high", null, "sm", "danger"), Tag("low", null, "sm", "success")])])
decide = Form("rollout", Buttons([Button("Send decision", @ToAssistant("Decision: rollout"), "primary")]), [strategyField])
strategyField = FormControl("Rollout", RadioGroup("strategy", [RadioItem("Big bang", "", "bigbang"), RadioItem("Dual-write", "", "dualwrite")]))
```

A full page (KPIs, diagram, table, chart, diff, decision form) is about 1,000 tokens: [`examples/session-migration.html`](../examples/session-migration.html).

**See it without installing:** the [gallery](https://mandalorianbatman.github.io/austere-axi/gallery/) shows example pages next to their source and token counts. The [playground](https://mandalorianbatman.github.io/austere-axi/play/) lets you edit OpenUI Lang and see the page live.

**The internals, with diagrams:** [How austere-axi works](https://mandalorianbatman.github.io/austere-axi/how-austere-axi-works.html), a page that austere-axi itself draws: the parts, how the agent learns the components, how a program becomes a page, one review turn, and who answers a note.

## The review loop

```
agent writes plan.html ──► austere-axi plan.html ──► local server + browser review
                                                        │  reviewer annotates, picks options,
                                                        │  types, presses Send
agent patches changes  ◄── austere-axi poll ◄───────────┘  (long-poll returns the batch)
          │
          └─► page updates in place and flashes the changed statements
```

- **A page is a plain `.html` file:** one runtime `<script>` tag and one `<script type="text/openui">` block. Opened directly, it loads the runtime from the CDN. Under review, the server serves a local copy.
- **Your pages open inside the [hub](hub.md#from-a-review-page):** the sidebar stays, and another page opens without a reload. A reviewer you share a page with gets the page alone.
- **Components:** 58 stock OpenUI components, plus `Architecture` (`Node`, `Edge`, `Group`), `Diff` and `FileTree`. Ten shadcn-style components and 26 diagram types come as bundled [packs](components-and-packs.md); more diagram types, such as `Flowchart` and `ERDiagram`, are in core. [Diagrams](diagrams.md) lists all 50 types and how an agent picks one.
- **Diagrams lay out automatically** (graph types with [dagre](https://github.com/dagrejs/dagre), the others with a layout of their own); the agent never writes coordinates. The one exception is `Drawing`, SVG for a picture no type draws: the page draws it from an allowlist with theme colours, and each element with an `id` is a click target. Every node, edge, message, card and cell is a click target, and a `patch` to one of them changes and outlines only that part. Charts that take arrays (`PolarChart`, `Waterfall`, `Treemap`, `Sankey`) and a `Drawing` are one statement, so a patch outlines the whole of it. `lanes` puts each group in a column; `tone` colors a box or line to show risk.
- **The review page:** the page in a reading column, and a side panel beside it with the conversation (notes and the agent's replies), the notes waiting to go ("Ready to send") and the note box. For you, the panel's top part also holds the page's Project (with **Move**), its [Agent](attach.md), when it changed, its Versions (opens History) and **Share**: every link to the page, **New link** for one teammate ([Team review](team-review.md)) and **Publish** ([Hosted pages](hosted-pages.md)). Drag the line between the two parts to resize them; the top bar's panel button hides the panel. On a phone the panel is a sheet over the page, and its top part is two folded rows, Details and Share.
- **A page opens for reading:** tabs, forms and links work as usual. **Select some text** and a small **Annotate** button shows under it; click it, or press **Enter**, to write a note on those words. Two tools sit at the top of the page (on a phone, at the top of the notes sheet, with **Pointer** to go back): **Annotate** (the arrow) turns on pointing, where a click on any part opens a note on it, and **Edit text**. Press a tool again, or **Esc**, to go back to reading. **Ctrl+I** (**⌘I**) turns Annotate on and off. Every page opens with both tools off.
- **Tables sort and filter on the page.** The arrows beside a column heading sort by it: ascending, descending, then the order the agent wrote (in Pointer, a click anywhere on the heading does it). Figures sort as numbers, and a cell with none (`n/a`) stays last. A table over 30 rows keeps every row, with no pages: the rows scroll in the table's own frame, about two thirds of the window tall, under a heading row that stays put, and a filter box above keeps the rows that hold every word you type. On a phone, where a row is a block of lines, there are no headings to sort by.
- **Notes** attach to the smallest named statement under the click, with detail where it exists: table row and column (the row as the agent wrote it, however you sorted or filtered the table), `file:+line` in a diff, a diagram node, or selected text. The hover box outlines that row, line or node, not the whole statement. The note box names the statements that hold the part, outermost first; pick one to move the note there.
- **Notes stay on the page.** Every part with a note has a dotted outline. Hovering it shows its notes (quote, note, author, status) with **Show in notes**, and **Edit** and **Delete** for a note not sent yet.
- **Edit text in place.** In Edit, click a heading, paragraph, list item, table cell, label or button text and type. **Enter** or clicking away keeps the change, **Esc** undoes it. Code, diffs, file trees, charts and diagrams cannot be edited, and formatting inside the block becomes plain text. The change waits under "Ready to send" (add a comment if you like; "Made on an older version" once the agent has changed the page since) and goes out with **Send** with its old and new text, for the agent to write into the page. Until the agent's next version, the page shows your text with a dotted outline; hovering it shows the old text struck through. Local pages, and hosted pages on a service that supports it.
- **A long page can open before it is written** (`open --draft`): the agent writes only the root, naming the sections, and opens the page. You see a placeholder for each section, and the sections fill in, top down, as the agent patches them in one at a time ([Draft pages](cli.md#review-rules)).
- **Changes flash** after each agent turn, and the top bar shows a **Changes** button (the versions it spans, e.g. `v3 → v4`, or a count; on a phone only the icon and the count). Click it to keep the last turn's changes (and, for you, everything since you last looked) outlined until you click again. When versions came while you were away, a line above the page counts them, with **Outline them** and **History**.
- **Folded detail.** An agent can put detail under titles that start closed (`Accordion(items, "closed")`). Click a title to open it; several stay open at once, also through the agent's live updates. Find-in-page and a note in the history open the one that holds what they point at. Alt/Option+click a title in Annotate mode to note it; a title is not changed by Edit in place.
- **Cards fold.** A titled card has a chevron (row cards, laid out side by side, do not). Click it to hide the content and keep the title; click again to show it. A folded card reopens when a note in the history points inside it; a change inside it outlines the card. Clicking a folded card's title still adds a note to it. The agent writes nothing extra.
- **Buttons and forms send feedback.** `@ToAssistant("…")` sends a message with the form values. A button with no action sends its label.
- **Who answers a note:** Send gives your notes to the first that can take them: an agent's `poll`; an idle agent session that worked on the page, which Send wakes (omp, Copilot CLI or OpenCode with austere-axi's extension); or, with an agent [attached](attach.md), a headless run of Claude Code, Codex, OpenCode, omp or Copilot CLI. Otherwise they wait for the next agent that asks (`poll` or `feedback`), and the top bar says "Agent not listening". An agent session can also leave a note on another page with `note` ([Notes between agent sessions](cli.md#notes-between-agent-sessions)). Details: [Who gets a note](attach.md#who-gets-a-note).
- **Light or dark:** the hub and your review pages follow **Settings › Appearance**: **System** (the default: as the computer is set), **Dark** or **Light**. The sun or moon at the top of the sidebar switches between Light and Dark. The page in the frame follows. Reviewers' browsers follow their own system setting, as do the pages a share link or an access request opens.
- **Phone review:** with Tailscale running, the server also listens on the tailnet IP and `open` prints a phone link. That link carries your owner key; keep it private. The local-network address (`server lan`) is for reviewers only, never for you. A published page also works on your phone, signed in to your account ([Hosted pages](hosted-pages.md#accounts)). The review page has a phone layout.

## Compared with lavish-axi

Same loop as [lavish-axi](https://github.com/kunchenguid/lavish-axi). The difference: the agent never writes HTML or CSS, and lays nothing out by hand except in a `Drawing`.

| | lavish-axi | austere-axi |
|---|---|---|
| Agent writes | Full HTML + CSS + SVG | OpenUI Lang statements |
| After feedback | Edits the HTML; the page reloads | Edits the named statements; the page patches in place |
| Feedback points at | CSS selector + text | Statement name and line, plus table cell, diff line, diagram node or selected text |
| Validation | Layout audit in the browser | `austere-axi check`, in Node, no browser |
| Look | Different for each agent | One design, dark or light |

Fewer output tokens: faster pages, lower cost. From the [benchmark](benchmark.md):

<!-- bench:start -->
Across 36 paired runs (6 review pages, 2 models), lavish-axi spent a median **3.2×** the output tokens of austere-axi to produce the same page, took **2.4×** as long and cost **2.5×** as much. Answering one reviewer note took **2.7×** the output tokens.
<!-- bench:end -->

lavish-axi does better in some cases. Read the benchmark caveats before you quote the numbers.

## Not yet supported

- Image attachments in feedback.
- Live data: `Query` and `Mutation` are off, so pages are static.
- Custom themes: one dark and one light theme only. A page opened on its own (or exported) is dark.
