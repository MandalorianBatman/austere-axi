import assert from "node:assert/strict";
import { test } from "node:test";
import { openDatabase } from "../src/cli/hub.ts";
import {
  CloudSignIn,
  RECHECK_MS,
  RateLimit,
  SESSION_MAX_AGE_MS,
  SignInRefused,
} from "../src/cli/cloud-signin.ts";
import { FakePasskey } from "./passkey.ts";

const ORIGIN = "https://austere.example.test";
const TOKEN = "t".repeat(44);
const WHO = { ip: "203.0.113.7", ua: "test" };

async function fresh(token: string | null = TOKEN) {
  const db = await openDatabase(":memory:");
  let clock = 1_000_000;
  const now = () => clock;
  const signin = new CloudSignIn({ db, origin: ORIGIN, setupToken: token, now });
  return {
    db,
    signin,
    advance: (ms: number) => (clock += ms),
    reopen: (t: string | null) => new CloudSignIn({ db, origin: ORIGIN, setupToken: t, now }),
  };
}

function refused(fn: () => unknown, status: number, re?: RegExp): void {
  assert.throws(fn, (err: Error) => {
    assert.ok(err instanceof SignInRefused, String(err));
    assert.equal(err.status, status, err.message);
    if (re) assert.match(err.message, re);
    return true;
  });
}

function enroll(signin: CloudSignIn, device: FakePasskey, token = TOKEN, name = "Mac") {
  const opts = signin.enrollOptions(token, WHO);
  const challenge = String(opts.publicKey.challenge);
  return signin.enroll(
    { challengeId: opts.challengeId, credential: device.register(challenge), name },
    WHO,
  );
}

function signIn(signin: CloudSignIn, device: FakePasskey) {
  const opts = signin.signInOptions();
  return signin.signIn(
    { challengeId: opts.challengeId, credential: device.sign(String(opts.publicKey.challenge)) },
    WHO,
  );
}

test("the setup token enrolls one passkey and signs in; it is spent, also after a restart or set again", async () => {
  const { signin, reopen } = await fresh();
  assert.equal(signin.setup.open, true);
  const mac = new FakePasskey(ORIGIN);
  const first = enroll(signin, mac);
  assert.ok(first.secret.length >= 43);
  assert.equal(signin.sessions.bySecret(first.secret, WHO)?.id, first.session.id);
  // hub.db holds the secret's hash, never the secret.
  assert.notEqual(first.session.secret_hash, first.secret);
  assert.equal(signin.setup.open, false);
  refused(() => signin.enrollOptions(TOKEN, WHO), 403, /used already/);
  // The same value left in the environment after a restart cannot enroll again.
  refused(() => reopen(TOKEN).enrollOptions(TOKEN, WHO), 403);
  // A new value can: that is recovery.
  const phone = new FakePasskey(ORIGIN);
  const other = "u".repeat(44);
  enroll(reopen(other), phone, other, "Phone");
  assert.deepEqual(
    signin.passkeys.list().map((p) => p.name),
    ["Mac", "Phone"],
  );
});

test("a wrong, short or missing setup token is refused the same way, and tries are limited per address", async () => {
  const { signin, advance } = await fresh();
  refused(() => signin.enrollOptions("wrong", WHO), 403);
  refused(() => signin.enrollOptions(undefined, WHO), 403);
  const none = (await fresh(null)).signin;
  refused(() => none.enrollOptions(TOKEN, WHO), 403);
  const short = (await fresh("short")).signin;
  refused(() => short.enrollOptions("short", WHO), 403);
  // 5 a minute per address: the sixth is refused even with the right token, another address is not.
  for (let i = 0; i < 3; i++) refused(() => signin.enrollOptions("wrong", WHO), 403);
  refused(() => signin.enrollOptions(TOKEN, WHO), 429);
  assert.ok(signin.enrollOptions(TOKEN, { ip: "198.51.100.1", ua: null }).challengeId);
  advance(61_000);
  assert.ok(signin.enrollOptions(TOKEN, WHO).challengeId);
});

test("two enrollments racing with one token: only the first gets in", async () => {
  const { signin } = await fresh();
  const a = signin.enrollOptions(TOKEN, WHO);
  const b = signin.enrollOptions(TOKEN, WHO);
  const pa = new FakePasskey(ORIGIN);
  const pb = new FakePasskey(ORIGIN);
  signin.enroll(
    { challengeId: a.challengeId, credential: pa.register(String(a.publicKey.challenge)) },
    WHO,
  );
  refused(
    () =>
      signin.enroll(
        { challengeId: b.challengeId, credential: pb.register(String(b.publicKey.challenge)) },
        WHO,
      ),
    403,
  );
  assert.equal(signin.passkeys.list().length, 1);
});

