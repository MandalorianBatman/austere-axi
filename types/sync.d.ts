// Types for "austere-axi/sync": the hosted-page sync protocol shared by the CLI
// (owner peer), the chrome (reviewer) and austere-cloud (page object). Hand-written;
// src/shared/sync.ts implements exactly this (it checks itself against this file).
// The wire protocol is specified in docs/sync-protocol.md.
//
// Change additively only: new optional fields, new mutations, new row types, new
// frame types. Never remove or retype a field, and never add a value to an existing
// union of string literals (add a field instead). Bump SYNC_VERSION with each addition.

/** Protocol version this module speaks. Every frame, mutation and row carries it as `v`. */
export declare const SYNC_VERSION: 6;
/** The contract version that added `annotation.edit`. */
export declare const EDIT_SYNC_VERSION: 3;
/** The contract version that added the device channel (`DEVICE_SUBPROTOCOL`). */
export declare const DEVICE_SYNC_VERSION: 4;
/** The contract version that raised `LIMITS.noteItemsBytes` from 4096 to 32768. */
export declare const NOTE_ITEMS_SYNC_VERSION: 6;
/** Oldest `v` still accepted. A frame below it gets `upgrade_required`. */
export declare const MIN_SYNC_VERSION: 1;
/** WebSocket subprotocol both sides must agree on. */
export declare const SUBPROTOCOL: "austere-sync.1";

export declare const LIMITS: {
  /** Largest client frame, in UTF-8 bytes (`too_large`). */
  readonly frameBytes: 65536;
  /** Largest `addNote` items, as UTF-8 bytes of their JSON (`too_large`). */
  readonly noteItemsBytes: 32768;
  /** Longest reviewer or invite name, in characters. */
  readonly nameChars: 40;
  /** Most note ids in an `addReply`'s `answers` (`invalid`). */
  readonly answers: 500;
};

export type Role = "owner" | "reviewer";
export type ErrorCode = "upgrade_required" | "forbidden" | "rate_limited" | "too_large" | "invalid";
export type PresenceStatus = "viewing" | "away" | "writing";
/** `held`: waits for the owner. `released`: goes to the agent. `discarded`: dropped by the owner. */
export type NoteState = "held" | "released" | "discarded";

export declare const ERROR_CODES: readonly ErrorCode[];

export interface SyncError {
  code: ErrorCode;
  message: string;
  /** Seconds to wait before retrying; set with `rate_limited`. */
  retryAfter?: number;
}

/**
 * A parse result. On failure, `key` is set when the frame was a mutation whose idempotency
 * key could be read: answer it with an `ack` carrying the error, not an `error` frame.
 */
export type Parsed<T> = { ok: true; value: T } | { ok: false; error: SyncError; key?: MutationKey };

// ── Note items: what the chrome's composer and annotator produce ─────────────

export interface NoteMessage {
  kind: "message";
  text: string;
}

/** v3: the reviewer changed the annotation's text on the page. The old text is `excerpt`. */
export interface NoteEdit {
  /** The new text, exactly as the reviewer wrote it. */
  new: string;
  /** The reviewer's comment on the change. */
  note?: string;
}

export interface NoteAnnotation {
  kind: "annotation";
  /** Statement id. */
  target?: string;
  component?: string;
  path?: string[];
  selection?: string;
  excerpt?: string;
  note?: string;
  detail?: { part?: string; row?: string; column?: string; rowIndex?: number };
  /**
   * v3. When set, this annotation is a text edit: `excerpt` → `edit.new`. `note` then holds the
   * same change in words (`Replace the excerpt with exactly:\n<new>`, then `\n\nComment: <comment>`)
   * for clients before v3. A reader drops a malformed `edit` and keeps the annotation.
   */
  edit?: NoteEdit;
}

export type NoteItem = NoteMessage | NoteAnnotation;

/** A third-party pack the page loads from `/pk/<sha256>.js`. */
export interface PackRef {
  /** Lowercase hex SHA-256 of the uploaded pack object. */
  sha256: string;
  name: string;
  version: string;
}

// ── Mutations (client → server) ──────────────────────────────────────────────

