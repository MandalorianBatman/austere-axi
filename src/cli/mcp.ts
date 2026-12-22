// `austere-axi mcp`: an MCP server over stdio (newline-delimited JSON-RPC 2.0).
// Each tool runs this same CLI as a child process, so the MCP surface returns
// exactly what the CLI prints and stdout stays reserved for the protocol.
import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { splitSpec, isValidPackName } from "../shared/packs-meta.ts";
import { looksLikePath } from "./install.ts";
import { canShare } from "./cloud.ts";
import { CLI_ENTRY, VERSION } from "./paths.ts";
import { flagConflict } from "./publish.ts";

/** One CLI run: its arguments and what to pipe to its stdin. */
interface Run {
  args: string[];
  stdin?: string;
}

/** A tool argument's JSON schema. */
interface ArgSchema {
  type: "string" | "boolean" | "integer" | "array" | "object";
  description: string;
  enum?: string[];
  items?: { type: "string" };
  minimum?: number;
}

/** Tool arguments once `validate` has passed: every key is one the tool lists, with its type. */
type ToolArgs = {
  file: string;
  project?: string;
  groups?: string[];
  fix?: boolean;
  render?: boolean;
  no_open?: boolean;
  draft?: boolean;
  agent_reply?: string;
  cursor?: number;
  timeout_ms?: number;
  text: string;
  statements: string;
  command: string;
  args?: string[];
  pack?: string;
  group?: string;
  session?: string;
  id: string;
  words?: string;
  names?: string[];
  component?: string;
  limit?: number;
  all?: boolean;
  rev?: number;
  since?: number;
  statement?: string;
  plain_text?: boolean;
  deps?: boolean;
  from?: string[];
  after?: number;
  name: string;
  invite?: string[];
  expires?: string;
  unlisted?: boolean;
  public?: boolean;
  by?: string;
  auto?: boolean;
  no_presence?: boolean;
  new?: boolean;
  title: string;
  body?: string;
  kind?: string;
  pictures?: string[];
  files?: string[];
  actions?: string[];
  no?: string;
  task?: string;
  firstmate?: string;
  detail?: string;
  url?: string;
  priority?: number;
  wait_seconds?: number;
  tool_name: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
};

interface Tool {
  title: string;
  description: string;
  readOnly?: boolean;
  /** Reaches the npm registry or the hosted service. */
  openWorld?: boolean;
  /** Listed and callable only inside a chat the hub started (AUSTERE_HUB_CHAT is set for the server). */
  hubChat?: boolean;
  /** Needs the hosted service's account: listed only once this machine can share, as help lists publish. */
  account?: boolean;
  properties: Record<string, ArgSchema>;
  required?: string[];
  /** Why these arguments are refused before the CLI runs, or null. */
  reject?: (a: ToolArgs) => string | null;
  run: (a: ToolArgs) => Run[];
}

type RpcId = string | number | null;

/** A JSON-RPC request or notification, once it has a string method. */
type RpcRequest = {
  id?: RpcId;
  method: string;
  params?: { requestId?: RpcId; protocolVersion?: string; name?: unknown; arguments?: unknown };
};

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object";

// 2025-03-26 is left out: it requires JSON-RPC batches, which this server does not accept.
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2024-11-05"];

/** Many MCP clients give up on a tool call after about a minute, so poll returns `timeout` before that. */
const POLL_TIMEOUT_MS = 50_000;

const INSTRUCTIONS = `austere-axi turns plans, comparisons, decisions, code reviews and reports into review pages the user annotates in the browser. Call \`spec\` once per session for the workflow, the file skeleton and the component reference. Results are the CLI's output: where a \`next:\` hint names an \`austere-axi <command>\`, call the tool of that name instead (\`card answer\` is card_answer). A command with no tool here (feedback, archive, unarchive) is not yours to run: poll returns unanswered feedback, and archive or unarchive only when the user asks, at a terminal. A run austere-axi started for a page's notes (its prompt says so) does not poll: it runs the commands its prompt names. Pass absolute file paths. The reviewer judges how a page looks: do not open, screenshot or inspect it yourself unless the user asks. Revise a page only with the \`patch\` tool: send the changed statements (every statement that shows a changed value), never the whole file. \`publish\` puts a page on the hosted service: call it only when the user asks to share a page, and make a page public only when the user asks for that. The publish tools are listed only while cloud features are on and this machine is signed in: if the user asks to share a page and they are missing, or a result says to run \`cloud on\` or \`cloud login\`, ask the user to run \`austere-axi cloud on\` and \`austere-axi cloud login\` at a terminal, then reconnect this server.`;

const file: ArgSchema = {
  type: "string",
  description:
    "Path of the .html page. Use an absolute path; a relative one resolves against the server's working directory.",
};

/** `--session`: for a client whose harness does not name its session in the environment. */
const session: ArgSchema = {
  type: "string",
  description:
    "Optional: the agent session you run in, as <harness>:<id> (omp, copilot, opencode, dsh, claude, codex), when your harness does not set PI_SESSION_ID, COPILOT_AGENT_SESSION_ID, OPENCODE_SESSION_ID, DSH_SESSION_ID or CLAUDE_CODE_SESSION_ID. Stays on this machine.",
};
const withSession = (a: ToolArgs): string[] =>
  typeof a.session === "string" ? ["--session", a.session] : [];

