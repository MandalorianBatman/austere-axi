# CLI reference

- Exit 2: usage error (unknown command or flag, missing argument), before anything runs. Exit 1: failure.
- `<command> --help` prints the command's flags and an example.
- Output is compact YAML for agents (`AUSTERE_AXI_FORMAT=json` for one JSON line).
- Each `poll` item carries its statement, line and source: the agent need not re-read the file.
- Agents revise with `patch` only: send changed statements, never the whole file.

## Commands

```
# Review
austere-axi                      pages + command list
austere-axi <file>               validate + register + open a review (`open <file>` is the same)   [--no-open] [--draft: open from root alone, patch the sections in]
austere-axi poll [file]          long-poll for feedback; no file: every page of this checkout   [--project p: every checkout] [--cursor n] [--agent-reply "..." | --agent-reply-file path|-] [--after n] [--timeout-ms n]
austere-axi reply <file>         post a reply without polling   --agent-reply "..." | --agent-reply-file path|-   [--cursor n]
austere-axi note <file> "text"  send a note on a page as this agent session (wakes or runs the page's agent)   [--note-file path|-]
austere-axi feedback [file]      feedback no agent has answered yet; no file: every page of this checkout   [--project p: every checkout] [--all] [--peek]
austere-axi login [file]         single-use link that signs a browser in as you (SSH, --no-open)

# Pages
austere-axi check <file>         validate the program (no browser)    [--fix] [--render: headless Chrome, text report]
austere-axi patch <file>         merge statements from stdin (reports dropped unreferenced ones)   [--from <src>#<a>[,<b>…] [--rev n]]: copy parts from another page first
austere-axi find <words>         search statement text (default: this folder's project, 8 hits): title, file, copy, statement, component, snippet, age   [--project p] [--component c] [--limit n] [--all]
austere-axi outline <file>       the page as a tree from root: name, component, first words, child count
austere-axi show <file> [statement…]   source (default) or plain text of parts   [--text|--source] [--deps] [--rev n]
austere-axi history <file>       every version, newest first, with the notes that caused each   [--statement name] [--since rev] [--limit n]
austere-axi restore <file> --rev n [statement…]   put the page or named statements back (a patch, kept as a new revision)
austere-axi changes [file]       what changed since a cursor: statements before/after, causes, replies   [--project p] [--since cursor] [--limit n]
austere-axi decisions [file]     forms submitted, buttons pressed, batches sent with Send & finish   [--project p] [--since cursor] [--limit n]
austere-axi export <file>        one self-contained HTML file, works offline, dark theme (~1.2 MB)   [--out path]
austere-axi archive <file>       remove a page from the hub's lists; it stops taking notes   [--every-copy]; unarchive <file> brings it back
austere-axi archive --missing    archive every copy whose file is gone   [--project p]

# Components
austere-axi spec [group|pack...] component reference (~5.9k tokens; groups narrow it)
austere-axi components ...       list [group] | search <words> [--group G] | show <Name…> [--pack p] | add [--trust] | remove | new [--name n] | build; `list Diagrams` is the diagram chooser
austere-axi trust list|add|remove      packs your agent may add without --trust
austere-axi registry list|add|remove   private npm registries for scopes

# Agents
austere-axi sessions list [file]   sessions that opened, patched or listened to a page; no file: the project   [--project p]   (open, patch, restore, poll, reply, note, feedback take --session <harness>:<id>)
austere-axi attach status [file] whether an agent is attached and what would stop it; no file: the project   [--project p]
austere-axi attach on|off [file] attach an agent to a page or project (user, at a terminal)   [--mode m] [--session s] [--harness h] [--model x] [--remote page|full]; attach inherit <file>
austere-axi run list [file]      runs of the attached agent; no file: the project   [--project p]; run log <id>; run stop <file> | --project p
austere-axi adapter list|command|set   how a run starts an agent: binaries, capabilities, extra arguments
austere-axi trigger list|add|remove    run a command once a project is quiet (user, at a terminal)   add --project p --on quiet:2h [--max-time 30m] -- <bin> [args…]

# Hub and projects
austere-axi hub [list|notes|open|reindex] [words]   inbox, pages by project, notes, runs, search; reindex rebuilds the text index   [--project p] [--archived] [--all] [--unanswered] [--limit n]
austere-axi project list|add|merge|rename|forget-root   projects: a name and its root folders (git repositories, folders added with add)   list [--roots]; add <dir> [--name n] [--yes]; forget-root <dir> [--drop]

# Cards
austere-axi card post --title <t>   a card for the owner's dashboard   [--kind plan|merge] [--project p] [--task k] [--body file|-] [--picture file]... [--file path]... [--detail text] [--url u] [--action label]... [--no label] [--priority 0-3] [--draft]
austere-axi card patch <id>|--task k   write sections of a draft card (see cards.md, Drafts)   [--project p | --firstmate <home>] --body file|- [--picture file]...
austere-axi card list|seen|done   cards by group, most urgent first   list [--group g] [--kind k] [--project p] [--sort attention|newest|oldest]; seen <id>... | --all; done <id>
austere-axi card answer <id>   the owner's answer to a card: action, form values, reply, notes   [--wait 30m] waits for it
austere-axi card reply --task k [--firstmate <home>] [--project p]   say something in a card's thread (a crewmate's words; never changes the card)   (--body file|- | words)
austere-axi card firstmate [<home> [--off]]   read a firstmate home's fleet ledger; no home: the homes read; card sync reads them all now
austere-axi card firstmate <home> --brief [--off]   tell its crewmates and its Mothership to post cards, or take that back
austere-axi card no-mistakes [<home>] [--off]   read the runs no-mistakes records, now and every minute
austere-axi card github [<owner/repo>...]   read the named repositories' pull requests with your gh login, now and every 3 minutes
austere-axi card github <owner/repo>... --off   stop reading the named repositories
austere-axi card sync                  read every source once now

# Sharing (tailnet)
austere-axi share <file> --as "<name>"   link for one teammate's device, claimed once   [--project <p> | --all] [--auto | --hold] [--expires <dur>]
austere-axi share list|revoke           unopened links and devices; cut one off   list [--links]
austere-axi share requests [on|off]     access requests from a page's address (off by default)   [--project <p>]
austere-axi share approve|deny|block <id>   let a browser in, refuse it, or stop it asking   approve: [--project <p> | --all] [--auto | --hold] [--as "<name>"]
austere-axi share tailscale <login> [<file>]   let a Tailscale login in on any of its devices, no link   [--project <p> | --all] [--as "<name>"] [--auto | --hold]
austere-axi share default [hold|auto]   where a new reviewer's notes go when unspecified (hold unless changed; also Settings › Review defaults)

# Hosted pages (cloud)
austere-axi cloud on|off|status         cloud features: publish, clone, cloud login, hosted-page sync (off by default; also hub Settings › About)
austere-axi cloud login|logout|whoami   your hosted-service account, owner of your hosted pages; publish and clone fail with cloud_off while cloud features are off, login_required until signed in, and help hides them
austere-axi publish <file>       hosted copy on austere.blundertech.com   [--invite <name>]... [--expires <dur>] [--unlisted | --public [--by <name>]] [--auto] [--no-presence] [--new] (no --invite with --public); also from the browser (the review page's Share section, a page's ⋯ Publish) while Settings › Hosted pages › Publish from the browser is on
austere-axi publish invites|revoke <file> [name]   list a page's invites, cut one off
austere-axi publish login <file>   single-use link that signs your browser in to your hosted page
austere-axi publish list|rm <file|id>   your hosted pages; delete one now
austere-axi clone [<id> [<file>]]   your hosted pages from any machine; one as a local, attached file

# Server
austere-axi stop                 stop the background server
austere-axi server --persist     run in the foreground, never idle out
austere-axi server [--port n] [--also-listen addr]... [--verbose]   options of a foreground server
austere-axi server install|uninstall|status|restart   always-on per-user service (systemd, launchd, Task Scheduler)   [--port n] [--link-url u] [--adopt] [--force]
austere-axi server lan [<address>|off]   also listen on one local-network address, for reviewers only; no address: list them (also Settings › Network)
austere-axi mcp                  MCP server on stdio
austere-axi chat hook start|prompt|stop   what the Claude Code plugin's hooks run (not for hand use): see Chats in Hub, and Chat summary pages
austere-axi chat permit   a hub chat's permission ask, read from stdin and answered as a card (run by Claude Code through `mcp`, not for hand use): see Hub chats in Hub
austere-axi help [command|all]   the workflow, one command's help, or every command
```

