import {
  createHash, generateKeyPairSync, randomBytes, sign,
} from "node:crypto";
import type { KeyObject } from "node:crypto";

/**
 * TEST-ONLY software authenticator. It creates real ES256/Ed25519 key
 * pairs and real signatures so verification is exercised against
 * genuine cryptography, and it can deliberately misbehave (wrong
 * origin, missing UV, counter regression, unsupported formats) for
 * negative tests.
 *
 * This file is never imported by production code and never exported
 * from index.ts: the server must never hold a credential private key,
 * and this authenticator's private keys exist only inside test
 * processes, exactly like a real device's keys exist only on it.
 */

// ---- minimal CBOR encoder (test fixtures only) -----------------------------

function encodeHead(major: number, value: number): Buffer {
  if (value < 24) return Buffer.from([(major << 5) | value]);
  if (value < 256) return Buffer.from([(major << 5) | 24, value]);
  if (value < 65536) {
    const out = Buffer.alloc(3);
    out[0] = (major << 5) | 25;
    out.writeUInt16BE(value, 1);
    return out;
  }
  const out = Buffer.alloc(5);
  out[0] = (major << 5) | 26;
  out.writeUInt32BE(value, 1);
  return out;
}

export type CborFixture =
  | number | string | Uint8Array | CborFixture[]
  | Map<number | string, CborFixture>;

