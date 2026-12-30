# Home page (the hub)

The home page is one list of every page you open for review. It says what needs you, which agent chat made each page, and how to open that chat again. Behind it is `~/.austere-axi/hub.db` (SQLite), which commands call the hub: every page you open, `check` or `patch`, and its notes. It has no on/off switch; it is there whenever the server runs. The server starts when needed and stops after 30 idle minutes (to keep it running, see [Always on](#always-on)).

```sh
austere-axi hub open    # http://127.0.0.1:4388/, signed in: the list, search, settings
austere-axi hub list    # the same pages, for an agent: [words] [--project p] [--archived] [--all] [--limit n]
austere-axi hub notes   # every note, for an agent: [words] [--project p] [--unanswered] [--limit n]
```

- `hub list` and `hub notes` show 40 and say `40 of 45 pages shown` when there are more; `--limit n` shows more.
- `hub open` starts a browser unless `AUSTERE_AXI_NO_OPEN=1` (a machine with no screen); then it prints the url and how to sign in.
- `hub on`, `hub off` and `hub status` exit 2 and point at `hub open`.

## The list

Pages come in three parts, newest change first in each:

1. **Needs you.** The row says why:
   - **Asks you something:** the page has a form, or a button that answers the agent, and you have not answered since the page last changed.
   - **2 notes to release:** a teammate's notes wait for you.
   - **New:** you have not opened it yet.
   - **Changed:** the agent changed it since you last had it open.
2. **Waiting for an agent.** Your notes no agent has answered: **unanswered**, or **with an agent** when one is listening.
3. **Everything else**, under the day it last changed.

After an update from 0.46.0 or older, only the pages it listed under "Needs you" start there; the others move up when they next change.

Each row has:

- **The page**, by its title. It opens the review page.
- **The chat that wrote it:** its name, the agent and the folder it started in. A chat without a title goes by its first message when that is one short line, else by when it started: "Untitled chat, 26 Dec 02:30". Click the name to see every page that chat made or last wrote; **Chat: … ×** above the list takes the filter off. When several chats worked on a page, the last one that wrote it is shown. A page no known chat wrote says "Unknown chat".
- **Its project**, empty for a page with none, and when it last changed: a new version, a note or a reply. Opening a page or a `check` that finds nothing new is no change.
- **Copy command** copies the command that opens the chat again, in the folder it started in. Paste it in a terminal; austere runs nothing itself. When the browser refuses to copy, it shows the command, selected. The button is there only while the chat's own file still is; Claude Code also needs the folder. For omp and Codex, when the folder is gone, the command opens the chat in the folder your terminal is in. [Agent sessions](cli.md#agent-sessions) says which agents it works for.
- **⋯**, the page's menu, in this order; only what applies is shown:
  - **Open**, **Open a copy** (the page in another worktree), **Copy link**, **Share…** (opens the page at its Share section).
  - **Move to project…**: every project, "No project" and **New project…**, which asks for a name; the page's own is checked.
  - **Archive**: puts the page away; its notes are kept.

Moving and archiving offer **Undo**. **Archived**, above the list, shows the pages put away; **Unarchive** in the menu brings one back. When pages have files that are gone, the foot of the list offers to archive them all.

**Project** above the list shows one project's pages, or the pages with none. Filters are in the address (`/?project=<id>`, `/?chat=<id>`, `/?archived=1`), so back and bookmarks work. The addresses of the screens older versions had (`/pages`, `/notes`, `/inbox`, `/projects`) lead to the list.

### Search

**Ctrl+K** (**⌘K**), or the search button at the top, on the list and on every review page (there also inside the page and the composer, and **Go to page…** in `⋯`). One search finds:

- **pages** by title, path, project or the name of their chat;
- **text inside pages**: the page opens with that part outlined.

Before you type it lists the pages you opened lately.

### From a review page

Owner only; a reviewer's page has none of this. The list and your review pages are one app: `/s/<id>` opens it at that page, and going to another page swaps only the page, without a reload. A reviewer opening the same address gets the review page alone.

- **←** at the left of the top bar goes back to the list. The **project ›** before the title goes to that project's pages (not on a phone).
- **Chat** in the panel names the chat and copies its command, as the list does.
- **⋯** has the row's items without Open (Copy link reads **Copy review link**, Archive **Archive page**), **Copy file path**, then the page's own: Go to page…, Next page with unanswered notes, Copy agent prompt, History…, Reload page and Download standalone HTML. A reviewer's ⋯ has only Reload page.
- **Move** beside the panel's Project does the same as Move to project….

### While you are not looking

The list keeps itself current: a few seconds after an agent opens or changes a page or a note arrives, it shows it, with no reload.

- **The count.** The tab's title starts with the number of pages under "Needs you": `(2) Pages · austere-axi`. On a review page too: `(2) Checkout plan · austere`.
- **Notifications**, off until you switch them on: **Settings → Notifications → Notify me when a page needs me**. The browser asks for its permission from that switch and from nowhere else.
  - One notification when a page starts to need you, or needs you for something more (the agent changed it since you looked, or a note is held for you); not one per note, and none when one of those goes away and another stays. A click opens the page.
  - None when the list first loads, for a change you made yourself (an Undo that brings a page back, say), or for the page you are looking at.
  - The switch is this browser's, as the permission is: another browser, or austere at another address, starts off. A browser has notifications only for this computer's own address (`http://127.0.0.1:4388`, `localhost`) or over HTTPS, so not at a Tailscale or local-network address over plain HTTP.
- **A window of its own.** In Chrome or Edge, open the list at this computer's own address, then choose **Install austere-axi hub** in the browser's menu (Chrome lists it under Cast, save and share; Edge under Apps). It opens in its own window, review pages open inside it, and its icon in the taskbar or dock carries the count.
  - The window cannot start a stopped server. Without a service the server stops after 30 idle minutes, and the window then shows the browser's "can't reach this page". Install the service too: `austere-axi server install` ([Always on](#always-on)).
  - The app belongs to the address it was installed from. A server on another port is another app.
  - As with notifications, a browser installs it only from `http://127.0.0.1:4388` or `localhost`, or over HTTPS.

How it works: while a tab or the window is open, the app asks `GET /hub/api/pulse` every 5 seconds (`AUSTERE_AXI_PULSE_MS`; `0` turns it off) and reads its lists again when the answer's `tick` has moved. The tick moves when `hub.db` is written, by the server or by a command that writes it without the server (`check`, `patch`), and when the server restarts. The answer's `run` moves only when the server restarts.

- Asking is not use: a tab left open does not keep an idle server up. Reading the list after a change is use, as any read of it is.
- The list follows; Settings does not: it is read when you open it, after a change you make there and when the server restarts (its version and the service's line are then another server's), so nothing moves under a form you are filling in. The count of people waiting for access, on the Settings link, does follow.
- A read of the lists that fails is tried again at the next answer, then after 2, 4, 8, 16 and 32 more: six tries, so a change is shown late, not lost. After them the lists are read at the next change, or when you come back to the tab. A read that works ends the failure: the next one has its six tries again.
- A hidden tab asks less often, as the browser slows its timers (Chrome: about once a minute after five minutes in the background), so the count and a notification can come up to a minute late. A minimised window of the installed app is slowed the same way.
- While the server is stopped the app asks less and less often, up to once a minute, and reads the lists again when the server is back.

### Settings

**Settings** (`/?view=settings`) is the owner's page for this local server. The number on its link is the people waiting for access. Every setting but Notifications and Theme has a terminal form; commands that run things (`server install`) stay at a terminal.

| Section | What it does | Terminal |
|---|---|---|
| **People and access** | Waiting requests: **Approve** asks what they reach (this page, its project, or every page) and where their notes go (held or sent to the agent); **Deny**; **Block** in the request's `⋯`. Unopened links: **Copy link**, **Cancel link**, **Make single-use** (old-style links). Devices: how they got in, reach, where notes go, last seen (time, address), new reach, **Rename**, **Revoke**. **On pages now:** who has which page open. Where browsers without a link may ask (every page, or **One project at a time**; a project's own choice wins). Where a new reviewer's notes go unless a share or approval says otherwise: **Hold notes for me** (default) or **Send notes straight to the agent**; existing reviewers keep theirs. A new link is made on the page itself, in its Share section. See [Team review](team-review.md). | `share`, `share list\|revoke`, `share requests`, `share approve\|deny\|block`, `share default hold\|auto` |
| **Network** | Addresses the server answers on (this computer, Tailscale, local network, one added at a terminal); the address to share and what set it; whether the server stays on (service, started to stay on, or stops after 30 idle minutes). **Names from Tailscale:** whether Tailscale names reviewers and lets a Tailscale login in without a link. **Local network:** switch, off by default, to also listen on one local-network address, for reviewers only; turning it on asks first, warns traffic is not encrypted, and picks the address. See [Team review](team-review.md#who-is-this-reviewer). | `server install`, `share tailscale`, `server lan` |
| **Notifications** | **Notify me when a page needs me:** off by default; this browser's own switch and permission. Under it, how to install austere as a window of its own. See [While you are not looking](#while-you-are-not-looking). | none: kept in the browser |
| **Theme** | **System** (default: light or dark as the computer is set, and it switches when the computer does), **Dark** or **Light**, for the list and your own review pages, and the pages inside them (a third-party pack's own colours stay as it sets them). It shows as you pick it. Reviewers' browsers follow their own system setting. | none: a look, not a behaviour |

The foot has the version and the data folder, and a note when the terminal's austere-axi is newer than the server (`server restart` updates it). Projects are renamed, merged and given folders at the terminal: [`project`](#projects-and-copies).

Routes: reads `/hub/api/settings`, `/hub/api/people`, `/hub/api/people/requests`; changes via `POST /hub/api/settings/review`, `/hub/api/settings/network` (`server lan`), `/hub/api/settings/appearance` (`{theme: "system" | "dark" | "light"}`; `appearance.theme` in the read), `/hub/api/people/…`.

### What the home page sends

It is an app over `/hub/api/` (`pages?view=open|archived`, `search?q=`, `page/<copy id>`, `page/<copy id>/archive|unarchive`, `page/<copy id>/move`, `archive-missing`, `pulse`, and Settings' routes). Every one needs the owner's cookie from the same site: loopback alone, a reviewer's device, another site's page, or a host not on the allowlist get 403. The chat's name, folder and command are in these answers only; nothing a reviewer's browser gets carries them.

`GET /manifest.webmanifest` is what makes the home page installable: the app's name, `display: standalone`, a start at `/` and two icons. A browser asks for it without the cookie, so it needs none; only the owner's documents link it, and it names nothing but the app. On the local-network listener it answers 403, as every owner route does.

A page opened inside the app gets what it starts with from `GET /s/<copy id>/boot`: `{boot}` with the copy's id, title, file path, the address of its frame, and a `stamp` of the file when the page runs no code of its own. `?preload=1` (a pointer resting on a link: the app then draws a stamped page's frame out of sight, so a click shows it at once) changes nothing. It answers the owner only, from the same site: a browser holding a reviewer's device cookie is that reviewer there, even beside the owner's cookie, and gets 403 `owner only`. A copy the hub knows but no review holds yet opens as **Open** opens it; one whose file is gone answers 410 `{missing: true}`.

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
3. **No project.** Neither the folder the command ran in nor the page's own folder becomes a project. A page outside every root and repository has no project: its page is its file's absolute path. The list then files it under the repository the first chat that wrote it started in, for you to find it by; that gives no teammate access to it (`--project` shares follow the rules above). With no such chat either, or a repository in the temporary folder, the list shows no project. Run `project add <folder>` to give such pages a project; upgrading the hub database removes the folder projects older versions made on their own (the pages keep their notes and history).

A bare `poll` or `feedback` finds its project from its working folder the same way (a repository or an assigned root).

**Naming:** a new project takes the repository's name from the `origin` `url` in its `config` (`…/austere-axi.git` → `austere-axi`), also for bare repositories and their worktrees. No origin: the folder name without `.git` (a `.bare` folder: its parent's). A taken name gets the parent folder added: `shop (work)`. `project list` shows the main root first: an assigned root, else the repository, else a worktree; the first stored of a kind.

**Two clones** of one origin that git does not tie together stay two projects. The newer one says so in `project list`: `same repository as project austere-axi: austere-axi project merge austere-axi <id>`. Nothing is merged automatically.

**Moving a page.** The owner can put a page in another project, or in "No project", with `POST /hub/api/page/<copy id>/move` (`{move: {project: <id> | null}}`; `{move: {name: "<name>"}}` for a new project (a name that is taken is refused); `{move: null}` removes the move). The move belongs to the page, so every copy goes with it, the page keeps its notes and history, and opening any copy files it there instead of by the rules above. "No project" is a move; no move at all means the rules decide. The answer holds `previous`; sending it back as `{move: previous}` is Undo, with `name` set to the answer's `previous_name` when there is one: a project with no folder may be gone by then, and is made again. The move follows the page when its id changes (`project add`, `forget-root`, `project merge`; a merge repoints moves to the project that stays). A project made by name has no folder: it holds the pages moved to it, and leaves the list with the last of them. Limits: a move to a project that was deleted (other than by a merge) is ignored, and removing a move files the copies by the rules, so a copy whose folder is gone keeps its project.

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
- `--project` (on `poll`, `feedback`, `hub list`, `hub notes`) take a name, an id, or any folder a root holds.

## What the lists leave out

- Pages only `check`ed or `patch`ed, never opened for review: `hub list --all` shows them.
- Archived pages. `austere-axi archive <file>` puts a page away (stops taking notes, notes kept); `unarchive <file>` brings it back; `hub list --archived` shows them. Archive is per copy: other copies keep the row (without the archived copy's notes in counts); `--every-copy` archives all.
- Nothing else: a page whose file is gone stays listed, marked `missing`, with its notes. It has the status "File is gone" when no copy is left. The title opens a copy that still exists; **Open a copy** in the row's ⋯ menu lists the other copies whose files exist.

## A copy whose file is gone

A `missing` copy's link (the title of a page whose every copy is gone) opens a page (status 410) with the path, the copy's notes and **Archive this copy** (leaves the lists, keeps notes). CLI:

- `archive <file>`: one copy.
- `archive --missing [--project p]`: every copy open for review whose file is gone (e.g. a deleted worktree).
- `reply <file>` still answers its notes; `feedback` marks its batch `missing: true`.

## History and text index

`hub.db` also holds each page's revisions (the whole program each time) and its statements as plain text with a full-text index. Filled by `patch`, `open`, `check` and the server watching a page; read by `history`, `show`, `outline`, `find`, `changes`, `decisions` ([CLI](cli.md#history-and-search)). `austere-axi hub reindex` rebuilds the index from files that still exist.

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
- Health checks do not count as use: an ordinary server still idles out while probed. Nor does an open tab's pulse ([While you are not looking](#while-you-are-not-looking)).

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