export interface PublishArgs {
  title: string;
  /** CLI version the page was bundled for; it pins `/rt/<cliVersion>/…`. */
  cliVersion: string;
  /** Lowercase hex SHA-256 of the uploaded page object. */
  html: string;
  packs: PackRef[];
  /** Notes go to the agent without the owner releasing them. */
  auto: boolean;
  /** Anyone with the page URL may review, no invite needed. */
  unlisted: boolean;
  /** Viewers exchange presence frames. */
  presence: boolean;
  /** The local hub's project name for the file (sync v2): the group the page is listed under on the cloud hub. Absent when the CLI has no project for it. */
  project?: string;
  /** The page's path inside its project, `/`-separated (sync v2). */
  relPath?: string;
  /** v5. A public page stays public; any other page keeps who can open it, whatever `unlisted` says. */
  public?: boolean;
}

export interface AddNoteArgs {
  items: NoteItem[];
  /** Self-declared name; read only on unlisted pages without an invite. */
  name?: string;
}

export interface NoteRefArgs {
  /** Note row id. */
  note: string;
}

export interface AddReplyArgs {
  text: string;
  /** v5. Note row ids: the notes this reply closes. Sent only when all of them came from this page. */
  answers?: string[];
}

export interface GrantArgs {
  /** Invite name, which is also the reviewer's name. Granting an existing name replaces its token. */
  name: string;
  /** base64url SHA-256 of the invite token (43 characters). The token itself never leaves the owner. */
  tokenHash: string;
  /** Epoch ms, or null for no expiry before the page's own. */
  expiresAt: number | null;
}

export interface RevokeArgs {
  name: string;
}

/** No arguments; send `{}`. */
export type DeleteArgs = Record<string, unknown>;

export interface MutationArgs {
  publish: PublishArgs;
  addNote: AddNoteArgs;
  releaseNote: NoteRefArgs;
  discardNote: NoteRefArgs;
  addReply: AddReplyArgs;
  grant: GrantArgs;
  revoke: RevokeArgs;
  delete: DeleteArgs;
}

export type MutationName = keyof MutationArgs;

export declare const MUTATIONS: readonly MutationName[];
/** Who may send each mutation. Anything else gets `forbidden`. */
export declare const MUTATION_ROLE: Readonly<Record<MutationName, Role>>;

/** The idempotency key: `n` increases by one per mutation a client sends. */
export interface MutationKey {
  /** 8–64 base64url characters, random, owned by one outgoing queue (see the doc's Idempotency). */
  clientId: string;
  n: number;
}

export type Mutation<N extends MutationName = MutationName> = N extends MutationName
  ? { v: number; t: "mutation"; clientId: string; n: number; name: N; args: MutationArgs[N] }
  : never;

/**
 * Builds a mutation frame at SYNC_VERSION. Throws a RangeError when the frame would be over
 * LIMITS.frameBytes: the server could not read its key to ack it.
 */
export declare function mutation<N extends MutationName>(
  name: N,
  args: MutationArgs[N],
  key: MutationKey,
): Mutation<N>;

// ── Rows (server → client) ───────────────────────────────────────────────────

export type RowType = "page" | "note" | "reply" | "acl";
export declare const ROW_TYPES: readonly RowType[];

export interface PageRow {
  v: number;
  type: "page";
  /** The page id. */
  id: string;
  seq: number;
  title: string;
  cliVersion: string;
  html: string;
  packs: PackRef[];
  auto: boolean;
  unlisted: boolean;
  presence: boolean;
  publishedAt: number;
  expiresAt: number;
  /** The page was deleted: drop everything cached for it. */
  deleted: boolean;
  /** v5. True while the page is public, else absent. */
  public?: boolean;
}

export interface NoteRow {
  v: number;
  type: "note";
  id: string;
  seq: number;
  /** Invite name, or the self-declared name on an unlisted page. */
  author: string;
  items: NoteItem[];
  at: number;
  state: NoteState;
}

export interface ReplyRow {
  v: number;
  type: "reply";
  id: string;
  seq: number;
  text: string;
  at: number;
  /** v5. `addReply`'s `answers`. */
  answers?: string[];
}

