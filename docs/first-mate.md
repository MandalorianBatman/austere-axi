# First mate

The hub can run its own First mate: an agent that takes your requests, files them as tasks, and sends crew agents to build them in your projects. It is off until you turn it on. It is the core of [Infinitary](https://github.com/infinitary-labs/infinitary-apps) (MIT, Infinitary Labs), pinned to one release and run inside the austere-axi server.

## What you need

- Node.js 24 or later for the server. Review pages still run on Node 22.18.
- git.
- A subscription or an API key from a model provider. The crew spends it.

Every install carries the core, about 79 MB.

## Turn it on

1. Open the hub's **Settings** and find **First mate**.
2. Press **Turn on**. The First mate starts with the server from then on.
3. Under **Sign-ins**, sign in to a subscription or add a key.
4. Under **Projects**, add a folder that holds a git repository.
5. Under **Models**, choose which models serve each level of work.

While it is on, the server does not stop for being idle.

## Where things are

- **First mate** tab: your conversation with it. With the First mate off, the tab shows a [firstmate](cards.md#the-first-mate) home as before.
- **Cards**: its questions, plans and finished work, in the same groups as the cards your agents post, under the same search, project and kind filters. Answer a card, press its buttons, write under it, or save the files it carries.
- **Tasks**: its board by project. Open a task to read its record and the crew's latest lines, and to steer, stop, run or close it.

A task's work is merged only by your click on its card, unless you give a project more autonomy.

## What it does not do yet

No task browser, voice, device pairing, custom panels, custom API endpoints, knowledge, automation or usage views, or self-update. Its cards raise no notification or badge: look at the Cards view.

## Safety

Crew agents run with your rights on this computer: they can read and change your files and run commands. Sign-ins and keys are stored by the core. Only you, signed in to the hub on this computer or through your own tailnet, can reach it; reviewers and the local-network listener cannot. See [Security](security.md#first-mate).

Its data is in `firstmate/` under the state directory (`~/.austere-axi`).

## Where the core comes from

`vendor/infinitary/` names the release and commit, holds its license and notice, and holds the patches applied to it. `npm run build` on Node 24 fetches that source, checks its SHA-256, and bundles it into `dist/core`. `AUSTERE_AXI_NO_CORE=1` leaves it out.

`npm run shakedown` (Node 24, after `npm run build`) runs one request from filing to landed work in a scratch project, against the core's own stand-in model, and fails if anything looks up or connects to its maker's addresses. CI runs it on Linux and macOS.
