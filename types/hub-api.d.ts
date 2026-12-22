// Generated from src/shared/hub-api.ts by scripts/hub-api-types.ts: do not edit. Run `npm run hub-api-types`.
// The hub shell's JSON API (`/hub/api/*`): what the server (src/cli/hub-api.ts) sends the
// owner's hub (src/chrome/shell.tsx) and the owner's review header (src/chrome/review-nav.ts). Types only:
// every route is the owner's, behind the owner cookie.

/** Who takes a page's unanswered notes: an agent polling it, the attached agent (in a run, or from the owner's next note), or nobody yet. */
export type Taker = "listening" | "attach_on" | "nobody";

/** The inbox group a page is in. A page that needs the owner is never in another group. */
export type Group = "needs_you" | "waiting_on_agent" | "quiet";

/** Which copies `pages` lists: opened for review and not archived, every copy, or archived ones. */
export type PagesView = "open" | "all" | "archived";

/** The last run of a copy, when it failed. */
export interface FailedRun {
  id: string;
  reason: string | null;
  ended_at: number | null;
}

/** One copy of a page: the file in one root (a worktree), with its own notes and history. */
export interface ShellCopy {
  id: string;
  file: string;
  root: string;
  /** The root's branch, else its folder's name. */
  label: string;
  title: string | null;
  updated_at: number;
  missing: boolean;
  archived: boolean;
  /** Only checked or patched, never opened for review. */
  checked: boolean;
  open: number;
  received: number;
  addressed: number;
  held: number;
  /** open + received + held */
  unanswered: number;
  /** The newest revision, 0 before the first. */
  rev: number;
  /** The newest revision the owner had the page open on, 0 when never. */
  viewed_rev: number;
  /** Revisions since the owner last looked: 0 when they saw the newest one, or never opened it. */
  changed: number;
  /** An agent is polling for this copy's notes. */
  listening: boolean;
  failed_run: FailedRun | null;
  /** Its last run is queued, waiting for its session, or running. */
  run_active: boolean;
}

/** One page (a path in a project) with its copies and the attention fields, computed on the server. */
export interface ShellPage {
  id: string;
  /** Null, with `project`, for a page outside git and every `project add` root. */
  project_id: string | null;
  project: string | null;
  rel_path: string;
  title: string | null;
  updated_at: number;
  /** The newest of its last activity and its newest revision. */
  activity: number;
  /** The copy the title opens: the newest whose file is there, else the newest. */
  open_id: string;
  /** Chip order: copies with unanswered notes first, then one an agent listens on, then the newest. */
  copies: ShellCopy[];
  unanswered: number;
  addressed: number;
  held: number;
  /** The effective attach setting of the page (its copies share it). */
  attach: "on" | "off";
  /** Revisions since the owner looked, or held notes, or a failed run. */
  needs_you: boolean;
  /** Revisions since the owner looked, summed over copies. */
  changed: number;
  /** Copies whose last run failed. */
  failed: number;
  /** Unanswered notes the agent can take (open or received; held ones wait for the owner). */
  waiting_on_agent: boolean;
  /** Who takes them; null when nothing waits on an agent. `attach_on` means the attached agent: see `run_active`. */
  taker: Taker | null;
  /** A run is queued, waiting or running on a copy with such notes. With attach on and none, the owner's next note starts one. */
  run_active: boolean;
  group: Group;
  /** Cloud only: what austere-cloud knows of a page. Absent from the local hub's answers. */
  cloud?: CloudPageFacts;
}

/** How many pages each view of `pages` shows, for one project. */
export interface ViewCounts {
  open: number;
  everything: number;
  archived: number;
  /** Pages with a copy only checked, never opened for review, and not archived. */
  checked: number;
}

/** GET /hub/api/projects */
export interface ProjectSummary {
  id: string;
  name: string;
  /** Main root first. */
  roots: string[];
  /** An older project of the same repository: the command that merges them. */
  same_as: { id: string; name: string; merge: string } | null;
  /** Pages open for review (not archived), unanswered notes on them, and how many need the owner. */
  pages: number;
  unanswered: number;
  needs_you: number;
}

export interface ProjectsResponse {
  projects: ProjectSummary[];
}

/** GET /hub/api/pages?project=&view=open|all|archived */
export interface PagesResponse {
  view: PagesView;
  /** The project filtered on; `id` is empty when `?project=` matched nothing. Null for every project. */
  project: { id: string; name: string; ref: string } | null;
  pages: ShellPage[];
  counts: ViewCounts;
}

/** One unanswered item of a note, for the inbox. */
export interface NoteSummary {
  id: string;
  artifact_id: string;
  at: number;
  kind: string;
  target: string | null;
  text: string | null;
  status: string;
  /** "" for the owner. */
  author: string;
  label: string;
}

export interface InboxPage extends ShellPage {
  /** Its newest unanswered notes (at most 3), over every copy. */
  notes: NoteSummary[];
}

/** A copy whose last run failed. */
export interface InboxRun extends FailedRun {
  artifact_id: string;
  page_id: string;
  title: string;
}

/** GET /hub/api/inbox?project= : pages opened for review, not archived, by group; newest activity first in each. */
export interface InboxResponse {
  project: { id: string; name: string; ref: string } | null;
  needs_you: InboxPage[];
  waiting_on_agent: InboxPage[];
  quiet: InboxPage[];
  /** Reviewer notes held for the owner's release, over every page in the inbox. */
  held: number;
  failed_runs: InboxRun[];
}

/**
 * Why a page is in its group. needs_you: `failed_run` (wins), `changed`, `held_notes`. waiting_on_agent: who takes the
 * notes, as `Taker`. quiet: `quiet`. A client treats a value it does not know as plain text: later tickets may add values.
 */
export type SidebarReason =
  | "failed_run"
  | "changed"
  | "held_notes"
  | "listening"
  | "attach_on"
  | "nobody"
  | "quiet";