/** A file, or the project of `--project` or of the server's working folder: sessions_list, run_list, attach_status. */
const fileOrProject = (what: string): Record<string, ArgSchema> => ({
  file: {
    type: "string",
    description: `Path of the .html page. Leave out to ${what} a project. Use an absolute path.`,
  },
  project: {
    type: "string",
    description:
      "Without file: the project, as a name, an id, or a folder inside one of its roots (default: the project of the server's working folder).",
  },
});
const notBoth = (a: ToolArgs): string | null =>
  typeof a.file === "string" && typeof a.project === "string"
    ? "pass a file or a project, not both"
    : null;
const fileOrProjectArgs = (a: ToolArgs): string[] =>
  typeof a.file === "string"
    ? ["--", a.file]
    : typeof a.project === "string"
      ? ["--project", a.project]
      : [];

/** The publish tools' shared rule, from the CLI's own help. */
const SHARE_RULE =
  "Only when the user asks to share a page. Needs cloud features on and this machine signed in to the service: when the result says to run `cloud on` or `cloud login`, ask the user to run it at a terminal.";

const TOOLS: Record<string, Tool> = {
  spec: {
    title: "Workflow and component reference",
    description:
      "The page workflow, the HTML file skeleton and the component reference. Call once per session before writing a page. With groups or pack names, returns only those signatures.",
    readOnly: true,
    properties: {
      groups: {
        type: "array",
        items: { type: "string" },
        description:
          "Optional: Layout, Content, Data, Charts, Diagrams, Forms, Buttons, or an installed pack name.",
      },
    },
    run: (a) =>
      a.groups?.length
        ? [{ args: ["spec", "--", ...a.groups] }]
        : [{ args: ["--help"] }, { args: ["spec"] }],
  },
  check: {
    title: "Validate a page",
    description:
      "Validate the page's OpenUI Lang program without a browser: syntax, component names, required props, unresolved references, unreachable statements.",
    properties: {
      file,
      fix: {
        type: "boolean",
        description: 'Write the <meta name="austere-packs"> tag for the packs the page uses.',
      },
      render: {
        type: "boolean",
        description:
          "Also render the page in headless Chrome and report render errors and sideways scrolling as text. Only when the user asks to verify the page.",
      },
    },
    required: ["file"],
    run: (a) => [
      {
        args: [
          "check",
          ...(a.fix ? ["--fix"] : []),
          ...(a.render ? ["--render"] : []),
          "--",
          a.file,
        ],
      },
    ],
  },
  open: {
    title: "Validate and open the review",
    description:
      "Validate the page and open it for review in the browser. Returns the review url; then call `poll` (with draft: patch each pending section in first; the output's next says which).",
    properties: {
      file,
      no_open: {
        type: "boolean",
        description: "Do not launch a browser; give the user the printed url.",
      },
      draft: {
        type: "boolean",
        description:
          "Open from root alone and patch the sections in one at a time while the reviewer watches; the output lists what is pending.",
      },
      session,
    },
    required: ["file"],
    run: (a) => [
      {
        args: [
          "open",
          ...(a.no_open ? ["--no-open"] : []),
          ...(a.draft ? ["--draft"] : []),
          ...withSession(a),
          "--",
          a.file,
        ],
      },
    ],
  },
  poll: {
    title: "Wait for feedback",
    description: `Wait for the reviewer's feedback. One poll covers every page of the checkout of the server's working folder (the root folder it is in; project: every checkout of a project); each batch names its file. file: that page only. On status timeout, call poll again: nothing is lost. replaced: a newer poll took over, maybe your own: stop this one. archived (file poll): the owner archived the page, so it takes no notes: stop, and unarchive only if the user asks. final: true on a batch means that page is done (the reviewer pressed Done or Send & finish): apply it and reply, keep polling while another page you opened is still in review. Feedback comes back until acknowledged: reply for each page (or agent_reply on a file poll), then poll with the cursor it returned.`,
    properties: {
      file: {
        type: "string",
        description:
          "Path of the .html page to wait on. Leave out to wait on every page of the server's checkout. Use an absolute path.",
      },
      project: {
        type: "string",
        description:
          "Without file: wait on every checkout of this project, a name, an id, or a folder inside one of its roots (default: only the checkout of the server's working folder).",
      },
      agent_reply: {
        type: "string",
        description:
          "File polls only. One line for the reviewer: what you changed. For a project poll use the reply tool on each page.",
      },
      cursor: {
        type: "integer",
        minimum: 0,
        description:
          "The cursor the last poll returned: acknowledges that feedback, so it is not returned again. A reply acknowledges it too. On a project poll it acknowledges every page in the answer.",
      },
      after: {
        type: "integer",
        minimum: 0,
        description:
          "Return everything after this cursor again, acknowledged feedback too (0: from the start).",
      },
      timeout_ms: {
        type: "integer",
        minimum: 0,
        description: `Return status timeout after this long (default ${POLL_TIMEOUT_MS}). 0 waits until feedback arrives; use it only if your client allows long tool calls.`,
      },
      session,
    },
    reject: (a) => {
      if (typeof a.file === "string" && typeof a.project === "string")
        return "pass a file or a project, not both";
      if (typeof a.file !== "string" && typeof a.agent_reply === "string")
        return "a reply belongs to one page: use the reply tool for each page, then poll with the cursor";
      return null;
    },
    run: (a) => {
      const args = [
        "poll",
        "--timeout-ms",
        String(a.timeout_ms ?? POLL_TIMEOUT_MS),
        ...withSession(a),
      ];
      if (Number.isInteger(a.cursor)) args.push("--cursor", String(a.cursor));
      if (Number.isInteger(a.after)) args.push("--after", String(a.after));
      // No file: the CLI resolves the project from --project, else from its working folder (this server's).
      if (typeof a.file !== "string")
        return [
          { args: [...args, ...(typeof a.project === "string" ? ["--project", a.project] : [])] },
        ];
      if (typeof a.agent_reply === "string")
        return [{ args: [...args, "--agent-reply-file", "-", "--", a.file], stdin: a.agent_reply }];
      return [{ args: [...args, "--", a.file] }];
    },
  },
  reply: {
    title: "Reply without polling",
    description:
      "Post a short reply to the reviewer without waiting for feedback; marks earlier feedback answered. On a published page the reply also goes to the hosted page (a warning says when it is queued).",
    properties: {
      file,
      text: { type: "string", description: "A line or two; a small Markdown subset renders." },
      cursor: {
        type: "integer",
        minimum: 0,
        description:
          "The cursor the last poll returned; without it the reply acknowledges what that poll handed over.",
      },
      session,
    },
    required: ["file", "text"],
    run: (a) => [
      {
        args: [
          "reply",
          ...(Number.isInteger(a.cursor) ? ["--cursor", String(a.cursor)] : []),
          ...withSession(a),
          "--agent-reply-file",
          "-",
          "--",
          a.file,
        ],
        stdin: a.text,
      },
    ],
  },
  patch: {
    title: "Merge statements into a page",
    description:
      "Merge OpenUI Lang statements into the page's program: a statement with an existing name replaces it, a new name adds it, `name = null` deletes it. Returns the check result.",
    properties: {
      file,
      statements: { type: "string", description: "One or more `name = ...` statements." },
      from: {
        type: "array",
        items: { type: "string" },
        description:
          "Optional: copy parts from other pages first, each `<file>#<statement>[,<statement>…]` (find prints these). Their statements and everything they reference come along; statements may reference them, and a part nothing references is dropped.",
      },
      rev: {
        type: "integer",
        minimum: 1,
        description: "With from: copy from this revision of that page (history lists them).",
      },
      session,
    },
    required: ["file", "statements"],
    reject: (a) =>
      a.rev !== undefined && !a.from?.length
        ? "rev is for from: the revision of the page copied from"
        : null,
    run: (a) => [
      {
        args: [
          "patch",
          ...(a.from ?? []).flatMap((f) => ["--from", f]),
          ...(a.rev !== undefined ? ["--rev", String(a.rev)] : []),
          ...withSession(a),
          "--",
          a.file,
        ],
        stdin: a.statements,
      },
    ],
  },
  find: {
    title: "Find pages that already cover this",
    description:
      "Search the text of every page's statements before writing a page: title, file, copy, statement, component, snippet, age. If a page already covers the request, update it with patch, or copy its parts with patch's from argument. Default: the project of the server's working folder, 8 results; archived pages and files that are gone are left out.",
    readOnly: true,
    properties: {
      words: { type: "string", description: "What to look for, a few words." },
      project: {
        type: "string",
        description:
          "A project to search: a name, an id, or a folder inside one of its roots (default: the server's working folder's).",
      },
      component: {
        type: "string",
        description: "Only statements of this component, e.g. Table or Architecture.",
      },
      limit: { type: "integer", minimum: 1, description: "Up to this many results (default 8)." },
      all: { type: "boolean", description: "Also archived pages and copies whose file is gone." },
    },
    required: ["words"],
    run: (a) => [
      {
        args: [
          "find",
          ...(a.project ? ["--project", a.project] : []),
          ...(a.component ? ["--component", a.component] : []),
          ...(a.limit !== undefined ? ["--limit", String(a.limit)] : []),
          ...(a.all ? ["--all"] : []),
          "--",
          ...String(a.words).split(/\s+/).filter(Boolean),
        ],
      },
    ],
  },
  outline: {
    title: "A page as a tree",
    description:
      "The page's statements as a tree from root: name, component, first words and child count, about 40 tokens a row. Far cheaper than reading the file; then use show for parts.",
    readOnly: true,
    properties: { file },
    required: ["file"],
    run: (a) => [{ args: ["outline", "--", a.file] }],
  },
  show: {
    title: "Read parts of a page",
    description:
      "The source (default) or plain text (text: a table as Markdown, a diagram as its edges) of named statements; none named: all of them. deps adds everything they reference; rev reads an earlier version.",
    readOnly: true,
    properties: {
      file,
      names: { type: "array", items: { type: "string" }, description: "Statement names." },
      plain_text: { type: "boolean", description: "Plain text instead of source." },
      deps: { type: "boolean", description: "Also every statement they reference." },
      rev: {
        type: "integer",
        minimum: 1,
        description: "An earlier revision (history lists them).",
      },
    },
    required: ["file"],
    run: (a) => [
      {
        args: [
          "show",
          ...(a.plain_text ? ["--text"] : []),
          ...(a.deps ? ["--deps"] : []),
          ...(a.rev !== undefined ? ["--rev", String(a.rev)] : []),
          "--",
          a.file,
          ...(a.names ?? []),
        ],
      },
    ],
  },
  history: {
    title: "Versions of a page",
    description:
      "Every version of a page, newest first: when, what made it, the statements it changed and the note behind it.",
    readOnly: true,
    properties: {
      file,
      statement: { type: "string", description: "Only revisions that changed this statement." },
      since: { type: "integer", minimum: 0, description: "Only revisions after this one." },
      limit: {
        type: "integer",
        minimum: 1,
        description: "The newest this many revisions (default 20).",
      },
    },
    required: ["file"],
    run: (a) => [
      {
        args: [
          "history",
          ...(a.statement ? ["--statement", a.statement] : []),
          ...(a.since !== undefined ? ["--since", String(a.since)] : []),
          ...(a.limit !== undefined ? ["--limit", String(a.limit)] : []),
          "--",
          a.file,
        ],
      },
    ],
  },
  restore: {
    title: "Put a page back as it was",
    description:
      "Write the page, or the named statements, back as they were at a revision. It is a patch and a new revision, so nothing is lost.",
    properties: {
      file,
      rev: {
        type: "integer",
        minimum: 1,
        description: "The revision to go back to (history lists them).",
      },
      names: {
        type: "array",
        items: { type: "string" },
        description: "Only these statements; none: the whole page.",
      },
      session,
    },
    required: ["file"],
    reject: (a) => (a.rev === undefined ? "rev is required" : null),
    run: (a) => [
      {
        args: [
          "restore",
          "--rev",
          String(a.rev),
          ...withSession(a),
          "--",
          a.file,
          ...(a.names ?? []),
        ],
      },
    ],
  },
  changes: {
    title: "What changed on pages",
    description:
      "Revisions after a cursor: for each, the statements before and after as text, the notes that caused it and the agent's reply. Returns cursor for the next call. Default: the project of the server's working folder.",
    readOnly: true,
    properties: {
      file: {
        type: "string",
        description: "Path of the .html page. Leave out for a project. Use an absolute path.",
      },
      project: {
        type: "string",
        description: "A project: a name, an id, or a folder inside one of its roots.",
      },
      since: {
        type: "integer",
        minimum: 0,
        description: "Revisions after this cursor (default 0).",
      },
      limit: {
        type: "integer",
        minimum: 1,
        description: "Up to this many revisions (default 20).",
      },
    },
    reject: (a) =>
      typeof a.file === "string" && typeof a.project === "string"
        ? "pass a file or a project, not both"
        : null,
    run: (a) => [
      {
        args: [
          "changes",
          ...(a.project ? ["--project", a.project] : []),
          ...(a.since !== undefined ? ["--since", String(a.since)] : []),
          ...(a.limit !== undefined ? ["--limit", String(a.limit)] : []),
          ...(typeof a.file === "string" ? ["--", a.file] : []),
        ],
      },
    ],
  },
  decisions: {
    title: "The reviewer's decisions",
    description:
      "Forms submitted and buttons pressed (with their values) and batches sent with Send & finish, with page, statement, time and author. Returns cursor for the next call. Default: the project of the server's working folder.",
    readOnly: true,
    properties: {
      file: {
        type: "string",
        description: "Path of the .html page. Leave out for a project. Use an absolute path.",
      },
      project: {
        type: "string",
        description: "A project: a name, an id, or a folder inside one of its roots.",
      },
      since: {
        type: "integer",
        minimum: 0,
        description: "Decisions after this cursor (default 0).",
      },
      limit: {
        type: "integer",
        minimum: 1,
        description: "Up to this many decisions (default 50).",
      },
    },
    reject: (a) =>
      typeof a.file === "string" && typeof a.project === "string"
        ? "pass a file or a project, not both"
        : null,
    run: (a) => [
      {
        args: [
          "decisions",
          ...(a.project ? ["--project", a.project] : []),
          ...(a.since !== undefined ? ["--since", String(a.since)] : []),
          ...(a.limit !== undefined ? ["--limit", String(a.limit)] : []),
          ...(typeof a.file === "string" ? ["--", a.file] : []),
        ],
      },
    ],
  },
  components: {
    title: "Find and install components",
    description:
      "Components and diagram recipes spec leaves out, and packs on npm. list Diagrams says what each diagram type is for; show gives its usage guide and examples. Third-party packs the user has not trusted are refused: ask the user to install them.",
    openWorld: true,
    properties: {
      command: {
        type: "string",
        enum: ["search", "show", "list", "add"],
        description: "search <words>, show <Name...>, list [group], add <npm-package>.",
      },
      args: {
        type: "array",
        items: { type: "string" },
        description:
          "The command's words, component names, group, or one npm package name[@version].",
      },
      pack: {
        type: "string",
        description:
          "show only: look the names up in this pack (core, or an npm package name) when two packs share a name.",
      },
      group: {
        type: "string",
        description: "search only: keep this group's components and recipes, e.g. Diagrams.",
      },
    },
    required: ["command"],
    reject: (a) => {
      if (a.pack !== undefined) {
        if (a.command !== "show") return "pack is only for show";
        if (a.pack !== "core" && !isValidPackName(a.pack))
          return "pack must be core or an npm package name";
      }
      if (a.group !== undefined && a.command !== "search") return "group is only for search";
      // An MCP client installs from the registry only: a folder or .tgz would run local files the user never vetted.
      if (a.command !== "add") return null;
      if (a.args?.length !== 1) return "add takes exactly one npm package name[@version] in args";
      if (looksLikePath(a.args[0]) || !isValidPackName(splitSpec(a.args[0]).name))
        return "add takes an npm package name[@version]; folders and .tgz files are installed from the command line";
      return null;
    },
    run: (a) => [
      {
        args: [
          "components",
          a.command,
          ...(a.pack !== undefined ? ["--pack", a.pack] : []),
          ...(a.group !== undefined ? ["--group", a.group] : []),
          "--",
          ...(a.args ?? []),
        ],
      },
    ],
  },
  sessions_list: {
    title: "Agent sessions of a page",
    description:
      "The agent sessions that opened, patched, polled, replied to or read the feedback of a page: harness, short id, role (author: opened or patched it first; editor: opened or patched it later; listener), last seen, and whether the harness process still runs (alive, exited, unknown). Pass a file for one page; without one, every page of the project (project, else the server's working folder's).",
    readOnly: true,
    properties: fileOrProject("list"),
    reject: notBoth,
    run: (a) => [{ args: ["sessions", "list", ...fileOrProjectArgs(a)] }],
  },
  run_list: {
    title: "Runs of the attached agent",
    description:
      "The runs the owner's attach setting started on a page (a note the owner sent or released starts the attached harness headless): status (queued, waiting_for_session, running, done, failed, stopped, interrupted), why it failed, harness and mode, the notes it was for. Pass a file for one page; without one, every page of the project (project, else the server's working folder's).",
    readOnly: true,
    properties: fileOrProject("list"),
    reject: notBoth,
    run: (a) => [{ args: ["run", "list", ...fileOrProjectArgs(a)] }],
  },
  run_log: {
    title: "Log of one run",
    description:
      "What one run of the attached agent printed (its stdout and stderr, up to 1 MB, kept 30 days), with its status and reason. The id comes from run_list.",
    readOnly: true,
    properties: { id: { type: "string", description: "The run's id, as run_list shows it." } },
    required: ["id"],
    run: (a) => [{ args: ["run", "log", "--", a.id] }],
  },
  attach_status: {
    title: "Attach setting of a page",
    description:
      "Whether an agent is attached to a page (a note the owner sends or releases starts the page's harness headless) and what would stop a run: the setting that applies (the page's, else its project's, else off) and where it comes from, the mode, the session a run resumes, the harness, the model, the last run, and warnings such as a harness without the write grant. Read-only: only the user turns attach on or off, at a terminal or from the review page. Pass a file for one page; without one, the project's default (project, else the server's working folder's).",
    readOnly: true,
    properties: fileOrProject("show"),
    reject: notBoth,
    run: (a) => [{ args: ["attach", "status", ...fileOrProjectArgs(a)] }],
  },
  card_post: {
    title: "Post a card for the owner",
    description:
      "Post a card on the owner's card dashboard: a decision, a plan to approve, a PR ready to merge, or a report. The body is an OpenUI Lang program checked like a page: errors refuse it (and are returned), warnings are returned with the card. A firstmate crewmate passes its task id as task: the post becomes its task's card. Returns the card's id; card_answer reads the owner's answer.",
    properties: {
      title: { type: "string", description: "One line: what the card asks or says." },
      body: {
        type: "string",
        description:
          "The card's OpenUI Lang program, at most 64 KB (without one the card shows the title and detail).",
      },
      kind: {
        type: "string",
        enum: ["plan", "merge"],
        description:
          "A plan to approve or a PR to merge; otherwise worked out (a decision when it has actions, else a note).",
      },
      actions: {
        type: "array",
        items: { type: "string" },
        description:
          "Buttons for the owner, at most four; the one they press comes back in card_answer. Put the one you recommend first: it waits for the body's required answers.",
      },
      no: {
        type: "string",
        description:
          'The card\'s own "no" button, such as "Not now"; it counts in the four. A waiting decision without one gets the hub\'s Decline.',
      },
      project: { type: "string", description: "The project the card is about." },
      task: {
        type: "string",
        description:
          "The task the card is about; a later post for the same project and task replaces it. A firstmate crewmate: its task id (FM_TASK_ID).",
      },
      firstmate: {
        type: "string",
        description:
          "The firstmate home the task belongs to (default: FM_HOME from this server's environment).",
      },
      pictures: {
        type: "array",
        items: { type: "string" },
        description:
          'Screenshot files for the body to draw, PNG, JPEG or WebP, at most 8 of 8 MB each. Use absolute paths. The body names each by its file name: Image("alt", "before.png"). Each post replaces them.',
      },
      files: {
        type: "array",
        items: { type: "string" },
        description:
          "Files to attach, any kind, at most 8 of 8 MB each. Use absolute paths. The owner saves them from the card, or views a PDF, picture, video or text log. Each post replaces them.",
      },
      detail: { type: "string", description: "Plain text under the title when there is no body." },
      url: { type: "string", description: "A link the card points at, such as a PR." },
      priority: { type: "integer", minimum: 0, description: "0 urgent to 3 low." },
      draft: {
        type: "boolean",
        description:
          "Post before the sections exist, for a card with three or more sections or pictures: body's root names them and card_patch writes each. The owner watches them fill in and can answer once none is pending.",
      },
    },
    required: ["title"],
    reject: (a) =>
      a.priority !== undefined && a.priority > 3
        ? "priority is 0 (urgent) to 3 (low)"
        : a.firstmate !== undefined && a.task === undefined
          ? "firstmate needs the task it belongs to"
          : a.draft && a.body === undefined
            ? "draft needs a body that names its sections"
            : null,
    run: (a) => [
      {
        args: [
          "card",
          "post",
          ...(a.draft ? ["--draft"] : []),
          "--title",
          a.title,
          ...(a.kind ? ["--kind", a.kind] : []),
          ...(a.project ? ["--project", a.project] : []),
          ...(a.task ? ["--task", a.task] : []),
          ...(a.firstmate ? ["--firstmate", a.firstmate] : []),
          ...(a.detail ? ["--detail", a.detail] : []),
          ...(a.url ? ["--url", a.url] : []),
          ...(a.priority !== undefined ? ["--priority", String(a.priority)] : []),
          ...(a.actions ?? []).flatMap((label) => ["--action", label]),
          ...(a.no ? ["--no", a.no] : []),
          ...(a.pictures ?? []).flatMap((file) => ["--picture", file]),
          ...(a.files ?? []).flatMap((file) => ["--file", file]),
          ...(a.body !== undefined ? ["--body", "-"] : []),
        ],
        stdin: a.body,
      },
    ],
  },
  card_patch: {
    title: "Write part of a draft card",
    description:
      "Merge OpenUI Lang statements into a card's body, as `patch` does a page's: after card_post with draft, one section with every statement it uses per call, until nothing is pending. Name the card by id, or by task (with project or firstmate, as posted). Errors refuse the patch and leave the card as it was. The patch that writes the last pending name lands the card as a new post.",
    properties: {
      id: { type: "string", description: "The card's id, as card_post returned it." },
      task: { type: "string", description: "Instead of id: the task the card is about." },
      project: { type: "string", description: "With task: the project the card was posted with." },
      firstmate: {
        type: "string",
        description:
          "With task: the firstmate home it belongs to (default: FM_HOME from this server's environment).",
      },
      body: {
        type: "string",
        description: "The statements to merge in (`name = null` deletes one).",
      },
      pictures: {
        type: "array",
        items: { type: "string" },
        description:
          "Screenshot files these statements draw, as for card_post; they are added to the card's, replacing one of the same name. Use absolute paths.",
      },
    },
    required: ["body"],
    reject: (a) =>
      (a.id === undefined) === (a.task === undefined)
        ? "pass one of id or task"
        : a.id !== undefined && (a.project !== undefined || a.firstmate !== undefined)
          ? "project and firstmate go with task"
          : null,
    run: (a) => [
      {
        args: [
          "card",
          "patch",
          ...(a.task ? ["--task", a.task] : []),
          ...(a.project ? ["--project", a.project] : []),
          ...(a.firstmate ? ["--firstmate", a.firstmate] : []),
          ...(a.pictures ?? []).flatMap((file) => ["--picture", file]),
          "--body",
          "-",
          ...(a.id ? ["--", a.id] : []),
        ],
        stdin: a.body,
      },
    ],
  },
  card_reply: {
    title: "Reply in a card's thread",
    description:
      "Say something in the thread of a card you wrote: plain words the owner reads beside their answers and the replies of the Mothership (firstmate's first mate), such as what you did with their answer. Never changes the card or moves it. A firstmate crewmate passes its task id (FM_TASK_ID) as task.",
    properties: {
      text: { type: "string", description: "Your words, at most 8000 characters." },
      task: {
        type: "string",
        description: "Your task id (FM_TASK_ID): the card of the firstmate task you work on.",
      },
      firstmate: {
        type: "string",
        description:
          "The firstmate home the task belongs to (default: FM_HOME from this server's environment).",
      },
    },
    required: ["text", "task"],
    reject: (a) => (a.text.length > 8000 ? "text is at most 8000 characters" : null),
    run: (a) => [
      {
        args: [
          "card",
          "reply",
          ...(a.task ? ["--task", a.task] : []),
          ...(a.firstmate ? ["--firstmate", a.firstmate] : []),
          "--body",
          "-",
        ],
        stdin: a.text,
      },
    ],
  },
  card_answer: {
    title: "Read the owner's answer to a card",
    description:
      "The owner's answer to a card you posted: the button they pressed (or declined), one line per choice question under answers (changed, as proposed, skipped or written in), the body's form values, their reply and notes on parts of the body; `answer: none yet` until they send it. wait_seconds waits for it (call again to keep waiting).",
    readOnly: true,
    properties: {
      id: { type: "string", description: "The card's id, as card_post returned it." },
      wait_seconds: {
        type: "integer",
        minimum: 0,
        description: `Wait up to this long for the answer, at most ${POLL_TIMEOUT_MS / 1000} (default 0: what is there now).`,
      },
    },
    required: ["id"],
    reject: (a) =>
      (a.wait_seconds ?? 0) > POLL_TIMEOUT_MS / 1000
        ? `wait_seconds is at most ${POLL_TIMEOUT_MS / 1000}: call again to keep waiting`
        : null,
    run: (a) => [
      {
        args: [
          "card",
          "answer",
          ...(a.wait_seconds ? ["--wait", `${a.wait_seconds}s`] : []),
          "--",
          a.id,
        ],
      },
    ],
  },
  publish: {
    title: "Publish a page to a hosted share link",
    description: `Upload the page, its installed packs and the images beside it to the hosted service (austere.blundertech.com) and return its share links; again on the same file updates the same link. Invite-only by default: each invite returns that reviewer's own link. Afterwards the local server syncs the page: reviewers' notes reach poll marked remote: true, held for the owner unless auto. ${SHARE_RULE}`,
    openWorld: true,
    account: true,
    properties: {
      file,
      invite: {
        type: "array",
        items: { type: "string" },
        description:
          "Reviewers to invite by name; each gets their own link, revocable with publish_revoke. The same name again keeps its link.",
      },
      expires: {
        type: "string",
        description:
          "The invites of this publish stop working after this long: 30m, 12h, 7d, 2w (default: with the page).",
      },
      unlisted: {
        type: "boolean",
        description: "Anyone with the plain page URL may review, naming themselves.",
      },
      public: {
        type: "boolean",
        description:
          "Anyone can find the page in search and read it, and people sign in to write notes; it stays up until taken down. Not with invite, expires, unlisted or auto. Only when the user asks for a public page.",
      },
      by: {
        type: "string",
        description: "With public: the name shown on the page (default: none).",
      },
      auto: {
        type: "boolean",
        description:
          "Reviewers' notes go straight to the agent instead of being held for the owner. Refused while an agent is attached to the page.",
      },
      no_presence: {
        type: "boolean",
        description: "Viewers do not see who else is on the page or what they clicked.",
      },
      new: { type: "boolean", description: "A fresh link instead of updating this file's." },
    },
    required: ["file"],
    reject: (a) =>
      flagConflict({
        auto: a.auto,
        unlisted: a.unlisted,
        public: a.public,
        by: a.by,
        invite: a.invite,
        expires: a.expires,
      }),
    run: (a) => [
      {
        args: [
          "publish",
          ...(a.invite ?? []).flatMap((n) => ["--invite", n]),
          ...(a.expires !== undefined ? ["--expires", a.expires] : []),
          ...(a.unlisted ? ["--unlisted"] : []),
          ...(a.public ? ["--public"] : []),
          ...(a.by !== undefined ? ["--by", a.by] : []),
          ...(a.auto ? ["--auto"] : []),
          ...(a.no_presence ? ["--no-presence"] : []),
          ...(a.new ? ["--new"] : []),
          "--",
          a.file,
        ],
      },
    ],
  },
  publish_invites: {
    title: "Invites of a published page",
    description:
      "Who can open a published page: its access (invite-only, unlisted or public) and each invite's name, status, link and expiry.",
    readOnly: true,
    openWorld: true,
    account: true,
    properties: { file },
    required: ["file"],
    run: (a) => [{ args: ["publish", "invites", "--", a.file] }],
  },
  publish_revoke: {
    title: "Revoke an invite",
    description:
      "Revoke one reviewer's invite to a published page: that link stops working now, and a page open with it is disconnected. Only when the user asks.",
    openWorld: true,
    account: true,
    properties: {
      file,
      name: { type: "string", description: "The invite's name, as publish_invites lists it." },
    },
    required: ["file", "name"],
    run: (a) => [{ args: ["publish", "revoke", "--", a.file, a.name] }],
  },
  publish_login: {
    title: "Owner sign-in link for a hosted page",
    description:
      "A single-use link that signs the user's own browser in as the published page's owner; the plain page URL then works there for 30 days. Give it to the user only; it is not for reviewers. Only when the user asks.",
    openWorld: true,
    account: true,
    properties: { file },
    required: ["file"],
    run: (a) => [{ args: ["publish", "login", "--", a.file] }],
  },
  publish_list: {
    title: "Your hosted pages",
    description:
      "The account's published pages, from any machine: id, title, local file, URL, whether public, expiry and note count.",
    readOnly: true,
    openWorld: true,
    account: true,
    properties: {},
    run: () => [{ args: ["publish", "list"] }],
  },
  chat_permission: {
    title: "Ask the owner whether a tool call may run",
    description:
      "Claude Code's permission prompt tool for a chat started in the austere-axi hub: it posts a card in the chat, waits for the owner to answer it (Allow once, Allow in this chat or Deny), and returns the verdict as JSON. Claude Code calls it itself; never call it.",
    hubChat: true,
    properties: {
      tool_name: { type: "string", description: "The tool Claude Code wants to run." },
      input: { type: "object", description: "The arguments of that call." },
      tool_use_id: { type: "string", description: "Claude Code's id for the call." },
    },
    required: ["tool_name"],
    reject: (a) => (a.input === undefined ? "input is required" : null),
    run: (a) => [
      {
        args: ["chat", "permit"],
        stdin: JSON.stringify({
          tool_name: a.tool_name,
          input: a.input ?? {},
          tool_use_id: a.tool_use_id,
        }),
      },
    ],
  },
  publish_rm: {
    title: "Delete a hosted page",
    description:
      "Delete a published page from the service now: every link to it stops working. Pass the published file, or a page id from publish_list. Only when the user asks.",
    openWorld: true,
    account: true,
    properties: {
      file: {
        type: "string",
        description: "The published .html page. Use an absolute path.",
      },
      id: { type: "string", description: "A page id, as publish_list shows it." },
    },
    reject: (a) => {
      if (typeof a.file === "string" && typeof a.id === "string")
        return "pass a file or an id, not both";
      if (typeof a.file !== "string" && typeof a.id !== "string")
        return "pass the published file, or a page id from publish_list";
      return null;
    },
    run: (a) => [{ args: ["publish", "rm", "--", typeof a.id === "string" ? a.id : a.file] }],
  },
};