export function encodeCbor(value: CborFixture): Buffer {
  if (typeof value === "number") {
    return value >= 0 ? encodeHead(0, value) : encodeHead(1, -1 - value);
  }
  if (typeof value === "string") {
    const raw = Buffer.from(value, "utf8");
    return Buffer.concat([encodeHead(3, raw.length), raw]);
  }
  if (value instanceof Uint8Array) {
    return Buffer.concat([encodeHead(2, value.length), Buffer.from(value)]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([encodeHead(4, value.length), ...value.map(encodeCbor)]);
  }
  const parts = [encodeHead(5, value.size)];
  for (const [k, v] of value) parts.push(encodeCbor(k), encodeCbor(v));
  return Buffer.concat(parts);
}

// ---- authenticator -----------------------------------------------------------

export interface CeremonyOverrides {
  origin?: string;
  challenge?: string;
  crossOrigin?: boolean;
  /** Raw flag byte override; default UP|UV (+AT on create, +BE|BS when backedUp). */
  flags?: number;
  signCount?: number;
  fmt?: string;
  attStmt?: Map<number | string, CborFixture>;
  rpId?: string;
  userHandle?: string | null;
  clientDataType?: string;
}

export class TestAuthenticator {
  readonly credentialId: Buffer;
  private readonly privateKey: KeyObject;
  private readonly cosePublicKey: Buffer;
  readonly alg: -7 | -8;
  signCount: number;
  userHandle: string | null = null;
  private readonly zeroCounter: boolean;

  constructor(
    options: { alg?: -7 | -8; signCount?: number; zeroCounter?: boolean } = {},
  ) {
    this.alg = options.alg ?? -7;
    this.signCount = options.signCount ?? 0;
    // Synced passkeys report a zero counter forever (design 2.5).
    this.zeroCounter = options.zeroCounter ?? false;
    this.credentialId = randomBytes(32);
    if (this.alg === -7) {
      const { publicKey, privateKey } = generateKeyPairSync("ec", {
        namedCurve: "P-256",
      });
      this.privateKey = privateKey;
      const jwk = publicKey.export({ format: "jwk" });
      this.cosePublicKey = encodeCbor(new Map<number, CborFixture>([
        [1, 2], [3, -7], [-1, 1],
        [-2, Buffer.from(jwk.x!, "base64url")],
        [-3, Buffer.from(jwk.y!, "base64url")],
      ]));
    } else {
      const { publicKey, privateKey } = generateKeyPairSync("ed25519");
      this.privateKey = privateKey;
      const jwk = publicKey.export({ format: "jwk" });
      this.cosePublicKey = encodeCbor(new Map<number, CborFixture>([
        [1, 1], [3, -8], [-1, 6],
        [-2, Buffer.from(jwk.x!, "base64url")],
      ]));
    }
  }

  private signData(data: Buffer): Buffer {
    return this.alg === -7
      ? sign("sha256", data, { key: this.privateKey, dsaEncoding: "der" })
      : sign(null, data, this.privateKey);
  }

  private clientDataJSON(
    type: string, challenge: string, origin: string, overrides: CeremonyOverrides,
  ): Buffer {
    return Buffer.from(JSON.stringify({
      type: overrides.clientDataType ?? type,
      challenge: overrides.challenge ?? challenge,
      origin: overrides.origin ?? origin,
      crossOrigin: overrides.crossOrigin ?? false,
    }), "utf8");
  }

  private authData(
    rpId: string, flags: number, signCount: number, attested: boolean,
  ): Buffer {
    const head = Buffer.alloc(37);
    createHash("sha256").update(rpId, "utf8").digest().copy(head, 0);
    head[32] = flags;
    head.writeUInt32BE(signCount, 33);
    if (!attested) return head;
    const credIdLength = Buffer.alloc(2);
    credIdLength.writeUInt16BE(this.credentialId.length, 0);
    return Buffer.concat([
      head, Buffer.alloc(16), credIdLength, this.credentialId, this.cosePublicKey,
    ]);
  }

  /** navigator.credentials.create() JSON shape. */
  createResponse(
    options: { challenge: string; rpId: string; userId: string },
    origin: string,
    overrides: CeremonyOverrides = {},
  ): Record<string, unknown> {
    this.userHandle = options.userId;
    const clientDataJSON = this.clientDataJSON(
      "webauthn.create", options.challenge, origin, overrides);
    const flags = overrides.flags ?? (0x01 | 0x04 | 0x08 | 0x10 | 0x40);
    const authData = this.authData(
      overrides.rpId ?? options.rpId, flags,
      overrides.signCount ?? this.signCount, true);
    const fmt = overrides.fmt ?? "none";
    let attStmt = overrides.attStmt;
    if (!attStmt) {
      attStmt = fmt === "packed"
        ? new Map<number | string, CborFixture>([
            ["alg", this.alg],
            ["sig", this.signData(Buffer.concat([
              authData, createHash("sha256").update(clientDataJSON).digest(),
            ]))],
          ])
        : new Map();
    }
    const attestationObject = encodeCbor(new Map<string, CborFixture>([
      ["fmt", fmt], ["attStmt", attStmt], ["authData", authData],
    ]));
    return {
      id: this.credentialId.toString("base64url"),
      rawId: this.credentialId.toString("base64url"),
      type: "public-key",
      authenticatorAttachment: "platform",
      response: {
        clientDataJSON: clientDataJSON.toString("base64url"),
        attestationObject: attestationObject.toString("base64url"),
        transports: ["internal", "hybrid"],
      },
    };
  }

  /** navigator.credentials.get() JSON shape; counter advances per call. */
  getResponse(
    options: { challenge: string; rpId: string },
    origin: string,
    overrides: CeremonyOverrides = {},
  ): Record<string, unknown> {
    if (overrides.signCount === undefined && !this.zeroCounter) this.signCount++;
    const presentedCount = overrides.signCount ??
      (this.zeroCounter ? 0 : this.signCount);
    const clientDataJSON = this.clientDataJSON(
      "webauthn.get", options.challenge, origin, overrides);
    const flags = overrides.flags ?? (0x01 | 0x04 | 0x08 | 0x10);
    const authData = this.authData(
      overrides.rpId ?? options.rpId, flags, presentedCount, false);
    const signature = this.signData(Buffer.concat([
      authData, createHash("sha256").update(clientDataJSON).digest(),
    ]));
    const userHandle = overrides.userHandle !== undefined
      ? overrides.userHandle : this.userHandle;
    return {
      id: this.credentialId.toString("base64url"),
      rawId: this.credentialId.toString("base64url"),
      type: "public-key",
      authenticatorAttachment: "platform",
      response: {
        clientDataJSON: clientDataJSON.toString("base64url"),
        authenticatorData: authData.toString("base64url"),
        signature: signature.toString("base64url"),
        ...(userHandle !== null
          ? { userHandle } : {}),
      },
    };
  }
}
