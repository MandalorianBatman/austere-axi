# Agent loop v2: hybrid rebuild

Status: decided 2026-12-02; built 2026-12-02 on branch `claude/austere-agent-architecture-954539` (austere-axi) and `claude/device-channel` (austere-cloud worktree `austere-cloud-device-channel`), not merged or released. Maintainer plan; the user-facing contract is in `docs/` (attach.md, cli.md, sync-protocol.md).

## Goal

A note you leave anywhere (local review page, hosted page, your phone, another agent session) reaches the right agent session on the right machine, waking it if it is live and running it headless if it is not. Claude Code, Codex, Cursor, omp, Copilot and opencode all take part.

## Decisions

| # | Question | Decision |
|---|---|---|
| D1 | Scope | **Hybrid.** Rebuild routing (who gets a note) around agents and tasks; keep the delivery engine (dispatcher process handling, adapters, wake claims, note queue). |
| D2 | What authorizes a run started from the cloud | **The account.** A note sent or released as Owner by the signed-in account (hosted page, phone) starts runs on a machine where that page is bound to an agent. No device-signed releases. |
| D3 | Permissions of a run started from the cloud | **Both profiles; the safer one by default.** Default `page`: the run may read the notes, patch the page and reply, nothing else. `full`: the write grant from `adapter set --extra-args`. The owner switches a project to `full` locally (terminal or own hub), never from the cloud. |
| D4 | Session routing | **On the machine.** The cloud addresses a machine and a page; the machine maps the page to its agent and session. Session ids stay on the machine (unchanged rule). |

What D2 means: anyone holding the owner's account, or controlling the Worker, can start runs on every connected machine, within what that machine allows. So everything that limits a run is decided on the machine (below). `docs/security.md` says this plainly when phase 4 ships.

## Shape

```
 phone / hosted page ─► PageObject DO (per page) ─ doorbell{page, seq} ─┐
 hub (hosted) ─────────────────────────────────► AccountObject DO (NEW, per account)
                                                   devices, presence, doorbells
                                                         ▲  austere-control.1 (outbound WS, one per machine)
 machine: austere-axi server (always on) ────────────────┘
   hub.db: agents, tasks, sessions, note queue
   ├─ live: wake transports (Claude Code inbox socket, omp/Copilot/opencode extension)
   └─ headless: adapters claude · codex · cursor · omp · copilot · opencode · command
```

The cloud carries no queue of its own in v2: the doorbell makes the machine pull the page's rows over the existing sync link, and the note queue in hub.db stays the only source of truth (B's model). The `AccountObject` is where a multi-machine queue would go later.

## Model (local, hub.db, via `migrate()` + `SCHEMA_VERSION`)

- **Agent**: harness, cwd/project, model, mode (`same | fork | new`), profile (`page | full`), head session. Created at a terminal or in the owner's own hub. Replaces per-page / per-project attach settings: `attach on` becomes "bind this page (or project) to an agent".
- **Binding**: page or project → agent. Inherits as today (page, else project, else none).
- **Task**: page, seq range, agent, source (`note | trigger | manual | peer`), state (`queued → claimed → running → done | failed | stopped`), transport (`wake | headless`), lease, reason code. Replaces `runs`; wake claims become a task's lease on the `wake` transport; triggers produce tasks.
- **Session**: harness session id, lineage (fork / continuation), liveness, inbox address when the harness has one. `agent_sessions` shrinks to this.

## Delivery: one decision per task

1. A poll listening on the page still wins (agents depend on it).
2. The agent's head session is live and idle and has a wake transport → wake it (lease; ack or expire, as `wake.ts` does now).
3. Else → headless run through the adapter in the agent's mode and profile.
4. Pinned rules from multica: save the session id on the task as soon as the harness reports it; one writer per session (`caller.ts` liveness); a session that fails with context overflow or an invalid request continues in a `new` session in the same cwd.

The prompt is always built on the machine from page and cursor (`agent-prompt.ts`); note text never goes into argv or the prompt.

