// The cloud listener's owner sign-in (docs/cloud-mode.md). One owner; a passkey is the only way in.
// A setup token from the environment enrolls a passkey once, and is spent by that enrollment; a signed-in
// owner adds more passkeys after checking one again. A session is a random secret in a cookie, hub.db
// keeps its hash, and it ends 30 days after sign-in or when revoked. Every sign-in event is in the
// audit log for 90 days. Challenges and rate limits live in memory: a restart only asks to try again.
import crypto from "node:crypto";
import type * as sqlite from "node:sqlite";
import { clip, hashSecret } from "./devices.ts";
import { inTransaction } from "./projects.ts";
import { PASSKEY_ALGS, PasskeyRefused, PasskeyVerifier } from "./webauthn.ts";

export const CLOUD_SIGNIN_SCHEMA = `
CREATE TABLE IF NOT EXISTS cloud_passkeys (
  id TEXT PRIMARY KEY,
  credential_id TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  alg INTEGER NOT NULL,
  sign_count INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE TABLE IF NOT EXISTS cloud_sessions (
  id TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL UNIQUE,
  passkey_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  rechecked_at INTEGER,
  ip TEXT,
  user_agent TEXT,
  revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS cloud_setup_used (token_hash TEXT PRIMARY KEY, used_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cloud_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  event TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS cloud_audit_at ON cloud_audit(at);
`;

/** The session cookie. `__Host-`: Secure, no Domain, Path=/, so no other host can set or read it. */
export const SESSION_COOKIE = "__Host-austere_session";
/** A session ends this long after sign-in, however often it is used. */
export const SESSION_MAX_AGE_MS = 30 * 86_400_000;
/** How recent a passkey check must be for adding or removing a passkey. */
export const RECHECK_MS = 5 * 60_000;
const CHALLENGE_TTL_MS = 5 * 60_000;
/** Most keys a rate limit tracks per window; past it the oldest go first. */
const MAX_LIMIT_KEYS = 10_000;
const AUDIT_KEEP_MS = 90 * 86_400_000;
const AUDIT_MAX_ROWS = 10_000;
/** The audit events anyone can cause without signing in, as an SQL list. */
const FAILED_EVENTS = ["signin-failed", "recheck-failed", "enroll-failed", "setup-refused"]
  .map((e) => `'${e}'`)
  .join(", ");
const TOUCH_EVERY_MS = 60_000;
/** A setup token shorter than this (`openssl rand -base64 32` is 44) is not accepted. */
export const MIN_SETUP_TOKEN = 32;

/** Who made a request: labels for the audit log and the session list, never a credential. */
export interface Who {
  ip: string | null;
  ua: string | null;
}

/** A refused sign-in step, with the HTTP status the cloud listener answers. */
export class SignInRefused extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface SessionRow {
  id: string;
  secret_hash: string;
  passkey_id: string | null;
  created_at: number;
  expires_at: number;
  last_seen_at: number;
  rechecked_at: number | null;
  ip: string | null;
  user_agent: string | null;
  revoked_at: number | null;
}

export interface PasskeyRow {
  id: string;
  credential_id: string;
  public_key: string;
  alg: number;
  sign_count: number;
  name: string;
  created_at: number;
  last_used_at: number | null;
}

export interface AuditRow {
  id: number;
  at: number;
  event: string;
  ip: string | null;
  user_agent: string | null;
  detail: string | null;
}

type ChallengeKind = "signin" | "enroll" | "recheck" | "add";

/**
 * Challenges that hold no state until a passkey answers one, so nobody can use them up: the id carries the
 * kind, the expiry and the challenge, signed with a key of this process, and binds a session or the setup
 * token without naming it. A challenge a passkey answered is kept until it expires, so it works once. A
 * restart makes every open challenge invalid: the browser starts again.
 */
