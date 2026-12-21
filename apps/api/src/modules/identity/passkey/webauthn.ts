import { createHash, createPublicKey, timingSafeEqual, verify } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { CborError, decodeCborExact, decodeCborPrefix } from "./cbor.ts";
import type { CborValue } from "./cbor.ts";
import type { PasskeyCoseAlg } from "./types.ts";

/**
 * WebAuthn verification core (design 2.6): clientDataJSON,
 * authenticatorData, COSE public keys, attestation ("none" and packed
 * self-attestation) and assertion signatures, using only Node crypto
 * and the strict CBOR decoder in ./cbor.ts.
 *
 * Honest limits: no certificate-chain or FIDO MDS trust validation —
 * other attestation formats are rejected, never waved through. The UV
 * flag is the authenticator's claim that user verification happened on
 * the device; the server cannot and does not check biometrics itself.
 * Extension contents are parsed for exact framing only, never trusted.
 */

export class PasskeyVerifyError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = "PasskeyVerifyError";
    this.reason = reason;
  }
}

function fail(reason: string): never {
  throw new PasskeyVerifyError(reason);
}

export const MAX_CLIENT_DATA_BYTES = 8192;
export const MAX_ATTESTATION_OBJECT_BYTES = 65536;
export const MAX_AUTH_DATA_BYTES = 8192;
export const MAX_SIGNATURE_BYTES = 256;
export const MIN_CREDENTIAL_ID_BYTES = 16;
export const MAX_CREDENTIAL_ID_BYTES = 1023;

/**
 * Strict unpadded base64url decode: canonical alphabet only, and the
 * re-encoding must match, so non-canonical encodings (padding, spare
 * trailing bits) are rejected instead of silently normalised.
 */
export function decodeBase64UrlStrict(value: unknown, maxBytes: number): Buffer | null {
  if (typeof value !== "string" || value.length === 0) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length === 0 || bytes.length > maxBytes) return null;
  if (bytes.toString("base64url") !== value) return null;
  return bytes;
}

export function sha256(bytes: Uint8Array): Buffer {
  return createHash("sha256").update(bytes).digest();
}

// ---- clientDataJSON --------------------------------------------------------

export interface ParsedClientData {
  challenge: Buffer;
  origin: string;
}

export function parseClientDataJSON(
  bytes: Buffer,
  expectedType: "webauthn.create" | "webauthn.get",
  allowedOrigins: readonly string[],
): ParsedClientData {
  if (bytes.length === 0 || bytes.length > MAX_CLIENT_DATA_BYTES) {
    fail("client_data_invalid");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    fail("client_data_invalid");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    fail("client_data_invalid");
  }
  const data = parsed as Record<string, unknown>;
  if (data.type !== expectedType) fail("type_mismatch");
  const challenge = decodeBase64UrlStrict(data.challenge, 64);
  if (!challenge || challenge.length < 16) fail("client_data_invalid");
  if (typeof data.origin !== "string" || !allowedOrigins.includes(data.origin)) {
    fail("origin_not_allowed");
  }
  if (data.crossOrigin !== undefined && data.crossOrigin !== false) {
    fail("cross_origin");
  }
  return { challenge, origin: data.origin };
}

// ---- COSE public key -------------------------------------------------------

const P256_P = (1n << 256n) - (1n << 224n) + (1n << 192n) + (1n << 96n) - 1n;
const P256_B =
  0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;

function bytesToBigInt(bytes: Uint8Array): bigint {
  let value = 0n;
  for (const b of bytes) value = (value << 8n) | BigInt(b);
  return value;
}

export interface CosePublicKey {
  alg: PasskeyCoseAlg;
  key: KeyObject;
}

/**
 * Parse a COSE_Key and import it as a Node public key. Only EC2/P-256
 * (ES256, -7) and OKP/Ed25519 (EdDSA, -8); everything else is rejected
 * honestly. The P-256 point is checked on-curve here, so a stored key
 * can never be an invalid-curve point.
 */
export function parseCosePublicKey(coseBytes: Uint8Array): CosePublicKey {
  let value: CborValue;
  try {
    value = decodeCborExact(coseBytes, 1024);
  } catch (err) {
    if (err instanceof CborError) fail("cose_invalid");
    throw err;
  }
  return coseMapToPublicKey(value);
}