/** Run the CLI once; resolves with what it printed and its exit code. */
function runCli(
  { args, stdin }: Run,
  signal: AbortSignal,
): Promise<{ code: number; text: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
      env: process.env,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    const out: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stdin.on("error", () => {});
    child.stdin.end(stdin ?? "");
    const kill = () => child.kill();
    signal.addEventListener("abort", kill, { once: true });
    child.on("error", (err) =>
      resolve({ code: 1, text: `status: error\nerror: ${err.message}\n` }),
    );
    child.on("close", (code) => {
      signal.removeEventListener("abort", kill);
      resolve({ code: code ?? 1, text: Buffer.concat(out).toString("utf8") });
    });
  });
}

/** What a value of this schema is, for the error when an argument is not one. */
function expected(p: ArgSchema): string {
  if (p.type === "integer")
    return p.minimum ? `an integer of at least ${p.minimum}` : "a non-negative integer";
  return p.type === "array" ? "an array of strings" : `a ${p.type}`;
}

function validate(tool: Tool, a: Record<string, unknown>): string | null {
  for (const key of tool.required || []) {
    const v = a[key];
    if (typeof v !== "string" || !v.trim()) return `${key} is required`;
  }
  for (const [key, v] of Object.entries(a)) {
    const p = tool.properties[key];
    if (!p) return `unknown argument: ${key}`;
    const ok =
      p.type === "array"
        ? Array.isArray(v) && v.every((x) => typeof x === "string")
        : p.type === "integer"
          ? typeof v === "number" && Number.isInteger(v) && v >= (p.minimum ?? 0)
          : typeof v === p.type;
    if (!ok) return `${key} must be ${expected(p)}`;
    if (p.enum && !p.enum.includes(v as string))
      return `${key} must be one of: ${p.enum.join(", ")}`;
  }
  return tool.reject?.(a as ToolArgs) ?? null;
}