## Limits on the machine (D2 makes these the guard)

- The device channel is the least-privileged `via`: a fixed set of frames (`hello`, `ping`, `doorbell{pageId, seq}`, `stop{taskId}`), parsed strictly. Nothing from it becomes argv, env, a path, a session id or prompt text.
- A doorbell for a page with no binding on this machine is dropped and logged.
- Profile `page` per harness: Claude `--permission-mode dontAsk --allowedTools` limited to `austere-axi feedback|patch|reply` and `Read`, plus `--max-budget-usd`; Codex `--sandbox workspace-write`, no bypass; others only where the harness can enforce it, else `page` is marked unsupported for that harness and a remote run refuses.
- Caps in `attach.json`: per run time and cost (exist), plus remote-started runs per day per machine, and auto-pause after N failed runs or a burst of doorbells.
- Kill switches: `cloud off` (exists), a hub button "pause remote runs", and revoking a device on the service.
- Runs in a `clone`d directory start without project hooks/MCP config where the harness allows (Claude `--bare`).
- Fix now (pre-existing): `unreleasedNotes` (`src/cli/dispatch.ts:487`) lets a note the Worker marks released start a run. Under D2 that is the intended rule, but it must also require the note's author to be Owner, and the run must use the `page` profile unless the project is `full`.

## Keep / replace / delete

| Piece | Fate |
|---|---|
| Note queue, `deliveredSeq` | Keep |
| Dispatcher process handling (spawn, timeout, kill tree, restart recovery, logs) | Keep; becomes the task executor's headless transport |
| Adapter interface | Keep; add `claude`, `codex`, `cursor`, `opencode`, plus profile and capability for `page` |
| Wake claim protocol, `src/harness/` clients | Keep as the `wake` transport; add the Claude Code inbox-socket transport |
| `runs` table, attach ladder in `attach.ts` / `wakeOrRun` | Replace with agents, bindings and tasks |
| `Peer.wanted()` connecting only on demand | Replace: doorbells from the device channel; interim fix wants bound pages |
| `triggers.ts` | Keep its config; its runs become tasks |
| Poll registries | Leave |
| Windows `server install` (prints steps) | Replace with a Task Scheduler logon task |

## Phases (each its own PR; A = austere-axi, C = austere-cloud)

1. **Harnesses (A).** Claude Code caller detection (`CLAUDE_CODE_SESSION_ID`); adapters `claude` (`-p --output-format stream-json`, `--resume`, `--fork-session`, `--session-id` for `new`) and `codex` (`exec --json`, `exec resume`; fork unsupported); spike the Claude Code inbox socket (`CLAUDE_CODE_MESSAGING_SOCKET` / `_TOKEN`) as a wake transport. Done: a note wakes a live Claude Code session and resumes a closed one.
2. **Hosted gap + always on (A).** `Peer.wanted()` also wants pages that have a binding or a session with a role; `unreleasedNotes` Owner check; Windows `server install` via `schtasks`. Done: a note on a hosted page reaches a bound agent with the local page closed, on Windows.
3. **Local model (A).** `agents`, `bindings`, `tasks` in `migrate()`; `runs`, wake claims and trigger runs become tasks; `page | full` profiles; attach UI and `attach` commands speak in agents. No behaviour change for users beyond the profile.
4. **Device channel (A + C).** `AccountObject` DO, D1 `devices`, `/api/devices/:id/control` with `austere-control.1` frames, PageObject rings it on Owner send/release. Frames typed in a module beside `src/shared/sync.ts`, additive, `SYNC_VERSION` bump. Machine drops the per-page on-demand sockets for bound pages. Security doc for D2. Done: phone note → run on a laptop whose local server has no page link open.
5. **Session to session (A).** `austere-axi note <file>` from inside an agent session, authored as that session; whether such notes start runs without release is decided then.
6. **Remote view (A + C).** Hosted pages and the hosted hub show the agent row, task state and "machine offline · queued"; Cursor and opencode headless adapters.

