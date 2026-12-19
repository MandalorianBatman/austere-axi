# austere-axi

[![npm version](https://img.shields.io/npm/v/austere-axi)](https://www.npmjs.com/package/austere-axi)
[![CI](https://github.com/MandalorianBatman/austere-axi/actions/workflows/ci.yml/badge.svg)](https://github.com/MandalorianBatman/austere-axi/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/austere-axi)](LICENSE)

**Review what your AI coding agent proposes on a page you can click, instead of in a wall of chat text.**

![An agent writes a page; the reviewer turns on Annotate, clicks a table cell and a diagram box and sends two notes; the page updates in place with the changed parts flashing. Then the agent asks a question as a card, and the reviewer picks an option on it in the Cards view and sends the answer back](docs/demo.gif)

<sub>A real review and a card, about a minute: [MP4](docs/demo.mp4) · [WebM](docs/demo.webm).</sub>

**See it without installing anything:** [example pages](https://mandalorianbatman.github.io/austere-axi/gallery/) · [try it in your browser](https://mandalorianbatman.github.io/austere-axi/play/) · [website](https://mandalorianbatman.github.io/austere-axi/)

## The problem

Ask an AI coding agent (Claude Code, Codex, Cursor and the like) for a plan, a comparison or a change summary, and you get a long chat message. Reviewing it is slow:

- You must describe which part you mean ("the second option in the rollout table") before saying what is wrong.
- The agent guesses, often rewrites the whole answer, and you reread all of it to find what changed.
- A diagram or side-by-side comparison would make the decision easy; chat gives you paragraphs.

## What austere-axi does

- The agent puts its answer on a page: sections, tables, diagrams (50 types, from sequence and flow diagrams to boards, matrices and plans), charts, code changes, and a form for the decision it needs.
- You click the exact thing you want changed and write a note, like commenting on a shared document.
- The agent changes only that part, and the page updates while you watch.

## How you use it

1. **Ask your agent for a page.** Say "show me this plan as a page", or type `/austere` and what you want to see. The page opens in your browser.
2. **Annotate what you want changed and write a note.** Turn on **Annotate** at the top of the page (or press **Ctrl+I** / **⌘I**) and click a section, a table cell, a diagram box or a line of a code change — or select some text and click **Annotate**. Where the page offers choices, pick one or fill in the form. To fix wording yourself, switch to **Edit text** at the top of the page and type over the text.
3. **Press Send.** The agent gets each note tied to the part you clicked and changes only those parts. The page updates in place and highlights what changed.

- Repeat until it is right, then press **Done** (or **Send & finish** with a last note) and carry on in the chat. The agent stops listening; a later note waits until an agent checks, or starts your agent if one is attached (below).
- **Come back any time.** Open the page and add a note. If it says *Agent not listening*, tell your agent to check your austere notes.

## What people review with it

| | Example |
|---|---|
| An architecture review | [Multi-region event mesh](https://mandalorianbatman.github.io/austere-axi/gallery/architecture-review.html): the topology with an EU residency zone, three options compared on real numbers, where the latency budget goes, and a verdict form |
| An interactive learning guide | [How Raft works](https://mandalorianbatman.github.io/austere-axi/gallery/learning-guide.html): server roles as a state machine, one election and one replicated write step by step, and a short quiz |
| A research benchmark report | [austere-axi vs lavish-axi](https://mandalorianbatman.github.io/austere-axi/gallery/research-report.html): this repo's own benchmark, with tokens, time and cost by task and model, and where austere-axi lost |
| A plan, before any work starts | [Moving sessions from Redis to Postgres](https://mandalorianbatman.github.io/austere-axi/gallery/session-migration.html): the numbers behind it, the new request path, two rollout options, the core code change and a decision form |
| A design, with alternatives to choose from | [Bulk invoice export API](https://mandalorianbatman.github.io/austere-axi/gallery/api-design-review.html): how the export job runs, the endpoints with examples, the alternatives turned down, and two decisions before launch |
| A summary of what the agent changed | [Rate limiter pull request](https://mandalorianbatman.github.io/austere-axi/gallery/pr-summary.html): where it sits, a burst test against the old limiter, the core code change with a review note, tests and files touched |
| A backtest report on synthetic data, re-run by the agent from a form | [Calendar-spread roll backtest](https://mandalorianbatman.github.io/austere-axi/gallery/backtest-report.html): KPIs, the equity curve, a sweep of window and cost, the trades and a parameter form |
| A report on something that went wrong | [Checkout outage postmortem](https://mandalorianbatman.github.io/austere-axi/gallery/incident-postmortem.html): the error curve, impact, timeline, what failed, action items and sign-off |
| A plan for the team | [Sprint plan](https://mandalorianbatman.github.io/austere-axi/gallery/sprint-plan.html): the goal, a Gantt of stories with owners and points, load by person, the main risk and a scope decision |
| A status update | [Session store cutover](https://mandalorianbatman.github.io/austere-axi/gallery/shadcn.html): progress, a calendar beside a timeline, who is on it, and go/no-go buttons (uses the bundled shadcn pack) |
| A picture of how something works | [Every diagram type](https://mandalorianbatman.github.io/austere-axi/gallery/diagram-types.html): all 50 types in nine tabbed families, each with a small worked example |

## What else it does

- **Bring in a teammate.** Turn cloud features on and sign in once (`austere-axi cloud on`, then `austere-axi cloud login`), then press **Publish** in the review page's Share section (or ask your agent to publish the page) and invite someone by name. Each person gets their own link; their notes appear under their name. You see their notes first and choose which go to the agent. [Hosted pages](docs/hosted-pages.md). On your own network, **New link** in the Share section, or the hub's **Settings**, makes a named link; Settings also lets people ask for access and shows who has it ([Team review](docs/team-review.md), [Settings](docs/hub.md#settings)).
- **Review from your phone.** The review page has a phone layout. Needs [Tailscale](https://tailscale.com) on computer and phone, or a published page, opened on the phone signed in to your account. [How it works](docs/how-it-works.md#the-review-loop).
- **Send someone a copy.** "Download standalone HTML" in the page's ⋯ menu saves one file that opens in any browser, offline.
- **Nothing gets lost.** Every note is saved when you send it. If the agent is busy or your computer restarts, notes wait for the agent.
- **Let the agent answer on its own.** Click **Agent** in the review page's side panel and turn it on: each note you send starts your coding agent (Claude Code, Codex, OpenCode, omp or Copilot CLI), which patches the page and replies while you watch. Stop and Retry are right there. Notes you send on a published page, from any browser or your phone, start it too; by default only Claude Code runs for those, and it may only answer on that page. [Attach](docs/attach.md).
- **Agents can pass work along.** An agent can leave a note on a page another agent wrote; it reaches that agent as your note would ([Notes between agent sessions](docs/cli.md#notes-between-agent-sessions)).
- **Cards for what needs you.** When an agent needs a decision, a plan approved, a pull request merged or a step only you can do, it posts a card. The Cards view groups them by what they wait for; you answer in place, and the agent that posted the card can read your answer ([Cards](docs/cards.md)).
- **A First mate in the hub.** Turn it on in **Settings** and tell it what you want done: it files tasks, sends crew agents to build them in your projects, and asks you on cards. It needs Node.js 24 ([First mate](docs/first-mate.md)).
- **Find old pages.** Ask your agent to open the austere home page ([Hub](docs/hub.md)):
  - The inbox lists first the pages that need you: changed by the agent since you looked, a teammate's notes waiting for you, or a failed run.
  - Leave it open: the tab's title counts those pages, and it can notify you when one starts to need you. In Chrome or Edge it installs as an app with its own window ([While you are not looking](docs/hub.md#while-you-are-not-looking)).
  - A top bar holds the views, search (a page or any part of one) and settings, on the home page and above every review page.
  - Your pinned pages come first in the list of pages, and you can filter it by project.
  - From a review page, the project name goes back home and Ctrl+K jumps to another page.
  - To put a page away, choose Archive on its row or in its ⋯ menu.

## Get started

You need:

- An AI coding agent, such as Claude Code, Codex or Cursor.
- [Node.js](https://nodejs.org) 22.18 or later (free, installed once).

Then:

1. Run once in a terminal:

   ```sh
   npm install -g austere-axi
   npx skills add MandalorianBatman/austere-axi --skill austere --skill austere-setup
   ```

2. Tell your agent: **"set up austere-axi"**. It checks the install, offers phone review and an always-on server, and opens a test page.

After that, ask for a page whenever an answer would be easier to review as one.

Using Claude Code? Install it as a plugin instead:

```sh
claude plugin marketplace add MandalorianBatman/austere-axi
claude plugin install austere@austere-axi
```

Claude Desktop, Cursor, Codex and manual setup: [install guide](docs/install.md).

## Why it is quick

Other tools have the agent hand-write a whole web page: slow, costly, and different every time. With austere-axi the agent writes a short outline naming what goes on the page, and austere-axi draws it.

- **Faster and cheaper.** In our [benchmark](docs/benchmark.md), hand-writing the same pages as full web pages took more than twice as long and cost more than twice as much. The benchmark also lists where the other approach did better.
- **Every page looks the same.** One clean design, dark or light; learn where things are once.
- **Small changes.** The agent edits the one part you pointed at, not the whole page.

## Built on OpenUI

austere-axi is built on [OpenUI](https://github.com/thesysdev/openui), the open-source toolkit for interfaces that AI writes. OpenUI does the core work; austere-axi adds the review loop around it.

- **The language.** The agent writes [OpenUI Lang](https://www.openui.com/docs/openui-lang/syntax): one named statement per line, such as `risks = Table([...])`. Those names are what you click: a note on a part of the page reaches the agent tied to that statement's name, and the agent's fix replaces only that statement.
- **Checking and changes.** OpenUI's parser (`@openuidev/lang-core`) checks every page the agent writes, and merges each change into the page.
- **Drawing.** OpenUI's React renderer (`@openuidev/react-lang`) draws the page, with OpenUI's own components (`@openuidev/react-ui`) for cards, tables, forms and charts.
- **Its own components.** austere-axi's 50 diagram types, code changes and file trees are its own components, built with OpenUI's component API, and so are the [packs](docs/writing-a-pack.md) anyone can write. OpenUI generates the component reference the agent reads (`austere-axi spec`) from all of them.

What austere-axi adds: the local review server, the page you click to leave notes, and the commands that hand each note back to the agent. [How it works](docs/how-it-works.md) has the details.

## Private by default

- Runs on your own computer. Local review needs no account.
- The First mate is off until you turn it on. It then talks to the model providers you sign in to.
- Pages and notes stay on your computer unless you publish a page. Cloud features are off by default; until you turn them on (`austere-axi cloud on`, or **Cloud features** in the hub's **Settings › About**), nothing is sent to the hosted service.
- A published page is invite-only unless you ask for an open link or make it public, so anyone can find it in search and read it. It expires 30 days after you last published it; a public page stays up until you take it down.
- Publishing needs a sign-in: `austere-axi cloud login` makes you owner of all your hosted pages. Reviewers open their own invite link, or sign in with the email you granted the page to.
- Free and open source (MIT).

Details: [security guide](docs/security.md).

## Not yet supported

- Attaching an image to a note.
- Live data: a page is a snapshot.
- Custom themes: dark and light only (Settings › Appearance).

## Documentation

Full index: [`docs/`](docs/README.md).

| Guide | What is in it |
|---|---|
| [Install and quick start](docs/install.md) | Setup skill, Claude Code plugin, MCP for Claude Desktop, Cursor, Codex |
| [How it works](docs/how-it-works.md) | What the agent writes, the review loop, comparison with lavish-axi |
| [CLI reference](docs/cli.md) | Every command, the review rules, agent sessions and runs, environment variables |
| [First mate](docs/first-mate.md) | The hub's own agent and crew, run on your computer |
| [Cards](docs/cards.md) | What agents need from you as cards, answered in the hub; firstmate's First mate and crewmates |
| [Components and packs](docs/components-and-packs.md) | What can go on a page, and how to add more |
| [Diagrams](docs/diagrams.md) | Every diagram type and how an agent picks one |
| [Report pages](docs/report-pages.md) | Reports built from data and re-run from a form, such as a backtest |
| [Writing a pack](docs/writing-a-pack.md) | Build and publish your own components |
| [Team review](docs/team-review.md) | Invite teammates over your own private network |
| [Hosted pages](docs/hosted-pages.md) | Publish a page and invite reviewers by link |
| [Attach an agent](docs/attach.md) | Let an agent answer notes on its own |
| [Hub](docs/hub.md) | Home page with every review and note; running it all the time |
| [Docker](docs/docker.md) | The review server in a container |
| [GitHub Action](docs/github-action.md) | A review page on every pull request |
| [Security](docs/security.md) | Who can reach your pages, and how they are protected |
| [Benchmark](docs/benchmark.md) | Speed and cost comparison, with caveats |
| [Sync protocol](docs/sync-protocol.md) | Wire protocol of hosted pages: sync, presence and the device channel |

## Contributing

Bug reports, examples, docs fixes and packs are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Issues labelled [`good first issue`](https://github.com/MandalorianBatman/austere-axi/labels/good%20first%20issue) are small with a clear finish line. Security problems: [report privately](https://github.com/MandalorianBatman/austere-axi/security/advisories/new), not in an issue.

## License

MIT. Builds on [OpenUI](https://github.com/thesysdev/openui) (MIT). RiskRadar's seven risk dimensions and their wording, and the design of TradeoffChart and PlanStrip, come from Kun Chen's Infinitary (MIT). The card sources read Kun Chen's [firstmate](https://github.com/kunchenguid/firstmate) and [no-mistakes](https://github.com/kunchenguid/no-mistakes) (both MIT) through their own files and commands; the no-mistakes test fixture copies its table definitions.

Every install also carries the core of [Infinitary](https://github.com/infinitary-labs/infinitary-apps), Copyright 2026 Infinitary Labs, Inc., under the MIT license; its license and notice are in `dist/core/`.
