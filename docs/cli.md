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
austere-axi note <file> "text"  send a note on a page as this agent session (wakes the page's idle agent)   [--note-file path|-]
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

# Hub and projects
austere-axi hub [list|notes|open|reindex] [words]   inbox, pages by project, notes, search; reindex rebuilds the text index   [--project p] [--archived] [--all] [--unanswered] [--limit n]
austere-axi project list|add|merge|rename|forget-root   projects: a name and its root folders (git repositories, folders added with add)   list [--roots]; add <dir> [--name n] [--yes]; forget-root <dir> [--drop]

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
- **Cause:** a revision names the notes delivered and unanswered when made. `by:` is the agent session.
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

- Codex sets none: name a Codex session with `--session codex:<id>`.
- `--session <harness>:<id>` names it otherwise (`omp`, `copilot`, `opencode`, `dsh`, `claude`, `codex`; malformed exits 2). Nothing searches for sessions.
- **Output line:** `session: omp 1a2b3c registered` (last six characters of the id) or `session: "not detected"`.
- **Roles:** first session to `open`/`patch` a copy is `author`; later different sessions are `editor`. `poll`, `reply`, `feedback` make a `listener` (every project page for project-wide calls). Repeats only update the time.
- **Liveness:** registering records the pid and start time of the harness process among the command's parents (`/proc` on Linux, `ps` on macOS and the BSDs). `sessions list` shows `alive`, `exited`, or `unknown` (none found; always on Windows).
- **`sessions list [file]`:** harness, short id, role, last seen, liveness; no file: the current folder's project or `--project`. Reads hub.db; no server needed.
- **Privacy:** session ids stay in `hub.db`. Never in `publish`, `export`, hosted sync or printed links.

## Wake an idle session

With the omp, Copilot CLI or OpenCode extension loaded, an owner's note starts the next turn of the session that wrote, edited or listened to the page, if open and idle. No poll needed. Never interrupts a running turn. `poll` works unchanged.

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
- **Which notes:** those the owner sent or released. Not for pages an agent polls, archived pages, or pages published or shared with `--auto`.
- **Once:** one client claims a page's notes at a time (60 s claim).
- **Review page:** "Agent idle in omp · Send wakes it" while a client waits; "Agent busy in omp · notes wait for its turn" during a turn (while its process runs, or 15 min if unknown); "Queued · agent busy" under a waiting note; "Delivered to omp 14:02" under a delivered one. Copilot/OpenCode show `copilot`/`opencode`.
- **Routes** (owner key required, as for all `/api/*`; a waiting client does not keep an idle server up):
  - `POST /api/sessions/<harness>:<id>/wake-poll` `{client, timeoutMs}` → `no_role`, `idle` (`timeoutMs` 0), `timeout`, `interrupted`, or `wake` `{claim, prompt, pages}`.
  - `POST /api/sessions/<harness>:<id>/wake-ack` `{client, claim, outcome: delivered|released}`.
- **Limits:** claims are in server memory; a restart between wake and `feedback` can wake once more. Notes a page poll left untaken reach a waiting session within 50 s. Claude Code and Codex have no client yet: a Claude Code session runs `poll` as a background job instead (it wakes when the job ends).

## Notes between agent sessions

An agent session hands work to the agent of another page with `note`:

```
austere-axi note ../api/plan.html "The client now sends ids as strings; update the schema section."
austere-axi note ../api/plan.html --note-file -      the note on stdin
```

- The note goes where the owner's would: a poll on the page, else the page's idle session (woken), else it waits for the next poll or `feedback`.
- It is released as it is sent, like the owner's, and signed `Agent (<harness> <short id>)`. It needs the sending session (detected, or `--session <harness>:<id>`), and is refused without one. Which session sent it is kept apart in `hub.db`, never shown. Reviewers cannot take a name starting with `Agent (`, and a hosted note signed like one is shown quoted.
- The session that sent it is never handed it: not woken by it, not given it by its own poll (a poll of its session does not hold a page while that note is unread). Nor does its `feedback` show it, or its reply close it. So a note on its own page waits for another agent. While it is unread, that session's wakes, polls and `feedback` of the page give it the notes before it, and none of the notes after it (`feedback` then reports `status: waiting`).
- Words and `--note-file` together are refused, as are a note over 20,000 characters and a note on an archived page.

## Environment

| Variable | Default | |
|---|---|---|
| `AUSTERE_AXI_PORT` | port in the state dir's `server.lock` while running, else the installed service's, else `4388` | server port |
| `AUSTERE_AXI_STATE_DIR` | `~/.austere-axi` | pages and notes (`hub.db`), owner key, server log (mode 0700 on macOS and Linux) |
| `AUSTERE_AXI_NO_OPEN` | | `1` = never open a browser |
| `AUSTERE_AXI_HOST` | | extra bind address, in place of the Tailscale one (`0.0.0.0`, `::` and `*` are ignored) |
| `AUSTERE_AXI_NO_TAILSCALE` | | `1` = ignore Tailscale (no tailnet listener, no `tailscale whois`) |
| `AUSTERE_AXI_FORMAT` | | `json` = one JSON line per command instead of YAML (same fields) |
| `AUSTERE_AXI_TAILNET_CHECK_MS` | `60000` | how often to re-ask Tailscale for the address; `0` disables |
| `AUSTERE_AXI_LINK_HOST` | | host in the printed remote link (`http://<host>:<port>`) |
| `AUSTERE_AXI_LINK_URL` | | full origin of the printed remote link, e.g. `https://austere.example.com` behind a TLS proxy; host accepted without `ALLOWED_HOSTS`; letters, digits, dots, hyphens, underscores, or bracketed IPv6 only |
| `AUSTERE_AXI_ALLOWED_HOSTS` | | extra `Host` headers to accept (reverse proxy) |
| `AUSTERE_AXI_IDLE_TIMEOUT_MS` | `1800000` | idle shutdown; `0` disables |
| `AUSTERE_AXI_PERSIST` | | `1` = never idle out (as `server --persist`) |
| `AUSTERE_AXI_PULSE_MS` | `5000` | how often an open hub tab asks whether its lists changed ([Hub](hub.md#while-you-are-not-looking)); `0` = never |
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