/** One inbox row of `GET /hub/api/sidebar`. Later tickets add fields; a client ignores the ones it does not know. */
export interface SidebarRow {
  /** The page's id. */
  id: string;
  /** The copy the row opens (`/hub/open/<open_id>`). */
  open_id: string;
  title: string | null;
  rel_path: string;
  project_id: string | null;
  project: string | null;
  /** The newest of the page's last activity and its newest revision (ms): the time the row shows, and its order. */
  activity: number;
  group: Group;
  reason: SidebarReason;
  /** The last run of a copy failed: the red alert icon, over every other state. */
  failed: boolean;
  /** A run is queued, waiting for its session, or running on a copy. */
  run_active: boolean;
  /** The agent made a revision the owner has not opened. */
  unseen_version: boolean;
}

/** The sidebar's Inbox section: the head of the inbox (needs you, then waiting on agent, then quiet; newest activity first in each). */
export interface SidebarInbox {
  /** At most 10. */
  rows: SidebarRow[];
  /** Pages open for review, not archived: every row the inbox view would list. */
  total: number;
  /** How many of those need the owner (the inbox view's Needs you group), with or without a project. */
  needs_you?: number;
  /** How many cards wait on the owner (the Inbox's cards in the groups that need them); the Inbox tab adds it to `needs_you`. */
  cards_need?: number;
}

/**
 * A run of one project's open pages, newest activity first (equal activity by page id).
 * The cursor is stable only for pages that stay in the same place: an archive between clicks, or a move of a row already
 * shown, skips and repeats nothing. A page below the cursor that gets new activity moves above it: Load more never returns
 * it, and the list is missing it until the sidebar is fetched again.
 */
export interface SidebarProjectPage {
  /** At most 5. */
  rows: SidebarRow[];
  /** Open pages of the project left to list from this point on, this run included (from the start: the project's open pages). */
  total: number;
  /** Pass as `?after=` to `GET /hub/api/sidebar/project/<id>` for the next 5; null when this run is the last. */
  next: string | null;
}

/** One project in the sidebar: its name and its open pages (`total`, the first 5 as `rows`, `next`). */
export interface SidebarProject extends SidebarProjectPage {
  id: string;
  name: string;
}

/** The sidebar's Projects section. */
export interface SidebarProjects {
  /** Projects with at least one open page, the one with the newest activity first. Projects with none are left out. */
  items: SidebarProject[];
  /** Every project, the hidden ones too: the N of "All N projects". */
  total: number;
}

/**
 * GET /hub/api/sidebar : the owner's frame reads its counts and pinned pages here. Each section is one key; keys are only
 * ever added.
 * The All pages count is `inbox.total` (the pages open for review); the pending access requests are `waiting.length` of GET /hub/api/people/requests.
 */
export interface SidebarResponse {
  inbox: SidebarInbox;
  projects: SidebarProjects;
  /** The pinned pages, in the owner's order: every one, as rows like the inbox's. Empty: there is no Pinned group. A pinned page that is archived (it is unpinned then) or gone is not here. */
  pins: SidebarRow[];
}

/** GET /hub/api/sidebar/project/<id>?after=<cursor> : the next 5 open pages of a project. 404 for an unknown project, 400 for a cursor that is not a `next` it gave. */
export type SidebarProjectMoreResponse = SidebarProjectPage;

/**
 * GET /hub/api/pulse : whether anything the hub lists may have changed. The owner's app reads its lists again when
 * `tick` is not the one it saw last. With `HubBoot.events` it is sent this as the `pulse` event of GET /hub/api/events,
 * once on connect and again when any field changes, and asks every `HubBoot.pulse` ms only while it has no such stream.
 * Neither asking nor the stream is use: they never keep an idle server up.
 */
export interface PulseResponse {
  /**
   * Compare for equality only. Moves as a chat's session record (a file of Claude Code's) grows or its process ends:
   * the Chats screen reads again. Absent where there is none (austere cloud).
   */
  chats?: string;
  /**
   * Compare for equality only. Moves as a firstmate home's ledger (a file of firstmate's) or a crewmate's own session
   * file grows. Absent where there is none (austere cloud).
   */
  fleet?: string;
  /**
   * Compare for equality only. Moves when hub.db is written, by the server or by another process (`check`, `patch`,
   * a run), and when the server restarts; a read moves nothing.
   */
  tick: string;
  /**
   * The server's run: compare for equality only. Moves when the server restarts and at no other time. Settings, which
   * does not follow `tick`, is read again when it moves.
   */
  run: string;
}

/** What a card is: worked out from what happened, never declared (src/cli/cards.ts). */
export type CardKind = "attention" | "decision" | "plan" | "merge" | "note";

/** open: waits on the owner (a note: until seen); working: an agent is on it; sent: the owner answered and the agent has not taken it; done: nothing left. */
export type CardState = "open" | "working" | "sent" | "done";

/** The dashboard's groups, in this order; a card is in exactly one. */
export type CardGroup =
  | "Stopped on you"
  | "Holding up work"
  | "Waiting on you"
  | "New since you looked"
  | "Sent"
  | "Quiet";

/** A button on a card. */
export interface CardAction {
  label: string;
  /** The author's own "no" to the question, so the hub adds no Decline of its own. */
  declines?: true;
}

/** A note the owner left on a part of a card's body (select-to-annotate, or the Annotate tool). */
export interface CardNote {
  note: string;
  /** The words selected, or the part's own text. */
  quote?: string;
  /**
   * What the note is on: the part clicked inside a statement, as its component names it (`step 1`, `fact 2`,
   * `part 3`, `Blast radius`), else the statement's name.
   */
  part?: string;
}

/** How an answer stands against the author's default. */
export type CardAnswerHow = "changed" | "proposed" | "skipped" | "written";

export interface CardAnswerQuestion {
  name: string;
  /** The values picked among the question's options, and their labels. */
  values: string[];
  labels: string[];
  how: CardAnswerHow;
  /** What was written under "Something else". */
  written?: string;
}

