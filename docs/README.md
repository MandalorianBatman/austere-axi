# austere-axi documentation

What austere-axi is and how to start: the [project README](../README.md).

## Guides

| Guide | What is in it |
|---|---|
| [Install and quick start](install.md) | CLI commands, setup skill, Claude Code plugin, MCP server for Claude Desktop, Cursor and Codex |
| [How it works](how-it-works.md) | What the agent writes (OpenUI Lang), the review loop, who answers a note, the light and dark theme, comparison with lavish-axi, what is not supported yet |
| [CLI reference](cli.md) | Every command, the review rules, what `poll` returns, history, sessions, waking an idle session, notes between agents, adapters, runs, triggers, environment variables |
| [Components and packs](components-and-packs.md) | Finding components, laying out a page, installing packs, the trust list, private registries |
| [Diagrams](diagrams.md) | Every diagram type, which component or recipe draws it, its status; how an agent picks one |
| [Report pages](report-pages.md) | A backtest report as a page: components, layout, the patch-only flow after a form, token cost for long charts, and what does not work yet |
| [Writing a pack](writing-a-pack.md) | From scaffold to `npm publish`: the pack API, rendering (theme, Edit, click targets), `DiagramFrame`, CI |
| [Team review](team-review.md) | `share`: teammates on your tailnet or local network review a page under their own name; access requests |
| [Hosted pages](hosted-pages.md) | `publish`, or Publish in the browser: a hosted copy of a page with one invite link per reviewer; the cloud switch, accounts |
| [Attach an agent](attach.md) | Turning an agent on for a page: harnesses, modes, sessions, the write grant, runs from hosted notes, runs, Stop and Retry, who gets a note |
| [Hub](hub.md) | Home page over every review and note: views, pins, projects and moving pages, Settings (Appearance among them); `server install` for an always-on server (Linux, macOS, Windows), also behind a reverse proxy |
| [First mate](first-mate.md) | The hub's own agent and crew: turning it on, its cards and tasks, what it needs and what it does not do |
| [Cards](cards.md) | What agents need from you as cards: `card post`, groups and attention order, the firstmate source, the First mate chat, the API the dashboard reads |
| [Docker](docker.md) | The review server in a Linux container: `compose.yaml`, host network and PIDs, limits |
| [GitHub Action](github-action.md) | Check and export review pages on every pull request |
| [Security](security.md) | Server binding, owner key and browser sign-in, state files, share links and access requests, hosted notes and agent runs, page sandbox, packs, telemetry |

## Reference

| Document | What is in it |
|---|---|
| [Benchmark](benchmark.md) | austere-axi vs lavish-axi: output tokens, time, cost, caveats |
| [Sync protocol](sync-protocol.md) | Wire protocol of hosted pages: versioning, the device channel, WebSocket endpoints, frames, mutations, access, presence, the chrome boot object |
| [Hosting pages](hosting.md) | For a service that serves pages: the files it may send to browsers (`austere-axi/host-assets`), reading a page's text without running it (`austere-axi/text-roles`) |

## Contributing

Setup, repository layout and release steps: [CONTRIBUTING.md](../CONTRIBUTING.md).
