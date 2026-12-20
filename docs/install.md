# Install and quick start

Get austere-axi onto a machine and into your agent: the CLI and skills, the Claude Code plugin, or the MCP server for Claude Desktop, Cursor and Codex.

## Quick start

Needs Node.js 22.18 or later. Install the CLI once with `npm install -g austere-axi`; your agent then runs:

```sh
austere-axi spec              # component reference (read once per session)
austere-axi plan.html         # validate and open the page for review
austere-axi poll              # wait for notes on every page of this checkout
```

- `--help` prints the file skeleton and the loop (about 1,150 tokens); `help all` adds rarer and owner-only commands and the environment.
- One `poll` covers every page of the checkout it runs in (`--project`: every checkout of a project); `poll plan.html` listens on one page only.
- The agent does not look at the page: the reviewer judges how it looks, and render failures come back through `poll`.
- To have agents reach for it on their own, use the [skill, plugin or MCP server](#install).

## Install

Needs Node.js 22.18 or later.

```sh
npm install -g austere-axi                                                           # the `austere-axi` command
npx skills add MandalorianBatman/austere-axi --skill austere --skill austere-setup   # when to make a page (and /austere); setup
```

Then ask your agent to "set up austere-axi". The setup skill checks the CLI, offers phone review and an always-on server, and opens a test page.

- The skills never install anything. Without the `austere-axi` command, the agent says so and stops, or uses the MCP tools if it has them.
- The `austere` skill only points at `--help` and `spec`, so it never goes stale.
- For agents that post cards (`--skill austere-cards`): how to write a card body, one example per kind ([Cards](cards.md#cards-from-workers)).
- A global install stays on its version until `npm update -g austere-axi`. Then run `austere-axi server restart` if a server runs (or ask your agent to "set up austere-axi", which restarts it).
- Without a global install, use npx (`-y` skips the npm prompt): `npx -y austere-axi --help`.
- `austere-axi server install`, at a terminal, keeps the server running as a per-user service (systemd, launchd, or Task Scheduler on Windows): [Always on](hub.md#always-on). To run it in a container instead: [Docker](docker.md).

### Claude Code plugin

Bundles the `austere` skill (and `/austere`), the `austere-setup` skill, the MCP server and three hooks:

```sh
claude plugin marketplace add MandalorianBatman/austere-axi
claude plugin install austere@austere-axi
```

- In a session: `/plugin marketplace add MandalorianBatman/austere-axi`, then `/plugin install austere@austere-axi`.
- The MCP server runs `npx -y austere-axi mcp` (needs Node 22.18+ and npm access), so the plugin works without a global install; the `austere` skill then uses its tools.
- The setup skill and the hooks need the `austere-axi` command. The hooks run the installed one, not `npx`, whose start can outlast their 2 s; without the command they do nothing. To go without them, disable the plugin.
- Two hooks make each Claude Code session with the plugin on a chat the hub knows about ([Chats](hub.md#chats)), and a Stop hook keeps [a summary page per chat](cli.md#chat-summary-pages). None of them ever fails a turn; with no austere-axi server running the Stop hook does nothing.
- `claude plugin update austere` updates the skill text. The MCP server gets the CLI from npm each time; the hooks run the installed one, which you update yourself.

### MCP

`austere-axi mcp` is an MCP server on stdio. Tools: `spec`, `check`, `open`, `poll`, `reply`, `patch`, `find`, `outline`, `show`, `history`, `restore`, `changes`, `decisions`, `components`, `sessions_list`, `run_list`, `run_log`, `attach_status`, `card_post`, `card_patch`, `card_answer`, `card_reply`, `publish`, `publish_invites`, `publish_revoke`, `publish_login`, `publish_list`, `publish_rm`. Each runs the CLI command of the same name (`sessions_list` = `sessions list`, `run_list` = `run list`, `run_log` = `run log`, `attach_status` = `attach status`, `card_post` = `card post`, `card_patch` = `card patch`, `card_answer` = `card answer`, `card_reply` = `card reply`, `publish_invites` = `publish invites` and so on; `spec` with no `groups` also returns `--help`), so the loop matches the command line.

- **`poll`** with no arguments waits on every page of the checkout of the server's working folder; each batch names its file. `project` (name, id or folder) waits on every checkout of that project; `file` waits on that page only.
  - `agent_reply` belongs to file polls; reply to each page of a project poll with `reply`.
  - Returns `status: timeout` after 50 s by default, because many clients cancel longer calls. The agent polls again; nothing is lost. `timeout_ms: 0` waits until feedback arrives.
- `poll` and `reply` take the `cursor` a poll returned, like `--cursor`. `poll` takes `after` (`--after`) to hand over feedback after a cursor again.
- `open`, `poll`, `reply`, `patch` and `restore` take `session` (`<harness>:<id>`), like `--session`, for clients whose harness does not name its session in the environment.
- `sessions_list`, `run_list` and `attach_status` take a `file`, or a `project`; with neither, the project of the server's working folder. `run_log` takes the run's `id`. `history` takes `limit` (`--limit`).
- No tool for `run stop`, `attach on|off` or `adapter set`: those are the user's.
- `find`, `outline`, `show`, `history`, `restore`, `changes` and `decisions` read and restore parts of pages ([History and reuse](cli.md#history-and-reuse)). `show` takes `plain_text` (`--text`); `patch` takes `from` (and `rev`) to copy parts from another page (`--from`, `--rev`).
- `card_post` takes `title`, `body` (the program itself, at most 64 KB), `kind`, `actions`, `no`, `project`, `task`, `firstmate`, `detail`, `url`, `priority`, `pictures`, `files` and `draft`, the flags of `card post` with the same checks; `card_patch` takes `body` (the statements) and `id`, or `task` with `project` or `firstmate`, and `pictures`; `card_answer` takes the card's `id` and `wait_seconds` (at most 50; call again to keep waiting); `card_reply` takes `text` and `task` (and `firstmate`), for the crewmate of a firstmate task ([Cards](cards.md)).
- `publish` takes `file` and `invite` (a list of names), `expires`, `unlisted`, `public`, `by`, `auto`, `no_presence` and `new`, the flags of `publish` with the same rules (`public` takes no `invite`, `expires`, `unlisted` or `auto`; `by` needs `public`). `publish_invites`, `publish_login` take `file`; `publish_revoke` takes `file` and the invite's `name`; `publish_rm` takes `file` or a page `id`; `publish_list` takes nothing. Like the command, they are for when the user asks to share a page, and they are listed only while cloud features are on and the machine is signed in, as `--help` lists `publish`. `cloud on` and `cloud login` have no tool: the user runs them at a terminal, then reconnects the server (most clients read the tool list once, when they connect) ([Hosted pages](hosted-pages.md)).
- `components` takes `command` (`search`, `show`, `list` or `add`) and `args`; `search` also takes `group` (`--group`), `show` takes `pack` (`--pack`). `add` takes only an npm package name (no folder or `.tgz`) and has no `trust`: an untrusted third-party pack is refused, and the agent asks the user to install it.
- Pass absolute file paths. Relative paths resolve against the server's working directory, which depends on the client.
- No screen? Set `AUSTERE_AXI_NO_OPEN=1` in the server's `env` so `open` prints the link. Other [environment variables](cli.md#environment) work the same way.

**Claude Desktop** (`claude_desktop_config.json`) and **Cursor** (`~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project):

```json
{
  "mcpServers": {
    "austere": {
      "command": "npx",
      "args": ["-y", "austere-axi", "mcp"]
    }
  }
}
```

**Codex** (`~/.codex/config.toml`), or `codex mcp add austere -- npx -y austere-axi mcp`:

```toml
[mcp_servers.austere]
command = "npx"
args = ["-y", "austere-axi", "mcp"]
```