/** The owner's answer to a card: the button pressed, the body's form values, the reply and the notes; any may be empty. */
export interface CardAnswer {
  action: string | null;
  values: Record<string, unknown> | null;
  reply: string | null;
  notes: CardNote[];
  /** The body's choice questions, each with how it stands against the author's default. */
  questions?: CardAnswerQuestion[];
  /** The owner pressed the hub's own Decline: none of what the card offered. */
  declined?: true;
  /** When it was sent (ms since the epoch); set by the server. */
  sent_at?: number;
  /** How it reached the card's source: `card answer` (an agent's card) or the firstmate command that took it. */
  via?: string;
  /** Set when Run in Terminal answered Done: the version it answered, so what the owner had begun on it is kept. Set by the server. */
  ran_on?: number;
  /**
   * The body's form state as the owner sent it, so the card draws their picks again wherever it is opened. The hub's
   * alone: `card answer` and firstmate get `values` and `questions`. Absent for a decline, a body with no form, or one
   * too large to keep.
   */
  form?: Record<string, unknown>;
}

/**
 * One line of a card's thread. `you`: an answer you sent to the Mothership; `firstmate`: its reply; `crewmate`: the
 * crewmate that wrote the card. Times are ms.
 */
export interface CardMessage {
  id: number;
  /** `terminal`: what Run in Terminal on a step brought back: a line with its exit status, then its last output lines. */
  who: "you" | "firstmate" | "crewmate" | "terminal";
  text: string;
  at: number;
  /** `you` only, for an answer that went in as an inbox note: false while the note is saved in the Mothership's inbox but the Mothership is not woken yet. A crewmate's record is always written whole, so this is true. */
  announced?: boolean;
  /** `you` only: when the recipient took it (the Mothership its note, the crewmate its record moved to handled/); null before. */
  taken_at?: number | null;
  /** `you` only: who the answer went to. `crewmate`: straight to the crewmate that wrote the card, through firstmate's `fm-send.sh`; absent or `firstmate`: to the Mothership. */
  to?: "firstmate" | "crewmate";
  /** `you` only: why an answer that belonged to the crewmate went to the Mothership instead (fm-send refused it). */
  fallback?: string;
}

/** A later version of a card: when it was written, what changed in words, and the statements that changed. */
export interface CardRevision {
  rev: number;
  at: number;
  /** "Changed the text and the choices". */
  summary: string;
  changed: string[];
}

/** A pull request as its host last said it stands. */
export interface PrFacts {
  state: "open" | "merged" | "closed";
  /** `none`: no check ran on its head commit. */
  checks: "passed" | "failed" | "running" | "none";
  /** The names of the failed checks, at most the first 100 the host lists. */
  failed: string[];
  /** `null`: the repository asks for no review. */
  review: "needed" | "approved" | "changes" | null;
  additions: number;
  deletions: number;
}

/** The pull request a card names; `facts` is null while the server has not read it, or could not. */
export interface CardPr {
  url: string;
  number: number;
  facts: PrFacts | null;
}

/** A file attached to a card (`card post --file`); its bytes are at `/hub/card/<id>/file/<name>` (`?save` to download). */
export interface CardFile {
  name: string;
  /** Bytes. */
  size: number;
  /** A PDF, picture, video or text: a browser can show it. */
  view: boolean;
}

/** A card as the hub lists it. Times are ms since the epoch. */
export interface HubCard {
  id: string;
  /** `agent` (card post) or the tool it came from (`firstmate`). */
  source: string;
  /** Which instance of the source: a firstmate home; for `agent`, the project. */
  source_ref: string;
  project: string | null;
  task_key: string | null;
  kind: CardKind;
  /** `app`: the source itself raised it (a failed task, a merge); `agent`: a worker wrote it. */
  raised_by: "app" | "agent";
  /** 1: the worker is stopped until the owner answers. */
  stopped: number;
  /** How many tasks wait on this card's task. */
  holds: number;
  /** 0 urgent .. 3 low; null unknown. */
  priority: number | null;
  title: string;
  /** Plain text: a status line, a hold reason. */
  text: string | null;
  url: string | null;
  /** Set when `url` is a GitHub pull request. */
  pr: CardPr | null;
  actions: CardAction[];
  state: CardState;
  created_at: number;
  updated_at: number;
  seen_at: number | null;
  group: CardGroup;
  /** Attention order: app attention 40, decision, plan or merge 30, app note 25, note 15. */
  score: number;
  /** OpenUI Lang to render: the worker's, or a plain one made from the title and text (`body_default`). */
  body: string;
  body_default: boolean;
  /**
   * Set while the card is being written (`card post --draft`): the names its body still lacks, and when it was last
   * written. It takes no answer and does not count as needing you, and keeps the group it was in (a new one is Quiet).
   */
  draft?: { pending: string[]; at: number };
  /** The chat (a Claude Code session with the plugin) that posted it; absent for a card no chat posted. */
  chat?: string;
  /** The files attached to the card, in the order posted; absent when there are none. */
  files?: CardFile[];
  /**
   * The names and byte sizes of the body's pictures ("a.png:1200,b.webp:340"); absent when it has none. Compare for
   * equality only: a frame loads its pictures by address, so it loads again when this changes.
   */
  pictures?: string;
  /** The owner's last answer, or null. Posting the card again clears it. */
  answer: CardAnswer | null;
  /** The thread, oldest first: your answers, whether they were taken, and the replies. Posting the card again keeps it. */
  thread: CardMessage[];
  /** Every version after the first, oldest first: the thread's "Changed the text" lines. */
  revisions?: CardRevision[];
  /** The statements that differ from the version you last saw (none when you have seen the newest, or never looked). */
  since_changed?: string[];
  /** Who owes the next word: the Mothership, while the card is Sent and your last answer went in as an inbox note with no reply yet; the crewmate, while your last answer went straight to it (its steering record) and it has not replied; else null. */
  answers_next: "firstmate" | "crewmate" | null;
  /** The agent that posted the card has been given the answer (a chat reads it with its next message; false until then, and for any card whose answer went elsewhere). */
  answer_read: boolean;
  /** No answer can reach whoever asked, such as a firstmate home no longer read: the card can only be put away. */
  unanswerable?: true;
  /** A firstmate card's Mothership, from `ready` as the card pass last read it (`unknown`: never read, or not a firstmate card). */
  mate: "ready" | "away" | "offline" | "unknown";
  /** A reply came after you last saw the card. A reply never moves the card between groups. */
  unread_reply: boolean;
}

