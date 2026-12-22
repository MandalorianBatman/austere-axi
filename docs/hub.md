# Hub

The hub is the home page over `~/.austere-axi/hub.db` (SQLite): every page you open for review, `check` or `patch`, and its notes. It has no on/off switch; it is there whenever the server runs. The server starts when needed and stops after 30 idle minutes (to keep it running, see [Always on](#always-on)).

```sh
austere-axi hub open    # http://127.0.0.1:4388/, signed in: inbox, pins, projects, pages, search, settings
austere-axi hub list    # the same, for an agent: [words] [--project p] [--archived] [--all] [--limit n]
austere-axi hub notes   # every note, for an agent: [words] [--project p] [--unanswered] [--limit n]
```

- `hub list` and `hub notes` show 40 and say `40 of 45 pages shown` when there are more; `--limit n` shows more.
- `hub open` starts a browser unless `AUSTERE_AXI_NO_OPEN=1` (a machine with no screen); then it prints the url and how to sign in.
- `hub on`, `hub off` and `hub status` exit 2 and point at `hub open`.

## Views

**Top bar**, on the hub and above your review pages, left to right:

- **The mark and name** (its tooltip is the version): opens the Inbox.
- **Chats** and **Inbox**, the two tabs. The Inbox tab counts the cards that need you (every group that does, an unread note too) and the pages that need you. See [Chats](#chats) and [The dashboard](cards.md#the-dashboard).
- **Pages, Notes and Runs** are in the menu (the three dots, after the gear).
- **Search** (see below).
- **The sun or moon** that switches the theme (see [Appearance](#settings)).
- **The gear**: opens Settings, with the count of people waiting for access.

A narrower window drops the name, then the tabs' words, and keeps their icons. On a phone a tab bar at the foot holds Chats, Inbox and Settings, and a Menu button for Pages, Notes and Runs; the search and theme buttons are in each view's header.

A row's status icon says where the page stands: a red alert when the last run failed, a filled circle when it needs you, a spinning ring when a run is active, a half circle when it waits on the agent, hollow when it is quiet. Hover it for the reason.

**Moving a page:** choose **Move to project…** in its ⋯ menu (on a review page, also **Move** beside the panel's Project). A toast (on a review page, the banner) says where the page went and offers Undo. Moving is for the local hub only, not austere cloud.

**Page menu (⋯):** every page has one menu, the same on a list row and in the review page's header. On a row, hovering swaps the time for ⋯ (on a narrow screen it is always there); a right-click (or the Menu key) opens it too. It lists only what applies, in this order:

- **Open**, **Open a copy** (the page has copies in other worktrees), **Copy link**.
- **Share…**: opens the review page at its Share section. **Publish**: opens the review page with the Publish form (invite only, unlisted or public); grey with a lock while [Hosted pages](#settings) is off.
- **Move to project…**: a submenu of every project and "No project"; the page's own project is checked. **Pin** or **Unpin**. **Copy file path**.
- **Archive**: a toast (or the review page's banner) offers Undo. In Pages → Archived it is **Unarchive**, and Pin, Share… and Publish are left out.

All of these are the local owner's. austere cloud's list rows have only **Open**, **Copy link** and, on your own pages, **People…** (as the row's People button), then the page's expiry date. On a public page, People reads **Public** and its dialog shows the page's `/read/<id>` link with **Copy**, above the accounts that can open it once it is invite-only; the ⋯ has **Copy public link** (that link) in place of Copy link; and it says **never** where the expiry goes. The review page's ⋯ has the same items without Open (Copy link reads **Copy review link**, Archive **Archive page**; an archived page has **Unarchive page** and no Pin), then that page's own commands: Go to page…, Next page with unanswered notes, Copy agent prompt, History…, Reload page and Download standalone HTML. A reviewer's ⋯ has only what they can use: Reload page; on a hosted page also Download standalone HTML, **Copy page link** when it is `--unlisted`, and Go to page… when signed in to an account.

**The views:**

- **Inbox** (shown first time; then the last view used): every card agents posted or a firstmate home raised, as a grid, with a chip for each chat to filter by it (see [The dashboard](cards.md#the-dashboard)); a card of a chat opens that chat at the card. The review pages that need you are in the cards' **Waiting on you** group, in the rows below; under the cards, the pages waiting on an agent and the quiet ones (a chat, a kind or a search narrows the Inbox to cards and hides every page row). The pages' three groups:
  - **Needs you:** the agent changed the page since you last had it open (`Changed since you looked: 2 revisions`; a page never opened in a browser is not "changed"), a reviewer's notes wait for release, or the last agent run failed.
  - **Waiting on agent:** unanswered notes, with who takes them:
    - **an agent is listening** (a `poll` covers the page);
    - **agent on** ([Attach](attach.md)): **a run is working on them**, or **your next note starts a run** (turning attach on does not start a run for existing notes);
    - **nobody is taking them**, with a **Turn agent on** link to the page's Agent popover.
  - **Quiet:** the rest.
  - A row shows the status icon (hover for the reason), the title (opens the page; hover for the file path), the unseen dot, the project, and copies, `missing`, `archived`, `checked` or `agent listening` when they apply. At the right: the next step (**Review changes**, **Open held notes**, **Open run** or **Turn agent on**), **Archive** (an icon, on hover) and the last activity. Under it, one line: a failed or running agent run, the newest note (who · what), and why the page is in its group. **Archive** puts every open copy away (notes kept); **Undo** right after restores exactly those copies. The row's ⋯ menu shows on hover, or on a right-click.
- **Pages:** one list, newest activity first, no grouping by project. In **Open**, the pages you pinned with ⋯ → Pin come first, in a **Pinned** group in your order (drag a row, or Alt+ArrowUp / Alt+ArrowDown on its title); the rest follow under **Other pages**. A pinned page stays in its project and the Inbox; archiving it unpins it. The project filter in the header narrows the list to one project. A row shows the status icon (hover for the reason), the title (hover for the file path), the unseen dot, the number of unanswered notes when there are any, the project in muted text (it filters the list to that project), the time, and **⋯** on hover (right-click works too). **Open** (open for review, not archived), **Everything** and **Archived** show their counts; an empty view names the non-empty ones. In **Archived**, the menu's **Unarchive** brings a page back. With every project shown, **Open** and **Everything** end with an **On austere cloud** group ([Pages on austere cloud](#pages-on-austere-cloud)).
- **Notes:** every note, newest first, with project and copy; search, status (unanswered, answered) and author filters. Authors are you, each reviewer, and each agent session that sent a note with `note` (`Agent (<harness> <short id>)`). `/notes` (and its old links with filters) opens this view.
- **Runs:** the newest 100 agent runs: state, page, reason, harness and mode, start and duration.
- **Settings:** see [Settings](#settings).

**Search** (the box in the top bar, **Ctrl+K** / **⌘K**; on a phone, the search button in the view's header) finds pages by title, path or project, and **parts**: statements whose text matches (the `find` index). A part opens its page with that part outlined.

Every view and filter is in the address (`/?view=pages&project=shop`), so back and bookmarks work.

### From a review page

Owner only; a reviewer's page and a hosted page have none of this (a hosted page opened with an account has austere cloud's sidebar: [Hosted pages](hosted-pages.md#accounts)). Your review pages are part of the hub's app: `/s/<id>` opens the app at that page, and opening another page (from the hub or the quick switcher) swaps only the page, without a reload. A reviewer opening the same address gets the review page alone.

- **Breadcrumb** (**project ›** title): back to the hub, filtered to that project. A page with no project shows only its title, and so does a phone. A page's other copies are in `⋯` → **Open a copy**.
- **Quick switcher:** **Ctrl+K** (**⌘K**; anywhere, including the composer and the page) or **Go to page…** in `⋯`. Recent pages first, then type to find pages and parts; **Open the hub** at its foot.
- **Next page with unanswered notes** (`⋯`): the next inbox page with unanswered notes, at the copy that has them.
- **Top bar:** the hub's, above the page, with no tab marked; its search box opens the hub's search. On a phone the page's header has the mark, which opens the Inbox, and a search button, which opens the quick switcher.

### While you are not looking

The hub keeps itself current: a few seconds after an agent opens or changes a page, a note arrives or a run ends, the lists show it, with no reload. This is the local hub only; austere cloud's hub has no "needs you".

- **The count.** The tab's title starts with the number of cards and pages that need you, the same number as on the Inbox tab: `(2) Inbox · austere-axi hub`. On a review page too: `(2) Checkout plan · austere`.
- **Notifications**, off until you switch them on: **Settings → Notifications → Notify me when a page needs me**. The browser asks for its permission from that switch and from nowhere else.
  - One notification when a page starts to need you, or needs you for something more (the agent changed it since you looked, a note is held for you, or a run failed); not one per note, and none when one of those goes away and another stays. A click opens the page.
  - None when the hub first loads, for a change you made yourself (an Undo that brings a page back, say), or for the page you are looking at.
  - The switch is this browser's, as the permission is: another browser, or the hub at another address, starts off. A browser has notifications only for this computer's own address (`http://127.0.0.1:4388`, `localhost`) or over HTTPS, so not at a Tailscale or local-network address over plain HTTP.
- **A window of its own.** In Chrome or Edge, open the hub at this computer's own address, then choose **Install austere-axi hub** in the browser's menu (Chrome lists it under Cast, save and share; Edge under Apps). The hub opens in its own window, review pages open inside it, and its icon in the taskbar or dock carries the count.
  - The window cannot start a stopped server. Without a service the server stops after 30 idle minutes, and the window then shows the browser's "can't reach this page". Install the service too: `austere-axi server install` ([Always on](#always-on)).
  - The app belongs to the address it was installed from. A server on another port is another app.
  - As with notifications, a browser installs it only from `http://127.0.0.1:4388` or `localhost`, or over HTTPS.

How it works: while the hub is on screen, the server pushes its pulse over an event stream (`GET /hub/api/events`), and the app reads its lists again when the pulse's `tick` has moved. The server looks for a change every 250 ms while a stream is open, so what an agent writes shows in well under a second. The tick moves when `hub.db` is written, by the server or by a command that writes it without the server (`check`, `patch`, `card post`), and when the server restarts. The pulse's `run` moves only when the server restarts.

- A hidden tab, a review page and a tab whose stream is down ask `GET /hub/api/pulse` every 5 seconds instead (`AUSTERE_AXI_PULSE_MS`; `0` turns both asking and the stream off), and take up the stream again when the hub is on screen. A browser has six connections to one address, and each review page's tab already holds one.
- Neither the stream nor asking is use: a tab left open does not keep an idle server up. Reading the lists after a change is use, as any read of the hub is.
- The top bar and the open view follow, except Settings: it is read when you open it, after a change you make there and when the server restarts (its version and the service's line are then another server's), so nothing moves under a form you are filling in. The count of people waiting for access, on the gear, does follow.
- A read of the lists that fails is tried again after 5 seconds, then after 2, 4, 8, 16 and 32 times as long again (counting answers, while the app is asking): six tries, so a change is shown late, not lost. After them the lists are read at the next change, or when you come back to the tab. A read that works ends the failure: the next one has its six tries again.
- A hidden tab asks less often, as the browser slows its timers (Chrome: about once a minute after five minutes in the background), so the count and a notification can come up to a minute late. A minimised window of the installed app is slowed the same way.
- While the server is stopped the app asks less and less often, up to once a minute (a hub on screen also tries its event stream again every 2 seconds), and reads the lists again when the server is back.

### Settings

**Settings** (`/?view=settings`) is the owner's page for this local server (hosted pages keep their own invites: `publish --invite`). The count on its gear is the people waiting for access. Every setting but Hosted pages, Notifications and Appearance has a terminal form, named on the page; commands that run things (`server install`, `adapter set`, `trigger add`) stay at a terminal.

| Section | What it does | Terminal |
|---|---|---|
| **People and access** | Waiting requests: **Approve** asks what they reach (this page, its project, or every page) and where their notes go (held or sent to the agent); **Deny**; **Block** in the request's `⋯`. Where browsers without a link may ask (every page or per project; a project's own choice wins). **New link** for a page, its project or every page (as **New link** in a review page's Share section). Unopened links: **Copy link**, **Cancel link**, **Make single-use** (old-style links). Devices: how they got in, reach, where notes go, last seen (time, address), **Notes by**, new reach, **Rename**, **Revoke**. See [Team review](team-review.md). | `share`, `share list\|revoke`, `share requests`, `share approve\|deny\|block` |
| **Network** | Addresses the server answers on (this computer, Tailscale, local network, one added at a terminal); the address to share and what set it; whether the server stays on (service, started to stay on, or stops after 30 idle minutes). **Names from Tailscale:** whether Tailscale names reviewers and lets a Tailscale login in without a link. **Local network:** switch, off by default, to also listen on one local-network address, for reviewers only; turning it on asks first, warns traffic is not encrypted, and picks the address. See [Team review](team-review.md#who-is-this-reviewer). | `server install`, `share tailscale`, `server lan` |
| **Hosted pages** | **Publish from the browser:** whether the Publish button in the panel and in every page menu may publish (locked while off; the CLI's `publish` ignores it). The first time it is read, it starts on if this machine is signed in to the hosted service (`cloud login`), else off. See [Hosted pages](hosted-pages.md). | none: `publish` works either way |
| **Review defaults** | Where a new reviewer's notes go unless a share or approval says otherwise: **Hold notes for me** (default) or **Send notes straight to the agent**. Existing reviewers keep theirs. **On pages now:** who has which page open. | `share default hold\|auto`; `share --hold\|--auto` per share |
| **Projects** | Each project's folders and open-page count, **Rename**, **Merge into** an older project of the same repository, **Forget** a folder (offered when a project has several folders or one is gone; a gone folder's pages are archived, notes kept), **Archive missing pages** (shown when a page's file is gone). | `project rename\|merge\|forget-root`, `archive --missing` |
| **Notifications** | **Notify me when a page needs me:** off by default; this browser's own switch and permission. Under it, how to install the hub as a window of its own. See [While you are not looking](#while-you-are-not-looking). | none: kept in the browser |
| **Appearance** | **Theme:** **System** (default: light or dark as the computer is set, and it switches when the computer does), **Dark** or **Light**, for the hub and your own review pages, and the pages inside them (a third-party pack's own colours stay as it sets them). It shows as you pick it. The sun or moon in the top bar switches between Light and Dark in one click and keeps it the same way (austere-cloud's hub and hosted pages have it too, and keep the choice for the signed-in visitor). Reviewers' browsers follow their own system setting; hosted pages take the visitor's choice from the service. | none: a look, not a behaviour |
| **About** | Version, state folder, port; a note when the terminal's austere-axi is newer than the server. **Cloud features**, **off by default**: `publish`, `clone`, `cloud login\|whoami`, hosted-page sync. Off: only local features; nothing reaches the hosted service; published pages stay up but do not sync; turning off asks first if there are any. Shows the service, signed-in account and published-page count, from `cloud.json` (no request). See [Hosted pages](hosted-pages.md#cloud-switch). | `server restart`, `cloud on\|off\|status` |

Routes: reads `/hub/api/settings`, `/hub/api/people`, `/hub/api/people/requests`; changes via `POST /hub/api/settings/review`, `/hub/api/settings/network` (`server lan`), `/hub/api/settings/cloud`, `/hub/api/settings/appearance` (`{theme: "system" | "dark" | "light"}`; `appearance.theme` in the read), `/hub/api/settings/hosted-pages` (whether the hub's Publish may publish; stored, first value on when this machine holds a cloud account; the CLI's `publish` ignores it), `/hub/api/people/…`, `/hub/api/projects/…`.

### Pages on austere cloud

With [cloud features](hosted-pages.md#cloud-switch) on and this machine signed in (`cloud login`), the hub also lists the pages your account has on austere cloud, so one list on this machine covers both.

- **Where:** an **On austere cloud** group under the Pages list (**Open** and **Everything**, with every project shown). A Pages row has the title, **Public** when the page is public, and when it expires.
- **What it lists:** your account's own pages that are not pages of this hub: published from another machine, or from a file this hub has never opened or checked. A page published from a file the hub knows is listed once, as that local page (open, archived or only checked), with its notes as before.
- **Opening one:** a row is a link to the page on the service (`<service>/p/<id>`) and opens in a new tab; sign in to austere cloud there if that browser has not. The hub never shows the service in a frame. To work on a page here, `austere-axi clone <id> <file>` ([Accounts](hosted-pages.md#accounts)), then open the file (`austere-axi <file>`): from then on it is a local page.
- **What it leaves out:**
  - Pages other accounts shared with yours. They are on the service's own hub, under Shared.
  - Any status, and any count of notes, unread or unanswered: the service keeps none. A row has a cloud where a local page has its status icon, and these pages are never in the Inbox or in its "needs you" count. Notes on a page published from this machine still arrive here as before.
  - Search, pins, projects and the ⋯ menu, which are for local pages.
- **When there is nothing to show:** with cloud features off, this machine signed out (or its session ended), or no such page, there is no group; in the first two cases the service is not asked. When the service does not answer, the group shows one line, "Could not reach austere cloud.", and the rest of the hub is as it was.
- **How it asks:** the hub asks the local server (`GET /hub/api/cloud/pages`), and the server asks the service with the account's token, which never reaches the browser. The hub's own lists do not wait for it. The server makes one request at a time, waits 4 s at most, and keeps an answer for 30 s and a failure for 10 s, so reading the lists again (after every change, and when you come back to the tab) does not ask the service each time. A read the hub makes by itself, because something changed on this machine ([While you are not looking](#while-you-are-not-looking)), does not ask for the cloud list at all: a tab in the background never has the server call the service.

### What the hub sends

The hub is an app over `/hub/api/` (`projects`, `pages`, `inbox`, `sidebar`, `sidebar/project/<id>?after=`, `search`, `page/<copy id>`, `notes`, `runs`, `cloud/pages`, `page/<copy id>/archive|unarchive`, `page/<copy id>/pin|unpin`, `page/<copy id>/move`, `pins/order`, `chats`, `chats/<chat id>`, `chats/<chat id>/live`, `chats/<chat id>/send|stop|settings|subchat` (POST), `page/<copy id>/hosted`, `page/<copy id>/publish`, `page/<copy id>/hosted/revoke`, `pulse`, `events`). Every hub route needs the owner's cookie from the same site: loopback alone, a reviewer's device, another site's page, or a host not on the allowlist get 403.

`GET /manifest.webmanifest` is what makes the hub installable: the app's name, `display: standalone`, a start at `/` and two icons. A browser asks for it without the cookie, so it needs none; only the owner's documents link it, and it names nothing but the app. On the local-network listener it answers 403, as every owner route does.

A page opened inside the app gets what it starts with from `GET /s/<copy id>/boot`: `{boot}` with the copy's id, title, file path, the address of its frame, and a `stamp` of the file when the page runs no code of its own. `?preload=1` (a pointer resting on a link: the app then draws a stamped page's frame out of sight, so a click shows it at once) changes nothing. It answers the owner only, from the same site: a browser holding a reviewer's device cookie is that reviewer there, even beside the owner's cookie, and gets 403 `owner only`. A copy the hub knows but no review holds yet opens as **Open** opens it; one whose file is gone answers 410 `{missing: true}`.

## Chats

Old links to the Cards view land on Inbox, and to the Mothership on Chats. A chat is a Claude Code session, one with the [plugin](install.md#claude-code-plugin) on or one the hub started ([Hub chats](#hub-chats)), read from the record Claude Code keeps of it, so reading it costs no tokens. The hub's **Chats** view (`?view=chats`) shows them, and the same reads are served at `/hub/api/chats` for the owner.

- **The Chats view:** left, the chats with a status dot (working, needs you, idle, ended) and each one's subagents nested under it; **New chat** opens a dialog (see [Hub chats](#hub-chats)); a chat started there nests its subchats under it. Middle, the chat: replies as markdown with thinking and tool calls folded, and its cards where they were posted. The newest card that waits on you is open and answerable in place, the others are one line, and an answered card folds to "Sent" while the next that waits opens. An open card also shows its [thread](cards.md#the-thread), with the result of a command you ran from it, and a note has **Done**, which folds it away, and **Send** once you leave words on its text. The chat's own record makes three more cards, with no tokens spent: a subtask (a subagent's goal, whether it is running, done, failed or stopped, its last words and a link to its chat), a to-do (the agent's task list, ticking as it works) and files changed (what one turn edited, file by file, with the diff). They ask nothing, so they are not in the Inbox. Everything / Cards only switches the words off. Right, the ticket: what austere-axi reads (status, folder, branch and commits ahead, pull requests, subagents, model, spent) above the chat's summary page in the review frame, with a tab for each other page the chat wrote; Annotate is behind the panel button in the frame's header (the frame is narrow on every screen). A subagent is read only, with no summary page. Under a hub chat is a box to write to it; a chat the plugin recorded has none. A phone steps through the list, the chat and the ticket. Where it stands is in the address (`?chat=`, `?agent=` for a subagent, and on a phone `?pane=ticket`), so the browser's Back steps back and a link opens the same place; with no chat named, a wide screen puts the most recent one there once and keeps it, and a phone shows the list.

- **What makes one:** the plugin's `SessionStart` hook registers the session under its id and tells the agent to post decisions, plans, merges and blockers as [cards](cards.md) and to keep its replies plain markdown. A `/clear` continues the same chat; a resumed or newly started session is its own. Resuming a session keeps the chat it already belongs to, one made by a `/clear` included. A session with no record, last seen at least a day ago, is forgotten when another session next starts, unless it posted a card.
- **What reaches the agent:** the owner's next message carries the answers to cards the chat posted and the new notes on pages it opened. This is best effort: notes that cannot be read in time wait for a later message, and what was handed over is handed over again if the hook runs out of time before marking it. A note another agent has already read from the same page does not arrive. An answer the agent already read with `card answer` is not repeated.
- **`GET /hub/api/chats`:** each chat's title, status (`working`, `waiting` on a card, `idle`, or `ended` once its Claude Code is gone), folder, branch and subagents, the most recently active first.
- **`GET /hub/api/chats/<id>`:** its turns, split where a card was posted and where words follow a record card, with thinking and tool calls apart from the words and the summary hook's turn as one line ([what it says](cli.md#chat-summary-pages)); then worktree, commits ahead of the default branch, the pull requests named by its records and its cards (their state is read for two weeks after the record last changed), model, and the cost Claude Code estimated. Claude Code writes that estimate when a session is cleared or ends, so a chat in its first session has none. `?agent=<id>` is one subagent's conversation, read only. It also lists `pages` (the chat's summary page first, then the other pages its sessions opened, archived ones left out) and `cards`, the cards it posted, whether or not a turn in the part read names them. A turn's `records` are the cards drawn from its tool calls (`subtask`, `todo`, `files`).
- **Limits:** this computer's sessions only, Claude Code only, the last 4 MB of each session's record. The hooks write `hub.db` themselves, so they need no server; while a server of another version holds the state dir they do nothing. Neither route writes anything.
- **Privacy:** session ids, records and chats stay on this computer: nothing here is published, exported or synced.

## Hub chats

New chat in the Chats view asks what to do, the folder, where it works (a new git worktree, the folder itself, or read only), whether the agent may start subagents (**Agent decides**, or **Only when I ask**, which starts Claude Code without its subagent tool) and the Claude Code model. It then starts one `claude -p` process per open chat with stream-json input and output, through the same code that runs agents for [runs](cli.md#runs) (Windows shims and process trees included), and resumes the session with `--resume`.

- **Turns.** What the owner writes in the box under the chat goes in as their own turn. Thinking, the answer and the tool being called stream into a line under the chat while the turn runs (`GET /hub/api/chats/<id>/live`). Stop interrupts the turn and keeps the process; a turn that ignores it ends with its process after four seconds. Words sent while a turn runs are the next turn, and the chat keeps working until both are answered. Replies are markdown.
- **Permissions.** The process runs with `--permission-prompt-tool` served by `austere-axi mcp`, so every ask Claude Code would put to the owner arrives as a card with **Allow once**, **Allow in this chat** and **Deny**; Allow in this chat covers a tool, and a Bash command only by its first word when it is one simple command: a command that chains, pipes, redirects or substitutes, one that starts with a variable assignment (`CI=1 npm test`), one with a shell comment (`# ...`), and any PowerShell, is asked each time. The card shows the call (up to 20,000 characters, then says how many more it leaves out; an answer covers the whole call), and offers **Allow in this chat** only when the call has a key as described above; a call asked each time offers **Allow once** and **Deny**. Nothing bypasses permissions; a card nobody answers within an hour is a deny, and a card closes when its turn or process ends. Read only starts in plan mode with Edit, Write, NotebookEdit and ExitPlanMode withheld, and no chat has AskUserQuestion (Claude asks in words). In a read only chat a shell command you allow on its card can still write; the card shows that command.
- **Subchats.** New subchat in the chat's header starts a linked hub chat in its own worktree cut from where its parent works, so it holds what the parent committed, which the owner can talk to. When its turn ends it posts a card to its parent with its last words, or with the error when the turn or process failed. The ticket's **Subchats** setting changes how the chat starts next; a running process keeps the one it started with, so an idle chat releases its process at once.
- **Idle and restart.** A chat with no turn for ten minutes (`AUSTERE_AXI_CHAT_IDLE_MS`) releases its process and resumes on the next words. A server restart keeps the chats listed with their record; a chat that was mid-turn when the server stopped is started again with its session resumed and told that the hub restarted, and its open permission cards are closed. Words you sent that Claude Code had not yet saved to its record (the hub keeps them until the turn ends) are sent again, so a message sent just before a restart is not lost. The server does not idle out while a chat works.
- **Hooks.** The chat-record and summary hooks are passed with `--settings`, so a hub chat needs no plugin install. With the plugin on as well, its copies of the hooks stand aside inside a hub chat, so each runs once.
- **Storage.** `hub.db` schema 26 adds `hub_chats` and `hub_chat_allow`, and 27 adds `hub_chat_words`, the words sent to a chat whose turn has not ended. Worktrees are made under `<state dir>/chat-worktrees/` on a `chat/<id>` branch from the folder's HEAD; a folder that is not in a git repository cannot be given a worktree.

## Projects and copies

A project is a name plus root folders. A page is a path inside a root, so one file in two worktrees of a repository is one page with two copies.

- A page with several copies has **Open a copy** in its ⋯ menu: a list of the other copies, labelled with the worktree's branch (or the folder name). The row's title opens the newest copy whose file is there; its tooltip has the file path.
- Notes stay with their copy.

**Finding a page's project** (no git is run). Walking up from the page's folder, the first of:

1. **A known root.** A root you assigned with `project add`, or one stored for a repository found before. A root holds every folder below it.
2. **A folder with a `.git` entry.**
   - A `.git` directory is a repository.
   - A worktree's `.git` file joins its main repository's project when git registered it (its git dir is in the repository's `worktrees/` and `<gitdir>/gitdir` points back, as `git worktree add` writes it).
   - A submodule or any other `.git` file is its own project.
   - A worktree moved by hand is its own project until `git worktree repair`; if a page was already opened from the moved folder, also run `austere-axi project forget-root <folder>` once after the repair.
   - Inside a root you assigned (`project add`), the repository or worktree joins that root's project; page paths start with the repository folder (`shop/docs/plan.html`), so repositories there stay apart and its worktrees, wherever they are, share its pages.
3. **No project.** Neither the folder the command ran in nor the page's own folder becomes a project. A page outside every root and repository has no project: the hub lists it in the inbox and Pages, never under Projects, and its hub routes report `project` as `null`. Its page is its file's absolute path. Run `project add <folder>` to give such pages a project; upgrading the hub database removes the folder projects older versions made on their own (the pages keep their notes and history).

A bare `poll` or `feedback` finds its project from its working folder the same way (a repository or an assigned root).

**Naming:** a new project takes the repository's name from the `origin` `url` in its `config` (`…/austere-axi.git` → `austere-axi`), also for bare repositories and their worktrees. No origin: the folder name without `.git` (a `.bare` folder: its parent's). A taken name gets the parent folder added: `shop (work)`. Settings › Projects and `project list` show the main root first: an assigned root, else the repository, else a worktree; the first stored of a kind.

**Two clones** of one origin that git does not tie together stay two projects. The newer one says so in the hub and `project list`: `same repository as project austere-axi: austere-axi project merge austere-axi <id>`. Nothing is merged automatically.

**Moving a page.** The owner can put a page in another project, or in "No project", with `POST /hub/api/page/<copy id>/move` (`{move: {project: <id> | null}}`; `{move: null}` removes the move). The move belongs to the page, so every copy goes with it, the page keeps its notes, history and pin, and opening or publishing any copy files it there instead of by the rules above. "No project" is a move; no move at all means the rules decide. The answer holds `previous`; sending it back as `{move: previous}` is Undo. The move follows the page when its id changes (`project add`, `forget-root`, `project merge`; a merge repoints moves to the project that stays). Limits: a move to a project that was deleted (other than by a merge) is ignored, and removing a move files the copies by the rules, so a copy whose folder is gone keeps its project.

What it finds is stored. Change it with `project`:

```sh
austere-axi project list                     # projects, main root, root counts by kind, page counts
austere-axi project list --roots             # every root folder, with its kind
austere-axi project add ~/work/plans --name plans   # assign a root (a folder with no .git, pages in subfolders; pages with no project in it join)
austere-axi project merge shop shop-clone    # the second project's roots move to the first
austere-axi project rename shop storefront   # refused if storefront exists
austere-axi project forget-root ~/old/clone  # its pages, and the project's other roots, are filed again
austere-axi project forget-root ~/gone/repo --drop  # a gone root: its pages are archived
```

- `project add` takes the pages under the new root, those with no project included. It refuses a folder inside or around another project's root (naming it; use `project merge`), and `/`, the temp folder, and home or any folder holding it. If it would take roots or pages from other projects, it lists each (name, id, pages, roots) and changes nothing until rerun with `--yes`.
- Names are never empty and never look like an id (12 hex characters). When two projects share a name, the error lists each one's id and main root.
- `forget-root` reports where pages went (`went:` each project, root, page count). A folder with a `.git` becomes a root of a new project at once (`status: found again`; the note gives the `project merge` to join back). Pages nothing else holds lose their project (`unfiled:` counts them). A gone root holding pages needs `--drop`: its copies are archived (notes kept, shown by `hub list --archived`) and stay in their project.
- `--project` (on `poll`, `feedback`, `hub list`, `hub notes`) and the hub's project link take a name, an id, or any folder a root holds.

## What the lists leave out

- Pages only `check`ed or `patch`ed, never opened for review: `hub list --all` or **Everything** shows them.
- Archived pages. `austere-axi archive <file>` puts a page away (stops taking notes, notes kept); `unarchive <file>` brings it back; `hub list --archived` shows them. Archive is per copy: other copies keep the row (without the archived copy's notes in counts); `--every-copy` archives all.
- Nothing else: a page whose file is gone stays listed, marked `missing`, with its notes. The title opens a copy that still exists; **Open a copy** in the row's ⋯ menu lists the other copies whose files exist.

## A copy whose file is gone

A `missing` copy's link (the title of a page whose every copy is gone, or a note's link in Notes) opens a page (status 410) with the path, the copy's notes and **Archive this copy** (leaves the lists, keeps notes). CLI:

- `archive <file>`: one copy.
- `archive --missing [--project p]`: every copy open for review whose file is gone (e.g. a deleted worktree).
- `reply <file>` still answers its notes; `feedback` marks its batch `missing: true`.

## History and text index

`hub.db` also holds each page's revisions (the whole program each time) and its statements as plain text with a full-text index. Filled by `patch`, `open`, `check` and the server watching a page; read by `history`, `show`, `outline`, `find`, `changes`, `decisions` ([CLI](cli.md#history-and-reuse)). `austere-axi hub reindex` rebuilds the index from files that still exist.

## Server lock

One server runs per state dir; a second refuses to start. `server.lock` holds the running server's pid and port. If that server no longer answers on the port, the lock is stale and is taken over.

## Always on

Without a service, a server a CLI command starts exits after 30 idle minutes. To keep one running, at a terminal:

```sh
npm install -g austere-axi      # a stable path for the service; npx's cache is not one
austere-axi server install      # [--port n] [--link-url https://austere.example.com] [--force] [--adopt]
austere-axi server status       # running, starting, failing to start or stopped; starts at login/boot; linger; which server answers
austere-axi server restart      # restart it (also after updating austere-axi); starts a stopped one
austere-axi server uninstall    # stop it and remove the unit
```

`server install` writes a per-user service running the installed CLI as `server --persist`, started at login, restarted on failure:

| OS | Service |
|---|---|
| Linux | systemd user unit `~/.config/systemd/user/austere-axi.service`; then `systemctl --user daemon-reload` and `systemctl --user enable --now austere-axi.service`. With linger off (default) it starts at login and stops when your last session ends (logout or last ssh connection). `loginctl enable-linger` keeps it running without a session and starts it at boot. `server install` warns when linger is off; `server status` shows `linger: on\|off`, `starts: at login\|at boot`. |
| macOS | launchd agent `~/Library/LaunchAgents/xyz.kasat.austere-axi.plist`, loaded with `launchctl bootstrap gui/<uid>`. |
| Windows | Task Scheduler task `\austere-axi-<your SID>` (one per Windows user, so each user of the machine can install their own; `whoami /user` shows the SID), registered for your user with `schtasks /Create /XML` and started with `schtasks /Run`: at your logon, as you with least privilege, no time limit, also on battery. It runs `conhost.exe --headless node %LOCALAPPDATA%\austere-axi\austere-axi-service.cjs` (no window), a launcher `server install` writes that runs the server with its settings, restarts it 5 s after it fails and gives up after 5 failures within 2 minutes (a server that ran for minutes before it failed starts a new count). |

### Install checks

- Checks the service manager answers first (`systemctl --user show-environment`; macOS `launchctl print gui/<uid>`; Windows asks Task Scheduler through `powershell.exe`). None (shell from `su`/`sudo`, a container, WSL without systemd): writes nothing, prints the command to run at login another way.
- Refuses without a terminal (an agent or a page cannot set it up).
- Refuses while a server no service started holds the state dir (`server.lock`): run `austere-axi stop` first.
- Printed commands are quoted for your shell.
- Warns when run from npx (npm may clear its cache and the service would stop starting).
- Warns when run by a node in a single-release folder (nvm's `~/.nvm/versions/node/v24.1.0/bin/node`, a tarball's `node-v24.22.3-linux-x64/bin/node`, Homebrew's `Cellar/node/24.1.0`): the next Node update removes it. If a versionless `node` leads to the same file (on `PATH`, or in `/usr/local/bin`, `/usr/bin`, `/opt/homebrew/bin`), the unit runs that link instead. `server status` repeats the warning, and says when the unit's node is gone.
- Shows what it will do and asks (y/N): the command, port, state dir, link url, and what it keeps or drops of the unit it replaces.
- If the service fails to start, or another server answers on its port within 15 s, it stops the unit, restores what was there, and says where to look (`journalctl --user -u austere-axi.service`; on macOS and Windows `server.log` in the state dir).
- Windows: what the tasks run is asked again after you answer, and only those processes are ended (each only while it is still the process Task Scheduler named, with what runs below it), so a process that took over a pid while you read the plan is left alone. A task whose definition changed while you read the plan (or one registered at the task's path meanwhile) is not replaced: install stops and changes nothing, and running it again shows the new plan. A task a command started in the meantime is stopped before the new one runs, so the server that answers is the new one's.
- Windows: if the new task started but its processes cannot be stopped, nothing else is put back: the new task and launcher stay in place, since a server may still run under them. The error names the processes and the `taskkill /F /PID …` that ends them; end them, then run `server install` (or `server uninstall`) again. If Task Scheduler stops answering instead, whether they run is unknown and the same holds, but no process can be named: get Task Scheduler answering again (a terminal in your own desktop session), then run `server install` (or `server uninstall`) again.
- `server install` and `server uninstall` refuse a unit that runs another CLI or another state dir (so a build from a checkout, with its own state dir, cannot repoint or remove your service); `--force` overrides. A unit running from npx's cache is not refused for its CLI.

### Port, link url and re-install

- `--port n`: the service's port. CLI commands on the same state dir find it without `AUSTERE_AXI_PORT` (from `server.lock` while running, from the unit while stopped). `AUSTERE_AXI_PORT`, if set, wins.
- `--link-url`: sets `AUSTERE_AXI_LINK_URL` in the unit.
- Running `server install` again changes either (omitted flags keep the installed values) and restarts the service.
- A re-install that changes the unit backs it up first (`austere-axi.service.bak`, then `.bak.1`; never overwritten).
- Lines you added (`Environment=`, `EnvironmentFile=`, `ExecStartPre=`, `ExecStartPost=`, `After=`, `Wants=`, `Requires=`) move to the drop-in `~/.config/systemd/user/austere-axi.service.d/kept.conf`, which later installs leave alone, as are your own drop-ins (`systemctl --user edit austere-axi.service`). Other changed lines are not kept; the summary names them. On macOS, extra `EnvironmentVariables` are kept; on Windows, extra variables in the launcher's `env`.

### Status and restart

- `server status` states: `running`, `starting`, `failing to start` (systemd restart loop, or gave up after 5 tries; launchd's last start exited with an error; the Windows launcher is waiting to restart the server, or gave up), `stopped`. When it starts: `at login`, `at boot` (linger on), or `not on its own` (disabled). Also the answering server's version, pid and whether a service runs it. A unit serving another state dir (`AUSTERE_AXI_STATE_DIR` elsewhere) shows as `not installed for this state dir`. On Windows, a launcher whose task was deleted, or whose task runs something else, shows as `not registered`, and starts `not on its own (not registered)`.
- `server restart` restarts the server for this state dir and waits until it answers. Under a service: restarts its unit, whatever the name (`systemctl --user reset-failed` + `restart`, `launchctl kickstart -k`, or on Windows `Stop-Process -Force` of the task's processes and those below them, each only while it is still the process Task Scheduler named, then `schtasks /End` and `schtasks /Run`: Task Scheduler's End alone leaves the server below conhost running), starting a stopped one. On Windows, a disabled task is not restarted (Task Scheduler would not start it again): the error gives the `schtasks /Change /TN … /ENABLE` that enables it. If a process the task ran cannot be ended and still runs, it stops there and names it with the `taskkill /F /PID …` that ends it; `server uninstall` then removes nothing. Without a service: stops and restarts it where it listened, with `--persist` if it had it; a CLI older than the server refuses. No server and no service: starts one.

### Service-run servers

- A service-run server never idles out and is never replaced by a CLI.
- What counts as a service is checked with systemd/launchd/Task Scheduler: the owning unit must run the austere server (a `server` command naming `austere-axi`, or the script this server runs; another project's `cli.mjs server` is not) and run this process. `npx -y austere-axi server --persist` counts too.
- Windows: a running scheduled task counts when the process it started (its `EnginePID`) is the server or one of its parents, and its command runs the austere server, directly or through the launcher `server install` writes. A task under any name counts; `server restart` restarts that task. A server asks Task Scheduler about itself only when that launcher exists and it runs with `--persist` (or `AUSTERE_AXI_PERSIST=1`), as the launcher runs it and as older versions told you to run it in a task by hand (the PowerShell query takes about a second, before the server listens); a server a CLI starts for a command does not ask.
- macOS: any agent label works; the CLI finds it via `launchctl list` (main process is the server or above it and runs the austere server), and `server restart` restarts that label. A wrapper script that neither names `austere-axi` nor `exec`s it is not recognised; stop that server with `austere-axi stop` before updating.
- No variable can fake a supervisor: a server started by hand is ordinary. A CLI checks the same before replacing any server, so a unit-run server (including your own unit) is left alone.
- After updating austere-axi, the old server keeps running and every CLI command says it needs `austere-axi server restart` (for a launchd agent whose label it cannot find: `launchctl kickstart -k gui/<uid>/<its label>`).
- A command that needs a server starts the service, not its own. If the service does not start, the error names `systemctl --user status austere-axi.service` (or `launchctl print`, or `schtasks /Query /TN \austere-axi-<your SID> /V /FO LIST`) and `austere-axi server uninstall`. On Windows, a task that is gone, or that does not run the launcher (one put back by hand), is not started: the error says so, and `server install` registers it again. Nor is a disabled task (Task Scheduler refuses to run it), and no server of the CLI's own starts in its place, since it would keep the port from the task once enabled: the error and `server status` give the `schtasks /Change /TN … /ENABLE` that enables it, or `server uninstall` removes the service.
- `austere-axi stop` stops the server; the next command that needs one starts the service again. `server uninstall` removes the service for good.
- A server started any other way is replaced by a newer CLI, which says so on stderr (`replaced server 0.11.0 (pid N) with 0.12.0 from <path>`) and starts the new one where the old one listened, with `--persist` if it had it and the old one's `AUSTERE_AXI_LINK_URL`, `AUSTERE_AXI_LINK_HOST` and `AUSTERE_AXI_ALLOWED_HOSTS`. `AUSTERE_AXI_PERSIST=1` equals `--persist`.
- While a non-service server holds the service's port, the service cannot start; `server status` and every command say: ``the service cannot start: pid N holds port P and was not started by the service. Run `austere-axi stop`.`` The unit stops trying after 5 failed starts in 2 minutes (`failed` in `systemctl --user status`); after `austere-axi stop`, the next CLI command resets and starts it.
- Health checks do not count as use: an ordinary server still idles out while probed. Nor does an open hub tab's pulse or event stream ([While you are not looking](#while-you-are-not-looking)).

### Tailscale

The server re-checks its Tailscale address every minute (`AUSTERE_AXI_TAILNET_CHECK_MS`; `0` disables). It starts listening on the tailnet when Tailscale comes up after the server, re-listens when the tailnet listener stops accepting after a Tailscale restart, and moves when the address changes. While Tailscale does not answer, it keeps what it has. A proxy pointing at the tailnet address needs no wait script or watchdog; it may answer 502 for up to a minute after Tailscale returns.

### From a unit you wrote yourself

`server install` does not replace a unit it did not write, and `server uninstall` leaves one alone. This covers `~/.config/systemd/user/austere-axi.service` and the unit running the server that holds the state dir, whatever its name. To switch to the generated unit:

```sh
austere-axi server install --adopt
```

- Shows your unit's command, port, state dir and link url, and what it keeps: the port (`--port` or `AUSTERE_AXI_PORT`) and `AUSTERE_AXI_LINK_URL` become the new unit's settings; other `Environment=`, `EnvironmentFile=`, `ExecStartPre=`, `ExecStartPost=`, `After=`, `Wants=`, `Requires=` lines go to `austere-axi.service.d/kept.conf`. Lists lines it drops (`Restart=always`, `Type=`, …).
- On yes: stops and disables your unit, moves it to `<name>.bak` beside it, installs and starts its own. On failure, your unit is moved back, enabled and started.
- A unit outside `~/.config/systemd/user` (in `/etc`, or linked) is not moved: disable it yourself (`systemctl --user disable --now <name>`) and rerun `server install`.
- Other units of yours (a watchdog timer, a wait script) are not touched.
- macOS: `--adopt` replaces a non-generated agent at `~/Library/LaunchAgents/xyz.kasat.austere-axi.plist`, keeping its `EnvironmentVariables`. Agents under other labels are not found.
- Windows: `--adopt` replaces a task named `\austere-axi` that `server install` did not write and that runs as you (the one older versions told you to create with `schtasks /Create /SC ONLOGON /TN austere-axi`; another user's is left alone), keeping its `--port`. It ends the task's processes, saves its definition beside the launcher (`%LOCALAPPDATA%\austere-axi\austere-axi-task.xml.bak`, or `.bak.1` and so on when that exists; the plan and the result's `backups` name the file), registers its own (`\austere-axi-<your SID>`) and, once that answers, deletes `\austere-axi`. To bring yours back: `austere-axi server uninstall`, then `schtasks /Create /TN austere-axi /XML "<the file it named>" /F` (that exact path, quoted, `.bak.1` and all). A server run by a task under another name is not taken over. End that task's process tree first, since `schtasks /End` alone ends only the process the task started and can leave the server below it running: `taskkill /T /F /PID <pid>`, with the pid PowerShell gives for `$s = New-Object -ComObject Schedule.Service; $s.Connect(); $s.GetFolder('\').GetTask('<name>').GetInstances(0) | ForEach-Object EnginePID`. Then end and disable the task (`schtasks /End /TN <name>`, `schtasks /Change /TN <name> /DISABLE`) and rerun `server install`. `server uninstall` leaves a task it did not write alone, and while any action of that task runs the launcher (its description edited, say), the launcher too: it removes nothing and says how to end and delete that task.

### Behind a reverse proxy

Install with the address reviewers use, and point the proxy at the port:

```sh
austere-axi server install --link-url https://austere.example.com
```

Read the [trust model](team-review.md#trust-model) first: behind a proxy on the same machine, every request looks local.
