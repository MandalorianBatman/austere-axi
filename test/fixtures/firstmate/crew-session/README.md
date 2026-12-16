# A crewmate's own session

`session.jsonl` and `session-done.jsonl` are two windows of one real Claude Code session: a crewmate working in a
worktree of this project on 15 December 2026, reading two source files. `session.jsonl` ends on its tool call, so its
turn is running. `session-done.jsonl` is cut after the crewmate's one sentence, before the tool call that followed it
in the recording: words with no tool call after them read as a finished turn.

What was changed in the recording, and why:

- the machine's paths are rewritten under `/srv/fleet` (`/srv/fleet/wt/LDG-14` is the crewmate's worktree, as the
  crew fixture's snapshot writes it), so nothing of this machine is in the file;
- the times are the recording's, moved five and a half hours later, so the session falls between the crew fixture's
  status lines of the same evening (22:32 and 22:57);
- the tool results say "(the tool's output)" instead of carrying the output, and the second copy Claude Code keeps of
  it (`toolUseResult`) is removed; the parser reads neither;
- the session id is the fixture's own.

Everything else is the recording's: the records, their order, their timestamps, the tool calls and their inputs, the
model, and the one sentence the crewmate said.