/**
 * GET /hub/api/cards?group=&kind=&project=&source=&q=&sort=attention|newest|oldest : every group in order, each
 * sorted (attention: score, then priority, then the oldest). Live: read it again when the pulse's `tick` moves.
 */
export interface CardsResponse {
  groups: { group: CardGroup; cards: HubCard[] }[];
}

/** POST /hub/api/cards/seen {ids} or {all: true}: how many cards were unseen; POST /hub/api/cards/<id>/done. */
export interface CardsResult {
  ok: true;
  seen?: number;
}

/** POST /hub/api/cards/answers {answers: [{id, answer}]}: send answers, one or several at once. */
export interface CardAnswersRequest {
  /** `version` is the card's `updated_at` the answer was written for; an answer to any other version is refused. */
  answers: { id: string; version: number; answer: CardAnswer }[];
}

/** Each answer's outcome, in order: sent (the card is in Sent) or why not (it stays as it was, the draft kept). */
export interface CardAnswersResult {
  ok: true;
  /** `version`: the card's `updated_at` once sent. */
  results: { id: string; sent: boolean; via?: string; version?: number; error?: string }[];
}

/**
 * A card drawn from the chat's own record, with no token spent on it: it asks nothing, so the Inbox never lists it.
 * `id` is stable (the tool call's), so a card the record updates (a to-do list ticking) is the same one.
 */
export type RecordCard = SubtaskCard | TodoCard | FilesCard;

/** A subagent the chat started: what it was asked, where it stands and what it answered. */
export interface SubtaskCard {
  kind: "subtask";
  id: string;
  at: number;
  goal: string;
  /** `ended`: it stopped writing without finishing. */
  state: "running" | "done" | "failed" | "ended";
  /** The agent's last words, first 600 characters; null while it has none. */
  result: string | null;
  /** The subagent's id (`?agent=` opens its chat); null until Claude Code names it. */
  agent: string | null;
}

/** The agent's own task list. */
export interface TodoCard {
  kind: "todo";
  id: string;
  at: number;
  items: { text: string; status: "pending" | "in_progress" | "completed" }[];
}

/** What one turn of the agent edited, file by file, with the diff of each. */
export interface FilesCard {
  kind: "files";
  id: string;
  at: number;
  files: {
    path: string;
    added: number;
    removed: number;
    /** The edits one after another as diff lines: `-` removed, `+` added, ` ` unchanged context; cut at 8000 characters. */
    diff: string;
  }[];
}

/** One turn of a chat. Times are ms since the epoch. */
export interface ChatTurn {
  id: string;
  /**
   * The owner's words, the agent's, or `note`: what the summary hook had the agent do, as one line. A note's text is
   * Updated the summary, Summary update refused, Updating the summary, or Summary not updated.
   */
  who: "you" | "mate" | "note";
  at: number;
  /** As written: may be markdown. Empty for a turn of tool calls only. */
  text: string;
  /** The agent's tool calls in this turn, one line each ("Bash: run the tests"); the page folds them. */
  tools?: string[];
  /** The agent's thinking in this turn, its first 4000 characters; the page folds it. */
  thinking?: string;
  /** `note` turns: what the agent said while doing it; the page folds it. */
  detail?: string;
  /** The ids of the cards posted during this turn, which ends where they were. */
  cards?: string[];
  /** The cards drawn from the record that this turn's tool calls made, where they ran. */
  records?: RecordCard[];
  /** Sent from the hub, through firstmate's inbox (the rest of the owner's turns were typed in its terminal); or `reply`: the Mothership's published answer to such a message. */
  via?: "hub" | "reply";
  /** A hub-sent turn: when the Mothership took the note, null while it has not; absent for other turns. */
  taken_at?: number | null;
  /** A hub-sent turn saved but without a wake (the Mothership was not woken yet). */
  unwoken?: boolean;
}

/**
 * `working`: its turn is running; `waiting`: a card it posted waits on the owner; `idle`: its Claude Code is open and
 * neither; `ended`: that process is gone.
 */
export type ChatStatus = "working" | "waiting" | "idle" | "ended";

/** A subagent of a chat: read only, nested under it. */
export interface ChatAgent {
  id: string;
  /** Claude Code's agent type ("general-purpose"). */
  type: string;
  description: string;
  finished: boolean;
  updated_at: number;
}

/** A chat: a Claude Code session with austere-axi's plugin on, and those a `/clear` continued it in. */
export interface ChatSummary {
  /** The first session's id. */
  id: string;
  title: string;
  status: ChatStatus;
  cwd: string | null;
  branch: string | null;
  updated_at: number;
  /** Cards it posted that wait on the owner. */
  waiting: number;
  subagents: ChatAgent[];
  /** Set on a chat the hub started itself (`POST /hub/api/chats`); absent on a Claude Code session the plugin shows. */
  hub?: HubChatInfo;
}

/** Where a hub chat works: a git worktree of its own, the picked folder itself, or the folder read only. */
export type HubChatPlace = "worktree" | "folder" | "readonly";

/** Whether the agent may start subagents of its own (Claude Code's Agent tool), or only when the owner asks. */
export type HubChatSubchats = "agent" | "ask";

/** What a hub chat was started with, and whether its Claude Code process runs now. */
export interface HubChatInfo {
  /** The chat this one is a subchat of, or null. */
  parent: string | null;
  folder: string;
  place: HubChatPlace;
  subchats: HubChatSubchats;
  model: string | null;
  /** Its Claude Code process runs now (an idle chat releases it and resumes on the next words). */
  running: boolean;
  /** A turn is running, which a card the chat waits on does not end: Stop stays. */
  turn: boolean;
  /** Why the last start or turn failed, when it did. */
  error: string | null;
}