async function callTool(
  name: string,
  a: Record<string, unknown>,
  signal: AbortSignal,
): Promise<{ content: { type: "text"; text: string }[]; isError: boolean }> {
  const tool = TOOLS[name];
  if (tool.hubChat && !inHubChat())
    return {
      content: [
        { type: "text", text: "status: error\nerror: this tool is for chats the hub started" },
      ],
      isError: true,
    };
  const bad = validate(tool, a);
  if (bad)
    return { content: [{ type: "text", text: `status: error\nerror: ${bad}` }], isError: true };
  if (typeof a.file === "string") a = { ...a, file: path.resolve(a.file) };
  // validate checked every argument against the tool's schema, and that the required ones are there.
  const args = a as ToolArgs;
  let text = "";
  let isError = false;
  for (const run of tool.run(args)) {
    const r = await runCli(run, signal);
    text += r.text;
    if (r.code !== 0) {
      isError = true;
      break;
    }
  }
  return { content: [{ type: "text", text: text.trimEnd() }], isError };
}

/** The server runs for a chat the hub started: it gets the permission tool and no other server does. */
const inHubChat = () => !!process.env.AUSTERE_HUB_CHAT;

/** The tools, without the publish tools until this machine can share. A client reads the list when it connects. */
function listTools() {
  const share = canShare();
  return Object.entries(TOOLS)
    .filter(([, t]) => (share || !t.account) && (!t.hubChat || inHubChat()))
    .map(([name, t]) => ({
      name,
      title: t.title,
      description: t.description,
      inputSchema: {
        type: "object",
        properties: t.properties,
        required: t.required,
        additionalProperties: false,
      },
      annotations: { title: t.title, readOnlyHint: !!t.readOnly, openWorldHint: !!t.openWorld },
    }));
}