function coseMapToPublicKey(value: CborValue): CosePublicKey {
  if (!(value instanceof Map)) fail("cose_invalid");
  for (const key of value.keys()) {
    if (![1, 3, -1, -2, -3].includes(key as number)) fail("cose_invalid");
  }
  const kty = value.get(1);
  const alg = value.get(3);
  const crv = value.get(-1);
  const x = value.get(-2);
  if (typeof kty !== "number" || typeof alg !== "number" ||
      typeof crv !== "number" || !(x instanceof Uint8Array)) {
    fail("cose_invalid");
  }
  if (kty === 2 && alg === -7 && crv === 1) {
    const y = value.get(-3);
    if (!(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) {
      fail("cose_invalid");
    }
    const xi = bytesToBigInt(x);
    const yi = bytesToBigInt(y);
    if (xi >= P256_P || yi >= P256_P) fail("cose_invalid");
    // y^2 = x^3 - 3x + b (mod p); the point at infinity cannot be
    // encoded in affine coordinates, so this is the whole check.
    const lhs = (yi * yi) % P256_P;
    const rhs = (((xi * xi) % P256_P) * xi - 3n * xi + P256_B) % P256_P;
    if (lhs !== ((rhs + P256_P) % P256_P)) fail("cose_invalid");
    try {
      const key = createPublicKey({
        key: {
          kty: "EC", crv: "P-256",
          x: Buffer.from(x).toString("base64url"),
          y: Buffer.from(y).toString("base64url"),
        },
        format: "jwk",
      });
      return { alg: -7, key };
    } catch {
      fail("cose_invalid");
    }
  }
  if (kty === 1 && alg === -8 && crv === 6) {
    if (value.has(-3) || x.length !== 32) fail("cose_invalid");
    try {
      const key = createPublicKey({
        key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(x).toString("base64url") },
        format: "jwk",
      });
      return { alg: -8, key };
    } catch {
      fail("cose_invalid");
    }
  }
  fail("cose_unsupported");
}

function verifySignature(
  alg: PasskeyCoseAlg, key: KeyObject, data: Buffer, signature: Buffer,
): boolean {
  if (signature.length === 0 || signature.length > MAX_SIGNATURE_BYTES) return false;
  try {
    if (alg === -7) {
      return verify("sha256", data, { key, dsaEncoding: "der" }, signature);
    }
    if (signature.length !== 64) return false;
    return verify(null, data, key, signature);
  } catch {
    return false;
  }
}

// ---- authenticatorData -----------------------------------------------------

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_BE = 0x08;
const FLAG_BS = 0x10;
const FLAG_AT = 0x40;
const FLAG_ED = 0x80;
const KNOWN_FLAGS = FLAG_UP | FLAG_UV | FLAG_BE | FLAG_BS | FLAG_AT | FLAG_ED;

export interface ParsedAuthData {
  signCount: number;
  backupEligible: boolean;
  backupState: boolean;
  aaguid: string | undefined;
  credentialId: Buffer | undefined;
  publicKeyCose: Buffer | undefined;
  coseAlg: PasskeyCoseAlg | undefined;
}

function formatAaguid(bytes: Uint8Array): string {
  const hex = Buffer.from(bytes).toString("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16),
    hex.slice(16, 20), hex.slice(20)].join("-");
}

/**
 * Parse authenticatorData and enforce the relying-party binding and
 * user presence/verification flags (design 2.6). With
 * `expectAttested`, the attested credential data must be present and
 * the COSE key must parse; without it, attested data must be absent.
 * Framing is exact: extensions (ED) must be one CBOR item consuming
 * the rest; anything trailing is rejected.
 */
export function parseAuthenticatorData(
  authData: Buffer, rpId: string, expectAttested: boolean,
): ParsedAuthData {
  if (authData.length < 37 || authData.length > MAX_AUTH_DATA_BYTES) {
    fail("auth_data_invalid");
  }
  const rpIdHash = authData.subarray(0, 32);
  if (!timingSafeEqual(rpIdHash, sha256(Buffer.from(rpId, "utf8")))) {
    fail("rp_id_mismatch");
  }
  const flags = authData[32]!;
  if ((flags & ~KNOWN_FLAGS) !== 0) fail("auth_data_invalid");
  if ((flags & FLAG_UP) === 0) fail("user_presence_missing");
  if ((flags & FLAG_UV) === 0) fail("user_verification_missing");
  // Backup state without backup eligibility is inconsistent (2.6).
  if ((flags & FLAG_BS) !== 0 && (flags & FLAG_BE) === 0) {
    fail("auth_data_invalid");
  }
  const signCount = authData.readUInt32BE(33);
  const hasAttested = (flags & FLAG_AT) !== 0;
  if (hasAttested !== expectAttested) fail("auth_data_invalid");

  let offset = 37;
  let aaguid: string | undefined;
  let credentialId: Buffer | undefined;
  let publicKeyCose: Buffer | undefined;
  let coseAlg: PasskeyCoseAlg | undefined;
  if (hasAttested) {
    if (authData.length < offset + 18) fail("auth_data_invalid");
    aaguid = formatAaguid(authData.subarray(offset, offset + 16));
    offset += 16;
    const credentialIdLength = authData.readUInt16BE(offset);
    offset += 2;
    if (credentialIdLength < MIN_CREDENTIAL_ID_BYTES ||
        credentialIdLength > MAX_CREDENTIAL_ID_BYTES ||
        authData.length < offset + credentialIdLength) {
      fail("auth_data_invalid");
    }
    credentialId = Buffer.from(authData.subarray(offset, offset + credentialIdLength));
    offset += credentialIdLength;
    let decoded: { value: CborValue; consumed: number };
    try {
      decoded = decodeCborPrefix(authData.subarray(offset), 1024);
    } catch (err) {
      if (err instanceof CborError) fail("cose_invalid");
      throw err;
    }
    publicKeyCose = Buffer.from(authData.subarray(offset, offset + decoded.consumed));
    coseAlg = coseMapToPublicKey(decoded.value).alg;
    offset += decoded.consumed;
  }
  if ((flags & FLAG_ED) !== 0) {
    let decoded: { value: CborValue; consumed: number };
    try {
      decoded = decodeCborPrefix(authData.subarray(offset), MAX_AUTH_DATA_BYTES);
    } catch (err) {
      if (err instanceof CborError) fail("auth_data_invalid");
      throw err;
    }
    if (!(decoded.value instanceof Map)) fail("auth_data_invalid");
    offset += decoded.consumed;
  }
  if (offset !== authData.length) fail("auth_data_invalid");
  return {
    signCount,
    backupEligible: (flags & FLAG_BE) !== 0,
    backupState: (flags & FLAG_BS) !== 0,
    aaguid, credentialId, publicKeyCose, coseAlg,
  };
}