/** `POST /hub/api/chats`: start a chat. `task` is the owner's first words. */
export interface NewChatRequest {
  task: string;
  folder: string;
  place?: HubChatPlace;
  subchats?: HubChatSubchats;
  model?: string;
}

/** `POST /hub/api/chats/<id>/subchat`: a subchat of this chat, in a worktree of its own. */
export interface NewSubchatRequest {
  task: string;
}

/** `POST /hub/api/chats/<id>/send` {text}, `/stop` and `/settings` {subchats}: what happened. */
export interface ChatActionResponse {
  ok: true;
  id: string;
}

/** `GET /hub/api/chats/<id>/live`: what the agent is saying and doing right now, before its record holds it. */
export interface ChatLiveResponse {
  working: boolean;
  thinking: string;
  text: string;
  /** The tool call being written, or running. */
  tool: string | null;
}

/** GET /hub/api/chats: every chat, the most recently active first. */
export interface ChatsResponse {
  chats: ChatSummary[];
}

/** A review page a chat wrote: the ticket's summary and its other tabs. `/s/<id>` opens it. */
export interface ChatPage {
  id: string;
  title: string | null;
  /** The page's file name. */
  file: string;
  /** The chat's own summary page (the agent keeps it up to date). */
  summary: boolean;
  /** Notes on it that no agent has answered. */
  notes: number;
}

/** GET /hub/api/chats/<id>: one chat's conversation, and the facts austere-axi reads about it. */
export interface ChatDetailResponse extends ChatSummary {
  turns: ChatTurn[];
  working: { since: number; doing: string | null } | null;
  /** Older turns were left out (only the end of a long session is read). */
  more: boolean;
  /** The sessions it spans, oldest first. */
  sessions: string[];
  /** Its folder is a linked git worktree. */
  worktree: boolean;
  /** Commits on its branch that the default branch does not have; null when git cannot say. */
  ahead: number | null;
  prs: CardPr[];
  /** The summary page first, then the other pages its sessions wrote, newest first; archived pages are left out. */
  pages: ChatPage[];
  /** The cards the chat posted, each as `GET /hub/api/cards/<id>` shows it, in the order posted. */
  cards: HubCard[];
  model: string | null;
  /**
   * Claude Code's estimate at API prices, over the chat's sessions that have one: it writes it when a session is
   * cleared or ends, so a chat still in its first session has none.
   */
  spent: { usd: number; ms: number } | null;
}

/** GET /hub/api/chats/<id>?agent=<agent id>: one subagent's conversation. */
export interface ChatAgentResponse {
  agent: ChatAgent;
  turns: ChatTurn[];
  more: boolean;
}

/** What a line of `GET /hub/api/activity` says happened. */
export type ActivityKind =
  | "started"
  | "report"
  | "asks"
  | "blocked"
  | "failed"
  | "done"
  | "pr_ready"
  | "merged"
  | "cleaned_up"
  | "answer"
  | "taken"
  | "reply";

/** One thing that happened in a firstmate home: a line of its ledger, or of a card's thread. */
export interface ActivityLine {
  /** Stable between reads. */
  id: string;
  /** When (ms). */
  at: number;
  kind: ActivityKind;
  text: string;
  /** The firstmate task; null for a message sent from the removed Mothership view. */
  task: string | null;
  project: string | null;
  /** The task's card, when it has one. */
  card: string | null;
}

/** GET /hub/api/activity: the newest 200 lines of every firstmate home, oldest first. */
export interface ActivityResponse {
  lines: ActivityLine[];
}

/** What a crewmate is doing now: its newest tool call, or its last report when that one is newer. */
export interface CrewNow {
  /** The line: one tool call, or the report's words. */
  text: string;
  /** When it was written (ms). */
  at: number;
  /** Whether it came from its own session (a live tool call) or from its last report. */
  live: boolean;
}

/** One crewmate a firstmate home has not cleaned up yet. Times are ms. */
export interface CrewMember {
  home: string;
  task: string;
  card: string | null;
  /** The task's title in the home's backlog. */
  title: string | null;
  project: string | null;
  harness: string | null;
  /** The model it uses: the one its last reply names, else the one the ledger asked for. */
  model: string | null;
  /** firstmate's `current_state.state` at the last snapshot (`working`, `parked`, `done`, `blocked`, `paused`, `failed`, `unknown`), or `gone` once its terminal is; null before the first snapshot. A Claude Code crewmate's own session replaces the snapshot's plain `working` with `working` or `idle`. */
  state: string | null;
  /** `current_state.detail`, when it says more than the last report. */
  detail: string | null;
  /** What it is doing now; null when it has neither a tool call nor a report. */
  now: CrewNow | null;
  /** The last status line it wrote. */
  report: { state: string | null; text: string | null; at: number } | null;
  /** Its pull request, and what GitHub or no-mistakes last said of it (null: neither is read for it). */
  pr: {
    url: string;
    checks: "passing" | "failing" | "running" | "conflicts" | "merged" | "closed" | null;
  } | null;
  /** When it was started; null when the ledger never said. */
  since: number | null;
}

/** GET /hub/api/crew: the Mothership (of the first home added) and every home's live crewmates, oldest first. */
export interface CrewResponse {
  /** `unknown` also where no firstmate home is added. */
  mate: "ready" | "away" | "offline" | "unknown";
  /** What the Mothership is doing now. */
  working: { since: number; doing: string | null } | null;
  crew: CrewMember[];
}

/** A statement whose text matches a search. */
export interface PartHit {
  artifact_id: string;
  page_id: string | null;
  title: string | null;
  file: string;
  copy: string;
  statement: string;
  component: string;
  snippet: string;
}

/** GET /hub/api/search?q= : pages by title, path or project; parts by their text (the content index). */
export interface SearchResponse {
  q: string;
  pages: ShellPage[];
  parts: PartHit[];
}

/** GET /hub/api/page/<copy id>: what the review header and the quick switcher show for one copy. */
export interface CopySummary {
  id: string;
  title: string | null;
  file: string;
  rel_path: string;
  project: { id: string; name: string } | null;
  /** Every copy of the page opened for review (and this one), newest first. */
  copies: { id: string; label: string; missing: boolean; archived: boolean }[];
  unanswered: number;
  rev: number;
  viewed_rev: number;
  attach: "on" | "off";
}