/** One invite. Owner peers only. */
export interface AclRow {
  v: number;
  type: "acl";
  /** The invite name. */
  id: string;
  seq: number;
  name: string;
  /** When the name's current token was first granted. */
  grantedAt: number;
  expiresAt: number | null;
  revoked: boolean;
  /**
   * Which token the name currently has: `grantId(tokenHash)`, a prefix of the token's SHA-256, never
   * the token. An owner peer compares it with its own token's to know whether its link is the live
   * one. Absent from servers before it was added (additive, Q15).
   */
  grant?: string;
}

export type Row = PageRow | NoteRow | ReplyRow | AclRow;

/** A row of a type this version does not know: kept verbatim, not acted on. */
export interface RawRow {
  v: number;
  type: string;
  id: string;
  seq: number;
  [field: string]: unknown;
}

// ── Frames ───────────────────────────────────────────────────────────────────

/** Asks for every row changed after `after` (0 = everything), then for live changes. */
export interface PullFrame {
  v: number;
  t: "pull";
  after: number;
}

export interface HelloFrame {
  v: number;
  t: "hello";
  status: PresenceStatus;
  /** Self-declared name; read only on unlisted pages without an invite, truncated to 40 characters. */
  name?: string;
}

/** Also the heartbeat: send at least every 30 s. */
export interface StatusFrame {
  v: number;
  t: "status";
  status: PresenceStatus;
}

export interface FocusFrame {
  v: number;
  t: "focus";
  /** Statement id the viewer last clicked, or null to clear. */
  statement: string | null;
}

export interface ByeFrame {
  v: number;
  t: "bye";
}

export type ClientPresence = HelloFrame | StatusFrame | FocusFrame | ByeFrame;
export type ClientFrame = Mutation | PullFrame | ClientPresence;

export interface Viewer {
  /** Per connection, server-assigned. */
  id: string;
  name: string;
  /** `#rrggbb`, lowercase, server-assigned. */
  colour: string;
  role: Role;
}

/** Reply to one mutation. Without `error` it was applied (or had been already). */
export interface AckFrame {
  v: number;
  t: "ack";
  clientId: string;
  n: number;
  error?: SyncError;
}

export interface ChangesFrame {
  v: number;
  t: "changes";
  /** Latest state of each row changed after the pulled cursor, in `seq` order. */
  rows: Row[];
  /**
   * Highest `seq` this frame covers (the page's counter, on the last frame of a pull and on live
   * frames). Store it after the rows are applied; pull after it next time.
   */
  cursor: number;
  /** More rows follow in the next frame. */
  more?: boolean;
  /** The cursor was ahead of the server: drop the cached rows; these rows start from 0. */
  reset?: boolean;
}

/**
 * A failure not tied to one mutation. After `upgrade_required`, or `forbidden` for a lost
 * credential (revoked, expired, taken down), the server closes the socket.
 */
export interface ErrorFrame {
  v: number;
  t: "error";
  code: ErrorCode;
  message: string;
  retryAfter?: number;
}

/** A viewer joined, or (on join) one already present. `self` marks the receiver's own entry. */
export interface ViewerHello {
  v: number;
  t: "hello";
  viewer: Viewer;
  status: PresenceStatus;
  focus: string | null;
  self: boolean;
}

export interface ViewerStatus {
  v: number;
  t: "status";
  /** Viewer id. */
  viewer: string;
  status: PresenceStatus;
}

export interface ViewerFocus {
  v: number;
  t: "focus";
  viewer: string;
  statement: string | null;
}

export interface ViewerBye {
  v: number;
  t: "bye";
  viewer: string;
}

export type ServerPresence = ViewerHello | ViewerStatus | ViewerFocus | ViewerBye;

/** One machine that takes a page's notes unattended (it listed the page on its device channel). */
export interface PageAgent {
  /** The machine's label. */
  name: string;
  /** Its device channel is open now: a note reaches it at once. */
  online: boolean;
  /** When the service last heard from it, ms since the epoch. */
  lastSeen: number;
}

/**
 * The machines that take the page's notes unattended (v4). Sent only to the owner's own viewers
 * (the account that owns the page, or the owner's page sign-in): on join, and when it changes.
 */