// ---- attestation -----------------------------------------------------------

export interface VerifiedAttestation extends ParsedAuthData {
  credentialId: Buffer;
  publicKeyCose: Buffer;
  coseAlg: PasskeyCoseAlg;
  aaguid: string;
}

/**
 * Verify a registration attestation object (design 2.6): fmt "none"
 * (empty attStmt) or packed self-attestation (signature by the
 * credential's own key, no x5c). Every other format is rejected as
 * unsupported — certificate-chain/MDS trust is blocked work, and this
 * function will not pretend otherwise.
 */
export function verifyAttestationObject(
  attestationObject: Buffer, clientDataHash: Buffer, rpId: string,
): VerifiedAttestation {
  let value: CborValue;
  try {
    value = decodeCborExact(attestationObject, MAX_ATTESTATION_OBJECT_BYTES);
  } catch (err) {
    if (err instanceof CborError) fail("attestation_invalid");
    throw err;
  }
  if (!(value instanceof Map)) fail("attestation_invalid");
  for (const key of value.keys()) {
    if (!["fmt", "attStmt", "authData"].includes(key as string)) {
      fail("attestation_invalid");
    }
  }
  const fmt = value.get("fmt");
  const attStmt = value.get("attStmt");
  const authDataRaw = value.get("authData");
  if (typeof fmt !== "string" || !(attStmt instanceof Map) ||
      !(authDataRaw instanceof Uint8Array)) {
    fail("attestation_invalid");
  }
  const authData = Buffer.from(authDataRaw);
  const parsed = parseAuthenticatorData(authData, rpId, true);
  const credentialId = parsed.credentialId!;
  const publicKeyCose = parsed.publicKeyCose!;
  const coseAlg = parsed.coseAlg!;

  if (fmt === "none") {
    if (attStmt.size !== 0) fail("attestation_invalid");
  } else if (fmt === "packed") {
    // Self-attestation only: exactly {alg, sig}; x5c (certificate
    // attestation) is unsupported until chain/MDS validation exists.
    if (attStmt.size !== 2 || !attStmt.has("alg") || !attStmt.has("sig")) {
      fail("attestation_unsupported");
    }
    const alg = attStmt.get("alg");
    const sig = attStmt.get("sig");
    if (alg !== coseAlg || !(sig instanceof Uint8Array)) {
      fail("attestation_invalid");
    }
    const { key } = parseCosePublicKey(publicKeyCose);
    const signed = Buffer.concat([authData, clientDataHash]);
    if (!verifySignature(coseAlg, key, signed, Buffer.from(sig))) {
      fail("signature_invalid");
    }
  } else {
    fail("attestation_unsupported");
  }
  return { ...parsed, credentialId, publicKeyCose, coseAlg, aaguid: parsed.aaguid! };
}

// ---- assertion -------------------------------------------------------------

export interface VerifiedAssertion {
  signCount: number;
  backupEligible: boolean;
  backupState: boolean;
}

/**
 * Verify an authentication assertion against the stored COSE public
 * key: signature over authData || SHA-256(clientDataJSON), with the
 * rpId/UP/UV checks from parseAuthenticatorData. Counter policy lives
 * in the service (design 2.5); this returns the presented count.
 */
export function verifyAssertion(
  authData: Buffer,
  clientDataJSON: Buffer,
  signature: Buffer,
  storedPublicKeyCose: Buffer,
  rpId: string,
): VerifiedAssertion {
  const parsed = parseAuthenticatorData(authData, rpId, false);
  const { alg, key } = parseCosePublicKey(storedPublicKeyCose);
  const signed = Buffer.concat([authData, sha256(clientDataJSON)]);
  if (!verifySignature(alg, key, signed, signature)) {
    fail("signature_invalid");
  }
  return {
    signCount: parsed.signCount,
    backupEligible: parsed.backupEligible,
    backupState: parsed.backupState,
  };
}