/** One item of a note in the Notes view. */
export interface NoteRow extends NoteSummary {
  device_id: string | null;
  remote: boolean;
  title: string | null;
  file: string;
  project: string | null;
  project_id: string | null;
}

/** GET /hub/api/notes?q=&status=&project=&author=&device= */
export interface NotesResponse {
  notes: NoteRow[];
  /** Reviewer names with notes. */
  authors: string[];
  device: { id: string; name: string } | null;
  project: { id: string; name: string; ref: string } | null;
}

/** One agent run in the Runs view. */
export interface RunItem {
  id: string;
  kind: string;
  status: string;
  reason: string | null;
  harness: string | null;
  mode: string | null;
  started_at: number | null;
  ended_at: number | null;
  artifact_id: string | null;
  title: string | null;
  file: string | null;
}

/** GET /hub/api/runs?project= : the newest 100. */
export interface HubRunsResponse {
  runs: RunItem[];
  project: { id: string; name: string; ref: string } | null;
}

/**
 * POST /hub/api/page/<copy id>/archive and /unarchive, body `{ids?}`. Without ids: archive every open copy of the
 * page, or unarchive every archived one. With ids (copies of that page): exactly those, as Undo does with `ids` below.
 */
export interface ArchiveResult {
  ok: true;
  /** The copies it changed. */
  ids: string[];
}

/**
 * POST /hub/api/page/<copy id>/pin and /unpin, no body: pin the page that holds the copy (last), or unpin it. Both are idempotent:
 * pinning a pinned page keeps its place, unpinning an unpinned one changes nothing. 404 for a copy the hub does not know.
 * Pin is 409 when the page has no copy open for review (archived, or only checked). Archiving a page unpins it; unarchiving does not pin it again.
 */
export interface PinResult {
  ok: true;
  /** Every pinned page's id (`SidebarRow.id`), in order, after the change. */
  pins: string[];
}

/**
 * POST /hub/api/pins/order, body `{ids: string[]}`: the pinned pages' ids (`SidebarRow.id`) in their new order. Pins the list
 * leaves out follow it, in their order. 400 when `ids` is not an array of distinct strings; 409 (nothing changes) when one is
 * not pinned (unknown, or unpinned since the client read it): the client reads the sidebar again.
 */
export interface PinOrderBody {
  ids: string[];
}

/** Where the owner moved a page: a project's id (`SidebarProject.id`), or null for "No project". */
export interface PageMove {
  project: string | null;
}

/**
 * POST /hub/api/page/<copy id>/move, body `{move: PageMove | null}`: put the page that holds the copy (every copy of it, whatever
 * worktree or checkout) in that project, or in "No project" (`{move: {project: null}}`), and keep it there: opening or publishing
 * any copy again files it there, whatever the folder rules say. `{move: null}` removes the move: the folder rules decide again.
 * Both mean different things ("No project" is a move, `null` is no move at all). The page keeps its id, notes and history.
 * Owner only. 404 for a copy the hub does not know or a project that does not exist; 400 when `move` is not `null` or `{project: string | null}`.
 */
export interface MoveBody {
  move: PageMove | null;
}

/**
 * The answer to a move. Undo is the same route with `{move: previous}`: it restores exactly the state before, "no move" (null)
 * included, and never pins the page to the project its folder gave it.
 */
export interface MoveResult {
  ok: true;
  /** The move now in force: what the request asked for. */
  move: PageMove | null;
  /** The move in force before this one; null when there was none. */
  previous: PageMove | null;
  /** The page's project after the move (the copy's `project_id`): the move's project, or what the folder rules give, or null. */
  project: string | null;
}

// ── Settings: the owner's page for the local server. People uses /hub/api/people (src/cli/server.ts). ──

/**
 * An address the server answers on: this computer (loopback), Tailscale, the local network Settings switched on
 * (reviewers only), or one added at a terminal (`AUSTERE_AXI_HOST`, `--also-listen`).
 */
export interface ListenAddress {
  kind: "this_computer" | "tailscale" | "local_network" | "added";
  host: string;
  url: string;
}

/**
 * Settings → Network → Local network: the address switched on (null: off, the default), whether the server
 * listens there now and at which URL, and this computer's local-network addresses.
 */
export interface LocalNetwork {
  address: string | null;
  listening: boolean;
  url: string | null;
  choices: { address: string; iface: string }[];
}

/** How the server stays up: a service runs it (`server install`), it was started to stay on, or it stops after `idle_minutes` without use. */
export interface AlwaysOn {
  mode: "service" | "kept_on" | "idles";
  supervisor: "systemd" | "launchd" | "schtasks" | null;
  /** The systemd unit, launchd label or Task Scheduler task that runs it. */
  unit: string | null;
  idle_minutes: number | null;
}

/** A page someone has open now, and who: the owner's tabs and reviewers' devices, by name. */
export interface PageViewers {
  id: string;
  title: string;
  file: string;
  viewers: { name: string; role: "owner" | "reviewer" }[];
}

/** GET /hub/api/settings */
export interface SettingsResponse {
  network: {
    port: number;
    addresses: ListenAddress[];
    /** The address links for teammates and phones use, and what set it; null: only this computer listens, so no link can be shared. */
    share: { url: string; from: "link_url" | "link_host" | "tailscale" | "host" | "lan" } | null;
    /** This machine on Tailscale, as Tailscale said last; null: Tailscale is not running here (or is turned off for this server). */
    tailscale: { ip: string; dns_name: string | null } | null;
    /** Whether the server listens on the tailnet, so `tailscale whois` names who comes in over it. */
    tailscale_names: boolean;
    lan: LocalNetwork;
    always_on: AlwaysOn;
  };
  review: {
    /** A new reviewer's notes go straight to the agent (true) or wait for the owner (false, the default). */
    auto: boolean;
    viewing: PageViewers[];
  };
  cloud: CloudSettings;
  /** Settings → Appearance: the owner's theme for the hub and their review pages. */
  appearance: { theme: ThemeChoice };
  /** Copies opened for review whose file is gone: what "Archive missing pages" puts away. */
  missing: number;
  /** Project folders (roots) that are gone from disk: forgetting one archives its pages (`project forget-root --drop`). */
  gone_folders: string[];
  about: {
    version: string;
    state_dir: string;
    /** The newest CLI that called this server, when it is newer than the server; null otherwise. */
    newer_cli: string | null;
  };
}