export interface AgentsFrame {
  v: number;
  t: "agents";
  devices: PageAgent[];
}

export type ServerFrame = AckFrame | ChangesFrame | ErrorFrame | ServerPresence | AgentsFrame;

/** A parsed `changes` frame: rows of unknown types are moved to `skipped`. */
export interface ReceivedChanges extends ChangesFrame {
  skipped: RawRow[];
}

export type ReceivedFrame = Exclude<ServerFrame, ChangesFrame> | ReceivedChanges;

/**
 * Validates one frame from a client (the server's side). `data` is the WebSocket text
 * frame, or a decoded value, which is judged as its JSON text. Unknown fields are kept on the result.
 */
export declare function parseClientFrame(data: unknown): Parsed<ClientFrame>;

/**
 * Validates one frame from the server (a client's side). Unknown fields are kept;
 * a frame of an unknown `t` parses to null, to be skipped.
 */
export declare function parseServerFrame(data: unknown): Parsed<ReceivedFrame | null>;

// ── Handshake ────────────────────────────────────────────────────────────────

/** Browsers cannot set WebSocket headers, so credentials ride in Sec-WebSocket-Protocol. */
export interface Credentials {
  /** Owner token (owner peer). */
  owner?: string;
  /** Invite token (reviewer chrome). */
  invite?: string;
}

/** The subprotocol list to open a socket with: SUBPROTOCOL first, then the credentials. */
export declare function syncProtocols(credentials: Credentials): string[];

/** Reads a Sec-WebSocket-Protocol request header. `sync` is false when SUBPROTOCOL is missing. */
export declare function readProtocols(
  header: string | null | undefined,
): Credentials & { sync: boolean };

/** The `acl` row's `grant` for a token hash (`GrantArgs.tokenHash`, base64url SHA-256): its first 16 characters. */
export declare function grantId(tokenHash: string): string;

/**
 * The most `addNote` items (UTF-8 bytes of their JSON) a service that speaks sync `v` takes: `LIMITS.noteItemsBytes`
 * from `NOTE_ITEMS_SYNC_VERSION`, 4096 below it. A client sending to an older service packs notes to this.
 */
export declare function noteItemsLimit(v: number): number;

// ── Device channel (v4) ─────────────────────────────────────────────────────
// One socket per machine to the owner's account (`GET /api/devices/sync`), beside the page
// sockets. The service rings a doorbell when a page's notes change; the machine then pulls that
// page over its page socket. Nothing on this channel names a session, a file or a command.

/** The device channel's WebSocket subprotocol. The credential is the account's access token, in `Authorization`. */
export declare const DEVICE_SUBPROTOCOL: "austere-device.1";

export declare const DEVICE_LIMITS: {
  /** Most hosted page ids a `hello` or `pages` frame may list. */
  readonly pages: 1000;
};

/** The first frame on the device channel. */
export interface DeviceHello {
  v: number;
  t: "hello";
  /** The machine's own id: 16-64 base64url characters, random, kept in its state dir. */
  device: string;
  /** A label for the owner (default: the host name), at most `LIMITS.nameChars`. */
  name: string;
  /** The hosted pages whose notes this machine takes unattended (attach on): a hint for the service. */
  pages: string[];
}

/** The machine's list of unattended pages changed. */
export interface DevicePages {
  v: number;
  t: "pages";
  pages: string[];
}

export type DeviceClientFrame = DeviceHello | DevicePages;

/** Notes on one of the account's pages changed (added, released, discarded): pull the page from `seq` on. */
export interface Doorbell {
  v: number;
  t: "doorbell";
  page: string;
  /** The page's row cursor after the change. */
  seq: number;
}

export type DeviceServerFrame = Doorbell | ErrorFrame;

/** Validates one device-channel frame from a machine (the service's side). Unknown fields are kept. */
export declare function parseDeviceClientFrame(data: unknown): Parsed<DeviceClientFrame>;

/** Validates one device-channel frame from the service (a machine's side); an unknown `t` parses to null. */
export declare function parseDeviceServerFrame(data: unknown): Parsed<DeviceServerFrame | null>;
