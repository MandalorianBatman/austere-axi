import assert from "node:assert/strict";
import { test } from "node:test";
import { PasskeyRefused, PasskeyVerifier } from "../src/cli/webauthn.ts";
import type { KnownPasskey } from "../src/cli/webauthn.ts";
import { FakePasskey } from "./passkey.ts";
import type { PasskeyKind } from "./passkey.ts";

const ORIGIN = "https://austere.example.test";
const verifier = new PasskeyVerifier(ORIGIN);

function enrolled(kind: PasskeyKind = "es256"): { device: FakePasskey; known: KnownPasskey } {
  const device = new FakePasskey(ORIGIN, kind);
  const reg = verifier.registration(device.register("reg-challenge"), "reg-challenge");
  return { device, known: { ...reg } };
}

for (const kind of ["es256", "ed25519", "rs256"] as const) {
  test(`a ${kind} passkey registers and then signs in`, () => {
    const { device, known } = enrolled(kind);
    assert.equal(known.credentialId, device.id.toString("base64url"));
    assert.equal(known.alg, { es256: -7, ed25519: -8, rs256: -257 }[kind]);
    assert.equal(verifier.credentialIdOf(device.sign("c1")), known.credentialId);
    assert.equal(verifier.assertion(device.sign("c1"), "c1", known), 0);
  });
}

test("only an https origin can be a relying party", () => {
  assert.throws(() => new PasskeyVerifier("http://austere.example.test"), /https/);
});

test("registration refuses a wrong challenge, origin, type, site, or a passkey without user verification", () => {
  const device = new FakePasskey(ORIGIN);
  const refused = (body: unknown, re: RegExp) =>
    assert.throws(
      () => verifier.registration(body, "right"),
      (err: Error) => {
        assert.ok(err instanceof PasskeyRefused, String(err));
        assert.match(err.message, re);
        return true;
      },
    );
  refused(device.register("wrong"), /challenge/);
  refused(device.register("right", { origin: "https://evil.example" }), /origin/);
  refused(device.register("right", { type: "webauthn.get" }), /type/);
  refused(device.register("right", { rpId: "evil.example" }), /another site/);
  refused(device.register("right", { flags: 0x01 }), /user verification/);
  refused(device.register("right", { flags: 0x04 }), /user presence/);
  refused({ rawId: "x" }, /response/);
  refused("not an object", /credential/);
  const reg = device.register("right") as { response: Record<string, string> };
  refused({ ...reg, rawId: Buffer.alloc(32, 1).toString("base64url") }, /does not match/);
  refused({ ...reg, response: { ...reg.response, attestationObject: "!!" } }, /base64url/);
  refused({ ...reg, response: { ...reg.response, attestationObject: "oQ" } }, /CBOR ends early/);
});

test("an assertion is refused for a bad signature, another challenge, origin or site, a missing UV flag, or a counter that goes back", () => {
  const { device, known } = enrolled();
  const refused = (body: unknown, re: RegExp, k: KnownPasskey = known) =>
    assert.throws(
      () => verifier.assertion(body, "c", k),
      (err: Error) => {
        assert.ok(err instanceof PasskeyRefused, String(err));
        assert.match(err.message, re);
        return true;
      },
    );
  refused(device.sign("c", { badSignature: true }), /signature/);
  refused(device.sign("other"), /challenge/);
  refused(device.sign("c", { origin: "https://austere.example.test.evil" }), /origin/);
  refused(device.sign("c", { rpId: "example.test" }), /another site/);
  refused(device.sign("c", { flags: 0x01 }), /user verification/);
  refused(device.sign("c", { type: "webauthn.create" }), /type/);
  // Signed by another key under the same credential id.
  const other = new FakePasskey(ORIGIN);
  Object.defineProperty(other, "id", { value: device.id });
  refused(other.sign("c"), /signature/);
  // An authenticator that counts: the counter must move forward.
  refused(device.sign("c", { signCount: 5 }), /counter/, { ...known, signCount: 5 });
  assert.equal(
    verifier.assertion(device.sign("c", { signCount: 6 }), "c", { ...known, signCount: 5 }),
    6,
  );
  // Another credential's assertion is not this one's.
  refused(other.sign("c"), /credential id/, { ...known, credentialId: "AAAAAAAAAAAAAAAAAAAAAA" });
});