export class Challenges {
  readonly #key = crypto.randomBytes(32);
  /** Answered challenges and when they expire. Only a successful passkey check adds one. */
  readonly #answered = new Map<string, number>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  issue(kind: ChallengeKind, bound = ""): { id: string; challenge: string } {
    const challenge = crypto.randomBytes(32).toString("base64url");
    const body = `${kind}.${this.#now() + CHALLENGE_TTL_MS}.${challenge}`;
    return { id: `${body}.${this.#mac(body, bound)}`, challenge };
  }

  /** The challenge `id` carries: genuine, of this kind and binding, not expired, not answered yet. */
  take(id: unknown, kind: ChallengeKind, bound = ""): string {
    const parts = typeof id === "string" && id.length < 300 ? id.split(".") : [];
    const [k, exp, challenge, mac] = parts;
    const want =
      parts.length === 4 ? Buffer.from(this.#mac(`${k}.${exp}.${challenge}`, bound)) : null;
    const got = Buffer.from(mac ?? "");
    if (
      !want ||
      want.length !== got.length ||
      !crypto.timingSafeEqual(want, got) ||
      k !== kind ||
      !(Number(exp) > this.#now()) ||
      this.#answered.has(challenge)
    )
      throw new SignInRefused("this sign-in expired; start again", 400);
    return challenge;
  }

  /** A passkey answered `challenge`: it is refused from now on. */
  answered(challenge: string): void {
    const now = this.#now();
    for (const [c, exp] of this.#answered) if (exp <= now) this.#answered.delete(c);
    this.#answered.set(challenge, now + CHALLENGE_TTL_MS);
  }

  #mac(body: string, bound: string): string {
    return crypto.createHmac("sha256", this.#key).update(`${body}\0${bound}`).digest("base64url");
  }
}

/** Fixed-window limits per key (a client address): every window must have room. */
export class RateLimit {
  readonly #windows: { ms: number; max: number; hits: Map<string, { start: number; n: number }> }[];
  readonly #now: () => number;

  constructor(limits: { ms: number; max: number }[], now: () => number = Date.now) {
    this.#windows = limits.map((l) => ({ ...l, hits: new Map() }));
    this.#now = now;
  }

  /** Count a try for `key`; false when a window is already full. */
  hit(key: string): boolean {
    const now = this.#now();
    for (const w of this.#windows) {
      const h = w.hits.get(key);
      if (h && now - h.start < w.ms && h.n >= w.max) return false;
    }
    for (const w of this.#windows) {
      let h = w.hits.get(key);
      if (!h || now - h.start >= w.ms) w.hits.set(key, (h = { start: now, n: 0 }));
      h.n++;
      if (w.hits.size > MAX_LIMIT_KEYS) {
        for (const [k, x] of w.hits) if (now - x.start >= w.ms) w.hits.delete(k);
        for (const k of w.hits.keys()) {
          if (w.hits.size <= MAX_LIMIT_KEYS) break;
          w.hits.delete(k);
        }
      }
    }
    return true;
  }
}

/** Sign-in sessions in hub.db: only the secret's hash is stored. */
export class CloudSessions {
  readonly #db: sqlite.DatabaseSync;
  readonly #now: () => number;

  constructor(db: sqlite.DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  create(passkeyId: string, who: Who): { row: SessionRow; secret: string } {
    const secret = crypto.randomBytes(32).toString("base64url");
    const now = this.#now();
    const id = "cs" + crypto.randomBytes(6).toString("hex");
    this.#db
      .prepare(
        "INSERT INTO cloud_sessions (id, secret_hash, passkey_id, created_at, expires_at, last_seen_at, rechecked_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        hashSecret(secret),
        passkeyId,
        now,
        now + SESSION_MAX_AGE_MS,
        now,
        now,
        clip(who.ip),
        clip(who.ua),
      );
    return { row: this.get(id) as SessionRow, secret };
  }

  get(id: string): SessionRow | null {
    return (this.#db.prepare("SELECT * FROM cloud_sessions WHERE id = ?").get(id) ??
      null) as SessionRow | null;
  }

  /** The live session behind a cookie's secret, its last-seen time moved on; null when unknown, revoked or ended. */
  bySecret(secret: string | null, who: Who): SessionRow | null {
    if (!secret || secret.length > 200) return null;
    const row = this.#db
      .prepare("SELECT * FROM cloud_sessions WHERE secret_hash = ?")
      .get(hashSecret(secret)) as SessionRow | undefined;
    const now = this.#now();
    if (!row || row.revoked_at != null || row.expires_at <= now) return null;
    if (now - row.last_seen_at >= TOUCH_EVERY_MS) {
      this.#db
        .prepare("UPDATE cloud_sessions SET last_seen_at = ?, ip = ?, user_agent = ? WHERE id = ?")
        .run(now, clip(who.ip), clip(who.ua), row.id);
      row.last_seen_at = now;
    }
    return row;
  }

  /** Live sessions, newest first. */
  list(): SessionRow[] {
    return this.#db
      .prepare(
        "SELECT * FROM cloud_sessions WHERE revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC",
      )
      .all(this.#now()) as unknown as SessionRow[];
  }

  revoke(id: string): boolean {
    return (
      Number(
        this.#db
          .prepare("UPDATE cloud_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
          .run(this.#now(), id).changes,
      ) > 0
    );
  }

  /** Whether session `id` is live: not revoked, not ended. */
  live(id: string): boolean {
    const row = this.get(id);
    return row != null && row.revoked_at == null && row.expires_at > this.#now();
  }

  /** Revoke every live session a passkey signed in; their ids. */
  revokeByPasskey(passkeyId: string): string[] {
    const ids = (
      this.#db
        .prepare("SELECT id FROM cloud_sessions WHERE passkey_id = ? AND revoked_at IS NULL")
        .all(passkeyId) as { id: string }[]
    ).map((r) => r.id);
    for (const id of ids) this.revoke(id);
    return ids;
  }

  rechecked(id: string): void {
    this.#db
      .prepare("UPDATE cloud_sessions SET rechecked_at = ? WHERE id = ?")
      .run(this.#now(), id);
  }

  /** Revoked or ended sessions older than the audit log's window are forgotten. */
  prune(): void {
    this.#db
      .prepare(
        "DELETE FROM cloud_sessions WHERE (revoked_at IS NOT NULL AND revoked_at < ?) OR expires_at < ?",
      )
      .run(this.#now() - AUDIT_KEEP_MS, this.#now() - AUDIT_KEEP_MS);
  }
}

/** The owner's passkeys in hub.db: public keys only. */
export class Passkeys {
  readonly #db: sqlite.DatabaseSync;
  readonly #now: () => number;

  constructor(db: sqlite.DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  add(
    p: { credentialId: string; publicKey: string; alg: number; signCount: number },
    name: string,
  ): PasskeyRow {
    const id = "pk" + crypto.randomBytes(6).toString("hex");
    try {
      this.#db
        .prepare(
          "INSERT INTO cloud_passkeys (id, credential_id, public_key, alg, sign_count, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(id, p.credentialId, p.publicKey, p.alg, p.signCount, name, this.#now());
    } catch {
      throw new SignInRefused("this passkey is enrolled already", 409);
    }
    return this.get(id) as PasskeyRow;
  }

  get(id: string): PasskeyRow | null {
    return (this.#db.prepare("SELECT * FROM cloud_passkeys WHERE id = ?").get(id) ??
      null) as PasskeyRow | null;
  }

  byCredential(credentialId: string): PasskeyRow | null {
    return (this.#db
      .prepare("SELECT * FROM cloud_passkeys WHERE credential_id = ?")
      .get(credentialId) ?? null) as PasskeyRow | null;
  }

  list(): PasskeyRow[] {
    return this.#db
      .prepare("SELECT * FROM cloud_passkeys ORDER BY created_at")
      .all() as unknown as PasskeyRow[];
  }

  used(id: string, signCount: number): void {
    this.#db
      .prepare("UPDATE cloud_passkeys SET sign_count = ?, last_used_at = ? WHERE id = ?")
      .run(signCount, this.#now(), id);
  }

  remove(id: string): boolean {
    return Number(this.#db.prepare("DELETE FROM cloud_passkeys WHERE id = ?").run(id).changes) > 0;
  }
}

/**
 * The setup token from the environment: it enrolls one passkey, then never again. hub.db keeps the hash
 * of every token spent, so a value left in the environment, or set again, cannot enroll a second time.
 * A new value is how the owner recovers: only people who can change the service's variables can set one.
 */
export class SetupToken {
  readonly #db: sqlite.DatabaseSync;
  readonly #hash: string | null;
  readonly #now: () => number;

  constructor(db: sqlite.DatabaseSync, token: string | null, now: () => number = Date.now) {
    this.#db = db;
    this.#hash = token && token.length >= MIN_SETUP_TOKEN ? hashSecret(token) : null;
    this.#now = now;
  }

  /** Whether a token is set and not spent yet. */
  get open(): boolean {
    return this.#hash != null && !this.#spent(this.#hash);
  }

  /** Whether `candidate` is the token and still unspent. Constant time against the stored hash. */
  matches(candidate: unknown): boolean {
    if (this.#hash == null || typeof candidate !== "string" || candidate.length > 512) return false;
    const a = Buffer.from(hashSecret(candidate));
    const b = Buffer.from(this.#hash);
    return a.length === b.length && crypto.timingSafeEqual(a, b) && !this.#spent(this.#hash);
  }

  /** The token's hash, to bind an enrollment's challenge to it. */
  get hash(): string {
    return this.#hash ?? "";
  }

  /** Spend the token; false when it was spent already (a second enrollment racing the first). */
  spend(): boolean {
    if (this.#hash == null) return false;
    const done = this.#db
      .prepare("INSERT OR IGNORE INTO cloud_setup_used (token_hash, used_at) VALUES (?, ?)")
      .run(this.#hash, this.#now());
    return Number(done.changes) > 0;
  }

  #spent(hash: string): boolean {
    return (
      this.#db.prepare("SELECT 1 FROM cloud_setup_used WHERE token_hash = ?").get(hash) != null
    );
  }
}

/** Sign-in events for 90 days: who signed in, enrolled, added or removed a passkey, revoked a session. */
export class AuditLog {
  readonly #db: sqlite.DatabaseSync;
  readonly #now: () => number;

  constructor(db: sqlite.DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  record(event: string, who: Who, detail = ""): void {
    this.#db
      .prepare("INSERT INTO cloud_audit (at, event, ip, user_agent, detail) VALUES (?, ?, ?, ?, ?)")
      .run(this.#now(), event, clip(who.ip), clip(who.ua), clip(detail));
  }

  /** The newest events, failed tries apart (`failed: true`) or not: a flood of failures never hides a sign-in. */
  list(limit = 50, failed = false): AuditRow[] {
    return this.#db
      .prepare(
        `SELECT * FROM cloud_audit WHERE event ${failed ? "" : "NOT "}IN (${FAILED_EVENTS}) ORDER BY id DESC LIMIT ?`,
      )
      .all(limit) as unknown as AuditRow[];
  }

  /** Rows past 90 days go; of failed tries, which need no sign-in, only the newest AUDIT_MAX_ROWS stay. */
  prune(): void {
    this.#db.prepare("DELETE FROM cloud_audit WHERE at < ?").run(this.#now() - AUDIT_KEEP_MS);
    this.#db
      .prepare(
        `DELETE FROM cloud_audit WHERE id IN (SELECT id FROM cloud_audit WHERE event IN (${FAILED_EVENTS}) ORDER BY id DESC LIMIT -1 OFFSET ?)`,
      )
      .run(AUDIT_MAX_ROWS);
  }
}

/** The public-key options a browser passes to navigator.credentials (binary fields as base64url). */
export interface PasskeyOptions {
  challengeId: string;
  publicKey: Record<string, unknown>;
}

/** What the account page shows. Secrets and their hashes never leave the server. */
export interface AccountView {
  sessions: {
    id: string;
    current: boolean;
    created_at: number;
    expires_at: number;
    last_seen_at: number;
    ip: string | null;
    user_agent: string | null;
    /** The passkey that signed this session in, while it is enrolled. */
    passkey: string | null;
  }[];
  passkeys: { id: string; name: string; created_at: number; last_used_at: number | null }[];
  audit: AuditEntry[];
  /** Failed tries, apart: anyone can cause them without signing in. */
  failed: AuditEntry[];
}

interface AuditEntry {
  at: number;
  event: string;
  ip: string | null;
  user_agent: string | null;
  detail: string | null;
}

/** A passkey's name: one line, at most 60 characters, "Passkey" when empty. */
function passkeyName(raw: unknown): string {
  const name = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return name || "Passkey";
}

/**
 * The owner's sign-in, as the cloud listener's routes call it: each step returns what the browser needs
 * or throws SignInRefused. No step says whether a passkey or a session exists to someone not signed in.
 */
export class CloudSignIn {
  readonly verifier: PasskeyVerifier;
  readonly sessions: CloudSessions;
  readonly passkeys: Passkeys;
  readonly setup: SetupToken;
  readonly audit: AuditLog;
  readonly #db: sqlite.DatabaseSync;
  readonly #challenges: Challenges;
  readonly #setupTries: RateLimit;
  readonly #failuresLogged: RateLimit;
  readonly #failuresLoggedAll: RateLimit;
  readonly #userId: string;
  readonly #now: () => number;

  constructor({
    db,
    origin,
    setupToken,
    now = Date.now,
  }: {
    db: sqlite.DatabaseSync;
    origin: string;
    setupToken: string | null;
    now?: () => number;
  }) {
    this.#db = db;
    this.#now = now;
    this.verifier = new PasskeyVerifier(origin);
    this.sessions = new CloudSessions(db, now);
    this.passkeys = new Passkeys(db, now);
    this.setup = new SetupToken(db, setupToken, now);
    this.audit = new AuditLog(db, now);
    this.#challenges = new Challenges(now);
    // Only the setup token can be guessed at, and a passkey failure never locks the owner out (BATC-38 finding 8).
    this.#setupTries = new RateLimit(
      [
        { ms: 60_000, max: 5 },
        { ms: 3_600_000, max: 20 },
      ],
      now,
    );
    // Failed tries need no sign-in, so only a few per address, and a few more in all, reach the audit log
    // each minute: the client address is what the edge says, and a direct caller can say anything.
    this.#failuresLogged = new RateLimit([{ ms: 60_000, max: 10 }], now);
    this.#failuresLoggedAll = new RateLimit([{ ms: 60_000, max: 60 }], now);
    // One owner: one user handle, so an authenticator keeps one passkey for this site.
    this.#userId = crypto
      .createHash("sha256")
      .update(`austere owner\0${this.verifier.rpId}`)
      .digest()
      .subarray(0, 16)
      .toString("base64url");
  }

  /** Forget audit rows and dead sessions past 90 days. */
  prune(): void {
    this.audit.prune();
    this.sessions.prune();
  }

  // ── signing in ──

  /** Options for a sign-in with any of the owner's passkeys (discoverable: no credential id is sent out). */
  signInOptions(): PasskeyOptions {
    const { id, challenge } = this.#challenges.issue("signin");
    return { challengeId: id, publicKey: this.#getOptions(challenge, false) };
  }

  /** A new session for a verified sign-in. */
  signIn(body: Record<string, unknown>, who: Who): { session: SessionRow; secret: string } {
    const challenge = this.#challenges.take(body.challengeId, "signin");
    const passkey = this.#verifyAssertion(body.credential, challenge, who, "signin-failed");
    const made = this.sessions.create(passkey.id, who);
    this.audit.record(
      "signin",
      who,
      `passkey ${passkey.name} (${passkey.id}), session ${made.row.id}`,
    );
    return { session: made.row, secret: made.secret };
  }

  // ── the first passkey, or recovery: the setup token ──

  /** Options to enroll a passkey with the setup token. Rate limited per address; a wrong token says nothing more. */
  enrollOptions(token: unknown, who: Who): PasskeyOptions {
    if (!this.#setupTries.hit(who.ip ?? "?"))
      throw new SignInRefused("too many tries; wait a minute", 429);
    if (!this.setup.matches(token)) {
      this.#failed("setup-refused", who, "");
      throw new SignInRefused("this setup token is not valid, or it was used already", 403);
    }
    const { id, challenge } = this.#challenges.issue("enroll", this.setup.hash);
    return { challengeId: id, publicKey: this.#createOptions(challenge) };
  }

  /** Store the passkey, spend the setup token, and sign in. */
  enroll(body: Record<string, unknown>, who: Who): { session: SessionRow; secret: string } {
    const challenge = this.#challenges.take(body.challengeId, "enroll", this.setup.hash);
    const reg = this.#verifyRegistration(body.credential, challenge, who);
    const name = passkeyName(body.name);
    const done = inTransaction(this.#db, () => {
      if (!this.setup.spend())
        throw new SignInRefused("this setup token is not valid, or it was used already", 403);
      const passkey = this.passkeys.add(reg, name);
      return { passkey, made: this.sessions.create(passkey.id, who) };
    });
    this.audit.record(
      "enroll",
      who,
      `passkey ${done.passkey.name} (${done.passkey.id}) with the setup token, session ${done.made.row.id}`,
    );
    return { session: done.made.row, secret: done.made.secret };
  }

  // ── a signed-in owner ──

  /** Options to check a passkey again, for this session. */
  recheckOptions(session: SessionRow): PasskeyOptions {
    const { id, challenge } = this.#challenges.issue("recheck", session.id);
    return { challengeId: id, publicKey: this.#getOptions(challenge, true) };
  }

  recheck(session: SessionRow, body: Record<string, unknown>, who: Who): void {
    const challenge = this.#challenges.take(body.challengeId, "recheck", session.id);
    const passkey = this.#verifyAssertion(body.credential, challenge, who, "recheck-failed");
    this.sessions.rechecked(session.id);
    this.audit.record(
      "recheck",
      who,
      `passkey ${passkey.name} (${passkey.id}), session ${session.id}`,
    );
  }

  /** Options to add a passkey: only within RECHECK_MS of a passkey check in this session. */
  addOptions(session: SessionRow): PasskeyOptions {
    this.#needRecheck(session);
    const { id, challenge } = this.#challenges.issue("add", session.id);
    return { challengeId: id, publicKey: this.#createOptions(challenge) };
  }

  addPasskey(session: SessionRow, body: Record<string, unknown>, who: Who): PasskeyRow {
    this.#needRecheck(session);
    const challenge = this.#challenges.take(body.challengeId, "add", session.id);
    const reg = this.#verifyRegistration(body.credential, challenge, who);
    const passkey = this.passkeys.add(reg, passkeyName(body.name));
    this.audit.record(
      "passkey-added",
      who,
      `${passkey.name} (${passkey.id}) from session ${session.id}`,
    );
    return passkey;
  }

  /**
   * Remove a passkey after a recent check, and revoke every session it signed in (this one too, when it
   * did): a lost device's sessions end with its passkey. Never the last passkey, which only a setup token
   * could replace. The sessions it revoked.
   */
  removePasskey(session: SessionRow, id: string, who: Who): string[] {
    this.#needRecheck(session);
    const passkey = this.passkeys.get(id);
    if (!passkey) throw new SignInRefused("no such passkey", 404);
    if (this.passkeys.list().length <= 1)
      throw new SignInRefused("this is your only passkey; add another before removing it", 409);
    const revoked = inTransaction(this.#db, () => {
      this.passkeys.remove(id);
      return this.sessions.revokeByPasskey(id);
    });
    this.audit.record(
      "passkey-removed",
      who,
      `${passkey.name} (${passkey.id}) from session ${session.id}${revoked.length ? `; revoked its sessions ${revoked.join(", ")}` : ""}`,
    );
    return revoked;
  }

  /** Revoke a session (the current one: sign out). */
  revokeSession(session: SessionRow, id: string, who: Who): string[] {
    if (!this.sessions.revoke(id)) throw new SignInRefused("no such session", 404);
    this.audit.record(
      id === session.id ? "signout" : "session-revoked",
      who,
      `session ${id} from session ${session.id}`,
    );
    return [id];
  }

  account(session: SessionRow): AccountView {
    const passkeys = this.passkeys.list();
    const entry = (a: AuditRow): AuditEntry => ({
      at: a.at,
      event: a.event,
      ip: a.ip,
      user_agent: a.user_agent,
      detail: a.detail,
    });
    return {
      sessions: this.sessions.list().map((s) => ({
        id: s.id,
        current: s.id === session.id,
        created_at: s.created_at,
        expires_at: s.expires_at,
        last_seen_at: s.last_seen_at,
        ip: s.ip,
        user_agent: s.user_agent,
        passkey: passkeys.find((p) => p.id === s.passkey_id)?.name ?? null,
      })),
      passkeys: passkeys.map((p) => ({
        id: p.id,
        name: p.name,
        created_at: p.created_at,
        last_used_at: p.last_used_at,
      })),
      audit: this.audit.list().map(entry),
      failed: this.audit.list(20, true).map(entry),
    };
  }

  // ── helpers ──

  #failed(event: string, who: Who, detail: string): void {
    if (this.#failuresLogged.hit(who.ip ?? "?") && this.#failuresLoggedAll.hit("all"))
      this.audit.record(event, who, detail);
  }

  #needRecheck(session: SessionRow): void {
    if (session.rechecked_at == null || this.#now() - session.rechecked_at > RECHECK_MS)
      throw new SignInRefused("check your passkey again first", 403);
  }

  #getOptions(challenge: string, mine: boolean): Record<string, unknown> {
    return {
      challenge,
      rpId: this.verifier.rpId,
      userVerification: "required",
      timeout: CHALLENGE_TTL_MS,
      // A recheck names the passkeys, as the owner is signed in already; a sign-in names none.
      allowCredentials: mine
        ? this.passkeys.list().map((p) => ({ type: "public-key", id: p.credential_id }))
        : [],
    };
  }

  #createOptions(challenge: string): Record<string, unknown> {
    return {
      challenge,
      rp: { id: this.verifier.rpId, name: "austere" },
      user: { id: this.#userId, name: "owner", displayName: "austere owner" },
      pubKeyCredParams: PASSKEY_ALGS.map((alg) => ({ type: "public-key", alg })),
      authenticatorSelection: {
        residentKey: "required",
        requireResidentKey: true,
        userVerification: "required",
      },
      attestation: "none",
      timeout: CHALLENGE_TTL_MS,
      excludeCredentials: this.passkeys
        .list()
        .map((p) => ({ type: "public-key", id: p.credential_id })),
    };
  }

  #verifyRegistration(credential: unknown, challenge: string, who: Who) {
    try {
      const reg = this.verifier.registration(credential, challenge);
      this.#challenges.answered(challenge);
      return reg;
    } catch (err) {
      if (!(err instanceof PasskeyRefused)) throw err;
      this.#failed("enroll-failed", who, err.message);
      throw new SignInRefused(`the passkey was not accepted: ${err.message}`, 400);
    }
  }

  #verifyAssertion(credential: unknown, challenge: string, who: Who, event: string): PasskeyRow {
    let passkey: PasskeyRow | null = null;
    try {
      passkey = this.passkeys.byCredential(this.verifier.credentialIdOf(credential));
      if (!passkey) throw new PasskeyRefused("unknown passkey");
      const count = this.verifier.assertion(credential, challenge, {
        credentialId: passkey.credential_id,
        publicKey: passkey.public_key,
        alg: passkey.alg,
        signCount: passkey.sign_count,
      });
      this.#challenges.answered(challenge);
      this.passkeys.used(passkey.id, count);
      return passkey;
    } catch (err) {
      if (!(err instanceof PasskeyRefused)) throw err;
      this.#failed(
        event,
        who,
        `${passkey ? `${passkey.name} (${passkey.id}): ` : ""}${err.message}`,
      );
      throw new SignInRefused("the passkey was not accepted", 401);
    }
  }
}