/**
 * The cloud switch: GET /hub/api/settings's `cloud`, and GET|POST /api/settings/cloud {on}. Off by
 * default: `publish`, `clone`, `cloud login|whoami` and hosted-page sync refuse, and only local features work.
 */
export interface CloudSettings {
  on: boolean;
  /** The service cloud.json belongs to, else the one `publish` would use. */
  service: string;
  /** The account this machine is signed in as (cloud.json, never asked of the service); null when signed out. */
  account: string | null;
  /** Pages this machine published (cloud.json): with cloud off they stay up but no longer sync. */
  published: number;
  /**
   * Settings › Hosted pages › Publish from the browser: whether the hub may publish a page (`PublishRequest`). Stored in the hub's
   * settings; its first value is on when this machine is signed in to the hosted service (holds a cloud account), else off. Only the owner changes it
   * (POST /hub/api/settings/hosted-pages {on}). The CLI's `publish` ignores it.
   */
  hosted_pages: boolean;
}

/** Why a hosted-page route refused, when the answer is `{ error, code }`. */
export type HostedErrorCode =
  | "hosted_pages_off" // the Hosted pages setting is off (409, publish only)
  | "cloud_off" // cloud features are off (409)
  | "unreachable" // the service could not be reached (502)
  | "login_required" // this machine is not signed in to the service (409)
  | "attach_on" // `auto` while an agent is attached to the page: refused, nothing published (409)
  | "published_attach_on" // published with `auto`, but attach turned on meanwhile: the page is live, the body has `url` (409)
  | "not_published"; // the page has no hosted link from this machine (404, revoke)

/** One invite on a hosted page. */
export interface HostedInvite {
  name: string;
  /** The reviewer's own link; only when this machine made the invite and it is live. Never the owner's key. */
  link: string | null;
  /** Live, but under a token this machine does not hold (granted again from another machine): no link. */
  replaced: boolean;
  /** Epoch ms. */
  granted_at: number;
  /** Epoch ms; null: lasts with the page. */
  expires_at: number | null;
  status: "live" | "expired" | "revoked";
}

/** A page's hosted link, as the service has it. */
export interface HostedPage {
  /** The hosted page id. */
  id: string;
  /** The page's hosted link. With `unlisted` false it admits only a signed-in owner; reviewers use their invite's link. */
  url: string;
  /** Anyone can find the page in search. `unlisted` is true too. */
  public: boolean;
  unlisted: boolean;
  auto: boolean;
  presence: boolean;
  invites: HostedInvite[];
}

/**
 * GET /hub/api/page/<copy id>/hosted: the copy's hosted link and its invites. `hosted` is null (and the service
 * not asked) when the copy was not published from this machine or cloud features are off. A failing or unreachable service answers
 * 502 `{ error, code?, http? }`.
 */
export interface HostedResponse {
  hosted: HostedPage | null;
  /** The Hosted pages setting: whether `publish` below may run. */
  hosted_pages: boolean;
  /** Cloud features are on and this machine is signed in. */
  signed_in: boolean;
}

/**
 * POST /hub/api/page/<copy id>/publish: the CLI's `publish <file>` for a copy. Same options and the same path. A
 * second publish of the same file updates the same link. Refused while the Hosted pages setting is off.
 */
export interface PublishRequest {
  /** Anyone with the page URL may review. Default false: invite-only. */
  unlisted?: boolean;
  /** Anyone can find the page in search and read it, and it does not expire. Not with `unlisted`, `auto` or `invite`. Default false. */
  public?: boolean;
  /** With `public`: the name shown on the page, up to 80 characters. Default: none. */
  byline?: string;
  /** Reviewers' notes go straight to the agent. Default false: held for the owner. Refused while an agent is attached. */
  auto?: boolean;
  /** Default true: viewers see each other. */
  presence?: boolean;
  /** A new link even when the copy has one. */
  fresh?: boolean;
  /** Names to invite; each gets its own link in the answer. */
  invite?: string[];
  /** How long the invites of this publish last: `30m`, `12h`, `7d` or `2w`. Needs `invite`. Default: with the page. */
  expires?: string;
}

export interface PublishResult {
  ok: true;
  /** The page already had a link and kept it. */
  updated: boolean;
  /** The hosted link; the same value as `hosted.url` of GET .../hosted. */
  url: string;
  /** Null when the service did not say: `public_error` tells what to do. */
  public: boolean | null;
  /** `public` was asked for and the service did not confirm it: how the page is published now, and why. Else null. */
  public_error: string | null;
  unlisted: boolean;
  auto: boolean;
  presence: boolean;
  /** The page's expiry, epoch ms; null when unknown. */
  expires_at: number | null;
  /** The invites this publish granted, with their links. */
  invites: { name: string; link: string; expires_at: number | null }[];
  /** Other live invites on the page; null when the service's rows did not arrive. */
  other_invites: number | null;
  packs: number;
  images: number;
}

/** POST /hub/api/page/<copy id>/hosted/revoke {name}: that invite's link stops working at once. */
export interface RevokeInviteResult {
  ok: true;
  name: string;
}

/**
 * A page the signed-in account has on austere cloud that this hub does not list: published from another machine, or
 * from a file this hub has never seen. What the service's list says of it, and nothing about notes: the service keeps
 * no count of unread or unanswered ones.
 */
export interface CloudPage {
  /** The hosted page id. */
  id: string;
  /** Null when the service has none. */
  title: string | null;
  /** Its review page on the service (`<service>/p/<id>`): another origin, so a link to open and never a frame. */
  url: string;
  /** Epoch ms; null for a public page, which does not expire. */
  expires_at: number | null;
  /** Anyone can find and read the page. */
  public: boolean;
}

