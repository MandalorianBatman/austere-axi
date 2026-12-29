// The OpenCode plugin: it names the session a command runs in. OpenCode sets no session variable in the
// bash tool's environment, so the plugin sets `OPENCODE_SESSION_ID`, which caller.ts reads: the session's
// root (a subagent's bash names the session that started it).
//
// OpenCode calls every function this module exports as a plugin, so it exports one. Built to
// dist/harness/opencode.js; link that into ~/.config/opencode/plugins/ (every session) or a project's
// .opencode/plugins/. One OpenCode process runs many sessions, and its plugins see every session's events.

/** The hooks this plugin registers (`Hooks` in `@opencode-ai/plugin`). */
interface OpenCodeHooks {
  event(input: { event: { type: string; properties?: unknown } }): Promise<void>;
  "shell.env"(
    input: { cwd: string; sessionID?: string },
    output: { env: Record<string, string> },
  ): Promise<void>;
}

export const AustereSession = async (): Promise<OpenCodeHooks> => {
  /** A subagent's session and the session that started it. */
  const parents = new Map<string, string>();
  return {
    async event({ event }) {
      const { info } = (event.properties ?? {}) as { info?: { id?: unknown; parentID?: unknown } };
      if (typeof info?.id !== "string") return;
      if (event.type === "session.deleted") parents.delete(info.id);
      else if (
        (event.type === "session.created" || event.type === "session.updated") &&
        typeof info.parentID === "string"
      )
        parents.set(info.id, info.parentID);
    },
    async "shell.env"(input, output) {
      let id = input.sessionID;
      if (!id) return;
      for (const seen = new Set<string>(); parents.has(id) && !seen.has(id);) {
        seen.add(id);
        id = parents.get(id)!;
      }
      output.env.OPENCODE_SESSION_ID = id;
    },
  };
};