## Open questions

- Inbox socket line format and token handling on native Windows (phase 1 spike).
- Whether `page` profile can be enforced for Cursor and Gemini at all.
- Refresh token in the OS keystore instead of `cloud.json` (Windows file modes do not protect it) — phase 4.

## What was built (2026-12-02)

| Phase | Built | Differs from the plan |
|---|---|---|
| 1 | Adapters `claude`, `codex` (and `opencode`, phase 6); Claude Code caller detection (`CLAUDE_CODE_SESSION_ID`); runs strip Claude's session and inbox variables; resume runs in the session's folder. Verified end to end with a real `claude -p` run on Windows. | The inbox-socket live wake is not built: its message format is undocumented. A Claude Code session wakes with a background `poll`; a closed one is resumed by an attached run. |
| 2 | `Peer.wanted()` also wants attached pages and pages a session waits on; Windows `server install` (schtasks). | The Owner check on remote notes was dropped: under D2 a note released through the account is meant to start a run. |
| 3 | `attach_settings.remote` (schema 11), `--remote page|full`, the popover row, `runArgs`, reason `profile`. Claude Code forks a session that may be open instead of resuming it (`forksOpen`: resuming an open session runs a second writer on it), so `same` works on Windows. | No `agents`/`bindings`/`tasks` tables: the attach setting already is the page→agent binding, `runs` is the task log, and the hosted view reads machine presence instead of task rows. Revisit if the cloud must own a queue (multi-machine). |
| 4 | Sync v4: device channel (`austere-device.1`, `hello`/`pages`/`doorbell`), CLI `DeviceChannel`, cloud `AccountObject`, `/api/devices/sync`, `/api/devices`, ringing on note rows. | — |
| 5 | `austere-axi note <file>`: released, signed `Agent (<harness> <short id>)`; the sender is kept apart (`notes.sender`, schema 12) and is never handed its own note (wake, its own poll, a run resuming it); names starting `Agent (` reserved, also on hosted invites, and hosted notes signed so are shown quoted. | No `--to <session>`: the page's routing decides (D4). |
| 6 | `agents` frame (v4) to the owner's hosted viewers; the hosted composer names the machines and whether one is online. | No Cursor adapter: its CLI is not installed here to verify; a command adapter covers it. |

Limits on the machine, as built: the `page` profile (Claude Code only: Bash with a PreToolUse guard that admits one plain `austere-axi feedback|patch|reply` on the run's page; other harnesses fail `profile`, and `attach status` and the popover say so for a published page); a $2 `--max-budget-usd` on `page` runs when `maxCost` is unset; a run's `feedback`/`reply` capped at the notes its profile was chosen on (`runs.seq_to`, by `AUSTERE_AXI_RUN_ID`); `cloud off` keeps queued runs from hosted notes from starting (`cloud_off`). Not built: a per-machine cap on remote-started runs per day, auto-pause after failures or a doorbell burst, and a hub "pause remote runs" button (`runsPerHour` per page and `maxConcurrent` bound it for now). Revoking a device is not a kill switch: attached pages fall back to their own account-authenticated sockets; `docs/security.md` says to use `cloud off`. No `--bare` for runs: it would drop the user's Claude Code login on some setups; the guard does not rely on the user's settings.

Edge cases checked after the build: a CLI against a service without the channel (404) keeps page sockets; a refused or replaced device socket backs off instead of fighting; the silence check runs only once the service has answered a ping, so a runtime that never answers does not cycle the socket every 90 s; test stubs that are not the device service answer `/api/devices/sync` with 404 so they count page traffic only. Not verified against the real service: Cloudflare answering protocol pings on a hibernated `AccountObject`, and registering the schtasks task as a standard user.

Release order: publish austere-axi with sync v4 → bump `austere-axi` in austere-cloud → deploy the service (migration `v2`, `AccountObject`) → CLIs use the channel. A CLI against an older service gets 404 and keeps per-page sockets.
