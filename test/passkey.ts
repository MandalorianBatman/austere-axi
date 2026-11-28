// A software passkey for tests: makes the JSON a browser posts after navigator.credentials.create()
// and .get(), signed with a real key, so the server's checks run on the same bytes a phone would send.
import crypto from "node:crypto";

type Cbor = number | string | Buffer | Cbor[] | Map<Cbor, Cbor>;

/** A CBOR encoder for what an authenticator sends (definite lengths, ints, bytes, text, arrays, maps). */
function cbor(v: Cbor): Buffer {
  const head = (major: number, n: number): Buffer => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    if (n < 65536) {
      const b = Buffer.alloc(3);
      b[0] = (major << 5) | 25;
      b.writeUInt16BE(n, 1);
      return b;
    }
    const b = Buffer.alloc(5);
    b[0] = (major << 5) | 26;
    b.writeUInt32BE(n, 1);
    return b;
  };
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") {
    const s = Buffer.from(v, "utf8");
    return Buffer.concat([head(3, s.length), s]);
  }
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(cbor)]);
  return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}

export type PasskeyKind = "es256" | "ed25519" | "rs256";

export interface FakeOptions {
  /** Default: the origin the passkey was made for. */
  origin?: string;
  rpId?: string;
  type?: string;
  /** Flags byte; default user present + verified. */
  flags?: number;
  signCount?: number;
  /** Corrupt the signature. */
  badSignature?: boolean;
}

/** One authenticator holding one credential for `origin`. */
export class FakePasskey {
  readonly origin: string;
  readonly rpId: string;
  readonly id: Buffer;
  readonly kind: PasskeyKind;
  readonly #keys: { publicKey: crypto.KeyObject; privateKey: crypto.KeyObject };
  counter = 0;

  constructor(origin: string, kind: PasskeyKind = "es256") {
    this.origin = new URL(origin).origin;
    this.rpId = new URL(origin).hostname;
    this.id = crypto.randomBytes(32);
    this.kind = kind;
    this.#keys =
      kind === "es256"
        ? crypto.generateKeyPairSync("ec", { namedCurve: "P-256" })
        : kind === "ed25519"
          ? crypto.generateKeyPairSync("ed25519")
          : crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  }

  #cose(): Map<Cbor, Cbor> {
    const jwk = this.#keys.publicKey.export({ format: "jwk" });
    const b = (s: string | undefined) => Buffer.from(String(s), "base64url");
    if (this.kind === "es256")
      return new Map<Cbor, Cbor>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, b(jwk.x)],
        [-3, b(jwk.y)],
      ]);
    if (this.kind === "ed25519")
      return new Map<Cbor, Cbor>([
        [1, 1],
        [3, -8],
        [-1, 6],
        [-2, b(jwk.x)],
      ]);
    return new Map<Cbor, Cbor>([
      [1, 3],
      [3, -257],
      [-1, b(jwk.n)],
      [-2, b(jwk.e)],
    ]);
  }

  #authData(o: FakeOptions, attested: boolean): Buffer {
    const rpIdHash = crypto
      .createHash("sha256")
      .update(o.rpId ?? this.rpId)
      .digest();
    const flags = (o.flags ?? 0x05) | (attested ? 0x40 : 0);
    const count = Buffer.alloc(4);
    count.writeUInt32BE(o.signCount ?? this.counter);
    const parts: Buffer[] = [rpIdHash, Buffer.from([flags]), count];
    if (attested) {
      const len = Buffer.alloc(2);
      len.writeUInt16BE(this.id.length);
      parts.push(Buffer.alloc(16), len, this.id, cbor(this.#cose()));
    }
    return Buffer.concat(parts);
  }

  #clientData(type: string, challenge: string, o: FakeOptions): Buffer {
    return Buffer.from(
      JSON.stringify({ type: o.type ?? type, challenge, origin: o.origin ?? this.origin }),
    );
  }

  /** What the browser posts after create(): `{ id, rawId, type, response: { clientDataJSON, attestationObject } }`. */
  register(challenge: string, o: FakeOptions = {}): Record<string, unknown> {
    const att = cbor(
      new Map<Cbor, Cbor>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", this.#authData(o, true)],
      ]),
    );
    const id = this.id.toString("base64url");
    return {
      id,
      rawId: id,
      type: "public-key",
      response: {
        clientDataJSON: this.#clientData("webauthn.create", challenge, o).toString("base64url"),
        attestationObject: att.toString("base64url"),
      },
    };
  }

  /** What the browser posts after get(); the counter moves on first, as an authenticator's does. */
  sign(challenge: string, o: FakeOptions = {}): Record<string, unknown> {
    if (o.signCount == null && this.counter > 0) this.counter++;
    const auth = this.#authData(o, false);
    const client = this.#clientData("webauthn.get", challenge, o);
    const data = Buffer.concat([auth, crypto.createHash("sha256").update(client).digest()]);
    let sig =
      this.kind === "ed25519"
        ? crypto.sign(null, data, this.#keys.privateKey)
        : crypto.sign("sha256", data, this.#keys.privateKey);
    if (o.badSignature) sig = Buffer.concat([sig.subarray(0, -1), Buffer.from([sig.at(-1)! ^ 1])]);
    const id = this.id.toString("base64url");
    return {
      id,
      rawId: id,
      type: "public-key",
      response: {
        clientDataJSON: client.toString("base64url"),
        authenticatorData: auth.toString("base64url"),
        signature: sig.toString("base64url"),
        userHandle: null,
      },
    };
  }
}