export function runMcp(): Promise<void> {
  const inflight = new Map<RpcId, AbortController>();
  const send = (msg: object) =>
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  const error = (id: unknown, code: number, message: string) =>
    send({ id, error: { code, message } });

  async function handle(msg: RpcRequest): Promise<unknown> {
    const { id, method, params = {} } = msg;
    // A notification (no id) never gets a response; the only one acted on is a cancellation.
    if (id === undefined || id === null) {
      if (method === "notifications/cancelled" && params.requestId !== undefined)
        inflight.get(params.requestId)?.abort();
      return;
    }
    switch (method) {
      case "initialize": {
        const asked = params.protocolVersion;
        return send({
          id,
          result: {
            protocolVersion:
              asked !== undefined && PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "austere-axi", title: "austere-axi", version: VERSION },
            instructions: INSTRUCTIONS,
          },
        });
      }
      case "ping":
        return send({ id, result: {} });
      case "tools/list":
        return send({ id, result: { tools: listTools() } });
      case "tools/call": {
        if (params.name === "end")
          return error(
            id,
            -32602,
            "end was removed in 0.12: a page always takes notes, so there is nothing to end; stop polling and continue in chat",
          );
        if (typeof params.name !== "string" || !Object.hasOwn(TOOLS, params.name))
          return error(id, -32602, `unknown tool: ${params.name}`);
        const args = params.arguments ?? {};
        if (!isRecord(args) || Array.isArray(args))
          return error(id, -32602, "arguments must be an object");
        const ctl = new AbortController();
        inflight.set(id, ctl);
        try {
          const result = await callTool(params.name, args, ctl.signal);
          if (!ctl.signal.aborted) send({ id, result });
        } finally {
          inflight.delete(id);
        }
        return;
      }
      default:
        error(id, -32601, `method not found: ${method}`);
    }
  }

  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      return error(null, -32700, "parse error");
    }
    if (Array.isArray(msg)) return error(null, -32600, "batch not supported");
    if (!isRecord(msg) || typeof msg.method !== "string") {
      if (isRecord(msg) && "id" in msg && !("result" in msg || "error" in msg))
        error(msg.id ?? null, -32600, "invalid request");
      return;
    }
    // A JSON-RPC message with a string method: the protocol's request shape.
    const req = msg as RpcRequest;
    handle(req).catch((err: unknown) => {
      if (req.id !== undefined && req.id !== null)
        error(req.id, -32603, String((isRecord(err) ? err.message : undefined) || err));
    });
  });
  return new Promise<void>((resolve) => {
    lines.on("close", () => {
      for (const ctl of inflight.values()) ctl.abort();
      resolve(undefined);
    });
  });
}
