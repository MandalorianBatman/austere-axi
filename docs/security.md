# Security

## Binding

The server binds to loopback, plus the Tailscale IP when Tailscale is up, plus one local-network address when switched on (`server lan`, Settings › Network; off by default). Never all interfaces.

## Owner

**Loopback is not the owner.** Other OS users can reach loopback; the owner key (`owner.key`) proves ownership.

- **API:** `/api/*` answers only loopback callers sending the owner key, and refuses browser requests. `/api/health` needs no key; it proves the server holds the key with an HMAC of its port and the CLI's nonce, so the CLI never talks to, or hands the key to, another program on its port.
- **Browser sign-in:** the CLI gets a single-use login code from the server and opens the page with it; the server swaps it for the owner cookie and strips it from the address bar. A code works once, for 60 seconds. Another local user reading it from the process list in that window can use it first; your browser then shows "used already" and `austere-axi login` issues a new one. The cookie lasts 30 days from the last page you opened, and its name is derived from the owner key, so another austere-axi server on the same host (a second state dir, a checkout's dev server) keeps its own sign-in instead of replacing this one. Signing in on `127.0.0.1` does not sign in `localhost` or the Tailscale address: each host is its own browser cookie.
- **Opening a link:** the CLI starts a browser only for `http(s)` links, and hands the link to the system as one argument, never through a shell (macOS `open`, Linux `xdg-open`, Windows `rundll32 url.dll,FileProtocolHandler`). Nothing in a link runs as a command; that covers the sign-in link `cloud login` gets from the service.
- **Starting programs on Windows:** Windows looks for a program named without a path in the working directory before `PATH`, and the CLI runs in project folders (the server it starts keeps that folder). So the CLI and the server name every program they start by its full path: Windows' own (`taskkill`, `tasklist`, `schtasks`, `powershell.exe`, `cmd.exe`, `rundll32`) from `%SystemRoot%\System32`, and `tailscale`, `gh` (the GitHub card source and the pull request status line) and agent binaries from the folders `PATH` names by a full path (`C:\...`, `\\host\share\...`); a relative `PATH` entry (`.`, `node_modules\.bin`) is skipped. A program of one of those names in a project's folder is not started. A path you wrote yourself (`trigger add`, `adapter set`) is still read from the project. What an agent run or a trigger's command starts in turn is not the server's to name: it works in the project's folder with your environment, and an agent installed as an npm `.cmd` shim starts `node` through `cmd.exe`, which looks in that folder first. `NoDefaultCurrentDirectoryInExePath=1` in your environment switches that lookup off for everything; the server sets it itself only for the questions it asks an agent binary (`--version`, `omp models`). macOS and Linux look a name up in `PATH` only, as written.
- **The key** never appears on a command line. The only output carrying it is the phone link `open` prints when Tailscale is up (see [How it works](how-it-works.md)); keep it private.
- **Other browsers:** a printed `url` works in a browser that already has the cookie. Otherwise (SSH with a forwarded port, `--no-open`, a second browser) run `austere-axi login [file]` and open its link.
- **Owner cookie** is an HMAC of the key, not the key. Browsers share `127.0.0.1` cookies across ports, so a program on another local port your browser visits can read it and open your pages and the hub as you, but cannot call `/api/*`.

## Files

- macOS and Linux: the state dir is set to mode 0700 on every run; new files in it (`owner.key`, `server.log`, `hub.db` with every note) are 0600. Files created by older versions keep their mode, behind the 0700 dir.
- Windows: file modes do not apply; only your user profile's permissions protect the state dir, the hosted-service tokens in `cloud.json` included.

## Requests

- `Host` headers must be on an allowlist (DNS-rebinding defense).
- State-changing browser routes refuse a foreign `Origin`. So do the reads that carry the owner's data: the hub's (`/hub/api/`) and a page's boot (`/s/<id>/boot`, with the file path and the frame's token).
- **The owner's review page** (`/s/<id>`) is the hub's app opened at that page; a reviewer gets the review page alone. A page's boot answers the owner only: a browser holding a reviewer's device cookie is that reviewer, even beside the owner's cookie.
- **Share links** are random, claimed by one browser, and expire unopened. Claiming swaps the link for a fresh device secret in an `HttpOnly` cookie; `hub.db` keeps only its hash. Tokens and secrets stay out of the log. A device reaches only its page, project or all pages, and can only read and add notes (text edits included, held for you like notes unless that device's notes go straight to the agent). See [Team review](team-review.md).
- **Access requests** are off until the owner turns them on (per project or every page). An unknown browser sees a name form, never the page's title or content. Approval binds the asking browser (a pending secret in an `HttpOnly` cookie, hashed in `hub.db`), not its address or name. Limits: 5 requests per address per hour, 50 waiting.
- **Who a reviewer is.** Addresses and hostnames are shown as evidence only, never let anyone in. On the Tailscale listener only, the server asks `tailscale whois` about the connection's remote address (never a `Tailscale-User-*` or `X-Forwarded-For` header) and gets a login backed by the device key. Tagged devices, or a missing/failing `tailscale`, are unknown. A login you let in (`share tailscale`) works over Tailscale only; a device cookie seen over Tailscale belongs to that login from then on. See [Team review](team-review.md#who-is-this-reviewer).
- **Publishing from the browser** (Publish on the review page) is the owner's only, from the same site, and refused while Settings › Hosted pages is off. It needs cloud features on and a signed-in account, as `publish` does; with cloud features off nothing reaches the hosted service.
- **Your account's pages in the hub** (`/hub/api/cloud/pages`, [Pages on austere cloud](hub.md#pages-on-austere-cloud)) are the owner's only, from the same site. The local server asks the hosted service with the account's token; the answer holds titles, expiry dates and links the server builds from the service's address, never the token or a link the service sent. With cloud features off or no account, nothing is asked.
- **The local-network listener serves reviewers only**, over plain HTTP others on the network can read. Owner sign-in, the owner key link, the owner cookie (also cleared), the hub and `/api/*` answer 403 there; no owner-key link points at it.
- Files are served only from the page's own directory, never dotfiles.

## Who can see a page on my network

| Where | Who |
|---|---|
| This computer | You and reviewers' devices. Other OS users reach loopback but without `owner.key` are not you. |
| Tailscale | You, devices and logins you let in. Others: 403, or (requests on) a request form with no page content. |
| Local network | Nobody until switched on; then devices you let in, over unencrypted HTTP. Never you. |
| HTTPS behind your proxy (`AUSTERE_AXI_LINK_URL`) | You and devices you let in; Tailscale names nobody. |

## Hosted notes and agent runs

- **The hosted-service account is trusted to send you notes.** Anyone signed in as it (or anyone who controls the service) can send or release notes as you on your hosted pages and start runs on every machine where the page is attached ([Attach](attach.md)). What such a run may do is decided on your machine, never by the service.
- **By default it may do little:** a run that hosted notes started gets the `page` profile: only `austere-axi feedback`, `patch` and `reply` on that page, with a $2 spending cap on Claude Code (unless `attach.json` sets `maxCost`, which then applies). Other harnesses cannot be held to that, so their runs from hosted notes fail with `profile`. `full` gives such runs your harness's write grant; only you set it, at a terminal or on your own review page.
- **A run reads only what it was started for.** A hosted note that arrives while a run from your own note works is not given to that run; it waits for a run with its own profile. A run works on its own page only, and does not poll.
- **A `page` run keeps to itself:** it starts a fresh session, so it sees none of your sessions' history and later runs do not resume what it read.
- **The profile holds only the runs attach starts.** A hosted note is a note like any other: a session that polls the page, or is woken for it, reads it with that session's own permissions, whether the page is attached or not, and even while cloud features are off (`cloud off` stops new hosted notes and queued runs, not a session reading notes that already came in). Have only sessions you would trust with a reviewer's words listen on hosted pages.
- **A note from another agent session** (`note`) starts runs with your grant, as your own note does: that session already runs as you. `runsPerHour` in `attach.json` bounds two agents that keep noting each other's pages.
- **What leaves the machine:** the device channel (one connection from this machine to your account, open while cloud features are on and you are signed in) tells the service a random id for this machine, its name (the computer's host name by default, which often holds your own name; shown only to you on your hosted pages; `name` in `device.json` in the state dir changes it: the CLI writes that file, with a random `id`, the first time the channel opens, and reads the name each time the channel opens, so edit it there and turn cloud features off and on again), the CLI's version, which of your published pages are attached, and whether it is online. Session ids, run logs and local notes do not.
- **To stop it on this machine:** `austere-axi cloud off` (or Settings › About). Queued runs from hosted notes then do not start (hosted notes wait, and a run takes only your notes before the first of them) and no new hosted note comes in; a running one keeps going until it ends or you press Stop. Revoking this machine's device on the service closes only its device channel: pages you attached then fetch their notes over their own connection, so use `cloud off`.

## First mate

The [First mate](first-mate.md) is off until you turn it on. It adds the following:

- **Rights.** Its crew are coding agents that run as you: they read and change files and run commands in your projects, and nothing sandboxes them.
- **Sign-ins.** Subscription sign-ins and API keys are stored by the core under the state directory, sealed with the operating system's credential store where it has one.
- **Who reaches it.** The hub asks it through one route, `POST /hub/api/core/invoke`, which the owner alone may call, from the hub's own origin, and only for a fixed list of requests. Reviewers and the local-network listener cannot.
- **Its cards** draw in a sandboxed frame without `allow-same-origin`, under a policy that loads nothing from the network.

## Page sandbox

- Pages (and their packs) run in a sandboxed iframe without same-origin access.
- Page files are served with `Content-Security-Policy: sandbox`, so a page in a popup or its own tab stays sandboxed.
- In review, new-window links open only if external `http(s):` or `mailto:`. Other popups stay sandboxed.

## Card pictures

The pictures of a card (`card post --picture`, [Cards](cards.md#pictures)) are copied into `hub.db`, under the state dir's permissions, and are never published. A card body is drawn in a sandboxed frame without same-origin access, which sends no cookie, so the frame of a card with pictures is addressed by a token: `/hub/card/<id>/a/<token>/`, derived from the owner key and the card's id. Only the owner's signed-in browser is given it (by a redirect from `/hub/card/<id>`). It opens that card's page and, by name, the pictures of the body that page shows, nothing else: where the cards on one pull request show as one and the shown card borrows another's body, they are that other card's pictures. A name is looked up in the database, never read as a path, and is served as PNG, JPEG or WebP with `nosniff`. The token is fixed for a card, as a page's frame token is for a page: whoever has the address can read the card's page and pictures, those of later posts included, for as long as the card and the owner key last; the local-network listener refuses it like the rest of the hub.

The picture viewer is the hub's own, outside the frame. A frame only names the pictures; the hub opens an address it names only when it is on this server and under that card's own `/hub/card/<id>/a/<token>/`, so a body cannot make the hub's page load anything else.

## Run in Terminal

A card's step can carry a command an agent wrote. [Run in Terminal](cards.md#run-in-terminal) lets the owner run it, so read it first: it runs as you, with your shell's rights, and Return in the terminal is the last check.

- **Who can ask:** `POST /hub/api/cards/<id>/terminal` takes the owner's cookie, on a connection accepted on loopback, with a loopback `Host`, an `Origin` header of the server's own and no forwarding header. The local-network and Tailscale listeners refuse it. The card's sandboxed frame cannot call it: it asks the hub page, which acts only while your click is fresh. A program that holds the owner key, or has read the owner cookie, can call the route without a click, so a window you did not ask for is not yours: close it, and Return stays the check.
- **What can run:** only a command the card shows at that moment, sent with the card's version. Characters that draw as nothing or reorder text are stripped before it is shown, copied or run.
- **No shell line is built from card text:** the server writes the command to a file in a new folder under the state dir (`terminal/<id>`, mode 0700), and a fixed script prints that file and runs it after Return. Keys typed before the prompt are thrown away.
- **Output:** the last 200 lines go into `hub.db` as a line of the card's thread. A command that prints a secret leaves it there. The log file is deleted once read; the run's folder, which holds the command, is removed the next time runs are read after a day (at the latest when the server next starts).

## Card files

Files attached to a card (`card post --file`, [Cards](cards.md#files)) are copied into `hub.db` and never published. They are the owner's alone: `/hub/card/<id>/file/<name>` needs the owner's signed-in browser and redirects to `/hub/card/<id>/f/<token>/<name>`, which needs no cookie. That token is derived from the owner key and the card's id and differs from the frame token of the card's pictures, so a card body, which can read its own frame's address, cannot open a file. As with pictures, whoever has a file's address can read the card's files, those of later posts included, for as long as the card and the owner key last; the local-network listener refuses it. The type is read from the file's bytes and sent with `nosniff`: text is always `text/plain`, so HTML or script in a file never runs, everything but a PDF is sandboxed with scripts off (a video keeps the server's origin, without which Chrome does not load it), and a file of an unknown kind is only downloaded. A PDF is left to the browser's viewer, which gives the document no access to austere-axi.

## Packs

Third-party packs need `--trust` unless your trust list names them. Installed packs must match their lockfile hash; CDN loads use Subresource Integrity.

## Telemetry

OpenUI's Node side has PostHog telemetry; the CLI sets `OPENUI_TELEMETRY_DISABLED=1`. The browser runtime sends none.
