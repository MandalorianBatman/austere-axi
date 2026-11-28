// Passkey (WebAuthn) checks for the cloud listener's owner sign-in (docs/cloud-mode.md): a new passkey's
// registration, with "none" attestation, and a sign-in's assertion, for ES256, EdDSA and RS256 keys.
// Pure: no database, no HTTP. What the browser posts is untrusted until a check here passes.
import crypto from "node:crypto";

/** COSE algorithm ids this server accepts, in the order a browser should prefer them. */
export const PASSKEY_ALGS = [-7, -8, -257] as const;

/** A check that failed: the passkey response is not accepted. The message says which check, never a secret. */
export class PasskeyRefused extends Error {}

/** What a verified registration stores: the credential id and public key (SPKI, DER, base64). */
export interface NewPasskey {
  credentialId: string;
  publicKey: string;
  alg: number;
  signCount: number;
}

/** A stored passkey, as an assertion needs it. */
export interface KnownPasskey {
  credentialId: string;
  publicKey: string;
  alg: number;
  signCount: number;
}

type Cbor = number | bigint | string | Buffer | boolean | null | undefined | Cbor[] | CborMap;
type CborMap = Map<Cbor, Cbor>;

/** A CBOR decoder for what authenticators send (RFC 8949, definite lengths only). */
class CborReader {
  #buf: Buffer;
  #pos = 0;

  constructor(buf: Buffer) {
    this.#buf = buf;
  }

  get offset(): number {
    return this.#pos;
  }

  read(depth = 0): Cbor {
    if (depth > 16) throw new PasskeyRefused("CBOR nests too deep");
    const head = this.#byte();
    const major = head >> 5;
    const info = head & 0x1f;
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22) return null;
      if (info === 23) return undefined;
      throw new PasskeyRefused("unsupported CBOR simple value");
    }
    const n = this.#length(info);
    switch (major) {
      case 0:
        return n;
      case 1:
        return typeof n === "bigint" ? -1n - n : -1 - n;
      case 2:
        return Buffer.from(this.#take(n));
      case 3:
        return this.#take(n).toString("utf8");
      case 4: {
        const out: Cbor[] = [];
        for (let i = 0; i < Number(n); i++) out.push(this.read(depth + 1));
        return out;
      }
      case 5: {
        const out: CborMap = new Map();
        for (let i = 0; i < Number(n); i++) out.set(this.read(depth + 1), this.read(depth + 1));
        return out;
      }
      default:
        throw new PasskeyRefused("unsupported CBOR tag");
    }
  }

  #byte(): number {
    if (this.#pos >= this.#buf.length) throw new PasskeyRefused("CBOR ends early");
    return this.#buf[this.#pos++];
  }

  #take(n: number | bigint): Buffer {
    const len = Number(n);
    if (!Number.isSafeInteger(len) || this.#pos + len > this.#buf.length)
      throw new PasskeyRefused("CBOR ends early");
    const out = this.#buf.subarray(this.#pos, this.#pos + len);
    this.#pos += len;
    return out;
  }

  #length(info: number): number | bigint {
    if (info < 24) return info;
    if (info === 24) return this.#take(1).readUInt8(0);
    if (info === 25) return this.#take(2).readUInt16BE(0);
    if (info === 26) return this.#take(4).readUInt32BE(0);
    if (info === 27) {
      const big = this.#take(8).readBigUInt64BE(0);
      return big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : big;
    }
    throw new PasskeyRefused("indefinite CBOR lengths are not accepted");
  }
}

/** The flags byte of authenticator data. */
const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;

interface AuthData {
  rpIdHash: Buffer;
  flags: number;
  signCount: number;
  credentialId?: Buffer;
  cose?: CborMap;
}

function parseAuthData(buf: Buffer): AuthData {
  if (buf.length < 37) throw new PasskeyRefused("authenticator data is too short");
  const out: AuthData = {
    rpIdHash: buf.subarray(0, 32),
    flags: buf[32],
    signCount: buf.readUInt32BE(33),
  };
  if (out.flags & FLAG_AT) {
    if (buf.length < 55) throw new PasskeyRefused("attested credential data is too short");
    const len = buf.readUInt16BE(53);
    if (len < 16 || len > 1023 || 55 + len > buf.length)
      throw new PasskeyRefused("bad credential id length");
    out.credentialId = Buffer.from(buf.subarray(55, 55 + len));
    const key = new CborReader(buf.subarray(55 + len)).read();
    if (!(key instanceof Map)) throw new PasskeyRefused("the credential public key is not a map");
    out.cose = key;
  }
  return out;
}

/** A COSE public key (RFC 9053) as a Node key, for the algorithms in PASSKEY_ALGS only. */
function coseToKey(cose: CborMap): { key: crypto.KeyObject; alg: number } {
  const kty = cose.get(1);
  const alg = cose.get(3);
  const bytes = (label: number, size?: number): string => {
    const v = cose.get(label);
    if (!Buffer.isBuffer(v) || (size != null && v.length !== size))
      throw new PasskeyRefused(`bad COSE key parameter ${label}`);
    return v.toString("base64url");
  };
  let jwk: Record<string, string>;
  if (kty === 2 && alg === -7 && cose.get(-1) === 1)
    jwk = { kty: "EC", crv: "P-256", x: bytes(-2, 32), y: bytes(-3, 32) };
  else if (kty === 1 && alg === -8 && cose.get(-1) === 6)
    jwk = { kty: "OKP", crv: "Ed25519", x: bytes(-2, 32) };
  else if (kty === 3 && alg === -257) jwk = { kty: "RSA", n: bytes(-1), e: bytes(-2) };
  else throw new PasskeyRefused("unsupported passkey algorithm");
  try {
    return { key: crypto.createPublicKey({ key: jwk, format: "jwk" }), alg };
  } catch {
    throw new PasskeyRefused("the credential public key does not load");
  }
}