test("sign-in: an enrolled passkey gets a session; a stranger's passkey and a reused challenge do not", async () => {
  const { signin } = await fresh();
  const mac = new FakePasskey(ORIGIN);
  enroll(signin, mac);
  const opts = signin.signInOptions();
  assert.deepEqual(opts.publicKey.allowCredentials, [], "a sign-in names no credential");
  assert.equal(opts.publicKey.userVerification, "required");
  const done = signin.signIn(
    { challengeId: opts.challengeId, credential: mac.sign(String(opts.publicKey.challenge)) },
    WHO,
  );
  assert.ok(signin.sessions.bySecret(done.secret, WHO));
  // The challenge was taken: the same answer again is refused.
  refused(
    () =>
      signin.signIn(
        { challengeId: opts.challengeId, credential: mac.sign(String(opts.publicKey.challenge)) },
        WHO,
      ),
    400,
  );
  const stranger = new FakePasskey(ORIGIN);
  const o2 = signin.signInOptions();
  refused(
    () =>
      signin.signIn(
        { challengeId: o2.challengeId, credential: stranger.sign(String(o2.publicKey.challenge)) },
        WHO,
      ),
    401,
  );
  assert.deepEqual(
    signin.audit.list().map((a) => a.event),
    ["signin", "enroll"],
  );
  assert.deepEqual(
    signin.audit.list(50, true).map((a) => a.event),
    ["signin-failed"],
  );
});

test("a session ends when revoked, and 30 days after sign-in however often it is used", async () => {
  const { signin, advance } = await fresh();
  const mac = new FakePasskey(ORIGIN);
  const { session, secret } = enroll(signin, mac);
  const second = signIn(signin, mac);
  assert.equal(signin.sessions.list().length, 2);
  signin.revokeSession(session, second.session.id, WHO);
  assert.equal(signin.sessions.bySecret(second.secret, WHO), null);
  assert.ok(signin.sessions.bySecret(secret, WHO));
  for (let d = 0; d < 29; d++) {
    advance(86_400_000);
    assert.ok(signin.sessions.bySecret(secret, WHO), `day ${d + 1}`);
  }
  advance(SESSION_MAX_AGE_MS - 29 * 86_400_000);
  assert.equal(signin.sessions.bySecret(secret, WHO), null);
  assert.equal(signin.sessions.bySecret("garbage", WHO), null);
  assert.equal(signin.sessions.bySecret(null, WHO), null);
});

test("adding a passkey needs a passkey check in the last 5 minutes; the last passkey cannot be removed", async () => {
  const { signin, advance } = await fresh();
  const mac = new FakePasskey(ORIGIN);
  const phone = new FakePasskey(ORIGIN, "ed25519");
  enroll(signin, mac);
  advance(RECHECK_MS + 1);
  // A fresh sign-in counts as a check; an old session does not.
  const old = signIn(signin, mac);
  advance(RECHECK_MS + 1);
  const session = signin.sessions.get(old.session.id)!;
  refused(() => signin.addOptions(session), 403, /again/);
  const r = signin.recheckOptions(session);
  assert.equal((r.publicKey.allowCredentials as unknown[]).length, 1);
  signin.recheck(
    session,
    { challengeId: r.challengeId, credential: mac.sign(String(r.publicKey.challenge)) },
    WHO,
  );
  const checked = signin.sessions.get(session.id)!;
  const add = signin.addOptions(checked);
  assert.equal((add.publicKey.excludeCredentials as unknown[]).length, 1);
  const added = signin.addPasskey(
    checked,
    {
      challengeId: add.challengeId,
      credential: phone.register(String(add.publicKey.challenge)),
      name: "Phone\nx",
    },
    WHO,
  );
  assert.equal(added.name, "Phone x");
  assert.ok(signIn(signin, phone).secret);
  // A recheck challenge belongs to its session.
  const other = signIn(signin, mac).session;
  const theirs = signin.recheckOptions(other);
  refused(
    () =>
      signin.recheck(
        checked,
        {
          challengeId: theirs.challengeId,
          credential: mac.sign(String(theirs.publicKey.challenge)),
        },
        WHO,
      ),
    400,
  );
  signin.removePasskey(checked, added.id, WHO);
  refused(
    () => signin.removePasskey(checked, signin.passkeys.list()[0].id, WHO),
    409,
    /only passkey/,
  );
  advance(RECHECK_MS + 1);
  refused(() => signin.removePasskey(signin.sessions.get(checked.id)!, "pkx", WHO), 403);
});

test("the account view lists sessions, passkeys and the audit log, and no secret or hash", async () => {
  const { signin } = await fresh();
  const mac = new FakePasskey(ORIGIN);
  const { session, secret } = enroll(signin, mac);
  const view = JSON.stringify(signin.account(session));
  assert.ok(!view.includes(secret));
  assert.ok(!view.includes(session.secret_hash));
  assert.ok(!view.includes(TOKEN));
  assert.equal(signin.account(session).sessions[0].current, true);
});