/**
 * GET /hub/api/cloud/pages: the account's pages on austere cloud, for one list on this machine. The local server asks
 * the service with the account's token, which never reaches the browser; it waits a few seconds at most and keeps an
 * answer for half a minute. A page that a file here is published as is left out when the hub knows that file: it is
 * listed once, as the local page. Pages other accounts shared with this one are not listed.
 *
 * `state`: "off" (cloud features are off; the service is not asked), "signed_out" (this machine holds no account for
 * the service; not asked either), "unreachable" (it did not answer in time, or refused), "ok". `pages` is empty
 * unless "ok". A client treats a state it does not know as "unreachable".
 */
export interface CloudPagesResponse {
  state: "off" | "signed_out" | "unreachable" | "ok";
  /** The service that is asked, or would be: `AUSTERE_AXI_CLOUD_URL`, else the default. */
  service: string;
  /** The account's email; null when off or signed out. */
  account: string | null;
  /** As the service orders them. */
  pages: CloudPage[];
}

/**
 * POST /hub/api/settings/review {auto}; POST /hub/api/projects/<id>/rename {name}, /merge {from} (`from`'s roots and
 * pages move into <id>), /forget-root {root, drop?}; POST /hub/api/projects/archive-missing {project?}.
 * `message`: what changed, in words, for the page's status line.
 */
export interface ProjectActionResult {
  ok: true;
  message: string;
}

// ── Cloud mode: the same shell on austere-cloud's signed-in `/`, over a `/hub/api` the Worker answers. ──
// The Worker fills a `ShellPage` with what D1 holds and zeros for the rest (no copies, no unanswered notes), so the
// sidebar and `ProjectsResponse` need no second shape. `GET /hub/api/pages`, `projects` and `search` answer as above;
// these are the routes only the cloud has. Every route answers the signed-in account, behind the session cookie.

/** The `ProjectSummary.id` of the group for pages published before `project` was sent (or from a CLI that does not send it). */
export type CloudUngrouped = "~ungrouped";

/** The signed-in account, as the Worker writes it into the page's boot object (`HubBoot.account`). */
export interface CloudAccount {
  email: string;
  /** Empty when the account has no name. */
  name: string;
}

/**
 * The chrome's theme: follow the OS ("system", the default), or always "dark" or "light". The local server keeps
 * the owner's (`POST /hub/api/settings/appearance`); austere-cloud passes the visitor's choice in the boot object.
 */
export type ThemeChoice = "system" | "dark" | "light";

/**
 * What the server writes into the hub page as `window.__AUSTERE_HUB__`. `mode: "cloud"` switches the shell to
 * the cloud's views (Pages, Shared) and needs `account`.
 */
export interface HubBoot {
  version: string;
  home: string;
  sep: string;
  mode?: "cloud";
  account?: CloudAccount;
  /** The theme; absent (or anything else) is "system". The page's `<html data-theme>` should say the same. */
  theme?: ThemeChoice;
  /**
   * Cloud mode: the service opens its pages inside this app. It answers `GET /p/<id>/boot` (`{ boot }`, the page's boot
   * object) for an account with access, its CSP lets the hub frame `/p/<id>/a/…`, and it serves `/p/<id>` as this app.
   * Without it, `/p/<id>` links load the page's own document, as before.
   */
  pageApp?: boolean;
  /**
   * How often, in ms, the app asks `GET /hub/api/pulse` whether its lists changed. Absent or 0: the service has no such
   * route and the app does not ask (austere-cloud; the lists then follow the owner's own moves, as before).
   */
  pulse?: number;
  /**
   * The service has GET /hub/api/events, and the app follows it instead of asking the pulse, unless `pulse` is absent
   * or 0. Absent: the app only asks.
   */
  events?: boolean;
  /**
   * The run of the server that wrote this document, as `PulseResponse.run` names it. The app compares the pulse's first
   * answer with it: what the document and its first reads showed may be a server's that restarted before that answer.
   */
  run?: string;
  /**
   * This browser is the owner's, on the computer the server runs on, which has a terminal to open: a card's step
   * gets Run in Terminal beside Copy (`POST /hub/api/cards/<id>/terminal`). Absent: Copy only.
   */
  terminal?: boolean;
}

/** `POST /hub/api/cards/<id>/terminal`: `version` is the card's `updated_at`; `command` one of its steps' commands. */
export interface CardTerminalRequest {
  version: number;
  command: string;
}

/** What `ShellPage.cloud` carries. */
export interface CloudPageFacts {
  /** Epoch ms. */
  expires_at: number;
  /** Every note ever added (`pages.notes`), not the unanswered ones. */
  notes: number;
  /** Accounts granted besides the owner. */
  people: number;
  /** Anyone can find and read the page, at `/read/<id>`. Absent from a service without public pages. */
  public?: boolean;
}

/** A page another account granted this one. */
export interface SharedPage {
  id: string;
  title: string | null;
  /** The owner's name, else email; null when the owner has no account row. */
  owner: string | null;
  expires_at: number;
}

/** GET /hub/api/shared */
export interface SharedResponse {
  pages: SharedPage[];
}

/** One grant: an email that may open the page. */
export interface PageGrant {
  email: string;
  /** Epoch ms. */
  added_at: number;
}

/** GET /hub/api/pages/<id>/grants: who may open the page besides its owner. */
export interface GrantsResponse {
  owner: string;
  grants: PageGrant[];
  /** The most grants a page may hold. */
  limit: number;
}

/**
 * POST /hub/api/pages/<id>/grants {email} and /grants/remove {email}: the grants after the change. `granted` and
 * `exists` answer a grant, `revoked` a removal (also of an email that had no grant). A refusal is a 400 `{error}`
 * (not an email, the page is at `limit`); a page that is gone or not the account's is a 404 `{error}`.
 */
export interface GrantResult extends GrantsResponse {
  status: "granted" | "exists" | "revoked";
}
