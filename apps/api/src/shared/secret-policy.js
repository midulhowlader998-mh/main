/**
 * Shared strength gate for operator-supplied secrets (SEC-34).
 *
 * Length alone is not strength: a 40-char run of "x", "changeme…"
 * padded out, or a test fixture copied into production config all
 * pass a naive >=32 check. This gate rejects, in every environment:
 * short values, single/repeated patterns, low character diversity,
 * and obvious placeholders. Values carrying an explicit test marker
 * ("test-only", "test_only", "test-secret", …) are accepted ONLY
 * outside production so fixtures stay usable in tests — in
 * production (NODE_ENV=production) a test-marked secret is refused
 * outright, which is exactly the fixture-reuse accident SEC-34
 * exists to stop.
 *
 * Returns a short reason string, or null when the secret is strong
 * enough. Callers map the reason to their own error type; the value
 * itself is never echoed.
 */
const TEST_MARKER = /(^|[^a-z])test[-_ ]?(only|secret|key|signing|webhook|fixture)?([^a-z]|$)|test[-_]/i;
const PLACEHOLDER =
  /^(changeme|change-me|placeholder|example|default|password|secret|letmein|your[-_]|insert[-_]|replace[-_]|todo|xxx+|000+|1234)/i;

export function secretWeakness(value, { minLength = 32, env = process.env.NODE_ENV } = {}) {
  if (typeof value !== "string") return "not_a_string";
  if (value.length < minLength) return "too_short";
  const production = env === "production";
  if (TEST_MARKER.test(value)) {
    // Fixtures are fine in tests/dev, never in production.
    return production ? "test_fixture_in_production" : null;
  }
  if (/^(.)\1+$/.test(value)) return "repeated_character";
  if (PLACEHOLDER.test(value.trim())) return "placeholder";
  // Repeated short pattern padded to length ("abcabcabc…").
  for (let period = 1; period <= 8; period++) {
    if (value.length >= period * 4 &&
        value === value.slice(0, period).repeat(Math.ceil(value.length / period)).slice(0, value.length)) {
      return "repeated_pattern";
    }
  }
  if (new Set(value).size < 8) return "low_diversity";
  return null;
}

export function isStrongSecret(value, options) {
  return secretWeakness(value, options) === null;
}
