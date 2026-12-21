import { createHash } from "node:crypto";
import { TenantError } from "../errors.ts";
import { normalizeSlug } from "../slug.ts";
import { TENANT_KINDS, type TenantKind, type TenantSettings } from "../types.ts";
import type { CreateTenantRequest } from "./types.ts";

/**
 * Strict creation-input validation (steps 36-40). No silent fallbacks:
 * an invalid locale is an error (the old createTenant quietly used
 * "bn"), unknown fields are refused so owner/role/status/maxMembers
 * can never be smuggled in (mass assignment), and display names cannot
 * carry control or BiDi-override characters that spoof other tenants.
 */

const ALLOWED_FIELDS = new Set([
  "slug", "kind", "displayName", "locale", "timezone", "brandColor",
  "idempotencyKey",
]);

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const BRAND_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
// C0/C1 controls, DEL, BiDi overrides/isolates, zero-width joiner abuse
// is left alone (legitimate in Bangla conjuncts); direction spoofing
// characters are not legitimate in a display name.
const FORBIDDEN_NAME_CHARS =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/;
const HAS_LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;

export interface ValidatedCreateInput {
  slug: string;
  kind: TenantKind;
  settings: TenantSettings;
  idempotencyKey: string;
  fingerprint: string;
}

function isValidTimezone(timezone: string): boolean {
  try {
    Intl.DateTimeFormat("en", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function validateActorAccountId(actorAccountId: unknown): string {
  if (
    typeof actorAccountId !== "string" ||
    actorAccountId.trim().length === 0 ||
    actorAccountId.length > 200 ||
    FORBIDDEN_NAME_CHARS.test(actorAccountId)
  ) {
    throw new TenantError("VALIDATION_ERROR", { field: "accountId" });
  }
  return actorAccountId;
}

export function validateIdempotencyKey(raw: unknown): string {
  if (typeof raw !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(raw)) {
    throw new TenantError("VALIDATION_ERROR", { field: "idempotencyKey" });
  }
  return raw;
}

export function validateCreateInput(
  input: CreateTenantRequest,
): ValidatedCreateInput {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TenantError("VALIDATION_ERROR", { field: "body" });
  }
  for (const field of Object.keys(input)) {
    if (!ALLOWED_FIELDS.has(field)) {
      // Includes ownerAccountId/accountId/role/status/id/maxMembers:
      // refused loudly, never silently ignored or honoured.
      // Never reflect an attacker-chosen field name back (log/response
      // inflation); the caller learns only that a field was refused.
      throw new TenantError("VALIDATION_ERROR", { field: "unknown" });
    }
  }
  const slug = normalizeSlug(input.slug); // reserved/look-alike included
  if (
    typeof input.kind !== "string" ||
    !TENANT_KINDS.includes(input.kind as TenantKind)
  ) {
    throw new TenantError("VALIDATION_ERROR", { field: "kind" });
  }
  if (typeof input.displayName !== "string") {
    throw new TenantError("VALIDATION_ERROR", { field: "displayName" });
  }
  const displayName = input.displayName.trim();
  if (
    displayName.length < 1 ||
    displayName.length > 120 ||
    FORBIDDEN_NAME_CHARS.test(displayName) ||
    !HAS_LETTER_OR_NUMBER.test(displayName)
  ) {
    throw new TenantError("VALIDATION_ERROR", { field: "displayName" });
  }
  let locale: "bn" | "en" = "bn";
  if (input.locale !== undefined) {
    if (input.locale !== "bn" && input.locale !== "en") {
      throw new TenantError("VALIDATION_ERROR", { field: "locale" });
    }
    locale = input.locale;
  }
  let timezone = "Asia/Dhaka";
  if (input.timezone !== undefined) {
    if (
      typeof input.timezone !== "string" ||
      input.timezone.length < 1 ||
      input.timezone.length > 64 ||
      !isValidTimezone(input.timezone)
    ) {
      throw new TenantError("SETTINGS_INVALID", { field: "timezone" });
    }
    timezone = input.timezone;
  }
  let brandColor = "#14532d";
  if (input.brandColor !== undefined) {
    if (
      typeof input.brandColor !== "string" ||
      !BRAND_COLOR_PATTERN.test(input.brandColor)
    ) {
      throw new TenantError("SETTINGS_INVALID", { field: "brandColor" });
    }
    // Stored lowercase: the DB CHECK (0001) only allows lowercase hex.
    brandColor = input.brandColor.toLowerCase();
  }
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);
  const settings: TenantSettings = { displayName, brandColor, locale, timezone };
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({
      slug,
      kind: input.kind,
      displayName,
      locale,
      timezone,
      brandColor,
    }))
    .digest("hex");
  return {
    slug,
    kind: input.kind as TenantKind,
    settings,
    idempotencyKey,
    fingerprint,
  };
}
