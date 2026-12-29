# Hosted pages

`publish` uploads a page to [austere-cloud](https://github.com/MandalorianBatman/austere-cloud) and prints one link per invited reviewer. Nothing is sent until you run it, or press **Publish** on the review page ([Publish from the browser](#publish-from-the-browser)).

- Sent: the page, its packs and, when the page has a project (a git repository or a folder added with `project add`), the project's name and the page's path in it, so the cloud hub can group your pages.
- Afterwards the local server keeps published pages in sync.
- Cloud is off by default and publishing needs an account: `cloud on`, then `cloud login` (see [Accounts](#accounts)).

## Cloud switch

```sh
austere-axi cloud on       # publish, clone, cloud login|whoami and hosted-page sync work
austere-axi cloud off      # default: only local features work
austere-axi cloud status
```

- Same as **Cloud features** in the hub's **Settings › About**. Stored in `<state dir>/settings.json` (`{ "cloud": true }`); missing file or anything else = off.
- Off: every request and socket to the service is refused before it is made.
  - `publish`, `publish list|invites|revoke|login|rm`, `clone`, `cloud login|whoami` fail with `code: cloud_off` ("cloud features are off").
  - The local server opens no socket, queues no reply, Release or Discard for hosted pages, starts no run from hosted notes ([Runs from hosted notes](attach.md#runs-from-hosted-notes)), and treats published files as local.
  - `cloud logout` still works (it only edits `cloud.json`).
  - Published pages stay up until they expire; to remove them first, `publish rm` while cloud is on.
- On and signed in, the local hub also lists your account's pages on the service ([Pages on austere cloud](hub.md#pages-on-austere-cloud)): while the hub is open, the local server asks the service for that list, at most every 30 s (every 10 s while the service does not answer).
- Turning cloud on again pulls every published page and starts a run for hosted notes that waited on an attached page; nothing done while off is sent.

## Publish

```sh
austere-axi publish plan.html --invite Ana --invite Ben   # prints https://austere.blundertech.com/p/<id>#i=<token> for each
austere-axi publish plan.html                    # again: same page, new version; links keep working. Repeat --unlisted, --public, --by, --auto or --no-presence, or they reset.
austere-axi publish plan.html --invite Cy --expires 7d   # one more reviewer, for a week
austere-axi publish invites plan.html            # who is invited (live, expired, revoked), with links
austere-axi publish revoke plan.html Ben         # Ben's link stops; his open page disconnects
austere-axi publish login plan.html              # single-use link signing your own browser in
austere-axi publish plan.html --unlisted         # opt-in open link: anyone with the plain URL may review
austere-axi publish plan.html --public --by "Ana"   # anyone can find it in search and read it; --by is the name shown on the page
austere-axi publish plan.html --new              # a fresh page
austere-axi publish list                         # your pages, expiry, note counts
austere-axi publish rm plan.html                 # or the page id; every link stops at once
```

- **Over MCP:** `publish`, `publish_invites`, `publish_revoke`, `publish_login`, `publish_list` and `publish_rm` run these commands ([MCP](install.md#mcp)). They are listed only while cloud features are on and the machine is signed in; `cloud on` and `cloud login` stay at a terminal, and the MCP client reconnects after them.
- **Uploaded:** the file (runtime tag pointed at the service's copy of this CLI version), the installed packs it declares, and adjacent images, inlined as by `export`. A declared pack not installed at that version, or an image that cannot be inlined, is an error. Max 1 MB per upload after gzip.
- **Notes** reach `poll` and `feedback` like any other, with the reviewer's name and `remote: true`. Held by default: **Release** or **Discard** on your review page, or on the hosted page signed in as owner; `--auto` on publish sends them straight to the agent. Reviewers can also edit text in place where the service supports it; their edits are held the same way. Picked up at server start, on `feedback`, while a `poll` listens or your review page of it is open (with presence on), and whenever the service says notes changed (the device channel: one connection per machine, while cloud features are on and you are signed in); offline, retried (up to every 60 s) while local review continues.
- **Agent runs:** a note you send or release on the hosted page, from any browser or your phone, starts the page's agent on each machine where it is [attached](attach.md), even with its review page closed. By default such a run may only read the notes, patch that page and reply: [Runs from hosted notes](attach.md#runs-from-hosted-notes). Signed in as owner, the hosted page says under the note box which of your machines take its notes and whether one is online.
- **Replies:** `reply` (and `poll --agent-reply`) on a published file also post to the hosted page. If unreachable, `reply` warns and sends later. On a public page, readers get only the replies to notes they can see.
- **Hosted page `⋯` menu:** "Download standalone HTML" saves the page with runtime and packs inlined (same as `export`). On `--unlisted` pages, "Copy page link" copies the open link; on invite-only pages the menu explains how the owner invites someone.
- **Light or dark:** dark, unless the viewer chose light: on the service's own pages or, signed in to an account, with the sun or moon in the sidebar. The page inside follows too (one last published with austere-axi before 0.30 stays dark).
- **Presence:** everyone sees who is there, as round initials in the top bar: yours first, then one per viewer (viewing, away, writing; hover for the name, click to go to the part they last clicked), and the part each last clicked in Annotate mode, outlined with their name. While your local review page is open you are present too: hosted viewers show as initials there, your clicks as outlines for them. Nothing is stored. `--no-presence` turns it off for that page.
- **Expiry:** 30 days after the last publish. A public page does not expire.
- **Sign-in required:** `publish`, `publish list|invites|revoke|login|rm` and `clone` need `cloud login` on this machine; otherwise they fail with `code: login_required` and `next: austere-axi cloud login` before any request. `--help` and `help all` then omit `publish` and `clone` (`publish --help` still prints its flags, with a note). The local server does not sync until you sign in. The CLI never signs in by itself. There is no anonymous owner token; the service accepts only an account.

## Public pages

`publish --public` makes a page anyone can find in search and read without an account. It prints the link to share, `https://austere.blundertech.com/read/<id>`. Your list of pages on the service says **Public** in the page's People column; People shows the same link, with **Copy**, and the page's ⋯ menu has **Copy public link**.

- **It stays up until you take it down:** `publish rm <file>` deletes it. `publish <file>` makes it invite-only again and `publish <file> --unlisted` leaves it open to people with the link; the output says the page was public. The page stops being public even if the service then refuses the new version, at the daily limit for example. The error says so, and who can open the earlier version. `publish --new` makes a new page and leaves the public one up; the output says so, with the command that deletes it.
- **Name:** none, unless you give one with `--by` (up to 80 characters). Your account's name and email are not shown.
- **Notes:** people sign in to write one, with any account. A note carries the account's name, never its email. You see it first; other readers see it only after you release it. `--auto` is refused with `--public`, and readers do not see each other.
- **Your own notes** on the hosted page are private: they go to the agent, and readers see neither them nor the agent's answers to them. (On an `--unlisted` page every reader sees them.)
- **Replies:** readers get an agent's reply only when every note it answers is their own or a reader's note you released. Replies to your own notes stay with you, and so does every reply sent while one of your notes has no reply yet.
- **Invites:** `--invite` is refused with `--public`, as anyone can read the page. Invite links from before still open it, to read until the person signs in. They let people write again once the page is invite-only.
- **Preview:** with Chrome, Chromium or Edge installed, the top of the page is uploaded as the image shown when the link is shared. Without one, or if drawing it takes more than 5 s, the page has no preview.
- If the service does not make the page public, the new version is published for the people who could open the page before. A new page is invite-only. The command then fails and says why, and who can open the page. If a newer version was published meanwhile, from another machine for example, that one stays as it was published, and the command says so. If the service does not say whether the page is public, the command says that it may be: `publish list` shows whether it is, and `publish <file>` makes it invite-only.

## Publish from the browser

On your own review page, the panel's **Share** section shows the page's hosted link once it is published, with **Copy**, its live invites (**Copy**, **Revoke**) and **Invite** to publish again with more people. Before that it shows **Publish**; **Share…** and **Publish** are also in the ⋯ menu of the review page and of the hub's page rows.

- **Publish** opens a form: **Invite only** (default), **Unlisted** or **Public**, the names to invite and how long their links last (for a public page, the name shown on it instead), and whether their notes go straight to the agent (greyed out for a public page, and while an agent is [attached](attach.md#attach-and---auto)). It runs the same code as `publish` and shows the hosted link and each invite's link.
- As with `publish`, each publish sets these afresh: the form starts at Invite only with notes held, and presence is always on (the form has no `--no-presence`).
- It needs cloud features on and `cloud login`, like the CLI.
- **Settings › Hosted pages › Publish from the browser** switches it. Off, Publish is grey with a lock in the panel and in every menu, and Invite is hidden; the CLI's `publish` works either way. The first time it is read, it starts on if this machine is signed in (`cloud login`), else off.

## Accounts

Local review needs no account. For hosted review the owner signs in once per machine; reviewers sign in in the browser.

```sh
austere-axi cloud login      # prints and opens the sign-in link with its code; approve there or on any device (email code, Google, GitHub or passkey)
austere-axi cloud whoami     # the account this machine is signed in as
austere-axi clone            # your hosted pages, from every machine you published on
austere-axi clone <id> plan.html   # one as a local file, linked to it: notes sync here, publish updates the same link
austere-axi cloud logout     # this machine forgets the account
```

- **You own all your pages.** Logged in, `publish`, `publish list|invites|revoke|rm` and sync use the account. Signed in on the service's page with that account, you are owner on every hosted page (no `publish login`, no invite); your notes there are named Owner and go straight to the agent.
- **One account per page list:** `cloud.json` records which account owns its published files. Signing in as another account forgets them, as it does files published with an old anonymous owner token (`cloud login` says how many), so `publish` makes new links. Signing out and back in as the same account keeps them.
- **Reviewers with an account:** on the service's dashboard (its home page, signed in), grant a page to an email. That person signs in with it and comments under their account name. Removing the grant cuts them off at once. Nobody can take the name Owner. A signed-in account without a grant gets the same 403 as a visitor without an invite.
- **Sidebar on a hosted page:** signed in to an account that may open the page (owner, or a reviewer with a grant), the page sits beside the service's projects sidebar (your pages by project, plus Shared), with Go to page (**Ctrl+K**, **⌘K** on a Mac), the sun or moon theme switch where the service keeps the choice, and the link back to the service's home. Opened with an invite link or the open link and no account, the page has none of these.
- **No reload between pages:** where the service opens its pages in the hub's app (austere cloud does), the hub and your pages are one app, as on your machine: opening a page from the hub, the sidebar or Go to page, or going back, swaps only the page. A page published by a newer austere-axi than the service runs opens on its own until the service moves to that release.
- **Invite links** (`--invite`) and the open link (`--unlisted`) keep working for people without an account.
- **Tokens:** `cloud.json` (mode 0600) holds the access and refresh tokens. The CLI refreshes the access token before expiry and stores each new refresh token; if the service ends the session, it says so and `cloud login` starts again. The CLI holds no secret: it uses the service's public WorkOS client id.

## Who can see a published page

- **Invite-only by default.** Without a live invite, the service answers 403 for content, notes and row feed.
- **The plain URL is an empty shell** titled "Shared page · austere"; title, content and notes arrive only after an accepted invite, owner sign-in, or the open link of an `--unlisted` page.
- **Links are bearer secrets.** Each `--invite <name>` link carries its token in the URL fragment (`#i=…`, never sent to the server). Whoever holds it reads the page and posts as that name; send each person only their own link. A name is 1 to 40 characters; `Agent` and names starting with `Agent (` are kept for agents' notes.
- **`--expires <dur>`** sets new invites' lifetime (`30m`, `12h`, `7d`, `2w`); default: the page's (30 days after last publish). Re-publishing without `--expires` keeps existing expiries.
- **`publish revoke <file> <name>`** stops one link at once and disconnects pages open with it; `publish rm <file>` stops every link.
- **`--unlisted`:** anyone with the plain URL may read and post, naming themselves.
- **`--public`:** anyone can read, also from search; people sign in to write notes. See [Public pages](#public-pages).
- **Owner access:** `publish login <file>` prints a single-use link (valid 60 s) that signs that browser in to this page for 30 days, no invite. Your notes there are named Owner and go straight to the agent, with `remote: true`. Do not forward it; an expired or used link answers 403.

Protocol: [sync-protocol.md](sync-protocol.md).