See also: Trust and private registries in [Components and packs](components-and-packs.md); MCP in [Install](install.md#mcp); hub, projects and the always-on server in [Hub](hub.md); hosted pages in [Hosted pages](hosted-pages.md).

## Review rules

**Page state**
- A registered page always takes notes. Nothing starts, ends, closes or reopens a review; `poll`, `reply`, `feedback` need only the page.
- Derived states: `listening` (a poll waits), `working` (an agent has a batch), `stale` (an agent took a batch and for 10 min has not replied, polled or changed the file), `idle`, `archived`.
- Review page labels: "Agent working (2 min)", "Took your notes 14 min ago, no reply yet", "Agent idle in omp · Send wakes it", "Agent busy in omp · notes wait for its turn" (see [Wake an idle session](#wake-an-idle-session)), and "Agent not listening" only when nothing would take a note. On a phone, the top bar's notes toggle carries the same label (its description and tooltip), and the notes sheet shows it at the top: always for a reviewer, and for the owner when the Details row's one word cannot say it.

**Polling**
- **Newest listener wins:** a new `poll` on a page answers the older one with `status: replaced`; its `next:` says to stop. No `--takeover`; a poll waits for notes or `--timeout-ms`, however many tabs are open.
- **One poll per checkout:** `poll` with no file covers every page of the current checkout (the root folder holding the current directory: repository, worktree or assigned root). `--project <dir|name|id>` covers every root of the project.
  - Any registered page takes notes while the server runs, including pages registered after the poll started.
  - Output: `scope` (`this checkout` / `every checkout of shop`) and `batches`, one per page, each with `file`, `copy` (branch or folder of its root), `final`, `items`.
- **Precedence:** page poll > checkout poll > project poll.
  - A poll that answered keeps its pages until its agent acknowledges that batch (max 10 min): a page poll's batch from every wider poll, a checkout poll's batch from the project poll.
  - A newer poll replaces only an older poll of the same scope, so agents in two worktrees never take each other's notes.
- **Coverage:** `poll`/`feedback` with no file print `scope:` and `pages: n` (open pages; archived excluded; copies counted once).
  - None: `poll` returns at once with `no page of this checkout is open` (`… of this project …` with `--project`); so does `feedback` when no page there was ever opened.
  - Opening a page prints its `project:` and a `next:` poll: bare `poll` if the current folder is in the page's checkout, else `poll --project <name>`; a page with no project gets `poll <file>`.
  - Without `.git` and outside a root assigned with `project add`, a page has no project: it is listed in the hub's inbox and Pages, not under Projects (see [Hub](hub.md)). The current folder and the page's own folder are never a project. Outside every project, a file-less `poll` or `feedback` fails (`no project holds this folder`); poll the page by file.
  - A poll whose project or root is gone (merged into another project, or the root forgotten) ends with `status: moved`; poll the project that holds the pages now.

**Feedback items**
- `poll` and `feedback` print each item by kind. An item from a reviewer, from another agent's `note` (`Agent (<harness> <short id>)`), or from the page's render check, starts with `from: <name>` (and `remote: true` from a hosted page); `feedback` adds `sent:`.
  - `annotation: <statement> (<Component>)`: `line`, `source` (first line of the statement), `within` (enclosing statements), `selection` or `excerpt`, `detail` (`part`, `row`, `column`, `rowIndex`: the row's place in the `Table` as written, from 1, however the reviewer sorted it), `note`.
  - `edit: <statement> (<Component>)`: text the reviewer changed on the page. `instruction` (put the new text in the source exactly as written), `line`, `source`, `within`, `detail`, `old`, `new`, `comment` (optional), `revision` (the page revision it was made on).
  - `action: <message>`: an `@ToAssistant` button, with `form` (each field the reviewer touched or the page pre-selected, by form name) and `context`.
  - `message: <text>`: the composer.
  - `render_error: <statement>`: `line`, `source`, `error`, `note`; sent by the owner's open review page (see Render failures below).
- Edits come from Edit, the review page's third mode beside Annotate and Pointer ([How it works](how-it-works.md#the-review-loop)): headings, paragraphs, list items, table cells, labels and button text inside a named statement. Code blocks, diffs, file trees, charts and diagrams are not editable. Refused on the page: a change that empties the block or changes nothing, over 20,000 characters, or a block whose text another block of the same statement and part also has.
- A reviewer's edit waits for the owner like any of their notes (unless `--auto`). One with no valid target or an empty new text is dropped. A hosted page offers Edit only when the service speaks sync v3 ([Sync protocol](sync-protocol.md#versioning-and-compatibility)); there it arrives as an `annotation` with `edit`, and reaches `poll` as an `edit` item.

**Cursor and acknowledgement**
- Every note is written to `hub.db` in the state dir (`~/.austere-axi` by default) before the page is told it was sent: it survives a crash or restart. Notes sent while no agent listens wait for the next poll.
- `poll` prints a `cursor`. Note seqs are one database-wide counter; a project poll's cursor is the highest seq it returned.
- `--cursor n` (on `poll` or `reply`), or any reply, acknowledges every note up to `n` that a poll handed over. A reply without a cursor acknowledges what the last poll handed over, also after a server restart. When the replying session is known (detected, or `--session`), a reply without a cursor neither acknowledges nor closes a note last handed to another session (its poll, its wake or its `feedback`): that session answers it. The server keeps who was handed what in memory: after a restart, such a reply acknowledges and closes as before.
- Never acknowledges an undelivered note: one skipped by `--after k` comes back (at-least-once). Without acknowledgement, `poll` returns the same feedback again. `--after n` replays from any point.
- Replies are per page: `reply <file> --cursor n` or `--agent-reply` after patching each file, then `poll --cursor n`. `--agent-reply` on a project poll is a usage error.
- `feedback <file>` returns unanswered notes from any day; reading acknowledges them, `reply` marks them answered. With no file it reads every page of the checkout (or `--project`). `--peek` acknowledges nothing.

**Done**
- **Done** (empty batch) or **Send & finish** (composer notes) marks a batch: `poll` returns `final: true` (`feedback` shows it only on Send & finish).
- The agent applies it and replies; on a project poll it keeps polling while another page it opened is in review, else stops and continues in chat.
- The page still takes notes; later ones wait for the next `poll`, across restarts. A Done is not counted as a note awaiting an answer.

**Hand the page to an agent**
- **Copy agent prompt** (owner only) in the `⋯` menu, and under the composer while no agent listens ("Saved. The agent gets them the next time it checks."), copies a prompt: the file, the published address if any, and the loop: `poll --project <name>`, `patch`, `reply`.
- A page with no project, or whose project or checkout an agent already polls, gets `poll <file>` instead.
- Holds no owner key, token or invite link. Works on another machine with the file at the same path and your `cloud.json`.
- The composer's button is hidden while an agent is attached (the panel's **Agent** row): a note starts a run.

**Archive**
- `archive <file>` (or **Archive page** in `⋯`): leaves the hub's lists and stops taking notes (`/send` answers 409). `unarchive <file>` / **Unarchive page** restores both.
- Applied by the running server, so open pages update at once. `open` leaves an archived page archived and prints `status: archived`. While archived, the frame stays in Pointer; Annotate and Edit are off.
- One copy per worktree; `archive <file>` archives that copy only. Prints `copy:`, `unanswered:` (kept, excluded from hub counts) and `still_open:` (each with unanswered notes). The hub row stays and opens a remaining copy.
- `--every-copy` archives every copy. On the page, **Archive page** asks first; with other copies open it offers **Archive this copy** or **Archive every copy** and lists the copies that stay open. Failures show on the page.
- `poll <file>` on an archived page still returns notes queued before archiving; then answers at once with `status: archived` and a `next:` to stop (unarchive only if the user asks). A waiting poll gets the same when the page is archived.

**Missing files**
- A copy whose file is gone keeps its notes. `feedback` (no file) marks its batch `missing: true`; `reply <file>` and `archive <file>` work without the file (an unknown path says `no such file`).
- `archive --missing [--project p]` archives every such copy and prints how many, and how many notes were unanswered; those stay (`feedback` shows `archived: true`).

**Images**
- An `Image` src relative to the page (png, jpg, gif, webp, svg, avif) loads in review for the owner and invited reviewers; `export` inlines it as a data URI.
- Only regular files in the page's own folder; never dotfiles or links leaving it. `export` skips images over 10 MB; unreadable files stay as written and are named in `notices`.

**Render failures**
- Unknown or throwing components: the owner's open review page sends them as a "Render check" note, once per revision; `poll` returns `render_error` items. No open review tab, nothing sent. On a page with third-party packs nothing is sent on its own: the owner queues the error with **Queue fix**.
- `check --render <file>`: headless Chrome (installed Chrome, Chromium, Edge, or `CHROME_PATH`) at 1280 and 390 px, each tab in turn; prints render errors and statements causing horizontal scroll, as text. Agents run it only when the user asks.

**Draft pages**
- `open --draft <file>` opens a long page before its sections exist: the file holds only `root = Stack([intro, risks, rollout])`. A name the page does not define yet is pending, not an error: the output prints `check: ok so far (n statements)` (or the usual check when something else is wrong), `pending:` with the names in the order to write them (depth-first: the section being written before the next one), and a `next:` naming the first.
- The reviewer sees a placeholder for each pending section. Each `patch` adds one section with every statement it uses (a statement sent before its parent is dropped), and the page fills in live. Once nothing is pending, `poll`.
- No draft state is kept: a pending name is a name not written yet. `patch` prints `pending:` and `next:` on any page that has one; `check` still reports it as an `unresolved` error. A defined name the parser cannot resolve (a statement that contains itself) stays an error in a draft.

## History and reuse

hub.db keeps every version of every page, whole, and every statement as plain text. Nothing is written into the project.

- **Revisions:** a patch, a watched edit, an edit found on open/check (made with no server), or a restore makes the next revision of that copy (numbered from 1). Unchanged programs make none. `patch` first records the current page, so a never-opened page keeps its pre-patch version.
- **Cause:** a revision names the notes delivered and unanswered when made, or inside an attached run, that run's notes (`run:` id). `by:` is the agent session.
- **`history <file>`:** revisions with statements changed/removed, the first causing note (80 chars), and copy origins. `--statement name`: revisions that changed it; `--since rev`: later ones.
- **`show <file> --rev n [statement…]`** reads one revision. **`restore <file> --rev n [statement…]`** writes it back via patch (a named part brings what it needs) as a new revision. Already matching: `status: unchanged`.
- **`outline <file>`:** tree from `root`; each named statement once, with component, first 8 words, count of direct named children. Diagram, table and form parts are counted, not listed (use `show <file> <statement> --deps`). Reads the file; no server needed.
- **`show --text`:** plain text — table as Markdown, diagram as nodes and `a → b (label)` edges, diff as file names with +/− counts, form as labels and options, chart as labels and series names. References are not followed; enumerations and field names are not text.
- **`changes [file] [--project p] --since <cursor>`:** revisions after global revision id `cursor`, oldest first: page and copy, statements before/after as text, causing notes, agent reply. Prints `cursor:`.
- **`decisions`:** same, over the owner's forms and buttons (with values) and Send & finish batches; cursor is a note `seq`. Both default to the current folder's project.
- **`find <words>`:** SQLite FTS5, best first, each word a prefix match; if no page has every word, matches any. Without FTS5, falls back to `LIKE` (`search: LIKE …`).
  - A page in several worktrees is one hit; max 3 hits per page. Archived pages and missing-file copies excluded unless `--all`.
  - Last line: `reuse: austere-axi patch <file> --from <page>#<statement>`.
  - `hub reindex` rebuilds the index from existing files (missing-file copies lose index rows, not revisions).
- **`patch <file> --from <src>#<a>[,<b>…] [--rev n]`** (repeatable): copies those statements and everything they reference (from the file, or revision `n`), then merges stdin, which may reference them. Unreferenced statements are dropped (`dropped:`).
  - A name clash renames the incoming statement (`flow` → `flow2`) and its references; `renamed:` reports it, and stdin must use the new name.
  - Pack components print the `check --fix` hint. A copy, not an include.
  - Origins kept (`statement_origins`): `outline` marks `← page#statement`, `history` lists it.
- **`similar:`:** the first `open` of a page lists up to 3 non-archived pages of its project with similar title or card heading (two meaningful words shared, or all of the shorter's), with file and age. Never blocks. `--help` says to run `find` first.
- **Review page (owner):** returning to a page changed while hidden shows "2 revisions since you last looked", with an outline of changes. **History…** in `⋯`, or the panel's **Versions** row, lists revisions (time, how, agent, note); picking one outlines it. A part's annotate popover has **History (n)**: that statement's versions, each earlier one with **Restore this version**.
- `/s/:id/history`, `/s/:id/viewed`, `/s/:id/restore` are owner-only: reviewers get 403; a foreign `Origin` is refused.
- MCP tools map 1:1: `find`, `outline`, `show` (`plain_text` = `--text`), `history` (`limit`), `restore`, `changes`, `decisions`, `patch` (`from`, `rev`).

## Agent sessions

- **Detection:** `open`, `patch`, `restore`, `poll`, `reply`, `note`, `feedback` read the session from the environment only:

| Harness | Variable |
|---|---|
| omp | `PI_SESSION_ID` (and `PI_SESSION_FILE`) |
| Copilot CLI | `COPILOT_AGENT_SESSION_ID` |
| OpenCode | `OPENCODE_SESSION_ID` (set by the austere-axi OpenCode plugin) |
| dsh | `DSH_SESSION_ID` |
| Claude Code | `CLAUDE_CODE_SESSION_ID` |

- Codex sets none: a Codex session is known from the runs that start it, or from `--session codex:<id>`.
- `--session <harness>:<id>` names it otherwise (`omp`, `copilot`, `opencode`, `dsh`, `claude`, `codex`; malformed exits 2). Nothing searches for sessions.
- **Output line:** `session: omp 1a2b3c registered` (last six characters of the id) or `session: "not detected (attach: new only)"`.
- **Roles:** first session to `open`/`patch` a copy is `author`; later different sessions are `editor`. `poll`, `reply`, `feedback` make a `listener` (every project page for project-wide calls). Repeats only update the time. A run's own commands take no role.
- **Liveness:** registering records the pid and start time of the harness process among the command's parents (`/proc` on Linux, `ps` on macOS and the BSDs). `sessions list` shows `alive`, `exited`, or `unknown` (none found; always on Windows).
- **`sessions list [file]`:** harness, short id, role, last seen, liveness; no file: the current folder's project or `--project`. Reads hub.db; no server needed.
- **Privacy:** session ids stay in `hub.db`, run logs (`<state>/runs/<id>.log`, which may name full ids, e.g. in `session_unknown`) and the folder names of [chat summary pages](#chat-summary-pages) (`<state>/chats/<id>/`). Never in `publish`, `export`, hosted sync or printed links. Check run logs before sharing them.

## Chat summary pages

With the [Claude Code plugin](install.md#claude-code-plugin) and the `austere-axi` command installed, each [chat](hub.md#chats) has a summary page at `<state dir>/chats/<chat id>/summary.html` (a Claude Code session, and those a `/clear` continued it in; the id is the first session's): Goal, Decided, Open and Next, written by the agent, and annotatable like any page.

The plugin's Stop hook (`austere-axi chat hook stop`) holds a turn once, to have the agent write or patch that page, when since the last turn:

- it is the chat's first turn;
- the chat posted or patched a card (`card post`, `card patch`), or one of its cards was answered; or
- the repository in the chat's folder changed: HEAD, `git status`, the diff, or an untracked file.

Otherwise the turn ends and costs nothing. It never holds a turn twice, and never a subagent or an [attached run](#runs). When no server is running, or it does not answer within 2 s, the turn ends and the change is picked up later. The hook starts no server. What it remembers is kept beside the page, not in the hub.

The chat shows the held turn as one line, read from the calls that open or write the page until the next prompt, and what they answered:

- **Updated the summary:** a call wrote the page (`austere-axi patch`, its MCP tool, or a file edit).
- **Summary update refused:** a call to open or write the page was denied, or failed, and none wrote it.
- **Updating the summary:** the turn is still working and may still write the page.
- **Summary not updated:** none of those calls wrote it, such as when the agent found the page still right.

The line reads those calls, not the page. A page written another way, such as a shell redirect or a relative path after `cd`, reads Summary not updated, and a `patch` followed in the same call by a command that fails reads Summary update refused.

## Wake an idle session

With the omp, Copilot CLI or OpenCode extension loaded, an owner's note starts the next turn of the session that wrote, edited or listened to the page, if open and idle. No poll needed. Never interrupts a running turn. `poll` and attach work unchanged.

```
omp -e "$(npm root -g)/austere-axi/dist/harness/omp.js"                                         one omp session
ln -s "$(npm root -g)/austere-axi/dist/harness/omp.js" ~/.omp/agent/extensions/austere-wake.js   every omp session
ln -s "$(npm root -g)/austere-axi/dist/harness/copilot" ~/.copilot/extensions/austere-wake       every Copilot CLI session
ln -s "$(npm root -g)/austere-axi/dist/harness/opencode.js" ~/.config/opencode/plugins/austere-wake.js   every OpenCode session
```

- **Copilot CLI:** extensions are experimental: start `copilot --experimental` once or `/settings experimental on` (saves `"experimental": true` in `~/.copilot/settings.json`). Works in interactive and `-p` sessions, not `copilot --acp`. Wake turns show as automation (`source: "automation-austere-axi"`), not as the owner.
- **OpenCode:** plugin in `plugins/*.js` under `~/.config/opencode/` or a project's `.opencode/`; works in the TUI and `opencode serve` (many sessions). Sets `OPENCODE_SESSION_ID` for the bash tool (root session for subagents). OpenCode picks agent and model as for any prompt. OpenCode 2 not required. A session resumed in a new process is checked at its first turn there.
- **Idle sessions without a page:** nothing happens. At session start the extension reads `server.lock` and `owner.key`, verifies the server via `/api/health`, asks once for a role. No role or server: it stops, re-checking only after a turn that ran `austere-axi`. It never starts a server, writes a file or registers a session.
- **With a role:** checks idleness every second (omp: idle, nothing queued; Copilot: until `session.idle`, which waits for background shells and sub-agents; OpenCode: `session.status`, subagents keep the root busy). After 2 idle seconds it waits on `wake-poll` (50 s, repeated); a starting turn drops the wait.
  - On owner notes it starts a turn and answers `wake-ack`. If the session turned busy or the harness refused, notes are `released` and come again after the turn.
  - Unreachable server: retries with back-off; gives up after 6 failures until the session runs `austere-axi` again.
- **Turn prompt:** file, waiting note count, and `feedback`, `patch`, `reply --cursor <n>`. Never note text (untrusted); the agent reads it with `feedback`.
- **Which notes:** those the owner sent or released. Not for pages an agent polls, archived pages, pages published or shared with `--auto`, or pages an attached run is answering.
- **Once:** one client claims a page's notes at a time (60 s claim). A delivered wake counts as a listener: it cancels an unstarted attached run.
- **Review page:** "Agent idle in omp · Send wakes it" while a client waits; "Agent busy in omp · notes wait for its turn" during a turn (while its process runs, or 15 min if unknown); "Queued · agent busy" under a waiting note; "Delivered to omp 14:02" under a delivered one. Copilot/OpenCode show `copilot`/`opencode`.
- **Routes** (owner key required, as for all `/api/*`; a waiting client does not keep an idle server up):
  - `POST /api/sessions/<harness>:<id>/wake-poll` `{client, timeoutMs}` → `no_role`, `idle` (`timeoutMs` 0), `timeout`, `interrupted`, or `wake` `{claim, prompt, pages}`.
  - `POST /api/sessions/<harness>:<id>/wake-ack` `{client, claim, outcome: delivered|released}`.
- **Limits:** claims are in server memory; a restart between wake and `feedback` can wake once more. Notes a page poll left untaken reach a waiting session within 50 s. Claude Code and Codex have no client yet: a Claude Code session runs `poll` as a background job instead (it wakes when the job ends), and a closed session of either is resumed by an attached run.

## Notes between agent sessions

An agent session hands work to the agent of another page with `note`:

```
austere-axi note ../api/plan.html "The client now sends ids as strings; update the schema section."
austere-axi note ../api/plan.html --note-file -      the note on stdin
```

- The note goes where the owner's would: a poll on the page, else the page's idle session (woken), else its attached run.
- It is released as it is sent, like the owner's, and signed `Agent (<harness> <short id>)`. It needs the sending session (detected, or `--session <harness>:<id>`), and is refused without one. A run started for another page cannot send one here. Which session sent it is kept apart in `hub.db`, never shown. Reviewers cannot take a name starting with `Agent (`, and a hosted note signed like one is shown quoted.
- The session that sent it is never handed it: not woken by it, not given it by its own poll (a poll of its session does not hold a page while that note is unread), and not resumed by a run for it. Nor does its `feedback` show it, or its reply close it, and a run that resumes or forks that session leaves it too, as does any session that came from it (a run's fork you resume yourself, say). So a note on its own page waits for another agent. While it is unread, that session's wakes, polls and `feedback` of the page give it the notes before it, and none of the notes after it (`feedback` then reports `status: waiting`).
- Words and `--note-file` together are refused, as are a note over 20,000 characters and a note on an archived page.
- An attached run it starts uses your grant, as a run from your own note does: the sending agent already runs as you on this machine.
- Runs per page per hour (`runsPerHour`) bound two agents that keep noting each other's pages.

## Adapters

An adapter turns a run (notes on an attached page) into one harness command. `adapter list` works anywhere, read-only; `adapter set` needs a terminal.

```
austere-axi adapter list                                   per harness: bin, found (path or false), same/fork/new, model, max_cost, extra_args, write_grant
austere-axi adapter command <name> [--model m]             command a new run would use (bin, args incl. extra arguments and limits, env; prompt on stdin), for programs that start the harness themselves
austere-axi adapter set omp --extra-args "--approval-mode yolo"   arguments appended to every omp run ("" clears)
austere-axi adapter set copilot --extra-args "--allow-all"        same for Copilot CLI
austere-axi adapter set claude --extra-args "--allowedTools Bash(austere-axi:*)"   same for Claude Code (only the CLI's own commands)
austere-axi adapter set codex --extra-args "-c sandbox_mode=danger-full-access"    same for Codex (its sandbox blocks the CLI)
austere-axi adapter set opencode --extra-args "--auto"                            same for OpenCode
austere-axi adapter set <name> --command "<bin> <args…>"          command adapter: fixed binary and args, new session only ("" removes)
```

| Harness | Command | Session | Limits |
|---|---|---|---|
| `omp` | `omp -p --mode json --wait-async`, `--model` if chosen | `--resume <id>` (same), `--fork <id>` (fork), none (new) | `--max-cost` |
| `copilot` | `copilot --no-ask-user --output-format json`, always `--model` (default `auto`) | `--resume=<id>` (same), `--session-id <minted UUID>` (new); no fork (refused) | `--max-ai-credits` |
| `claude` | `claude -p --output-format stream-json --verbose`, `--model` if chosen; a resume runs in the session's own folder | `--resume <id>` (same; `--fork-session` added when the session may be open), `--resume <id> --fork-session` (fork), `--session-id <minted UUID>` (new) | `--max-budget-usd` (`maxCost`; a `page`-profile run gets 2 when `maxCost` is unset) |
| `codex` | `codex exec --json --skip-git-repo-check -`, `--model` if chosen | `codex exec resume <id>` (same), none (new); no fork (refused) | none |
| `opencode` | `opencode run --format json`, `--model` if chosen; a resume runs in the session's own folder | `--session <id>` (same), `--session <id> --fork` (fork), none (new) | none |

- Prompt always on stdin from a 0600 file, never argv. No wall-clock flag; the run timeout applies.
- **No write permission by default:** without a grant, the harnesses deny `austere-axi patch` and still exit 0. Grant once at a terminal: `adapter set omp --extra-args "--approval-mode yolo"`, `adapter set copilot --extra-args "--allow-all"` (or `--allow-tool 'shell(austere-axi:*)'`), `adapter set claude --extra-args "--allowedTools Bash(austere-axi:*)"` (or `Bash`, `--permission-mode bypassPermissions`), `adapter set codex --extra-args "-c sandbox_mode=danger-full-access"` (or `--dangerously-bypass-approvals-and-sandbox`), `adapter set opencode --extra-args "--auto"`. Cursor has no adapter: its CLI's arguments are not verified here; set one up as a command adapter (`adapter set cursor --command "…"`, new sessions only). `write_grant` shows it; command adapters always count as granted.
- **Terminal only:** `adapter set` without a terminal exits 2, changes nothing, prints the command to run. `--extra-args`/`--command` are split like a shell line (quotes, backslashes), without variable or glob expansion.
- **Names:** a command adapter cannot take a harness's name. One set as `claude`, `codex` or `opencode` before those were harnesses keeps running as set until `adapter set <name> --command ""` removes it; the harness then takes over.
- **Settings:** `<state>/adapters.json` (0600) only; same-named files elsewhere are ignored.
- **Missing binary:** not an error; capabilities read `no: <bin> not found on PATH`.

## Runs

With attach on (see [Attach](#attach)), an owner's note, an agent's `note`, or a held note the owner releases, starts the page's harness headless; it uses `feedback`, `patch`, `reply`. A reviewer's note starts nothing until released. If an agent polls the page (directly or via project), the note goes to the poll; an arriving poll cancels an unstarted run. A hosted note reaches an attached, published page with no review page open: the service rings this machine over its [device channel](sync-protocol.md#device-channel) (a service without the channel: the page keeps its own socket open).

```
austere-axi run list [file] [--project p]   status, reason, harness, mode, note seqs, duration; no file: the project
austere-axi run log <id>                    stdout/stderr and why it ended
austere-axi run stop <file>                 kill the page's running run and its tree (without a server, also a crashed server's leftover run)
austere-axi run stop --project p            end the project's trigger runs
```

- **Start:** `debounceMs` (5 s) after the owner's last note. One run per page; notes during a run make the next run. Max `maxConcurrent` (2) per machine; others `queued`.
- **Session:** mode `same`/`fork`/`new`; session `author` (the page's writer, followed to its newest continuation).
  - No session registered: `new`. A harness's first `new` session is kept; later `new` runs continue from it (a Claude Code session that may still be open is forked). Command adapters: always new.
  - `same` (or resumed `new`) waits as `waiting_for_session` (announced once) while the session's process runs or another page's run uses it; rechecked every second, every `recheckMs`, and on poll.
  - Liveness `unknown`: not resumed; fails `session_unknown`; choose fork or new.
  - Claude Code: a session that may be open (its process runs, or liveness `unknown`) is forked (`--resume <id> --fork-session`) instead of waited for: `claude -p --resume` of an open session would write into it. Only this server's own run on it is waited for. The fork is recorded as the session's continuation, so `author` follows to it (and forks it in turn, its liveness being `unknown`); a session chosen by id stays the next run's target, forked again only while it may be open.
- **Statuses:** `queued`, `waiting_for_session`, `running`, `done`, `failed`, `stopped`, `interrupted`. `done` only when every note was replied to.
- **Reasons:** `no_reply` (exit 0 without reply, e.g. no write grant), `exit`, `timeout`, `cost_cap` (omp exit 3, Claude Code budget), `session_in_use` (Copilot), `stopped`, `session_unknown`, `unsupported` (Copilot or Codex fork), `unavailable` (no adapter or binary), `rate_limit`, `auto_conflict`, `config` (malformed `attach.json`/`adapters.json`); `profile` (hosted notes, `page` profile, a harness that cannot be limited to austere-axi's commands), `cloud_off` (cloud features are off: hosted notes wait for them, and a run takes only the notes before the first); ended before start: `listener`, `answered`, `attach_off`.
- Failed runs leave notes unanswered and are not retried. The review page sees each run change, with the last 20 log lines on failure; a run refused before it started, or held by `cloud off`, reads "Agent run did not start".
- **Reads:** a run's `feedback` and `reply` name the run (`AUSTERE_AXI_RUN_ID`), and the server keeps them to the notes it was started for: a note that arrives during the run waits for the next run, which chooses its own profile. A run does not poll (refused) and works on its own page only: `feedback`, `reply`, `note`, `patch` and `restore` of another page are refused.
- **Environment:** 0600 prompt file on stdin (path, three commands, seq to acknowledge; no note text; deleted after). Working directory: page's root (else its folder). Server env plus `AUSTERE_AXI_RUN_ID`, `AUSTERE_AXI_RUN_PAGE` (the page; `patch` and `restore` refuse another), `AUSTERE_AXI_RUN_ISOLATED` (a fresh-session run: its commands name no session), `AUSTERE_AXI_STATE_DIR`, `AUSTERE_AXI_PORT`, and on Windows `MSYS=noglob`; `<state>/runs/bin` first on `PATH` (this server's CLI). Never the owner key.
- **Logs:** `<state>/runs/<id>.log`, 0600, stdout+stderr, 1 MB cap, deleted after 30 days.
- **Time limit:** after `maxMinutes` the process tree is killed (SIGTERM, SIGKILL 5 s later; `taskkill /T /F` on Windows). `run stop` and the review page's stop do so at once.
- **Restart:** a stopping server kills runs (waits for their trees) and leaves rows `running`. The next server kills leftovers, marks rows `interrupted`, requeues each once (a second interruption stays `interrupted`; the next owner note starts a run reading all notes).
  - Unconfirmable leftovers (no start time, unreadable process table, process group still present) are not killed; the row stays `running`, blocking new runs; `run stop` leaves it (says why without a server) and ends the row once the process is gone.
  - Windows: `tasklist` image name decides: the spawned binary is killed with its tree; another program means pid reuse, row ends; `tasklist` failure keeps `running`.
- **Attach vs `--auto`:** runs read only owner-sent or released notes. `publish --auto` and `share --auto` refuse while attach is on; runs refuse (`auto_conflict`) on pages published or shared with `--auto`, or while a note let through by a since-revoked `--auto` invite is unanswered (answer or discard it).
- **Windows:** npm-installed harnesses run via their `.cmd` shim (`PATHEXT` only) through `cmd.exe /d /s /c`, arguments quoted; prompt still on stdin.

`<state>/attach.json` (owner-written, state dir only; keys optional; a value above max makes it malformed):

| Key | Default | Max | |
|---|---|---|---|
| `maxMinutes` | `15` | `1440` | wall clock per run |
| `runsPerHour` | `12` | `1000` | runs per page per hour; next fails `rate_limit` |
| `maxConcurrent` | `2` | `16` | runs at once on the machine |
| `debounceMs` | `5000` | `3600000` | wait after the owner's last note |
| `recheckMs` | `30000` | `3600000` | how often a waiting run rechecks |
| `maxCost` | | | omp `--max-cost`, Claude Code `--max-budget-usd` (dollars) |
| `maxAiCredits` | | | Copilot `--max-ai-credits` |

## Triggers

A trigger runs a command once a project has been quiet.

```
austere-axi trigger add --project shop --on quiet:2h [--max-time 30m] -- ./scripts/nightly-report.sh
austere-axi trigger list
austere-axi trigger remove <id>
```

- **Terminal only:** `add`/`remove` without a terminal exit 2, change nothing, print the command. `<state>/triggers.json` (0600) is read only from the state dir; never from projects, pages or notes. Agents may `trigger list` and read runs.
- **When:** once `<duration>` (`quiet:90s`, `quiet:30m`, `quiet:2h`, `quiet:1d`) passes after the project's last revision or note, the command runs once: no shell, in the project's first folder, server env plus `AUSTERE_AXI_RUN_ID`, `AUSTERE_AXI_PROJECT`, `AUSTERE_AXI_CHANGES_CURSOR` (prior cursor, for `changes --since`); `austere-axi` on `PATH` is this server's CLI. Never the owner key. Because it names a run, the command's own `poll` is refused, as a page run's is: it reads with `feedback` or `changes`. Its commands give its agent session no role on the pages they touch (`session:` says so).
- **Activity:** counted from when the trigger was added. Activity during a run makes exactly one more run once quiet again. A restart-interrupted run returns its cursor, so it reruns.
- **Runs:** listed in `run list --project p` (`trigger: <id>`, cursor range); `run log <id>`; `run stop --project p`. Same log rules (1 MB, 0600, 30 days), `maxTime` (else `maxMinutes`), `runsPerHour` (per trigger), `maxConcurrent`. Statuses: `done`, `failed` (`exit`, `timeout`, `rate_limit`, `unavailable`), `stopped`, `interrupted`.
- **Needs a server:** a server with triggers never idles out; with no server nothing runs (`server install` keeps one).

## Attach

Whether an owner's note starts an agent on a page (see [Attach an agent](attach.md)). Page setting, else project default, else off.

```
austere-axi attach status [file] [--project p]          setting and its source, mode, resumed session, harness, model, remote profile, last run, warnings
austere-axi attach on [file] [--mode m] [--session s] [--harness h] [--model x] [--remote page|full]   turn on for the page (no file: current folder's project, or --project)
austere-axi attach off [file]                            turn off for the page (or project)
austere-axi attach inherit <file>                        page reverts to project default
```

- **`attach status`:** read-only, no server needed; agents may run it (MCP `attach_status`). `warnings`: harness without write grant (with the granting `adapter set` command), binary not on `PATH`, unsupported mode, `same` session with unknown process, a Claude Code `same` run that will fork a session that may be open, hosted notes on a published page whose harness the `page` profile cannot limit (they fail `profile`), page published or shared with `--auto`.
- **User only:** `on`/`off`/`inherit` without a terminal exit 2, change nothing, print the command. Also from the review page: the panel's **Agent** row. No MCP tool. With a server, changes show in open review tabs at once.
- **Fields** (omitted fields keep their value):
  - `--mode same|fork|new` (default `same`)
  - `--session author|<id>` (default `author`; or short/full id from `sessions list`)
  - `--harness omp|copilot|claude|codex|opencode|<command adapter>` (default the project's, else omp)
  - `--model` (default the harness's own; `""` clears)
  - `--remote`: what a run that hosted notes started may do: `page` (default; only `austere-axi feedback|patch|reply` on the page, Claude Code only) or `full` (the harness's write grant). See [Runs from hosted notes](attach.md#runs-from-hosted-notes)
- **Refused** (nothing written): leaving a page published or shared with `--auto` attached (`attach on`, `inherit` onto an on default, `attach on --project` while it inherits), or a mode the harness cannot run (Copilot or Codex fork).

## Environment

| Variable | Default | |
|---|---|---|
| `AUSTERE_AXI_PORT` | port in the state dir's `server.lock` while running, else the installed service's, else `4388` | server port |
| `AUSTERE_AXI_STATE_DIR` | `~/.austere-axi` | pages and notes (`hub.db`), owner key, server log (mode 0700 on macOS and Linux) |
| `AUSTERE_AXI_NO_OPEN` | | `1` = never open a browser |
| `TERMINAL` | | Linux: the terminal [Run in Terminal](cards.md#run-in-terminal) opens, read by the server |
| `AUSTERE_AXI_HOST` | | extra bind address, in place of the Tailscale one (`0.0.0.0`, `::` and `*` are ignored) |
| `AUSTERE_AXI_NO_TAILSCALE` | | `1` = ignore Tailscale (no tailnet listener, no `tailscale whois`) |
| `AUSTERE_AXI_FORMAT` | | `json` = one JSON line per command instead of YAML (same fields) |
| `AUSTERE_AXI_TAILNET_CHECK_MS` | `60000` | how often to re-ask Tailscale for the address; `0` disables |
| `AUSTERE_AXI_LINK_HOST` | | host in the printed remote link (`http://<host>:<port>`) |
| `AUSTERE_AXI_LINK_URL` | | full origin of the printed remote link, e.g. `https://austere.example.com` behind a TLS proxy; host accepted without `ALLOWED_HOSTS`; letters, digits, dots, hyphens, underscores, or bracketed IPv6 only |
| `AUSTERE_AXI_ALLOWED_HOSTS` | | extra `Host` headers to accept (reverse proxy) |
| `AUSTERE_AXI_IDLE_TIMEOUT_MS` | `1800000` | idle shutdown; `0` disables |
| `AUSTERE_AXI_PERSIST` | | `1` = never idle out (as `server --persist`) |
| `AUSTERE_AXI_PULSE_MS` | `5000` | how often the hub asks whether its lists changed while it has no event stream (a hidden tab, a review page); `0` = never, and no stream either ([Hub](hub.md#while-you-are-not-looking)) |
| `AUSTERE_AXI_CHAT_IDLE_MS` | `600000` | how long a [hub chat](hub.md#hub-chats) may sit idle before its Claude Code process is released (the next words resume it) |
| `AUSTERE_AXI_CARD_POLL_MS` | `15000` | how often the server reads the firstmate homes added with `card firstmate` ([Cards](cards.md#firstmate)): the inbox each time, the snapshot every fourth. A ledger that changed size is also read within half a second, whatever this says |
| `AUSTERE_AXI_TRIGGER_POLL_MS` | `15000` | how often the server checks whether a project has gone quiet for a [trigger](#triggers) |
| `AUSTERE_AXI_NO_PR_STATUS` | | `1` = never ask `gh` about the pull requests cards name ([Cards](cards.md#the-pull-requests-status-line)) |
| `AUSTERE_AXI_PROJECT_REFRESH_MS` | `30000` | how often a waiting project `poll` rechecks for pages joined from another process (`project merge`) |
| `AUSTERE_AXI_PAGE_HOLD_MS` | `600000` | how long a page poll's unacknowledged batch keeps the page out of the project `poll`; `0` disables |
| `AUSTERE_AXI_STALE_WORKING_MS` | `600000` | quiet time before a page with taken notes reads `stale`; `0` disables |
| `AUSTERE_AXI_NPM_REGISTRY` | `npm_config_registry`, else npmjs | registry for `components add`/`search`, except scopes mapped with `registry add` |
| `AUSTERE_AXI_CLOUD_URL` | `https://austere.blundertech.com` | hosted service that `publish`, `clone`, `cloud login` and sync use once `cloud on` (self-hosting, tests) |
| `AUSTERE_AXI_CLOUD_PAGES_KEEP_MS` | `30000` | how long the server keeps the service's list of your account's pages for the hub ([Pages on austere cloud](hub.md#pages-on-austere-cloud)); a failure is kept a third as long; `0` asks on every read |
| `AUSTERE_AXI_CLOUD_PAGES_WAIT_MS` | `4000` | how long the hub waits for that list, and the service has to answer it |
| `AUSTERE_AXI_SYNC_RETRY_MS` | `1000` | first reconnect wait to a hosted page (doubles up to 60 s) and to the device channel (up to 5 min) |
| `CHROME_PATH` | installed Chrome, Chromium or Edge | browser for `check --render` and the preview image of `publish --public` |

- **Dev checkout:** running from an austere-axi checkout (`node src/cli/main.ts`, or `dist/cli.mjs` in a git checkout) with `AUSTERE_AXI_STATE_DIR` unset uses `<checkout>/.dev/state` and a port in 4400–4899 derived from the path, and says so on stderr. Setting `AUSTERE_AXI_STATE_DIR` restores the `4388` default port.
- **Schema version:** hub.db records it. Commands that open it without the server (`hub list`, `hub notes`, `project …`, `archive`, file-less `poll`/`feedback`, and the index updates of `check`/`patch`) leave it alone while another version holds the state dir: readers open read-only or refuse if the schema is older than theirs; writers refuse. The error names the holder's version, pid and port.
