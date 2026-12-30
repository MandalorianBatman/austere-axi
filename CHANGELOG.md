# Changelog

Versions before 0.11.0 are listed only in the [GitHub releases](https://github.com/MandalorianBatman/austere-axi/releases).

## 0.47.0 (2026-12-30)

The home page is now one list that says which agent chat made each page and how to open that chat again. This is the last planned release: austere-axi does what it was made for. Bug reports are still welcome.

### Added

- **Which chat made a page.** The home page and the review page name the agent chat that last wrote each page, with its title and folder. A chat without a title shows a short first message, or when it started. **Copy command** copies the command that opens that chat again, in the folder it started in (Claude Code, omp, Codex). Pages you already have show it too, wherever the chat's file is still there. Only you see it: a teammate's browser never receives any of it.
- **Chats in search and as a filter.** Search finds a page by the name of its chat, and a press on the chat's name shows every page it made or last wrote.
- **A page that asks you something says so.** A page with a form, or a button that answers the agent, stays at the top until you answer it.
- **New project…** in a page's **Move to project…** menu makes a project by name, in the browser.
- Codex names its own chat (`CODEX_THREAD_ID`), so `--session codex:<id>` is no longer needed.

### Changed

- **One list replaces the sidebar and the Inbox, Pages and Notes screens.** First the pages that need you, then the ones waiting for an agent, then the rest by day. The old addresses lead to it. **Reload any austere-axi tab or app window left open over the update:** the old home page cannot read the new server, and shows no notifications until then. After the update, only what 0.46.0 listed under "Needs you" starts at the top.
- **One search**, Ctrl+K or ⌘K, the same on the list and on every review page.
- **The date on a page is its last real change:** a new version, a note or a reply. A `check` that finds nothing new, or opening the page, no longer moves it.
- A page in no repository is listed under the repository its chat started in. That is only for you to find it by: it gives no teammate access.
- **Settings** is one short page: people, network, notifications and theme. **On pages now** stays, under people.

### Fixed

- Pressing a chosen radio button again clears it, unless the form requires an answer (#254).
- A teammate's open page closes when you move the page out of the project they were given.
- A waiting access request no longer pushes Settings wider than a phone's screen.

### Removed

- **Pins, dragging a page onto a project, and the project screen in Settings.** Move a page with **Move to project…** in its ⋯ menu; rename, merge and forget projects with `austere-axi project`.
- **From Settings:** **New link** (make it on the page, in its Share section). The quick theme switch is gone with the sidebar.
- **Copying parts between pages:** `patch --from` and `--rev`. Read a part with `austere-axi show <file> <statement> --deps`, rename any statement the other page already has, and send it to `patch`.
- **Notes between agents:** `note`. Notes already sent stay on their page.
- **Waking an idle session.** A note waits until an agent runs `poll` or `feedback`. An omp, Copilot CLI or OpenCode extension linked from an earlier version keeps loading. Only the OpenCode one still does something: it tells austere-axi which session is calling.

`note` and `patch --from` exit 2 and say so. What they had saved stays in `hub.db`, untouched ([details](docs/cli.md#removed-in-0470)).

## 0.46.0 (2026-12-29)

austere-axi is now only the local tool: it reviews pages on your computer, with teammates on your own network. Publishing pages online and agents that austere-axi started by itself are gone.

### Removed

- **Publishing and hosted pages:** `publish`, `cloud`, `clone`, their MCP tools, the **Publish** button, the Hosted pages and Cloud features settings, and the hub's On austere cloud lists. austere-axi no longer talks to austere.blundertech.com at all. Seeing who is looking at a page went with it: that only ever worked on hosted pages. Settings still lists which teammates have a page open (**On pages now**).
- **Agents that start by themselves:** `attach`, `run`, `trigger`, `adapter`, their MCP tools, and the Agent menu on a review page. The page still says whether an agent is listening, and an idle omp, Copilot CLI or OpenCode session is still woken by a note.
- **Package exports** `austere-axi/sync`, `austere-axi/hub-api`, `austere-axi/text-roles` and `austere-axi/host-assets`. They were for a service that hosts pages. `austere-axi/pack`, `catalog` and `pack-kit` stay.

If you published pages:

- Pages already online stay up until they expire; a public page stays up until it is taken down.
- Notes left on them no longer arrive on your computer. Notes that had already arrived stay on their page, and you can still release and answer them. The answer stays here; it is not sent to the hosted page.
- [0.45.0](https://www.npmjs.com/package/austere-axi/v/0.45.0) stays on npm and still publishes, lists and takes down pages. [Run it beside this version](docs/cli.md#removed-in-0460) with its own data folder and port.
- To send a page to someone outside your network, save it as one file: **Download** in the review page's Share section, or `austere-axi export <file>`.

Everything else carries over: pages, notes, history, settings, and teammate links with the devices that use them. What the removed features had saved stays in `hub.db` and the state folder, untouched.

### Added

- The **Share** section of a review page has **Download**: the page as one file that opens in any browser.

### Fixed

- `RiskRadar` on a wide page is larger and names its dimensions, and no longer sits alone at the right edge of its card.

## 0.45.0 (2026-12-29)

Back to review pages. This release is 0.39.0 with a few additions: the card dashboard, chats and the top bar of 0.40.0 to 0.44.0 are gone, and the hub has its sidebar again.

### Removed

- **Cards**: the dashboard, `austere-axi card` and its MCP tools, the firstmate, no-mistakes and GitHub sources, and the `austere-cards` skill.
- **Chats**: the Chats view, hub chats, the summary pages, `austere-axi chat`, the `chat_permission` MCP tool and the Claude Code plugin's hooks.
- **The top bar** of the hub and your own review pages, with instant updates: an open hub asks for changes every 5 seconds, as in 0.39.0. The `austere-axi/hub-api` types are 0.39.0's.
- **For a service that hosts pages:** the card density of a page (`#austere-fit` and the messages with it).

If you used cards or chats:

- Pages, notes, history and settings carry over. Your cards and chats stay in `hub.db` and in the state folder, untouched, but the hub no longer shows them. A chat's summary page that was opened for review stays among your pages, as an ordinary page you can archive.
- [0.44.0](https://www.npmjs.com/package/austere-axi/v/0.44.0) stays on npm for anyone who needs them: `npm install -g austere-axi@0.44.0` still shows the cards ([its guides](https://github.com/MandalorianBatman/austere-axi/tree/v0.44.0/docs)).
- The plugin's old hooks do nothing with this version; updating the plugin removes them. If you installed the `austere-cards` skill, delete it. If you ran `card firstmate <home> --brief`, take its marked section out of that home's `config/brief-include.md`.

### Added

- **Select text to annotate.** Select words on a page and press the **Annotate** button that shows under them, or **Enter**. A page now opens for reading, and **Annotate** and **Edit text** are tools at the top of it ([The review page](docs/how-it-works.md)).
- **The card visuals stay, as page components:** `CheckedFacts`, `PictureGroup`, `BeforeAfter`, `PlanStrip`, `RiskRadar`, `TradeoffChart`, `WordingChange` and `YourSteps`, and `Accordion(items, "closed")` for detail that starts folded. A page written for 0.44.0 draws the same ([Components and packs](docs/components-and-packs.md)).

### Changed

- A diagram too wide for its column shrinks to a legible size and scrolls sideways inside its own block, on a phone too, instead of being restacked.
- `Select` takes a default value, and a form's preselected answers in `Select`, `OptionCards` and `Chips` are still sent after the page restores saved answers.
- A section not written yet shows as plain loading lines on draft pages.
- `hub.db` is schema 28.

### Fixed

- Pressing a form's button again before **Send** replaces the answer already waiting, so the agent gets one decision, not one per press ([#254](https://github.com/MandalorianBatman/austere-axi/issues/254)).
- A menu opens with one press right after it closed, for example Pages' project filter after a pick.

## 0.44.0 (2026-12-22)

### Added

- **Hub chats.** New chat in the Chats view starts Claude Code (`claude -p`, stream-json) in a picked folder, in a new worktree, in place or read only, with subagents on or off and a model of your choice. What you write is a turn, thinking and tool calls stream live, and Stop ends a turn. Permission asks arrive as cards (Allow once, Allow in this chat, Deny) through `--permission-prompt-tool`, served by `austere-axi mcp`'s new `chat_permission` tool; nothing bypasses permissions. New subchat starts a linked chat in its own worktree that reports back to its parent as a card. An idle chat releases its process and resumes on the next words. Adds `austere-axi chat permit`, `POST /hub/api/chats`, `chats/<id>/send|stop|settings|subchat`, `GET chats/<id>/live`, `ChatSummary.hub` and the matching types in `austere-axi/hub-api`, `AUSTERE_AXI_CHAT_IDLE_MS`, and `hub.db` schema 27 ([Hub chats](docs/hub.md#hub-chats)).

## 0.43.0 (2026-12-22)

### Added

- **Record cards in the Chats view.** A chat's own record now makes a subtask card (a subagent's goal, state, last words and a link to its chat), a to-do card that ticks as the agent works, and a files-changed card with the diff, each where its tool call ran and at no token cost. They are not in the Inbox. `ChatTurn` in `austere-axi/hub-api` gains `records` (`RecordCard`: `SubtaskCard`, `TodoCard`, `FilesCard`) ([Chats](docs/hub.md#chats)).

### Fixed

- In the dark theme a card's body no longer flashes white before it draws, in the Inbox grid and when a card is opened.
- A card open in a chat shows its thread, as it does in the Inbox: what a step's run in the terminal exited with and printed, what changed between versions (a link there scrolls the chat to the part), and your earlier answers. A note there has **Done**, and **Send** once you have written on it ([Chats](docs/hub.md#chats)).
- A card's link in the Chats view marks only that card seen, and Back to it opens the card again, unless it has been answered since.
- `answer_read` on `HubCard` is false for a question asked again after its last answer was read.
- The page tabs of a chat's ticket name the panel they change to screen readers.

## 0.42.0 (2026-12-21)

### Changed

- **The top bar holds Chats and Inbox.** Search, the theme switch and Settings follow, and a menu holds Pages, Notes and Runs (on a phone, a Menu button in the tab bar). The Inbox is the Cards dashboard with a chip per chat to filter by, the review pages that need you in the cards' Waiting on you group, and a click on a card of a chat opens that chat at the card. The Inbox tab, the browser tab's title and the app badge count the cards that need you as well as the pages. Old `?view=cards`, `?view=chat` and Mothership links land on Inbox or Chats.
- **The Mothership view and the Tasks and Activity panels are gone,** with `GET` and `POST /hub/api/chat`. firstmate stays a source of cards. `HubCard` gains an optional `chat`, and `SidebarInbox` (`GET /hub/api/sidebar`) an optional `cards_need`, the number of cards that need the owner; `PulseResponse.chat`, `ChatResponse` and `ChatSendRequest` leave `austere-axi/hub-api`.

### Added

- **The Chats view** in the hub's top bar: the chat list with status dots and nested subagents, the chat read from its record with its cards inline and answerable, and the ticket with the chat's facts above its summary page in the review frame. `GET /hub/api/chats/<id>` gains `pages` and `cards`, and `HubCard` in `austere-axi/hub-api` gains `answer_read` ([Chats](docs/hub.md#chats)).
- **Chats.** The Claude Code plugin gains `SessionStart` and `UserPromptSubmit` hooks: each session with the plugin on is a chat the hub reads from Claude Code's own record, at no token cost, and the owner's card answers and page notes arrive with their next message. New owner reads `GET /hub/api/chats` and `/hub/api/chats/<id>`, the pulse gains `chats`, and `ChatTurn` in the `austere-axi/hub-api` types gains `thinking`, `detail` and the `note` speaker. The hooks need the `austere-axi` command ([Chats](docs/hub.md#chats)). `hub.db` schema 25 adds `chat_sessions` and `cards.session`, `session_at` and `answer_taken`.
- The Claude Code plugin gains a Stop hook (`austere-axi chat hook stop`): each chat (a `/clear` stays in it) keeps a summary page (Goal, Decided, Open, Next), and the agent is asked to patch it only after a turn that posted, patched or had answered a card, or changed the folder's git repository. A chat's first turn writes the page; after it, a turn that changed nothing ends as before, as does every turn with no server running ([Chat summary pages](docs/cli.md#chat-summary-pages)).

## 0.41.0 (2026-12-19)

### Changed

- firstmate's first mate is called the **Mothership** in austere-axi: the hub's tab and view (still at `/?view=chat`), a card's thread ("Waiting for the Mothership", "The Mothership took it"), the Tasks panel's presence line, Activity, the CLI's output and help, the MCP tools' descriptions and the guides. firstmate, its commands, `card firstmate`, `--firstmate` and the hub API's fields keep their names ([Cards](docs/cards.md#firstmate)). One output key does change: `card firstmate` prints `mothership:` where it printed `first_mate:`, so update anything that reads it.
- A section not written yet now shows as plain loading lines, with no box and no text, on draft pages as on cards.
- A card posted again shows its new body in the frames already on screen, in the grid and open, with no reload: a fold you opened stays open, a choice you picked stays picked, and what changed is outlined. A frame loads again only when the card's pictures or, for the open card on a phone, its density changed. `HubCard` gains `pictures`, a stamp of the picture names and sizes the frames follow, in the `austere-axi/hub-api` types ([Cards](docs/cards.md#the-dashboard)).
- Answers go straight to the crewmate. Your answer on a card a firstmate crewmate raised (a question, a plan, a working note, or words alone on a merge card) goes to that crewmate's steering inbox with `fm-send.sh <task> --resolve-key <key>`, which also closes the decision, instead of through the Mothership; the exception is an approved plan's parts, which still go to the Mothership in a note of their own because a crewmate cannot start tasks. Merge it, Hold off, stuck tasks, finished tasks and captain holds stay with the Mothership, and so does an answer `fm-send` refuses (the thread says why). The card says "Waiting for the crewmate", then "The crewmate took it" once its record is moved to `handled/`; the Mothership's next note opens with up to 8 thread lines from the last 6 hours. `hub.db` schema 23 adds `cards.decision_key` and `card_messages.recipient`, `record` and `fallback`; `HubCard.answers_next` can be `crewmate` and `CardMessage` gains `to` and `fallback`. Run `card firstmate <home> --brief` again: the brief tells a crewmate its answer arrives in its steering inbox and not to wait for it.
- A firstmate status line changes its card within half a second instead of up to 15 s: the server reads a home's ledger as soon as its size changes, and the Tasks panel's crewmate rows follow. The snapshot (once a minute) and the inbox read (every 15 s) keep their pace, and a snapshot no longer overrides a task whose line arrived while it was being taken. An open hub shows the change at its next read, a few seconds later ([Cards](docs/cards.md#firstmate)).

- Diagrams keep their shape on every screen. A diagram that runs across (`Architecture`, `Flowchart`, `StateMachine`, `Tree`, `OrgChart`, `ERDiagram` and `ClassDiagram` with direction `auto`) stays across, and lanes stay columns, on a phone too: one wider than its block shrinks to a legible size and scrolls sideways inside the block instead of being restacked top to bottom. Direction `down` still runs a diagram top to bottom, and **Expand** is unchanged ([Components and packs](docs/components-and-packs.md)).
- RiskRadar draws large, about 128 px, at the card's top right: seven dots coloured by level, each with its own note on hover and focus. It keeps its small mark where space is short (a card in the grid, a narrow screen).
- A GitHub card's body no longer lists the checks and review; they are in the new status line.
- A card, a note or a new page shows in the open hub in well under a second instead of up to 5 s: the server pushes its pulse to the hub over an event stream (`GET /hub/api/events`; `HubBoot` gains `events`). Hidden tabs and review pages ask every 5 s as before, and an open tab still does not keep an idle server up ([Hub](docs/hub.md#while-you-are-not-looking)). A new card shows once its body is drawn, in one step with no animation, instead of as an empty box that shrinks as the text lands.
- The local hub and your own review pages have a top bar in place of the left sidebar: the views as tabs (Cards, Mothership, Inbox with its count, Pages), search, the theme switch and Settings. Pinned pages are a group at the top of Pages → Open, and projects are Pages' filter. Gone with the sidebar: the list of each project's pages, folding it (Ctrl+B) and dragging a page onto a project (**Move to project…** in the ⋯ menu stays). austere cloud keeps its sidebar.
- Choice questions on a card (RadioGroup, CheckBoxGroup, Select, OptionCards, TradeoffChart) now arrive unpicked unless their rules argument is `{required: false}`; the author's default is tagged Recommended. An optional one keeps its default picked, tagged Default. Review pages are unchanged. A decision that is waiting has Decline, or its own `--no`, in place of Done, and its first button waits for the required answers. `card post` refuses a required question whose `value` is already picked ([Cards](docs/cards.md#questions)).

### Added

- A card can show before it is written, section by section, as a page does with `open --draft` and `patch`. `card post --draft` takes a body whose root names sections not written yet, and the new `card patch` merges them in; the MCP server gains `draft` on `card_post` and a `card_patch` tool. While anything is pending the card says Writing and takes no answer, and it lands as a new card when the last section arrives. `HubCard` gains `draft` in the `austere-axi/hub-api` types, and hub.db schema 24 adds `cards.draft`. Run `card firstmate <home> --brief` again to refresh the section the Mothership keeps ([Cards](docs/cards.md#drafts-a-card-that-fills-in)).
- A tradeoff question on a card can compare options on three or more qualities. `TradeoffChart` takes `more` (the names of a third quality and on, after `rules`); `TradeoffOption` takes `more` (its levels), `words` (a few words beside each level) and `current` (tags the option that is what the project does now, **As built**). Two qualities keep the 3x3 grid; three or more draw a small radar per option with its outer ring high, wrapping to one column on a narrow card. The words show in the chart and in "The tradeoff as a table". `check` warns when an option has more `words` than qualities. The `austere-cards` Decision example shows it. Run `card firstmate <home> --brief` again to refresh the section the Mothership keeps.
- Every version of a card that is posted again is kept, and the card says what changed. The thread gets a line such as "Version 2 · Changed the text and the choices" with a link to each changed statement (it outlines the statement, opens a closed fold around it and scrolls the card to it), and a card you had seen before it changed outlines the statements that differ from what you saw, by the comparison a review page's change outline uses. A firstmate status line or retitle is not a version. `hub.db` schema 22 adds `card_revisions`; `HubCard` gains `revisions` and `since_changed` ([Cards](docs/cards.md#questions)).
- A plan card's parts can say more: `PlanPart` takes `kind` (`answer` finds something out, ships nothing and has no careful tick), `onlyIf` (`question=value`, filed only on that answer), `waitsFor` and `goal`, and `PlanStrip` takes `steps` (what only the owner can do, with `YourStep` `after`) in the same time line. A plan that uses them also sends the worded parts as `<name>_plan`, which the Mothership files as tasks.
- The Cards view shows the Mothership and its crewmates. An **Activity** panel lists what happened in each firstmate home, one line each with the newest at the bottom: crewmates started, their reports, questions and failures, pull requests ready and merged, your answers and the replies. The **Tasks** panel gains the Mothership's presence, every live crewmate with its last report, and a summary on hover or focus: state, task, project, agent, pull request and checks, since when. Both read firstmate's ledger and snapshot; firstmate is not changed. `hub.db` schema 19 adds `fleet_tasks`; new reads `GET /hub/api/activity` and `GET /hub/api/crew`, and the pulse gains `fleet` ([Cards](docs/cards.md)).
- The Mothership is told to post its decisions as cards. `card firstmate <home> --brief` now also sends it one inbox note (`fm-inbox.sh note`) asking it to keep, as a captain preference, that it posts a held task's card (a TradeoffChart, a figure, WordingChange or screenshots) before it holds it; the note goes again only when its wording changes, and `--brief --off` asks it to drop the preference. `card firstmate` reports the crewmates' section and the note as current, outdated or missing, and the Mothership view says when its home's Mothership is not told. The crewmates' section gains `--picture` and Before and After pictures; run `--brief` again for them. `card post` on a hold says to hold the task, and a `--kind plan` card on a hold is answered and cleared like the hold it is ([Cards](docs/cards.md#telling-firstmate-to-post-cards)).
- Folded detail that starts closed, on cards and pages. `Accordion(items, "closed")` shows every item's title with its body shut; several open at once, they stay open across live updates and a card's reload, and find-in-page, a reveal and notes reach inside. An Accordion without `"closed"` is unchanged. The card skill and the firstmate brief ask for reasons, evidence, specs and paths to be folded; run `card firstmate <home> --brief` again to refresh the section ([Cards](docs/cards.md#the-focused-card)).
- **Run in Terminal** on a card's step with a command. In a browser on the server's own computer, the owner's terminal opens, shows the command and runs it only after a bare Return (anything else typed cancels). The exit status and last 200 lines go to the card's thread, and status 0 on every step answers **Done**. New owner route `POST /hub/api/cards/<id>/terminal`; `HubBoot` gains `terminal` and `CardMessage.who` gains `terminal`. Run `card firstmate <home> --brief` again to refresh the crewmates' section ([Cards](docs/cards.md#run-in-terminal), [Security](docs/security.md#run-in-terminal)).
- `YourStep`, a step of `YourSteps` with its command in a mono block with a Copy button, why only you can do it, where and when it counts as done. The `austere-cards` Stuck example now asks for a password, with the buttons Done, It failed and Not now.
- A status line under every card that names a pull request, whichever source posted it: checks passed, failed (naming them) or running, review needed or approved, the PR's link, and lines added and removed. austere-axi reads it with your `gh` login; `AUSTERE_AXI_NO_PR_STATUS=1` stops the reads. `HubCard` gains `pr`; `hub.db` schema 20 adds `card_prs` ([Cards](docs/cards.md#the-pull-requests-status-line)).
- Files on cards. `card post --file <path>` (repeatable, at most 8 files of 8 MB; MCP `card_post` takes `files`) keeps a copy of each file with the card, and the focused card lists its name and size with **Save** and, for a PDF, picture, video or text file, **View**. They are the owner's alone, stay on this machine and go when the body goes. `hub.db` schema 21 adds `card_files` and `card_file_data`; `HubCard` gains `files` ([Cards](docs/cards.md#files)).
- A "Something else" row on every card choice question; one line per question in an answer (`changed`, `as proposed`, `skipped`, `written in`); the focused card counts what is left to answer and steps through the questions; a reply carries the current picks; a re-posted card keeps them. `card post --no`; MCP `card_post` takes `no`. `Select` gains `defaultValue`, and `TradeoffChart` `rules`.
- A picture viewer for cards. A click or Enter on a picture in the focused card opens it over the window: it pages every picture of the card (`2 / 4 · After`), captions each with its alt, fits it or draws it 1:1, and closes on Esc. Two components lay pictures out: `PictureGroup` (the first large, thumbnails, `+N` past five) and `BeforeAfter` (one view side by side, `null` before for a New view). The `austere-cards` merge example has the headings Why, What changed, Before and After ([Cards](docs/cards.md#the-picture-viewer)).
- Screenshots on cards. `card post --picture <file>` (repeatable, at most 8 PNG, JPEG or WebP files of 8 MB; MCP `card_post` takes `pictures`) keeps the files with the card, and the body draws one by its file name, `Image("alt", "before.png")`. A body naming a picture it was not given is refused; an unnamed picture is a warning. They stay on this machine, load into the card's sandboxed frame through a per-card token address, and go when the body goes. `hub.db` schema 18 adds `card_pictures` ([Cards](docs/cards.md#pictures)).
- Card threads, through firstmate's own inbox. An answer to a firstmate card (other than one on a card its crewmate raised: see "Answers go straight to the crewmate") now goes in as `fm-inbox.sh note --request-id <id> --json -` with the words on stdin (exit 3, saved but not woken, still counts as sent and is announced on a later pass). Every 15 s austere reads `receipts` and `ready`: the focused card lists your answers, whether the Mothership took each, and the Mothership's replies (`fm-inbox.sh reply <note id> -`) and its crewmate's (`card reply --task`, MCP `card_reply`); a grid card shows the last reply's first line and the unread dot. A reply never moves a card or changes `updated_at`. The Mothership view shows taken on your turns and ready, away or offline. `hub.db` schema 16 adds `card_messages`; `HubCard` gains `thread`, `answers_next`, `unread_reply` and `mate` (`ready`, `away`, `offline` or `unknown`; firstmate cards only) ([Cards](docs/cards.md#the-thread)).

### Fixed

- A note on a part of a card's body (a step, a checked fact, a plan part, a risk) now comes back from `card answer` naming that part (`step 1`, `fact 2`, `part 3`, `Blast radius`), as the `austere-cards` skill says. It named only the statement around it, so the agent had to work the part out from the quoted words.
- A sent card shows what you sent. Its grid tile, and the card opened again in another browser, showed the body's form at its defaults (a choice unpicked, a text box empty) instead. The hub now keeps the body's form with the answer and draws both from it; a tile on screen takes it in place, without reloading. A form put back this way, or from a draft, no longer moves the keyboard into a "Something else" field; only picking that row does. `CardAnswer` gains `form`, in the `austere-axi/hub-api` types; `card answer` and firstmate still get the values and the question lines only ([Cards](docs/cards.md#answers)).
- RiskRadar's small mark opens its legend wholly on screen. On a narrow page the legend of a radar first in a row opened off the left edge, and on a phone the focused card cut it off below the card's end. It now moves right as far as it needs, and a card grows to hold it while it is open.
- A firstmate captain hold answered from the hub stayed in Sent after `fm-captain-hold.sh answer` closed its task, because no status line follows a captain call. The next snapshot now moves it on as it does a hold answered in firstmate's terminal: done when the task was closed, working when the hold was lifted. An answer that went in as an inbox note still waits in Sent for the Mothership ([Cards](docs/cards.md#firstmate)).
- A menu pressed open again while it was still fading out from closing (within about 150 ms) opened and shut in the same moment. It now opens, so a quick second change of Pages' project filter takes one press.
- On a phone, the Mothership view's box to write in covered the tab bar while you read further up the conversation, so the tabs were hidden and hard to tap. It now stays above the tab bar.
- A card whose task name is a sentence no longer runs past its card on the Cards view. A name that does not fit ends in an ellipsis and gives way before the project, down to the width of eight characters, and a name of up to eight characters is never cut; the kind, the unread dot and the time stay inside the card. The focused card's header does the same and shows the whole name on hover.
- Windows: a `gh.exe` in a project's folder is no longer started in place of the GitHub CLI. The GitHub card source read a repository's pull requests (`card github`) and merged one (a GitHub merge card's **Merge**) with a bare `gh`, which Windows looks for in the server's folder first, so that copy ran with your GitHub login. It now starts `gh` by its full path from the folders `PATH` names by a full path, as the pull request status line does; with no `gh` there, the source reports `gh is not on PATH` and starts nothing. See [Security](docs/security.md#owner), "Starting programs on Windows".
- A firstmate card for a task with no `task.dispatched` line in the ledger (one dispatched before the ledger was on) took the project's full folder path from the snapshot as its project, so the Cards view's filter showed the path as a second chip and the project's own chip left the card out. It now takes the folder's name, as the dispatch line and the Tasks panel do, and the next snapshot renames a card already filed under the path without making it new ([Cards](docs/cards.md#firstmate)).
- A picture in a framed page sized to its content (a card) was drawn small, because its height limit was a share of the frame's own height. It now takes the column's width, up to 560 px tall.

## 0.40.0 (2026-12-15)

A card dashboard for the work your agents do. Each thing an agent needs from you, or wants you to know, is a card: attention (red), a decision (blue), a plan (violet), a merge (green) or a note (grey). The hub opens on the cards, grouped by what they wait for: Stopped on you, Holding up work, Waiting on you, New since you looked, Sent and Quiet. You answer a card in place, with a button, a form, a reply or notes on its parts, and the answer goes back to the agent or tool that asked. Cards come from agents (`card post`), from [firstmate](https://github.com/kunchenguid/firstmate) homes, from [no-mistakes](https://github.com/kunchenguid/no-mistakes) runs and from GitHub pull requests ([Cards](docs/cards.md)). firstmate and no-mistakes are Kun Chen's (MIT): austere-axi reads their own files and runs their own commands, and changes neither. The design of RiskRadar, TradeoffChart and PlanStrip comes from Kun Chen's Infinitary (MIT).

### Added

- Cards: a card store in the hub, and the `card` command. `card post` adds one (its kind worked out from `--kind` and its buttons; with `--task`, a later post replaces it), `card list` prints them by group, most urgent first, and `card seen`, `card done` and `card answer` do what they say. `card firstmate <home>` reads a firstmate home's fleet ledger and snapshot: each task is one card, with its decisions, stuck and failed tasks, PRs ready to merge and done work, the tasks other tasks wait on, and the backlog's priority. The server reads every home added every 15 s, and the hub reads cards from `GET /hub/api/cards` ([Cards](docs/cards.md)).
- Card density for a page shown in a small frame: a host adds `austere-density=card` to the frame URL's fragment and the page fills the frame with a thin margin instead of the centred reading column ([Hosting pages](docs/hosting.md#a-page-inside-a-card)).
- The hub's **Cards** view, now where the hub opens: every card as a grid, the ones that need you in colour by kind and the rest dimmed, under the six groups (or sorted by project, type, or your own order, kept in the browser), with project and kind filters, search, and a Tasks panel. Each card's body is drawn by the runtime; opening a card marks it seen, and Done puts it away. New cards never move the card you are looking at ([Cards](docs/cards.md#the-dashboard)).
- A card's body as a page of its own, `GET /hub/card/<id>` (the owner's only, sandboxed like an artifact), for the hub's card grid. In card density a framed page posts its height to the host (`size`), so the host can fit the frame to it ([Hosting pages](docs/hosting.md#a-page-inside-a-card)). A card whose text only repeats its title shows it once.
- The focused card: an open card shows full size over the grid with its kind, task and project, a pager through the cards in the grid's order ("4 / 8", and how many are new), forms answered in place with a counter ("1 of 3 picked · 2 defaults"), notes by selecting text or the Annotate tool, a reply field and the card's buttons. Keys: J/K or arrows between cards, Ctrl/Cmd+1-4 or Alt/Option+1-4 press the buttons, Ctrl/Cmd+Enter sends, R replies, Ctrl/Cmd+I annotates, Esc goes back to the grid. Answers are drafts in the browser until sent, one now or all ready ones together ([Cards](docs/cards.md#the-focused-card)).
- The hub's **First mate** view: the conversation with firstmate's first mate as one live page, read from its Claude Code session file. Turns by day, the first mate's in markdown with its tool calls folded into one line, the cards it raised as links that open the focused card, a "working" line, and a box where Enter sends your words through firstmate's own inbox (`fm-inbox.sh note`). Select words or use Annotate to quote a turn in your reply; new turns show as "N new" while you read further up ([Cards](docs/cards.md)).
- Workers write their own cards. A firstmate crewmate's `card post --task <its task id>` (its home from `FM_HOME`, which firstmate gives it, or `--firstmate <home>`) becomes that task's card instead of a second one: the crewmate's body and buttons replace the plain default, and firstmate's status lines keep the card's kind and state. `card firstmate <home> --brief` writes a short marked section into the home's `config/brief-include.md`, which firstmate adds to every crewmate brief, telling crewmates when and how to post (`--brief --off` takes it out). The `austere-cards` skill shows how to write a card body, one example per kind. MCP: `card_post` and `card_answer`. A card body is at most 64 KB, and its check warnings are printed with the posted card ([Cards](docs/cards.md#cards-from-workers)).
- Cards from no-mistakes and GitHub. `card no-mistakes` reads the runs no-mistakes records (its `state.sqlite`, read-only): a failed run, or a gate nobody has answered for 10 minutes, is an attention card with its steps as CheckedFacts; a run whose PR passed its checks is a merge card. `card github <owner/repo>...` reads those repositories' PRs with your `gh` login every 3 minutes: a PR asking for your review is a decision; yours or a bot's is a merge card when green and mergeable (its Merge button runs `gh pr merge` with the repository's method at the commit the card showed), attention when checks fail or it conflicts; a merged PR is a note. The cards on one PR, firstmate's included, show as one ([Cards](docs/cards.md#one-card-per-pull-request)).
- `#austere-fit` in a framed page's fragment: it posts its height at normal density too ([Hosting pages](docs/hosting.md#a-page-inside-a-card)).
- Answers to cards: `POST /hub/api/cards/answers` sends one or several (the button pressed, form values, a reply, notes), and the card moves to Sent. An agent reads the answer to a card it posted with `austere-axi card answer <id>` (`--wait 30m` waits for it); posting the card again clears it. A firstmate card's answer goes back through firstmate's own commands: `fm-captain-hold.sh answer` for a captain hold, `fm-inbox.sh note` for anything else. firstmate's merge and stuck-task cards get buttons of their own ([Cards](docs/cards.md#answers)).
- Card components (RiskRadar, TradeoffChart and PlanStrip after Kun Chen's Infinitary), in the extended tier (`components show <name>`): `RiskRadar` (seven risk dimensions rated low, medium or high, a small radar with a labelled legend on hover or focus), `TradeoffChart` (a form field: one question's options on a 3x3 grid of two qualities, with a Default chip, "Something else" and the tradeoff as a table), `PlanStrip` (when each part of a plan starts, with an optional careful review per part, sent as a form value), `YourSteps` (steps only the owner can do), `WordingChange` (old and new wording, the changed words marked) and `CheckedFacts` (ticked facts, how they were checked and what was not done). `check` warns about a risk line it cannot read, two options in one cell, a default that is not an option, and a part that waits for a later one.

### Changed

- `TradeoffChart` in a space narrower than 300 px (a card in the Cards grid) shows its options as a list, each with its two levels ("Privacy high · Easy to set up medium"), instead of squeezing words into the 3x3 grid; wider, the grid is as before.
- Annotating no longer is a standing mode. A page opens for reading (tabs, forms and links work); selecting text shows a small **Annotate** button under it (click it or press Enter), and an **Annotate** tool at the top of the page (an arrow, in the top bar beside **Edit text**) turns on click-a-part pointing until you press it again or **Esc**. The floating mode bar at the foot of the page is gone, and the page no longer remembers Annotate or Edit between visits. Parts with notes keep their dotted outline in every mode. Notes reach the agent by statement name as before.

## 0.39.0 (2026-12-14)

### Changed

- One theme drives every surface: `src/theme/tweakcn.css` is a [tweakcn](https://tweakcn.com) export (light on `:root`, dark under `.dark`), and `src/theme/derived.css` builds everything tweakcn has no name for (surfaces, status colours, the type scale, motion, shadows) from it. The hub, the review page, the artifact runtime, the server's own pages, the bundled packs and the website read their colours, fonts, radius and shadows from there, so pasting a new tweakcn export over `tweakcn.css` and running `npm run build` rethemes all of them. The build checks the files and names a missing tweakcn variable, a cycle or a derived value that redefines a tweakcn name. The first family of `--font-sans` and `--font-mono` is inlined from an installed Fontsource package, so the server still fetches nothing from the network. The hub, review page and artifact page look different from earlier versions as a result (new default colours, fonts and radius). Chrome, runtime and pack CSS hold no literal colours any more, only theme variables. `chrome/tokens.css` is gone.

## 0.38.1 (2026-12-13)

### Fixed

- Hosted pages: Send no longer refuses a normal batch of notes with "Too long to send: N bytes, the limit is 4096". The 4 KB limit covered every note of a Send together, with each one's excerpt and target, so about a dozen notes on a long page were too many. The chrome now sends a Send as several notes when it is long, each within the limit and under its own key, so one refused puts back only its own notes and none is sent twice. The limit is 32 KiB (`LIMITS.noteItemsBytes` in `austere-axi/sync`), from sync v6 (`SYNC_VERSION` 6, `NOTE_ITEMS_SYNC_VERSION`); the chrome packs a Send to 4 KB for a service below v6 (`noteItemsLimit(v)`), so either side can update first. Every note goes whole; only a note too long on its own stays in the queue, named in the composer ("Note 3 (…) is too long to send"), and the others go. A page published by an earlier version keeps its own review page for invited reviewers: republish it to give them this.

## 0.38.0 (2026-12-13)

### Added

- For a service that hosts pages ([Hosting pages](docs/hosting.md)): `austere-axi/text-roles` says how each component's arguments read as plain text (prose, a heading, a label, Markdown, code, chart data, nested components, `Drawing`'s SVG as markup that is never text), for every core component and the bundled packs. A host shows a page's text without running it and without its own list of components. `austere-axi/host-assets` lists the files a host may send to browsers at `/rt/<version>/`: the runtime, every chrome file and each bundled pack, with the path it is served at and its content type. The build writes it from the files it wrote; the same list is `dist/host-assets.json`.

### Changed

- A new mark: a crowned "a", and an austere-axi wordmark with the crown on its first letter. Every page the server sends has a favicon now: the hub, a review page, the sign-in pages and the file-missing page. Before, a tab showed the browser's blank icon. The hub's sidebar, a reviewer's page bar, the sign-in pages, the installable hub's app icons, the website and the social preview show the new mark. The tile follows the theme: a light tile on the dark theme, an ink tile on the light one. The favicon changes with the browser's dark mode. The sign-in pages carry the icon inside the page, so they still load nothing.

## 0.37.0 (2026-12-12)

### Added

- Draft pages: `open --draft` opens a long page from its root alone (`root = Stack([intro, risks, rollout])`), and the agent patches the sections in one at a time, top down, while the reviewer watches the page fill in. A name not written yet is pending, not an error: `open --draft` and every `patch` print `pending:` (the names in the order to write them) and a `next:` naming the first, and check says `ok so far`. `check` is unchanged. The MCP `open` tool takes `draft`. See [CLI](docs/cli.md#review-rules), "Draft pages". A name referenced twice and never defined is now reported once, not twice.
- `Drawing(svg, caption?)`: a freeform picture in SVG markup, for what no diagram type draws (a storyboard of screens, a wireframe, an illustration). It is drawn from an allowlist of shapes, groups, paths and text as page elements, never as markup: script, style, images, links, gradients, animation and literal colours are dropped, and `check` says what was. Colour comes from theme classes (`c-gray` … `c-pink`, `t`, `th`, `ts`, `box`, `frame`, `arr`, `leader`), so dark and light both work; an element with an `id` is a click target that reaches the agent as that id. Extended tier, under a new Freeform family in `components list Diagrams`; spec grows by its name (about 2 tokens).
- Packs: `DiagramFrame` takes `expand: "when-cut"`, which shows the Expand button only while the diagram is wider than its box. `Drawing` uses it, so several drawings in one Card show no row of buttons on a laptop.
- Packs: an element with `data-austere-for="<id>"` stands in for the part with that DOM id: a click, hover or note on it is one on the part. Use it for a wider transparent target round a thin line, as `Drawing` does.

### Fixed

- Hub: a read of the lists that fails after one that worked has all its tries again. The tries started afresh only at an answer of the pulse with nothing new, so a read that failed right after another change could find them used up, and the lists, the count and notifications stayed as they were until the next change or until you came back to the tab.
- Hub: Settings is read again when the server restarts. It does not follow the pulse, so after `austere-axi server restart` its version, the "Restart it to update" line and the service's line stayed as they were until you left Settings or came back to the tab. The pulse's answer names the server's run (`run`), which moves only on a restart, and so does the hub's document: a restart just before an open tab's first ask counts too.
- Windows: a program in a project's folder is no longer started in place of a system one. Windows looks for a program named without a path in the working directory before `PATH`, and the CLI runs in project folders (the server it starts keeps that folder), so a `tailscale.exe`, `taskkill.exe`, `tasklist.exe`, `powershell.exe`, `schtasks.exe` or `ps.exe` in a repository you opened was started as you (and a `cmd.exe`, when `ComSpec` was not set): by the server when it looked for Tailscale or ended a run, and by CLI commands that ask Task Scheduler (`server install|status|restart`, the first command after an update, any command that starts the installed service). The CLI and the server now name every program they start by its full path: Windows' own from `%SystemRoot%\System32`, `tailscale` and agent binaries from the folders `PATH` names by a full path; `ps` is not run on Windows. The questions the server asks an agent binary (`--version`, `omp models`) no longer let an npm `.cmd` shim take `node` from that folder either. An agent run still works in the project's folder, where what it starts is its own to look up. An environment that sets `NoDefaultCurrentDirectoryInExePath` was not affected; Windows does not set it. See [Security](docs/security.md#owner), "Starting programs on Windows".

### Changed

- Windows: a relative `PATH` entry (`.`, `node_modules\.bin`) is skipped when the server looks for `tailscale` or an agent binary (`omp`, `claude`, `codex`, a trigger's command). A path written in the command itself (`.\tools\run.cmd`) still works. macOS and Linux are unchanged.

## 0.36.0 (2026-12-10)

### Added

- Hub: your account's pages on austere cloud are listed on this machine, beside the local pages. With cloud features on and this machine signed in, the sidebar ends with an **On austere cloud** section (5 rows, then "Show N more") and Pages (Open and Everything, every project) with a group of the same name: the account's pages that are not pages of this hub, each with its expiry, opening on the service in a new tab. A page published from a file the hub knows is listed once, as the local page. The local server asks the service (`GET /hub/api/cloud/pages`, the owner's only) with the account's token, which never reaches the browser; it waits 4 s at most, keeps an answer for 30 s, and the hub's own lists do not wait for it. Cloud off, signed out or no such page: nothing is drawn. The service not answering: one line, "Could not reach austere cloud.". Not listed: pages other accounts shared with yours, and any count of unread or unanswered notes (the service keeps none). See [Hub](docs/hub.md#pages-on-austere-cloud).
- The local hub keeps itself current and says when a page needs you, without the tab being looked at ([Hub](docs/hub.md#while-you-are-not-looking)):
  - Its lists follow changes within a few seconds, with no reload. An open tab asks `GET /hub/api/pulse` every 5 s (`AUSTERE_AXI_PULSE_MS`) and reads its lists again when `hub.db` was written, by the server or by another process. Asking is not use: a tab left open does not keep an idle server up.
  - The tab's title starts with the number of pages that need you: `(2) Inbox · austere-axi hub`.
  - **Settings → Notifications → Notify me when a page needs me**, off by default: a notification when a page starts to need you. The browser asks for its permission from that switch only. None on the first load, for a change you made yourself, or for the page you are looking at; a click opens the page.
  - The hub installs as an app from Chrome or Edge (Install austere-axi hub): a window of its own, with the count on its icon. The window cannot start a stopped server, so install the service too (`austere-axi server install`).
- A `Table` sorts and filters on the page; the agent writes nothing new. The arrows beside a column heading sort by it (ascending, descending, then the written order; in Pointer a click anywhere on the heading). Figures sort as numbers (`$1,200`, `-3.5%`, `40 ms`, `1.2k`), other cells as text with digits by value, and a cell with no figure stays last. The stock pages of 10 are gone: a table keeps every row, and one over 30 rows scrolls them in its own frame (about two thirds of the window tall, named and reachable by keyboard) with a filter box above (rows that hold every word). The heading row stays in view, at the top of the frame or of the page. Built on TanStack Table, which the runtime already carried (+13 KB).
- Packs: `data-austere-control` marks a component's own button (not the author's text); Edit never takes it for text, and the text beside it stays editable.

### Fixed

- Windows: a link is no longer opened through `cmd`. A link holding `&`, `|`, `>` or `%VAR%` opened cut at that character, and the rest ran as a command. `cloud login` opens the sign-in link the service answers with, so that answer could run a command on a Windows machine; links the CLI builds itself (`open`, `hub open`) hold none of these. The link now goes to the system's link handler whole, as one argument.
- On every platform the CLI starts a browser only for `http(s)` links. Anything else (a `file:` link, a path, another app's scheme) is not opened; the link is still printed. See [Security](docs/security.md#owner), "Opening a link".
- The number beside Inbox counts every page that needs you. A page with no project was listed under Needs you but left out of the count.
- A note or edit on a table row past the tenth named the row's place on its page of 10 (`rowIndex: 1` for the eleventh row), not its place in the table. Each row now carries its place as written (`data-austere-row`).
- A text edit shown in place on a table row is no longer lost when the row leaves the page and comes back (a page away and back lost it; now a filter), and a note on a row that is not shown is no longer outlined on another row with the same first cell.

### Changed

- Settings: the links at the top read People and Review (the cards keep their titles), so all eight fit one row.


## 0.35.0 (2026-12-09)

### Added

- Cloud hub: pages open inside the hub's app, as on your machine. Where the service says so (`HubBoot.pageApp`, docs/sync-protocol.md), opening a page from the hub, the sidebar or Go to page, moving between pages and going back swap only the page: no reload, the sidebar stays, and the page on screen stays until the next one has drawn. The page's boot and its frame token are asked for together, the boot already while the pointer rests on the link. A page published by a newer austere-axi, or one the account can no longer open, loads as its own document. The cloud hub's sidebar lists the pages shared with you under Shared with you, as a page's own sidebar does.
  - A hosted page keeps its socket, row cursor, invite, publish time and waiting notes to itself. A page left says bye, closes its socket, sends nothing more, and keeps its unsent notes for its next visit; none goes out on another page's socket.

### Fixed

- Notes between agent sessions (`note`): a session with an unread note of its own on a page is woken, and its poll is answered, with the notes before that note, as its `feedback` already read them; only that note and the notes after it wait for another session. Two sessions that noted one page for each other each waited for the other, and the owner's note on that page waited with them.
- A session that came from a note's sender (a run's fork or continuation you resume yourself) is not handed that note either, as a run that resumes it is not.
- Inside a trigger run, the `session:` line says the session takes no role, instead of saying the server records it.
- A reply without a cursor from a known session no longer acknowledges or closes a note last handed to another session (its poll, its wake or its `feedback`): that session answers it. Before, it closed every note up to the last one any session was handed, so the owner's note could be marked answered with no agent having read it. A reply that names no session works as before.
- Runs from hosted notes (the `page` profile): on Windows the page guard refuses a page that starts with `/` or `\` but no drive (Git Bash hands such a path to node under its own folder, `C:/Program Files/Git/...`, not the file the guard checked); a drive (`C:/...`) or `//server/share` path still passes. After `<<` (no dash) a tab-indented `EOF` no longer ends the here-document for the guard, as it does not for bash. Its refusal names these rules, and [Attach](docs/attach.md#runs-from-hosted-notes) lists them.
- In a run, `feedback`'s next step names the page as the run's prompt does (forward slashes on Windows, single quotes around anything a shell reads), so the page guard no longer refuses the CLI's own hint when the run typed a backslash path or the path holds `$`.
- In a run, `check --fix` of another page is refused, as `patch` and `restore` of another page are.
- The server reads which session a run resumed from the run's record, not from memory, so a run that a server restart could not confirm ended is still not handed that session's own notes (nor those of the sessions it came from). Such a run's commands are treated as an isolated run's: they name no session.
- [Security](docs/security.md#hosted-notes-and-agent-runs) says the device channel also sends this machine's name (the host name by default) and the CLI's version.

## 0.34.1 (2026-12-08)

### Fixed

- Cloud hub: a public page's People dialog shows its link whole, on one line beside Copy, at desktop width. The service's link was two characters too long for the 480px dialog: its last two sat alone on a second line, in a box taller than Copy. The People dialog is now 520px wide (the hub's other dialogs stay 480px). Where the link still wraps (a phone, a longer host), Copy grows to the link's height.

## 0.34.0 (2026-12-07)

### Added

- MCP: publish over MCP. `publish` (with `invite`, `expires`, `unlisted`, `public`, `by`, `auto`, `no_presence` and `new`), `publish_invites`, `publish_revoke`, `publish_login`, `publish_list` and `publish_rm` run `austere-axi publish` and its subcommands, with the same rules: only when the user asks to share a page, `public` without `invite`, `expires`, `unlisted` or `auto`. Like `publish` in `--help`, they are listed only while cloud features are on and the machine is signed in. `cloud on` and `cloud login` stay at a terminal; reconnect the MCP server after them.
- MCP: `poll` takes `after` (`--after`) and `history` takes `limit` (`--limit`).

### Fixed

- MCP: `sessions_list`, `run_list` and `attach_status` with neither `file` nor `project` use the project of the server's working folder, as the commands do. They refused the call.
- MCP: an integer argument below its minimum (`limit: 0`) is refused by the tool, before the command runs.
- Hub sign-in: the owner cookie is named per server (`austere_owner_<tag>`, the tag derived from the owner key). Browsers keep `127.0.0.1` cookies by host, not port, so the installed server and a checkout's dev server overwrote one shared cookie and signed each other out. Opening a page as the owner now renews the cookie's 30 days. The local-network listener clears every owner cookie, the old name included; you sign in once more after updating.
- Annotations: note outlines are dashed, not dotted, as is the edit hover box, and the hover box is a faint wash instead of the soft fill, so it no longer flashes. Outlines of neighbouring parts, including parts a stack's 8px gap apart, keep 2px clear instead of meeting; the green changes marks use the same spacing. The pop stays inside the window and scrolls when taller; on touch screens the selection and callout buttons reach 44px.

## 0.33.2 (2026-12-05)

### Fixed

- Settings › Appearance and the sidebar's theme switch: the theme picked last is the one kept. Picked again while a slow save was on its way (a phone over Tailscale), clicked twice in quick succession, or switched in the sidebar just after a pick in Settings, the screen could show one theme while the server kept another, and the next load opened in that one. Saves now go one at a time, the last with the theme on screen.
- Hosted public page: the author's name ("by …") stays in the bar. A title too long for the bar pushed it out: on a phone almost every title did, and on a wide screen any title longer than the bar. On a phone the name now sits under the title, each line cut on its own. Wider, it keeps its own width, up to 8em, beside the title. This comes with the chrome, which austere cloud loads, so the page need not be published again.
- Hosted page: the header of a public page said "Shared page" (the owner's "Your shared page"). It says "Public page" ("Your public page"), and its tooltip says anyone can find and read the page and who sees a note first. It follows the page in an open tab as it becomes public or stops being public, at `/p/<id>` too. Like the byline, this comes with the chrome austere cloud loads.
- `Flowchart`, `StateMachine`, `ERDiagram`, `ClassDiagram` and `Architecture` without groups draw boxes side by side in the order they are written. Boxes that tie (several leading into one box, or out of it) came out in reverse: right to left going down, bottom to top going across. A diagram that comes out mostly reversed is now drawn mirrored, with the same crossings. `Tree`, `OrgChart` and an `Architecture` with groups do not change. A hosted page keeps the runtime of the CLI that published it, so it shows this once it is published again.
- `ClassDiagram`: a multiplicity ("1", "0..*") is no longer hidden under its link's label. It sat a fixed distance along the line from its end, where a label often starts. When that spot meets a label, a box, another multiplicity or the edge of the diagram, it now moves nearer the end or further out, clear of the line and the mark. A hosted page keeps the runtime of the CLI that published it, so it shows this once it is published again.
- `HorizontalBarChart` and `ScatterChart` show their axis titles as the other charts do: the x title centred under the axis and above the legend, the y title above the plot at its left. They were in the legend, after "X-Axis:" and "Y-Axis:". A hosted page keeps the runtime of the CLI that published it, so it shows this once it is published again.

## 0.33.1 (2026-12-05)

### Changed

- The cloud hub's Pages, Search and Shared with you list pages the way the hub's Pages view does: one 36px row per page under a column header, with no boxed table, no project heading rows and no URL line under the title. Pages and Search show Page · Project · People · Notes · Expires. People is a small button with the count that opens the People dialog. Notes is a count, or – for none. Expires is short and counts your calendar days ("in 26 days", "tomorrow", "today"), amber from 3 days out; its date is at the foot of the row's ⋯ menu. Shared with you shows Page · Owner · Expires. A page with no title is named by its file, as in the sidebar. Each row has the hub's ⋯ (Open, Copy link, and People… on your own pages) in place of its expiry on hover, and the Pages header has the hub's project picker; narrowed to a project, its summary names it ("3 pages in shop"). Search's header counts the pages that match, and the People dialog's column names are no longer in capitals. A public page's People reads Public: its dialog shows the `/read/<id>` link with Copy, above the accounts that can open the page once it is invite-only, and its ⋯ has Copy public link (that link) in place of Copy link. 0.33.0's Public badge and the link under the title go with the line they were on. A page that does not expire says "never" where the expiry goes, in Shared with you too, and "Does not expire" at the foot of its ⋯. Where the list is too narrow for a row on one line (a phone, or beside the sidebar in a small window), each row takes two, the title then its cells, instead of stacking each page into a card; the ⋯ keeps clear of the title there. Below 640px the whole row opens its page, and its project, People and ⋯ are 44px to touch.
- The cloud hub's sidebar, and a signed-in viewer's on a hosted page, draws projects as the hub does: a page count on each project, a status icon on each page and a time on each of your own, the first 5 pages then "Show N more", and "All projects" under the list. A project, "Show N more" and "All projects" open the cloud hub's Pages, from its Shared and Search views and from a hosted page too (its breadcrumb's project as well), as does a row's project in Search.

### Fixed

- Hub: between 481 and 767px wide, the Pages view's column header sat 28px right of its columns.
- Cloud hub: on a phone, the Shared tab showed the Pages icon; it shows the person the sidebar's Shared link has.
- Cloud hub, and a hosted page's sidebar: a page whose title is only spaces showed a blank row; it shows the file name, or "Untitled page".
- Settings: the last choice of "A new reviewer's notes" is the one saved and shown. Changed back soon after a save, or changed just before moving to another view, it could be lost: "Hold notes for me" chosen last, and new reviewers' notes still went straight to the agent.
- Review page: a menu opened just as another one was closing (⋯ right after a choice in the panel's Move menu) stays open. The closing menu took the focus back, which closed the new one.
- Settings: a switch turned back quickly (on, then off) stays where the owner put it. The read after the first save could land during the second one and show the old state until that save was done.

## 0.33.0 (2026-12-05)

### Added

- Public pages: `publish <file> --public` makes a hosted page anyone can find in search and read at its `/read/<id>` link, without an account. It does not expire; `--by <name>` puts a name on it (none by default), and the top of the page is its link preview when Chrome is installed. People sign in to write notes; the notes wait for the owner, and other readers see only the released ones. `--public` does not go with `--invite`. The next `publish` without `--public` takes it back, and says so. See [Public pages](docs/hosted-pages.md#public-pages).
- The Publish form has a third choice, **Public**, and the Share section shows a public page as Public, with its link (`public`, `byline` and `public_error` in `austere-axi/hub-api`).
- The hosted review page reads `hosted.public` and `hosted.byline` from the boot object: it shows the name, says which name a note carries and that the author sees it first, and keeps the service's `<article id="page-text">` in the document for search engines.
- The hosted review page is read-only for a reader the service lets in without writing (`canWrite: false` in the asset-token answer): the page and the released notes, with "Sign in to write a note" in place of the note box. A note refused because the sign-in ended is kept, with a link to sign in again.
- `austere-axi/sync` is at `SYNC_VERSION` 5: `addReply` and the `reply` row have an optional `answers`, the hosted notes an agent's reply answers. By it the service gives readers of a public page the replies to notes they can see, and keeps the replies to your own notes from them.
- The `publish` mutation and the `page` row of `austere-axi/sync` have an optional `public`. The hosted review page takes from the row whether the page is public, so what it says about who sees a note is right at `/p/<id>` too, and in a tab that was open when the page changed.
- `publish --public` and the Publish form name the version they make public (`html`). If a newer one was published meanwhile, they say so and make nothing public.
- The cloud hub marks public pages and shows their `/read/<id>` link, with a button that copies it (`public` in `CloudPageFacts`, `austere-axi/hub-api`).

### Fixed

- `check --render` exits when the system refuses to start Chrome. It reported that, but then never ended.
- The project names in the cloud hub's page list line up with the pages. They sat against the table's edge.
- A hosted page that was taken down says so in the tabs that have it open. They said that an invite was required.
- A chart with many points shows the first label of its x-axis in full ("17:50", not "17…").

## 0.32.0 (2026-12-04)

### Changed

- The owner's review pages are part of the hub's app: `/s/<id>` serves the owner the hub's document opened at that page, and moving between pages, or between a page and the hub, swaps only the page. No reload: the sidebar stays as it was (its lists, folds and scroll), the old page stays on screen until the new page's frame has drawn, then the two crossfade (in browsers with view transitions; elsewhere the swap is immediate). A pointer resting on a page's link draws that page's frame out of sight, and a click shows that same frame (in browsers with `moveBefore`: Chrome 133+, Firefox 144+). Only a page with no scripts or declared packs of its own is drawn before it is opened. A reviewer's `/s/<id>` and hosted pages are unchanged. New owner-only `GET /s/<id>/boot` (`?preload=1` changes nothing).
- On a review page, the sidebar's messages (a row's Archive and Undo, the theme switch) are the hub's toasts; the page's own ⋯ menu and panel still speak in the page's banner.
- The sidebar is 240px wide on review pages too.

### Fixed

- No white flash in dark theme while a page's frame loads: a frame whose page has not named its colour scheme yet is transparent over the page, not an opaque white canvas.
- The Agent pill's read (`GET /s/<id>/attach`) no longer blocks the server for 100–300 ms looking for each harness on PATH (one stat per directory now), which held up the frame's runtime on every page opened.
- The Publish form offers "Send their notes straight to the agent" only once it knows attach is off for the page.
- Playground: a note on a part clicked just after an edit shows its statement's line at once. Until the check ran (up to 120 ms), it could show none.

## 0.31.0 (2026-12-02)

### Added

- Claude Code and Codex as harnesses: a Claude Code session registers itself (`CLAUDE_CODE_SESSION_ID`); attach runs `claude -p --output-format stream-json` (same: `--resume`, fork: `--fork-session`, new: `--session-id`; `maxCost` is `--max-budget-usd`) and `codex exec --json` (same: `exec resume`; no fork). Grants: `adapter set claude --extra-args "--allowedTools Bash(austere-axi:*)"`, `adapter set codex --extra-args "-c sandbox_mode=danger-full-access"`. A Claude Code resume runs in the session's own folder, and a `same` run forks a Claude Code session that may still be open (always on Windows, which cannot tell) instead of resuming it under a second writer, waiting, or failing `session_unknown`; the fork is recorded as the session's continuation, so with session `author` the next run continues from it (forking it in turn while it cannot tell that it has exited; a session chosen by id stays the target, forked again only while it may be open), and `attach status` says a run may fork.
- OpenCode adapter (`opencode run --format json`, same `--session`, fork `--fork`; grant `--auto`).
- Runs from hosted notes (`attach on --remote page|full`, the popover's **Runs from hosted notes**; hub.db schema 11 adds `attach_settings.remote`): choose what a run that notes from the hosted page started may do. See Changed for the new default.
- Device channel (`austere-axi/sync` v4, `DEVICE_SYNC_VERSION`): one socket per machine to the account (`/api/devices/sync`, `austere-device.1`); the service rings a `doorbell` when a page's notes change and the machine pulls it. A note sent from a phone now reaches an attached page with its review page closed. Without the channel (an older service), an attached page keeps its own socket open. New `agents` frame: the owner's hosted page names the machines that take its notes and whether one is online.
- `austere-axi note <file> "text"`: an agent session sends a note on a page as the owner would (it wakes the page's session or starts its attached run), signed `Agent (<harness> <short id>)`; the sender's session is kept in hub.db (schema 12 adds `notes.sender`), never shown, and the sender is never handed its own note (not woken, not given it by its own poll, not resumed for it). Reviewer and hosted-invite names starting with `Agent (` are reserved; a hosted note signed like one is shown quoted. Words and `--note-file` together are refused.
- `server install` on Windows: a per-user Task Scheduler task (at logon, no window, no administrator) runs the server through a small launcher in `%LOCALAPPDATA%\austere-axi` that restarts it after a crash. `server status|restart|uninstall` manage it; a hand-made `austere-axi` task is replaced only with `--adopt`. Settings says Task Scheduler starts it at sign-in and its launcher starts it again when it stops.

### Changed

- Runs started by notes from the hosted page get the `page` profile by default: only austere-axi's own commands on that page (Claude Code: Bash only, no MCP servers, a PreToolUse hook that admits one plain `austere-axi feedback|patch|reply` on the page and refuses comments, globs, `~` and anything else the shell would expand, and `--max-budget-usd 2` unless `maxCost` is set; Claude Code 2.1.295 or later, whose hooks can block on failure). Other harnesses (omp, Copilot CLI, Codex, OpenCode, command adapters) cannot be held to that, so such runs now fail with the new reason `profile` until the page or project is set to `--remote full`; `attach status` and the popover warn about it for a published page.
- A dispatched run reads and answers only the notes it was started for (`feedback`/`reply` send `AUSTERE_AXI_RUN_ID`; the server caps them at the run's range): a note that arrives during the run waits for the next run. A run does not poll (refused), works on its own page only (`feedback`, `reply`, `note` and `patch` of another page are refused), and its reply closes only the notes it was started for.
- A run limited to the page runs in a fresh session of its own: it resumes no session you or a full-grant run continue, and later runs do not resume it, so hosted notes never enter a full-grant run's history; its commands name no session, so it becomes no page's author.
- `cloud off` now also keeps queued runs from hosted notes from starting (new reason `cloud_off`): hosted notes wait for cloud features, and a run takes only the notes before the first of them.
- `note` needs the sending session (detected, or `--session`): without one its own poll could not leave the note to others. The sender's own `feedback` and reply, and a run that resumes or forks it, leave its note to others; a run's own commands register its session nowhere. Turning cloud features back on queues a run for notes that waited.
- A run that resumes or forks a session leaves the notes of that session and of every session it came from (continuations and forks) to others; when such a note is unread ahead of other notes, the run starts in a fresh session instead. `feedback` from the sender of an unread note reports `waiting` (that note and the notes after it go to another session), and a reply or ack never closes the replying session's own notes. A run's `open` registers no session either.
- A run limited to the page also runs with `--no-session-persistence` (Claude Code), and on Windows with `MSYS=noglob`; the page guard refuses two backslashes in a row on Windows, a `..` segment or `>` in the page word, and names these rules in its refusal.
- The review page shows a run held by `cloud off` as "Agent run did not start".

### Fixed

- A run's `austere-axi` shim now also exists for POSIX shells on Windows (Git Bash, Claude Code's Bash tool), so a run uses this server's CLI rather than a global install.
- A command adapter set before this version as `claude`, `codex` or `opencode` keeps running as set; `adapter set <name> --command ""` removes it, and the new harness of that name takes over.

## 0.30.0 (2026-12-02)

### Added

- A light theme for the hub and the review page. Settings → Appearance picks **System** (the default: follows the computer's light or dark setting, live), **Dark** or **Light**; the choice is kept on the server (`POST /hub/api/settings/appearance {theme}`, `appearance.theme` in `GET /hub/api/settings`, stored in hub.db's `access_settings`: no schema change) and applies to the owner's hub and review pages. Reviewers' browsers follow their own system setting. A quick switch in the sidebar's top row (sun or moon, beside the fold button) goes between Light and Dark in one click and saves it the same way; Settings → Appearance shows the change. The server writes the choice on `<html data-theme>` and the stylesheets cover System with a media query, so the first paint has the right colours with no script. Light uses the same token names (`:root[data-theme="light"]` in `src/chrome/tokens.css`, colours only): neutral greys, a deeper blue accent (`#2a56c6`), every text token 4.5:1 or more on every ground.
- The page inside the review frame follows the theme: the runtime's `--austere-*` colours, OpenUI's light mode, the code highlighting, charts and the built-in diagrams. The chrome names the theme in the frame URL's fragment (`#austere-theme=light`) and sends a new bridge message, `theme`, when it changes. A page opened on its own (or exported) stays dark. Third-party pack styles keep the colours they set.
- Hosted pages and the cloud hub: the chrome reads `theme` (`"dark" | "light" | "system"`, `ThemeChoice` in `austere-axi/hub-api`) from the boot object, else the page's `<html data-theme>`, else System. Where the boot names `theme`, the sidebar has the sun/moon switch too; it saves through `POST /hub/api/settings/appearance` on the service. See [Chrome boot object](docs/sync-protocol.md#chrome-boot-object).
- The invite, request-access and refusal pages and the hub's missing-file page follow the browser's light or dark setting.
- A Heatmap's ramp turns round in the light theme (darker is higher; its legend says so), and the sidebar's top-row buttons are 44px on a phone.

### Fixed

- A page's form controls (checkbox, switch, text field, select) have an edge that reads, 3:1 or more, in both themes; OpenUI's was 6–12% of the text colour, so an unchecked box nearly vanished.

## 0.29.0 (2026-12-02)

### Changed

- Hub and review page follow the redesign board: the sidebar, menus, panels and folds, toasts, presence chips, tooltips, the Details summary, the owner's phone sheet and the edit-in-place boxes. Edit uses the pencil icon in the mode bar. Cloud features moved to Settings › About; the CLI hints and docs point there.
- Door pages in the app's look (`src/cli/door-page.ts`): opening a share link, asking for access and waiting for the owner, and the refusals (a link that is not valid, used or expired; a page that is not shared; the hub without the owner; the owner on the local network; a page that does not exist) render a dark centred card with the austere-axi mark instead of a bare page. Only a browser navigation (`Accept: text/html`, not a frame load) gets the styled page; `fetch()`, the CLI and frames get the same plain text as before, with unchanged status codes and headers.
- Review panel: the top part starts 300 px tall (was 208), so the page's properties and the whole Share section show on first load; a saved height still wins.
- Review page: the sidebar starts open as a column at 1100 px and wider for every owner, as on the hub; a sheet still starts closed.

### Fixed

- Page ⋯ menu: Open, Share… and copy items used the link blue; they use the menu's text colour like the other items.
- Move to submenu was transparent on the review page (its Tailwind entry had no `@source` for `page-menu.tsx`).
- Runtime: inline code in markdown is monospace at 0.9em on the faint fill (it was 16 px Inter inside 14 px text).

## 0.28.0 (2026-12-01)

### Added

- Edit notes on hosted pages (RLM-540, RLM-541, RLM-554): `austere-axi/sync` moves to `SYNC_VERSION` 3 (and exports `EDIT_SYNC_VERSION` 3), adding optional `edit: { new, note? }` on `annotation` note items (invalid edits rejected naming the bad field; malformed `edit` on rows dropped cleanly; hosted edits reach the owner through the sync connection). Hosted review pages offer Edit when the service reports `changes.v >= EDIT_SYNC_VERSION` and hide it on older services (dropping to Pointer while keeping the saved choice); sent hosted edits keep the new text on the page and show their old/new diff on the note card until a newer version is published.
- Review: a queued edit made on an older page version shows "Made on an older version" on its "Ready to send" row (RLM-549).
- Hub, frontend half of publishing from the browser (RLM-534): the owner's panel has a Share section listing the page's named local links (Copy, Revoke), the local-network and Tailscale addresses (Copy), the hosted link (Copy) and its live invites (Copy, Revoke), with New link and Publish. Publish opens a form (unlisted, auto-release, invite names and how long they last) and shows the hosted link and the invites' links; a 409 `attach_on` reads the hosted link again and shows it with a warning when one exists. While Hosted pages is off, Publish is grey with a lock in the panel and in every menu, and its tooltip names Settings → Cloud → Hosted pages (new switch there). Share… and Publish… join the ⋯ menu of the review page and of every sidebar row and hub list row; Share… opens the review page with the Share section in view (`#share`), Publish… with the form open (`#publish`). Share… on the review page no longer opens the one-person dialog directly: New link in the Share section does.
- Hub, backend half of publishing from the browser (RLM-533): `POST /hub/api/page/<copy id>/publish` runs the CLI's `publish` path (`src/cli/publish.ts`, shared) with `{unlisted, auto, presence, fresh, invite, expires}` and returns the hosted link; `GET /hub/api/page/<copy id>/hosted` lists the link and its invites; `POST /hub/api/page/<copy id>/hosted/revoke {name}` revokes one. Owner only. A "Hosted pages" setting (`POST /hub/api/settings/hosted-pages {on}`, `cloud.hosted_pages` in `GET /hub/api/settings`) gates the publish route only; its first value is on when this machine is signed in to the hosted service (holds a cloud account), else off. The CLI's `publish` ignores it.
- Feedback kind `edit` (RLM-537): text a reviewer changed on the page. Item fields: `target`, `component`, `path`, `detail`, `old`, `new`, `note` (the optional comment), `revision`. Owner and reviewers can send it through `/send`; a reviewer's edits are held unless auto-release, and are released or discarded like notes. `poll` and `feedback` print it as `edit` with a fixed `instruction`, the statement's `line` and `source`, `old`, `new`, `comment` and `revision`. A reviewer's edit with no valid target, or an empty new text, is dropped. No storage change; the sync contract carries it in ticket 17.
- Review: Edit text in place, local pages only (RLM-538, with RLM-537). A third mode, Edit, in the panel's control (not on hosted pages; ⌘/Ctrl+I from Edit goes to Annotate). Headings, paragraphs, list items, table cells, labels and button text inside a named statement can be changed; code blocks, diffs, file trees, charts and diagrams cannot. Hovering shows a text cursor and a faint outline; a click makes that one block plain text; Enter or clicking away keeps the change, Esc undoes it, pasting is plain text, and a change that would empty the block (or change nothing) is refused. A kept edit is queued under "Ready to send" with its old and new text and an optional comment, and goes out with Send as an `edit` item stamped with the revision the page is on. Until the page's revision changes (the agent's next version), the page shows the new text with the dotted outline and a callout (old text struck through above the new); pending edits come back after a reload. New bridge message `edit` (frame to chrome: target, component, path, detail, old, new); `notes` marks gain `edit: {old, new}`. Refused (flash, text put back): an empty block, a text over 20,000 characters, and a block whose text another editable block of the same statement and piece also has (the agent could not tell them apart). Limits: an edit made on an older revision is not shown on a newer one; formatting inside a block is flattened to plain text.
- Review: notes outlined on the page (RLM-535). In Annotate, every part with a note (a statement, a marked part, a table row or cell) has a subtle dotted outline; none in Pointer, none for page-level messages, Done or discarded notes, or a part the current version no longer has. Hovering it opens a callout (quote cut to two lines, note, author, status; Edit and Delete for queued notes; Show in notes for all; several notes on one part stack; it stays open under the pointer). New bridge messages: `notes` (chrome to frame: the notes the log shows, with target, piece, quote, note, author, status, queued) and `note-action` (frame to chrome: `edit`, `delete`, `show`). The review page still owns the queue.
- Hub: move a page from the hub. "Move to project…" in a sidebar row's ⋯ menu lists every project and "No project"; any page row (Inbox view, Pages, the sidebar's Inbox and project lists) can be dragged onto a project in the sidebar, which lights up while the page is over it. A toast offers Undo (RLM-526).
- Move a page to another project: `POST /hub/api/page/<copy id>/move {move}` (owner only). A move is kept by the page's id, so every copy moves with it and opening or publishing any copy files it in that project, over the folder rules; "No project" is a move, `{move: null}` removes it. The answer holds `previous`, and Undo sends it back. hub.db schema 10 adds the `page_moves` table. The move follows the page when its id changes (a root added or forgotten, a project merge: a merge repoints moves to the project that stays); a copy split off a moved page keeps the owner's project. Limit: a move to a project that is deleted outside a merge is ignored (the folder rules decide), and `{move: null}` re-files copies through the folder rules, so a copy whose folder is gone keeps its project. (RLM-525)
- Pins: `POST /hub/api/page/<copy id>/pin`, `/unpin` and `POST /hub/api/pins/order {ids}`; `GET /hub/api/sidebar` returns `pins` (rows like the inbox's, in the owner's order). Archiving a page unpins it. hub.db schema 9 adds the `pins` table. (RLM-528)
- `GET /hub/api/sidebar` returns `projects` (projects with open pages: count, first 5 pages; `total` of all projects) and `GET /hub/api/sidebar/project/<id>?after=<cursor>` returns the next 5. (RLM-521)

### Changed

- Review page (RLM-531): Explore is now Pointer. The Annotate / Pointer control moved from the bar above the page (gone) to the top of the panel for the owner, reviewers and hosted pages; on a phone it is in the notes sheet's header. Pointer uses the page normally and keeps the panel open; only the panel toggle hides it. ⌘/Ctrl+I still switches. A browser that saved "explore" opens in Pointer; archived pages stay in Pointer. Frame messages (`init`, `mode`) carry `"pointer"` in place of `"explore"`, and the playground follows. Opening History no longer changes the mode. The "Revision N" label moved to the panel's top bar (owner, wide screens).
- Review page (RLM-530): one right panel with two parts and a draggable divider. For the owner the top part lists Project (with Move), Agent (opens the attach popover), Updated, Versions (opens History in the bottom part, with a back arrow), Pin or Unpin, and Archive or Unarchive; the notes fill the bottom part. Reviewers and hosted pages see only the notes. The Notes, Agent and History tabs, and the bar's Agent pill, Share, Go to page and History buttons and the copy switcher are gone: the ⋯ menu has Share, Go to page and Open a copy, and the top bar holds the breadcrumb (`project › page`), Changes, presence, ⋯ and a toggle that collapses the panel. The collapsed state and the divider's place are kept in the browser. On a phone the panel opens over the page, the rows above the notes.
- Hub sidebar: a Pinned section between All pages and the projects (hub and review page). Pin / Unpin is one item of the page ⋯ menu; the rows are the Inbox's, hidden when nothing is pinned, folded like the other sections, and reordered by dragging or Alt+ArrowUp/Down; the order is kept on the server. (RLM-529)
- Pages is one list, newest activity first, with no grouping by project and no copy chips: a row shows the status icon, title, unanswered notes, project (click to filter) and time, with ⋯ on hover. Inbox rows use the same icon and ⋯; Archive stays a one-click icon on hover. Copies open from the menu's "Open a copy". Right-click opens the menu on any row. `GET /hub/api/pages` lists pages by last activity. (RLM-523)
- One ⋯ menu for a page, on sidebar rows (hover, click, right-click, keyboard) and in the review page's header: Open, Open a copy, Copy link, Copy file path, Archive with Undo, in the order later items (Share, Publish, Move to project, Pin) slot into. (RLM-519)
- Hub sidebar (RLM-522): Projects lists the server's projects with their open-page count, 5 pages each and "Load more", "All N projects" at the end; an All pages row with the open-page count opens Pages; Settings is a gear in a footer that stays put, with the count of people waiting for access. The Inbox and Projects sections fold, and the hub and the review page remember each fold. Notes and Runs leave the sidebar and the phone's tab bar (Inbox, Pages, Settings now); their links still open.
- Projects come only from git repositories and from folders added with `project add`. A page's project is decided in that order; the folder the command ran in and the page's own folder are no longer guessed as a project. A page with no project is identified by its file's absolute path and the hub routes report its project as `null`. `project forget-root` prints `unfiled:` for pages that lost their project. (RLM-513)
- hub.db schema 8: the upgrade removes root folders of the automatic `folder` kind and the projects left with no roots. Their pages keep their notes and history; git and assigned projects stay. (RLM-513)
- The hub shows a page with no project without a project label: no prefix in the Inbox and search rows, a "No project" group in Pages (not counted as a project), nothing under Projects in the sidebar, and no project crumb on the review page (phones keep the back arrow to the hub). (RLM-514)
- Page restyle (RLM-511): a page reads like a document. The column is 830 px (a wide lanes diagram still widens it); body text is 14 px / 24 px, headings 20, 18 and 16 px. Cards have no border, radius or fill: a card under another gets a 1 px line across its top, side-by-side cards one between them, both inset to the text; nested cards are separated by spacing. Code blocks, tables, diffs and file trees sit on a faint fill with the small radius and no outline. Third-party pack styles are unchanged.
- The runtime's colours (`--austere-*`) are read from `src/chrome/tokens.css` at build time (`austere:tokens`), so the page and the chrome share one set of values.

### Fixed

- Hub publish (RLM-552): `POST /hub/api/page/<copy id>/publish` returns `409 published_attach_on` (with `url`) when the page went live just as attach turned on, and the Publish form shows the hosted link with the attach note instead of failing without the link.

## 0.27.0 (2026-11-27)

### Added

- **Example `backtest-report.html`** and the guide [Report pages](docs/report-pages.md): a backtest report on synthetic data (charts, KPIs, trades table, parameter form), updated by patch after the form is sent. No component or CLI change. (RLM-487)

### Changed

- A hosted page opened by a viewer signed in to an account (owner or reviewer, when the service puts `account` in the page's boot object) shows the projects sidebar, Go to page (Ctrl/Cmd+K) and the link back to the hub, with the cloud's views (Pages, Shared). Without an account, the page is as before.
- `MetricIndicatorInline(value, subtext?, trend?, better?)`: `better` (`"up"` default, or `"down"`) sets which direction is good (green) and which is bad (red). The figure in an `OverviewCardItem` is larger than its label.
- A `Button` with no variant is secondary; mark the deciding action `"primary"`. A non-primary button no longer blocks on form validation.
- Tables at 480 px and under show each row as a block of label/value lines.
- `BarChart`, `LineChart`, `AreaChart`, `ScatterChart`, `HorizontalBarChart`: one distinct hue per series; bars up to 44 px wide; scatter prints axis titles.
- `Radar`, `PolarChart`, `Quadrant` fit a phone's width at full size; labels are cut shorter there.
- `Sequence`, `Waterfall`, `Sankey` fit a phone's width (under 470 px); a waterfall prints its unit under the figure. Expand still draws the natural size.
- Expand is a slim row (36 px; 44 px on a phone).
- `RadioGroup`: the unselected ring shows on the card; a description sits under its label (also checkboxes and switches).
- `Timeline`: `done` is neutral grey.
- `Architecture`: a tag chip takes its node's tone; tags and `Radar`/`PolarChart`/`Waterfall` ticks are 11 px.
- Markdown headings: `#` 30 px, `##` 24 px, `###` 17 px (`CardHeader` title is 22 px).
- `check` warns `state-dot` when an `initial` or `final` `State` has a detail, and `node-tag` when a `Node` tag is a style word such as `"emphasis"`.
- `spec` is ~5,877 tokens (budget 5,950).

### Fixed

- Hosted review page, signed in as owner (`publish login`): notes go straight to the agent and show as sent; held teammate notes show Send/Discard (and the "held from teammates" bar), sent as `releaseNote`/`discardNote` over the page socket. Needs the service to store owner notes as `released` and accept those mutations from the owner's socket. (RLM-497)
- A multi-line double-quoted string no longer keeps `\"` and `\n` literally (e.g. in a multi-line `CodeBlock`), in `check`, `show`, the runtime and the playground.

## 0.26.0 (2026-11-25)

### Added

- `Tree(nodes, direction?)` with `TreeNode(label, parent?, detail?, tone?)`, and `OrgChart(people, direction?)` with `Person(name, role?, reportsTo?, kind?, dotted?, tone?)` (`kind`: person, team, agent, `gap`; `dotted` adds a dashed second line).
- `Nested(levels)` with `NestedLevel(label, note?, tone?)`; `LayerStack(layers, top?, bottom?)` with `Layer(name, items?, tag?, tone?)`.
  - `check` warns on a second root, depth over 4, over 5 nodes per level, over 5 direct reports, more than one `strong` node, and over 12 people, 6 levels or 6 layers.
- `ERDiagram(entities, relations, direction?)` with `Entity(name, fields?, tone?)` and `Relation(from, to, cardinality?, label?)` (crow's foot: `"1:N"`, `"N:M"`, `"0..1:1..*"`).
- `ClassDiagram(classes, links, direction?)` with `ClassBox(name, members?, kind?, tone?)` (class, interface, abstract, enum) and `ClassLink(from, to, kind?, label?, fromMultiplicity?, toMultiplicity?)` (UML's six kinds).
- `DatabaseSchema` recipe: `ERDiagram` with typed fields and the `ON DELETE` rule in the relation label.
  - `check` warns on a relation with no cardinality, over 12 fields, over 7 classes or 8 links, over 5 members per compartment, getters/setters, an association with no multiplicity.
- Boards: `Kanban(columns, cards, limits?)` with `KanbanCard(title, column, detail?, state?)` (blocked, waiting, done; WIP limit marked); `StoryMap(activities, stories, slices?, cut?)` with `Story(title, activity, slice?, detail?, risk?)`; `UserJourney(stages, steps, persona?)` with `JourneyStep(action, stage, score?, touchpoint?, pain?)`; `ServiceBlueprint(stages, steps)` with `BlueprintStep(action, stage, layer, detail?, focus?)`; `EventModel(stages, items)` with `EventItem(name, stage, kind, detail?)`.
  - `check` warns above 5 columns or 12 cards (Kanban); 5 activities, 12 stories or 3 slices (StoryMap); 6 stages (others).
- Matrices: `Heatmap(columns, rows, unit?)` with `HeatRow(label, values, focus?)`; `PermissionMatrix(roles, rows)` with `AccessRow(resource, grants, hint?, focus?)` (none, read, write, admin); `UnitGrid(parts, unit?)` with `UnitShare(name, count, detail?)`; `Traceability(requirements, items)` with `TraceReq(id, text, source?)` and `TraceItem(id, name, kind, covers)` (unlinked requirement marked as a gap).
- Time and plan: `Gantt(tasks, title?)` with `GanttTask(name, start, end?, progress?, owner?)` (same API as `austere-pack-gantt`; a page declaring that pack now draws the bundled one); `GitGraph(lanes, commits)` with `GitCommit(message, lane, branchFrom?, mergeFrom?, tag?, focus?)`; `ScheduleNetwork(tasks, unit?)` with `ScheduleTask(id, name, duration, after?)` (computes ES/EF/LS/LF, float, critical path).
- Shapes: `Quadrant(items, xAxis, yAxis, quadrants?)` with `QuadrantItem(label, x, y, focus?)`; `Venn(sets, overlaps?)` with `VennSet(name, size?, detail?)` and `VennOverlap(label, of, focus?)` (2 or 3 circles); `Pyramid(layers, shape?)` with `PyramidLayer(name, value?, detail?, focus?)` (`"funnel"` shape); `Loop(steps, hub?)` with `LoopStep(name, detail?, writes?, focus?)` and `LoopHub(name, detail?)`; `Fishbone(effect, causes)` with `FishCause(text, category, root?)`; `WardleyMap(parts)` with `WardleyPart(name, stage, visibility, needs?, evolving?)`.
- Quantities: `Radar(labels, series, max?, unit?)` with `RadarSeries(name, values, focus?)`; `PolarChart(labels, values, unit?, focus?, max?)` (missing value shows `–`); `Waterfall(labels, values, unit?, focus?, subtotal?)` (reports a total that does not add up); `Treemap(labels, values, unit?, focus?, groups?)`; `Sankey(sources, targets, values, unit?, focus?)` (reports loops and unbalanced nodes). Stock `RadarChart` and `RadialChart` stay off.
- All the above are in the bundled `diagrams` pack; every part is a click target; `components show <Name>` prints a guide and examples.
- Ten `Architecture` recipes (conventions, not components): `ArchitectureDelta`, `ITCurrentState`, `HighLevel`, `ProcessMap`, `Medallion`, `DataFlow`, `DPIntegration`, `Deployment`, `DependencyGraph`, `SBGN` (not the full notation).
- Gallery page of every diagram type: `examples/diagram-types.html`. `pr-summary` example gained a `Sequence`. Docs describe the 50 types.

### Changed

- `check`: signature errors (`type-mismatch`, `missing-required`, `null-required`, `excess-args`) end with "Run `austere-axi components show <Name>` for its signature."
- `spec` is ~5,843 tokens (budget 5,950); `--help` unchanged. The `diagrams` pack (`dist/packs/diagrams/pack.js`, ~218 KB) loads only on pages that use it.

### Fixed

- `Radar`: `check` now warns above 5 criteria (was 6).
- `Treemap`: group names are cut by character, not UTF-16 unit.
- `Sankey`: bands have a thin stroke on the dark page.
- `Venn`: labels wrap at spaces and are cut at the end with `…`.
- `ScheduleNetwork`: a duration of 1 uses the singular unit.
- Review `Send`: a note queued while Send was in progress is no longer lost.
- `UserJourney`: the score dot's accessible name is "score 4 of 5".

## 0.25.0 (2026-11-25)

### Added

- Hub shell cloud mode: `chrome/shell.js` with boot flag `mode: "cloud"` (and `account`) shows Pages (by project, plus Ungrouped), Shared, search, a People dialog (grant/revoke by email) and Sign out.
- `publish` sends optional `project` and `relPath` so hosted pages can be grouped; `SYNC_VERSION` is 2. Older pages are listed as Ungrouped.
- `austere-axi/hub-api`: types for `/hub/api`, generated by `npm run hub-api-types`.
- `Flowchart(steps, links, direction?)` with `FlowStep` (start, end, step, `decision`) and `FlowLink`; `StateMachine(states, transitions, direction?)` with `State` (`initial`, `final`) and `Transition(from, to, event, guard, action)`. `check` warns on a decision with over 3 exits or an unlabeled exit, a transition with no event, and more transitions than twice the states.

### Fixed

- `Flowchart`/`StateMachine`: unnamed parts no longer collide with statements named `_node0`/`_edge0`.

## 0.24.0 (2026-11-25)

### Added

- `Sequence(actors, messages)` with `Actor`, `Message` (call, return, async, self loop, `"emphasis"`) and `Branch` (`alt`, `opt`, `loop`). `check` warns above 5 actors or 12 messages.
- Bundled `diagrams` pack (`packs/diagrams/`): no install; loaded only by pages that use it.
- `Diagrams` component group: `Architecture`, `Node`, `Edge`, `Group` move from `Content` (signatures unchanged).
- `components list <Group>` shows each component's purpose; `components show` adds part signatures, placement, a usage guide and examples; `components search --group`, ranked by `keywords`.
- Recipes `Swimlane`, `BarComparison`, `LineTrend`, `ScatterPlot`; calling one is a `check` error naming the components to use.
- Catalogs take optional `guide`, `keywords`, `family`, `limits`, `alsoIn`.
- Coverage of diagram types: [Diagrams](docs/diagrams.md).

### Changed

- `spec` lists only core children of `Card`, `TabItem`, `AccordionItem` (~5,725 tokens).

## 0.23.0 (2026-11-25)

### Added

- `DiagramFrame` exported from `austere-axi/pack`: scroll cue, edge fades, focusable region, Expand dialog and print rules for pack diagrams. `PACK_API` stays 1. See [Writing a pack](docs/writing-a-pack.md).

### Fixed

- Printing a sideways-scrolled architecture diagram no longer keeps the edge fade.

## 0.22.0 (2026-11-24)

### Added

- Expand button on architecture diagrams: opens a full-size modal that scrolls both ways; Esc or Close returns focus. Annotate works inside it.

## 0.21.0 (2026-11-24)

### Added

- Wide architecture diagrams: edge fades and a scroll cue while part is hidden; the scroll box is focusable (←/→); print scales the diagram to the page.
- `Dockerfile` and `compose.yaml` to run `server --persist` in a container. Attach runs, triggers and tailnet review still need `server install` on the host. See [Docker](docs/docker.md).

## 0.20.0 (2026-11-23)

### Added

- Push delivery for OpenCode (1.19.5+): `ln -s "$(npm root -g)/austere-axi/dist/harness/opencode.js" ~/.config/opencode/plugins/austere-wake.js`. The plugin sets `OPENCODE_SESSION_ID`, read as the `opencode` harness, and wakes an idle session the server knows a page for.

## 0.19.0 (2026-11-23)

### Changed

- UI polish of the hub, Settings and review page: one type, radius, button and spacing scale; `rem` is 16 px on the hub; 480 px dialogs; one projects sidebar.
- Contrast and focus: primary/destructive button text fixed; field edges 3:1 or more; one 2 px accent focus ring.
- Keyboard and screen reader: notes are a bottom sheet on a phone; skip link on the hub; focus moves sensibly when a row disappears; Ctrl/Cmd+I and Ctrl/Cmd+B ignore typing; shortcut shows as ⌘K on a Mac.
- Forms and states: errors show an `Alert` with Try again; skeletons while loading; empty states name the next step; confirm dialogs name the verb; failed sends offer Retry; "Block" asks first. The notes setting reads "Hold notes for me" / "Send notes straight to the agent". Undo toast stays 10 s.
- For scripts: the notes sheet is in the DOM only while open at 860 px and narrower; the copy switcher is named "Worktree copy: <label>"; on a phone, hub views are in the tab bar.

## 0.18.0 (2026-11-23)

Breaking.

### Added

- Collapsible projects sidebar on the review page (owner only): Ctrl/Cmd+B or the header trigger toggles it; state is kept in `localStorage` (`austere:sidebar-open`), shared with the hub. Starts folded on the review page. Under 1100 px it is a sheet.
- Push delivery for omp: a note the owner sends starts the next turn of the idle omp session tied to the page. Load with `omp -e "$(npm root -g)/austere-axi/dist/harness/omp.js"` or link it into `~/.omp/agent/extensions/`. Never interrupts a running turn. New routes: `POST /api/sessions/<harness>:<id>/wake-poll` and `wake-ack`. A delivered wake cancels an attached run that has not started. See [Removed in 0.47.0](docs/cli.md#removed-in-0470) and [Attach](docs/attach.md).
- Review page shows who takes a note: "Agent idle in omp · Send wakes it", "Agent busy in omp · notes wait for its turn", "Queued · agent busy", "Delivered to omp 14:02". hub.db schema 7 (`notes.seen_by`).
- Push delivery for Copilot CLI (1.0.112, experimental extensions): `ln -s "$(npm root -g)/austere-axi/dist/harness/copilot" ~/.copilot/extensions/austere-wake`, then `copilot --experimental` once.

### Changed

- **Breaking for scripts and user CSS:** the review page and hub use React, shadcn/ui and Tailwind; CSS class names changed. Use `data-*` hooks and `aria-*` roles to find controls.
  - Review page: tabs use `aria-selected`; dialogs are `role="dialog"`; the Agent panel is a popover.
  - ⋯ menu is `role="menu"` with `role="menuitem"` items (present only while open; disabled items have `data-disabled`); the quick switcher is `role="dialog"` named "Go to page" with `role="option"` rows.
  - Annotate/Explore and attach On/Off/default are toggle groups (`role="radio"`, `aria-checked`; attach items carry `data-attach`).
  - Removed classes: `.crumbs`, `.copy-switch`, `.qs*`, `.menu-pop`, `.seg*`, `.attach-state`, `.link-btn`, `.btn`, `.seg`, `.views`, `.proj-*`, `.status`, `.search-box`.
  - Each review page panel has an error boundary with Try again.
  - Settings forms validate inline and submit on Enter; feedback is a toast; confirm/prompt are dialogs.
- The `austere-setup` skill's description lists when to use it; after an update it restarts a running server.
- Docs are published at `/austere-axi/docs/` on the website.
- The skills no longer install anything. Install with `npm install -g austere-axi`, then `npx skills add MandalorianBatman/austere-axi --skill austere --skill austere-setup`. Without the CLI, the `austere` skill uses the austere MCP tools or tells the user and stops.
- The `austere` skill asks before running commands other than the CLI's own, and before acting beyond the page on a note marked `from:`.

## 0.17.0 (2026-11-22)

### Changed

- **Breaking: publishing needs an account.** `publish` (and `publish list|invites|revoke|login|rm`) and `clone` fail with `code: login_required` and `next: austere-axi cloud login` until signed in. Owner tokens are gone; the server does not sync hosted pages until you sign in. Help hides `publish`/`clone` until cloud is on and signed in. Pages published anonymously are not moved to an account: `cloud login` forgets them, and `publish` makes a new link.
- `cloud.json` records the account; `cloud login` as another account forgets its published files (`forgotten:`).
- The `austere` skill's description lists when to use it.
- `cloud login` always prints the sign-in link with the code, the bare link and the code, and says when no browser was started.

## 0.16.0 (2026-11-20)

### Changed

- **Cloud features are off by default.** Enable with `cloud on|off|status` or Settings → Cloud (stored in `<state dir>/settings.json`). Off: `publish`, `clone`, `cloud login|whoami` fail with `cloud features are off`, and nothing syncs. Existing published pages stop syncing until `austere-axi cloud on`. `cloud logout` always works.

## 0.15.0 (2026-11-20)

### Added

- `cloud login` (browser-approved code), `cloud whoami`, `cloud logout`. Signed in, you own all your hosted pages in the browser without `publish login`. Tokens are kept in `cloud.json` (0600).
- `clone` lists your hosted pages; `clone <id> [<file>]` writes one to a local file and attaches it.
- A hosted page that refuses a viewer offers **Sign in**; a reviewer granted by email gets in under their account.

### Changed

- New look for the hub and review page (bundled fonts, line icons, inbox state icons, bottom tab bar on a phone). The comment popover's button reads **Add to queue**. No command, flag, route or stored data changes.
- A service hosting pages must send `font-src data:` in the page shell's CSP. See [Sync protocol](docs/sync-protocol.md).

### Fixed

- Switching Annotate/Explore no longer re-enables the Agent panel's disabled choices; the buttons expose `aria-pressed`.
- `stop` returns once the server process has exited (fixes `database is locked`). If it does not exit within 10 s, `stop` says `status: stopping`.

## 0.14.1 (2026-11-19)

### Fixed

- A Form sends default values of `RadioGroup`, `Slider`, `CheckBoxGroup` and `SwitchGroup` even when the reviewer did not change them.

## 0.14.0 (2026-11-18)

- A unit-run server keeps the old version until `austere-axi server restart`. If `server install` ran through `npx`, rerun it with the installed CLI, then restart. hub.db migrates on open. No command or flag is removed.
- Hub URLs: `/` is the hub app; `/notes` opens its Notes view. Scripts that read the old HTML of `/` should use `/hub/api/pages`, `/hub/api/inbox` or `/hub/api/notes` (owner cookie).
- A device first opened over Tailscale is bound to that login; another login's use of its cookie is refused.
- `server lan` is off by default and never accepts the owner's sign-in.

### Added

- `trigger add|list|remove`: run a command once a project has been quiet (`quiet:2h`), once per burst; runs show in `run list --project p`, `run log`, `run stop --project p`. `add`/`remove` only at a terminal; `triggers.json` is read only from the state dir. See [Triggers](docs/cli.md#triggers).
- Hub inbox: **Needs you**, **Waiting on agent** (with **Turn agent on**), **Quiet**. A sidebar lists projects and pages with worktree chips. Views: Inbox, Pages, Notes, Runs. Search over pages and parts. **Archive** with **Undo**.
- `/hub/api/` routes: `projects`, `pages`, `inbox`, `search`, `page/<copy id>`, `notes`, `runs`, `page/<copy id>/archive|unarchive`. Owner cookie only (403 otherwise).
- Owner review header: breadcrumb to the hub, copies in other worktrees, **Ctrl+K** (⌘K) quick switcher, **Next unanswered page** in the `⋯` menu.
- Hub **Settings**: People and access, Network, Review defaults, Projects, About. Every setting has a terminal form.
- `share default [hold|auto]`; `share --hold` and `share approve --hold`.
- Tailscale identity via `tailscale whois`: access requests show verified name, login and device. `share tailscale <login> [file] [--project <p> | --all]`.
- `server lan [<address>|off]`: also listen on a local-network address (unencrypted, reviewers only; owner routes, hub and `/api/*` answer 403).

### Changed

- hub.db schema 6 (additive): `trigger_state`, `runs.trigger_id`.
- Devices record a reverse-resolved hostname or Tailscale device name instead of the `Host` header.
- `/notes` opens the hub's Notes view, with the same filters.

## 0.13.0 (2026-11-17)

### Added

- Column Cards with a titled `CardHeader` fold via a chevron. A history note inside a folded card opens it.
- History and reuse: hub.db keeps every revision with a full-text index. New commands `find`, `outline`, `show`, `history`, `restore`, `changes`, `decisions`; `patch --from <src>#<a>[,<b>…] [--rev n]`; `hub reindex`. First `open` lists `similar:` pages. Matching MCP tools. See [History and reuse](docs/cli.md#history-and-search).
- Review page: a changed-while-hidden bar, **History…** in the `⋯` menu, **History (n)** in the annotate popover.
- Code of conduct, issue and PR templates, [ACCESSIBILITY.md](ACCESSIBILITY.md).

### Changed

- hub.db schema 5 (additive).

### Fixed

- `publish rm <id>` accepts an id starting with `--`; other unknown flags suggest `--` before the id.
- The website footer shows the released version.

## 0.12.0 (2026-11-17)

Breaking: the review session is gone.

### Removed

- `end`, `close`, `reopen`, `open --reopen`, `poll --takeover`, `poll --owner`, `hub on|off|status`. Each exits 2 with `status: error`, `code: REMOVED` and names its replacement (`unarchive` for `reopen`, `hub open` for `hub on|off|status`, none for the rest).
- Poll statuses `ended`, `closed`, `listener_active`, `browser_disconnected`. The last batch carries `final: true`; a newer poll answers an older one with `replaced`.
- MCP: `end` tool, `open`'s `reopen`, `poll`'s `takeover`.

### Changed

- A registered page always takes notes. States: `listening`, `working`, `stale`, `idle`, `archived`. Only archive stops notes.
- Closed pages become archived when `hub.db` is opened.
- Reviewer **Done** and **Send & finish** replace Send & End; both reach the agent as `final: true`.
- One loop: `poll` for the checkout, `patch`, `reply`; `poll <file>` for one page. Owner-only help moves to `help all`.
- Pages, not sessions: `open` prints `status: registered` (or `archived`); the bare command prints `pages:`; unknown page: `this page is not registered yet`.
- A newer CLI never replaces a unit-run server (systemd user unit or launchd agent); it says to run `austere-axi server restart`. Other servers are replaced.
- `server install` checks the service manager, previews and asks, backs up a changed unit, rolls back if the unit does not answer within 15 s, and refuses a unit for another CLI or state dir unless `--force`.
- `server status` reports `running`, `starting`, `failing to start` or `stopped`, and linger. The port is found in `server.lock` or the unit; `AUSTERE_AXI_PORT` only overrides.
- Health checks no longer count as use.
- From an austere-axi checkout, the CLI uses `<checkout>/.dev/state` and its own port unless `AUSTERE_AXI_STATE_DIR` is set.
- Without git, the current folder is the guessed root (never `/`, home or temp). `open` prints `project:` and the covering `poll`.
- Project names come from `origin`; duplicates get the parent folder. Clones stay apart, with a `project merge` hint.
- `project add` refuses `/`, home, temp and folders above home; needs `--yes` to take roots or pages from other projects. `forget-root` needs `--drop` for a gone folder holding pages.
- `archive` names what it archives and what stays; `--every-copy` archives all copies.
- Team review links: claimed by one device, expire after 7 days unclaimed (`--expires`), reach one page, `--project` or `--all`. `share list` shows devices; `share revoke` closes their streams.
- Hosted pages: default service `https://austere.blundertech.com`.
- Hub: `hub open` honours `AUSTERE_AXI_NO_OPEN`; up to 3 copy chips then `+n more`. `project list --roots`.
- Presence: `Agent working (2 min)`; `stale` after 10 minutes idle (`AUSTERE_AXI_STALE_WORKING_MS`). Owner gets **Copy agent prompt** when no agent listens.

### Added

- `poll` and `feedback` without a file cover the checkout; `--project` widens to every checkout. MCP `poll` without `file` does the same.
- Poll statuses `moved` and `archived`, each with `next:`.
- Attach: `attach status|on|off|inherit`, `sessions list`, `adapter list|set`, `run list|log|stop`; MCP `sessions_list`, `run_list`, `run_log`, `attach_status`. No adapter writes until granted by `adapter set`. See [Attach](docs/attach.md).
- `server install|uninstall|status|restart` (systemd or launchd); `server install --adopt`.
- Commands say when a foreign server holds the port. The unit stops after 5 failed starts in 2 minutes; the next command after `austere-axi stop` resets it.
- `share requests on|off` (off by default) and `share approve|deny|block`. **Share…** in the page menu.
- `publish login <file>`: single-use owner sign-in link for a hosted page.
- Missing files: `archive --missing [--project p]`, `missing: true` in batches, `reply`/`archive` without the file.
- hub.db records its schema version; other-version commands open it read-only or refuse to write.
- `AUSTERE_AXI_PROJECT_REFRESH_MS`, `AUSTERE_AXI_PAGE_HOLD_MS`, `AUSTERE_AXI_STALE_WORKING_MS`.

### Fixed

- No double delivery between page and checkout/project polls; `--cursor` acknowledges only handed-over notes.
- A repository and its worktrees share one page prefix.
- A `.git` file joins a repository only when git's back-pointer agrees.
- Ended-but-not-closed pages from 0.10.4 stay listed.

## 0.11.0 (2026-11-16)

### Removed

- `hub on`, `hub off`, `hub status` (exit 2, point at `hub open`). The hub is always on at `/`.

### Changed

- Reviews closed in an older version are archived on first open of `hub.db`.

### Added

- `project list|add|merge|rename|forget-root` for projects without git.
- One page per project path, one copy per root; worktree copies share a page and keep notes per copy.
- `archive <file>`, `unarchive <file>`, `hub list --archived`. Check-only copies hidden by default.
- Hub home grouped by project, one row per page with worktree chips, unanswered first. Notes view has a project filter.
