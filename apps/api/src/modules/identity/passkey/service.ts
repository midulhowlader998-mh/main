import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { IdentityError } from "../errors.ts";
import {
  validatePasskeyConfig,
  type PasskeyAccountInfo,
  type PasskeyConfig,
  type PasskeyCredential,
  type PasskeyDeps,
  type PasskeyEvent,
  type PasskeyView,
  type WebAuthnChallenge,
} from "./types.ts";
import {
  MAX_ATTESTATION_OBJECT_BYTES,
  MAX_AUTH_DATA_BYTES,
  MAX_CLIENT_DATA_BYTES,
  MAX_CREDENTIAL_ID_BYTES,
  MAX_SIGNATURE_BYTES,
  MIN_CREDENTIAL_ID_BYTES,
  PasskeyVerifyError,
  decodeBase64UrlStrict,
  parseClientDataJSON,
  sha256,
  verifyAssertion,
  verifyAttestationObject,
} from "./webauthn.ts";

/**
 * Passkey service (design: docs/architecture/steps-0016-0020-passkey-design.md).
 *
 * Ceremonies:
 * - Registration requires an authenticated account plus a fresh
 *   step-up stamp (the host passes the session's stepUpVerifiedAt);
 *   a stolen session alone cannot plant a permanent credential.
 * - Authentication is usernameless/discoverable: options carry no
 *   allow-list, so the public endpoint reveals neither account nor
 *   credential existence. Every failure is the same generic
 *   PASSKEY_FAILED; the internal reason rides only the audit event
 *   and the error details the route must strip.
 * - Success returns the proven account; session issuance stays with
 *   the identity service through the coordinator's wiring (design 7.4).
 *
 * The private key and biometric data have no field, path or storage
 * here: response objects are read field-by-field, and anything else
 * a client sends is ignored, never stored.
 */

export interface RegistrationOptions {
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  challenge: string;
  pubKeyCredParams: { type: "public-key"; alg: number }[];
  timeout: number;
  excludeCredentials: { type: "public-key"; id: string; transports?: string[] }[];
  authenticatorSelection: {
    residentKey: "required";
    requireResidentKey: true;
    userVerification: "required";
  };
  attestation: "none";
}

export interface AuthenticationOptions {
  challenge: string;
  rpId: string;
  allowCredentials: never[];
  userVerification: "required";
  timeout: number;
}

export interface PasskeyAuthenticationResult {
  accountId: string;
  passkeyId: string;
  emailVerified: boolean;
  label: string;
  backedUp: boolean;
}

const KNOWN_TRANSPORTS = new Set(["usb", "nfc", "ble", "internal", "hybrid", "smart-card"]);

function sanitizeLabel(raw: unknown): string {
  if (typeof raw !== "string") return "unknown";
  const cleaned = raw
    .replace(
      /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\u206a-\u206f\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu,
      "",
    )
    .trim()
    .slice(0, 120)
    // Never split a surrogate pair: a lone surrogate is not valid
    // Unicode and PostgreSQL TEXT would reject the row.
    .replace(/[\uD800-\uDBFF]$/, "")
    .trim();
  return cleaned === "" ? "unknown" : cleaned;
}