/** A base64url field of the browser's JSON, decoded; anything else is refused. */
function b64(v: unknown, what: string, max = 64 * 1024): Buffer {
  if (typeof v !== "string" || !v || v.length > max || !/^[A-Za-z0-9_-]+={0,2}$/.test(v))
    throw new PasskeyRefused(`${what} is missing or not base64url`);
  return Buffer.from(v, "base64url");
}

function record(v: unknown, what: string): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw new PasskeyRefused(`${what} is missing`);
  return v as Record<string, unknown>;
}

function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Checks passkey responses for one relying party: the cloud listener's HTTPS origin. The passkey is
 * bound to that host name (its rpId), so a later custom domain needs passkeys enrolled again.
 */
export class PasskeyVerifier {
  readonly rpId: string;
  readonly origin: string;
  readonly #rpIdHash: Buffer;

  constructor(origin: string) {
    const u = new URL(origin);
    if (u.protocol !== "https:") throw new Error("a passkey origin must be https");
    this.rpId = u.hostname;
    this.origin = u.origin;
    this.#rpIdHash = crypto.createHash("sha256").update(this.rpId).digest();
  }

  /** A new passkey from `navigator.credentials.create()`, answering `challenge` (base64url). */
  registration(input: unknown, challenge: string): NewPasskey {
    const cred = record(input, "the credential");
    const response = record(cred.response, "the credential response");
    const rawId = b64(cred.rawId, "rawId", 2048);
    const clientData = b64(response.clientDataJSON, "clientDataJSON");
    this.#clientData(clientData, "webauthn.create", challenge);
    const att = new CborReader(b64(response.attestationObject, "attestationObject")).read();
    if (!(att instanceof Map)) throw new PasskeyRefused("the attestation object is not a map");
    const authBytes = att.get("authData");
    if (!Buffer.isBuffer(authBytes)) throw new PasskeyRefused("the attestation has no authData");
    // "none" attestation was asked for: the statement, whatever its format, is not checked.
    const auth = this.#authData(authBytes);
    if (!(auth.flags & FLAG_AT) || !auth.credentialId || !auth.cose)
      throw new PasskeyRefused("the registration carries no credential");
    if (!sameBytes(auth.credentialId, rawId))
      throw new PasskeyRefused("the credential id does not match");
    const { key, alg } = coseToKey(auth.cose);
    return {
      credentialId: rawId.toString("base64url"),
      publicKey: key.export({ type: "spki", format: "der" }).toString("base64"),
      alg,
      signCount: auth.signCount,
    };
  }

  /** The credential id an assertion names (rawId), to look the passkey up before `assertion`. */
  credentialIdOf(input: unknown): string {
    return b64(record(input, "the credential").rawId, "rawId", 2048).toString("base64url");
  }

  /** A sign-in from `navigator.credentials.get()` with `known`, answering `challenge`. The new signature counter. */
  assertion(input: unknown, challenge: string, known: KnownPasskey): number {
    const cred = record(input, "the credential");
    const response = record(cred.response, "the credential response");
    if (this.credentialIdOf(cred) !== known.credentialId)
      throw new PasskeyRefused("the credential id does not match");
    const clientData = b64(response.clientDataJSON, "clientDataJSON");
    this.#clientData(clientData, "webauthn.get", challenge);
    const authBytes = b64(response.authenticatorData, "authenticatorData");
    const auth = this.#authData(authBytes);
    const signature = b64(response.signature, "signature");
    const key = crypto.createPublicKey({
      key: Buffer.from(known.publicKey, "base64"),
      format: "der",
      type: "spki",
    });
    const signed = Buffer.concat([
      authBytes,
      crypto.createHash("sha256").update(clientData).digest(),
    ]);
    let ok = false;
    try {
      ok =
        known.alg === -8
          ? crypto.verify(null, signed, key, signature)
          : crypto.verify(
              "sha256",
              signed,
              known.alg === -7 ? { key, dsaEncoding: "der" } : key,
              signature,
            );
    } catch {
      ok = false;
    }
    if (!ok) throw new PasskeyRefused("the signature does not verify");
    // A counter that does not move forward, when the authenticator keeps one, means a cloned key.
    if ((auth.signCount !== 0 || known.signCount !== 0) && auth.signCount <= known.signCount)
      throw new PasskeyRefused("the signature counter went backwards");
    return auth.signCount;
  }

  #clientData(raw: Buffer, type: string, challenge: string): void {
    let data: Record<string, unknown>;
    try {
      data = record(JSON.parse(raw.toString("utf8")), "clientDataJSON");
    } catch (err) {
      if (err instanceof PasskeyRefused) throw err;
      throw new PasskeyRefused("clientDataJSON is not JSON");
    }
    if (data.type !== type) throw new PasskeyRefused(`clientDataJSON type is not ${type}`);
    const sent = typeof data.challenge === "string" ? Buffer.from(data.challenge) : Buffer.alloc(0);
    if (!sameBytes(sent, Buffer.from(challenge)))
      throw new PasskeyRefused("the challenge does not match");
    if (data.origin !== this.origin) throw new PasskeyRefused("the origin does not match");
    if (data.crossOrigin === true) throw new PasskeyRefused("a cross-origin passkey call");
  }

  #authData(buf: Buffer): AuthData {
    const auth = parseAuthData(buf);
    if (!sameBytes(auth.rpIdHash, this.#rpIdHash))
      throw new PasskeyRefused("the passkey is for another site");
    if (!(auth.flags & FLAG_UP)) throw new PasskeyRefused("no user presence");
    if (!(auth.flags & FLAG_UV)) throw new PasskeyRefused("no user verification");
    return auth;
  }
}