test("a rate limit counts per key in every window", () => {
  let t = 0;
  const limit = new RateLimit(
    [
      { ms: 1000, max: 2 },
      { ms: 10_000, max: 3 },
    ],
    () => t,
  );
  assert.equal(limit.hit("a"), true);
  assert.equal(limit.hit("a"), true);
  assert.equal(limit.hit("a"), false);
  assert.equal(limit.hit("b"), true);
  t = 1500;
  assert.equal(limit.hit("a"), true);
  assert.equal(limit.hit("a"), false, "the 10 s window is full");
  t = 10_500;
  assert.equal(limit.hit("a"), true);
});

test("nobody can use up the challenges: after 5,000 sign-in starts from strangers the owner signs in and checks again", async () => {
  const { signin } = await fresh();
  const mac = new FakePasskey(ORIGIN);
  const { session } = enroll(signin, mac);
  for (let i = 0; i < 5000; i++) signin.signInOptions();
  assert.ok(signIn(signin, mac).secret);
  const r = signin.recheckOptions(session);
  signin.recheck(
    session,
    { challengeId: r.challengeId, credential: mac.sign(String(r.publicKey.challenge)) },
    WHO,
  );
});

test("a challenge id is signed: another kind, expiry or challenge in it is refused, and it expires", async () => {
  const { signin, advance } = await fresh();
  const mac = new FakePasskey(ORIGIN);
  enroll(signin, mac);
  const o = signin.signInOptions();
  const [, exp, challenge, mac_] = o.challengeId.split(".");
  const forged = [
    `recheck.${exp}.${challenge}.${mac_}`,
    `signin.${Number(exp) + 3_600_000}.${challenge}.${mac_}`,
    `signin.${exp}.${"A".repeat(43)}.${mac_}`,
    `signin.${exp}.${challenge}.${"B".repeat(43)}`,
    "garbage",
  ];
  for (const id of forged)
    refused(
      () =>
        signin.signIn(
          { challengeId: id, credential: mac.sign(String(o.publicKey.challenge)) },
          WHO,
        ),
      400,
    );
  advance(5 * 60_000 + 1);
  refused(
    () =>
      signin.signIn(
        { challengeId: o.challengeId, credential: mac.sign(String(o.publicKey.challenge)) },
        WHO,
      ),
    400,
  );
});

test("removing a passkey revokes the sessions it signed in, this one too when it did", async () => {
  const { signin } = await fresh();
  const mac = new FakePasskey(ORIGIN);
  const lost = new FakePasskey(ORIGIN);
  const { session } = enroll(signin, mac);
  // Add the second passkey (the session is fresh: its sign-in counts as a check).
  const add = signin.addOptions(session);
  const added = signin.addPasskey(
    session,
    {
      challengeId: add.challengeId,
      credential: lost.register(String(add.publicKey.challenge)),
      name: "Lost phone",
    },
    WHO,
  );
  const thief = signIn(signin, lost);
  const thief2 = signIn(signin, lost);
  assert.equal(
    signin.account(session).sessions.find((s) => s.id === thief.session.id)?.passkey,
    "Lost phone",
  );
  const revoked = signin.removePasskey(signin.sessions.get(session.id)!, added.id, WHO);
  assert.deepEqual(revoked.sort(), [thief.session.id, thief2.session.id].sort());
  assert.equal(signin.sessions.bySecret(thief.secret, WHO), null);
  assert.ok(
    signin.sessions.bySecret(signIn(signin, mac).secret, WHO),
    "the other passkey still signs in",
  );
  // Removing the passkey this session signed in with ends this session too.
  const phone = new FakePasskey(ORIGIN);
  const fromPhone = signIn(signin, mac);
  const a2 = signin.addOptions(fromPhone.session);
  const p2 = signin.addPasskey(
    fromPhone.session,
    {
      challengeId: a2.challengeId,
      credential: phone.register(String(a2.publicKey.challenge)),
      name: "Phone",
    },
    WHO,
  );
  const own = signIn(signin, phone);
  assert.ok(signin.removePasskey(own.session, p2.id, WHO).includes(own.session.id));
});

test("failed tries are kept apart from the sign-in log and capped in all, so a flood never hides a sign-in", async () => {
  const { signin } = await fresh();
  const mac = new FakePasskey(ORIGIN);
  const { session } = enroll(signin, mac);
  const stranger = new FakePasskey(ORIGIN);
  for (let i = 0; i < 200; i++) {
    const o = signin.signInOptions();
    try {
      signin.signIn(
        { challengeId: o.challengeId, credential: stranger.sign(String(o.publicKey.challenge)) },
        { ip: `198.51.100.${i % 250}`, ua: null },
      );
    } catch {}
  }
  const view = signin.account(session);
  assert.deepEqual(
    view.audit.map((a) => a.event),
    ["enroll"],
  );
  assert.equal(view.failed.length, 20);
  const stored = signin.audit.list(1000, true).length;
  assert.equal(
    stored,
    60,
    "60 failed tries a minute reach the log in all, whatever addresses they claim",
  );
});