function sanitizeTransports(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && KNOWN_TRANSPORTS.has(item) && !out.includes(item)) {
      out.push(item);
    }
    if (out.length >= KNOWN_TRANSPORTS.size) break;
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class PasskeyService {
  private readonly repo: PasskeyDeps["repo"];
  private readonly config: PasskeyConfig;
  private readonly accountLookup: PasskeyDeps["accountLookup"];
  private readonly assertMutationsEnabled: PasskeyDeps["assertMutationsEnabled"];
  private readonly onPasskeyEvent: PasskeyDeps["onPasskeyEvent"];
  private readonly onPasskeyEventError: PasskeyDeps["onPasskeyEventError"];
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(deps: PasskeyDeps) {
    this.repo = deps.repo;
    // Re-validated here even when the host built it via
    // parsePasskeyConfig: a hand-built broken config fails at
    // construction, never mid-ceremony (design 2.1).
    this.config = validatePasskeyConfig(deps.config);
    this.accountLookup = deps.accountLookup;
    this.assertMutationsEnabled = deps.assertMutationsEnabled;
    this.onPasskeyEvent = deps.onPasskeyEvent;
    this.onPasskeyEventError = deps.onPasskeyEventError;
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? (() => randomUUID());
  }

  private iso(date: Date): string {
    return date.toISOString();
  }

  private async emit(event: PasskeyEvent): Promise<void> {
    if (!this.onPasskeyEvent) return;
    try {
      await this.onPasskeyEvent(event);
    } catch (err) {
      try {
        this.onPasskeyEventError?.(err, event);
      } catch {
        // Contained: observation must not change a decided answer.
      }
    }
  }

  private assertFreshStepUp(stepUpVerifiedAt: string | null | undefined): void {
    const stamped = typeof stepUpVerifiedAt === "string"
      ? Date.parse(stepUpVerifiedAt) : Number.NaN;
    const ageMs = this.now().getTime() - stamped;
    // A stamp slightly in the future is clock skew between writers;
    // beyond a minute it is not a stamp this server issued.
    if (!Number.isFinite(ageMs) || ageMs < -60_000 ||
        ageMs > this.config.stepUpMaxAgeMs) {
      throw new IdentityError("MFA_REQUIRED", { reason: "step_up_required" });
    }
  }

  private async requireOpenAccount(accountId: string): Promise<PasskeyAccountInfo> {
    const account = await this.accountLookup(accountId);
    if (!account) throw new IdentityError("ACCOUNT_NOT_FOUND");
    if (account.status === "closed") throw new IdentityError("ACCOUNT_CLOSED");
    return account;
  }

  private async issueChallenge(
    purpose: WebAuthnChallenge["purpose"],
    accountId: string | null,
    userHandle: string | null,
  ): Promise<string> {
    const challenge = randomBytes(32);
    const now = this.now();
    await this.repo.insertChallenge({
      id: this.newId(),
      challengeHash: sha256(challenge).toString("hex"),
      purpose,
      accountId,
      userHandle,
      createdAt: this.iso(now),
      expiresAt: this.iso(new Date(now.getTime() + this.config.challengeTtlMs)),
      usedAt: undefined,
    }, this.iso(now));
    return challenge.toString("base64url");
  }

  /**
   * Registration options for the authenticated account. The caller
   * (route/server layer) has already authenticated the session; the
   * fresh step-up stamp is re-checked here so no wiring shortcut can
   * skip it.
   */
  async beginRegistration(
    accountId: string, stepUpVerifiedAt: string | null | undefined,
  ): Promise<RegistrationOptions> {
    this.assertMutationsEnabled?.();
    const account = await this.requireOpenAccount(accountId);
    this.assertFreshStepUp(stepUpVerifiedAt);
    const live = (await this.repo.listCredentialsByAccount(accountId))
      .filter((c) => c.revokedAt === undefined);
    if (live.length >= this.config.maxCredentialsPerAccount) {
      throw new IdentityError("VALIDATION_ERROR",
        { field: "passkey", reason: "limit_reached" });
    }
    // Reserved atomically at first options: overlapping first
    // registrations issue exactly one handle (design 2.3).
    const userHandle = await this.repo.reserveUserHandle(
      accountId, randomBytes(32).toString("base64url"));
    const challenge = await this.issueChallenge("registration", accountId, userHandle);
    return {
      rp: { id: this.config.rpId, name: this.config.rpName },
      // Handle as name/displayName: the email never reaches the device.
      user: { id: userHandle, name: account.handle, displayName: account.handle },
      challenge,
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -8 },
      ],
      timeout: this.config.challengeTtlMs,
      excludeCredentials: live.map((c) => ({
        type: "public-key" as const,
        id: c.credentialId,
        ...(c.transports.length > 0 ? { transports: [...c.transports] } : {}),
      })),
      authenticatorSelection: {
        residentKey: "required",
        requireResidentKey: true,
        userVerification: "required",
      },
      attestation: "none",
    };
  }

  /**
   * Verify a registration response and store the credential.
   * Owner-side pre-checks (account state, fresh step-up, cap) run
   * before the ceremony response is judged and do not burn the
   * challenge, so the owner can step up and resubmit. Once judging
   * begins, an extractable challenge is spent first (design 2.2):
   * any later failure — origin, attestation, duplicate — leaves it
   * burned, and the same challenge can never be retried.
   */
  async finishRegistration(
    accountId: string,
    stepUpVerifiedAt: string | null | undefined,
    responseRaw: unknown,
    labelRaw: unknown,
  ): Promise<PasskeyView> {
    this.assertMutationsEnabled?.();
    await this.requireOpenAccount(accountId);
    this.assertFreshStepUp(stepUpVerifiedAt);
    if (await this.repo.countLiveCredentials(accountId) >=
        this.config.maxCredentialsPerAccount) {
      throw new IdentityError("VALIDATION_ERROR",
        { field: "passkey", reason: "limit_reached" });
    }
    const fail = async (reason: string): Promise<never> => {
      await this.emit({
        outcome: "passkey_registration_failed", accountId, reason,
      });
      throw new IdentityError("PASSKEY_FAILED", { reason });
    };
    const challengeBytes = extractChallenge(responseRaw);
    if (!challengeBytes) return fail("response_invalid");
    const challenge = await this.spendChallenge(challengeBytes);
    if (!challenge || challenge.purpose !== "registration" ||
        challenge.accountId !== accountId || challenge.userHandle === null) {
      return fail("challenge_invalid");
    }
    let parsed: ReturnType<PasskeyService["parseRegistrationResponse"]>;
    try {
      parsed = this.parseRegistrationResponse(responseRaw);
      this.parseClientData(parsed.clientDataJSON, "webauthn.create");
    } catch (err) {
      if (err instanceof IdentityError) {
        return fail(String(err.details?.reason ?? "response_invalid"));
      }
      throw err;
    }
    const { credentialIdBytes, clientDataJSON, attestationObject, transports } = parsed;
    let attested;
    try {
      attested = verifyAttestationObject(
        attestationObject, sha256(clientDataJSON), this.config.rpId);
    } catch (err) {
      if (err instanceof PasskeyVerifyError) return fail(err.reason);
      throw err;
    }
    if (attested.credentialId.length !== credentialIdBytes.length ||
        !timingSafeEqual(attested.credentialId, credentialIdBytes)) {
      return fail("credential_id_mismatch");
    }
    const nowIso = this.iso(this.now());
    const credential: PasskeyCredential = {
      id: this.newId(),
      accountId,
      credentialId: attested.credentialId.toString("base64url"),
      userHandle: challenge.userHandle,
      publicKeyCose: attested.publicKeyCose.toString("base64url"),
      coseAlg: attested.coseAlg,
      signCount: attested.signCount,
      transports,
      aaguid: attested.aaguid,
      backupEligible: attested.backupEligible,
      backupState: attested.backupState,
      label: sanitizeLabel(labelRaw),
      createdAt: nowIso,
      lastUsedAt: undefined,
      revokedAt: undefined,
      cloneSuspectedAt: undefined,
    };
    try {
      // Cap and duplicate are re-checked atomically inside the
      // repository: the pre-check above is only the friendly path.
      await this.repo.insertCredential(
        credential, this.config.maxCredentialsPerAccount);
    } catch (err) {
      // Duplicate credential id — own, another account's, live or
      // revoked — is one generic failure; ownership never leaks (2.7).
      if (err instanceof IdentityError && err.code === "IDENTITY_DUPLICATE") {
        return fail("credential_already_registered");
      }
      if (err instanceof IdentityError && err.code === "VALIDATION_ERROR") {
        await this.emit({
          outcome: "passkey_registration_failed",
          accountId, reason: "limit_reached",
        });
      }
      throw err;
    }
    await this.emit({
      outcome: "passkey_registered",
      accountId,
      passkeyId: credential.id,
      label: credential.label,
    });
    return toView(credential);
  }

  /** Usernameless authentication options; reveals nothing (design 2.4). */
  async beginAuthentication(): Promise<AuthenticationOptions> {
    const challenge = await this.issueChallenge("authentication", null, null);
    return {
      challenge,
      rpId: this.config.rpId,
      allowCredentials: [],
      userVerification: "required",
      timeout: this.config.challengeTtlMs,
    };
  }

  /**
   * Verify an authentication assertion. Every failure — unknown,
   * revoked or another account's credential, closed account, bad
   * signature, counter regression — is the same generic
   * PASSKEY_FAILED; the reason reaches only the audit event and the
   * error details the route strips.
   */
  async finishAuthentication(
    responseRaw: unknown,
  ): Promise<PasskeyAuthenticationResult> {
    const fail = async (
      reason: string, accountId: string | null, passkeyId?: string,
    ): Promise<never> => {
      await this.emit({
        outcome: "passkey_authentication_failed",
        accountId, passkeyId, reason,
      });
      throw new IdentityError("PASSKEY_FAILED", { reason });
    };

    // An extractable challenge is spent before any other judging
    // (design 2.2): a wrong-origin or otherwise invalid presentation
    // burns it, so the same challenge cannot be retried corrected.
    const challengeBytes = extractChallenge(responseRaw);
    if (!challengeBytes) return fail("response_invalid", null);
    const challenge = await this.spendChallenge(challengeBytes);
    if (!challenge || challenge.purpose !== "authentication") {
      return fail("challenge_invalid", null);
    }
    let parsed: ReturnType<PasskeyService["parseAuthenticationResponse"]>;
    try {
      parsed = this.parseAuthenticationResponse(responseRaw);
      parseClientDataJSON(parsed.clientDataJSON, "webauthn.get", this.config.origins);
    } catch (err) {
      if (err instanceof PasskeyVerifyError) return fail(err.reason, null);
      if (err instanceof IdentityError) {
        return fail(String(err.details?.reason ?? "response_invalid"), null);
      }
      throw err;
    }
    const { credentialIdBytes, clientDataJSON, authenticatorData, signature, userHandle } =
      parsed;
    const credential = await this.repo.findCredentialByCredentialId(
      credentialIdBytes.toString("base64url"));
    if (!credential) return fail("credential_unknown", null);
    if (credential.revokedAt !== undefined) {
      return fail("credential_revoked", credential.accountId, credential.id);
    }
    const account = await this.accountLookup(credential.accountId);
    if (!account || account.status === "closed") {
      return fail("account_closed", credential.accountId, credential.id);
    }
    if (userHandle !== null) {
      const stored = Buffer.from(credential.userHandle, "base64url");
      if (userHandle.length !== stored.length ||
          !timingSafeEqual(userHandle, stored)) {
        return fail("user_handle_mismatch", credential.accountId, credential.id);
      }
    }
    let assertion;
    try {
      assertion = verifyAssertion(
        authenticatorData, clientDataJSON, signature,
        Buffer.from(credential.publicKeyCose, "base64url"), this.config.rpId);
    } catch (err) {
      if (err instanceof PasskeyVerifyError) {
        return fail(err.reason, credential.accountId, credential.id);
      }
      throw err;
    }
    // Counter policy (design 2.5): regression or a stuck non-zero
    // counter is a clone signal — fail, stamp, audit; never advance.
    const bothZero = assertion.signCount === 0 && credential.signCount === 0;
    if (!bothZero && assertion.signCount <= credential.signCount) {
      await this.repo.markCloneSuspected(credential.id, this.iso(this.now()));
      await this.emit({
        outcome: "passkey_clone_suspected",
        accountId: credential.accountId,
        passkeyId: credential.id,
        label: credential.label,
        reason: "counter_regression",
      });
      return fail("counter_regression", credential.accountId, credential.id);
    }
    const recorded = await this.repo.recordAuthentication(
      credential.id, assertion.signCount, this.iso(this.now()));
    if (!recorded) {
      // Lost a counter race or the credential died mid-ceremony:
      // fail closed with the same clone handling.
      await this.repo.markCloneSuspected(credential.id, this.iso(this.now()));
      await this.emit({
        outcome: "passkey_clone_suspected",
        accountId: credential.accountId,
        passkeyId: credential.id,
        label: credential.label,
        reason: "counter_race",
      });
      return fail("counter_regression", credential.accountId, credential.id);
    }
    await this.emit({
      outcome: "passkey_authenticated",
      accountId: credential.accountId,
      passkeyId: credential.id,
      label: credential.label,
    });
    return {
      accountId: credential.accountId,
      passkeyId: credential.id,
      emailVerified: account.emailVerified,
      label: credential.label,
      backedUp: assertion.backupState,
    };
  }

  /** Own live credentials only, newest first (design 2.7). */
  async listPasskeys(accountId: string): Promise<PasskeyView[]> {
    await this.requireOpenAccount(accountId);
    return (await this.repo.listCredentialsByAccount(accountId))
      .filter((c) => c.revokedAt === undefined)
      .map(toView);
  }

  /**
   * Revoke one of the owner's credentials (fresh step-up required).
   * Another account's or a missing id is the same generic failure;
   * revoking an already-revoked own credential succeeds idempotently
   * with no second audit event.
   */
  async revokePasskey(
    accountId: string,
    stepUpVerifiedAt: string | null | undefined,
    passkeyIdRaw: unknown,
  ): Promise<{ revoked: true }> {
    this.assertFreshStepUp(stepUpVerifiedAt);
    if (typeof passkeyIdRaw !== "string" || passkeyIdRaw.length === 0 ||
        passkeyIdRaw.length > 128) {
      throw new IdentityError("PASSKEY_FAILED", { reason: "credential_unknown" });
    }
    await this.requireOpenAccount(accountId);
    const result = await this.repo.revokeCredential(
      accountId, passkeyIdRaw, this.iso(this.now()));
    if (result === "not_found") {
      await this.emit({
        outcome: "passkey_revoke_failed", accountId, reason: "credential_unknown",
      });
      throw new IdentityError("PASSKEY_FAILED", { reason: "credential_unknown" });
    }
    if (result === "revoked") {
      await this.emit({
        outcome: "passkey_revoked", accountId, passkeyId: passkeyIdRaw,
      });
    }
    return { revoked: true };
  }

  // ---- response parsing (field-by-field; extras are never read) -----------

  private parseClientData(
    clientDataJSON: Buffer, expectedType: "webauthn.create" | "webauthn.get",
  ) {
    try {
      return parseClientDataJSON(clientDataJSON, expectedType, this.config.origins);
    } catch (err) {
      if (err instanceof PasskeyVerifyError) {
        throw new IdentityError("PASSKEY_FAILED", { reason: err.reason });
      }
      throw err;
    }
  }

  private async spendChallenge(
    challengeBytes: Buffer,
  ): Promise<WebAuthnChallenge | null> {
    return this.repo.consumeChallenge(
      sha256(challengeBytes).toString("hex"), this.iso(this.now()));
  }

  private parseRegistrationResponse(responseRaw: unknown): {
    credentialIdBytes: Buffer;
    clientDataJSON: Buffer;
    attestationObject: Buffer;
    transports: string[];
  } {
    const invalid = (): never => {
      throw new IdentityError("PASSKEY_FAILED", { reason: "response_invalid" });
    };
    if (!isRecord(responseRaw) || responseRaw.type !== "public-key" ||
        !isRecord(responseRaw.response)) invalid();
    const response = (responseRaw as Record<string, unknown>).response as
      Record<string, unknown>;
    const credentialIdBytes = decodeBase64UrlStrict(
      (responseRaw as Record<string, unknown>).id, MAX_CREDENTIAL_ID_BYTES);
    const clientDataJSON = decodeBase64UrlStrict(
      response.clientDataJSON, MAX_CLIENT_DATA_BYTES);
    const attestationObject = decodeBase64UrlStrict(
      response.attestationObject, MAX_ATTESTATION_OBJECT_BYTES);
    if (!credentialIdBytes || credentialIdBytes.length < MIN_CREDENTIAL_ID_BYTES ||
        !clientDataJSON || !attestationObject) invalid();
    return {
      credentialIdBytes: credentialIdBytes!,
      clientDataJSON: clientDataJSON!,
      attestationObject: attestationObject!,
      transports: sanitizeTransports(response.transports),
    };
  }

  private parseAuthenticationResponse(responseRaw: unknown): {
    credentialIdBytes: Buffer;
    clientDataJSON: Buffer;
    authenticatorData: Buffer;
    signature: Buffer;
    userHandle: Buffer | null;
  } {
    const invalid = (): never => {
      throw new IdentityError("PASSKEY_FAILED", { reason: "response_invalid" });
    };
    if (!isRecord(responseRaw) || responseRaw.type !== "public-key" ||
        !isRecord(responseRaw.response)) invalid();
    const response = (responseRaw as Record<string, unknown>).response as
      Record<string, unknown>;
    const credentialIdBytes = decodeBase64UrlStrict(
      (responseRaw as Record<string, unknown>).id, MAX_CREDENTIAL_ID_BYTES);
    const clientDataJSON = decodeBase64UrlStrict(
      response.clientDataJSON, MAX_CLIENT_DATA_BYTES);
    const authenticatorData = decodeBase64UrlStrict(
      response.authenticatorData, MAX_AUTH_DATA_BYTES);
    const signature = decodeBase64UrlStrict(response.signature, MAX_SIGNATURE_BYTES);
    if (!credentialIdBytes || credentialIdBytes.length < MIN_CREDENTIAL_ID_BYTES ||
        !clientDataJSON || !authenticatorData || !signature) invalid();
    let userHandle: Buffer | null = null;
    if (response.userHandle !== undefined && response.userHandle !== null) {
      userHandle = decodeBase64UrlStrict(response.userHandle, 64);
      if (!userHandle) invalid();
    }
    return {
      credentialIdBytes: credentialIdBytes!,
      clientDataJSON: clientDataJSON!,
      authenticatorData: authenticatorData!,
      signature: signature!,
      userHandle,
    };
  }
}

/**
 * Lenient challenge extraction for the burn-first rule (design 2.2):
 * decode clientDataJSON just far enough to read the challenge value.
 * Anything malformed yields null — there is no identifiable challenge
 * to burn, and strict parsing later reports the generic failure.
 * Nothing else in the response is trusted at this stage.
 */
function extractChallenge(responseRaw: unknown): Buffer | null {
  if (!isRecord(responseRaw) || !isRecord(responseRaw.response)) return null;
  const clientDataJSON = decodeBase64UrlStrict(
    responseRaw.response.clientDataJSON, MAX_CLIENT_DATA_BYTES);
  if (!clientDataJSON) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(clientDataJSON.toString("utf8"));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const challenge = decodeBase64UrlStrict(parsed.challenge, 64);
  return challenge && challenge.length >= 16 ? challenge : null;
}

function toView(credential: PasskeyCredential): PasskeyView {
  return {
    id: credential.id,
    label: credential.label,
    createdAt: credential.createdAt,
    lastUsedAt: credential.lastUsedAt ?? null,
    transports: [...credential.transports],
    backedUp: credential.backupState,
    cloneSuspected: credential.cloneSuspectedAt !== undefined,
  };
}
